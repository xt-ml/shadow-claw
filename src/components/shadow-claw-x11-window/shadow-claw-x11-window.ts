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
import shadowClawX11WindowStyles from "./shadow-claw-x11-window.css" with { type: "css" };
import shadowClawX11WindowTemplate from "./shadow-claw-x11-window.html" with { type: "html" };

const { XServer } = xserverPkg;
const { MessagePortStream } = messagePortPkg;

const elementName = "shadow-claw-x11-window";
const DEFAULT_SERVER_WIDTH = 1280;
const DEFAULT_SERVER_HEIGHT = 800;
const FALLBACK_HEADER_HEIGHT = 40;
const DEFAULT_X11_SCREENSHOT_MAX_BYTES = 10 * 1024 * 1024;
const JPEG_FALLBACK_QUALITY = 0.85;

type WindowMode = FloatingWindowMode;

interface SavedWindowBounds {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface DialogEntry {
  windowId: number;
  dialog: HTMLDialogElement;
  surface: HTMLDivElement;
  header: HTMLElement;
  body: HTMLDivElement;
  titleEl: HTMLHeadingElement;
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D | null;
  minBtn: HTMLButtonElement;
  maxBtn: HTMLButtonElement;
  fsBtn: HTMLButtonElement;
  mode: WindowMode;
  restoreModeAfterMinimize: "normal" | "maximized";
  restoreModeAfterFullscreen: "normal" | "maximized";
  savedBounds: SavedWindowBounds;
  nativeFullscreenActive: boolean;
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
  private readonly dialogs = new Map<number, DialogEntry>();
  private cascadeIndex = 0;
  private activeWindowId: number | null = null;
  private documentPointerCleanup: (() => void) | null = null;

  constructor() {
    super();
  }

  connectedCallback(): void {
    /* Template is attached by ShadowClawElement constructor */
  }

  disconnectedCallback(): void {
    this.teardownPresenter();
    super.disconnectedCallback();
  }

  setBackdropEnabled(enabled: boolean): void {
    this.toggleAttribute("backdrop", Boolean(enabled));
  }

  isBackdropEnabled(): boolean {
    return this.hasAttribute("backdrop");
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
    this.presenter = new RootlessX11Presenter(server, {
      onWindowOpen: (info) => this.handleWindowOpen(info),
      onWindowUpdate: (info) => this.handleWindowUpdate(info),
      onWindowClose: (windowId) => this.handleWindowClose(windowId),
      getCanvasContext: (windowId) => this.dialogs.get(windowId)?.ctx ?? null,
    });
  }

  listWindows(): X11WindowSnapshot[] {
    const snapshots: X11WindowSnapshot[] = [];
    for (const entry of this.dialogs.values()) {
      const info = this.presenter?.getWindowInfo(entry.windowId);
      const title = info?.title ?? entry.titleEl.textContent ?? "";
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
      entry = this.dialogs.values().next().value;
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
    const title = info?.title ?? entry.titleEl.textContent ?? "";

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
      entry = this.dialogs.values().next().value;
    }
    if (!entry) {
      throw new Error("No X11 windows are currently open.");
    }

    const info = this.presenter.getWindowInfo(entry.windowId);
    const title = info?.title ?? entry.titleEl.textContent ?? "";

    if (params.action !== "close") {
      this.bringToFront(entry.dialog, entry.windowId);
      entry.canvas.focus?.();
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

  private ensureDocumentPointerTracking(): void {
    if (this.documentPointerCleanup || typeof document === "undefined") {
      return;
    }

    const onDocumentPointerMove = (ev: PointerEvent) => {
      if (!this.presenter || this.dialogs.size === 0) {
        return;
      }
      let targetEntry: DialogEntry | undefined;
      if (this.activeWindowId) {
        const candidate = this.dialogs.get(this.activeWindowId);
        if (candidate && candidate.mode !== "minimized") {
          targetEntry = candidate;
        }
      }
      if (!targetEntry) {
        for (const candidate of this.dialogs.values()) {
          if (candidate.mode !== "minimized") {
            targetEntry = candidate;
            break;
          }
        }
      }
      if (!targetEntry) {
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
      this.presenter.handlePointerMove(targetEntry.windowId, localX, localY);
    };

    document.addEventListener("pointermove", onDocumentPointerMove);
    this.documentPointerCleanup = () => {
      document.removeEventListener("pointermove", onDocumentPointerMove);
    };
  }

  private teardownDocumentPointerTracking(): void {
    this.documentPointerCleanup?.();
    this.documentPointerCleanup = null;
  }

  private bringToFront(dialog: HTMLDialogElement, windowId: number): void {
    this.activeWindowId = windowId;
    dialog.style.zIndex = String(nextFloatingWindowZIndex());
    this.presenter?.raiseWindow(windowId);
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
    dialog: HTMLDialogElement,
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

  private applyNormalBounds(
    entry: DialogEntry,
    bounds: SavedWindowBounds,
  ): void {
    entry.dialog.style.left = `${Math.round(bounds.left)}px`;
    entry.dialog.style.top = `${Math.round(bounds.top)}px`;
    entry.dialog.style.bottom = "";
    this.presenter?.resizeWindow(entry.windowId, bounds.width, bounds.height);
  }

  private syncViewportSize(entry: DialogEntry): void {
    if (entry.mode !== "maximized" && entry.mode !== "fullscreen") {
      return;
    }
    const headerRect = entry.header.getBoundingClientRect();
    const headerH =
      headerRect && headerRect.height > 0
        ? Math.round(headerRect.height)
        : FALLBACK_HEADER_HEIGHT;
    const bodyRect = entry.body.getBoundingClientRect();
    const vpW =
      (typeof window !== "undefined" && window.innerWidth) ||
      DEFAULT_SERVER_WIDTH;
    const vpH =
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
  }

  private updateControlButtons(entry: DialogEntry): void {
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
  }

  private setWindowMode(entry: DialogEntry, nextMode: WindowMode): void {
    if (entry.mode === nextMode) {
      return;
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
      this.updateControlButtons(entry);
      registerMinimizedFloatingWindow(entry.dialog);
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
        unregisterMinimizedFloatingWindow(entry.dialog);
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
        unregisterMinimizedFloatingWindow(entry.dialog);
      }
      const req =
        entry.surface.requestFullscreen ||
        (entry.surface as any).webkitRequestFullscreen;
      if (typeof req === "function") {
        try {
          Promise.resolve(req.call(entry.surface))
            .then(() => {
              if (
                entry.mode === "fullscreen" &&
                this.isNativeDialogFullscreen(entry.surface)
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
      unregisterMinimizedFloatingWindow(entry.dialog);
    }
    this.applyNormalBounds(entry, entry.savedBounds);
    this.bringToFront(entry.dialog, entry.windowId);
  }

  private handleWindowOpen(info: X11WindowInfo): void {
    if (this.dialogs.has(info.id)) {
      this.handleWindowUpdate(info);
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

    controls.append(minBtn, maxBtn, fsBtn, closeBtn);
    header.append(titleEl, controls);

    const body = document.createElement("div");
    body.className = "x11-dialog__body";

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

    body.appendChild(canvas);
    surface.append(header, body);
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

    const ctx = canvas.getContext("2d");

    const entry: DialogEntry = {
      windowId: info.id,
      dialog,
      surface,
      header,
      body,
      titleEl,
      canvas,
      ctx,
      minBtn,
      maxBtn,
      fsBtn,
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

    const canvasPos = (ev: MouseEvent) => {
      const rect = canvas.getBoundingClientRect();
      const sx = rect.width > 0 ? canvas.width / rect.width : 1;
      const sy = rect.height > 0 ? canvas.height / rect.height : 1;
      return {
        x: (ev.clientX - rect.left) * sx,
        y: (ev.clientY - rect.top) * sy,
      };
    };

    const onDialogPointerDown = () => {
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
      if (entry.mode === "minimized" || entry.mode === "fullscreen") {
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
    };

    const onHeaderPointerUp = (ev: PointerEvent) => {
      if (!dragState || ev.pointerId !== dragState.pointerId) {
        return;
      }
      if (dragState.moved && entry.mode === "normal") {
        entry.savedBounds = this.captureDialogBounds(entry);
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

      if (dir.includes("e")) {
        nextW = Math.max(MIN_X11_WINDOW_WIDTH, Math.round(startW + dx));
      }
      if (dir.includes("w")) {
        const clampedLeft = Math.max(
          0,
          Math.min(startLeft + startW - MIN_X11_WINDOW_WIDTH, startLeft + dx),
        );
        nextW = Math.max(
          MIN_X11_WINDOW_WIDTH,
          Math.round(startLeft + startW - clampedLeft),
        );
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
        entry.savedBounds = this.captureDialogBounds(entry);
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
        }
      });
      bodyResizeObserver.observe(body);
    }

    let activeCanvasPointer: { pointerId: number; button: number } | null =
      null;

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
      this.presenter?.handlePointerMove(info.id, p.x, p.y);
    };

    const onCanvasPointerDown = (ev: PointerEvent) => {
      const pointerId = typeof ev.pointerId === "number" ? ev.pointerId : 0;
      if (activeCanvasPointer && pointerId !== activeCanvasPointer.pointerId) {
        return;
      }
      if (!activeCanvasPointer && ev.isPrimary === false) {
        return;
      }
      ev.preventDefault();
      canvas.focus();
      this.bringToFront(dialog, info.id);
      const button =
        typeof ev.button === "number" && ev.button >= 0 ? ev.button : 0;
      activeCanvasPointer = { pointerId, button };
      try {
        canvas.setPointerCapture?.(pointerId);
      } catch {
        /* ignore pointer capture errors in synthetic events */
      }
      const p = canvasPos(ev);
      this.presenter?.handlePointerButton(info.id, p.x, p.y, button, true);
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
      const p = canvasPos(ev);
      this.presenter?.handlePointerButton(info.id, p.x, p.y, button, false);
    };

    const onCanvasPointerUp = (ev: PointerEvent) => {
      releaseCanvasPointer(ev);
    };

    const onCanvasPointerCancel = (ev: PointerEvent) => {
      releaseCanvasPointer(ev);
    };

    const onWheel = (ev: WheelEvent) => {
      ev.preventDefault();
      const p = canvasPos(ev);
      this.presenter?.handleWheel(info.id, p.x, p.y, ev.deltaY);
    };

    const onContextMenu = (ev: MouseEvent) => {
      ev.preventDefault();
    };

    const onKeyDown = (ev: KeyboardEvent) => {
      if (
        ev.key === "Escape" &&
        entry.mode === "fullscreen" &&
        !entry.nativeFullscreenActive
      ) {
        ev.preventDefault();
        ev.stopPropagation();
        this.setWindowMode(entry, entry.restoreModeAfterFullscreen);
        return;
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

    dialog.addEventListener("pointerdown", onDialogPointerDown);
    minBtn.addEventListener("click", onMinClick);
    maxBtn.addEventListener("click", onMaxClick);
    fsBtn.addEventListener("click", onFsClick);
    closeBtn.addEventListener("click", onCloseClick);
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
    canvas.addEventListener("pointermove", onCanvasPointerMove);
    canvas.addEventListener("pointerdown", onCanvasPointerDown);
    canvas.addEventListener("pointerup", onCanvasPointerUp);
    canvas.addEventListener("pointercancel", onCanvasPointerCancel);
    canvas.addEventListener("wheel", onWheel, { passive: false });
    canvas.addEventListener("contextmenu", onContextMenu);
    canvas.addEventListener("keydown", onKeyDown);
    canvas.addEventListener("keyup", onKeyUp);

    entry.cleanup = () => {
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
      minBtn.removeEventListener("click", onMinClick);
      maxBtn.removeEventListener("click", onMaxClick);
      fsBtn.removeEventListener("click", onFsClick);
      closeBtn.removeEventListener("click", onCloseClick);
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
      canvas.removeEventListener("pointermove", onCanvasPointerMove);
      canvas.removeEventListener("pointerdown", onCanvasPointerDown);
      canvas.removeEventListener("pointerup", onCanvasPointerUp);
      canvas.removeEventListener("pointercancel", onCanvasPointerCancel);
      canvas.removeEventListener("wheel", onWheel);
      canvas.removeEventListener("contextmenu", onContextMenu);
      canvas.removeEventListener("keydown", onKeyDown);
      canvas.removeEventListener("keyup", onKeyUp);
      closeNonModalPopoverDialog(dialog);
      unregisterMinimizedFloatingWindow(dialog);
      dialog.remove();
    };

    this.dialogs.set(info.id, entry);
    this.activeWindowId = info.id;
    this.ensureDocumentPointerTracking();
    openNonModalPopoverDialog(dialog);
    this.announceStatus(`Opened X11 window ${info.title || info.id}`);
    this.notifyWindowsChanged();
  }

  private handleWindowUpdate(info: X11WindowInfo): void {
    const entry = this.dialogs.get(info.id);
    if (!entry) {
      return;
    }
    if (entry.titleEl.textContent !== info.title) {
      entry.titleEl.textContent = info.title;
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
    this.notifyWindowsChanged();
  }

  private handleWindowClose(windowId: number): void {
    const entry = this.dialogs.get(windowId);
    if (!entry) {
      return;
    }
    const closedTitle = entry.titleEl.textContent ?? "";
    this.dialogs.delete(windowId);
    entry.cleanup();
    if (this.activeWindowId === windowId) {
      this.activeWindowId = this.dialogs.keys().next().value ?? null;
    }
    if (this.dialogs.size === 0) {
      this.teardownDocumentPointerTracking();
    }
    this.announceStatus(`Closed X11 window ${closedTitle || windowId}`);
    this.notifyWindowsChanged();
  }

  private teardownPresenter(): void {
    this.teardownDocumentPointerTracking();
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
