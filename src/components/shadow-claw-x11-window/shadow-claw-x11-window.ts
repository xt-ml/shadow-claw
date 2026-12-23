// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 ShadowClaw contributors

import xserverPkg from "x11/lib/xserver";
import messagePortPkg from "x11/browser/messageport-stream";
import ShadowClawElement, { defineElement } from "../shadow-claw-element.js";
import {
  DRAG_RESTORE_THRESHOLD_PX,
  RESIZE_DIRECTIONS,
  closeNonModalPopoverDialog,
  layoutMinimizedFloatingWindows,
  nextFloatingWindowZIndex,
  openNonModalPopoverDialog,
  registerMinimizedFloatingWindow,
  setFloatingWindowControlIcon,
  unregisterMinimizedFloatingWindow,
  type FloatingWindowMode,
  type ResizeDirection,
} from "../common/floating-window-controls.js";
import {
  MIN_X11_WINDOW_HEIGHT,
  MIN_X11_WINDOW_WIDTH,
  RootlessX11Presenter,
  type X11WindowInfo,
  type XServerLike,
} from "./utils/rootless-x11-presenter.js";
import type {
  X11InteractAction,
  X11InteractResult,
  X11WindowScreenshotData,
  X11WindowSnapshot,
} from "../../subsystems/worker/types.js";
import type {
  NormalizedWebVMDragAndDrop,
  NormalizedWebVMKeyboard,
  NormalizedWebVMKioskTitlebar,
} from "../../utils/webvm-config.js";
import type {
  VMStageFileInput,
  VMStagedFileResult,
} from "../../shell/vm-stage-files.js";
import { X11XdndBridge } from "./utils/x11-xdnd-bridge.js";
import {
  X11InputProxy,
  shouldPreventX11BrowserShortcut,
} from "./utils/x11-input-proxy.js";
import { X11OnScreenKeyboard } from "./utils/x11-osk.js";
import {
  X11LauncherPanel,
  type X11LauncherHandler,
} from "./utils/x11-launcher-panel.js";
import { VmUsbPopover } from "../common/vm-usb-popover.js";
import {
  getSharedVmUsbHost,
  isWebUsbSupported,
} from "../../utils/vm-usb-host.js";
import { VmBluetoothPopover } from "../common/vm-bluetooth-popover.js";
import {
  getSharedVmBluetoothHost,
  isWebBluetoothSupported,
} from "../../utils/vm-bluetooth-host.js";
import { VmSerialPopover } from "../common/vm-serial-popover.js";
import {
  getSharedVmSerialHost,
  isWebSerialSupported,
} from "../../utils/vm-serial-host.js";
import type {
  DesktopAppLaunchResult,
  DesktopAppSummary,
} from "../../shell/desktop-apps.js";
import {
  attachKioskHandleController,
  type KioskHandleController,
} from "./utils/kiosk-handle-controller.js";
import {
  attachX11WindowMoreMenu,
  type X11WindowMoreMenuController,
} from "./utils/x11-window-more-menu.js";
import { installX11XInput2Extension } from "./utils/x11-xinput2-extension.js";
import { installX11XkbExtension } from "./utils/x11-xkb-extension.js";
import { getSharedAudioHost } from "../../utils/audio.js";
import { effect } from "../../utils/signals.js";
import shadowClawX11WindowStyles from "./shadow-claw-x11-window.css" with { type: "css" };
import shadowClawX11WindowTemplate from "./shadow-claw-x11-window.html" with { type: "html" };

export interface X11LauncherOptions {
  showIcons?: boolean;
  /** Called with stderr/exit details when an app fails to start. */
  onError?: (result: DesktopAppLaunchResult, app: DesktopAppSummary) => void;
  /** Called when a Terminal=true app needs the interactive terminal opened. */
  onNeedTerminal?: (
    result: DesktopAppLaunchResult,
    app: DesktopAppSummary,
  ) => void;
}

const LAUNCH_FOCUS_POLL_MS = 250;
const LAUNCH_FOCUS_TIMEOUT_MS = 12_000;

export type X11StageFilesHandler = (options: {
  files: VMStageFileInput[];
  stagingDir?: string;
  persistToWorkspace?: boolean;
  maxFileBytes?: number;
  maxTotalBytes?: number;
  maxFilesPerDrop?: number;
}) => Promise<VMStagedFileResult[]>;

const DEFAULT_DRAG_AND_DROP_CONFIG: NormalizedWebVMDragAndDrop = {
  enabled: true,
  mode: "xdnd",
  stagingDir: "/home/user/drops",
  persistToWorkspace: false,
  maxFileBytes: 100 * 1024 * 1024,
  maxTotalBytes: 256 * 1024 * 1024,
  maxFilesPerDrop: 50,
  allowTextDrop: true,
  showImportButton: "auto",
};

const DEFAULT_KEYBOARD_CONFIG: NormalizedWebVMKeyboard = {
  virtualKeyboard: "auto",
  showToolbar: "auto",
  showToggleButton: "auto",
  unicodeKeymap: true,
  captureShortcuts: true,
  layout: "en",
};

async function readFileAsUint8Array(file: File): Promise<Uint8Array> {
  if (typeof file.arrayBuffer === "function") {
    return new Uint8Array(await file.arrayBuffer());
  }
  if (typeof Response === "function") {
    try {
      return new Uint8Array(await new Response(file).arrayBuffer());
    } catch {
      /* fallback to FileReader */
    }
  }
  if (typeof FileReader === "function") {
    return await new Promise<Uint8Array>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        resolve(
          reader.result instanceof ArrayBuffer
            ? new Uint8Array(reader.result)
            : new Uint8Array(0),
        );
      };
      reader.onerror = () =>
        reject(reader.error ?? new Error("Failed reading file"));
      reader.readAsArrayBuffer(file);
    });
  }
  return new Uint8Array(0);
}

const { XServer } = xserverPkg;
const { MessagePortStream } = messagePortPkg;

const elementName = "shadow-claw-x11-window";
const DEFAULT_SERVER_WIDTH = 1280;
const DEFAULT_SERVER_HEIGHT = 800;
const FALLBACK_HEADER_HEIGHT = 40;
const POPUP_VIEWPORT_MARGIN_PX = 4;
const DEFAULT_X11_SCREENSHOT_MAX_BYTES = 10 * 1024 * 1024;
const JPEG_FALLBACK_QUALITY = 0.85;

type WindowMode = FloatingWindowMode;
type WindowEntryMode = WindowMode | "popup";

function getPopupDefaultLabel(role?: string): string {
  switch (role) {
    case "tooltip":
      return "X11 tooltip";
    case "listbox":
      return "X11 dropdown options";
    case "region":
      return "X11 floating panel";
    default:
      return "X11 popup menu";
  }
}

interface SavedWindowBounds {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface X11KioskConfig {
  enabled: boolean;
  frameless?: boolean;
  allowFullscreen?: boolean;
  allowExit?: boolean;
  windowMatch?: string;
  titlebar?: NormalizedWebVMKioskTitlebar;
}

interface DialogEntry {
  windowId: number;
  isPopup: boolean;
  isKioskPrimary?: boolean;
  title: string;
  dialog: HTMLElement;
  surface?: HTMLDivElement;
  header?: HTMLElement;
  stage?: HTMLDivElement;
  body?: HTMLDivElement;
  titleEl?: HTMLHeadingElement;
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D | null;
  importBtn?: HTMLButtonElement;
  appsBtn?: HTMLButtonElement;
  keyboardBtn?: HTMLButtonElement;
  usbBtn?: HTMLButtonElement;
  bluetoothBtn?: HTMLButtonElement;
  serialBtn?: HTMLButtonElement;
  moreBtn?: HTMLButtonElement;
  moreMenu?: HTMLDivElement;
  moreMenuController?: X11WindowMoreMenuController | null;
  audioBtn?: HTMLButtonElement;
  minBtn?: HTMLButtonElement;
  maxBtn?: HTMLButtonElement;
  fsBtn?: HTMLButtonElement;
  closeBtn?: HTMLButtonElement;
  exitBtn?: HTMLButtonElement;
  kioskPill?: HTMLDivElement;
  pillReveal?: HTMLButtonElement;
  pillImportBtn?: HTMLButtonElement;
  pillAppsBtn?: HTMLButtonElement;
  pillKeyboardBtn?: HTMLButtonElement;
  pillUsbBtn?: HTMLButtonElement;
  pillBluetoothBtn?: HTMLButtonElement;
  pillSerialBtn?: HTMLButtonElement;
  pillAudioBtn?: HTMLButtonElement;
  pillMinBtn?: HTMLButtonElement;
  pillMaxBtn?: HTMLButtonElement;
  pillFsBtn?: HTMLButtonElement;
  pillCloseBtn?: HTMLButtonElement;
  pillExitBtn?: HTMLButtonElement;
  revealZone?: HTMLDivElement;
  inputProxy?: X11InputProxy;
  osk?: X11OnScreenKeyboard;
  oskArmed?: boolean;
  oskActivitySinceArm?: boolean;
  nativeKeyboardSeen?: boolean;
  oskFallbackTimer?: ReturnType<typeof setTimeout> | null;
  dropOverlay?: HTMLDivElement;
  dropOverlayText?: HTMLSpanElement;
  dropNotice?: HTMLDivElement;
  dropNoticeTimer?: ReturnType<typeof setTimeout> | null;
  fileInput?: HTMLInputElement;
  autoHideTimer?: ReturnType<typeof setTimeout> | null;
  autoHideCleanup?: (() => void) | null;
  pillAutoHideTimer?: ReturnType<typeof setTimeout> | null;
  pillAutoHideCleanup?: (() => void) | null;
  kioskHandleController?: KioskHandleController | null;
  audioEffectCleanup?: (() => void) | null;
  usbEffectCleanup?: (() => void) | null;
  bluetoothEffectCleanup?: (() => void) | null;
  serialEffectCleanup?: (() => void) | null;
  mode: WindowEntryMode;
  restoreModeAfterMinimize: "normal" | "maximized";
  restoreModeAfterFullscreen: "normal" | "maximized";
  savedBounds: SavedWindowBounds;
  nativeFullscreenActive: boolean;
  isManualResizing?: boolean;
  lastAutoSyncedBodyWidth?: number;
  preOskWidth?: number;
  cleanup: () => void;
}

/**
 * Renders rootless X11 top-level windows as non-modal popover `<dialog>`
 * elements backed by HTML5 `<canvas>` surfaces.
 */
export class ShadowClawX11Window extends ShadowClawElement {
  static styles = shadowClawX11WindowStyles;
  static template = shadowClawX11WindowTemplate;

  private server:
    (XServerLike & { addClientStream?: (s: unknown) => unknown }) | null = null;
  private presenter: RootlessX11Presenter | null = null;
  private xdndBridge: X11XdndBridge | null = null;
  private readonly dialogs = new Map<number, DialogEntry>();
  private cascadeIndex = 0;
  private activeWindowId: number | null = null;
  private documentPointerCleanup: (() => void) | null = null;
  private windowBlurCleanup: (() => void) | null = null;
  private viewportInsetCleanup: (() => void) | null = null;
  private pendingPointerMove: {
    windowId: number;
    localX: number;
    localY: number;
  } | null = null;
  private pendingPointerMoveFrame = 0;
  private pendingPointerMoveIsTimeout = false;
  private pointerMoveLeadingActive = false;
  private nativeKeyboardOpen = false;
  private kioskConfig: X11KioskConfig | null = null;
  private dragAndDropConfig: NormalizedWebVMDragAndDrop = {
    ...DEFAULT_DRAG_AND_DROP_CONFIG,
  };
  private keyboardConfig: NormalizedWebVMKeyboard = {
    ...DEFAULT_KEYBOARD_CONFIG,
  };
  private stageFilesHandler: X11StageFilesHandler | null = null;
  private launcherHandler: X11LauncherHandler | null = null;
  private launcherOptions: X11LauncherOptions = {};
  private launcherPanel: X11LauncherPanel | null = null;
  private usbPopover: VmUsbPopover | null = null;
  private bluetoothPopover: VmBluetoothPopover | null = null;
  private serialPopover: VmSerialPopover | null = null;
  private launchFocusTimer: ReturnType<typeof setInterval> | null = null;
  private launchFocusIntentVersion = 0;
  private pendingLaunchFocus: {
    windowIds: Set<number>;
    intentVersion: number;
  } | null = null;

  constructor() {
    super();
  }

  connectedCallback(): void {
    /* Template is attached by ShadowClawElement constructor */
  }

  disconnectedCallback(): void {
    if (this.launchFocusTimer) {
      clearInterval(this.launchFocusTimer);
      this.launchFocusTimer = null;
    }
    this.launcherPanel?.dispose();
    this.launcherPanel = null;
    this.usbPopover?.dispose();
    this.usbPopover = null;
    this.bluetoothPopover?.dispose();
    this.bluetoothPopover = null;
    this.serialPopover?.dispose();
    this.serialPopover = null;
    this.pendingLaunchFocus = null;
    this.teardownPresenter();
    super.disconnectedCallback();
  }

  setBackdropEnabled(enabled: boolean): void {
    this.toggleAttribute("backdrop", Boolean(enabled));
  }

  isBackdropEnabled(): boolean {
    return this.hasAttribute("backdrop");
  }

  setKioskConfig(config: X11KioskConfig | null): void {
    this.kioskConfig = config && config.enabled ? { ...config } : null;
    this.toggleAttribute("data-kiosk", Boolean(this.kioskConfig));
    this.syncKioskWindows();
  }

  setDragAndDropConfig(
    config: Partial<NormalizedWebVMDragAndDrop> | null,
  ): void {
    this.dragAndDropConfig = {
      ...DEFAULT_DRAG_AND_DROP_CONFIG,
      ...(config ?? {}),
    };
    this.syncEntryFeatureControls();
  }

  setKeyboardConfig(config: Partial<NormalizedWebVMKeyboard> | null): void {
    this.keyboardConfig = {
      ...DEFAULT_KEYBOARD_CONFIG,
      ...(config ?? {}),
    };
    this.presenter?.setUnicodeKeymapEnabled(this.keyboardConfig.unicodeKeymap);
    for (const entry of this.dialogs.values()) {
      entry.inputProxy?.setCaptureShortcuts(
        this.keyboardConfig.captureShortcuts,
      );
      entry.osk?.setLayout(this.keyboardConfig.layout);
    }
    this.syncEntryFeatureControls();
  }

  setStageFilesHandler(handler: X11StageFilesHandler | null): void {
    this.stageFilesHandler = handler;
  }

  /**
   * Provide (or clear) the `.desktop` launcher backend. When set, an "Apps"
   * button is shown on window headers and in the kiosk pill (the latter only
   * when `kiosk.titlebar.buttons` includes `"apps"`).
   */
  setLauncherHandler(
    handler: X11LauncherHandler | null,
    options: X11LauncherOptions = {},
  ): void {
    this.launcherHandler = handler;
    this.launcherOptions = { ...options };
    if (this.launcherPanel) {
      this.launcherPanel.dispose();
      this.launcherPanel = null;
    }
    this.syncEntryFeatureControls();
  }

  hasLauncher(): boolean {
    return this.launcherHandler !== null;
  }

  isLauncherOpen(): boolean {
    return Boolean(this.launcherPanel?.isOpen());
  }

  /** Toggle the application launcher popover. Returns false when unavailable. */
  toggleLauncher(): boolean {
    if (!this.launcherHandler || !this.shadowRoot) {
      return false;
    }
    if (!this.launcherPanel) {
      this.launcherPanel = new X11LauncherPanel({
        doc: document,
        handler: this.launcherHandler,
        showIcons: this.launcherOptions.showIcons,
        onAnnounce: (msg) => this.announceStatus(msg),
        onLaunchStarted: () => {
          this.pendingLaunchFocus = {
            windowIds: new Set(
              Array.from(this.dialogs.values())
                .filter((e) => !e.isPopup)
                .map((e) => e.windowId),
            ),
            intentVersion: this.launchFocusIntentVersion,
          };
        },
        onLaunched: (result) => {
          this.announceStatus(`Launched ${result.name ?? result.id}`);
          const pending = this.pendingLaunchFocus;
          this.pendingLaunchFocus = null;
          if (result.mode === "gui") {
            this.focusNewWindowAfterLaunch(
              pending?.windowIds ?? new Set(),
              pending?.intentVersion ?? this.launchFocusIntentVersion,
            );
          }
        },
        onError: (result, app) => {
          this.pendingLaunchFocus = null;
          this.announceStatus(`${app.name} failed to start`);
          this.launcherOptions.onError?.(result, app);
        },
        onNeedTerminal: (result, app) => {
          this.launcherOptions.onNeedTerminal?.(result, app);
        },
      });
      this.shadowRoot.appendChild(this.launcherPanel.element);
    }
    void this.launcherPanel.toggle();
    return true;
  }

  /** Toggle the WebVM USB devices popover. Returns false when unsupported. */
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
        onAnnounce: (msg) => this.announceStatus(msg),
      });
      this.shadowRoot.appendChild(this.usbPopover.element);
    }
    return this.usbPopover.toggle();
  }

  /** Toggle the WebVM Bluetooth devices popover. Returns false when unsupported. */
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
        onAnnounce: (msg) => this.announceStatus(msg),
      });
      this.shadowRoot.appendChild(this.bluetoothPopover.element);
    }
    return this.bluetoothPopover.toggle();
  }

  /** Toggle the WebVM Serial ports popover. Returns false when unsupported. */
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
        onAnnounce: (msg) => this.announceStatus(msg),
      });
      this.shadowRoot.appendChild(this.serialPopover.element);
    }
    return this.serialPopover.toggle();
  }

  /**
   * After a launch begins, focus the first newly mapped normal window once.
   * Never steals focus again after the user clicks elsewhere.
   */
  private focusNewWindowAfterLaunch(
    knownWindowIds: Set<number>,
    intentVersion: number,
  ): void {
    if (this.launchFocusTimer) {
      clearInterval(this.launchFocusTimer);
      this.launchFocusTimer = null;
    }
    const startedAt = Date.now();
    const stop = () => {
      if (this.launchFocusTimer) {
        clearInterval(this.launchFocusTimer);
        this.launchFocusTimer = null;
      }
    };
    this.launchFocusTimer = setInterval(() => {
      if (this.launchFocusIntentVersion !== intentVersion) {
        stop();
        return;
      }
      const fresh = Array.from(this.dialogs.values()).find(
        (e) => !e.isPopup && !knownWindowIds.has(e.windowId),
      );
      if (fresh) {
        stop();
        if (fresh.mode === "minimized") {
          this.setWindowMode(fresh, fresh.restoreModeAfterMinimize);
        }
        this.bringToFront(fresh.dialog, fresh.windowId);
        this.focusCanvasSilently(fresh.canvas);
        return;
      }
      if (Date.now() - startedAt > LAUNCH_FOCUS_TIMEOUT_MS) {
        stop();
      }
    }, LAUNCH_FOCUS_POLL_MS);
  }

  hasOpenNormalWindow(): boolean {
    return Array.from(this.dialogs.values()).some((e) => !e.isPopup);
  }

  toggleVirtualKeyboard(windowId?: number): boolean {
    const entry =
      (windowId !== undefined ? this.dialogs.get(windowId) : undefined) ??
      (this.activeWindowId !== null
        ? this.dialogs.get(this.activeWindowId)
        : undefined) ??
      Array.from(this.dialogs.values()).find((e) => !e.isPopup);
    if (!entry || entry.isPopup) {
      return false;
    }
    if (entry.mode === "minimized") {
      this.setWindowMode(entry, entry.restoreModeAfterMinimize);
    }
    this.bringToFront(entry.dialog, entry.windowId);
    return this.toggleEntryKeyboard(entry);
  }

  openImportPicker(windowId?: number): boolean {
    const entry =
      (windowId !== undefined ? this.dialogs.get(windowId) : undefined) ??
      (this.activeWindowId !== null
        ? this.dialogs.get(this.activeWindowId)
        : undefined) ??
      Array.from(this.dialogs.values()).find((e) => !e.isPopup);
    if (!entry || entry.isPopup || !this.dragAndDropConfig.enabled) {
      return false;
    }
    entry.fileInput?.click();
    return true;
  }

  private focusCanvasSilently(canvas: HTMLCanvasElement): void {
    canvas.classList.add("x11-dialog__canvas--pointer-focused");
    canvas.focus?.({ preventScroll: true });
  }

  focusKioskWindow(): void {
    const entry = Array.from(this.dialogs.values()).find(
      (candidate) => candidate.isKioskPrimary && !candidate.isPopup,
    );
    if (entry) {
      this.bringToFront(entry.dialog, entry.windowId);
      this.focusCanvasSilently(entry.canvas);
    }
  }

  private matchesKioskPrimary(entry: DialogEntry): boolean {
    if (!this.kioskConfig?.enabled || entry.isPopup) {
      return false;
    }
    const match = this.kioskConfig.windowMatch?.trim();
    if (match) {
      return entry.title.toLowerCase().includes(match.toLowerCase());
    }
    for (const candidate of this.dialogs.values()) {
      if (!candidate.isPopup && candidate.isKioskPrimary) {
        return candidate.windowId === entry.windowId;
      }
    }
    return true;
  }

  private resolveEntryTitlebar(
    kioskConfig: X11KioskConfig | null = this.kioskConfig,
  ): NormalizedWebVMKioskTitlebar {
    if (kioskConfig?.titlebar) {
      return kioskConfig.titlebar;
    }
    const frameless = Boolean(kioskConfig?.frameless);
    const allowFs = kioskConfig?.allowFullscreen !== false;
    const allowExit = kioskConfig?.allowExit !== false;
    return {
      mode: frameless ? "hidden" : "visible",
      autoHide: false,
      autoHideDelayMs: 3000,
      revealOn: "edge",
      revealOnEdge: true,
      buttons: {
        audio: false,
        minimize: false,
        maximize: false,
        fullscreen: allowFs,
        close: false,
        exit: frameless ? allowExit : false,
      },
    };
  }

  private teardownAutoHide(entry: DialogEntry): void {
    if (entry.autoHideTimer !== null && entry.autoHideTimer !== undefined) {
      clearTimeout(entry.autoHideTimer);
      entry.autoHideTimer = null;
    }
    entry.autoHideCleanup?.();
    entry.autoHideCleanup = null;
    entry.dialog.classList.remove("x11-dialog--titlebar-hidden");

    if (
      entry.pillAutoHideTimer !== null &&
      entry.pillAutoHideTimer !== undefined
    ) {
      clearTimeout(entry.pillAutoHideTimer);
      entry.pillAutoHideTimer = null;
    }
    entry.pillAutoHideCleanup?.();
    entry.pillAutoHideCleanup = null;
    entry.kioskHandleController?.dispose();
    entry.kioskHandleController = null;
    entry.kioskPill?.classList.remove("x11-kiosk-pill--autohidden");
    entry.kioskPill?.removeAttribute("data-handle-style");
    entry.kioskPill?.removeAttribute("data-open");
    entry.kioskPill?.removeAttribute("data-edge");
    if (entry.pillReveal) {
      entry.pillReveal.hidden = true;
    }
  }

  private setupAutoHide(
    entry: DialogEntry,
    delayMs: number,
    revealOnEdge: boolean,
  ): void {
    this.teardownAutoHide(entry);
    const header = entry.header;
    if (!header) {
      return;
    }
    let headerHovered = false;
    let headerFocused = false;

    const isInteracting = () => headerHovered || headerFocused;
    const clearTimer = () => {
      if (entry.autoHideTimer !== null && entry.autoHideTimer !== undefined) {
        clearTimeout(entry.autoHideTimer);
        entry.autoHideTimer = null;
      }
    };
    const scheduleHide = () => {
      clearTimer();
      if (
        isInteracting() ||
        !entry.isKioskPrimary ||
        !this.kioskConfig?.enabled ||
        this.resolveEntryTitlebar().mode !== "auto-hide"
      ) {
        return;
      }
      entry.autoHideTimer = setTimeout(() => {
        entry.autoHideTimer = null;
        if (!isInteracting()) {
          entry.dialog.classList.add("x11-dialog--titlebar-hidden");
        }
      }, delayMs);
    };
    const revealBar = () => {
      entry.dialog.classList.remove("x11-dialog--titlebar-hidden");
      scheduleHide();
    };

    const onHeaderEnter = () => {
      headerHovered = true;
      clearTimer();
      entry.dialog.classList.remove("x11-dialog--titlebar-hidden");
    };
    const onHeaderLeave = () => {
      headerHovered = false;
      scheduleHide();
    };
    const onHeaderFocusIn = () => {
      headerFocused = true;
      clearTimer();
      entry.dialog.classList.remove("x11-dialog--titlebar-hidden");
    };
    const onHeaderFocusOut = (ev: FocusEvent) => {
      const next = ev.relatedTarget as Node | null;
      if (!next || !header.contains(next)) {
        headerFocused = false;
        scheduleHide();
      }
    };
    const onRevealEdgeTrigger = () => {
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
      const rect = entry.dialog.getBoundingClientRect?.();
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
      entry.revealZone?.addEventListener("pointerenter", onRevealEdgeTrigger);
      entry.dialog.addEventListener("pointermove", onDialogPointerMove);
    }
    entry.revealZone?.addEventListener("pointerdown", onRevealClickTrigger);
    entry.revealZone?.addEventListener("click", onRevealClickTrigger);

    entry.autoHideCleanup = () => {
      header.removeEventListener("pointerenter", onHeaderEnter);
      header.removeEventListener("pointerleave", onHeaderLeave);
      header.removeEventListener("focusin", onHeaderFocusIn);
      header.removeEventListener("focusout", onHeaderFocusOut);
      entry.revealZone?.removeEventListener(
        "pointerenter",
        onRevealEdgeTrigger,
      );
      entry.revealZone?.removeEventListener(
        "pointerdown",
        onRevealClickTrigger,
      );
      entry.revealZone?.removeEventListener("click", onRevealClickTrigger);
      entry.dialog.removeEventListener("pointermove", onDialogPointerMove);
    };

    scheduleHide();
  }

  private setupPillAutoHide(
    entry: DialogEntry,
    delayMs: number,
    revealOnEdge: boolean,
  ): void {
    this.teardownAutoHide(entry);
    const pill = entry.kioskPill;
    const revealBtn = entry.pillReveal;
    if (!pill || !revealBtn) {
      return;
    }

    let pillHovered = false;
    let pillFocused = false;
    const isInteracting = () => (revealOnEdge && pillHovered) || pillFocused;

    const clearTimer = () => {
      if (
        entry.pillAutoHideTimer !== null &&
        entry.pillAutoHideTimer !== undefined
      ) {
        clearTimeout(entry.pillAutoHideTimer);
        entry.pillAutoHideTimer = null;
      }
    };

    const scheduleHide = () => {
      clearTimer();
      const tb = this.resolveEntryTitlebar();
      if (
        isInteracting() ||
        !entry.isKioskPrimary ||
        !this.kioskConfig?.enabled ||
        tb.mode !== "hidden" ||
        !tb.autoHide
      ) {
        return;
      }
      entry.pillAutoHideTimer = setTimeout(() => {
        entry.pillAutoHideTimer = null;
        if (!isInteracting()) {
          pill.classList.add("x11-kiosk-pill--autohidden");
          revealBtn.hidden = false;
        }
      }, delayMs);
    };

    const revealPill = () => {
      pill.classList.remove("x11-kiosk-pill--autohidden");
      revealBtn.hidden = true;
      scheduleHide();
    };

    const onPillEnter = () => {
      pillHovered = true;
      if (revealOnEdge) {
        clearTimer();
        pill.classList.remove("x11-kiosk-pill--autohidden");
        revealBtn.hidden = true;
      }
    };
    const onPillLeave = () => {
      pillHovered = false;
      scheduleHide();
    };
    const onPillFocusIn = () => {
      pillFocused = true;
      clearTimer();
      pill.classList.remove("x11-kiosk-pill--autohidden");
      revealBtn.hidden = true;
    };
    const onPillFocusOut = (ev: FocusEvent) => {
      const next = ev.relatedTarget as Node | null;
      if (!next || !pill.contains(next)) {
        pillFocused = false;
        scheduleHide();
      }
    };
    const onPillInteract = () => {
      scheduleHide();
    };
    const onRevealPointerDown = (ev: Event) => {
      ev.preventDefault();
      ev.stopPropagation();
      revealPill();
    };
    const onRevealPointerEnter = () => {
      if (revealOnEdge) {
        revealPill();
      }
    };

    pill.addEventListener("pointerenter", onPillEnter);
    pill.addEventListener("pointerleave", onPillLeave);
    pill.addEventListener("focusin", onPillFocusIn);
    pill.addEventListener("focusout", onPillFocusOut);
    pill.addEventListener("click", onPillInteract);
    revealBtn.addEventListener("pointerdown", onRevealPointerDown);
    revealBtn.addEventListener("click", onRevealPointerDown);
    if (revealOnEdge) {
      revealBtn.addEventListener("pointerenter", onRevealPointerEnter);
    }

    entry.pillAutoHideCleanup = () => {
      pill.removeEventListener("pointerenter", onPillEnter);
      pill.removeEventListener("pointerleave", onPillLeave);
      pill.removeEventListener("focusin", onPillFocusIn);
      pill.removeEventListener("focusout", onPillFocusOut);
      pill.removeEventListener("click", onPillInteract);
      revealBtn.removeEventListener("pointerdown", onRevealPointerDown);
      revealBtn.removeEventListener("click", onRevealPointerDown);
      revealBtn.removeEventListener("pointerenter", onRevealPointerEnter);
    };

    pill.classList.remove("x11-kiosk-pill--autohidden");
    revealBtn.hidden = true;
    scheduleHide();
  }

  private setPillButtonLabel(
    btn: HTMLButtonElement | undefined,
    text: string,
  ): void {
    const label = btn?.querySelector(".x11-kiosk-pill__label");
    if (label) {
      label.textContent = text;
    }
  }

  private updateEntryAudioButton(entry: DialogEntry): void {
    const buttons = [entry.audioBtn, entry.pillAudioBtn].filter(
      (b): b is HTMLButtonElement => Boolean(b),
    );
    if (buttons.length === 0) {
      return;
    }
    const host = getSharedAudioHost();
    const vmBus = host.getBus("vm");
    const hostState = host.state.get();
    const muted = vmBus.muted.get();
    for (const btn of buttons) {
      if (hostState === "waiting") {
        btn.dataset.audioState = "waiting";
        btn.setAttribute("aria-pressed", "false");
        btn.setAttribute("aria-label", "Enable WebVM audio (click to unlock)");
        btn.title = "Click to unlock WebVM audio";
        setFloatingWindowControlIcon(btn, "audio-waiting");
        if (btn === entry.pillAudioBtn) {
          this.setPillButtonLabel(btn, "Unlock audio");
        }
        continue;
      }
      if (muted) {
        btn.dataset.audioState = "muted";
        btn.setAttribute("aria-pressed", "true");
        btn.setAttribute("aria-label", "Unmute WebVM audio");
        btn.title = "Unmute WebVM audio";
        setFloatingWindowControlIcon(btn, "audio-muted");
        if (btn === entry.pillAudioBtn) {
          this.setPillButtonLabel(btn, "Unmute audio");
        }
        continue;
      }
      btn.dataset.audioState = "unmuted";
      btn.setAttribute("aria-pressed", "false");
      btn.setAttribute("aria-label", "Mute WebVM audio");
      btn.title = "Mute WebVM audio";
      setFloatingWindowControlIcon(btn, "audio-on");
      if (btn === entry.pillAudioBtn) {
        this.setPillButtonLabel(btn, "Mute audio");
      }
    }
  }

  private isTouchOrNarrowViewport(): boolean {
    if (typeof window === "undefined") {
      return false;
    }
    const coarse =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(pointer: coarse)").matches;
    const touchPoints =
      typeof navigator !== "undefined" && (navigator.maxTouchPoints ?? 0) > 0;
    const narrow =
      typeof window.innerWidth === "number" &&
      window.innerWidth > 0 &&
      window.innerWidth <= 900;
    return coarse || touchPoints || narrow;
  }

  private computeEntryFeatureButtons(entry: DialogEntry): {
    showImport: boolean;
    showKeyboard: boolean;
    showApps: boolean;
  } {
    const hasLauncher = this.launcherHandler !== null;
    const touchOrNarrow = this.isTouchOrNarrowViewport();
    if (entry.isKioskPrimary && this.kioskConfig?.enabled) {
      const tb = this.resolveEntryTitlebar();
      const showImport = Boolean(
        this.dragAndDropConfig.enabled &&
        this.dragAndDropConfig.showImportButton !== "never" &&
        (tb.buttons.import === true ||
          (tb.buttons.import === undefined &&
            this.dragAndDropConfig.showImportButton === "always")),
      );
      const showKeyboard = Boolean(
        this.keyboardConfig.virtualKeyboard !== "off" &&
        this.keyboardConfig.showToggleButton !== "never" &&
        (this.keyboardConfig.showToggleButton === "always" ||
          (tb.buttons.keyboard !== false &&
            (tb.buttons.keyboard === true ||
              (this.keyboardConfig.showToggleButton === "auto" &&
                touchOrNarrow)))),
      );
      const showApps = hasLauncher && tb.buttons.apps === true;
      return { showImport, showKeyboard, showApps };
    }

    const showImport = Boolean(
      this.dragAndDropConfig.enabled &&
      this.dragAndDropConfig.showImportButton !== "never",
    );
    const showKeyboard = Boolean(
      this.keyboardConfig.virtualKeyboard !== "off" &&
      this.keyboardConfig.showToggleButton !== "never",
    );
    return { showImport, showKeyboard, showApps: hasLauncher };
  }

  private computeEntryUsbVisible(entry: DialogEntry): boolean {
    if (!isWebUsbSupported() || !getSharedVmUsbHost().connected.get()) {
      return false;
    }
    if (entry.isKioskPrimary && this.kioskConfig?.enabled) {
      const tb = this.resolveEntryTitlebar();
      return tb.buttons.usb !== false;
    }
    return true;
  }

  private updateEntryUsbButton(entry: DialogEntry): void {
    if (!isWebUsbSupported() || !getSharedVmUsbHost().connected.get()) {
      this.usbPopover?.close();
    }
    const visible = this.computeEntryUsbVisible(entry);
    const attachedCount = getSharedVmUsbHost()
      .ports.get()
      .filter((p) => p.attached).length;
    const labelText = attachedCount > 0 ? `USB (${attachedCount})` : "USB";
    const menuLabelText =
      attachedCount > 0 ? `WebUSB (${attachedCount})` : "WebUSB";
    const titleText =
      attachedCount > 0
        ? `WebVM USB devices (${attachedCount} attached)`
        : "WebVM USB devices";
    for (const btn of [entry.usbBtn, entry.pillUsbBtn]) {
      if (!btn) continue;
      btn.hidden = !visible;
      btn.dataset.usbActive = attachedCount > 0 ? "true" : "false";
      btn.dataset.usbCount = String(attachedCount);
      btn.setAttribute("aria-label", titleText);
      btn.title = titleText;
      if (btn === entry.pillUsbBtn) {
        this.setPillButtonLabel(btn, labelText);
      } else {
        const moreLabel = btn.querySelector(".x11-dialog__more-label");
        if (moreLabel) moreLabel.textContent = menuLabelText;
      }
    }
    entry.moreMenuController?.syncVisibility();
  }

  private computeEntryBluetoothVisible(entry: DialogEntry): boolean {
    if (
      !isWebBluetoothSupported() ||
      !getSharedVmBluetoothHost().connected.get()
    ) {
      return false;
    }
    if (entry.isKioskPrimary && this.kioskConfig?.enabled) {
      const tb = this.resolveEntryTitlebar();
      return tb.buttons.bluetooth !== false;
    }
    return true;
  }

  private updateEntryBluetoothButton(entry: DialogEntry): void {
    if (
      !isWebBluetoothSupported() ||
      !getSharedVmBluetoothHost().connected.get()
    ) {
      this.bluetoothPopover?.close();
    }
    const visible = this.computeEntryBluetoothVisible(entry);
    const host = getSharedVmBluetoothHost();
    const scanning = host.scanning.get();
    const connectedCount = host.connectedIds.get().length;
    const labelText =
      connectedCount > 0 ? `Bluetooth (${connectedCount})` : "Bluetooth";
    const menuLabelText = scanning
      ? "Web Bluetooth (scanning…)"
      : connectedCount > 0
        ? `Web Bluetooth (${connectedCount})`
        : "Web Bluetooth";
    const titleText = scanning
      ? "WebVM Bluetooth devices (scanning…)"
      : connectedCount > 0
        ? `WebVM Bluetooth devices (${connectedCount} connected)`
        : "WebVM Bluetooth devices";
    for (const btn of [entry.bluetoothBtn, entry.pillBluetoothBtn]) {
      if (!btn) continue;
      btn.hidden = !visible;
      btn.dataset.btActive = scanning || connectedCount > 0 ? "true" : "false";
      btn.dataset.btCount = String(connectedCount);
      btn.setAttribute("aria-label", titleText);
      btn.title = titleText;
      if (btn === entry.pillBluetoothBtn) {
        this.setPillButtonLabel(btn, labelText);
      } else {
        const moreLabel = btn.querySelector(".x11-dialog__more-label");
        if (moreLabel) moreLabel.textContent = menuLabelText;
      }
    }
    entry.moreMenuController?.syncVisibility();
  }

  private computeEntrySerialVisible(entry: DialogEntry): boolean {
    if (!isWebSerialSupported() || !getSharedVmSerialHost().connected.get()) {
      return false;
    }
    if (entry.isKioskPrimary && this.kioskConfig?.enabled) {
      const tb = this.resolveEntryTitlebar();
      return tb.buttons.serial !== false;
    }
    return true;
  }

  private updateEntrySerialButton(entry: DialogEntry): void {
    if (!isWebSerialSupported() || !getSharedVmSerialHost().connected.get()) {
      this.serialPopover?.close();
    }
    const visible = this.computeEntrySerialVisible(entry);
    const attachedCount = getSharedVmSerialHost()
      .ports.get()
      .filter((p) => p.attached).length;
    const labelText =
      attachedCount > 0 ? `Serial (${attachedCount})` : "Serial";
    const menuLabelText =
      attachedCount > 0 ? `Web Serial (${attachedCount})` : "Web Serial";
    const titleText =
      attachedCount > 0
        ? `WebVM Serial ports (${attachedCount} attached)`
        : "WebVM Serial ports";
    for (const btn of [entry.serialBtn, entry.pillSerialBtn]) {
      if (!btn) continue;
      btn.hidden = !visible;
      btn.dataset.serialActive = attachedCount > 0 ? "true" : "false";
      btn.dataset.serialCount = String(attachedCount);
      btn.setAttribute("aria-label", titleText);
      btn.title = titleText;
      if (btn === entry.pillSerialBtn) {
        this.setPillButtonLabel(btn, labelText);
      } else {
        const moreLabel = btn.querySelector(".x11-dialog__more-label");
        if (moreLabel) moreLabel.textContent = menuLabelText;
      }
    }
    entry.moreMenuController?.syncVisibility();
  }

  private syncEntryFeatureControls(): void {
    for (const entry of this.dialogs.values()) {
      if (entry.isPopup) continue;
      if (entry.isKioskPrimary && this.kioskConfig?.enabled) {
        this.applyKioskStateToEntry(entry, true);
        continue;
      }
      const { showImport, showKeyboard, showApps } =
        this.computeEntryFeatureButtons(entry);
      if (entry.importBtn) entry.importBtn.hidden = !showImport;
      if (entry.keyboardBtn) entry.keyboardBtn.hidden = !showKeyboard;
      if (entry.appsBtn) entry.appsBtn.hidden = !showApps;
      this.updateEntryUsbButton(entry);
      this.updateEntryBluetoothButton(entry);
      this.updateEntrySerialButton(entry);
      entry.moreMenuController?.syncVisibility();
    }
  }

  private clampFloatingEntryToViewport(entry: DialogEntry): void {
    if (entry.isPopup || entry.mode !== "normal") {
      return;
    }
    const clampNow = () => {
      if (!this.dialogs.has(entry.windowId) || entry.mode !== "normal") {
        return;
      }
      const rect = entry.dialog.getBoundingClientRect?.();
      const width =
        rect && rect.width > 0 ? rect.width : entry.canvas.width || 320;
      const height =
        rect && rect.height > 0
          ? Math.max(1, rect.height - FALLBACK_HEADER_HEIGHT)
          : entry.canvas.height || 240;
      this.clampDialogToViewport(entry.dialog, width, height);
      this.syncWindowServerPosition(entry);
    };
    clampNow();
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(clampNow);
    }
  }

  private armEntryKeyboard(
    entry: DialogEntry,
    opts?: { keepFocus?: boolean },
  ): void {
    if (this.keyboardConfig.virtualKeyboard === "off") {
      return;
    }
    this.activeWindowId = entry.windowId;
    this.presenter?.focusWindow(entry.windowId);
    entry.oskArmed = true;
    entry.oskActivitySinceArm = false;
    entry.nativeKeyboardSeen = false;
    if (entry.oskFallbackTimer) {
      clearTimeout(entry.oskFallbackTimer);
      entry.oskFallbackTimer = null;
    }
    entry.dialog.classList.add("x11-dialog--osk-open");
    entry.keyboardBtn?.setAttribute("aria-checked", "true");
    entry.pillKeyboardBtn?.setAttribute("aria-pressed", "true");
    entry.moreMenuController?.syncVisibility();
    entry.osk?.setToolbarVisible(this.keyboardConfig.showToolbar !== "never");

    if (this.keyboardConfig.virtualKeyboard === "builtin") {
      if (entry.mode === "normal" && entry.preOskWidth === undefined) {
        entry.preOskWidth = entry.canvas.width;
      }
      entry.osk?.setBuiltInKeyboardVisible(true);
      this.clampFloatingEntryToViewport(entry);
      this.announceStatus("Built-in X11 keyboard shown");
      return;
    }

    if (!opts?.keepFocus) {
      entry.inputProxy?.focus();
    }
    this.clampFloatingEntryToViewport(entry);
    if (this.keyboardConfig.virtualKeyboard === "auto") {
      entry.oskFallbackTimer = setTimeout(() => {
        entry.oskFallbackTimer = null;
        if (!entry.oskArmed) {
          return;
        }
        if (!this.nativeKeyboardOpen && !entry.oskActivitySinceArm) {
          if (entry.mode === "normal" && entry.preOskWidth === undefined) {
            entry.preOskWidth = entry.canvas.width;
          }
          entry.osk?.setBuiltInKeyboardVisible(true);
          this.clampFloatingEntryToViewport(entry);
          this.announceStatus("Built-in X11 keyboard shown");
        }
      }, 400);
    }
    this.announceStatus("X11 keyboard active");
  }

  private dismissEntryKeyboard(entry: DialogEntry): void {
    if (entry.oskFallbackTimer) {
      clearTimeout(entry.oskFallbackTimer);
      entry.oskFallbackTimer = null;
    }
    entry.oskArmed = false;
    entry.oskActivitySinceArm = false;
    entry.nativeKeyboardSeen = false;
    entry.osk?.clearAllModifiers();
    entry.osk?.setBuiltInKeyboardVisible(false);
    entry.osk?.setToolbarVisible(false);
    entry.inputProxy?.blur();
    entry.dialog.classList.remove("x11-dialog--osk-open");
    entry.keyboardBtn?.setAttribute("aria-checked", "false");
    entry.pillKeyboardBtn?.setAttribute("aria-pressed", "false");
    entry.moreMenuController?.syncVisibility();
    if (entry.preOskWidth !== undefined && entry.mode === "normal") {
      const restoreW = entry.preOskWidth;
      entry.preOskWidth = undefined;
      entry.lastAutoSyncedBodyWidth = undefined;
      this.presenter?.resizeWindow(
        entry.windowId,
        restoreW,
        entry.canvas.height,
      );
      if (typeof requestAnimationFrame === "function") {
        requestAnimationFrame(() => {
          if (this.dialogs.has(entry.windowId)) {
            this.syncNormalBodyWidth(entry);
          }
        });
      } else {
        this.syncNormalBodyWidth(entry);
      }
    }
    this.announceStatus("X11 keyboard hidden");
  }

  private toggleEntryKeyboard(
    entry: DialogEntry,
    opts?: { keepFocus?: boolean },
  ): boolean {
    if (entry.oskArmed) {
      this.dismissEntryKeyboard(entry);
      return false;
    }
    this.armEntryKeyboard(entry, opts);
    return true;
  }

  private hideDropNotice(entry: DialogEntry): void {
    if (entry.dropNoticeTimer) {
      clearTimeout(entry.dropNoticeTimer);
      entry.dropNoticeTimer = null;
    }
    if (entry.dropNotice) {
      entry.dropNotice.hidden = true;
      entry.dropNotice.innerHTML = "";
    }
  }

  private showDropNotice(
    entry: DialogEntry,
    staged: Array<{ originalName: string; guestPath: string }>,
    titleText?: string,
  ): void {
    if (!entry.dropNotice) {
      return;
    }
    this.hideDropNotice(entry);
    const paths = staged.map((s) => s.guestPath);
    const primaryPath = paths[0] ?? this.dragAndDropConfig.stagingDir;
    const summaryText =
      titleText ??
      (paths.length === 1
        ? `Saved inside guest at `
        : `Saved ${paths.length} files inside guest (${this.dragAndDropConfig.stagingDir}): `);

    const msgSpan = document.createElement("span");
    msgSpan.className = "x11-dialog__drop-notice-msg";
    msgSpan.textContent = summaryText;

    const codeEl = document.createElement("code");
    codeEl.className = "x11-dialog__drop-notice-path";
    codeEl.textContent = paths.length === 1 ? primaryPath : paths.join(", ");
    msgSpan.appendChild(codeEl);

    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "x11-dialog__drop-notice-btn";
    copyBtn.dataset.action = "copy-drop-path";
    copyBtn.textContent = "Copy path";
    copyBtn.addEventListener("click", () => {
      const value = paths.join("\n");
      void navigator?.clipboard?.writeText?.(value).catch(() => {});
      copyBtn.textContent = "Copied";
      this.announceStatus(`Copied ${primaryPath}`);
    });

    const dismissBtn = document.createElement("button");
    dismissBtn.type = "button";
    dismissBtn.className = "x11-dialog__drop-notice-btn";
    dismissBtn.dataset.action = "dismiss-drop-notice";
    dismissBtn.textContent = "Dismiss";
    dismissBtn.addEventListener("click", () => this.hideDropNotice(entry));

    entry.dropNotice.append(msgSpan, copyBtn, dismissBtn);
    entry.dropNotice.hidden = false;

    entry.dropNoticeTimer = setTimeout(() => {
      this.hideDropNotice(entry);
    }, 10_000);
  }

  private canvasClientCoords(
    entry: DialogEntry,
    clientX: number,
    clientY: number,
  ): { localX: number; localY: number; rootX: number; rootY: number } {
    const rect = entry.canvas.getBoundingClientRect();
    const sx = rect.width > 0 ? entry.canvas.width / rect.width : 1;
    const sy = rect.height > 0 ? entry.canvas.height / rect.height : 1;
    const localX = Math.max(0, Math.round((clientX - rect.left) * sx));
    const localY = Math.max(0, Math.round((clientY - rect.top) * sy));
    const winInfo = this.presenter?.getWindowInfo(entry.windowId);
    const rootX = (winInfo?.x ?? 0) + localX;
    const rootY = (winInfo?.y ?? 0) + localY;
    return { localX, localY, rootX, rootY };
  }

  private async handleDropOrImportFiles(
    entry: DialogEntry,
    files: File[],
    localX: number,
    localY: number,
    rootX: number,
    rootY: number,
  ): Promise<void> {
    if (files.length === 0 || !this.dragAndDropConfig.enabled) {
      return;
    }
    if (!this.stageFilesHandler) {
      this.showDropNotice(
        entry,
        files.map((f) => ({
          originalName: f.name,
          guestPath: `${this.dragAndDropConfig.stagingDir.replace(/\/+$/, "")}/${f.name}`,
        })),
        "Drop staging requires an active VM session. Target path: ",
      );
      this.announceStatus("Drop staging unavailable without an active VM.");
      return;
    }

    try {
      const prepared = await Promise.all(
        files.map(async (f) => ({
          name: f.name,
          bytes: await readFileAsUint8Array(f),
          ...(f.type ? { mimeType: f.type } : {}),
        })),
      );
      const staged = await this.stageFilesHandler({
        files: prepared,
        stagingDir: this.dragAndDropConfig.stagingDir,
        persistToWorkspace: this.dragAndDropConfig.persistToWorkspace,
        maxFileBytes: this.dragAndDropConfig.maxFileBytes,
        maxTotalBytes: this.dragAndDropConfig.maxTotalBytes,
        maxFilesPerDrop: this.dragAndDropConfig.maxFilesPerDrop,
      });

      const tryXdnd =
        this.dragAndDropConfig.mode === "xdnd" &&
        this.xdndBridge?.isWindowXdndAware(entry.windowId);

      if (tryXdnd && this.xdndBridge) {
        const res = await this.xdndBridge.drop(
          entry.windowId,
          rootX,
          rootY,
          { uris: staged.map((s) => s.uri) },
          localX,
          localY,
        );
        if (res.accepted || res.finished) {
          this.announceStatus(
            `Dropped ${staged.length} file${staged.length === 1 ? "" : "s"} into ${entry.title || "X11 app"}`,
          );
          return;
        }
      }

      if (this.dragAndDropConfig.mode !== "off") {
        this.showDropNotice(entry, staged);
        this.announceStatus(
          `Saved ${staged.length} file${staged.length === 1 ? "" : "s"} to ${staged[0]?.guestPath ?? this.dragAndDropConfig.stagingDir}`,
        );
      } else {
        this.announceStatus("Target X11 window does not accept file drops.");
      }
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "Failed to stage dropped files";
      this.showDropNotice(
        entry,
        [{ originalName: "", guestPath: msg }],
        "Drop failed: ",
      );
      this.announceStatus(msg);
    }
  }

  private installGlobalKeyboardAndViewportListeners(): void {
    this.windowBlurCleanup?.();
    this.viewportInsetCleanup?.();

    const onWindowBlur = () => {
      this.presenter?.releaseAllPressedKeys();
    };
    const onVisibilityChange = () => {
      if (typeof document !== "undefined" && document.hidden) {
        this.presenter?.releaseAllPressedKeys();
      }
    };
    if (typeof window !== "undefined") {
      window.addEventListener("blur", onWindowBlur);
    }
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibilityChange);
    }
    this.windowBlurCleanup = () => {
      if (typeof window !== "undefined") {
        window.removeEventListener("blur", onWindowBlur);
      }
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibilityChange);
      }
    };

    let viewportSyncRaf = 0;

    const syncAllEntriesForViewport = () => {
      for (const entry of this.dialogs.values()) {
        if (entry.isPopup) continue;
        if (entry.mode === "maximized" || entry.mode === "fullscreen") {
          this.syncViewportSize(entry);
        } else if (entry.mode === "normal") {
          this.clampDialogToViewport(
            entry.dialog,
            entry.canvas.width || MIN_X11_WINDOW_WIDTH,
            entry.canvas.height || MIN_X11_WINDOW_HEIGHT,
          );
          this.syncWindowServerPosition(entry);
        }
      }
    };

    const scheduleViewportEntriesSync = () => {
      if (typeof requestAnimationFrame === "function") {
        if (viewportSyncRaf !== 0) {
          cancelAnimationFrame(viewportSyncRaf);
        }
        viewportSyncRaf = requestAnimationFrame(() => {
          viewportSyncRaf = 0;
          syncAllEntriesForViewport();
        });
      } else {
        syncAllEntriesForViewport();
      }
    };

    const updateKeyboardInset = () => {
      let inset = 0;
      const vk =
        typeof navigator !== "undefined"
          ? (
              navigator as Navigator & {
                virtualKeyboard?: {
                  overlaysContent?: boolean;
                  boundingRect?: DOMRectReadOnly;
                  addEventListener?: (t: string, cb: () => void) => void;
                  removeEventListener?: (t: string, cb: () => void) => void;
                };
              }
            ).virtualKeyboard
          : undefined;
      if (
        vk?.overlaysContent &&
        vk.boundingRect &&
        vk.boundingRect.height > 0
      ) {
        inset = Math.round(vk.boundingRect.height);
      } else if (typeof window !== "undefined" && window.visualViewport) {
        const vv = window.visualViewport;
        inset = Math.max(
          0,
          Math.round(window.innerHeight - vv.height - (vv.offsetTop ?? 0)),
        );
      }
      const prevNativeOpen = this.nativeKeyboardOpen;
      this.nativeKeyboardOpen = inset > 80;
      if (inset > 0) {
        this.style.setProperty("--x11-keyboard-inset", `${inset}px`);
      } else {
        this.style.removeProperty("--x11-keyboard-inset");
      }

      if (this.nativeKeyboardOpen) {
        for (const entry of this.dialogs.values()) {
          if (entry.oskArmed) {
            entry.nativeKeyboardSeen = true;
          }
        }
      } else if (prevNativeOpen) {
        const activeEl =
          (this.shadowRoot?.activeElement as HTMLElement | null) ??
          (typeof document !== "undefined"
            ? (document.activeElement as HTMLElement | null)
            : null);
        for (const entry of this.dialogs.values()) {
          if (
            entry.oskArmed &&
            entry.nativeKeyboardSeen &&
            this.keyboardConfig.virtualKeyboard !== "builtin" &&
            entry.osk?.oskEl.hidden !== false &&
            activeEl !== entry.inputProxy?.element
          ) {
            this.dismissEntryKeyboard(entry);
          }
        }
      }
    };

    const onViewportGeometryChange = () => {
      updateKeyboardInset();
      scheduleViewportEntriesSync();
    };

    const vv =
      typeof window !== "undefined" ? window.visualViewport : undefined;
    const vk =
      typeof navigator !== "undefined"
        ? (
            navigator as Navigator & {
              virtualKeyboard?: {
                addEventListener?: (t: string, cb: () => void) => void;
                removeEventListener?: (t: string, cb: () => void) => void;
              };
            }
          ).virtualKeyboard
        : undefined;

    vv?.addEventListener("resize", onViewportGeometryChange);
    vv?.addEventListener("scroll", updateKeyboardInset);
    vk?.addEventListener?.("geometrychange", onViewportGeometryChange);
    if (typeof window !== "undefined") {
      window.addEventListener("orientationchange", scheduleViewportEntriesSync);
    }
    this.viewportInsetCleanup = () => {
      if (viewportSyncRaf !== 0 && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(viewportSyncRaf);
        viewportSyncRaf = 0;
      }
      vv?.removeEventListener("resize", onViewportGeometryChange);
      vv?.removeEventListener("scroll", updateKeyboardInset);
      vk?.removeEventListener?.("geometrychange", onViewportGeometryChange);
      if (typeof window !== "undefined") {
        window.removeEventListener(
          "orientationchange",
          scheduleViewportEntriesSync,
        );
      }
      this.nativeKeyboardOpen = false;
      this.style.removeProperty("--x11-keyboard-inset");
    };
  }

  private applyKioskStateToEntry(entry: DialogEntry, isPrimary: boolean): void {
    if (entry.isPopup) {
      return;
    }
    entry.isKioskPrimary = isPrimary;
    const { showImport, showKeyboard, showApps } =
      this.computeEntryFeatureButtons(entry);
    if (isPrimary) {
      entry.dialog.dataset.kioskPrimary = "true";
      const tb = this.resolveEntryTitlebar();
      const frameless = tb.mode === "hidden";
      const autoHideBar = tb.mode === "auto-hide";
      const revealOnEdge = tb.revealOn !== "click" && tb.revealOnEdge !== false;
      const anyButtonEnabled =
        showImport ||
        showKeyboard ||
        showApps ||
        this.computeEntryUsbVisible(entry) ||
        this.computeEntryBluetoothVisible(entry) ||
        this.computeEntrySerialVisible(entry) ||
        tb.buttons.audio ||
        tb.buttons.minimize ||
        tb.buttons.maximize ||
        tb.buttons.fullscreen ||
        tb.buttons.close ||
        tb.buttons.exit;

      entry.dialog.classList.toggle("x11-dialog--kiosk-frameless", frameless);
      entry.dialog.classList.toggle(
        "x11-dialog--kiosk-titlebar-autohide",
        autoHideBar,
      );
      if (entry.titleEl) {
        entry.titleEl.textContent = tb.title || entry.title;
      }
      if (entry.importBtn) entry.importBtn.hidden = !showImport;
      if (entry.appsBtn) entry.appsBtn.hidden = !showApps;
      if (entry.keyboardBtn) entry.keyboardBtn.hidden = !showKeyboard;
      this.updateEntryUsbButton(entry);
      this.updateEntryBluetoothButton(entry);
      this.updateEntrySerialButton(entry);
      entry.moreMenuController?.syncVisibility();
      if (entry.audioBtn) entry.audioBtn.hidden = !tb.buttons.audio;
      if (entry.minBtn) entry.minBtn.hidden = !tb.buttons.minimize;
      if (entry.maxBtn) entry.maxBtn.hidden = !tb.buttons.maximize;
      if (entry.fsBtn) entry.fsBtn.hidden = !tb.buttons.fullscreen;
      if (entry.closeBtn) entry.closeBtn.hidden = !tb.buttons.close;
      if (entry.exitBtn) entry.exitBtn.hidden = !tb.buttons.exit;
      if (entry.revealZone) {
        entry.revealZone.hidden = !autoHideBar;
      }
      if (entry.kioskPill) {
        entry.kioskPill.hidden = !frameless || !anyButtonEnabled;
        if (entry.pillImportBtn) entry.pillImportBtn.hidden = !showImport;
        if (entry.pillAppsBtn) entry.pillAppsBtn.hidden = !showApps;
        if (entry.pillKeyboardBtn) entry.pillKeyboardBtn.hidden = !showKeyboard;
        if (entry.pillUsbBtn)
          entry.pillUsbBtn.hidden = !this.computeEntryUsbVisible(entry);
        if (entry.pillBluetoothBtn)
          entry.pillBluetoothBtn.hidden =
            !this.computeEntryBluetoothVisible(entry);
        if (entry.pillSerialBtn)
          entry.pillSerialBtn.hidden = !this.computeEntrySerialVisible(entry);
        if (entry.pillAudioBtn) entry.pillAudioBtn.hidden = !tb.buttons.audio;
        if (entry.pillMinBtn) entry.pillMinBtn.hidden = !tb.buttons.minimize;
        if (entry.pillMaxBtn) entry.pillMaxBtn.hidden = !tb.buttons.maximize;
        if (entry.pillFsBtn) entry.pillFsBtn.hidden = !tb.buttons.fullscreen;
        if (entry.pillCloseBtn) entry.pillCloseBtn.hidden = !tb.buttons.close;
        if (entry.pillExitBtn) entry.pillExitBtn.hidden = !tb.buttons.exit;
      }
      if (autoHideBar) {
        this.setupAutoHide(entry, tb.autoHideDelayMs, revealOnEdge);
      } else if (frameless && anyButtonEnabled) {
        const handleStyle = tb.handle ?? "notch";
        if (handleStyle === "pill") {
          if (entry.kioskPill) {
            entry.kioskPill.dataset.handleStyle = "pill";
          }
          if (tb.autoHide) {
            this.setupPillAutoHide(entry, tb.autoHideDelayMs, revealOnEdge);
          } else {
            this.teardownAutoHide(entry);
            if (entry.kioskPill) {
              entry.kioskPill.dataset.handleStyle = "pill";
            }
          }
        } else if (
          entry.pillReveal &&
          entry.kioskPill &&
          (entry.stage || entry.body)
        ) {
          this.teardownAutoHide(entry);
          entry.pillReveal.hidden = false;
          entry.kioskPill.hidden = false;
          entry.kioskHandleController = attachKioskHandleController({
            handleBtn: entry.pillReveal,
            popoverEl: entry.kioskPill,
            containerEl: entry.stage ?? entry.body!,
            style: handleStyle,
            initialEdge: tb.handleEdge,
            storageKey: "shadow-claw-kiosk-handle-pos",
            onAnnounce: (msg) => this.announceStatus(msg),
            onRestoreCanvasFocus: () => {
              this.focusCanvasSilently(entry.canvas);
            },
          });
        }
      } else {
        this.teardownAutoHide(entry);
      }
      if (entry.mode !== "maximized" && entry.mode !== "fullscreen") {
        this.setWindowMode(entry, "maximized");
      } else {
        this.updateControlButtons(entry);
        this.syncViewportSize(entry);
      }
    } else {
      this.teardownAutoHide(entry);
      delete entry.dialog.dataset.kioskPrimary;
      entry.dialog.classList.remove("x11-dialog--kiosk-frameless");
      entry.dialog.classList.remove("x11-dialog--kiosk-titlebar-autohide");
      if (entry.titleEl) entry.titleEl.textContent = entry.title;
      if (entry.importBtn) entry.importBtn.hidden = !showImport;
      if (entry.appsBtn) entry.appsBtn.hidden = !showApps;
      if (entry.keyboardBtn) entry.keyboardBtn.hidden = !showKeyboard;
      this.updateEntryUsbButton(entry);
      this.updateEntryBluetoothButton(entry);
      this.updateEntrySerialButton(entry);
      entry.moreMenuController?.syncVisibility();
      if (entry.audioBtn) entry.audioBtn.hidden = true;
      if (entry.minBtn) entry.minBtn.hidden = false;
      if (entry.maxBtn) entry.maxBtn.hidden = false;
      if (entry.fsBtn) entry.fsBtn.hidden = false;
      if (entry.closeBtn) entry.closeBtn.hidden = false;
      if (entry.exitBtn) entry.exitBtn.hidden = true;
      if (entry.revealZone) entry.revealZone.hidden = true;
      if (entry.kioskPill) entry.kioskPill.hidden = true;
    }
  }

  private syncKioskWindows(): void {
    if (!this.kioskConfig?.enabled) {
      for (const entry of this.dialogs.values()) {
        this.applyKioskStateToEntry(entry, false);
      }
      return;
    }

    let primaryAssigned = false;
    for (const entry of this.dialogs.values()) {
      if (entry.isPopup) {
        continue;
      }
      const match = this.kioskConfig.windowMatch?.trim();
      let isPrimary = false;
      if (!primaryAssigned) {
        if (match) {
          isPrimary = entry.title.toLowerCase().includes(match.toLowerCase());
        } else {
          isPrimary = true;
        }
      }
      if (isPrimary) {
        primaryAssigned = true;
      }
      this.applyKioskStateToEntry(entry, isPrimary);
    }
  }

  attachConnection(port: MessagePort): void {
    if (!this.server) {
      const vpW =
        typeof window !== "undefined"
          ? Math.max(window.screen?.width || 0, window.innerWidth || 0)
          : 0;
      const vpH =
        typeof window !== "undefined"
          ? Math.max(window.screen?.height || 0, window.innerHeight || 0)
          : 0;
      const server = new XServer({
        width: Math.max(DEFAULT_SERVER_WIDTH, vpW),
        height: Math.max(DEFAULT_SERVER_HEIGHT, vpH),
      });
      this.attachServer(server);
    }
    const stream = new MessagePortStream(port);
    this.server?.addClientStream?.(stream);
  }

  attachServer(
    server: XServerLike & { addClientStream?: (s: unknown) => unknown },
  ): void {
    if (this.server === server && this.presenter) {
      return;
    }
    this.teardownPresenter();
    this.server = server;
    installX11XkbExtension(server);
    installX11XInput2Extension(server);
    this.presenter = new RootlessX11Presenter(server, {
      onWindowOpen: (info) => this.handleWindowOpen(info),
      onWindowUpdate: (info) => this.handleWindowUpdate(info),
      onWindowClose: (windowId) => this.handleWindowClose(windowId),
      getCanvasContext: (windowId) => {
        const entry = this.dialogs.get(windowId);
        return entry && entry.mode !== "minimized" ? entry.ctx : null;
      },
      onCursorChange: (windowId, cssCursor) =>
        this.handleWindowCursorChange(windowId, cssCursor),
    });
    this.presenter.setUnicodeKeymapEnabled(this.keyboardConfig.unicodeKeymap);
    this.xdndBridge = new X11XdndBridge(server);
    this.installGlobalKeyboardAndViewportListeners();
  }

  listWindows(): X11WindowSnapshot[] {
    const snapshots: X11WindowSnapshot[] = [];
    for (const entry of this.dialogs.values()) {
      const info = this.presenter?.getWindowInfo(entry.windowId);
      const title = info?.title ?? entry.titleEl?.textContent ?? entry.title;
      const width = entry.canvas.width || info?.width || 0;
      const height = entry.canvas.height || info?.height || 0;
      snapshots.push({
        windowId: entry.windowId,
        title,
        width,
        height,
        mode: entry.mode,
        active: entry.windowId === this.activeWindowId,
      });
    }
    return snapshots;
  }

  captureWindowScreenshot(
    options: {
      windowId?: number;
      format?: "png" | "jpeg";
      maxWidth?: number;
      maxHeight?: number;
      maxBytes?: number;
    } = {},
  ): X11WindowScreenshotData {
    if (this.dialogs.size === 0) {
      throw new Error("No X11 windows are currently open.");
    }

    let entry: DialogEntry | undefined;
    if (options.windowId !== undefined) {
      entry = this.dialogs.get(options.windowId);
      if (!entry) {
        throw new Error(`X11 window ${options.windowId} not found.`);
      }
    } else if (this.activeWindowId !== null) {
      entry = this.dialogs.get(this.activeWindowId);
    }
    if (!entry) {
      entry =
        this.findPreferredActiveEntry() ?? this.dialogs.values().next().value;
    }
    if (!entry) {
      throw new Error("No X11 windows are currently open.");
    }

    const srcCanvas = entry.canvas;
    const srcWidth = srcCanvas.width;
    const srcHeight = srcCanvas.height;
    if (srcWidth <= 0 || srcHeight <= 0) {
      throw new Error(`X11 window ${entry.windowId} has zero dimensions.`);
    }

    let targetWidth = srcWidth;
    let targetHeight = srcHeight;
    const maxW =
      typeof options.maxWidth === "number" &&
      Number.isFinite(options.maxWidth) &&
      options.maxWidth > 0
        ? Math.floor(options.maxWidth)
        : null;
    const maxH =
      typeof options.maxHeight === "number" &&
      Number.isFinite(options.maxHeight) &&
      options.maxHeight > 0
        ? Math.floor(options.maxHeight)
        : null;

    if (maxW !== null || maxH !== null) {
      const scaleW = maxW !== null ? maxW / srcWidth : 1;
      const scaleH = maxH !== null ? maxH / srcHeight : 1;
      const scale = Math.min(1, scaleW, scaleH);
      if (scale < 1) {
        targetWidth = Math.max(1, Math.round(srcWidth * scale));
        targetHeight = Math.max(1, Math.round(srcHeight * scale));
      }
    }

    let captureCanvas: HTMLCanvasElement = srcCanvas;
    if (targetWidth !== srcWidth || targetHeight !== srcHeight) {
      const scaledCanvas = document.createElement("canvas");
      scaledCanvas.width = targetWidth;
      scaledCanvas.height = targetHeight;
      const scaledCtx = scaledCanvas.getContext("2d");
      if (!scaledCtx) {
        throw new Error("Failed to acquire 2D context for X11 screenshot.");
      }
      scaledCtx.drawImage(srcCanvas, 0, 0, targetWidth, targetHeight);
      captureCanvas = scaledCanvas;
    }

    const maxBytes =
      typeof options.maxBytes === "number" &&
      Number.isFinite(options.maxBytes) &&
      options.maxBytes > 0
        ? options.maxBytes
        : DEFAULT_X11_SCREENSHOT_MAX_BYTES;

    const extractBase64 = (dataUrl: string): string => {
      const comma = dataUrl.indexOf(",");
      return comma !== -1 ? dataUrl.slice(comma + 1) : dataUrl;
    };

    const estimateByteSize = (b64: string): number =>
      Math.floor((b64.length * 3) / 4);

    let mediaType: "image/png" | "image/jpeg" =
      options.format === "jpeg" ? "image/jpeg" : "image/png";
    let data = extractBase64(
      mediaType === "image/jpeg"
        ? captureCanvas.toDataURL("image/jpeg", JPEG_FALLBACK_QUALITY)
        : captureCanvas.toDataURL("image/png"),
    );

    if (
      options.format !== "jpeg" &&
      mediaType === "image/png" &&
      estimateByteSize(data) > maxBytes
    ) {
      mediaType = "image/jpeg";
      data = extractBase64(
        captureCanvas.toDataURL("image/jpeg", JPEG_FALLBACK_QUALITY),
      );
    }

    const info = this.presenter?.getWindowInfo(entry.windowId);
    const title = info?.title ?? entry.titleEl?.textContent ?? entry.title;

    return {
      windowId: entry.windowId,
      title,
      width: srcWidth,
      height: srcHeight,
      capturedWidth: targetWidth,
      capturedHeight: targetHeight,
      mediaType,
      data,
    };
  }

  interactWithWindow(params: {
    action: X11InteractAction;
    windowId?: number;
    x?: number;
    y?: number;
    button?: "left" | "middle" | "right";
    deltaY?: number;
    text?: string;
    keys?: string;
  }): X11InteractResult {
    if (!this.presenter || this.dialogs.size === 0) {
      throw new Error("No X11 windows are currently open.");
    }

    let entry: DialogEntry | undefined;
    if (params.windowId !== undefined) {
      entry = this.dialogs.get(params.windowId);
      if (!entry) {
        throw new Error(`X11 window ${params.windowId} not found.`);
      }
    } else if (this.activeWindowId !== null) {
      entry = this.dialogs.get(this.activeWindowId);
    }
    if (!entry) {
      entry =
        this.findPreferredActiveEntry() ?? this.dialogs.values().next().value;
    }
    if (!entry) {
      throw new Error("No X11 windows are currently open.");
    }

    const info = this.presenter.getWindowInfo(entry.windowId);
    const title = info?.title ?? entry.titleEl?.textContent ?? entry.title;

    if (params.action !== "close") {
      if (entry.isPopup) {
        entry.dialog.style.zIndex = String(nextFloatingWindowZIndex());
        this.presenter.raiseWindow(entry.windowId);
      } else {
        this.bringToFront(entry.dialog, entry.windowId);
      }
      this.focusCanvasSilently(entry.canvas);
    }

    const validatePoint = (): { x: number; y: number } => {
      if (
        typeof params.x !== "number" ||
        !Number.isFinite(params.x) ||
        typeof params.y !== "number" ||
        !Number.isFinite(params.y)
      ) {
        throw new Error(`Action "${params.action}" requires numeric x and y.`);
      }
      const x = Math.round(params.x);
      const y = Math.round(params.y);
      const w = entry!.canvas.width;
      const h = entry!.canvas.height;
      if (x < 0 || x >= w || y < 0 || y >= h) {
        throw new Error(
          `Coordinates (${x}, ${y}) are out of bounds for X11 window ${entry!.windowId} (${w}x${h}).`,
        );
      }
      return { x, y };
    };

    const domButton =
      params.button === "middle" ? 1 : params.button === "right" ? 2 : 0;
    const buttonLabel = params.button ?? "left";
    let detail = "";

    switch (params.action) {
      case "click": {
        const { x, y } = validatePoint();
        this.presenter.handlePointerButton(
          entry.windowId,
          x,
          y,
          domButton,
          true,
        );
        this.presenter.handlePointerButton(
          entry.windowId,
          x,
          y,
          domButton,
          false,
        );
        detail = `Clicked ${buttonLabel} button at (${x}, ${y})`;
        break;
      }
      case "double_click": {
        const { x, y } = validatePoint();
        for (let i = 0; i < 2; i++) {
          this.presenter.handlePointerButton(
            entry.windowId,
            x,
            y,
            domButton,
            true,
          );
          this.presenter.handlePointerButton(
            entry.windowId,
            x,
            y,
            domButton,
            false,
          );
        }
        detail = `Double-clicked ${buttonLabel} button at (${x}, ${y})`;
        break;
      }
      case "move": {
        const { x, y } = validatePoint();
        this.presenter.handlePointerMove(entry.windowId, x, y);
        detail = `Moved pointer to (${x}, ${y})`;
        break;
      }
      case "scroll": {
        const { x, y } = validatePoint();
        if (
          typeof params.deltaY !== "number" ||
          !Number.isFinite(params.deltaY) ||
          params.deltaY === 0
        ) {
          throw new Error(
            "Action 'scroll' requires a non-zero numeric deltaY.",
          );
        }
        this.presenter.handleWheel(entry.windowId, x, y, params.deltaY);
        detail = `Scrolled (${params.deltaY}) at (${x}, ${y})`;
        break;
      }
      case "type_text": {
        const text = typeof params.text === "string" ? params.text : "";
        if (!text) {
          throw new Error("Action 'type_text' requires non-empty text.");
        }
        const count = this.presenter.injectText(text);
        if (count === 0) {
          throw new Error(
            `Failed to map any characters in text for X11 window ${entry.windowId}.`,
          );
        }
        detail = `Typed ${count} character(s)`;
        break;
      }
      case "key_combo": {
        const keys = typeof params.keys === "string" ? params.keys : "";
        if (!keys) {
          throw new Error("Action 'key_combo' requires non-empty keys.");
        }
        const ok = this.presenter.injectKeyCombo(keys);
        if (!ok) {
          throw new Error(`Invalid or unmapped X11 key combo: "${keys}".`);
        }
        detail = `Pressed key combo "${keys}"`;
        break;
      }
      case "close": {
        this.presenter.closeWindow(entry.windowId);
        detail = `Requested close of window ${entry.windowId}`;
        break;
      }
      default:
        throw new Error(`Unsupported X11 interaction action: ${params.action}`);
    }

    this.announceStatus(
      `X11 window ${title || entry.windowId}: ${params.action} (${detail})`,
    );

    return {
      ok: true,
      windowId: entry.windowId,
      title,
      action: params.action,
      detail,
    };
  }

  private announceStatus(message: string): void {
    const statusEl = this.shadowRoot?.querySelector(
      '[data-role="a11y-status"]',
    ) as HTMLElement | null;
    if (statusEl) {
      statusEl.textContent = message;
    }
  }

  private notifyWindowsChanged(): void {
    this.dispatchEvent(
      new CustomEvent("shadow-claw-x11-windows-change", {
        bubbles: true,
        composed: true,
      }),
    );
  }

  private getContainer(): HTMLElement | null {
    return (
      (this.shadowRoot?.querySelector(
        '[data-role="windows-container"]',
      ) as HTMLElement | null) ?? null
    );
  }

  private findPreferredActiveEntry(): DialogEntry | undefined {
    for (const candidate of this.dialogs.values()) {
      if (!candidate.isPopup && candidate.mode !== "minimized") {
        return candidate;
      }
    }
    for (const candidate of this.dialogs.values()) {
      if (!candidate.isPopup) {
        return candidate;
      }
    }
    return undefined;
  }

  private isEventInsideX11Canvas(ev: Event): boolean {
    const path = typeof ev.composedPath === "function" ? ev.composedPath() : [];
    for (const entry of this.dialogs.values()) {
      if (path.includes(entry.canvas) || ev.target === entry.canvas) {
        return true;
      }
    }
    return false;
  }

  private isEventInsideSelector(ev: Event, selector: string): boolean {
    const path = typeof ev.composedPath === "function" ? ev.composedPath() : [];
    const nodes = path.length > 0 ? path : ev.target ? [ev.target] : [];
    for (const node of nodes) {
      if (
        node &&
        typeof (node as Element).closest === "function" &&
        (node as Element).closest(selector)
      ) {
        return true;
      }
    }
    return false;
  }

  private handleWindowCursorChange(windowId: number, cssCursor: string): void {
    const entry = this.dialogs.get(windowId);
    if (entry && !entry.isPopup) {
      entry.canvas.style.cursor = cssCursor;
    }
  }

  private isEventInsideX11Chrome(ev: Event): boolean {
    return this.isEventInsideSelector(
      ev,
      ".x11-osk, .x11-dialog__keys, .x11-dialog__header, .x11-dialog__more-menu, .x11-kiosk-pill, .x11-kiosk-handle, .x11-kiosk-pill-reveal, .x11-dialog__drop-notice",
    );
  }

  private hasOpenPopup(): boolean {
    for (const entry of this.dialogs.values()) {
      if (entry.isPopup) {
        return true;
      }
    }
    return false;
  }

  private ensureDocumentPointerTracking(): void {
    if (this.documentPointerCleanup || typeof document === "undefined") {
      return;
    }

    let outsidePopupPress: { pointerId: number; button: number } | null = null;

    const onDocumentPointerMove = (ev: PointerEvent) => {
      if (!this.presenter || this.dialogs.size === 0) {
        return;
      }
      if (this.isEventInsideX11Canvas(ev) || this.isEventInsideX11Chrome(ev)) {
        return;
      }
      let targetEntry: DialogEntry | undefined;
      if (this.activeWindowId) {
        const candidate = this.dialogs.get(this.activeWindowId);
        if (candidate && !candidate.isPopup && candidate.mode !== "minimized") {
          targetEntry = candidate;
        }
      }
      if (!targetEntry) {
        targetEntry = this.findPreferredActiveEntry();
      }
      if (!targetEntry || targetEntry.mode === "minimized") {
        return;
      }
      const rect = targetEntry.canvas.getBoundingClientRect();
      if (!rect || rect.width <= 0 || rect.height <= 0) {
        return;
      }
      const sx = targetEntry.canvas.width / rect.width;
      const sy = targetEntry.canvas.height / rect.height;
      const localX = (ev.clientX - rect.left) * sx;
      const localY = (ev.clientY - rect.top) * sy;
      this.enqueuePointerMove(targetEntry.windowId, localX, localY);
    };

    const onDocumentPointerDown = (ev: PointerEvent) => {
      if (
        !this.presenter ||
        !this.hasOpenPopup() ||
        this.isEventInsideX11Canvas(ev) ||
        this.isEventInsideSelector(ev, ".x11-osk, .x11-dialog__keys")
      ) {
        return;
      }
      if (ev.isPrimary === false) {
        return;
      }
      const pointerId = typeof ev.pointerId === "number" ? ev.pointerId : 0;
      const button =
        typeof ev.button === "number" && ev.button >= 0 ? ev.button : 0;
      outsidePopupPress = { pointerId, button };
      this.presenter.injectRootPointerButton(
        ev.clientX ?? 0,
        ev.clientY ?? 0,
        button,
        true,
      );
    };

    const releaseOutsidePopupPress = (ev: PointerEvent) => {
      if (!outsidePopupPress) {
        return;
      }
      const pointerId = typeof ev.pointerId === "number" ? ev.pointerId : 0;
      if (pointerId !== outsidePopupPress.pointerId) {
        return;
      }
      const { button } = outsidePopupPress;
      outsidePopupPress = null;
      this.presenter?.injectRootPointerButton(
        ev.clientX ?? 0,
        ev.clientY ?? 0,
        button,
        false,
      );
    };

    document.addEventListener("pointermove", onDocumentPointerMove);
    document.addEventListener("pointerdown", onDocumentPointerDown);
    document.addEventListener("pointerup", releaseOutsidePopupPress);
    document.addEventListener("pointercancel", releaseOutsidePopupPress);
    this.documentPointerCleanup = () => {
      outsidePopupPress = null;
      document.removeEventListener("pointermove", onDocumentPointerMove);
      document.removeEventListener("pointerdown", onDocumentPointerDown);
      document.removeEventListener("pointerup", releaseOutsidePopupPress);
      document.removeEventListener("pointercancel", releaseOutsidePopupPress);
    };
  }

  private teardownDocumentPointerTracking(): void {
    this.documentPointerCleanup?.();
    this.documentPointerCleanup = null;
  }

  private bringToFront(el: HTMLElement, windowId: number): void {
    this.activeWindowId = windowId;
    el.style.zIndex = String(nextFloatingWindowZIndex());
    this.presenter?.raiseWindow(windowId);
    this.presenter?.focusWindow(windowId);
  }

  private getFullscreenElementInScope(): Element | null {
    const shadowFs = (this.shadowRoot as any)?.fullscreenElement || null;
    if (shadowFs) {
      return shadowFs;
    }
    if (typeof document !== "undefined") {
      return (
        document.fullscreenElement ||
        (document as any).webkitFullscreenElement ||
        null
      );
    }
    return null;
  }

  private isNativeDialogFullscreen(target: HTMLElement): boolean {
    const shadowFs = (this.shadowRoot as any)?.fullscreenElement || null;
    if (shadowFs === target) {
      return true;
    }
    try {
      if (target.matches?.(":fullscreen")) {
        return true;
      }
    } catch {
      /* ignore selector failures in non-browser runtimes */
    }
    const docFs =
      typeof document !== "undefined"
        ? document.fullscreenElement ||
          (document as any).webkitFullscreenElement ||
          null
        : null;
    if (!docFs) {
      return false;
    }
    if (docFs === target || docFs === this) {
      return true;
    }
    let root: Node = this.getRootNode();
    while (typeof ShadowRoot !== "undefined" && root instanceof ShadowRoot) {
      if (docFs === root.host) {
        return true;
      }
      root = root.host.getRootNode();
    }
    return false;
  }

  private exitNativeFullscreen(): void {
    if (typeof document === "undefined") {
      return;
    }
    const exit =
      document.exitFullscreen || (document as any).webkitExitFullscreen;
    if (typeof exit === "function" && this.getFullscreenElementInScope()) {
      try {
        Promise.resolve(exit.call(document)).catch(() => {});
      } catch {
        /* ignore exitFullscreen errors */
      }
    }
  }

  private captureDialogBounds(entry: DialogEntry): SavedWindowBounds {
    const rect = entry.dialog.getBoundingClientRect();
    const left = parseFloat(entry.dialog.style.left);
    const top = parseFloat(entry.dialog.style.top);
    return {
      left: Number.isFinite(left) ? left : rect.left || 48,
      top: Number.isFinite(top) ? top : rect.top || 48,
      width: Math.max(1, entry.canvas.width || MIN_X11_WINDOW_WIDTH),
      height: Math.max(1, entry.canvas.height || MIN_X11_WINDOW_HEIGHT),
    };
  }

  private clampDialogToViewport(
    dialog: HTMLElement,
    width: number,
    height: number,
  ): { left: number; top: number } {
    const vpW =
      (typeof window !== "undefined" && window.innerWidth) ||
      DEFAULT_SERVER_WIDTH;
    const vpH =
      (typeof window !== "undefined" && window.innerHeight) ||
      DEFAULT_SERVER_HEIGHT;
    const margin = vpW < 640 ? 8 : 16;

    const effectiveW = Math.min(
      Math.max(1, width),
      Math.max(1, vpW - margin * 2),
    );
    const effectiveH = Math.min(
      Math.max(1, height) + FALLBACK_HEADER_HEIGHT,
      Math.max(1, vpH - margin * 2),
    );
    const maxLeft = Math.max(margin, vpW - effectiveW - margin);
    const maxTop = Math.max(margin, vpH - effectiveH - margin);

    const rawLeft = parseFloat(dialog.style.left);
    const rawTop = parseFloat(dialog.style.top);
    const left = Math.round(
      Math.min(
        maxLeft,
        Math.max(margin, Number.isFinite(rawLeft) ? rawLeft : margin),
      ),
    );
    const top = Math.round(
      Math.min(
        maxTop,
        Math.max(margin, Number.isFinite(rawTop) ? rawTop : margin),
      ),
    );

    dialog.style.left = `${left}px`;
    dialog.style.top = `${top}px`;
    return { left, top };
  }

  private clampPopupToViewport(
    popup: HTMLElement,
    x: number,
    y: number,
    width: number,
    height: number,
  ): { left: number; top: number } {
    const vpW =
      (typeof window !== "undefined" && window.innerWidth) ||
      DEFAULT_SERVER_WIDTH;
    const vpH =
      (typeof window !== "undefined" && window.innerHeight) ||
      DEFAULT_SERVER_HEIGHT;
    const margin = POPUP_VIEWPORT_MARGIN_PX;

    const maxLeft = Math.max(margin, vpW - Math.max(1, width) - margin);
    const maxTop = Math.max(margin, vpH - Math.max(1, height) - margin);
    const left = Math.round(
      Math.min(maxLeft, Math.max(margin, Number.isFinite(x) ? x : margin)),
    );
    const top = Math.round(
      Math.min(maxTop, Math.max(margin, Number.isFinite(y) ? y : margin)),
    );

    popup.style.left = `${left}px`;
    popup.style.top = `${top}px`;
    return { left, top };
  }

  private getEntryHeaderHeight(entry: DialogEntry): number {
    if (entry.isPopup) {
      return 0;
    }
    const tbMode = entry.isKioskPrimary
      ? this.resolveEntryTitlebar().mode
      : "visible";
    if (tbMode === "hidden" || tbMode === "auto-hide") {
      return 0;
    }
    const headerRect = entry.header?.getBoundingClientRect();
    return headerRect && headerRect.height > 0
      ? Math.round(headerRect.height)
      : FALLBACK_HEADER_HEIGHT;
  }

  private syncWindowServerPosition(entry: DialogEntry): void {
    if (!this.presenter || entry.mode === "minimized") {
      return;
    }
    const rect = entry.canvas.getBoundingClientRect();
    let x: number;
    let y: number;
    if (rect && rect.width > 0 && rect.height > 0) {
      x = Math.round(rect.left);
      y = Math.round(rect.top);
    } else {
      const elLeft = parseFloat(entry.dialog.style.left);
      const elTop = parseFloat(entry.dialog.style.top);
      const headerH = this.getEntryHeaderHeight(entry);
      x = Number.isFinite(elLeft) ? Math.round(elLeft) : 0;
      y = Number.isFinite(elTop) ? Math.round(elTop + headerH) : headerH;
    }
    this.presenter.moveWindow(entry.windowId, x, y);
  }

  private getEntryMinBodyWidth(entry: DialogEntry): number {
    if (entry.isPopup || !entry.header) {
      return MIN_X11_WINDOW_WIDTH;
    }
    const controlsEl = entry.header.querySelector(
      ".x11-dialog__controls",
    ) as HTMLElement | null;
    const controlsRect = controlsEl?.getBoundingClientRect?.();
    if (controlsRect && controlsRect.width > 0) {
      return Math.max(MIN_X11_WINDOW_WIDTH, Math.ceil(controlsRect.width + 76));
    }
    return MIN_X11_WINDOW_WIDTH;
  }

  private syncNormalBodyWidth(entry: DialogEntry): void {
    if (
      entry.isPopup ||
      entry.mode !== "normal" ||
      entry.isManualResizing ||
      !this.presenter ||
      !entry.body
    ) {
      return;
    }
    const bodyRect = entry.body.getBoundingClientRect?.();
    if (!bodyRect || bodyRect.width <= 0) {
      return;
    }
    const targetW = Math.floor(bodyRect.width);
    const currentW = entry.canvas.width;
    const currentH = entry.canvas.height;
    if (currentW <= 0 || currentH <= 0) {
      return;
    }
    if (targetW <= currentW + 1) {
      if (
        entry.lastAutoSyncedBodyWidth !== undefined &&
        targetW < entry.lastAutoSyncedBodyWidth
      ) {
        entry.lastAutoSyncedBodyWidth = undefined;
      }
      return;
    }
    if (entry.lastAutoSyncedBodyWidth === targetW) {
      return;
    }
    entry.lastAutoSyncedBodyWidth = targetW;
    this.presenter.resizeWindow(entry.windowId, targetW, currentH);
    if (entry.mode === "normal") {
      const nextW = entry.canvas.width || targetW;
      const nextH = entry.canvas.height || currentH;
      entry.savedBounds = {
        ...entry.savedBounds,
        width: nextW,
        height: nextH,
      };
      this.clampDialogToViewport(entry.dialog, nextW, nextH);
      this.syncWindowServerPosition(entry);
    }
  }

  private applyNormalBounds(
    entry: DialogEntry,
    bounds: SavedWindowBounds,
  ): void {
    entry.lastAutoSyncedBodyWidth = undefined;
    entry.dialog.style.left = `${Math.round(bounds.left)}px`;
    entry.dialog.style.top = `${Math.round(bounds.top)}px`;
    entry.dialog.style.bottom = "";
    this.presenter?.resizeWindow(entry.windowId, bounds.width, bounds.height);
    this.syncNormalBodyWidth(entry);
    this.syncWindowServerPosition(entry);
  }

  private syncCanvasDisplayScale(entry: DialogEntry): void {
    if (entry.isPopup) {
      return;
    }
    if (entry.mode !== "maximized" && entry.mode !== "fullscreen") {
      entry.canvas.style.width = "";
      entry.canvas.style.height = "";
      entry.canvas.classList.remove("x11-dialog__canvas--scaled");
      return;
    }
    const bodyRect = entry.body?.getBoundingClientRect?.();
    if (!bodyRect || bodyRect.width <= 0 || bodyRect.height <= 0) {
      entry.canvas.style.width = "";
      entry.canvas.style.height = "";
      entry.canvas.classList.remove("x11-dialog__canvas--scaled");
      return;
    }
    const cw = entry.canvas.width;
    const ch = entry.canvas.height;
    if (
      cw > 0 &&
      ch > 0 &&
      (cw > bodyRect.width + 1 || ch > bodyRect.height + 1)
    ) {
      const scale = Math.min(bodyRect.width / cw, bodyRect.height / ch);
      entry.canvas.style.width = `${Math.max(1, Math.floor(cw * scale))}px`;
      entry.canvas.style.height = `${Math.max(1, Math.floor(ch * scale))}px`;
      entry.canvas.classList.add("x11-dialog__canvas--scaled");
    } else {
      entry.canvas.style.width = "";
      entry.canvas.style.height = "";
      entry.canvas.classList.remove("x11-dialog__canvas--scaled");
    }
  }

  private syncViewportSize(entry: DialogEntry): void {
    if (entry.mode !== "maximized" && entry.mode !== "fullscreen") {
      return;
    }
    const headerH = this.getEntryHeaderHeight(entry);
    const bodyRect = entry.body?.getBoundingClientRect();
    const vv =
      typeof window !== "undefined" ? window.visualViewport : undefined;
    const vpW =
      (vv && vv.width > 0 ? vv.width : undefined) ||
      (typeof window !== "undefined" && window.innerWidth) ||
      DEFAULT_SERVER_WIDTH;
    const vpH =
      (vv && vv.height > 0 ? vv.height : undefined) ||
      (typeof window !== "undefined" && window.innerHeight) ||
      DEFAULT_SERVER_HEIGHT;

    const targetW = Math.max(
      MIN_X11_WINDOW_WIDTH,
      Math.floor(bodyRect && bodyRect.width > 0 ? bodyRect.width : vpW),
    );
    const targetH = Math.max(
      MIN_X11_WINDOW_HEIGHT,
      Math.floor(
        bodyRect && bodyRect.height > 0 ? bodyRect.height : vpH - headerH,
      ),
    );

    this.presenter?.resizeWindow(entry.windowId, targetW, targetH);
    this.syncWindowServerPosition(entry);
    this.syncCanvasDisplayScale(entry);
    entry.kioskHandleController?.updateLayout();
  }

  private updateControlButtons(entry: DialogEntry): void {
    if (entry.isPopup || !entry.minBtn || !entry.maxBtn || !entry.fsBtn) {
      return;
    }
    const isMin = entry.mode === "minimized";
    const isMax = entry.mode === "maximized";
    const isFs = entry.mode === "fullscreen";

    entry.dialog.classList.toggle("x11-dialog--minimized", isMin);
    entry.dialog.classList.toggle("x11-dialog--maximized", isMax);
    entry.dialog.classList.toggle("x11-dialog--fullscreen", isFs);

    entry.minBtn.setAttribute("aria-pressed", String(isMin));
    entry.minBtn.setAttribute(
      "aria-label",
      isMin ? "Restore window" : "Minimize window",
    );
    entry.minBtn.title = isMin ? "Restore" : "Minimize";
    setFloatingWindowControlIcon(entry.minBtn, isMin ? "restore" : "minimize");
    entry.minBtn.classList.toggle("x11-dialog__btn--active", isMin);

    entry.maxBtn.setAttribute("aria-pressed", String(isMax));
    entry.maxBtn.setAttribute(
      "aria-label",
      isMax ? "Restore window" : "Maximize window",
    );
    entry.maxBtn.title = isMax ? "Restore" : "Maximize";
    setFloatingWindowControlIcon(entry.maxBtn, isMax ? "restore" : "maximize");
    entry.maxBtn.classList.toggle("x11-dialog__btn--active", isMax);

    entry.fsBtn.setAttribute("aria-pressed", String(isFs));
    entry.fsBtn.setAttribute(
      "aria-label",
      isFs ? "Exit full screen" : "Full screen",
    );
    entry.fsBtn.title = isFs ? "Exit Full Screen" : "Full Screen";
    setFloatingWindowControlIcon(
      entry.fsBtn,
      isFs ? "exit-fullscreen" : "fullscreen",
    );
    entry.fsBtn.classList.toggle("x11-dialog__btn--active", isFs);

    if (entry.pillMinBtn) {
      entry.pillMinBtn.setAttribute("aria-pressed", String(isMin));
      entry.pillMinBtn.setAttribute(
        "aria-label",
        isMin ? "Restore window" : "Minimize window",
      );
      entry.pillMinBtn.title = isMin ? "Restore" : "Minimize";
      setFloatingWindowControlIcon(
        entry.pillMinBtn,
        isMin ? "restore" : "minimize",
      );
      this.setPillButtonLabel(entry.pillMinBtn, isMin ? "Restore" : "Minimize");
      entry.pillMinBtn.classList.toggle("x11-dialog__btn--active", isMin);
    }

    if (entry.pillMaxBtn) {
      entry.pillMaxBtn.setAttribute("aria-pressed", String(isMax));
      entry.pillMaxBtn.setAttribute(
        "aria-label",
        isMax ? "Restore window" : "Maximize window",
      );
      entry.pillMaxBtn.title = isMax ? "Restore" : "Maximize";
      setFloatingWindowControlIcon(
        entry.pillMaxBtn,
        isMax ? "restore" : "maximize",
      );
      this.setPillButtonLabel(entry.pillMaxBtn, isMax ? "Restore" : "Maximize");
      entry.pillMaxBtn.classList.toggle("x11-dialog__btn--active", isMax);
    }

    if (entry.pillFsBtn) {
      entry.pillFsBtn.setAttribute("aria-pressed", String(isFs));
      entry.pillFsBtn.setAttribute(
        "aria-label",
        isFs ? "Exit full screen" : "Full screen",
      );
      entry.pillFsBtn.title = isFs ? "Exit Full Screen" : "Full Screen";
      setFloatingWindowControlIcon(
        entry.pillFsBtn,
        isFs ? "exit-fullscreen" : "fullscreen",
      );
      this.setPillButtonLabel(
        entry.pillFsBtn,
        isFs ? "Exit full screen" : "Full screen",
      );
      entry.pillFsBtn.classList.toggle("x11-dialog__btn--active", isFs);
    }
  }

  private setWindowMode(entry: DialogEntry, nextMode: WindowMode): void {
    if (entry.isPopup || entry.mode === nextMode) {
      return;
    }
    if (entry.isKioskPrimary && this.kioskConfig?.enabled) {
      const tbButtons = this.resolveEntryTitlebar().buttons;
      if (nextMode === "minimized" && !tbButtons.minimize) {
        return;
      }
      if (nextMode === "normal" && !tbButtons.maximize && !tbButtons.minimize) {
        return;
      }
    }

    const prevMode = entry.mode;
    if (prevMode === "normal") {
      entry.savedBounds = this.captureDialogBounds(entry);
    }

    if (prevMode === "fullscreen" && nextMode !== "fullscreen") {
      entry.nativeFullscreenActive = false;
      this.exitNativeFullscreen();
    }

    if (nextMode === "minimized") {
      if (prevMode === "maximized") {
        entry.restoreModeAfterMinimize = "maximized";
      } else if (prevMode === "fullscreen") {
        entry.restoreModeAfterMinimize = entry.restoreModeAfterFullscreen;
      } else {
        entry.restoreModeAfterMinimize = "normal";
      }
      entry.mode = "minimized";
      entry.moreMenuController?.close({ restoreFocus: "none" });
      this.updateControlButtons(entry);
      registerMinimizedFloatingWindow(entry.dialog as HTMLDialogElement);
      return;
    }

    if (nextMode === "maximized") {
      if (
        prevMode === "fullscreen" &&
        entry.restoreModeAfterFullscreen === "normal"
      ) {
        // restoreModeAfterMinimize untouched
      }
      entry.mode = "maximized";
      entry.dialog.style.left = "0px";
      entry.dialog.style.top = "0px";
      entry.dialog.style.bottom = "";
      this.bringToFront(entry.dialog, entry.windowId);
      this.updateControlButtons(entry);
      if (prevMode === "minimized") {
        unregisterMinimizedFloatingWindow(entry.dialog as HTMLDialogElement);
        this.presenter?.invalidateWindow(entry.windowId);
      }
      this.syncViewportSize(entry);
      return;
    }

    if (nextMode === "fullscreen") {
      entry.restoreModeAfterFullscreen =
        prevMode === "maximized" ? "maximized" : "normal";
      entry.mode = "fullscreen";
      entry.dialog.style.left = "0px";
      entry.dialog.style.top = "0px";
      entry.dialog.style.bottom = "";
      this.bringToFront(entry.dialog, entry.windowId);
      this.updateControlButtons(entry);
      if (prevMode === "minimized") {
        unregisterMinimizedFloatingWindow(entry.dialog as HTMLDialogElement);
        this.presenter?.invalidateWindow(entry.windowId);
      }
      const surface = entry.surface;
      const req =
        surface?.requestFullscreen || (surface as any)?.webkitRequestFullscreen;
      if (surface && typeof req === "function") {
        try {
          Promise.resolve(req.call(surface))
            .then(() => {
              if (
                entry.mode === "fullscreen" &&
                this.isNativeDialogFullscreen(surface)
              ) {
                entry.nativeFullscreenActive = true;
                this.syncViewportSize(entry);
              }
            })
            .catch(() => {
              /* CSS fullscreen remains active as fallback */
            });
        } catch {
          /* CSS fullscreen remains active as fallback */
        }
      }
      this.syncViewportSize(entry);
      return;
    }

    // Restoring to normal
    entry.mode = "normal";
    this.updateControlButtons(entry);
    if (prevMode === "minimized") {
      unregisterMinimizedFloatingWindow(entry.dialog as HTMLDialogElement);
      this.presenter?.invalidateWindow(entry.windowId);
    }
    this.applyNormalBounds(entry, entry.savedBounds);
    this.syncCanvasDisplayScale(entry);
    this.bringToFront(entry.dialog, entry.windowId);
  }

  private wireCanvasInteractions(options: {
    windowId: number;
    canvas: HTMLCanvasElement;
    onFocusRaise: () => void;
    onEscapeFullscreen?: () => boolean;
    shouldFocusCanvas?: () => boolean;
    shouldInterceptPointerDown?: () => boolean;
  }): () => void {
    const {
      windowId,
      canvas,
      onFocusRaise,
      onEscapeFullscreen,
      shouldFocusCanvas,
      shouldInterceptPointerDown,
    } = options;
    let activeCanvasPointer: { pointerId: number; button: number } | null =
      null;

    const canvasPos = (ev: MouseEvent) => {
      const rect = canvas.getBoundingClientRect();
      const sx = rect.width > 0 ? canvas.width / rect.width : 1;
      const sy = rect.height > 0 ? canvas.height / rect.height : 1;
      return {
        x: (ev.clientX - rect.left) * sx,
        y: (ev.clientY - rect.top) * sy,
      };
    };

    const onCanvasPointerMove = (ev: PointerEvent) => {
      const pointerId = typeof ev.pointerId === "number" ? ev.pointerId : 0;
      if (
        activeCanvasPointer
          ? pointerId !== activeCanvasPointer.pointerId
          : ev.isPrimary === false
      ) {
        return;
      }
      const p = canvasPos(ev);
      this.enqueuePointerMove(windowId, p.x, p.y);
    };

    const onCanvasPointerDown = (ev: PointerEvent) => {
      const pointerId = typeof ev.pointerId === "number" ? ev.pointerId : 0;
      if (activeCanvasPointer && pointerId !== activeCanvasPointer.pointerId) {
        return;
      }
      if (!activeCanvasPointer && ev.isPrimary === false) {
        return;
      }
      if (shouldInterceptPointerDown?.()) {
        ev.preventDefault();
        ev.stopPropagation();
        return;
      }
      ev.preventDefault();
      canvas.classList.add("x11-dialog__canvas--pointer-focused");
      if (!shouldFocusCanvas || shouldFocusCanvas()) {
        canvas.focus?.({ preventScroll: true });
      }
      onFocusRaise();
      const button =
        typeof ev.button === "number" && ev.button >= 0 ? ev.button : 0;
      activeCanvasPointer = { pointerId, button };
      try {
        canvas.setPointerCapture?.(pointerId);
      } catch {
        /* ignore pointer capture errors in synthetic events */
      }
      this.flushPendingPointerMove();
      const p = canvasPos(ev);
      this.presenter?.handlePointerButton(windowId, p.x, p.y, button, true);
    };

    const releaseCanvasPointer = (ev: PointerEvent) => {
      const pointerId = typeof ev.pointerId === "number" ? ev.pointerId : 0;
      if (
        activeCanvasPointer
          ? pointerId !== activeCanvasPointer.pointerId
          : ev.isPrimary === false
      ) {
        return;
      }
      const button = activeCanvasPointer
        ? activeCanvasPointer.button
        : typeof ev.button === "number" && ev.button >= 0
          ? ev.button
          : 0;
      activeCanvasPointer = null;
      try {
        canvas.releasePointerCapture?.(pointerId);
      } catch {
        /* ignore pointer capture errors in synthetic events */
      }
      this.flushPendingPointerMove();
      const p = canvasPos(ev);
      this.presenter?.handlePointerButton(windowId, p.x, p.y, button, false);
    };

    const onWheel = (ev: WheelEvent) => {
      ev.preventDefault();
      this.flushPendingPointerMove();
      const p = canvasPos(ev);
      this.presenter?.handleWheel(windowId, p.x, p.y, ev.deltaY);
    };

    const onContextMenu = (ev: MouseEvent) => {
      ev.preventDefault();
    };

    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape" && onEscapeFullscreen?.()) {
        ev.preventDefault();
        ev.stopPropagation();
        return;
      }
      if (
        this.keyboardConfig.captureShortcuts &&
        shouldPreventX11BrowserShortcut(ev)
      ) {
        ev.preventDefault();
      }
      if (this.presenter?.handleKey(ev, true)) {
        ev.preventDefault();
      }
    };

    const onKeyUp = (ev: KeyboardEvent) => {
      if (this.presenter?.handleKey(ev, false)) {
        ev.preventDefault();
      }
    };

    const onBlur = () => {
      canvas.classList.remove("x11-dialog__canvas--pointer-focused");
    };

    canvas.addEventListener("pointermove", onCanvasPointerMove);
    canvas.addEventListener("pointerdown", onCanvasPointerDown);
    canvas.addEventListener("pointerup", releaseCanvasPointer);
    canvas.addEventListener("pointercancel", releaseCanvasPointer);
    canvas.addEventListener("wheel", onWheel, { passive: false });
    canvas.addEventListener("contextmenu", onContextMenu);
    canvas.addEventListener("keydown", onKeyDown);
    canvas.addEventListener("keyup", onKeyUp);
    canvas.addEventListener("blur", onBlur);

    return () => {
      canvas.removeEventListener("pointermove", onCanvasPointerMove);
      canvas.removeEventListener("pointerdown", onCanvasPointerDown);
      canvas.removeEventListener("pointerup", releaseCanvasPointer);
      canvas.removeEventListener("pointercancel", releaseCanvasPointer);
      canvas.removeEventListener("wheel", onWheel);
      canvas.removeEventListener("contextmenu", onContextMenu);
      canvas.removeEventListener("keydown", onKeyDown);
      canvas.removeEventListener("keyup", onKeyUp);
      canvas.removeEventListener("blur", onBlur);
    };
  }

  private handlePopupOpen(info: X11WindowInfo): void {
    const container = this.getContainer();
    if (!container) {
      return;
    }

    const role = info.popupRole ?? "menu";
    const popupLabel =
      info.title && info.title !== "X11 Window"
        ? info.title
        : getPopupDefaultLabel(role);

    const popup = document.createElement("div");
    popup.setAttribute("popover", "manual");
    popup.className = "x11-popup";
    popup.dataset.x11WindowId = String(info.id);
    popup.dataset.mode = "popup";
    popup.setAttribute("role", role);
    popup.setAttribute("aria-label", popupLabel);
    popup.style.zIndex = String(nextFloatingWindowZIndex());

    const canvas = document.createElement("canvas");
    canvas.className = "x11-dialog__canvas x11-popup__canvas";
    canvas.tabIndex = -1;
    canvas.setAttribute("role", "application");
    canvas.setAttribute("aria-label", `${popupLabel} interactive display`);
    canvas.width = info.width;
    canvas.height = info.height;

    popup.appendChild(canvas);
    container.appendChild(popup);

    const { left, top } = this.clampPopupToViewport(
      popup,
      info.x,
      info.y,
      info.width,
      info.height,
    );
    if (left !== info.x || top !== info.y) {
      this.presenter?.moveWindow(info.id, left, top);
    }

    const ctx = canvas.getContext("2d", { alpha: false });

    const onWindowResize = () => {
      const current = this.presenter?.getWindowInfo(info.id);
      const rawX = current?.x ?? parseFloat(popup.style.left);
      const rawY = current?.y ?? parseFloat(popup.style.top);
      const next = this.clampPopupToViewport(
        popup,
        Number.isFinite(rawX) ? rawX : POPUP_VIEWPORT_MARGIN_PX,
        Number.isFinite(rawY) ? rawY : POPUP_VIEWPORT_MARGIN_PX,
        canvas.width || info.width,
        canvas.height || info.height,
      );
      if (next.left !== current?.x || next.top !== current?.y) {
        this.presenter?.moveWindow(info.id, next.left, next.top);
      }
    };

    const cleanupCanvas = this.wireCanvasInteractions({
      windowId: info.id,
      canvas,
      onFocusRaise: () => {
        popup.style.zIndex = String(nextFloatingWindowZIndex());
        this.presenter?.raiseWindow(info.id);
      },
    });
    window?.addEventListener("resize", onWindowResize);

    const entry: DialogEntry = {
      windowId: info.id,
      isPopup: true,
      title: info.title,
      dialog: popup,
      canvas,
      ctx,
      mode: "popup",
      restoreModeAfterMinimize: "normal",
      restoreModeAfterFullscreen: "normal",
      savedBounds: {
        left,
        top,
        width: Math.max(1, info.width),
        height: Math.max(1, info.height),
      },
      nativeFullscreenActive: false,
      cleanup: () => {
        window?.removeEventListener("resize", onWindowResize);
        cleanupCanvas();
        closeNonModalPopoverDialog(popup);
        popup.remove();
      },
    };

    this.dialogs.set(info.id, entry);
    this.ensureDocumentPointerTracking();
    openNonModalPopoverDialog(popup);
    this.notifyWindowsChanged();
  }

  private handleWindowOpen(info: X11WindowInfo): void {
    if (this.dialogs.has(info.id)) {
      this.handleWindowUpdate(info);
      return;
    }

    if (info.isPopup) {
      this.handlePopupOpen(info);
      return;
    }

    const container = this.getContainer();
    if (!container) {
      return;
    }

    const dialog = document.createElement("dialog");
    dialog.setAttribute("popover", "manual");
    dialog.className = "x11-dialog";
    dialog.dataset.x11WindowId = String(info.id);
    const titleId = `x11-title-${info.id}`;
    dialog.setAttribute("aria-labelledby", titleId);

    const vpW =
      (typeof window !== "undefined" && window.innerWidth) ||
      DEFAULT_SERVER_WIDTH;
    const offset = (this.cascadeIndex++ * 28) % 220;
    const rawLeft = (vpW < 640 ? 8 : 48) + offset;
    const rawTop = (vpW < 640 ? 8 : 48) + offset;
    dialog.style.left = `${rawLeft}px`;
    dialog.style.top = `${rawTop}px`;
    const { left: initialLeft, top: initialTop } = this.clampDialogToViewport(
      dialog,
      info.width,
      info.height,
    );
    dialog.style.zIndex = String(nextFloatingWindowZIndex());

    const header = document.createElement("header");
    header.className = "x11-dialog__header";

    const titleEl = document.createElement("h2");
    titleEl.id = titleId;
    titleEl.className = "x11-dialog__title";
    titleEl.textContent = info.title;

    const controls = document.createElement("div");
    controls.className = "x11-dialog__controls";

    const addMoreItemLabel = (btn: HTMLButtonElement, text: string) => {
      const span = document.createElement("span");
      span.className = "x11-dialog__more-label";
      span.textContent = text;
      btn.appendChild(span);
    };

    const moreBtn = document.createElement("button");
    moreBtn.type = "button";
    moreBtn.id = `x11-more-trigger-${info.id}`;
    moreBtn.className = "x11-dialog__btn x11-dialog__more";
    moreBtn.dataset.action = "more-actions";
    moreBtn.setAttribute("aria-label", "More window actions");
    moreBtn.title = "More actions";
    setFloatingWindowControlIcon(moreBtn, "more-vert");

    const moreMenu = document.createElement("div");
    moreMenu.id = `x11-more-menu-${info.id}`;
    moreMenu.className = "x11-dialog__more-menu";

    const moreList = document.createElement("div");
    moreList.className = "x11-dialog__more-list";
    moreList.setAttribute("focusgroup", "menu nomemory");

    const moreSep = document.createElement("hr");
    moreSep.className = "x11-dialog__more-sep";
    moreSep.setAttribute("aria-hidden", "true");

    const importBtn = document.createElement("button");
    importBtn.type = "button";
    importBtn.className = "x11-dialog__more-item";
    importBtn.dataset.action = "import-file";
    importBtn.setAttribute("aria-label", "Import file into X11 window");
    importBtn.title = "Import file";
    setFloatingWindowControlIcon(importBtn, "import");
    addMoreItemLabel(importBtn, "Import file");

    const appsBtn = document.createElement("button");
    appsBtn.type = "button";
    appsBtn.className = "x11-dialog__more-item";
    appsBtn.dataset.action = "open-apps";
    appsBtn.setAttribute("aria-label", "Open application launcher");
    appsBtn.setAttribute("aria-haspopup", "dialog");
    appsBtn.title = "Applications";
    setFloatingWindowControlIcon(appsBtn, "apps");
    addMoreItemLabel(appsBtn, "Applications");
    appsBtn.hidden = true;

    const keyboardBtn = document.createElement("button");
    keyboardBtn.type = "button";
    keyboardBtn.className = "x11-dialog__more-item";
    keyboardBtn.dataset.action = "toggle-keyboard";
    keyboardBtn.setAttribute("role", "menuitemcheckbox");
    keyboardBtn.setAttribute("aria-checked", "false");
    keyboardBtn.setAttribute("aria-label", "Toggle virtual keyboard");
    keyboardBtn.title = "Virtual keyboard";
    setFloatingWindowControlIcon(keyboardBtn, "keyboard");
    addMoreItemLabel(keyboardBtn, "Keyboard");
    keyboardBtn.hidden = true;

    const usbBtn = document.createElement("button");
    usbBtn.type = "button";
    usbBtn.className = "x11-dialog__more-item x11-dialog__usb";
    usbBtn.dataset.action = "open-usb";
    usbBtn.setAttribute("aria-label", "WebVM USB devices");
    usbBtn.setAttribute("aria-haspopup", "dialog");
    usbBtn.title = "WebVM USB devices";
    setFloatingWindowControlIcon(usbBtn, "usb");
    addMoreItemLabel(usbBtn, "WebUSB");
    usbBtn.hidden = true;

    const bluetoothBtn = document.createElement("button");
    bluetoothBtn.type = "button";
    bluetoothBtn.className = "x11-dialog__more-item x11-dialog__bluetooth";
    bluetoothBtn.dataset.action = "open-bluetooth";
    bluetoothBtn.setAttribute("aria-label", "WebVM Bluetooth devices");
    bluetoothBtn.setAttribute("aria-haspopup", "dialog");
    bluetoothBtn.title = "WebVM Bluetooth devices";
    setFloatingWindowControlIcon(bluetoothBtn, "bluetooth");
    addMoreItemLabel(bluetoothBtn, "Web Bluetooth");
    bluetoothBtn.hidden = true;

    const serialBtn = document.createElement("button");
    serialBtn.type = "button";
    serialBtn.className = "x11-dialog__more-item x11-dialog__serial";
    serialBtn.dataset.action = "open-serial";
    serialBtn.setAttribute("aria-label", "WebVM Serial ports");
    serialBtn.setAttribute("aria-haspopup", "dialog");
    serialBtn.title = "WebVM Serial ports";
    setFloatingWindowControlIcon(serialBtn, "serial");
    addMoreItemLabel(serialBtn, "Web Serial");
    serialBtn.hidden = true;

    moreList.append(
      appsBtn,
      importBtn,
      keyboardBtn,
      moreSep,
      usbBtn,
      bluetoothBtn,
      serialBtn,
    );
    moreMenu.appendChild(moreList);

    const audioBtn = document.createElement("button");
    audioBtn.type = "button";
    audioBtn.className = "x11-dialog__btn";
    audioBtn.dataset.action = "toggle-audio";
    audioBtn.hidden = true;

    const minBtn = document.createElement("button");
    minBtn.type = "button";
    minBtn.className = "x11-dialog__btn";
    minBtn.dataset.action = "minimize";
    minBtn.setAttribute("aria-label", "Minimize window");
    minBtn.setAttribute("aria-pressed", "false");
    minBtn.title = "Minimize";
    setFloatingWindowControlIcon(minBtn, "minimize");

    const maxBtn = document.createElement("button");
    maxBtn.type = "button";
    maxBtn.className = "x11-dialog__btn";
    maxBtn.dataset.action = "maximize";
    maxBtn.setAttribute("aria-label", "Maximize window");
    maxBtn.setAttribute("aria-pressed", "false");
    maxBtn.title = "Maximize";
    setFloatingWindowControlIcon(maxBtn, "maximize");

    const fsBtn = document.createElement("button");
    fsBtn.type = "button";
    fsBtn.className = "x11-dialog__btn";
    fsBtn.dataset.action = "fullscreen";
    fsBtn.setAttribute("aria-label", "Full screen");
    fsBtn.setAttribute("aria-pressed", "false");
    fsBtn.title = "Full Screen";
    setFloatingWindowControlIcon(fsBtn, "fullscreen");

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "x11-dialog__close";
    closeBtn.dataset.action = "close";
    closeBtn.setAttribute("aria-label", "Close window");
    closeBtn.title = "Close";
    setFloatingWindowControlIcon(closeBtn, "close");

    const exitBtn = document.createElement("button");
    exitBtn.type = "button";
    exitBtn.className = "x11-dialog__btn";
    exitBtn.dataset.action = "kiosk-exit";
    exitBtn.setAttribute("aria-label", "Open ShadowClaw");
    exitBtn.title = "Open ShadowClaw";
    setFloatingWindowControlIcon(exitBtn, "kiosk-exit");
    exitBtn.hidden = true;

    controls.append(
      moreBtn,
      moreMenu,
      audioBtn,
      minBtn,
      maxBtn,
      fsBtn,
      closeBtn,
      exitBtn,
    );
    header.append(titleEl, controls);

    const revealZone = document.createElement("div");
    revealZone.className = "x11-titlebar-reveal-zone";
    revealZone.hidden = true;

    const body = document.createElement("div");
    body.className = "x11-dialog__body";

    const kioskPill = document.createElement("div");
    kioskPill.className = "x11-kiosk-pill";
    kioskPill.id = `x11-kiosk-controls-${info.id}`;
    kioskPill.hidden = true;

    const addPillLabel = (btn: HTMLButtonElement, text: string) => {
      const span = document.createElement("span");
      span.className = "x11-kiosk-pill__label";
      span.textContent = text;
      btn.appendChild(span);
    };

    const pillImportBtn = document.createElement("button");
    pillImportBtn.type = "button";
    pillImportBtn.className = "x11-kiosk-pill__btn";
    pillImportBtn.dataset.action = "kiosk-import";
    pillImportBtn.setAttribute("aria-label", "Import file into X11 window");
    pillImportBtn.title = "Import file";
    setFloatingWindowControlIcon(pillImportBtn, "import");
    addPillLabel(pillImportBtn, "Import file");
    pillImportBtn.hidden = true;

    const pillAppsBtn = document.createElement("button");
    pillAppsBtn.type = "button";
    pillAppsBtn.className = "x11-kiosk-pill__btn";
    pillAppsBtn.dataset.action = "kiosk-apps";
    pillAppsBtn.setAttribute("aria-label", "Open application launcher");
    pillAppsBtn.setAttribute("aria-haspopup", "dialog");
    pillAppsBtn.title = "Applications";
    setFloatingWindowControlIcon(pillAppsBtn, "apps");
    addPillLabel(pillAppsBtn, "Apps");
    pillAppsBtn.hidden = true;

    const pillKeyboardBtn = document.createElement("button");
    pillKeyboardBtn.type = "button";
    pillKeyboardBtn.className = "x11-kiosk-pill__btn";
    pillKeyboardBtn.dataset.action = "kiosk-keyboard";
    pillKeyboardBtn.setAttribute("aria-label", "Toggle virtual keyboard");
    pillKeyboardBtn.setAttribute("aria-pressed", "false");
    pillKeyboardBtn.title = "Virtual keyboard";
    setFloatingWindowControlIcon(pillKeyboardBtn, "keyboard");
    addPillLabel(pillKeyboardBtn, "Keyboard");
    pillKeyboardBtn.hidden = true;

    const pillUsbBtn = document.createElement("button");
    pillUsbBtn.type = "button";
    pillUsbBtn.className = "x11-kiosk-pill__btn";
    pillUsbBtn.dataset.action = "kiosk-usb";
    pillUsbBtn.setAttribute("aria-label", "WebVM USB devices");
    pillUsbBtn.setAttribute("aria-haspopup", "dialog");
    pillUsbBtn.title = "WebVM USB devices";
    setFloatingWindowControlIcon(pillUsbBtn, "usb");
    addPillLabel(pillUsbBtn, "USB");
    pillUsbBtn.hidden = true;

    const pillBluetoothBtn = document.createElement("button");
    pillBluetoothBtn.type = "button";
    pillBluetoothBtn.className = "x11-kiosk-pill__btn";
    pillBluetoothBtn.dataset.action = "kiosk-bluetooth";
    pillBluetoothBtn.setAttribute("aria-label", "WebVM Bluetooth devices");
    pillBluetoothBtn.setAttribute("aria-haspopup", "dialog");
    pillBluetoothBtn.title = "WebVM Bluetooth devices";
    setFloatingWindowControlIcon(pillBluetoothBtn, "bluetooth");
    addPillLabel(pillBluetoothBtn, "Bluetooth");
    pillBluetoothBtn.hidden = true;

    const pillSerialBtn = document.createElement("button");
    pillSerialBtn.type = "button";
    pillSerialBtn.className = "x11-kiosk-pill__btn";
    pillSerialBtn.dataset.action = "kiosk-serial";
    pillSerialBtn.setAttribute("aria-label", "WebVM Serial ports");
    pillSerialBtn.setAttribute("aria-haspopup", "dialog");
    pillSerialBtn.title = "WebVM Serial ports";
    setFloatingWindowControlIcon(pillSerialBtn, "serial");
    addPillLabel(pillSerialBtn, "Serial");
    pillSerialBtn.hidden = true;

    const pillAudioBtn = document.createElement("button");
    pillAudioBtn.type = "button";
    pillAudioBtn.className = "x11-kiosk-pill__btn";
    pillAudioBtn.dataset.action = "kiosk-audio";
    addPillLabel(pillAudioBtn, "Audio");
    pillAudioBtn.hidden = true;

    const pillMinBtn = document.createElement("button");
    pillMinBtn.type = "button";
    pillMinBtn.className = "x11-kiosk-pill__btn";
    pillMinBtn.dataset.action = "kiosk-minimize";
    pillMinBtn.setAttribute("aria-label", "Minimize window");
    pillMinBtn.setAttribute("aria-pressed", "false");
    pillMinBtn.title = "Minimize";
    setFloatingWindowControlIcon(pillMinBtn, "minimize");
    addPillLabel(pillMinBtn, "Minimize");
    pillMinBtn.hidden = true;

    const pillMaxBtn = document.createElement("button");
    pillMaxBtn.type = "button";
    pillMaxBtn.className = "x11-kiosk-pill__btn";
    pillMaxBtn.dataset.action = "kiosk-maximize";
    pillMaxBtn.setAttribute("aria-label", "Restore window");
    pillMaxBtn.setAttribute("aria-pressed", "true");
    pillMaxBtn.title = "Restore";
    setFloatingWindowControlIcon(pillMaxBtn, "restore");
    addPillLabel(pillMaxBtn, "Restore");
    pillMaxBtn.hidden = true;

    const kioskFsBtn = document.createElement("button");
    kioskFsBtn.type = "button";
    kioskFsBtn.className = "x11-kiosk-pill__btn";
    kioskFsBtn.dataset.action = "kiosk-fullscreen";
    kioskFsBtn.setAttribute("aria-label", "Toggle full screen");
    kioskFsBtn.setAttribute("aria-pressed", "false");
    kioskFsBtn.title = "Full Screen";
    setFloatingWindowControlIcon(kioskFsBtn, "fullscreen");
    addPillLabel(kioskFsBtn, "Full screen");

    const pillCloseBtn = document.createElement("button");
    pillCloseBtn.type = "button";
    pillCloseBtn.className = "x11-kiosk-pill__btn";
    pillCloseBtn.dataset.action = "kiosk-close";
    pillCloseBtn.setAttribute("aria-label", "Close window");
    pillCloseBtn.title = "Close";
    setFloatingWindowControlIcon(pillCloseBtn, "close");
    addPillLabel(pillCloseBtn, "Close");
    pillCloseBtn.hidden = true;

    const kioskExitBtn = document.createElement("button");
    kioskExitBtn.type = "button";
    kioskExitBtn.className = "x11-kiosk-pill__btn";
    kioskExitBtn.dataset.action = "kiosk-exit";
    kioskExitBtn.setAttribute("aria-label", "Open ShadowClaw");
    kioskExitBtn.title = "Open ShadowClaw";
    setFloatingWindowControlIcon(kioskExitBtn, "kiosk-exit");
    addPillLabel(kioskExitBtn, "Open ShadowClaw");

    const pillReveal = document.createElement("button");
    pillReveal.type = "button";
    pillReveal.className = "x11-kiosk-pill-reveal x11-kiosk-handle";
    pillReveal.setAttribute("aria-label", "Show window controls");
    pillReveal.title = "Window controls (drag to move)";
    const handleGrip = document.createElement("span");
    handleGrip.className = "x11-kiosk-handle__grip";
    handleGrip.setAttribute("aria-hidden", "true");
    const handleChevron = document.createElementNS(
      "http://www.w3.org/2000/svg",
      "svg",
    );
    handleChevron.setAttribute("class", "x11-kiosk-handle__chevron");
    handleChevron.setAttribute("viewBox", "0 0 12 12");
    handleChevron.setAttribute("width", "12");
    handleChevron.setAttribute("height", "12");
    handleChevron.setAttribute("fill", "none");
    handleChevron.setAttribute("stroke", "currentColor");
    handleChevron.setAttribute("stroke-width", "1.6");
    handleChevron.setAttribute("stroke-linecap", "round");
    handleChevron.setAttribute("stroke-linejoin", "round");
    handleChevron.setAttribute("aria-hidden", "true");
    const chevronPath = document.createElementNS(
      "http://www.w3.org/2000/svg",
      "path",
    );
    chevronPath.setAttribute("d", "M2.5 4.5L6 8L9.5 4.5");
    handleChevron.appendChild(chevronPath);
    pillReveal.append(handleGrip, handleChevron);
    pillReveal.hidden = true;

    kioskPill.append(
      pillAppsBtn,
      pillImportBtn,
      pillKeyboardBtn,
      pillUsbBtn,
      pillBluetoothBtn,
      pillSerialBtn,
      pillAudioBtn,
      pillMinBtn,
      pillMaxBtn,
      kioskFsBtn,
      pillCloseBtn,
      kioskExitBtn,
    );

    const stage = document.createElement("div");
    stage.className = "x11-dialog__stage";

    const dropOverlay = document.createElement("div");
    dropOverlay.className = "x11-dialog__drop-overlay";
    dropOverlay.setAttribute("role", "status");
    dropOverlay.setAttribute("aria-live", "polite");
    dropOverlay.hidden = true;
    const dropOverlayText = document.createElement("span");
    dropOverlayText.className = "x11-dialog__drop-overlay-text";
    dropOverlayText.textContent = "Drop files";
    dropOverlay.appendChild(dropOverlayText);

    const dropNotice = document.createElement("div");
    dropNotice.className = "x11-dialog__drop-notice";
    dropNotice.setAttribute("role", "status");
    dropNotice.setAttribute("aria-live", "polite");
    dropNotice.hidden = true;

    const fileInput = document.createElement("input");
    fileInput.type = "file";
    fileInput.multiple = true;
    fileInput.className = "x11-dialog__file-input";
    fileInput.tabIndex = -1;
    fileInput.setAttribute("aria-hidden", "true");

    const canvas = document.createElement("canvas");
    canvas.className = "x11-dialog__canvas";
    canvas.tabIndex = 0;
    canvas.setAttribute("role", "application");
    canvas.setAttribute(
      "aria-label",
      `${info.title || `X11 window ${info.id}`} interactive display`,
    );
    canvas.width = info.width;
    canvas.height = info.height;

    const surface = document.createElement("div");
    surface.className = "x11-dialog__surface";

    body.append(canvas, dropOverlay, dropNotice, fileInput);
    stage.append(body, pillReveal, kioskPill);
    surface.append(revealZone, header, stage);
    dialog.appendChild(surface);

    const resizeHandles: Array<{
      dir: ResizeDirection;
      el: HTMLDivElement;
    }> = [];
    for (const dir of RESIZE_DIRECTIONS) {
      const handle = document.createElement("div");
      handle.className = `x11-dialog__resize x11-dialog__resize--${dir}`;
      handle.dataset.resize = dir;
      handle.setAttribute("aria-hidden", "true");
      dialog.appendChild(handle);
      resizeHandles.push({ dir, el: handle });
    }

    container.appendChild(dialog);

    const ctx = canvas.getContext("2d", { alpha: false });

    const entry: DialogEntry = {
      windowId: info.id,
      isPopup: false,
      title: info.title,
      dialog,
      surface,
      header,
      stage,
      body,
      titleEl,
      canvas,
      ctx,
      importBtn,
      appsBtn,
      keyboardBtn,
      usbBtn,
      bluetoothBtn,
      serialBtn,
      moreBtn,
      moreMenu,
      moreMenuController: null,
      audioBtn,
      minBtn,
      maxBtn,
      fsBtn,
      closeBtn,
      exitBtn,
      kioskPill,
      pillReveal,
      pillImportBtn,
      pillAppsBtn,
      pillKeyboardBtn,
      pillUsbBtn,
      pillBluetoothBtn,
      pillSerialBtn,
      pillAudioBtn,
      pillMinBtn,
      pillMaxBtn,
      pillFsBtn: kioskFsBtn,
      pillCloseBtn,
      pillExitBtn: kioskExitBtn,
      revealZone,
      dropOverlay,
      dropOverlayText,
      dropNotice,
      fileInput,
      mode: "normal",
      restoreModeAfterMinimize: "normal",
      restoreModeAfterFullscreen: "normal",
      savedBounds: {
        left: initialLeft,
        top: initialTop,
        width: Math.max(1, info.width),
        height: Math.max(1, info.height),
      },
      nativeFullscreenActive: false,
      cleanup: () => {},
    };

    if (this.presenter) {
      const osk = new X11OnScreenKeyboard({
        presenter: this.presenter,
        layout: this.keyboardConfig.layout,
        onFocusProxy: () => entry.inputProxy?.focus(),
        onDone: () => this.dismissEntryKeyboard(entry),
        onAnnounce: (msg) => this.announceStatus(msg),
        onBeforeKeyInject: () => {
          this.activeWindowId = entry.windowId;
          this.presenter?.focusWindow(entry.windowId);
        },
      });
      const inputProxy = new X11InputProxy({
        presenter: this.presenter,
        captureShortcuts: this.keyboardConfig.captureShortcuts,
        getStickyModifierKeysyms: () => osk.getActiveModifierKeysyms(),
        consumeOneShotModifiers: () => osk.consumeOneShotModifiers(),
        onFocusChange: (focused) => {
          if (
            !focused &&
            entry.oskArmed &&
            entry.nativeKeyboardSeen &&
            !this.nativeKeyboardOpen &&
            this.keyboardConfig.virtualKeyboard !== "builtin" &&
            entry.osk?.oskEl.hidden !== false
          ) {
            this.dismissEntryKeyboard(entry);
          }
        },
        onInputActivity: () => {
          entry.oskActivitySinceArm = true;
        },
      });
      entry.osk = osk;
      entry.inputProxy = inputProxy;
      body.appendChild(inputProxy.element);
      surface.append(osk.toolbarEl, osk.oskEl);
    }

    const { showImport, showKeyboard, showApps } =
      this.computeEntryFeatureButtons(entry);
    importBtn.hidden = !showImport;
    appsBtn.hidden = !showApps;
    keyboardBtn.hidden = !showKeyboard;

    entry.moreMenuController = attachX11WindowMoreMenu({
      triggerBtn: moreBtn,
      popoverEl: moreMenu,
      listEl: moreList,
      topGroupItems: [appsBtn, importBtn, keyboardBtn],
      hardwareGroupItems: [usbBtn, bluetoothBtn, serialBtn],
      separatorEl: moreSep,
    });

    const onDialogPointerDown = (ev: PointerEvent) => {
      this.launchFocusIntentVersion++;
      if (
        entry.kioskHandleController?.isOpen() &&
        !this.isEventInsideX11Chrome(ev) &&
        !this.isEventInsideX11Canvas(ev)
      ) {
        entry.kioskHandleController.close({ restoreFocus: "none" });
      }
      this.bringToFront(dialog, info.id);
    };

    const onMinClick = () => {
      if (entry.mode === "minimized") {
        this.setWindowMode(entry, entry.restoreModeAfterMinimize);
      } else {
        this.setWindowMode(entry, "minimized");
      }
    };

    const onMaxClick = () => {
      if (entry.mode === "maximized") {
        this.setWindowMode(entry, "normal");
      } else {
        this.setWindowMode(entry, "maximized");
      }
    };

    const onFsClick = () => {
      if (entry.mode === "fullscreen") {
        this.setWindowMode(entry, entry.restoreModeAfterFullscreen);
      } else {
        this.setWindowMode(entry, "fullscreen");
      }
    };

    const onCloseClick = () => {
      this.presenter?.closeWindow(info.id);
    };

    const onKioskExitClick = () => {
      this.dispatchEvent(
        new CustomEvent("shadow-claw-kiosk-exit-request", {
          bubbles: true,
          composed: true,
        }),
      );
    };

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

    const onHeaderPointerDown = (ev: PointerEvent) => {
      if ((ev.target as HTMLElement | null)?.closest(".x11-dialog__controls")) {
        return;
      }
      this.bringToFront(dialog, info.id);
      if (
        entry.mode === "minimized" ||
        entry.mode === "fullscreen" ||
        (entry.isKioskPrimary && this.kioskConfig?.enabled)
      ) {
        dragState = null;
        return;
      }
      const rect = dialog.getBoundingClientRect();
      dragState = {
        pointerId: ev.pointerId,
        startX: ev.clientX,
        startY: ev.clientY,
        originLeft: rect.left || parseFloat(dialog.style.left) || initialLeft,
        originTop: rect.top || parseFloat(dialog.style.top) || initialTop,
        fromMaximized: entry.mode === "maximized",
        moved: false,
      };
      try {
        header.setPointerCapture?.(ev.pointerId);
      } catch {
        /* ignore pointer capture errors in synthetic events */
      }
    };

    const onHeaderPointerMove = (ev: PointerEvent) => {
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
        const saved = entry.savedBounds;
        const vpW =
          (typeof window !== "undefined" && window.innerWidth) ||
          DEFAULT_SERVER_WIDTH;
        const vpH =
          (typeof window !== "undefined" && window.innerHeight) ||
          DEFAULT_SERVER_HEIGHT;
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
        entry.savedBounds = { ...saved, left: restoredLeft, top: restoredTop };
        this.setWindowMode(entry, "normal");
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
      const maxX = Math.max(0, (window.innerWidth || 1280) - 80);
      const maxY = Math.max(0, (window.innerHeight || 800) - 40);
      const nextLeft = Math.min(maxX, Math.max(0, dragState.originLeft + dx));
      const nextTop = Math.min(maxY, Math.max(0, dragState.originTop + dy));
      dialog.style.left = `${Math.round(nextLeft)}px`;
      dialog.style.top = `${Math.round(nextTop)}px`;
      this.syncWindowServerPosition(entry);
    };

    const onHeaderPointerUp = (ev: PointerEvent) => {
      if (!dragState || ev.pointerId !== dragState.pointerId) {
        return;
      }
      if (dragState.moved && entry.mode === "normal") {
        entry.savedBounds = this.captureDialogBounds(entry);
        this.syncWindowServerPosition(entry);
      }
      dragState = null;
      try {
        header.releasePointerCapture?.(ev.pointerId);
      } catch {
        /* ignore release errors */
      }
    };

    const onHeaderClick = (ev: MouseEvent) => {
      if ((ev.target as HTMLElement | null)?.closest(".x11-dialog__controls")) {
        return;
      }
      if (suppressMinimizedHeaderClick) {
        suppressMinimizedHeaderClick = false;
        return;
      }
      if (entry.mode === "minimized") {
        this.setWindowMode(entry, entry.restoreModeAfterMinimize);
      }
    };

    const onHeaderDblClick = (ev: MouseEvent) => {
      if ((ev.target as HTMLElement | null)?.closest(".x11-dialog__controls")) {
        return;
      }
      if (entry.isKioskPrimary && this.kioskConfig?.enabled) {
        return;
      }
      if (entry.mode === "minimized") {
        this.setWindowMode(entry, entry.restoreModeAfterMinimize);
      } else if (entry.mode === "fullscreen") {
        this.setWindowMode(entry, entry.restoreModeAfterFullscreen);
      } else if (entry.mode === "maximized") {
        this.setWindowMode(entry, "normal");
      } else {
        this.setWindowMode(entry, "maximized");
      }
    };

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
      pendingW: number;
      pendingH: number;
      rafId: number | null;
    } | null = null;

    const flushPendingResize = () => {
      if (!resizeState) {
        return;
      }
      if (
        resizeState.rafId !== null &&
        typeof cancelAnimationFrame === "function"
      ) {
        cancelAnimationFrame(resizeState.rafId);
        resizeState.rafId = null;
      }
      this.presenter?.resizeWindow(
        info.id,
        resizeState.pendingW,
        resizeState.pendingH,
      );
    };

    const computeAndApplyResize = (clientX: number, clientY: number) => {
      if (!resizeState) {
        return;
      }
      const dx = clientX - resizeState.startX;
      const dy = clientY - resizeState.startY;
      const { dir, startLeft, startTop, startW, startH } = resizeState;

      let nextLeft = startLeft;
      let nextTop = startTop;
      let nextW = startW;
      let nextH = startH;

      const minW = this.getEntryMinBodyWidth(entry);
      if (dir.includes("e")) {
        nextW = Math.max(minW, Math.round(startW + dx));
      }
      if (dir.includes("w")) {
        const clampedLeft = Math.max(
          0,
          Math.min(startLeft + startW - minW, startLeft + dx),
        );
        nextW = Math.max(minW, Math.round(startLeft + startW - clampedLeft));
        nextLeft = Math.round(startLeft + startW - nextW);
      }
      if (dir.includes("s")) {
        nextH = Math.max(MIN_X11_WINDOW_HEIGHT, Math.round(startH + dy));
      }
      if (dir.includes("n")) {
        const clampedTop = Math.max(
          0,
          Math.min(startTop + startH - MIN_X11_WINDOW_HEIGHT, startTop + dy),
        );
        nextH = Math.max(
          MIN_X11_WINDOW_HEIGHT,
          Math.round(startTop + startH - clampedTop),
        );
        nextTop = Math.round(startTop + startH - nextH);
      }

      dialog.style.left = `${nextLeft}px`;
      dialog.style.top = `${nextTop}px`;
      if (dir.includes("w") || dir.includes("n")) {
        this.syncWindowServerPosition(entry);
      }
      resizeState.pendingW = nextW;
      resizeState.pendingH = nextH;

      if (typeof requestAnimationFrame === "function") {
        if (resizeState.rafId === null) {
          resizeState.rafId = requestAnimationFrame(() => {
            if (!resizeState) {
              return;
            }
            resizeState.rafId = null;
            this.presenter?.resizeWindow(
              info.id,
              resizeState.pendingW,
              resizeState.pendingH,
            );
          });
        }
      } else {
        this.presenter?.resizeWindow(info.id, nextW, nextH);
      }
    };

    const handleCleanupFns: Array<() => void> = [];
    for (const { dir, el: handleEl } of resizeHandles) {
      const onHandleDown = (ev: PointerEvent) => {
        if (entry.mode !== "normal") {
          return;
        }
        ev.preventDefault();
        ev.stopPropagation();
        this.bringToFront(dialog, info.id);
        entry.isManualResizing = true;
        entry.preOskWidth = undefined;
        const bounds = this.captureDialogBounds(entry);
        resizeState = {
          dir,
          pointerId: ev.pointerId,
          startX: ev.clientX,
          startY: ev.clientY,
          startLeft: bounds.left,
          startTop: bounds.top,
          startW: bounds.width,
          startH: bounds.height,
          handleEl,
          pendingW: bounds.width,
          pendingH: bounds.height,
          rafId: null,
        };
        try {
          handleEl.setPointerCapture?.(ev.pointerId);
        } catch {
          /* ignore pointer capture errors */
        }
      };

      const onHandleMove = (ev: PointerEvent) => {
        if (!resizeState || ev.pointerId !== resizeState.pointerId) {
          return;
        }
        computeAndApplyResize(ev.clientX, ev.clientY);
      };

      const onHandleUp = (ev: PointerEvent) => {
        if (!resizeState || ev.pointerId !== resizeState.pointerId) {
          return;
        }
        computeAndApplyResize(ev.clientX, ev.clientY);
        flushPendingResize();
        entry.isManualResizing = false;
        entry.lastAutoSyncedBodyWidth = undefined;
        this.syncNormalBodyWidth(entry);
        entry.savedBounds = this.captureDialogBounds(entry);
        this.syncWindowServerPosition(entry);
        const capturedEl = resizeState.handleEl;
        resizeState = null;
        try {
          capturedEl.releasePointerCapture?.(ev.pointerId);
        } catch {
          /* ignore release errors */
        }
      };

      handleEl.addEventListener("pointerdown", onHandleDown);
      handleEl.addEventListener("pointermove", onHandleMove);
      handleEl.addEventListener("pointerup", onHandleUp);
      handleEl.addEventListener("pointercancel", onHandleUp);
      handleCleanupFns.push(() => {
        handleEl.removeEventListener("pointerdown", onHandleDown);
        handleEl.removeEventListener("pointermove", onHandleMove);
        handleEl.removeEventListener("pointerup", onHandleUp);
        handleEl.removeEventListener("pointercancel", onHandleUp);
      });
    }

    const onFullscreenChange = () => {
      const active = this.isNativeDialogFullscreen(surface);
      if (active) {
        if (entry.mode === "fullscreen") {
          entry.nativeFullscreenActive = true;
          this.syncViewportSize(entry);
        }
      } else if (entry.nativeFullscreenActive) {
        entry.nativeFullscreenActive = false;
        if (entry.mode === "fullscreen") {
          this.setWindowMode(entry, entry.restoreModeAfterFullscreen);
        }
      }
    };

    const onWindowResize = () => {
      if (entry.mode === "maximized" || entry.mode === "fullscreen") {
        this.syncViewportSize(entry);
      } else if (entry.mode === "minimized") {
        layoutMinimizedFloatingWindows();
      } else {
        this.clampDialogToViewport(
          dialog,
          entry.canvas.width || info.width,
          entry.canvas.height || info.height,
        );
        this.syncWindowServerPosition(entry);
      }
    };

    const onWindowKeyDown = (ev: KeyboardEvent) => {
      if (
        ev.key === "Escape" &&
        entry.mode === "fullscreen" &&
        !entry.nativeFullscreenActive
      ) {
        ev.preventDefault();
        this.setWindowMode(entry, entry.restoreModeAfterFullscreen);
      }
    };

    let bodyResizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver === "function") {
      bodyResizeObserver = new ResizeObserver(() => {
        if (entry.mode === "maximized" || entry.mode === "fullscreen") {
          this.syncViewportSize(entry);
        } else if (entry.mode === "normal") {
          this.syncNormalBodyWidth(entry);
        }
      });
      bodyResizeObserver.observe(body);
    }

    const cleanupCanvas = this.wireCanvasInteractions({
      windowId: info.id,
      canvas,
      onFocusRaise: () => this.bringToFront(dialog, info.id),
      shouldFocusCanvas: () => !entry.oskArmed,
      shouldInterceptPointerDown: () => {
        if (entry.kioskHandleController?.isOpen()) {
          entry.kioskHandleController.close({ restoreFocus: "canvas" });
          return true;
        }
        return false;
      },
      onEscapeFullscreen: () => {
        if (entry.mode === "fullscreen" && !entry.nativeFullscreenActive) {
          this.setWindowMode(entry, entry.restoreModeAfterFullscreen);
          return true;
        }
        return false;
      },
    });

    const onAudioClick = () => {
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
      this.updateEntryAudioButton(entry);
    };

    const audioHost = getSharedAudioHost();
    const vmAudioBus = audioHost.getBus("vm");
    const disposeAudioEffect = effect(() => {
      audioHost.state.get();
      vmAudioBus.muted.get();
      this.updateEntryAudioButton(entry);
    });
    const unsubAudioHost = audioHost.subscribe(() => {
      this.updateEntryAudioButton(entry);
    });
    entry.audioEffectCleanup = () => {
      disposeAudioEffect();
      unsubAudioHost();
    };
    this.updateEntryAudioButton(entry);

    const usbHost = getSharedVmUsbHost();
    const disposeUsbEffect = effect(() => {
      usbHost.connected.get();
      usbHost.ports.get();
      this.updateEntryUsbButton(entry);
    });
    entry.usbEffectCleanup = () => {
      disposeUsbEffect();
    };
    this.updateEntryUsbButton(entry);

    const onUsbClick = () => {
      entry.moreMenuController?.close({ restoreFocus: "none" });
      this.toggleUsbPopover();
    };
    const onPillUsbClick = () => {
      entry.kioskHandleController?.close({ restoreFocus: "none" });
      this.toggleUsbPopover();
    };

    const btHost = getSharedVmBluetoothHost();
    const disposeBtEffect = effect(() => {
      btHost.connected.get();
      btHost.scanning.get();
      btHost.connectedIds.get();
      this.updateEntryBluetoothButton(entry);
    });
    entry.bluetoothEffectCleanup = () => {
      disposeBtEffect();
    };
    this.updateEntryBluetoothButton(entry);

    const onBluetoothClick = () => {
      entry.moreMenuController?.close({ restoreFocus: "none" });
      this.toggleBluetoothPopover();
    };
    const onPillBluetoothClick = () => {
      entry.kioskHandleController?.close({ restoreFocus: "none" });
      this.toggleBluetoothPopover();
    };

    const serialHost = getSharedVmSerialHost();
    const disposeSerialEffect = effect(() => {
      serialHost.connected.get();
      serialHost.ports.get();
      this.updateEntrySerialButton(entry);
    });
    entry.serialEffectCleanup = () => {
      disposeSerialEffect();
    };
    this.updateEntrySerialButton(entry);

    const onSerialClick = () => {
      entry.moreMenuController?.close({ restoreFocus: "none" });
      this.toggleSerialPopover();
    };
    const onPillSerialClick = () => {
      entry.kioskHandleController?.close({ restoreFocus: "none" });
      this.toggleSerialPopover();
    };

    const onImportClick = () => {
      entry.moreMenuController?.close({ restoreFocus: "none" });
      if (this.dragAndDropConfig.enabled) {
        fileInput.click();
      }
    };

    const onAppsClick = () => {
      entry.moreMenuController?.close({ restoreFocus: "none" });
      this.toggleLauncher();
    };
    const onPillAppsClick = () => {
      entry.kioskHandleController?.close({ restoreFocus: "none" });
      this.toggleLauncher();
    };

    const onKeyboardClick = () => {
      entry.moreMenuController?.close({ restoreFocus: "none" });
      this.toggleEntryKeyboard(entry);
    };
    const onKeyboardKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === " " || ev.key === "Spacebar") {
        ev.preventDefault();
        ev.stopPropagation();
        this.toggleEntryKeyboard(entry, { keepFocus: true });
      }
    };

    const onPillImportClick = () => {
      onImportClick();
      entry.kioskHandleController?.close({ restoreFocus: "none" });
    };
    const onPillKeyboardClick = () => {
      const armed = this.toggleEntryKeyboard(entry);
      if (armed) {
        entry.kioskHandleController?.close({ restoreFocus: "none" });
      }
    };
    const onPillMinClick = () => {
      onMinClick();
      entry.kioskHandleController?.close({ restoreFocus: "none" });
    };
    const onPillFsClick = () => {
      onFsClick();
      entry.kioskHandleController?.close({ restoreFocus: "none" });
    };
    const onPillCloseClick = () => {
      onCloseClick();
      entry.kioskHandleController?.close({ restoreFocus: "none" });
    };
    const onPillExitClick = () => {
      onKioskExitClick();
      entry.kioskHandleController?.close({ restoreFocus: "none" });
    };

    const onFileInputChange = () => {
      const files = fileInput.files ? Array.from(fileInput.files) : [];
      fileInput.value = "";
      if (files.length === 0) {
        return;
      }
      const winInfo = this.presenter?.getWindowInfo(entry.windowId);
      const localX = Math.round((canvas.width || 100) / 2);
      const localY = Math.round((canvas.height || 100) / 2);
      const rootX = (winInfo?.x ?? 0) + localX;
      const rootY = (winInfo?.y ?? 0) + localY;
      void this.handleDropOrImportFiles(
        entry,
        files,
        localX,
        localY,
        rootX,
        rootY,
      );
    };

    let dragDepth = 0;
    const isDragPayloadAcceptable = (dt: DataTransfer | null | undefined) => {
      if (!dt) return true;
      const types = dt.types ? Array.from(dt.types) : [];
      if (dt.files && dt.files.length > 0) return true;
      if (types.includes("Files") || types.includes("application/x-moz-file")) {
        return true;
      }
      if (
        this.dragAndDropConfig.allowTextDrop &&
        (types.includes("text/plain") || types.includes("text/uri-list"))
      ) {
        return true;
      }
      return types.length === 0;
    };

    const onDragEnter = (ev: DragEvent) => {
      if (!this.dragAndDropConfig.enabled) return;
      ev.preventDefault();
      ev.stopPropagation();
      dragDepth += 1;
      if (!isDragPayloadAcceptable(ev.dataTransfer)) {
        return;
      }
      const { localX, localY, rootX, rootY } = this.canvasClientCoords(
        entry,
        ev.clientX ?? 0,
        ev.clientY ?? 0,
      );
      const xdndAware =
        this.dragAndDropConfig.mode !== "stage-only" &&
        Boolean(this.xdndBridge?.isWindowXdndAware(entry.windowId));
      dropOverlayText.textContent = xdndAware
        ? `Drop to open in ${entry.title || "X11 app"}`
        : `Drop to copy to ${this.dragAndDropConfig.stagingDir}`;
      dropOverlay.hidden = false;
      if (xdndAware && this.xdndBridge) {
        this.xdndBridge.position(
          entry.windowId,
          rootX,
          rootY,
          ["text/uri-list"],
          localX,
          localY,
        );
      }
    };

    const onDragOver = (ev: DragEvent) => {
      if (!this.dragAndDropConfig.enabled) return;
      ev.preventDefault();
      ev.stopPropagation();
      if (ev.dataTransfer) {
        ev.dataTransfer.dropEffect = "copy";
      }
      if (!isDragPayloadAcceptable(ev.dataTransfer)) {
        return;
      }
      dropOverlay.hidden = false;
      if (
        this.dragAndDropConfig.mode !== "stage-only" &&
        this.xdndBridge?.isWindowXdndAware(entry.windowId)
      ) {
        const { localX, localY, rootX, rootY } = this.canvasClientCoords(
          entry,
          ev.clientX ?? 0,
          ev.clientY ?? 0,
        );
        this.xdndBridge.position(
          entry.windowId,
          rootX,
          rootY,
          ["text/uri-list"],
          localX,
          localY,
        );
      }
    };

    const onDragLeave = (ev: DragEvent) => {
      if (!this.dragAndDropConfig.enabled) return;
      ev.preventDefault();
      ev.stopPropagation();
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) {
        dropOverlay.hidden = true;
        this.xdndBridge?.leave();
      }
    };

    const onDrop = (ev: DragEvent) => {
      if (!this.dragAndDropConfig.enabled) return;
      ev.preventDefault();
      ev.stopPropagation();
      dragDepth = 0;
      dropOverlay.hidden = true;
      const { localX, localY, rootX, rootY } = this.canvasClientCoords(
        entry,
        ev.clientX ?? 0,
        ev.clientY ?? 0,
      );
      const dt = ev.dataTransfer;
      const files = dt?.files ? Array.from(dt.files) : [];
      if (files.length > 0) {
        void this.handleDropOrImportFiles(
          entry,
          files,
          localX,
          localY,
          rootX,
          rootY,
        );
        return;
      }
      this.xdndBridge?.leave();
      if (this.dragAndDropConfig.allowTextDrop && dt) {
        const text =
          dt.getData?.("text/plain") || dt.getData?.("text/uri-list") || "";
        if (text.length > 0) {
          void (async () => {
            if (
              this.dragAndDropConfig.mode !== "stage-only" &&
              this.xdndBridge?.isWindowXdndAware(entry.windowId)
            ) {
              const res = await this.xdndBridge.drop(
                entry.windowId,
                rootX,
                rootY,
                { text },
                localX,
                localY,
              );
              if (res.accepted || res.finished) {
                this.announceStatus(
                  `Dropped text into ${entry.title || "X11 app"}`,
                );
                return;
              }
            }
            this.presenter?.injectText(text);
            this.announceStatus("Inserted dropped text into X11 window");
          })();
        }
      }
    };

    dialog.addEventListener("pointerdown", onDialogPointerDown);
    dialog.addEventListener("dragenter", onDragEnter as EventListener);
    dialog.addEventListener("dragover", onDragOver as EventListener);
    dialog.addEventListener("dragleave", onDragLeave as EventListener);
    dialog.addEventListener("drop", onDrop as EventListener);
    importBtn.addEventListener("click", onImportClick);
    pillImportBtn.addEventListener("click", onPillImportClick);
    appsBtn.addEventListener("click", onAppsClick);
    pillAppsBtn.addEventListener("click", onPillAppsClick);
    keyboardBtn.addEventListener("click", onKeyboardClick);
    keyboardBtn.addEventListener("keydown", onKeyboardKeyDown);
    pillKeyboardBtn.addEventListener("click", onPillKeyboardClick);
    usbBtn.addEventListener("click", onUsbClick);
    pillUsbBtn.addEventListener("click", onPillUsbClick);
    bluetoothBtn.addEventListener("click", onBluetoothClick);
    pillBluetoothBtn.addEventListener("click", onPillBluetoothClick);
    serialBtn.addEventListener("click", onSerialClick);
    pillSerialBtn.addEventListener("click", onPillSerialClick);
    fileInput.addEventListener("change", onFileInputChange);
    audioBtn.addEventListener("click", onAudioClick);
    pillAudioBtn.addEventListener("click", onAudioClick);
    minBtn.addEventListener("click", onMinClick);
    pillMinBtn.addEventListener("click", onPillMinClick);
    maxBtn.addEventListener("click", onMaxClick);
    pillMaxBtn.addEventListener("click", onMaxClick);
    fsBtn.addEventListener("click", onFsClick);
    kioskFsBtn.addEventListener("click", onPillFsClick);
    closeBtn.addEventListener("click", onCloseClick);
    pillCloseBtn.addEventListener("click", onPillCloseClick);
    exitBtn.addEventListener("click", onKioskExitClick);
    kioskExitBtn.addEventListener("click", onPillExitClick);
    header.addEventListener("pointerdown", onHeaderPointerDown);
    header.addEventListener("pointermove", onHeaderPointerMove);
    header.addEventListener("pointerup", onHeaderPointerUp);
    header.addEventListener("pointercancel", onHeaderPointerUp);
    header.addEventListener("click", onHeaderClick);
    header.addEventListener("dblclick", onHeaderDblClick);
    surface.addEventListener("fullscreenchange", onFullscreenChange);
    surface.addEventListener("webkitfullscreenchange", onFullscreenChange);
    this.shadowRoot?.addEventListener("fullscreenchange", onFullscreenChange);
    this.shadowRoot?.addEventListener(
      "webkitfullscreenchange",
      onFullscreenChange,
    );
    document?.addEventListener("fullscreenchange", onFullscreenChange);
    document?.addEventListener("webkitfullscreenchange", onFullscreenChange);
    window?.addEventListener("resize", onWindowResize);
    window?.addEventListener("keydown", onWindowKeyDown);

    let initialSyncRaf = 0;

    entry.cleanup = () => {
      this.teardownAutoHide(entry);
      if (entry.oskFallbackTimer) {
        clearTimeout(entry.oskFallbackTimer);
        entry.oskFallbackTimer = null;
      }
      if (entry.dropNoticeTimer) {
        clearTimeout(entry.dropNoticeTimer);
        entry.dropNoticeTimer = null;
      }
      entry.inputProxy?.dispose();
      entry.osk?.dispose();
      entry.moreMenuController?.dispose();
      entry.moreMenuController = null;
      entry.isManualResizing = false;
      entry.audioEffectCleanup?.();
      entry.audioEffectCleanup = null;
      entry.usbEffectCleanup?.();
      entry.usbEffectCleanup = null;
      entry.bluetoothEffectCleanup?.();
      entry.bluetoothEffectCleanup = null;
      entry.serialEffectCleanup?.();
      entry.serialEffectCleanup = null;
      if (initialSyncRaf && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(initialSyncRaf);
        initialSyncRaf = 0;
      }
      if (
        resizeState?.rafId !== null &&
        resizeState?.rafId !== undefined &&
        typeof cancelAnimationFrame === "function"
      ) {
        cancelAnimationFrame(resizeState.rafId);
      }
      resizeState = null;
      bodyResizeObserver?.disconnect();
      if (
        entry.nativeFullscreenActive ||
        this.isNativeDialogFullscreen(surface)
      ) {
        entry.nativeFullscreenActive = false;
        this.exitNativeFullscreen();
      }
      dialog.removeEventListener("pointerdown", onDialogPointerDown);
      dialog.removeEventListener("dragenter", onDragEnter as EventListener);
      dialog.removeEventListener("dragover", onDragOver as EventListener);
      dialog.removeEventListener("dragleave", onDragLeave as EventListener);
      dialog.removeEventListener("drop", onDrop as EventListener);
      importBtn.removeEventListener("click", onImportClick);
      pillImportBtn.removeEventListener("click", onPillImportClick);
      appsBtn.removeEventListener("click", onAppsClick);
      pillAppsBtn.removeEventListener("click", onPillAppsClick);
      keyboardBtn.removeEventListener("click", onKeyboardClick);
      keyboardBtn.removeEventListener("keydown", onKeyboardKeyDown);
      pillKeyboardBtn.removeEventListener("click", onPillKeyboardClick);
      usbBtn.removeEventListener("click", onUsbClick);
      pillUsbBtn.removeEventListener("click", onPillUsbClick);
      bluetoothBtn.removeEventListener("click", onBluetoothClick);
      pillBluetoothBtn.removeEventListener("click", onPillBluetoothClick);
      serialBtn.removeEventListener("click", onSerialClick);
      pillSerialBtn.removeEventListener("click", onPillSerialClick);
      fileInput.removeEventListener("change", onFileInputChange);
      audioBtn.removeEventListener("click", onAudioClick);
      pillAudioBtn.removeEventListener("click", onAudioClick);
      minBtn.removeEventListener("click", onMinClick);
      pillMinBtn.removeEventListener("click", onPillMinClick);
      maxBtn.removeEventListener("click", onMaxClick);
      pillMaxBtn.removeEventListener("click", onMaxClick);
      fsBtn.removeEventListener("click", onFsClick);
      kioskFsBtn.removeEventListener("click", onPillFsClick);
      closeBtn.removeEventListener("click", onCloseClick);
      pillCloseBtn.removeEventListener("click", onPillCloseClick);
      exitBtn.removeEventListener("click", onKioskExitClick);
      kioskExitBtn.removeEventListener("click", onPillExitClick);
      header.removeEventListener("pointerdown", onHeaderPointerDown);
      header.removeEventListener("pointermove", onHeaderPointerMove);
      header.removeEventListener("pointerup", onHeaderPointerUp);
      header.removeEventListener("pointercancel", onHeaderPointerUp);
      header.removeEventListener("click", onHeaderClick);
      header.removeEventListener("dblclick", onHeaderDblClick);
      surface.removeEventListener("fullscreenchange", onFullscreenChange);
      surface.removeEventListener("webkitfullscreenchange", onFullscreenChange);
      this.shadowRoot?.removeEventListener(
        "fullscreenchange",
        onFullscreenChange,
      );
      this.shadowRoot?.removeEventListener(
        "webkitfullscreenchange",
        onFullscreenChange,
      );
      document?.removeEventListener("fullscreenchange", onFullscreenChange);
      document?.removeEventListener(
        "webkitfullscreenchange",
        onFullscreenChange,
      );
      window?.removeEventListener("resize", onWindowResize);
      window?.removeEventListener("keydown", onWindowKeyDown);
      for (const fn of handleCleanupFns) {
        fn();
      }
      cleanupCanvas();
      closeNonModalPopoverDialog(dialog);
      unregisterMinimizedFloatingWindow(dialog);
      dialog.remove();
    };

    this.dialogs.set(info.id, entry);
    this.activeWindowId = info.id;
    this.ensureDocumentPointerTracking();
    openNonModalPopoverDialog(dialog);
    if (this.matchesKioskPrimary(entry)) {
      this.applyKioskStateToEntry(entry, true);
    } else {
      this.syncNormalBodyWidth(entry);
    }
    this.syncWindowServerPosition(entry);
    this.presenter?.focusWindow(info.id);
    if (typeof requestAnimationFrame === "function") {
      initialSyncRaf = requestAnimationFrame(() => {
        initialSyncRaf = 0;
        if (this.dialogs.has(info.id)) {
          if (entry.mode === "normal") {
            this.syncNormalBodyWidth(entry);
          }
          this.syncWindowServerPosition(entry);
        }
      });
    }
    this.announceStatus(`Opened X11 window ${info.title || info.id}`);
    this.notifyWindowsChanged();
  }

  private handleWindowUpdate(info: X11WindowInfo): void {
    const entry = this.dialogs.get(info.id);
    if (!entry) {
      return;
    }

    const titleChanged = entry.title !== info.title;
    entry.title = info.title;

    if (entry.isPopup) {
      if (titleChanged) {
        const popupLabel =
          info.title && info.title !== "X11 Window"
            ? info.title
            : getPopupDefaultLabel(info.popupRole);
        entry.dialog.setAttribute("aria-label", popupLabel);
        entry.canvas.setAttribute(
          "aria-label",
          `${popupLabel} interactive display`,
        );
      }
      if (
        entry.canvas.width !== info.width ||
        entry.canvas.height !== info.height
      ) {
        entry.canvas.width = info.width;
        entry.canvas.height = info.height;
      }
      const { left, top } = this.clampPopupToViewport(
        entry.dialog,
        info.x,
        info.y,
        info.width,
        info.height,
      );
      if (left !== info.x || top !== info.y) {
        this.presenter?.moveWindow(info.id, left, top);
      }
      this.notifyWindowsChanged();
      return;
    }

    const titleOverride = entry.isKioskPrimary
      ? this.resolveEntryTitlebar().title
      : undefined;
    const effectiveTitle = titleOverride || info.title;
    if (entry.titleEl && entry.titleEl.textContent !== effectiveTitle) {
      entry.titleEl.textContent = effectiveTitle;
      entry.canvas.setAttribute(
        "aria-label",
        `${info.title || `X11 window ${info.id}`} interactive display`,
      );
    }
    if (
      entry.canvas.width !== info.width ||
      entry.canvas.height !== info.height
    ) {
      entry.canvas.width = info.width;
      entry.canvas.height = info.height;
    }
    this.syncCanvasDisplayScale(entry);
    this.notifyWindowsChanged();
  }

  private handleWindowClose(windowId: number): void {
    const entry = this.dialogs.get(windowId);
    if (!entry) {
      return;
    }
    const activeEl =
      this.shadowRoot?.activeElement ??
      (typeof document !== "undefined" ? document.activeElement : null);
    const hadFocus = Boolean(activeEl && entry.dialog.contains(activeEl));
    const closedTitle = entry.titleEl?.textContent ?? entry.title;
    this.dialogs.delete(windowId);
    entry.cleanup();
    if (this.activeWindowId === windowId) {
      this.activeWindowId =
        this.findPreferredActiveEntry()?.windowId ??
        this.dialogs.keys().next().value ??
        null;
    }
    const nextEntry =
      (this.activeWindowId !== null
        ? this.dialogs.get(this.activeWindowId)
        : undefined) ?? this.findPreferredActiveEntry();
    if (nextEntry && !nextEntry.isPopup) {
      this.presenter?.focusWindow(nextEntry.windowId);
      if (hadFocus) {
        if (nextEntry.oskArmed) {
          nextEntry.inputProxy?.focus();
        } else {
          this.focusCanvasSilently(nextEntry.canvas);
        }
      }
    } else if (!entry.isPopup) {
      this.presenter?.resetFocusToPointerRoot();
    }
    if (this.dialogs.size === 0) {
      this.teardownDocumentPointerTracking();
    }
    if (!entry.isPopup) {
      this.announceStatus(`Closed X11 window ${closedTitle || windowId}`);
    }
    if (entry.isKioskPrimary && this.kioskConfig?.enabled) {
      this.dispatchEvent(
        new CustomEvent("shadow-claw-x11-kiosk-primary-closed", {
          bubbles: true,
          composed: true,
          detail: { windowId, title: closedTitle },
        }),
      );
    }
    this.notifyWindowsChanged();
  }

  private enqueuePointerMove(
    windowId: number,
    localX: number,
    localY: number,
  ): void {
    if (!this.presenter) {
      return;
    }
    if (!this.pointerMoveLeadingActive) {
      this.pointerMoveLeadingActive = true;
      this.presenter.handlePointerMove(windowId, localX, localY);
      this.schedulePointerMoveReset();
      return;
    }
    this.pendingPointerMove = { windowId, localX, localY };
    if (this.pendingPointerMoveFrame === 0) {
      this.schedulePointerMoveReset();
    }
  }

  private schedulePointerMoveReset(): void {
    if (this.pendingPointerMoveFrame !== 0) {
      return;
    }
    const onFrame = () => {
      this.pendingPointerMoveFrame = 0;
      const pending = this.pendingPointerMove;
      this.pendingPointerMove = null;
      if (pending) {
        this.presenter?.handlePointerMove(
          pending.windowId,
          pending.localX,
          pending.localY,
        );
        this.pointerMoveLeadingActive = true;
        this.schedulePointerMoveReset();
      } else {
        this.pointerMoveLeadingActive = false;
      }
    };
    if (typeof requestAnimationFrame === "function") {
      this.pendingPointerMoveIsTimeout = false;
      this.pendingPointerMoveFrame = requestAnimationFrame(onFrame);
    } else {
      this.pendingPointerMoveIsTimeout = true;
      this.pendingPointerMoveFrame = setTimeout(
        onFrame,
        16,
      ) as unknown as number;
    }
  }

  private flushPendingPointerMove(): void {
    const pending = this.pendingPointerMove;
    this.cancelPendingPointerMove();
    if (pending) {
      this.presenter?.handlePointerMove(
        pending.windowId,
        pending.localX,
        pending.localY,
      );
    }
  }

  private cancelPendingPointerMove(): void {
    this.pendingPointerMove = null;
    this.pointerMoveLeadingActive = false;
    if (this.pendingPointerMoveFrame !== 0) {
      if (this.pendingPointerMoveIsTimeout) {
        clearTimeout(this.pendingPointerMoveFrame);
      } else if (typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(this.pendingPointerMoveFrame);
      }
      this.pendingPointerMoveFrame = 0;
    }
  }

  private teardownPresenter(): void {
    this.cancelPendingPointerMove();
    this.teardownDocumentPointerTracking();
    this.windowBlurCleanup?.();
    this.windowBlurCleanup = null;
    this.viewportInsetCleanup?.();
    this.viewportInsetCleanup = null;
    this.xdndBridge?.dispose();
    this.xdndBridge = null;
    this.presenter?.dispose();
    this.presenter = null;
    for (const entry of this.dialogs.values()) {
      entry.cleanup();
    }
    this.dialogs.clear();
    this.activeWindowId = null;
    this.server = null;
  }
}

defineElement(elementName, ShadowClawX11Window);
