import { type ITheme, Terminal } from "@xterm/xterm";
import xtermStyles from "@xterm/xterm/css/xterm.css" with { type: "css" };

import {
  closeTerminalSession,
  openTerminalSession,
  resizeTerminalSession,
  sendTerminalInput,
} from "../../core/orchestrator/utils/operations/vm.js";

import { orchestratorStore } from "../../stores/orchestrator.js";
import { type ResolvedTheme, themeStore } from "../../stores/theme.js";
import { VMStatusPayload } from "../../subsystems/worker/types.js";
import { getSharedAudioHost } from "../../utils/audio.js";
import { effect } from "../../utils/signals.js";
import {
  getSharedVmUsbHost,
  isWebUsbSupported,
} from "../../utils/vm-usb-host.js";
import { VmUsbPopover } from "../common/vm-usb-popover.js";
import {
  getSharedVmBluetoothHost,
  isWebBluetoothSupported,
} from "../../utils/vm-bluetooth-host.js";
import { VmBluetoothPopover } from "../common/vm-bluetooth-popover.js";
import {
  getSharedVmSerialHost,
  isWebSerialSupported,
} from "../../utils/vm-serial-host.js";
import { VmSerialPopover } from "../common/vm-serial-popover.js";
import type { NormalizedWebVMKioskTitlebar } from "../../utils/webvm-config.js";

import { fitTerminal } from "./utils/fit-terminal.js";
import {
  TERMINAL_SPECIAL_KEYS,
  type TerminalSpecialKeyId,
  applyStickyModifiers,
  isTerminalQueryResponse,
  shouldPreventBrowserShortcut,
} from "./utils/terminal-keys.js";

import {
  DRAG_RESTORE_THRESHOLD_PX,
  type FloatingWindowMode,
  RESIZE_DIRECTIONS,
  type ResizeDirection,
  closeNonModalPopoverDialog,
  layoutMinimizedFloatingWindows,
  nextFloatingWindowZIndex,
  openNonModalPopoverDialog,
  registerMinimizedFloatingWindow,
  setFloatingWindowControlIcon,
  unregisterMinimizedFloatingWindow,
} from "../common/floating-window-controls.js";
import { renderWebVMError } from "../common/webvm-status.js";

import ShadowClawElement, { defineElement } from "../shadow-claw-element.js";
import shadowClawTerminalStyles from "./shadow-claw-terminal.css" with { type: "css" };
import shadowClawTerminalTemplate from "./shadow-claw-terminal.html" with { type: "html" };

const MAX_PENDING_OUTPUT_LENGTH = 80_000;
const RESIZE_DEBOUNCE_MS = 50;
const MIN_TERMINAL_WINDOW_WIDTH = 280;
const MIN_TERMINAL_WINDOW_HEIGHT = 220;
const DEFAULT_TERMINAL_FONT_FAMILY =
  'ui-monospace, "Cascadia Mono", "SFMono-Regular", Menlo, Consolas, monospace';

const DARK_TERMINAL_THEME: ITheme = {
  background: "#0a0a0a",
  foreground: "#e5e7eb",
  cursor: "#f97316",
  cursorAccent: "#0a0a0a",
  selectionBackground: "rgba(255, 255, 255, 0.25)",
  black: "#111827",
  red: "#ef4444",
  green: "#22c55e",
  yellow: "#eab308",
  blue: "#3b82f6",
  magenta: "#a855f7",
  cyan: "#06b6d4",
  white: "#e5e7eb",
  brightBlack: "#4b5563",
  brightRed: "#f87171",
  brightGreen: "#4ade80",
  brightYellow: "#facc15",
  brightBlue: "#60a5fa",
  brightMagenta: "#c084fc",
  brightCyan: "#22d3ee",
  brightWhite: "#ffffff",
};

const LIGHT_TERMINAL_THEME: ITheme = {
  background: "#ffffff",
  foreground: "#0f172a",
  cursor: "#ea580c",
  cursorAccent: "#ffffff",
  selectionBackground: "rgba(15, 23, 42, 0.16)",
  black: "#0f172a",
  red: "#dc2626",
  green: "#15803d",
  yellow: "#a16207",
  blue: "#1d4ed8",
  magenta: "#7e22ce",
  cyan: "#0e7490",
  white: "#f8fafc",
  brightBlack: "#475569",
  brightRed: "#ef4444",
  brightGreen: "#16a34a",
  brightYellow: "#ca8a04",
  brightBlue: "#2563eb",
  brightMagenta: "#9333ea",
  brightCyan: "#0891b2",
  brightWhite: "#ffffff",
};

export const AUTO_SCROLL_BOTTOM_THRESHOLD_PX = 12;

interface TerminalDialogBounds {
  left: number;
  top: number;
  width: number;
  height: number;
}

export class ShadowClawTerminal extends ShadowClawElement {
  static styles = [xtermStyles, shadowClawTerminalStyles];
  static template = shadowClawTerminalTemplate;

  attachRequestedBeforeReady: boolean;
  bootRequested: boolean;
  connectedToWorkerTerminal: boolean;
  domListenersAbortController: AbortController | null;
  inOpenTerminalCall: boolean;
  lastFittedSize: { width: number; height: number } | null;
  modifiers: { ctrl: boolean; alt: boolean };
  nativeFullscreenActive: boolean;
  needsClearOnNextAttach: boolean;
  orchestrator: any | null;
  orchestratorListenerCleanup: Array<() => void>;
  audioEffectCleanup: (() => void) | null;
  usbEffectCleanup: (() => void) | null;
  usbPopover: VmUsbPopover | null;
  bluetoothEffectCleanup: (() => void) | null;
  bluetoothPopover: VmBluetoothPopover | null;
  serialEffectCleanup: (() => void) | null;
  serialPopover: VmSerialPopover | null;
  pendingFitFrame: number | null;
  pendingOutputBuffer: string;
  pendingResizeTimer: ReturnType<typeof setTimeout> | null;
  reparenting: boolean;
  restoreModeAfterFullscreen: "normal" | "maximized";
  restoreModeAfterMinimize: "normal" | "maximized";
  savedBounds: TerminalDialogBounds | null;
  screenResizeObserver: ResizeObserver | null;
  terminal: Terminal;
  terminalAttachRequested: boolean;
  terminalDisposables: Array<{ dispose: () => void }>;
  terminalDisposed: boolean;
  terminalOpened: boolean;
  vmStatus: VMStatusPayload;
  windowMode: FloatingWindowMode;
  kioskModeEnabled: boolean;
  kioskOptions: {
    frameless?: boolean;
    allowFullscreen?: boolean;
    allowExit?: boolean;
    titlebar?: NormalizedWebVMKioskTitlebar;
  };
  autoHideTimer: ReturnType<typeof setTimeout> | null;
  autoHideCleanup: (() => void) | null;

  constructor() {
    super();

    this.bootRequested = false;
    this.orchestrator = this.orchestrator || orchestratorStore.orchestrator;
    this.vmStatus = {
      ready: false,
      booting: false,
      bootAttempted: false,
      error: null,
    };

    this.connectedToWorkerTerminal = false;
    this.domListenersAbortController = null;
    this.terminalAttachRequested = false;
    this.attachRequestedBeforeReady = false;
    this.inOpenTerminalCall = false;
    this.lastFittedSize = null;
    this.modifiers = { ctrl: false, alt: false };
    this.nativeFullscreenActive = false;
    this.needsClearOnNextAttach = false;
    this.orchestratorListenerCleanup = [];
    this.audioEffectCleanup = null;
    this.usbEffectCleanup = null;
    this.usbPopover = null;
    this.bluetoothEffectCleanup = null;
    this.bluetoothPopover = null;
    this.serialEffectCleanup = null;
    this.serialPopover = null;
    this.pendingFitFrame = null;
    this.pendingOutputBuffer = "";
    this.pendingResizeTimer = null;
    this.reparenting = false;
    this.restoreModeAfterFullscreen = "normal";
    this.restoreModeAfterMinimize = "normal";
    this.savedBounds = null;
    this.kioskModeEnabled = false;
    this.kioskOptions = {};
    this.autoHideTimer = null;
    this.autoHideCleanup = null;
    this.screenResizeObserver = null;
    this.terminalDisposed = false;
    this.terminalOpened = false;
    this.terminalDisposables = [];
    this.windowMode = "normal";

    this.terminal = this.createTerminal();
  }

  resolveTerminalFontFamily(): string {
    if (typeof getComputedStyle === "function" && this.isConnected) {
      try {
        const token = getComputedStyle(this)
          .getPropertyValue("--shadow-claw-font-mono")
          .trim();
        if (token && !token.includes("var(")) {
          return token;
        }
      } catch {
        /* ignore getComputedStyle failures in non-browser runtimes */
      }
    }
    return DEFAULT_TERMINAL_FONT_FAMILY;
  }

  resolveCurrentTheme(): ResolvedTheme {
    if (typeof document !== "undefined") {
      const root = document.documentElement;
      if (root?.classList.contains("dark-mode")) {
        return "dark";
      }
      if (root?.classList.contains("light-mode")) {
        return "light";
      }
    }
    return themeStore.resolved;
  }

  getTerminalTheme(theme: ResolvedTheme): ITheme {
    return theme === "light" ? LIGHT_TERMINAL_THEME : DARK_TERMINAL_THEME;
  }

  applyTheme(theme: ResolvedTheme) {
    const dialog = this.getDialog();
    if (dialog) {
      dialog.dataset.theme = theme;
    }

    if (this.terminal?.options) {
      this.terminal.options.theme = this.getTerminalTheme(theme);
    }

    if (this.terminalOpened) {
      (this.terminal as any).refresh?.(0, Math.max(0, this.terminal.rows - 1));
    }
  }

  createTerminal(): Terminal {
    const theme = this.resolveCurrentTheme();
    return new Terminal({
      cursorBlink: true,
      convertEol: false,
      fontFamily: this.resolveTerminalFontFamily(),
      fontSize: 13,
      lineHeight: 1.25,
      scrollback: 2000,
      theme: this.getTerminalTheme(theme),
    });
  }

  connectedCallback() {
    if (!this.isConnected) {
      return;
    }

    if (
      this.reparenting &&
      !this.terminalDisposed &&
      this.terminalDisposables.length > 0
    ) {
      this.lastFittedSize = null;
      this.bindResizeObserver();
      if (this.orchestrator && this.orchestratorListenerCleanup.length === 0) {
        this.connectOrchestrator();
      }
      if (!this.hidden) {
        if (!this.terminalOpened) {
          this.ensureTerminalOpen();
        } else {
          this.fitScreen(true);
          (this.terminal as any).refresh?.(
            0,
            Math.max(0, this.terminal.rows - 1),
          );
          this.syncPtyResizeNow();
        }
        if (!this.connectedToWorkerTerminal && !this.vmStatus.error) {
          void this.startTerminal();
        }
      }
      this.updateStatus(this.vmStatus);
      return;
    }

    this.render();
    if (!this.isConnected) {
      return;
    }

    if (this.terminalDisposed) {
      this.getScreen()?.replaceChildren();
      this.terminal = this.createTerminal();
      this.terminalDisposed = false;
      this.terminalOpened = false;
    }

    this.bindTerminal();
    this.bindEventListeners();
    this.bindResizeObserver();
    this.bindAudioStateEffect();
    this.connectOrchestrator();
    this.applyTheme(this.resolveCurrentTheme());
    this.updateControlButtons();

    if (!this.hidden) {
      this.openDialogAtCurrentMode();
      this.ensureTerminalOpen();
      void this.startTerminal();
    }
  }

  disconnectedCallback() {
    if (this.pendingFitFrame !== null) {
      if (typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(this.pendingFitFrame);
      }
      this.pendingFitFrame = null;
    }

    if (this.pendingResizeTimer !== null) {
      clearTimeout(this.pendingResizeTimer);
      this.pendingResizeTimer = null;
    }

    this.lastFittedSize = null;
    this.screenResizeObserver?.disconnect();
    this.screenResizeObserver = null;

    const dialog = this.getDialog();
    if (this.reparenting) {
      if (this.windowMode === "fullscreen") {
        this.setWindowMode(this.restoreModeAfterFullscreen);
      }
      return;
    }

    if (dialog) {
      unregisterMinimizedFloatingWindow(dialog);
      closeNonModalPopoverDialog(dialog);
    }
    if (this.windowMode === "fullscreen") {
      this.nativeFullscreenActive = false;
      this.exitNativeFullscreen();
    }
    this.windowMode = "normal";

    this.domListenersAbortController?.abort();
    this.domListenersAbortController = null;

    while (this.terminalDisposables.length > 0) {
      this.terminalDisposables.pop()?.dispose();
    }

    while (this.orchestratorListenerCleanup.length > 0) {
      this.orchestratorListenerCleanup.pop()?.();
    }

    if (this.audioEffectCleanup) {
      this.audioEffectCleanup();
      this.audioEffectCleanup = null;
    }

    if (this.usbEffectCleanup) {
      this.usbEffectCleanup();
      this.usbEffectCleanup = null;
    }

    if (this.usbPopover) {
      this.usbPopover.dispose();
      this.usbPopover = null;
    }

    if (this.bluetoothEffectCleanup) {
      this.bluetoothEffectCleanup();
      this.bluetoothEffectCleanup = null;
    }

    if (this.bluetoothPopover) {
      this.bluetoothPopover.dispose();
      this.bluetoothPopover = null;
    }

    if (this.serialEffectCleanup) {
      this.serialEffectCleanup();
      this.serialEffectCleanup = null;
    }

    if (this.serialPopover) {
      this.serialPopover.dispose();
      this.serialPopover = null;
    }

    this.teardownTitlebarAutoHide();

    super.disconnectedCallback();
    this.bootRequested = false;
    this.connectedToWorkerTerminal = false;
    this.terminalAttachRequested = false;
    this.attachRequestedBeforeReady = false;
    this.inOpenTerminalCall = false;
    this.terminalOpened = false;

    if (!this.terminalDisposed) {
      this.terminal.dispose();
      this.terminalDisposed = true;
    }

    if (this.orchestrator) {
      closeTerminalSession(this.orchestrator, orchestratorStore.activeGroupId);
    }
  }

  bindTerminal() {
    while (this.terminalDisposables.length > 0) {
      this.terminalDisposables.pop()?.dispose();
    }

    this.terminal.attachCustomKeyEventHandler((event) => {
      if (event.type !== "keydown") {
        return true;
      }

      const decision = shouldPreventBrowserShortcut(
        event,
        this.terminal.hasSelection(),
      );
      if (decision.preventDefault) {
        event.preventDefault();
      }
      return decision.allowXterm;
    });

    this.terminalDisposables.push(
      this.terminal.onData((data) => {
        if (!this.orchestrator) {
          return;
        }
        if (isTerminalQueryResponse(data)) {
          if (!this.connectedToWorkerTerminal) {
            return;
          }
          sendTerminalInput(this.orchestrator, data);
          return;
        }
        const transformed = applyStickyModifiers(data, this.modifiers);
        if (transformed.consumed) {
          this.clearModifiers();
        }
        if (transformed.data) {
          sendTerminalInput(this.orchestrator, transformed.data);
        }
      }),
    );

    this.terminalDisposables.push(
      this.terminal.onResize(({ cols, rows }) => {
        this.schedulePtyResize(cols, rows);
      }),
    );
  }

  ensureTerminalOpen() {
    if (this.terminalOpened || this.hidden || !this.isConnected) {
      return;
    }

    const screen = this.getScreen();
    if (!screen) {
      return;
    }

    const resolvedFontFamily = this.resolveTerminalFontFamily();
    if (
      this.terminal.options &&
      this.terminal.options.fontFamily !== resolvedFontFamily
    ) {
      this.terminal.options.fontFamily = resolvedFontFamily;
    }

    this.terminal.open(screen);
    this.terminalOpened = true;

    if (this.pendingOutputBuffer) {
      const pending = this.pendingOutputBuffer;
      this.pendingOutputBuffer = "";
      this.terminal.write(pending);
    }

    this.fitScreen(true);
  }

  appendOutput(chunk: string) {
    if (!chunk) {
      return;
    }

    if (!this.terminalOpened) {
      this.pendingOutputBuffer += chunk;
      if (this.pendingOutputBuffer.length > MAX_PENDING_OUTPUT_LENGTH) {
        this.pendingOutputBuffer = this.pendingOutputBuffer.slice(
          -MAX_PENDING_OUTPUT_LENGTH,
        );
      }
      return;
    }

    this.terminal.write(chunk);
  }

  attachSession() {
    if (this.connectedToWorkerTerminal || this.terminalAttachRequested) {
      return;
    }

    if (this.needsClearOnNextAttach && !this.vmStatus.ready) {
      this.clearOutput();
    }
    this.needsClearOnNextAttach = false;

    if (!this.orchestrator) {
      console.warn(
        "[ShadowClawTerminal] Cannot attach session: orchestrator not initialized.",
      );
      return;
    }

    this.terminalAttachRequested = true;
    this.attachRequestedBeforeReady = !this.vmStatus.ready;
    this.inOpenTerminalCall = true;
    try {
      openTerminalSession(this.orchestrator, orchestratorStore.activeGroupId);
    } finally {
      this.inOpenTerminalCall = false;
    }
  }

  ensureConnected() {
    if (!this.isConnected || this.hidden) {
      return;
    }

    if (this.terminalDisposed) {
      this.getScreen()?.replaceChildren();
      this.terminal = this.createTerminal();
      this.terminalDisposed = false;
      this.terminalOpened = false;
      this.bindTerminal();
    }

    if (this.orchestrator && this.orchestratorListenerCleanup.length === 0) {
      this.connectOrchestrator();
    }

    this.ensureTerminalOpen();
    this.lastFittedSize = null;
    this.fitScreen(true);
    if (this.terminalOpened) {
      (this.terminal as any).refresh?.(0, Math.max(0, this.terminal.rows - 1));
    }

    if (this.orchestrator?.vmStatus) {
      this.vmStatus = this.orchestrator.vmStatus;
    }
    this.updateStatus(this.vmStatus);

    if (this.connectedToWorkerTerminal) {
      this.syncPtyResizeNow();
      return;
    }

    if (this.vmStatus.error) {
      return;
    }

    if (
      !this.terminalAttachRequested ||
      (this.vmStatus.ready && this.attachRequestedBeforeReady)
    ) {
      this.bootRequested = false;
      this.terminalAttachRequested = false;
      this.attachRequestedBeforeReady = false;
      void this.startTerminal();
    }
  }

  getDialog(): HTMLDialogElement | null {
    const dialog = this.shadowRoot?.querySelector("dialog.terminal-dialog");
    return dialog instanceof HTMLDialogElement ? dialog : null;
  }

  isMinimized(): boolean {
    return this.windowMode === "minimized";
  }

  isWindowOpen(): boolean {
    if (this.hidden || !this.isConnected) {
      return false;
    }
    const dialog = this.getDialog();
    if (!dialog) {
      return false;
    }
    let popoverOpen = false;
    try {
      popoverOpen = Boolean(dialog.matches?.(":popover-open"));
    } catch {
      popoverOpen = false;
    }
    return Boolean(dialog.open || dialog.hasAttribute("open") || popoverOpen);
  }

  computeDefaultBounds(): TerminalDialogBounds {
    const vpW = (typeof window !== "undefined" && window.innerWidth) || 1280;
    const vpH = (typeof window !== "undefined" && window.innerHeight) || 800;

    if (vpW < 640) {
      const margin = 8;
      const maxWidth = Math.max(200, vpW - margin * 2);
      const minWidth = Math.min(MIN_TERMINAL_WINDOW_WIDTH, maxWidth);
      const width = Math.max(minWidth, maxWidth);
      const maxHeight = Math.max(180, vpH - 48 - margin);
      const height = Math.max(
        Math.min(MIN_TERMINAL_WINDOW_HEIGHT, maxHeight),
        Math.min(Math.round(vpH * 0.72), maxHeight),
      );
      const left = Math.max(0, Math.min(margin, Math.max(0, vpW - width)));
      const top = Math.max(8, Math.min(48, Math.max(8, vpH - height - margin)));
      return { left, top, width, height };
    }

    const maxDesktopWidth = Math.max(
      MIN_TERMINAL_WINDOW_WIDTH,
      Math.min(1080, vpW - 48),
    );
    const width = Math.max(
      MIN_TERMINAL_WINDOW_WIDTH,
      Math.min(Math.max(Math.round(vpW * 0.78), 1040), maxDesktopWidth),
    );
    const maxDesktopHeight = Math.max(
      MIN_TERMINAL_WINDOW_HEIGHT,
      Math.min(580, vpH - 96),
    );
    const height = Math.max(
      MIN_TERMINAL_WINDOW_HEIGHT,
      Math.min(Math.round(vpH * 0.62), maxDesktopHeight),
    );
    const left = Math.max(16, Math.round((vpW - width) / 2));
    const top = Math.max(48, Math.round((vpH - height) / 2));
    return { left, top, width, height };
  }

  clampBoundsToViewport(dialog: HTMLDialogElement) {
    if (this.windowMode !== "normal") {
      return;
    }

    const vpW = (typeof window !== "undefined" && window.innerWidth) || 1280;
    const vpH = (typeof window !== "undefined" && window.innerHeight) || 800;
    const margin = vpW < 640 ? 8 : 16;
    const maxW = Math.max(200, vpW - margin * 2);
    const maxH = Math.max(180, vpH - margin * 2);
    const minW = Math.min(MIN_TERMINAL_WINDOW_WIDTH, maxW);
    const minH = Math.min(MIN_TERMINAL_WINDOW_HEIGHT, maxH);

    const current = this.captureDialogBounds(dialog);
    const width = Math.max(minW, Math.min(current.width, maxW));
    const height = Math.max(minH, Math.min(current.height, maxH));
    const left = Math.max(
      0,
      Math.min(current.left, Math.max(0, vpW - width - margin)),
    );
    const top = Math.max(
      0,
      Math.min(current.top, Math.max(0, vpH - height - margin)),
    );

    const clamped: TerminalDialogBounds = {
      left: Math.round(left),
      top: Math.round(top),
      width: Math.round(width),
      height: Math.round(height),
    };
    dialog.style.left = `${clamped.left}px`;
    dialog.style.top = `${clamped.top}px`;
    dialog.style.width = `${clamped.width}px`;
    dialog.style.height = `${clamped.height}px`;
    dialog.style.bottom = "";
    this.savedBounds = clamped;
    this.scheduleFitAndResizeSync(false);
  }

  captureDialogBounds(dialog: HTMLDialogElement): TerminalDialogBounds {
    const rect = dialog.getBoundingClientRect();
    const fallback = this.savedBounds || this.computeDefaultBounds();
    const left =
      rect.width > 0
        ? rect.left
        : Number.isFinite(parseFloat(dialog.style.left))
          ? parseFloat(dialog.style.left)
          : fallback.left;
    const top =
      rect.height > 0
        ? rect.top
        : Number.isFinite(parseFloat(dialog.style.top))
          ? parseFloat(dialog.style.top)
          : fallback.top;
    const width =
      rect.width > 0
        ? rect.width
        : Number.isFinite(parseFloat(dialog.style.width))
          ? parseFloat(dialog.style.width)
          : fallback.width;
    const height =
      rect.height > 0
        ? rect.height
        : Number.isFinite(parseFloat(dialog.style.height))
          ? parseFloat(dialog.style.height)
          : fallback.height;
    return {
      left: Math.round(left),
      top: Math.round(top),
      width: Math.max(MIN_TERMINAL_WINDOW_WIDTH, Math.round(width)),
      height: Math.max(MIN_TERMINAL_WINDOW_HEIGHT, Math.round(height)),
    };
  }

  applyNormalBounds(dialog: HTMLDialogElement, bounds: TerminalDialogBounds) {
    dialog.style.left = `${Math.round(bounds.left)}px`;
    dialog.style.top = `${Math.round(bounds.top)}px`;
    dialog.style.width = `${Math.max(MIN_TERMINAL_WINDOW_WIDTH, Math.round(bounds.width))}px`;
    dialog.style.height = `${Math.max(MIN_TERMINAL_WINDOW_HEIGHT, Math.round(bounds.height))}px`;
    dialog.style.bottom = "";
  }

  bringToFront() {
    const dialog = this.getDialog();
    if (dialog) {
      dialog.style.zIndex = String(nextFloatingWindowZIndex());
    }
  }

  getFullscreenTarget(): HTMLElement | null {
    const surface = this.shadowRoot?.querySelector('[data-role="surface"]');
    if (surface instanceof HTMLElement) {
      return surface;
    }
    return this.getDialog();
  }

  isNativeDialogFullscreen(target: HTMLElement | null): boolean {
    if (!target || typeof document === "undefined") {
      return false;
    }
    const shadowFsEl = (this.shadowRoot as any)?.fullscreenElement ?? null;
    if (shadowFsEl === target) {
      return true;
    }
    try {
      if (target.matches?.(":fullscreen")) {
        return true;
      }
    } catch {
      /* ignore selector errors in non-browser runtimes */
    }
    const docFsEl =
      document.fullscreenElement ??
      (document as any).webkitFullscreenElement ??
      null;
    if (!docFsEl) {
      return false;
    }
    if (docFsEl === target || docFsEl === this) {
      return true;
    }
    let root: Node = this.getRootNode();
    while (typeof ShadowRoot !== "undefined" && root instanceof ShadowRoot) {
      if (docFsEl === root.host) {
        return true;
      }
      root = root.host.getRootNode();
    }
    return false;
  }

  exitNativeFullscreen() {
    if (typeof document === "undefined") {
      return;
    }
    const fsEl =
      (this.shadowRoot as any)?.fullscreenElement ??
      document.fullscreenElement ??
      (document as any).webkitFullscreenElement;
    if (!fsEl) {
      return;
    }
    const exit =
      document.exitFullscreen || (document as any).webkitExitFullscreen;
    if (typeof exit === "function") {
      try {
        Promise.resolve(exit.call(document)).catch(() => {
          /* ignore exitFullscreen failures */
        });
      } catch {
        /* ignore synchronous exitFullscreen errors */
      }
    }
  }

  resolveEffectiveTitlebar(): NormalizedWebVMKioskTitlebar {
    if (this.kioskOptions.titlebar) {
      return this.kioskOptions.titlebar;
    }
    const frameless = Boolean(this.kioskOptions.frameless);
    return {
      mode: frameless ? "hidden" : "visible",
      autoHide: false,
      autoHideDelayMs: 3000,
      revealOn: "edge",
      revealOnEdge: true,
      buttons: {
        audio: true,
        minimize: false,
        maximize: false,
        fullscreen: this.kioskOptions.allowFullscreen !== false,
        close: false,
        exit: false,
      },
    };
  }

  teardownTitlebarAutoHide() {
    if (this.autoHideTimer !== null) {
      clearTimeout(this.autoHideTimer);
      this.autoHideTimer = null;
    }
    this.autoHideCleanup?.();
    this.autoHideCleanup = null;
    this.removeAttribute("data-titlebar-hidden");
  }

  setupTitlebarAutoHide(delayMs: number, revealOnEdge: boolean) {
    this.teardownTitlebarAutoHide();
    const root = this.shadowRoot;
    const dialog = this.getDialog();
    const header = root?.querySelector(
      ".terminal__header",
    ) as HTMLElement | null;
    const revealZone = root?.querySelector(
      ".terminal__reveal-zone",
    ) as HTMLElement | null;
    if (!dialog || !header) {
      return;
    }
    let headerHovered = false;
    let headerFocused = false;
    const isInteracting = () => headerHovered || headerFocused;

    const clearTimer = () => {
      if (this.autoHideTimer !== null) {
        clearTimeout(this.autoHideTimer);
        this.autoHideTimer = null;
      }
    };
    const scheduleHide = () => {
      clearTimer();
      if (
        isInteracting() ||
        !this.kioskModeEnabled ||
        this.resolveEffectiveTitlebar().mode !== "auto-hide"
      ) {
        return;
      }
      this.autoHideTimer = setTimeout(() => {
        this.autoHideTimer = null;
        if (!isInteracting()) {
          this.setAttribute("data-titlebar-hidden", "true");
        }
      }, delayMs);
    };
    const revealBar = () => {
      this.removeAttribute("data-titlebar-hidden");
      scheduleHide();
    };

    const onHeaderEnter = () => {
      headerHovered = true;
      clearTimer();
      this.removeAttribute("data-titlebar-hidden");
    };
    const onHeaderLeave = () => {
      headerHovered = false;
      scheduleHide();
    };
    const onHeaderFocusIn = () => {
      headerFocused = true;
      clearTimer();
      this.removeAttribute("data-titlebar-hidden");
    };
    const onHeaderFocusOut = (ev: FocusEvent) => {
      const next = ev.relatedTarget as Node | null;
      if (!next || !header.contains(next)) {
        headerFocused = false;
        scheduleHide();
      }
    };
    const onRevealTrigger = () => {
      revealBar();
    };
    const onRevealClickTrigger = (ev: Event) => {
      ev.preventDefault();
      ev.stopPropagation();
      revealBar();
    };
    const onDialogPointerMove = (ev: PointerEvent) => {
      if (!revealOnEdge) {
        return;
      }
      const rect = dialog.getBoundingClientRect?.();
      const relY = rect ? ev.clientY - rect.top : ev.clientY;
      if (relY <= 12) {
        revealBar();
      }
    };

    header.addEventListener("pointerenter", onHeaderEnter);
    header.addEventListener("pointerleave", onHeaderLeave);
    header.addEventListener("focusin", onHeaderFocusIn);
    header.addEventListener("focusout", onHeaderFocusOut);
    if (revealOnEdge) {
      revealZone?.addEventListener("pointerenter", onRevealTrigger);
      dialog.addEventListener("pointermove", onDialogPointerMove);
    }
    revealZone?.addEventListener("pointerdown", onRevealClickTrigger);
    revealZone?.addEventListener("click", onRevealClickTrigger);

    this.autoHideCleanup = () => {
      header.removeEventListener("pointerenter", onHeaderEnter);
      header.removeEventListener("pointerleave", onHeaderLeave);
      header.removeEventListener("focusin", onHeaderFocusIn);
      header.removeEventListener("focusout", onHeaderFocusOut);
      revealZone?.removeEventListener("pointerenter", onRevealTrigger);
      revealZone?.removeEventListener("pointerdown", onRevealClickTrigger);
      revealZone?.removeEventListener("click", onRevealClickTrigger);
      dialog.removeEventListener("pointermove", onDialogPointerMove);
    };

    scheduleHide();
  }

  resolveDistroLabel(status?: VMStatusPayload): string {
    const effective = status ?? this.vmStatus;
    if (effective?.engine === "v86") {
      return "Alpine";
    }
    return effective?.distro === "debian" ? "Debian" : "Alpine";
  }

  getDefaultConsoleTitle(status?: VMStatusPayload): string {
    return `${this.resolveDistroLabel(status)} Console`;
  }

  setKioskMode(
    enabled: boolean,
    options: {
      frameless?: boolean;
      allowFullscreen?: boolean;
      allowExit?: boolean;
      titlebar?: NormalizedWebVMKioskTitlebar;
    } = {},
  ) {
    this.kioskModeEnabled = Boolean(enabled);
    this.kioskOptions = this.kioskModeEnabled ? { ...options } : {};
    const titleEl = this.shadowRoot?.querySelector(
      "#terminal-window-title",
    ) as HTMLElement | null;
    const revealZone = this.shadowRoot?.querySelector(
      ".terminal__reveal-zone",
    ) as HTMLElement | null;

    if (this.kioskModeEnabled) {
      const tb = this.resolveEffectiveTitlebar();
      this.setAttribute("data-kiosk", "true");
      this.setAttribute("data-kiosk-titlebar", tb.mode);
      if (tb.mode === "hidden") {
        this.setAttribute("data-kiosk-frameless", "true");
      } else {
        this.removeAttribute("data-kiosk-frameless");
      }
      if (titleEl) {
        titleEl.textContent = tb.title || this.getDefaultConsoleTitle();
      }
      if (revealZone) {
        revealZone.hidden = tb.mode !== "auto-hide";
      }
      if (tb.mode === "auto-hide") {
        this.setupTitlebarAutoHide(
          tb.autoHideDelayMs,
          tb.revealOn !== "click" && tb.revealOnEdge !== false,
        );
      } else {
        this.teardownTitlebarAutoHide();
      }
    } else {
      this.teardownTitlebarAutoHide();
      this.removeAttribute("data-kiosk");
      this.removeAttribute("data-kiosk-frameless");
      this.removeAttribute("data-kiosk-titlebar");
      if (titleEl) {
        titleEl.textContent = this.getDefaultConsoleTitle();
      }
      if (revealZone) {
        revealZone.hidden = true;
      }
    }
    if (this.kioskModeEnabled) {
      if (this.windowMode !== "maximized" && this.windowMode !== "fullscreen") {
        this.setWindowMode("maximized");
      } else {
        this.updateControlButtons();
      }
    } else {
      this.updateControlButtons();
    }
  }

  updateControlButtons() {
    const dialog = this.getDialog();
    if (!dialog) {
      return;
    }

    const isMin = this.windowMode === "minimized";
    const isMax = this.windowMode === "maximized";
    const isFs = this.windowMode === "fullscreen";
    const tb = this.kioskModeEnabled ? this.resolveEffectiveTitlebar() : null;

    dialog.classList.toggle("terminal-dialog--minimized", isMin);
    dialog.classList.toggle("terminal-dialog--maximized", isMax);
    dialog.classList.toggle("terminal-dialog--fullscreen", isFs);

    const minBtn = dialog.querySelector('[data-action="minimize"]');
    if (minBtn instanceof HTMLButtonElement) {
      minBtn.hidden = tb ? !tb.buttons.minimize : false;
      minBtn.setAttribute("aria-pressed", String(isMin));
      minBtn.setAttribute(
        "aria-label",
        isMin ? "Restore window" : "Minimize window",
      );
      minBtn.title = isMin ? "Restore" : "Minimize";
      setFloatingWindowControlIcon(minBtn, isMin ? "restore" : "minimize");
      minBtn.classList.toggle("terminal-dialog__btn--active", isMin);
    }

    const maxBtn = dialog.querySelector('[data-action="maximize"]');
    if (maxBtn instanceof HTMLButtonElement) {
      maxBtn.hidden = tb ? !tb.buttons.maximize : false;
      maxBtn.setAttribute("aria-pressed", String(isMax));
      maxBtn.setAttribute(
        "aria-label",
        isMax ? "Restore window" : "Maximize window",
      );
      maxBtn.title = isMax ? "Restore" : "Maximize";
      setFloatingWindowControlIcon(maxBtn, isMax ? "restore" : "maximize");
      maxBtn.classList.toggle("terminal-dialog__btn--active", isMax);
    }

    const fsBtn = dialog.querySelector('[data-action="fullscreen"]');
    if (fsBtn instanceof HTMLButtonElement) {
      fsBtn.hidden = tb ? !tb.buttons.fullscreen : false;
      fsBtn.setAttribute("aria-pressed", String(isFs));
      fsBtn.setAttribute(
        "aria-label",
        isFs ? "Exit full screen mode" : "Enter full screen mode",
      );
      fsBtn.title = isFs ? "Exit Full Screen" : "Full Screen";
      setFloatingWindowControlIcon(
        fsBtn,
        isFs ? "exit-fullscreen" : "fullscreen",
      );
      fsBtn.classList.toggle("terminal-dialog__btn--active", isFs);
    }

    const closeBtn = dialog.querySelector('[data-action="close"]');
    if (closeBtn instanceof HTMLButtonElement) {
      closeBtn.hidden = tb ? !tb.buttons.close : false;
      setFloatingWindowControlIcon(closeBtn, "close");
    }

    const audioBtn = dialog.querySelector('[data-action="toggle-audio"]');
    if (audioBtn instanceof HTMLButtonElement) {
      audioBtn.hidden = tb ? !tb.buttons.audio : false;
    }

    const exitBtn = dialog.querySelector('[data-action="kiosk-exit"]');
    if (exitBtn instanceof HTMLButtonElement) {
      exitBtn.hidden = tb ? !tb.buttons.exit : true;
      setFloatingWindowControlIcon(exitBtn, "restore");
    }

    this.updateAudioControlButton();
    this.updateUsbControlButton();
    this.updateBluetoothControlButton();
    this.updateSerialControlButton();
  }

  bindAudioStateEffect() {
    if (this.audioEffectCleanup) {
      this.audioEffectCleanup();
      this.audioEffectCleanup = null;
    }

    this.teardownTitlebarAutoHide();
    const host = getSharedAudioHost();
    const vmBus = host.getBus("vm");
    const disposeEffect = effect(() => {
      host.state.get();
      vmBus.muted.get();
      this.updateAudioControlButton();
    });
    const unsubHost = host.subscribe(() => {
      this.updateAudioControlButton();
    });
    this.audioEffectCleanup = () => {
      disposeEffect();
      unsubHost();
    };

    if (this.usbEffectCleanup) {
      this.usbEffectCleanup();
      this.usbEffectCleanup = null;
    }
    const usbHost = getSharedVmUsbHost();
    this.usbEffectCleanup = effect(() => {
      usbHost.connected.get();
      usbHost.ports.get();
      this.updateUsbControlButton();
    });
    this.updateUsbControlButton();

    if (this.bluetoothEffectCleanup) {
      this.bluetoothEffectCleanup();
      this.bluetoothEffectCleanup = null;
    }
    const btHost = getSharedVmBluetoothHost();
    this.bluetoothEffectCleanup = effect(() => {
      btHost.connected.get();
      btHost.scanning.get();
      btHost.connectedIds.get();
      this.updateBluetoothControlButton();
    });
    this.updateBluetoothControlButton();

    if (this.serialEffectCleanup) {
      this.serialEffectCleanup();
      this.serialEffectCleanup = null;
    }
    const serialHost = getSharedVmSerialHost();
    this.serialEffectCleanup = effect(() => {
      serialHost.connected.get();
      serialHost.ports.get();
      this.updateSerialControlButton();
    });
    this.updateSerialControlButton();
  }

  updateSerialControlButton() {
    const btn = this.shadowRoot?.querySelector('[data-action="open-serial"]');
    if (!(btn instanceof HTMLButtonElement)) {
      return;
    }
    const supported = isWebSerialSupported();
    const host = getSharedVmSerialHost();
    const connected = host.connected.get();
    const tb = this.kioskModeEnabled ? this.resolveEffectiveTitlebar() : null;
    const visible =
      supported && connected && (!tb || tb.buttons.serial !== false);
    btn.hidden = !visible;
    if (!visible) {
      this.serialPopover?.close();
    }
    setFloatingWindowControlIcon(btn, "serial");
    const attachedCount = host.ports.get().filter((p) => p.attached).length;
    btn.dataset.serialActive = attachedCount > 0 ? "true" : "false";
    btn.dataset.serialCount = String(attachedCount);
    const label =
      attachedCount > 0
        ? `WebVM Serial ports (${attachedCount} attached)`
        : "WebVM Serial ports";
    btn.setAttribute("aria-label", label);
    btn.title = label;
  }

  toggleSerialPopover(): boolean {
    if (!isWebSerialSupported() || !this.shadowRoot) {
      return false;
    }
    const host = getSharedVmSerialHost();
    if (!host.connected.get()) {
      return false;
    }
    if (!this.serialPopover) {
      this.serialPopover = new VmSerialPopover({
        doc: document,
        host,
      });
      this.shadowRoot.appendChild(this.serialPopover.element);
    }
    return this.serialPopover.toggle();
  }

  updateBluetoothControlButton() {
    const btn = this.shadowRoot?.querySelector(
      '[data-action="open-bluetooth"]',
    );
    if (!(btn instanceof HTMLButtonElement)) {
      return;
    }
    const supported = isWebBluetoothSupported();
    const host = getSharedVmBluetoothHost();
    const connected = host.connected.get();
    const tb = this.kioskModeEnabled ? this.resolveEffectiveTitlebar() : null;
    const visible =
      supported && connected && (!tb || tb.buttons.bluetooth !== false);
    btn.hidden = !visible;
    if (!visible) {
      this.bluetoothPopover?.close();
    }
    setFloatingWindowControlIcon(btn, "bluetooth");
    const scanning = host.scanning.get();
    const connectedCount = host.connectedIds.get().length;
    btn.dataset.btActive = scanning || connectedCount > 0 ? "true" : "false";
    btn.dataset.btCount = String(connectedCount);
    const label = scanning
      ? "WebVM Bluetooth devices (scanning…)"
      : connectedCount > 0
        ? `WebVM Bluetooth devices (${connectedCount} connected)`
        : "WebVM Bluetooth devices";
    btn.setAttribute("aria-label", label);
    btn.title = label;
  }

  toggleBluetoothPopover(): boolean {
    if (!isWebBluetoothSupported() || !this.shadowRoot) {
      return false;
    }
    const host = getSharedVmBluetoothHost();
    if (!host.connected.get()) {
      return false;
    }
    if (!this.bluetoothPopover) {
      this.bluetoothPopover = new VmBluetoothPopover({
        doc: document,
        host,
      });
      this.shadowRoot.appendChild(this.bluetoothPopover.element);
    }
    return this.bluetoothPopover.toggle();
  }

  updateUsbControlButton() {
    const btn = this.shadowRoot?.querySelector('[data-action="open-usb"]');
    if (!(btn instanceof HTMLButtonElement)) {
      return;
    }
    const supported = isWebUsbSupported();
    const host = getSharedVmUsbHost();
    const connected = host.connected.get();
    const tb = this.kioskModeEnabled ? this.resolveEffectiveTitlebar() : null;
    const visible = supported && connected && (!tb || tb.buttons.usb !== false);
    btn.hidden = !visible;
    if (!visible) {
      this.usbPopover?.close();
    }
    setFloatingWindowControlIcon(btn, "usb");
    const attachedCount = host.ports.get().filter((p) => p.attached).length;
    btn.dataset.usbActive = attachedCount > 0 ? "true" : "false";
    btn.dataset.usbCount = String(attachedCount);
    const label =
      attachedCount > 0
        ? `WebVM USB devices (${attachedCount} attached)`
        : "WebVM USB devices";
    btn.setAttribute("aria-label", label);
    btn.title = label;
  }

  toggleUsbPopover(): boolean {
    if (!isWebUsbSupported() || !this.shadowRoot) {
      return false;
    }
    const host = getSharedVmUsbHost();
    if (!host.connected.get()) {
      return false;
    }
    if (!this.usbPopover) {
      this.usbPopover = new VmUsbPopover({
        doc: document,
        host,
      });
      this.shadowRoot.appendChild(this.usbPopover.element);
    }
    return this.usbPopover.toggle();
  }

  updateAudioControlButton() {
    const btn = this.shadowRoot?.querySelector('[data-action="toggle-audio"]');
    if (!(btn instanceof HTMLButtonElement)) {
      return;
    }
    const host = getSharedAudioHost();
    const vmBus = host.getBus("vm");
    const hostState = host.state.get();
    const muted = vmBus.muted.get();

    if (hostState === "waiting") {
      btn.dataset.audioState = "waiting";
      btn.setAttribute("aria-pressed", "false");
      btn.setAttribute("aria-label", "Enable WebVM audio (click to unlock)");
      btn.title = "Click to unlock WebVM audio";
      setFloatingWindowControlIcon(btn, "audio-waiting");
      return;
    }

    if (muted) {
      btn.dataset.audioState = "muted";
      btn.setAttribute("aria-pressed", "true");
      btn.setAttribute("aria-label", "Unmute WebVM audio");
      btn.title = "Unmute WebVM audio";
      setFloatingWindowControlIcon(btn, "audio-muted");
      return;
    }

    btn.dataset.audioState = "unmuted";
    btn.setAttribute("aria-pressed", "false");
    btn.setAttribute("aria-label", "Mute WebVM audio");
    btn.title = "Mute WebVM audio";
    setFloatingWindowControlIcon(btn, "audio-on");
  }

  scheduleFitAndResizeSync(immediatePtySync = true) {
    this.lastFittedSize = null;
    if (
      !this.terminalOpened ||
      this.hidden ||
      this.windowMode === "minimized"
    ) {
      return;
    }

    this.fitScreen(true);
    if (immediatePtySync) {
      this.syncPtyResizeNow();
    }
    if (typeof requestAnimationFrame === "function") {
      if (
        this.pendingFitFrame !== null &&
        typeof cancelAnimationFrame === "function"
      ) {
        cancelAnimationFrame(this.pendingFitFrame);
      }
      this.pendingFitFrame = requestAnimationFrame(() => {
        this.pendingFitFrame = null;
        if (!this.hidden && this.windowMode !== "minimized") {
          this.fitScreen(true);
          if (immediatePtySync) {
            this.syncPtyResizeNow();
          }
        }
      });
    }
  }

  setWindowMode(nextMode: FloatingWindowMode) {
    const dialog = this.getDialog();
    if (!dialog || this.windowMode === nextMode) {
      return;
    }
    if (this.kioskModeEnabled) {
      const tbButtons = this.resolveEffectiveTitlebar().buttons;
      if (nextMode === "minimized" && !tbButtons.minimize) {
        return;
      }
      if (nextMode === "normal" && !tbButtons.maximize && !tbButtons.minimize) {
        return;
      }
    }

    const prevMode = this.windowMode;
    if (prevMode === "normal") {
      this.savedBounds = this.captureDialogBounds(dialog);
    }

    if (prevMode === "fullscreen" && nextMode !== "fullscreen") {
      this.nativeFullscreenActive = false;
      this.exitNativeFullscreen();
    }

    if (nextMode === "minimized") {
      if (prevMode === "maximized") {
        this.restoreModeAfterMinimize = "maximized";
      } else if (prevMode === "fullscreen") {
        this.restoreModeAfterMinimize = this.restoreModeAfterFullscreen;
      } else {
        this.restoreModeAfterMinimize = "normal";
      }
      this.windowMode = "minimized";
      this.updateControlButtons();
      registerMinimizedFloatingWindow(dialog);
      return;
    }

    if (nextMode === "maximized") {
      this.windowMode = "maximized";
      dialog.style.left = "0px";
      dialog.style.top = "0px";
      dialog.style.width = "";
      dialog.style.height = "";
      dialog.style.bottom = "";
      this.bringToFront();
      this.updateControlButtons();
      if (prevMode === "minimized") {
        unregisterMinimizedFloatingWindow(dialog);
      }
      this.scheduleFitAndResizeSync();
      return;
    }

    if (nextMode === "fullscreen") {
      this.restoreModeAfterFullscreen =
        prevMode === "maximized" ? "maximized" : "normal";
      this.windowMode = "fullscreen";
      dialog.style.left = "0px";
      dialog.style.top = "0px";
      dialog.style.width = "";
      dialog.style.height = "";
      dialog.style.bottom = "";
      this.bringToFront();
      this.updateControlButtons();
      if (prevMode === "minimized") {
        unregisterMinimizedFloatingWindow(dialog);
      }
      const fsTarget = this.getFullscreenTarget();
      const req =
        fsTarget?.requestFullscreen ||
        (fsTarget as any)?.webkitRequestFullscreen;
      if (fsTarget && typeof req === "function") {
        try {
          Promise.resolve(req.call(fsTarget))
            .then(() => {
              if (
                this.windowMode === "fullscreen" &&
                this.isNativeDialogFullscreen(fsTarget)
              ) {
                this.nativeFullscreenActive = true;
                this.scheduleFitAndResizeSync();
                this.terminal.focus();
              }
            })
            .catch(() => {
              /* CSS fullscreen remains active as fallback */
            });
        } catch {
          /* CSS fullscreen remains active as fallback */
        }
      }
      this.scheduleFitAndResizeSync();
      this.terminal.focus();
      return;
    }

    // Restoring to normal
    this.windowMode = "normal";
    this.updateControlButtons();
    if (prevMode === "minimized") {
      unregisterMinimizedFloatingWindow(dialog);
    }
    const bounds = this.savedBounds || this.computeDefaultBounds();
    this.savedBounds = bounds;
    this.applyNormalBounds(dialog, bounds);
    this.bringToFront();
    this.scheduleFitAndResizeSync();
  }

  openDialogAtCurrentMode() {
    const dialog = this.getDialog();
    if (!dialog) {
      return;
    }

    if (!this.savedBounds) {
      this.savedBounds = this.computeDefaultBounds();
    }

    if (this.windowMode === "normal" && !dialog.style.left) {
      this.applyNormalBounds(dialog, this.savedBounds);
    }

    openNonModalPopoverDialog(dialog);

    if (this.windowMode === "minimized") {
      this.setWindowMode(this.restoreModeAfterMinimize);
    } else {
      this.bringToFront();
      this.updateControlButtons();
    }
  }

  showWindow() {
    this.hidden = false;
    this.removeAttribute("hidden");

    if (this.isConnected) {
      this.openDialogAtCurrentMode();
      this.ensureConnected();
    }
  }

  hideWindow() {
    const dialog = this.getDialog();
    if (dialog) {
      if (this.windowMode === "fullscreen") {
        this.nativeFullscreenActive = false;
        this.exitNativeFullscreen();
        this.windowMode = this.restoreModeAfterFullscreen;
        if (this.windowMode === "normal") {
          const bounds = this.savedBounds || this.computeDefaultBounds();
          this.savedBounds = bounds;
          this.applyNormalBounds(dialog, bounds);
        }
      } else if (this.windowMode === "minimized") {
        unregisterMinimizedFloatingWindow(dialog);
        this.windowMode = this.restoreModeAfterMinimize;
        if (this.windowMode === "normal") {
          const bounds = this.savedBounds || this.computeDefaultBounds();
          this.savedBounds = bounds;
          this.applyNormalBounds(dialog, bounds);
        }
      }
      this.updateControlButtons();
      closeNonModalPopoverDialog(dialog);
    }

    this.hidden = true;
    this.setAttribute("hidden", "hidden");
  }

  bindEventListeners() {
    const root = this.shadowRoot;
    if (!root) {
      return;
    }

    this.domListenersAbortController?.abort();
    const listenerController = new AbortController();
    this.domListenersAbortController = listenerController;
    const { signal } = listenerController;

    const dialog = this.getDialog();
    const header = root.querySelector(
      ".terminal__header",
    ) as HTMLElement | null;

    dialog?.addEventListener(
      "pointerdown",
      () => {
        this.bringToFront();
      },
      { signal },
    );

    root.querySelector('[data-action="open-usb"]')?.addEventListener(
      "click",
      () => {
        this.toggleUsbPopover();
      },
      { signal },
    );

    root.querySelector('[data-action="open-bluetooth"]')?.addEventListener(
      "click",
      () => {
        this.toggleBluetoothPopover();
      },
      { signal },
    );

    root.querySelector('[data-action="open-serial"]')?.addEventListener(
      "click",
      () => {
        this.toggleSerialPopover();
      },
      { signal },
    );

    root.querySelector('[data-action="toggle-audio"]')?.addEventListener(
      "click",
      () => {
        const host = getSharedAudioHost();
        const vmBus = host.getBus("vm");
        if (host.state.get() === "waiting") {
          vmBus.setMuted(false);
          void host.resume({ create: true });
        } else {
          const nextMuted = vmBus.toggleMuted();
          if (!nextMuted) {
            void host.resume({ create: true });
          }
        }
        this.updateAudioControlButton();
      },
      { signal },
    );

    root.querySelector('[data-action="minimize"]')?.addEventListener(
      "click",
      () => {
        if (this.windowMode === "minimized") {
          this.setWindowMode(this.restoreModeAfterMinimize);
        } else {
          this.setWindowMode("minimized");
        }
      },
      { signal },
    );

    root.querySelector('[data-action="maximize"]')?.addEventListener(
      "click",
      () => {
        if (this.windowMode === "maximized") {
          this.setWindowMode("normal");
        } else {
          this.setWindowMode("maximized");
        }
      },
      { signal },
    );

    root.querySelector('[data-action="fullscreen"]')?.addEventListener(
      "click",
      () => {
        if (this.windowMode === "fullscreen") {
          this.setWindowMode(this.restoreModeAfterFullscreen);
        } else {
          this.setWindowMode("fullscreen");
        }
      },
      { signal },
    );

    root.querySelector('[data-action="close"]')?.addEventListener(
      "click",
      () => {
        this.hideWindow();
        this.dispatchEvent(
          new CustomEvent("shadow-claw-terminal-close-request", {
            bubbles: true,
            composed: true,
          }),
        );
      },
      { signal },
    );

    root.querySelector('[data-action="kiosk-exit"]')?.addEventListener(
      "click",
      () => {
        this.dispatchEvent(
          new CustomEvent("shadow-claw-kiosk-exit-request", {
            bubbles: true,
            composed: true,
          }),
        );
      },
      { signal },
    );

    if (dialog && header) {
      let dragState: {
        pointerId: number;
        startX: number;
        startY: number;
        originLeft: number;
        originTop: number;
        fromMaximized: boolean;
        moved: boolean;
      } | null = null;
      let suppressMinimizedHeaderClick = false;

      header.addEventListener(
        "pointerdown",
        (ev: PointerEvent) => {
          if (
            (ev.target as HTMLElement | null)?.closest(
              ".terminal__controls, a",
            ) ||
            this.kioskModeEnabled
          ) {
            return;
          }
          this.bringToFront();
          if (
            this.windowMode === "minimized" ||
            this.windowMode === "fullscreen" ||
            this.kioskModeEnabled
          ) {
            dragState = null;
            return;
          }
          const bounds = this.captureDialogBounds(dialog);
          dragState = {
            pointerId: ev.pointerId,
            startX: ev.clientX,
            startY: ev.clientY,
            originLeft: bounds.left,
            originTop: bounds.top,
            fromMaximized: this.windowMode === "maximized",
            moved: false,
          };
          dialog.classList.add("terminal-dialog--dragging");
          try {
            header.setPointerCapture?.(ev.pointerId);
          } catch {
            /* ignore pointer capture errors in synthetic events */
          }
        },
        { signal },
      );

      header.addEventListener(
        "pointermove",
        (ev: PointerEvent) => {
          if (!dragState || ev.pointerId !== dragState.pointerId) {
            return;
          }
          const dx = ev.clientX - dragState.startX;
          const dy = ev.clientY - dragState.startY;
          if (
            dragState.fromMaximized &&
            Math.hypot(dx, dy) >= DRAG_RESTORE_THRESHOLD_PX
          ) {
            dragState.moved = true;
            suppressMinimizedHeaderClick = true;
            const saved = this.savedBounds || this.computeDefaultBounds();
            const vpW =
              (typeof window !== "undefined" && window.innerWidth) || 1280;
            const vpH =
              (typeof window !== "undefined" && window.innerHeight) || 800;
            const restoredLeft = Math.min(
              Math.max(0, vpW - 80),
              Math.max(
                0,
                ev.clientX - Math.min(saved.width * 0.5, saved.width - 40),
              ),
            );
            const restoredTop = Math.min(
              Math.max(0, vpH - 40),
              Math.max(0, ev.clientY - 14),
            );
            this.savedBounds = {
              ...saved,
              left: Math.round(restoredLeft),
              top: Math.round(restoredTop),
            };
            this.setWindowMode("normal");
            dragState.originLeft = restoredLeft;
            dragState.originTop = restoredTop;
            dragState.startX = ev.clientX;
            dragState.startY = ev.clientY;
            dragState.fromMaximized = false;
            return;
          }
          if (dragState.fromMaximized) {
            return;
          }
          if (Math.hypot(dx, dy) >= DRAG_RESTORE_THRESHOLD_PX) {
            dragState.moved = true;
            suppressMinimizedHeaderClick = true;
          }
          const vpW =
            (typeof window !== "undefined" && window.innerWidth) || 1280;
          const vpH =
            (typeof window !== "undefined" && window.innerHeight) || 800;
          const maxX = Math.max(0, vpW - 80);
          const maxY = Math.max(0, vpH - 40);
          const nextLeft = Math.min(
            maxX,
            Math.max(0, dragState.originLeft + dx),
          );
          const nextTop = Math.min(maxY, Math.max(0, dragState.originTop + dy));
          dialog.style.left = `${Math.round(nextLeft)}px`;
          dialog.style.top = `${Math.round(nextTop)}px`;
        },
        { signal },
      );

      const finishHeaderDrag = (ev: PointerEvent) => {
        if (!dragState || ev.pointerId !== dragState.pointerId) {
          return;
        }
        dialog.classList.remove("terminal-dialog--dragging");
        if (dragState.moved && this.windowMode === "normal") {
          this.savedBounds = this.captureDialogBounds(dialog);
        }
        dragState = null;
        try {
          header.releasePointerCapture?.(ev.pointerId);
        } catch {
          /* ignore release errors */
        }
      };

      header.addEventListener("pointerup", finishHeaderDrag, { signal });
      header.addEventListener("pointercancel", finishHeaderDrag, { signal });

      header.addEventListener(
        "click",
        (ev: MouseEvent) => {
          if (
            (ev.target as HTMLElement | null)?.closest(
              ".terminal__controls, a",
            ) ||
            this.kioskModeEnabled
          ) {
            return;
          }
          if (suppressMinimizedHeaderClick) {
            suppressMinimizedHeaderClick = false;
            return;
          }
          if (this.windowMode === "minimized") {
            this.setWindowMode(this.restoreModeAfterMinimize);
          }
        },
        { signal },
      );

      header.addEventListener(
        "dblclick",
        (ev: MouseEvent) => {
          if (
            (ev.target as HTMLElement | null)?.closest(
              ".terminal__controls, a",
            ) ||
            this.kioskModeEnabled
          ) {
            return;
          }
          if (this.windowMode === "minimized") {
            this.setWindowMode(this.restoreModeAfterMinimize);
          } else if (this.windowMode === "fullscreen") {
            this.setWindowMode(this.restoreModeAfterFullscreen);
          } else if (this.windowMode === "maximized") {
            this.setWindowMode("normal");
          } else {
            this.setWindowMode("maximized");
          }
        },
        { signal },
      );

      let resizeState: {
        dir: ResizeDirection;
        pointerId: number;
        startX: number;
        startY: number;
        startLeft: number;
        startTop: number;
        startW: number;
        startH: number;
        handleEl: HTMLElement;
      } | null = null;

      const applyResizeFromPointer = (
        clientX: number,
        clientY: number,
        immediatePtySync = false,
      ) => {
        if (!resizeState) {
          return;
        }
        const dx = clientX - resizeState.startX;
        const dy = clientY - resizeState.startY;
        const { dir, startLeft, startTop, startW, startH } = resizeState;

        let newLeft = startLeft;
        let newTop = startTop;
        let newW = startW;
        let newH = startH;

        if (dir.includes("e")) {
          newW = Math.max(MIN_TERMINAL_WINDOW_WIDTH, startW + dx);
        }
        if (dir.includes("s")) {
          newH = Math.max(MIN_TERMINAL_WINDOW_HEIGHT, startH + dy);
        }
        if (dir.includes("w")) {
          const right = startLeft + startW;
          newW = Math.max(MIN_TERMINAL_WINDOW_WIDTH, startW - dx);
          newLeft = right - newW;
        }
        if (dir.includes("n")) {
          const bottom = startTop + startH;
          newH = Math.max(MIN_TERMINAL_WINDOW_HEIGHT, startH - dy);
          newTop = bottom - newH;
        }

        const bounds: TerminalDialogBounds = {
          left: Math.round(newLeft),
          top: Math.round(newTop),
          width: Math.round(newW),
          height: Math.round(newH),
        };
        this.applyNormalBounds(dialog, bounds);
        this.savedBounds = bounds;
        this.scheduleFitAndResizeSync(immediatePtySync);
      };

      for (const dir of RESIZE_DIRECTIONS) {
        const handle = dialog.querySelector(
          `[data-resize="${dir}"]`,
        ) as HTMLElement | null;
        if (!handle) {
          continue;
        }

        handle.addEventListener(
          "pointerdown",
          (ev: PointerEvent) => {
            if (this.windowMode !== "normal") {
              return;
            }
            ev.stopPropagation();
            this.bringToFront();
            const bounds = this.captureDialogBounds(dialog);
            resizeState = {
              dir,
              pointerId: ev.pointerId,
              startX: ev.clientX,
              startY: ev.clientY,
              startLeft: bounds.left,
              startTop: bounds.top,
              startW: bounds.width,
              startH: bounds.height,
              handleEl: handle,
            };
            try {
              handle.setPointerCapture?.(ev.pointerId);
            } catch {
              /* ignore pointer capture errors */
            }
          },
          { signal },
        );

        handle.addEventListener(
          "pointermove",
          (ev: PointerEvent) => {
            if (
              !resizeState ||
              resizeState.handleEl !== handle ||
              ev.pointerId !== resizeState.pointerId
            ) {
              return;
            }
            applyResizeFromPointer(ev.clientX, ev.clientY, false);
          },
          { signal },
        );

        const finishResize = (ev: PointerEvent) => {
          if (
            !resizeState ||
            resizeState.handleEl !== handle ||
            ev.pointerId !== resizeState.pointerId
          ) {
            return;
          }
          applyResizeFromPointer(ev.clientX, ev.clientY, true);
          try {
            handle.releasePointerCapture?.(ev.pointerId);
          } catch {
            /* ignore pointer capture release errors */
          }
          resizeState = null;
        };

        handle.addEventListener("pointerup", finishResize, { signal });
        handle.addEventListener("pointercancel", finishResize, { signal });
      }

      const handleDocFullscreenChange = () => {
        const fsTarget = this.getFullscreenTarget();
        if (
          this.windowMode === "fullscreen" &&
          this.nativeFullscreenActive &&
          !this.isNativeDialogFullscreen(fsTarget)
        ) {
          this.nativeFullscreenActive = false;
          this.setWindowMode(this.restoreModeAfterFullscreen);
        }
      };

      const fsTargetEl = this.getFullscreenTarget();
      fsTargetEl?.addEventListener(
        "fullscreenchange",
        handleDocFullscreenChange,
        { signal },
      );
      fsTargetEl?.addEventListener(
        "webkitfullscreenchange",
        handleDocFullscreenChange,
        { signal },
      );
      root.addEventListener("fullscreenchange", handleDocFullscreenChange, {
        signal,
      });
      root.addEventListener(
        "webkitfullscreenchange",
        handleDocFullscreenChange,
        { signal },
      );
      document.addEventListener("fullscreenchange", handleDocFullscreenChange, {
        signal,
      });
      document.addEventListener(
        "webkitfullscreenchange",
        handleDocFullscreenChange,
        { signal },
      );

      document.addEventListener(
        "keydown",
        (ev: KeyboardEvent) => {
          if (
            ev.key === "Escape" &&
            this.windowMode === "fullscreen" &&
            !this.isNativeDialogFullscreen(this.getFullscreenTarget())
          ) {
            ev.preventDefault();
            this.setWindowMode(this.restoreModeAfterFullscreen);
          }
        },
        { signal },
      );

      window.addEventListener(
        "resize",
        () => {
          layoutMinimizedFloatingWindows();
          if (this.windowMode === "normal" && !this.hidden) {
            this.clampBoundsToViewport(dialog);
          } else if (
            this.windowMode === "maximized" ||
            this.windowMode === "fullscreen"
          ) {
            this.scheduleFitAndResizeSync();
          }
        },
        { signal },
      );

      window.addEventListener(
        "shadow-claw-theme-change",
        (ev: Event) => {
          const nextTheme = (ev as CustomEvent<{ theme?: ResolvedTheme }>)
            ?.detail?.theme;
          if (nextTheme === "light" || nextTheme === "dark") {
            this.applyTheme(nextTheme);
          } else {
            this.applyTheme(this.resolveCurrentTheme());
          }
        },
        { signal },
      );
    }

    root
      .querySelector('[data-action="clear"]')
      ?.addEventListener("click", () => this.clearOutput(), { signal });

    root
      .querySelector('[data-action="interrupt"]')
      ?.addEventListener("click", () => this.interrupt(), { signal });

    root.querySelector('[data-role="screen"]')?.addEventListener(
      "click",
      () => {
        this.terminal.focus();
      },
      { signal },
    );

    const keysBar = root.querySelector('[data-role="keys"]');
    if (keysBar) {
      // Keep focus on xterm when pressing toolbar modifier/special keys
      keysBar.addEventListener(
        "mousedown",
        (event) => {
          event.preventDefault();
        },
        { signal },
      );

      keysBar
        .querySelectorAll<HTMLButtonElement>("[data-modifier]")
        .forEach((btn) => {
          btn.addEventListener(
            "click",
            () => {
              const mod = btn.dataset.modifier;
              if (mod === "ctrl" || mod === "alt") {
                this.toggleModifier(mod);
                this.terminal.focus();
              }
            },
            { signal },
          );
        });

      keysBar
        .querySelectorAll<HTMLButtonElement>("[data-key]")
        .forEach((btn) => {
          btn.addEventListener(
            "click",
            () => {
              const keyId = btn.dataset.key as TerminalSpecialKeyId | undefined;
              if (keyId) {
                this.sendSpecialKey(keyId);
                this.terminal.focus();
              }
            },
            { signal },
          );
        });
    }
  }

  fitScreen(force = false) {
    if (
      !this.terminalOpened ||
      this.hidden ||
      this.windowMode === "minimized"
    ) {
      return;
    }
    const screen = this.getScreen();
    if (!screen) {
      return;
    }
    const width = screen.clientWidth;
    const height = screen.clientHeight;
    if (width <= 0 || height <= 0) {
      return;
    }
    if (
      !force &&
      this.lastFittedSize &&
      this.lastFittedSize.width === width &&
      this.lastFittedSize.height === height
    ) {
      return;
    }
    this.lastFittedSize = { width, height };
    fitTerminal(this.terminal, screen);
  }

  bindResizeObserver() {
    this.screenResizeObserver?.disconnect();
    this.screenResizeObserver = null;

    if (typeof ResizeObserver === "undefined") {
      return;
    }

    const screen = this.getScreen();
    if (!screen) {
      return;
    }

    this.screenResizeObserver = new ResizeObserver(() => {
      if (
        !this.terminalOpened ||
        this.hidden ||
        this.windowMode === "minimized"
      ) {
        return;
      }
      if (typeof requestAnimationFrame === "function") {
        if (this.pendingFitFrame !== null) {
          return;
        }
        this.pendingFitFrame = requestAnimationFrame(() => {
          this.pendingFitFrame = null;
          this.fitScreen();
        });
      } else {
        this.fitScreen();
      }
    });

    this.screenResizeObserver.observe(screen);
  }

  toggleModifier(mod: "ctrl" | "alt") {
    this.modifiers[mod] = !this.modifiers[mod];
    this.syncModifierButtons();
  }

  clearModifiers() {
    if (!this.modifiers.ctrl && !this.modifiers.alt) {
      return;
    }
    this.modifiers.ctrl = false;
    this.modifiers.alt = false;
    this.syncModifierButtons();
  }

  syncModifierButtons() {
    const root = this.shadowRoot;
    if (!root) {
      return;
    }

    for (const mod of ["ctrl", "alt"] as const) {
      const btn = root.querySelector(`[data-modifier="${mod}"]`);
      if (btn instanceof HTMLButtonElement) {
        btn.setAttribute("aria-pressed", String(this.modifiers[mod]));
      }
    }
  }

  sendSpecialKey(keyId: TerminalSpecialKeyId) {
    const seq = TERMINAL_SPECIAL_KEYS[keyId];
    if (!seq || !this.orchestrator || !this.connectedToWorkerTerminal) {
      return;
    }
    sendTerminalInput(this.orchestrator, seq);
  }

  syncPtyResizeNow() {
    if (!this.orchestrator || !this.connectedToWorkerTerminal) {
      return;
    }
    if (this.terminal.cols > 0 && this.terminal.rows > 0) {
      resizeTerminalSession(
        this.orchestrator,
        this.terminal.cols,
        this.terminal.rows,
      );
    }
  }

  schedulePtyResize(cols: number, rows: number) {
    if (!this.orchestrator || !this.connectedToWorkerTerminal) {
      return;
    }
    if (this.pendingResizeTimer !== null) {
      clearTimeout(this.pendingResizeTimer);
    }
    this.pendingResizeTimer = setTimeout(() => {
      this.pendingResizeTimer = null;
      if (this.orchestrator && this.connectedToWorkerTerminal) {
        resizeTerminalSession(this.orchestrator, cols, rows);
      }
    }, RESIZE_DEBOUNCE_MS);
  }

  clearOutput() {
    this.pendingOutputBuffer = "";
    this.terminal.clear();
  }

  connectOrchestrator() {
    if (!this.orchestrator) {
      return;
    }

    while (this.orchestratorListenerCleanup.length > 0) {
      this.orchestratorListenerCleanup.pop()?.();
    }

    const statusListener = (status: VMStatusPayload) => {
      this.vmStatus = status;
      this.updateStatus(status);

      if (
        !this.hidden &&
        !status.error &&
        !this.connectedToWorkerTerminal &&
        !this.inOpenTerminalCall
      ) {
        if (!this.terminalAttachRequested) {
          this.attachSession();
        } else if (status.ready && this.attachRequestedBeforeReady) {
          this.attachRequestedBeforeReady = false;
          this.inOpenTerminalCall = true;
          try {
            openTerminalSession(
              this.orchestrator,
              orchestratorStore.activeGroupId,
            );
          } finally {
            this.inOpenTerminalCall = false;
          }
        }
      }
    };

    const outputListener = ({ chunk }: { chunk: string }) => {
      this.appendOutput(chunk);
    };

    const openedListener = () => {
      this.connectedToWorkerTerminal = true;
      this.terminalAttachRequested = false;
      this.attachRequestedBeforeReady = false;
      this.ensureTerminalOpen();
      this.fitScreen(true);
      this.updateStatus(this.vmStatus);
      this.syncPtyResizeNow();
      this.terminal.focus();
    };

    const closedListener = (payload?: {
      ok?: boolean;
      exited?: boolean;
      bootMode?: string;
    }) => {
      this.bootRequested = false;
      this.connectedToWorkerTerminal = false;
      this.terminalAttachRequested = false;
      this.attachRequestedBeforeReady = false;
      this.needsClearOnNextAttach = true;
      this.clearModifiers();
      this.updateStatus(this.vmStatus);

      if (payload?.exited) {
        this.clearOutput();
        this.hideWindow();
        this.dispatchEvent(
          new CustomEvent("shadow-claw-terminal-close-request", {
            bubbles: true,
            composed: true,
          }),
        );
      }
    };

    const errorListener = ({ error }: { error: string }) => {
      this.bootRequested = false;
      this.connectedToWorkerTerminal = false;
      this.terminalAttachRequested = false;
      this.attachRequestedBeforeReady = false;
      this.clearModifiers();
      this.vmStatus = {
        ...this.vmStatus,
        error: typeof error === "string" ? error : "WebVM terminal error",
      };

      this.updateStatus(this.vmStatus);
    };

    this.orchestrator.events.on("vm-status", statusListener);
    this.orchestrator.events.on("vm-terminal-output", outputListener);
    this.orchestrator.events.on("vm-terminal-opened", openedListener);
    this.orchestrator.events.on("vm-terminal-closed", closedListener);
    this.orchestrator.events.on("vm-terminal-error", errorListener);

    const registerCleanup = (fn: () => void) => {
      this.orchestratorListenerCleanup.push(fn);
      this.addCleanup(fn);
    };

    registerCleanup(() =>
      this.orchestrator?.events?.off?.("vm-status", statusListener),
    );
    registerCleanup(() =>
      this.orchestrator?.events?.off?.("vm-terminal-output", outputListener),
    );
    registerCleanup(() =>
      this.orchestrator?.events?.off?.("vm-terminal-opened", openedListener),
    );
    registerCleanup(() =>
      this.orchestrator?.events?.off?.("vm-terminal-closed", closedListener),
    );
    registerCleanup(() =>
      this.orchestrator?.events?.off?.("vm-terminal-error", errorListener),
    );

    this.vmStatus = this.orchestrator.vmStatus || this.vmStatus;
    this.updateStatus(this.vmStatus);
  }

  getScreen() {
    const screen = this.shadowRoot?.querySelector('[data-role="screen"]');
    return screen instanceof HTMLElement ? screen : null;
  }

  interrupt() {
    if (this.orchestrator && this.connectedToWorkerTerminal) {
      sendTerminalInput(this.orchestrator, "\u0003");
    }
  }

  updateStatus(status: VMStatusPayload) {
    const root = this.shadowRoot;
    if (!root) {
      return;
    }

    const statusEl = root.querySelector('[data-role="status"]');
    const interruptButton = root.querySelector('[data-action="interrupt"]');

    if (
      !(statusEl instanceof HTMLElement) ||
      !(interruptButton instanceof HTMLButtonElement)
    ) {
      return;
    }

    const engineLabel =
      status.engine === "v86"
        ? "v86"
        : status.engine === "unkernel"
          ? "Unkernel"
          : "";
    const distroLabel = this.resolveDistroLabel(status);
    const titleEl = root.querySelector("#terminal-window-title");
    const customKioskTitle = this.kioskModeEnabled
      ? this.resolveEffectiveTitlebar().title
      : "";
    if (titleEl instanceof HTMLElement && !customKioskTitle) {
      titleEl.textContent = this.getDefaultConsoleTitle(status);
    }

    if (status.ready) {
      statusEl.dataset.state = "ready";
      statusEl.textContent = this.connectedToWorkerTerminal
        ? engineLabel
          ? `Connected to ${distroLabel} WebVM (${engineLabel})`
          : `Connected to ${distroLabel} WebVM`
        : "WebVM ready. Connecting terminal...";
    } else if (status.error) {
      statusEl.dataset.state = "error";
      renderWebVMError(
        statusEl,
        engineLabel
          ? `WebVM (${engineLabel}) unavailable: `
          : "WebVM unavailable: ",
        status.error,
      );
    } else {
      statusEl.dataset.state = "booting";
      statusEl.textContent = status.booting
        ? engineLabel
          ? `Booting WebVM (${engineLabel})...`
          : "Booting WebVM..."
        : "Waiting for WebVM...";
    }

    const canSendInput = Boolean(
      status.ready && this.connectedToWorkerTerminal,
    );
    interruptButton.disabled = !canSendInput;

    root.querySelectorAll<HTMLButtonElement>("[data-key]").forEach((btn) => {
      btn.disabled = !canSendInput;
    });
  }

  async startTerminal() {
    const status = this.vmStatus;

    if (!this.orchestrator) {
      this.updateStatus({
        ready: false,
        booting: false,
        bootAttempted: false,
        error: "Terminal bridge is unavailable.",
      });
      return;
    }

    if (status.ready) {
      this.attachSession();
      return;
    }

    if (status.error) {
      this.updateStatus(status);
      return;
    }

    if (!this.bootRequested) {
      this.bootRequested = true;
      this.attachSession();
    }

    if (!this.isConnected || !this.connectedToWorkerTerminal) {
      this.updateStatus(this.vmStatus);
      return;
    }

    this.attachSession();
  }
}

defineElement("shadow-claw-terminal", ShadowClawTerminal);
