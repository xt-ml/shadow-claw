/**
 * ShadowClaw — Floating / Docked / Fullscreen Call Stage Component
 *
 * Built on `floating-window-controls.ts` (`<dialog popover="manual">`),
 * mobile-first responsive video grid, minimize-to-tray PiP persisting across
 * route navigation, native Fullscreen API with CSS fallback, `role="alert"`
 * incoming call banner, persistent unhideable `"Agent in call"` badge, and
 * pure DOM updates (zero `innerHTML`).
 */

import type { CallSnapshot } from "../../subsystems/channels/peer-media.js";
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
import ShadowClawElement, { defineElement } from "../shadow-claw-element.js";
import callStageStyles from "./shadow-claw-call-stage.css" with { type: "css" };
import callStageTemplate from "./shadow-claw-call-stage.html" with { type: "html" };

const MIN_CALL_STAGE_WIDTH = 280;
const MIN_CALL_STAGE_HEIGHT = 220;
const DEFAULT_CALL_STAGE_WIDTH = 480;
const DEFAULT_CALL_STAGE_HEIGHT = 340;

interface FloatingWindowBounds {
  left: number;
  top: number;
  width: number;
  height: number;
}

export class ShadowClawCallStage extends ShadowClawElement {
  static styles = callStageStyles;
  static template = callStageTemplate;

  private _snapshot: CallSnapshot | null = null;
  private _mode: FloatingWindowMode = "normal";
  private _savedBounds: FloatingWindowBounds | null = null;
  private _hasCustomBounds = false;
  private _restoreModeAfterMinimize: "normal" | "maximized" = "normal";
  private _restoreModeAfterFullscreen: "normal" | "maximized" = "normal";
  private _dragState: {
    pointerId: number;
    startX: number;
    startY: number;
    originLeft: number;
    originTop: number;
    fromMaximized: boolean;
    moved: boolean;
  } | null = null;
  private _resizeState: {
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
  private _suppressMinimizedHeaderClick = false;
  private _boundCleanups: Array<() => void> = [];
  private _initialized = false;

  get snapshot(): CallSnapshot | null {
    return this._snapshot;
  }

  set snapshot(value: CallSnapshot | null) {
    this._snapshot = value;
    this.renderStage();
  }

  connectedCallback(): void {
    const root = this.shadowRoot;
    if (!root) {
      return;
    }

    this.applyWindowIcons();

    if (!this._initialized) {
      this._initialized = true;
      const addListener = (
        el: EventTarget | null | undefined,
        type: string,
        handler: EventListener,
      ) => {
        if (!el) {
          return;
        }
        el.addEventListener(type, handler);
        this._boundCleanups.push(() => el.removeEventListener(type, handler));
      };

      addListener(
        root.querySelector('button[data-action="minimize"]'),
        "click",
        (ev: Event) => {
          ev.stopPropagation();
          this.toggleMinimize();
        },
      );
      addListener(
        root.querySelector('button[data-action="maximize"]'),
        "click",
        (ev: Event) => {
          ev.stopPropagation();
          this.toggleMaximize();
        },
      );
      addListener(
        root.querySelector('button[data-action="fullscreen"]'),
        "click",
        (ev: Event) => {
          ev.stopPropagation();
          void this.toggleFullscreen();
        },
      );
      addListener(
        root.querySelector('button[data-action="close"]'),
        "click",
        (ev: Event) => {
          ev.stopPropagation();
          this.emit("call-hangup");
        },
      );

      addListener(
        root.querySelector('button[data-action="accept-audio"]'),
        "click",
        () => {
          const callId = this._snapshot?.incomingInvite?.callId;
          if (callId) {
            this.emit("call-accept", { callId, kind: "audio" });
          }
        },
      );
      addListener(
        root.querySelector('button[data-action="accept-video"]'),
        "click",
        () => {
          const callId = this._snapshot?.incomingInvite?.callId;
          if (callId) {
            this.emit("call-accept", { callId, kind: "video" });
          }
        },
      );
      addListener(
        root.querySelector('button[data-action="decline"]'),
        "click",
        () => {
          const callId = this._snapshot?.incomingInvite?.callId;
          if (callId) {
            this.emit("call-decline", { callId });
          }
        },
      );

      addListener(
        root.querySelector('button[data-action="toggle-audio"]'),
        "click",
        () => this.emit("call-toggle-audio"),
      );
      addListener(
        root.querySelector('button[data-action="toggle-video"]'),
        "click",
        () => this.emit("call-toggle-video"),
      );
      addListener(
        root.querySelector('button[data-action="toggle-screen"]'),
        "click",
        () => this.emit("call-toggle-screen"),
      );
      addListener(
        root.querySelector('button[data-action="toggle-remote-audio"]'),
        "click",
        () => this.emit("call-toggle-remote-audio"),
      );
      addListener(
        root.querySelector('button[data-action="hangup"]'),
        "click",
        () => this.emit("call-hangup"),
      );

      const dialog = root.querySelector(
        "dialog.call-stage",
      ) as HTMLDialogElement | null;
      const chrome = root.querySelector(
        ".call-stage__chrome",
      ) as HTMLElement | null;

      if (dialog) {
        this.bindWindowInteractions(dialog, chrome, addListener);
      }
    }

    this.renderStage();
  }

  disconnectedCallback(): void {
    const dialog = this.shadowRoot?.querySelector(
      "dialog.call-stage",
    ) as HTMLDialogElement | null;
    this._dragState = null;
    this._resizeState = null;
    this._suppressMinimizedHeaderClick = false;
    dialog?.removeAttribute("data-dragging");
    if (dialog) {
      unregisterMinimizedFloatingWindow(dialog);
    }
    for (const cleanup of this._boundCleanups) {
      cleanup();
    }
    this._boundCleanups = [];
    this._initialized = false;
  }

  private getViewportSize(): { vpW: number; vpH: number } {
    const vpW =
      (typeof window !== "undefined" && window.innerWidth) ||
      DEFAULT_CALL_STAGE_WIDTH * 2;
    const vpH =
      (typeof window !== "undefined" && window.innerHeight) ||
      DEFAULT_CALL_STAGE_HEIGHT * 2;
    return { vpW, vpH };
  }

  private captureDialogBounds(dialog: HTMLDialogElement): FloatingWindowBounds {
    const { vpW, vpH } = this.getViewportSize();
    const rect = dialog.getBoundingClientRect();
    const width =
      rect.width > 0
        ? rect.width
        : parseFloat(dialog.style.width) ||
          Math.min(
            DEFAULT_CALL_STAGE_WIDTH,
            Math.max(MIN_CALL_STAGE_WIDTH, vpW - 24),
          );
    const height =
      rect.height > 0
        ? rect.height
        : parseFloat(dialog.style.height) || DEFAULT_CALL_STAGE_HEIGHT;
    const defaultLeft = Math.max(0, vpW - width - 12);
    const defaultTop = Math.max(0, vpH - height - 12);
    const left =
      rect.width > 0 || rect.height > 0
        ? rect.left
        : Number.isFinite(parseFloat(dialog.style.left))
          ? parseFloat(dialog.style.left)
          : defaultLeft;
    const top =
      rect.width > 0 || rect.height > 0
        ? rect.top
        : Number.isFinite(parseFloat(dialog.style.top))
          ? parseFloat(dialog.style.top)
          : defaultTop;
    return {
      left: Math.round(left),
      top: Math.round(top),
      width: Math.round(width),
      height: Math.round(height),
    };
  }

  private clampBounds(bounds: FloatingWindowBounds): FloatingWindowBounds {
    const { vpW, vpH } = this.getViewportSize();
    const maxW = Math.max(MIN_CALL_STAGE_WIDTH, vpW - 16);
    const maxH = Math.max(MIN_CALL_STAGE_HEIGHT, vpH - 16);
    const width = Math.min(maxW, Math.max(MIN_CALL_STAGE_WIDTH, bounds.width));
    const height = Math.min(
      maxH,
      Math.max(MIN_CALL_STAGE_HEIGHT, bounds.height),
    );
    const maxX = Math.max(0, vpW - 80);
    const maxY = Math.max(0, vpH - 40);
    const left = Math.min(maxX, Math.max(0, bounds.left));
    const top = Math.min(maxY, Math.max(0, bounds.top));
    return {
      left: Math.round(left),
      top: Math.round(top),
      width: Math.round(width),
      height: Math.round(height),
    };
  }

  private applyNormalBounds(
    dialog: HTMLDialogElement,
    bounds: FloatingWindowBounds,
  ): void {
    const clamped = this.clampBounds(bounds);
    dialog.style.left = `${clamped.left}px`;
    dialog.style.top = `${clamped.top}px`;
    dialog.style.right = "auto";
    dialog.style.bottom = "auto";
    dialog.style.width = `${clamped.width}px`;
    dialog.style.height = `${clamped.height}px`;
  }

  private clearInlineGeometry(dialog: HTMLDialogElement): void {
    dialog.style.left = "";
    dialog.style.top = "";
    dialog.style.right = "";
    dialog.style.bottom = "";
    dialog.style.width = "";
    dialog.style.height = "";
  }

  private ensureResizeHandles(
    dialog: HTMLDialogElement,
  ): Array<{ dir: ResizeDirection; el: HTMLElement }> {
    const doc = dialog.ownerDocument || document;
    const handles: Array<{ dir: ResizeDirection; el: HTMLElement }> = [];
    for (const dir of RESIZE_DIRECTIONS) {
      let handle = dialog.querySelector(
        `.call-stage__resize--${dir}`,
      ) as HTMLElement | null;
      if (!handle) {
        handle = doc.createElement("div");
        handle.className = `call-stage__resize call-stage__resize--${dir}`;
        handle.dataset.resize = dir;
        handle.setAttribute("aria-hidden", "true");
        dialog.appendChild(handle);
      }
      handles.push({ dir, el: handle });
    }
    return handles;
  }

  private bindWindowInteractions(
    dialog: HTMLDialogElement,
    chrome: HTMLElement | null,
    addListener: (
      el: EventTarget | null | undefined,
      type: string,
      handler: EventListener,
    ) => void,
  ): void {
    // Bring dialog to front on pointerdown anywhere inside it
    addListener(dialog, "pointerdown", () => {
      dialog.style.zIndex = String(nextFloatingWindowZIndex());
    });

    if (chrome) {
      const isControlTarget = (ev: Event): boolean => {
        const path =
          typeof ev.composedPath === "function" ? ev.composedPath() : [];
        for (const node of path) {
          if (
            node instanceof Element &&
            (node.matches?.(".call-stage__window-controls, button") ||
              node.classList?.contains("call-stage__window-controls"))
          ) {
            return true;
          }
        }
        return Boolean(
          (ev.target as Element | null)?.closest?.(
            ".call-stage__window-controls, button",
          ),
        );
      };

      const onChromePointerDown = (ev: Event) => {
        const pe = ev as PointerEvent;
        if (isControlTarget(pe)) {
          return;
        }
        if (pe.pointerType === "mouse" && pe.button !== 0) {
          return;
        }
        this._suppressMinimizedHeaderClick = false;
        dialog.style.zIndex = String(nextFloatingWindowZIndex());
        if (this._mode === "minimized" || this._mode === "fullscreen") {
          this._dragState = null;
          return;
        }
        const bounds = this.captureDialogBounds(dialog);
        this._dragState = {
          pointerId: pe.pointerId ?? 1,
          startX: pe.clientX,
          startY: pe.clientY,
          originLeft: bounds.left,
          originTop: bounds.top,
          fromMaximized: this._mode === "maximized",
          moved: false,
        };
        try {
          chrome.setPointerCapture?.(this._dragState.pointerId);
        } catch {
          /* ignore pointer capture errors in synthetic events */
        }
      };

      const onChromePointerMove = (ev: Event) => {
        const pe = ev as PointerEvent;
        const drag = this._dragState;
        if (!drag || (pe.pointerId ?? 1) !== drag.pointerId) {
          return;
        }
        const dx = pe.clientX - drag.startX;
        const dy = pe.clientY - drag.startY;
        const { vpW, vpH } = this.getViewportSize();

        if (drag.fromMaximized) {
          if (Math.hypot(dx, dy) < DRAG_RESTORE_THRESHOLD_PX) {
            return;
          }
          drag.moved = true;
          this._suppressMinimizedHeaderClick = true;
          const restoreW =
            this._savedBounds?.width ??
            Math.min(
              DEFAULT_CALL_STAGE_WIDTH,
              Math.max(MIN_CALL_STAGE_WIDTH, vpW - 24),
            );
          const restoreH =
            this._savedBounds?.height ?? DEFAULT_CALL_STAGE_HEIGHT;
          const restoredLeft = Math.min(
            Math.max(0, vpW - 80),
            Math.max(0, pe.clientX - Math.min(restoreW * 0.5, restoreW - 40)),
          );
          const restoredTop = Math.min(
            Math.max(0, vpH - 40),
            Math.max(0, pe.clientY - 14),
          );
          this._savedBounds = {
            left: Math.round(restoredLeft),
            top: Math.round(restoredTop),
            width: Math.round(restoreW),
            height: Math.round(restoreH),
          };
          this._hasCustomBounds = true;
          this.setMode("normal");
          drag.originLeft = this._savedBounds.left;
          drag.originTop = this._savedBounds.top;
          drag.startX = pe.clientX;
          drag.startY = pe.clientY;
          drag.fromMaximized = false;
          dialog.dataset.dragging = "true";
          return;
        }

        if (Math.hypot(dx, dy) >= DRAG_RESTORE_THRESHOLD_PX) {
          drag.moved = true;
          this._suppressMinimizedHeaderClick = true;
          dialog.dataset.dragging = "true";
        }
        const maxX = Math.max(0, vpW - 80);
        const maxY = Math.max(0, vpH - 40);
        const nextLeft = Math.min(maxX, Math.max(0, drag.originLeft + dx));
        const nextTop = Math.min(maxY, Math.max(0, drag.originTop + dy));
        dialog.style.left = `${Math.round(nextLeft)}px`;
        dialog.style.top = `${Math.round(nextTop)}px`;
        dialog.style.right = "auto";
        dialog.style.bottom = "auto";
      };

      const onChromePointerUp = (ev: Event) => {
        const pe = ev as PointerEvent;
        const drag = this._dragState;
        if (!drag || (pe.pointerId ?? 1) !== drag.pointerId) {
          return;
        }
        if (drag.moved && this._mode === "normal") {
          this._hasCustomBounds = true;
          this._savedBounds = this.captureDialogBounds(dialog);
        }
        dialog.removeAttribute("data-dragging");
        this._dragState = null;
        try {
          chrome.releasePointerCapture?.(drag.pointerId);
        } catch {
          /* ignore release errors */
        }
      };

      const onChromeClick = (ev: Event) => {
        if (isControlTarget(ev)) {
          return;
        }
        if (this._suppressMinimizedHeaderClick) {
          this._suppressMinimizedHeaderClick = false;
          return;
        }
        if (this._mode === "minimized") {
          this.setMode(this._restoreModeAfterMinimize);
        }
      };

      const onChromeDblClick = (ev: Event) => {
        if (isControlTarget(ev)) {
          return;
        }
        if (this._mode === "minimized") {
          this.setMode(this._restoreModeAfterMinimize);
        } else if (this._mode === "fullscreen") {
          void this.toggleFullscreen();
        } else if (this._mode === "maximized") {
          this.setMode("normal");
        } else {
          this.setMode("maximized");
        }
      };

      addListener(chrome, "pointerdown", onChromePointerDown);
      addListener(chrome, "pointermove", onChromePointerMove);
      addListener(chrome, "pointerup", onChromePointerUp);
      addListener(chrome, "pointercancel", onChromePointerUp);
      addListener(chrome, "click", onChromeClick);
      addListener(chrome, "dblclick", onChromeDblClick);
    }

    const computeAndApplyResize = (clientX: number, clientY: number) => {
      const rs = this._resizeState;
      if (!rs) {
        return;
      }
      const { vpW, vpH } = this.getViewportSize();
      const dx = clientX - rs.startX;
      const dy = clientY - rs.startY;
      const { dir, startLeft, startTop, startW, startH } = rs;

      let nextLeft = startLeft;
      let nextTop = startTop;
      let nextW = startW;
      let nextH = startH;

      const maxRight = vpW >= MIN_CALL_STAGE_WIDTH ? vpW : Infinity;
      const maxBottom = vpH >= MIN_CALL_STAGE_HEIGHT ? vpH : Infinity;

      if (dir.includes("e")) {
        const rawW = Math.round(startW + dx);
        const capW = Number.isFinite(maxRight)
          ? Math.max(MIN_CALL_STAGE_WIDTH, maxRight - startLeft)
          : Infinity;
        nextW = Math.min(capW, Math.max(MIN_CALL_STAGE_WIDTH, rawW));
      }
      if (dir.includes("w")) {
        const clampedLeft = Math.max(
          0,
          Math.min(startLeft + startW - MIN_CALL_STAGE_WIDTH, startLeft + dx),
        );
        nextW = Math.max(
          MIN_CALL_STAGE_WIDTH,
          Math.round(startLeft + startW - clampedLeft),
        );
        nextLeft = Math.round(startLeft + startW - nextW);
      }
      if (dir.includes("s")) {
        const rawH = Math.round(startH + dy);
        const capH = Number.isFinite(maxBottom)
          ? Math.max(MIN_CALL_STAGE_HEIGHT, maxBottom - startTop)
          : Infinity;
        nextH = Math.min(capH, Math.max(MIN_CALL_STAGE_HEIGHT, rawH));
      }
      if (dir.includes("n")) {
        const clampedTop = Math.max(
          0,
          Math.min(startTop + startH - MIN_CALL_STAGE_HEIGHT, startTop + dy),
        );
        nextH = Math.max(
          MIN_CALL_STAGE_HEIGHT,
          Math.round(startTop + startH - clampedTop),
        );
        nextTop = Math.round(startTop + startH - nextH);
      }

      const nextBounds: FloatingWindowBounds = {
        left: nextLeft,
        top: nextTop,
        width: nextW,
        height: nextH,
      };
      this.applyNormalBounds(dialog, nextBounds);
      this._savedBounds = this.clampBounds(nextBounds);
      this._hasCustomBounds = true;
    };

    const handles = this.ensureResizeHandles(dialog);
    for (const { dir, el: handleEl } of handles) {
      const onHandleDown = (ev: Event) => {
        const pe = ev as PointerEvent;
        if (this._mode !== "normal") {
          return;
        }
        if (pe.pointerType === "mouse" && pe.button !== 0) {
          return;
        }
        pe.preventDefault();
        pe.stopPropagation();
        dialog.style.zIndex = String(nextFloatingWindowZIndex());
        const bounds = this.captureDialogBounds(dialog);
        this._resizeState = {
          dir,
          pointerId: pe.pointerId ?? 1,
          startX: pe.clientX,
          startY: pe.clientY,
          startLeft: bounds.left,
          startTop: bounds.top,
          startW: bounds.width,
          startH: bounds.height,
          handleEl,
        };
        try {
          handleEl.setPointerCapture?.(this._resizeState.pointerId);
        } catch {
          /* ignore pointer capture errors */
        }
      };

      const onHandleMove = (ev: Event) => {
        const pe = ev as PointerEvent;
        const rs = this._resizeState;
        if (!rs || (pe.pointerId ?? 1) !== rs.pointerId) {
          return;
        }
        computeAndApplyResize(pe.clientX, pe.clientY);
      };

      const onHandleUp = (ev: Event) => {
        const pe = ev as PointerEvent;
        const rs = this._resizeState;
        if (!rs || (pe.pointerId ?? 1) !== rs.pointerId) {
          return;
        }
        computeAndApplyResize(pe.clientX, pe.clientY);
        const capturedEl = rs.handleEl;
        const pointerId = rs.pointerId;
        this._resizeState = null;
        try {
          capturedEl.releasePointerCapture?.(pointerId);
        } catch {
          /* ignore release errors */
        }
      };

      addListener(handleEl, "pointerdown", onHandleDown);
      addListener(handleEl, "pointermove", onHandleMove);
      addListener(handleEl, "pointerup", onHandleUp);
      addListener(handleEl, "pointercancel", onHandleUp);
    }

    if (typeof window !== "undefined") {
      addListener(window, "resize", () => {
        if (
          this._mode === "normal" &&
          this._hasCustomBounds &&
          this._savedBounds
        ) {
          const clamped = this.clampBounds(this._savedBounds);
          this._savedBounds = clamped;
          this.applyNormalBounds(dialog, clamped);
        } else if (this._mode === "minimized") {
          layoutMinimizedFloatingWindows();
        }
      });
    }

    const doc =
      dialog.ownerDocument ||
      (typeof document !== "undefined" ? document : null);
    if (doc) {
      addListener(doc, "fullscreenchange", () => {
        if (this._mode === "fullscreen" && !doc.fullscreenElement) {
          this.setMode(this._restoreModeAfterFullscreen);
        }
      });
    }
  }

  private emit(name: string, detail: Record<string, unknown> = {}): void {
    this.dispatchEvent(
      new CustomEvent(name, {
        detail,
        bubbles: true,
        composed: true,
      }),
    );
  }

  private applyWindowIcons(): void {
    const root = this.shadowRoot;
    if (!root) {
      return;
    }
    const minBtn = root.querySelector(
      'button[data-action="minimize"]',
    ) as HTMLButtonElement | null;
    const maxBtn = root.querySelector(
      'button[data-action="maximize"]',
    ) as HTMLButtonElement | null;
    const fsBtn = root.querySelector(
      'button[data-action="fullscreen"]',
    ) as HTMLButtonElement | null;
    const closeBtn = root.querySelector(
      'button[data-action="close"]',
    ) as HTMLButtonElement | null;

    if (minBtn) {
      setFloatingWindowControlIcon(
        minBtn,
        this._mode === "minimized" ? "restore" : "minimize",
      );
    }
    if (maxBtn) {
      setFloatingWindowControlIcon(
        maxBtn,
        this._mode === "maximized" ? "restore" : "maximize",
      );
    }
    if (fsBtn) {
      setFloatingWindowControlIcon(
        fsBtn,
        this._mode === "fullscreen" ? "exit-fullscreen" : "fullscreen",
      );
    }
    if (closeBtn) {
      setFloatingWindowControlIcon(closeBtn, "close");
    }
  }

  private setMode(next: FloatingWindowMode): void {
    const dialog = this.shadowRoot?.querySelector(
      "dialog.call-stage",
    ) as HTMLDialogElement | null;
    const prev = this._mode;

    if (dialog && prev === "normal" && next !== "normal") {
      const rect = dialog.getBoundingClientRect();
      if (this._hasCustomBounds || (rect.width > 0 && rect.height > 0)) {
        this._savedBounds = this.captureDialogBounds(dialog);
      }
    }

    this._mode = next;
    if (dialog) {
      dialog.dataset.mode = next;
      if (next === "minimized") {
        this._suppressMinimizedHeaderClick = false;
        if (prev === "normal" || prev === "maximized") {
          this._restoreModeAfterMinimize = prev;
        }
        dialog.style.top = "";
        dialog.style.right = "";
        dialog.style.width = "";
        dialog.style.height = "";
        registerMinimizedFloatingWindow(dialog);
      } else if (next === "maximized" || next === "fullscreen") {
        if (
          next === "fullscreen" &&
          (prev === "normal" || prev === "maximized")
        ) {
          this._restoreModeAfterFullscreen = prev;
        }
        unregisterMinimizedFloatingWindow(dialog);
        this.clearInlineGeometry(dialog);
      } else {
        unregisterMinimizedFloatingWindow(dialog);
        if (this._hasCustomBounds && this._savedBounds) {
          this.applyNormalBounds(dialog, this._savedBounds);
        } else {
          this.clearInlineGeometry(dialog);
        }
      }
    }
    this.applyWindowIcons();
  }

  toggleMinimize(): void {
    this.setMode(
      this._mode === "minimized" ? this._restoreModeAfterMinimize : "minimized",
    );
  }

  toggleMaximize(): void {
    this.setMode(this._mode === "maximized" ? "normal" : "maximized");
  }

  async toggleFullscreen(): Promise<void> {
    const dialog = this.shadowRoot?.querySelector(
      "dialog.call-stage",
    ) as HTMLDialogElement | null;
    if (!dialog) {
      return;
    }
    if (this._mode === "fullscreen") {
      if (document.fullscreenElement && document.exitFullscreen) {
        await document.exitFullscreen().catch(() => {});
      }
      this.setMode(this._restoreModeAfterFullscreen);
      return;
    }
    if (typeof dialog.requestFullscreen === "function") {
      await dialog.requestFullscreen().catch(() => {});
    }
    this.setMode("fullscreen");
  }

  private renderStage(): void {
    const root = this.shadowRoot;
    if (!root) {
      return;
    }
    const dialog = root.querySelector(
      "dialog.call-stage",
    ) as HTMLDialogElement | null;
    if (!dialog) {
      return;
    }

    const snap = this._snapshot;
    if (!snap || snap.status === "idle" || snap.status === "ended") {
      this._dragState = null;
      this._resizeState = null;
      this._suppressMinimizedHeaderClick = false;
      this._mode = "normal";
      dialog.dataset.mode = "normal";
      dialog.removeAttribute("data-dragging");
      this.applyWindowIcons();
      unregisterMinimizedFloatingWindow(dialog);
      closeNonModalPopoverDialog(dialog);
      return;
    }

    const wasOpen =
      dialog.hasAttribute("open") ||
      Boolean((dialog as any).open) ||
      Boolean(dialog.matches?.(":popover-open"));
    if (!wasOpen) {
      dialog.style.zIndex = String(nextFloatingWindowZIndex());
    }
    dialog.dataset.mode = this._mode;
    openNonModalPopoverDialog(dialog);

    const titleEl = root.querySelector(".call-stage__title");
    if (titleEl) {
      const label =
        snap.incomingInvite?.callerAlias ||
        snap.participants[0]?.alias ||
        snap.scope ||
        "Call";
      titleEl.textContent =
        snap.status === "incoming"
          ? `Incoming ${snap.kind} call`
          : `${label} (${snap.kind})`;
    }

    // Persistent, unhideable badge when an agent participates in the call
    const agentBadge = root.querySelector(
      ".call-stage__agent-badge",
    ) as HTMLElement | null;
    if (agentBadge) {
      agentBadge.hidden = !snap.agentInCall;
    }

    const statusEl = root.querySelector('[role="status"]');
    if (statusEl) {
      statusEl.textContent = snap.lastMessage;
    }

    const incomingEl = root.querySelector(
      ".call-stage__incoming",
    ) as HTMLElement | null;
    const incomingText = root.querySelector(".call-stage__incoming-text");
    if (incomingEl && incomingText) {
      if (snap.status === "incoming" && snap.incomingInvite) {
        incomingEl.hidden = false;
        const caller =
          snap.incomingInvite.callerAlias || snap.incomingInvite.fromPeerId;
        incomingText.textContent = `${caller} is inviting you to a ${snap.incomingInvite.kind} call.`;
      } else {
        incomingEl.hidden = true;
      }
    }

    const grid = root.querySelector(".call-stage__grid");
    if (grid) {
      const doc = root.ownerDocument || document;
      grid.replaceChildren();
      for (const participant of snap.participants) {
        const tile = doc.createElement("div");
        tile.className = "call-stage__tile";
        if (participant.speaking) {
          tile.classList.add("call-stage__tile--speaking");
        }
        if (participant.stream && !participant.audioOnlyFallback) {
          const video = doc.createElement("video");
          video.className = "call-stage__video";
          if (participant.screenSharing || snap.kind === "screen") {
            video.classList.add("call-stage__video--contain");
          }
          video.autoplay = true;
          video.playsInline = true;
          video.muted = snap.remoteAudioMuted;
          try {
            video.srcObject = participant.stream;
            void video.play?.().catch(() => {});
          } catch {
            // ignore in non-media environments
          }
          tile.appendChild(video);
        }
        const label = doc.createElement("span");
        label.className = "call-stage__tile-label";
        const tags: string[] = [];
        if (participant.audioMuted) tags.push("muted");
        if (participant.screenSharing) tags.push("sharing");
        if (participant.audioOnlyFallback) tags.push("audio-only");
        const suffix = tags.length > 0 ? ` (${tags.join(", ")})` : "";
        label.textContent = `${participant.alias || participant.peerId}${suffix}`;
        tile.appendChild(label);
        grid.appendChild(tile);
      }
    }

    const localPip = root.querySelector(
      "video.call-stage__local-pip",
    ) as HTMLVideoElement | null;
    if (localPip) {
      const preview = snap.screenStream ?? snap.localStream;
      localPip.hidden = !preview || (snap.videoMuted && !snap.screenSharing);
      localPip.classList.toggle(
        "call-stage__video--contain",
        Boolean(snap.screenSharing),
      );
      if (preview) {
        try {
          localPip.srcObject = preview;
          void localPip.play?.().catch(() => {});
        } catch {
          // ignore in non-media environments
        }
      }
    }

    const micBtn = root.querySelector(
      'button[data-action="toggle-audio"]',
    ) as HTMLButtonElement | null;
    const camBtn = root.querySelector(
      'button[data-action="toggle-video"]',
    ) as HTMLButtonElement | null;
    const screenBtn = root.querySelector(
      'button[data-action="toggle-screen"]',
    ) as HTMLButtonElement | null;
    const remoteAudioBtn = root.querySelector(
      'button[data-action="toggle-remote-audio"]',
    ) as HTMLButtonElement | null;

    if (micBtn) {
      micBtn.setAttribute("aria-pressed", String(snap.audioMuted));
      micBtn.textContent = snap.audioMuted ? "Unmute Mic" : "Mute Mic";
    }
    if (camBtn) {
      camBtn.setAttribute("aria-pressed", String(snap.videoMuted));
      camBtn.textContent = snap.videoMuted ? "Camera On" : "Camera Off";
    }
    if (screenBtn) {
      screenBtn.hidden = !snap.supportsScreenShare;
      screenBtn.setAttribute("aria-pressed", String(snap.screenSharing));
      screenBtn.textContent = snap.screenSharing
        ? "Stop Sharing"
        : "Share Screen";
    }
    if (remoteAudioBtn) {
      remoteAudioBtn.setAttribute(
        "aria-pressed",
        String(snap.remoteAudioMuted),
      );
      remoteAudioBtn.textContent = snap.remoteAudioMuted
        ? "Unmute Speaker"
        : "Mute Speaker";
    }
  }
}

defineElement("shadow-claw-call-stage", ShadowClawCallStage);
