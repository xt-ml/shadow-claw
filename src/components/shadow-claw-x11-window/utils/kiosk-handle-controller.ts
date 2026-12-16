// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 ShadowClaw contributors

export type KioskHandleEdge = "top" | "bottom" | "left" | "right";
export type KioskHandleStyle = "notch" | "floating";

export interface KioskHandlePosition {
  edge: KioskHandleEdge;
  ratio: number;
}

export interface KioskHandleRectLike {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface KioskHandleControllerOptions {
  handleBtn: HTMLButtonElement;
  popoverEl: HTMLElement;
  containerEl: HTMLElement;
  style: KioskHandleStyle;
  initialEdge?: KioskHandleEdge;
  storageKey?: string;
  onOpenChange?: (open: boolean) => void;
  onAnnounce?: (message: string) => void;
  onRestoreCanvasFocus?: () => void;
}

export interface KioskHandleController {
  open: (opts?: { focusFirst?: boolean }) => void;
  close: (opts?: { restoreFocus?: "handle" | "canvas" | "none" }) => void;
  toggle: () => void;
  isOpen: () => boolean;
  getPosition: () => KioskHandlePosition;
  setPosition: (
    pos: KioskHandlePosition,
    opts?: { announce?: boolean },
  ) => void;
  updateLayout: () => void;
  dispose: () => void;
}

const MIN_EDGE_RATIO = 0.08;
const MAX_EDGE_RATIO = 0.92;
const DRAG_START_THRESHOLD_PX = 8;
const DEFAULT_PULL_THRESHOLD_PX = 18;
const MAX_PULL_DISTANCE_PX = 88;
const DEFAULT_POPOVER_WIDTH = 200;
const DEFAULT_POPOVER_HEIGHT = 160;

function clampRatio(ratio: number): number {
  if (!Number.isFinite(ratio)) {
    return 0.5;
  }
  return Math.max(MIN_EDGE_RATIO, Math.min(MAX_EDGE_RATIO, ratio));
}

function isValidEdge(edge: unknown): edge is KioskHandleEdge {
  return (
    edge === "top" || edge === "bottom" || edge === "left" || edge === "right"
  );
}

/**
 * Snaps a container-relative `(x, y)` coordinate to the nearest of the four
 * container edges and clamps the along-edge ratio to `[0.08, 0.92]`.
 */
export function snapPointToEdge(
  x: number,
  y: number,
  boundsWidth: number,
  boundsHeight: number,
): KioskHandlePosition {
  const w = Math.max(1, boundsWidth);
  const h = Math.max(1, boundsHeight);
  const cx = Math.max(0, Math.min(w, x));
  const cy = Math.max(0, Math.min(h, y));

  const dTop = cy;
  const dBottom = h - cy;
  const dLeft = cx;
  const dRight = w - cx;

  const minDist = Math.min(dTop, dBottom, dLeft, dRight);
  if (minDist === dTop) {
    return { edge: "top", ratio: clampRatio(cx / w) };
  }
  if (minDist === dBottom) {
    return { edge: "bottom", ratio: clampRatio(cx / w) };
  }
  if (minDist === dLeft) {
    return { edge: "left", ratio: clampRatio(cy / h) };
  }
  return { edge: "right", ratio: clampRatio(cy / h) };
}

/**
 * Returns true when a pointer displacement `(dx, dy)` represents a deliberate
 * inward pull away from the docked `edge`.
 */
export function detectPullInwardGesture(
  edge: KioskHandleEdge,
  dx: number,
  dy: number,
  thresholdPx = DEFAULT_PULL_THRESHOLD_PX,
): boolean {
  let inward = 0;
  let along = 0;
  switch (edge) {
    case "top":
      inward = dy;
      along = dx;
      break;
    case "bottom":
      inward = -dy;
      along = dx;
      break;
    case "left":
      inward = dx;
      along = dy;
      break;
    case "right":
      inward = -dx;
      along = dy;
      break;
  }
  return inward >= thresholdPx && inward >= Math.abs(along) * 1.2;
}

/**
 * Computes clamped container-relative `{ left, top }` coordinates for the
 * labeled controls popover relative to its docked handle.
 */
export function computePopoverCoords(
  edge: KioskHandleEdge,
  handleRect: KioskHandleRectLike,
  popoverWidth: number,
  popoverHeight: number,
  containerRect: KioskHandleRectLike,
  gap = 8,
  margin = 8,
): { left: number; top: number } {
  const cW = containerRect.width;
  const cH = containerRect.height;
  if (cW <= 0 || cH <= 0) {
    return { left: margin, top: margin };
  }

  const pW = Math.max(1, popoverWidth);
  const pH = Math.max(1, popoverHeight);
  const relLeft = handleRect.left - containerRect.left;
  const relTop = handleRect.top - containerRect.top;
  const handleCenterX = relLeft + handleRect.width / 2;
  const handleCenterY = relTop + handleRect.height / 2;

  let left = handleCenterX - pW / 2;
  let top = handleCenterY - pH / 2;

  switch (edge) {
    case "top": {
      const below = relTop + handleRect.height + gap;
      const above = relTop - pH - gap;
      top = below + pH <= cH - margin || above < margin ? below : above;
      break;
    }
    case "bottom": {
      const above = relTop - pH - gap;
      const below = relTop + handleRect.height + gap;
      top = above >= margin || below + pH > cH - margin ? above : below;
      break;
    }
    case "left": {
      const right = relLeft + handleRect.width + gap;
      const leftSide = relLeft - pW - gap;
      left = right + pW <= cW - margin || leftSide < margin ? right : leftSide;
      break;
    }
    case "right": {
      const leftSide = relLeft - pW - gap;
      const right = relLeft + handleRect.width + gap;
      left = leftSide >= margin || right + pW > cW - margin ? leftSide : right;
      break;
    }
  }

  const maxLeft = Math.max(margin, cW - pW - margin);
  const maxTop = Math.max(margin, cH - pH - margin);
  return {
    left: Math.round(Math.max(margin, Math.min(maxLeft, left))),
    top: Math.round(Math.max(margin, Math.min(maxTop, top))),
  };
}

function getContainerBounds(containerEl: HTMLElement): KioskHandleRectLike {
  const rect = containerEl.getBoundingClientRect?.();
  if (rect && rect.width > 0 && rect.height > 0) {
    return rect;
  }
  const w = (typeof window !== "undefined" && window.innerWidth) || 1280;
  const h = (typeof window !== "undefined" && window.innerHeight) || 800;
  return { left: 0, top: 0, width: w, height: h };
}

function getActiveElementInRoot(el: HTMLElement): Element | null {
  const root = el.getRootNode?.();
  if (
    root &&
    typeof ShadowRoot !== "undefined" &&
    root instanceof ShadowRoot &&
    root.activeElement
  ) {
    return root.activeElement;
  }
  if (typeof document !== "undefined") {
    return document.activeElement;
  }
  return null;
}

function getVisibleButtons(popoverEl: HTMLElement): HTMLButtonElement[] {
  return Array.from(popoverEl.querySelectorAll("button")).filter(
    (btn): btn is HTMLButtonElement =>
      !btn.hidden &&
      !btn.disabled &&
      btn.getAttribute("aria-disabled") !== "true",
  );
}

function loadStoredPosition(
  storageKey: string | undefined,
): KioskHandlePosition | null {
  if (!storageKey || typeof sessionStorage === "undefined") {
    return null;
  }
  try {
    const raw = sessionStorage.getItem(storageKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { edge?: unknown; ratio?: unknown };
    if (isValidEdge(parsed.edge) && typeof parsed.ratio === "number") {
      return { edge: parsed.edge, ratio: clampRatio(parsed.ratio) };
    }
  } catch {
    /* ignore storage errors */
  }
  return null;
}

function saveStoredPosition(
  storageKey: string | undefined,
  pos: KioskHandlePosition,
): void {
  if (!storageKey || typeof sessionStorage === "undefined") {
    return;
  }
  try {
    sessionStorage.setItem(storageKey, JSON.stringify(pos));
  } catch {
    /* ignore storage errors */
  }
}

let anchorCounter = 0;

/**
 * Attaches an ARIA-compliant, mobile-first edge-docked handle and labeled
 * popover disclosure controller with tap, inward pull, drag-to-snap, and full
 * keyboard navigation.
 */
export function attachKioskHandleController(
  options: KioskHandleControllerOptions,
): KioskHandleController {
  const {
    handleBtn,
    popoverEl,
    containerEl,
    style,
    initialEdge,
    storageKey,
    onOpenChange,
    onAnnounce,
    onRestoreCanvasFocus,
  } = options;

  const defaultEdge: KioskHandleEdge =
    initialEdge ?? (style === "floating" ? "right" : "top");
  const defaultRatio =
    style === "floating" && defaultEdge === "right" ? 0.82 : 0.5;
  let position: KioskHandlePosition = loadStoredPosition(storageKey) ?? {
    edge: defaultEdge,
    ratio: defaultRatio,
  };

  let openState = false;
  let suppressNextClick = false;
  let dragRafId: number | null = null;
  let pendingDx = 0;
  let pendingDy = 0;

  let dragState: {
    pointerId: number;
    startX: number;
    startY: number;
    startCenterX: number;
    startCenterY: number;
    dragging: boolean;
  } | null = null;

  const supportsAnchor =
    typeof CSS !== "undefined" &&
    typeof CSS.supports === "function" &&
    CSS.supports("position-area: block-end");

  if (!popoverEl.id) {
    popoverEl.id = `x11-kiosk-controls-${++anchorCounter}`;
  }
  const anchorName = `--x11-kiosk-handle-${++anchorCounter}`;

  handleBtn.setAttribute("aria-controls", popoverEl.id);
  handleBtn.setAttribute("aria-label", "Window controls");
  handleBtn.setAttribute("aria-expanded", "false");
  handleBtn.removeAttribute("aria-haspopup");
  handleBtn.dataset.handleStyle = style;
  popoverEl.setAttribute("role", "group");
  popoverEl.setAttribute("aria-label", "Window controls");
  popoverEl.dataset.handleStyle = style;

  if (supportsAnchor) {
    handleBtn.style.setProperty("anchor-name", anchorName);
    popoverEl.style.setProperty("position-anchor", anchorName);
    popoverEl.style.left = "";
    popoverEl.style.top = "";
  }

  const applyPositionToDom = () => {
    handleBtn.dataset.edge = position.edge;
    popoverEl.dataset.edge = position.edge;
    handleBtn.style.setProperty(
      "--x11-handle-ratio",
      `${(position.ratio * 100).toFixed(2)}%`,
    );
  };

  const updatePopoverFallbackPlacement = () => {
    if (!openState || supportsAnchor) {
      return;
    }
    const cRect = getContainerBounds(containerEl);
    const hRect = handleBtn.getBoundingClientRect?.();
    const fallbackHandleRect: KioskHandleRectLike =
      hRect && hRect.width > 0 && hRect.height > 0
        ? hRect
        : {
            left:
              cRect.left +
              (position.edge === "left"
                ? 4
                : position.edge === "right"
                  ? cRect.width - 24
                  : cRect.width * position.ratio - 28),
            top:
              cRect.top +
              (position.edge === "top"
                ? 4
                : position.edge === "bottom"
                  ? cRect.height - 24
                  : cRect.height * position.ratio - 28),
            width:
              position.edge === "top" || position.edge === "bottom" ? 56 : 20,
            height:
              position.edge === "top" || position.edge === "bottom" ? 20 : 56,
          };
    const pRect = popoverEl.getBoundingClientRect?.();
    const pW =
      (pRect && pRect.width > 0 ? pRect.width : popoverEl.offsetWidth) ||
      DEFAULT_POPOVER_WIDTH;
    const pH =
      (pRect && pRect.height > 0 ? pRect.height : popoverEl.offsetHeight) ||
      DEFAULT_POPOVER_HEIGHT;

    const coords = computePopoverCoords(
      position.edge,
      fallbackHandleRect,
      pW,
      pH,
      cRect,
    );
    popoverEl.style.left = `${coords.left}px`;
    popoverEl.style.top = `${coords.top}px`;
  };

  const syncOpenStateToDom = () => {
    handleBtn.setAttribute("aria-expanded", String(openState));
    popoverEl.dataset.open = String(openState);
    const inertTarget = popoverEl as HTMLElement & { inert?: boolean };
    if ("inert" in inertTarget) {
      inertTarget.inert = !openState;
    }
    if (!openState) {
      popoverEl.setAttribute("inert", "");
    } else {
      popoverEl.removeAttribute("inert");
    }
    if (openState) {
      updatePopoverFallbackPlacement();
    }
  };

  const setPosition = (
    next: KioskHandlePosition,
    opts?: { announce?: boolean },
  ) => {
    const normalized: KioskHandlePosition = {
      edge: next.edge,
      ratio: clampRatio(next.ratio),
    };
    const edgeChanged = normalized.edge !== position.edge;
    position = normalized;
    applyPositionToDom();
    saveStoredPosition(storageKey, position);
    if (openState) {
      updatePopoverFallbackPlacement();
    }
    if (opts?.announce && edgeChanged) {
      onAnnounce?.(`Window controls moved to ${position.edge} edge`);
    }
  };

  const open = (opts?: { focusFirst?: boolean }) => {
    if (!openState) {
      openState = true;
      syncOpenStateToDom();
      onOpenChange?.(true);
    } else {
      updatePopoverFallbackPlacement();
    }
    if (opts?.focusFirst) {
      const first = getVisibleButtons(popoverEl)[0];
      first?.focus?.({ preventScroll: true });
    }
  };

  const close = (opts?: { restoreFocus?: "handle" | "canvas" | "none" }) => {
    if (!openState) {
      return;
    }
    openState = false;
    syncOpenStateToDom();
    onOpenChange?.(false);
    const restore = opts?.restoreFocus ?? "none";
    if (restore === "handle") {
      handleBtn.focus?.({ preventScroll: true });
    } else if (restore === "canvas") {
      onRestoreCanvasFocus?.();
    }
  };

  const toggle = () => {
    if (openState) {
      close({ restoreFocus: "none" });
    } else {
      open({ focusFirst: false });
    }
  };

  const flushDragTransform = () => {
    dragRafId = null;
    if (dragState?.dragging) {
      handleBtn.style.transform = `translate3d(${Math.round(pendingDx)}px, ${Math.round(pendingDy)}px, 0)`;
    }
  };

  const cancelPendingDragRaf = () => {
    if (dragRafId !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(dragRafId);
      dragRafId = null;
    }
  };

  const onPointerDown = (ev: PointerEvent) => {
    if (typeof ev.button === "number" && ev.button > 0) {
      return;
    }
    if (ev.isPrimary === false) {
      return;
    }
    const pointerId = typeof ev.pointerId === "number" ? ev.pointerId : 0;
    const hRect = handleBtn.getBoundingClientRect?.();
    const startCenterX =
      hRect && hRect.width > 0 ? hRect.left + hRect.width / 2 : ev.clientX;
    const startCenterY =
      hRect && hRect.height > 0 ? hRect.top + hRect.height / 2 : ev.clientY;
    dragState = {
      pointerId,
      startX: ev.clientX,
      startY: ev.clientY,
      startCenterX,
      startCenterY,
      dragging: false,
    };
    try {
      handleBtn.setPointerCapture?.(pointerId);
    } catch {
      /* ignore pointer capture failures in synthetic environments */
    }
  };

  const onPointerMove = (ev: PointerEvent) => {
    if (!dragState) {
      return;
    }
    const pointerId = typeof ev.pointerId === "number" ? ev.pointerId : 0;
    if (pointerId !== dragState.pointerId) {
      return;
    }
    const dx = ev.clientX - dragState.startX;
    const dy = ev.clientY - dragState.startY;

    if (!dragState.dragging && Math.hypot(dx, dy) >= DRAG_START_THRESHOLD_PX) {
      dragState.dragging = true;
      handleBtn.dataset.dragging = "true";
      if (openState) {
        close({ restoreFocus: "none" });
      }
    }

    if (dragState.dragging) {
      pendingDx = dx;
      pendingDy = dy;
      if (typeof requestAnimationFrame === "function") {
        if (dragRafId === null) {
          dragRafId = requestAnimationFrame(flushDragTransform);
        }
      } else {
        flushDragTransform();
      }
    }
  };

  const finishPointerDrag = (ev: PointerEvent) => {
    if (!dragState) {
      return;
    }
    const pointerId = typeof ev.pointerId === "number" ? ev.pointerId : 0;
    if (pointerId !== dragState.pointerId) {
      return;
    }
    const wasDragging = dragState.dragging;
    const dx = ev.clientX - dragState.startX;
    const dy = ev.clientY - dragState.startY;
    const finalCenterX = dragState.startCenterX + dx;
    const finalCenterY = dragState.startCenterY + dy;
    dragState = null;

    cancelPendingDragRaf();
    handleBtn.style.transform = "";
    delete handleBtn.dataset.dragging;
    try {
      handleBtn.releasePointerCapture?.(pointerId);
    } catch {
      /* ignore release errors */
    }

    if (wasDragging) {
      suppressNextClick = true;
      const dist = Math.hypot(dx, dy);
      if (
        dist < MAX_PULL_DISTANCE_PX &&
        detectPullInwardGesture(position.edge, dx, dy)
      ) {
        open({ focusFirst: false });
        return;
      }
      const cRect = getContainerBounds(containerEl);
      const snapped = snapPointToEdge(
        finalCenterX - cRect.left,
        finalCenterY - cRect.top,
        cRect.width,
        cRect.height,
      );
      setPosition(snapped, { announce: true });
    }
  };

  const onHandleClick = (ev: MouseEvent) => {
    if (suppressNextClick) {
      suppressNextClick = false;
      ev.preventDefault();
      ev.stopPropagation();
      return;
    }
    ev.stopPropagation();
    toggle();
  };

  const onHandleKeyDown = (ev: KeyboardEvent) => {
    if (ev.altKey) {
      let targetEdge: KioskHandleEdge | null = null;
      if (ev.key === "ArrowUp") targetEdge = "top";
      else if (ev.key === "ArrowDown") targetEdge = "bottom";
      else if (ev.key === "ArrowLeft") targetEdge = "left";
      else if (ev.key === "ArrowRight") targetEdge = "right";
      if (targetEdge) {
        ev.preventDefault();
        ev.stopPropagation();
        const nextRatio =
          targetEdge === "top" || targetEdge === "bottom"
            ? 0.5
            : position.ratio;
        setPosition({ edge: targetEdge, ratio: nextRatio }, { announce: true });
        return;
      }
    }

    const inwardKey =
      position.edge === "top"
        ? "ArrowDown"
        : position.edge === "bottom"
          ? "ArrowUp"
          : position.edge === "left"
            ? "ArrowRight"
            : "ArrowLeft";
    if (ev.key === inwardKey) {
      ev.preventDefault();
      ev.stopPropagation();
      open({ focusFirst: true });
      return;
    }

    if (ev.key === "Escape" && openState) {
      ev.preventDefault();
      ev.stopPropagation();
      close({ restoreFocus: "handle" });
    }
  };

  const onPopoverKeyDown = (ev: KeyboardEvent) => {
    if (ev.key === "Escape") {
      ev.preventDefault();
      ev.stopPropagation();
      close({ restoreFocus: "handle" });
      return;
    }

    if (
      ev.key !== "ArrowDown" &&
      ev.key !== "ArrowUp" &&
      ev.key !== "Home" &&
      ev.key !== "End"
    ) {
      return;
    }

    const items = getVisibleButtons(popoverEl);
    if (items.length === 0) {
      return;
    }
    ev.preventDefault();
    ev.stopPropagation();

    const active = getActiveElementInRoot(popoverEl);
    const currentIdx = active ? items.indexOf(active as HTMLButtonElement) : -1;
    let nextIdx = 0;
    if (ev.key === "Home") {
      nextIdx = 0;
    } else if (ev.key === "End") {
      nextIdx = items.length - 1;
    } else if (ev.key === "ArrowDown") {
      nextIdx = currentIdx < 0 ? 0 : (currentIdx + 1) % items.length;
    } else {
      nextIdx =
        currentIdx < 0
          ? items.length - 1
          : (currentIdx - 1 + items.length) % items.length;
    }
    items[nextIdx]?.focus?.({ preventScroll: true });
  };

  const onFocusOut = (ev: FocusEvent) => {
    if (!openState) {
      return;
    }
    const next = ev.relatedTarget as Node | null;
    if (next && !handleBtn.contains(next) && !popoverEl.contains(next)) {
      close({ restoreFocus: "none" });
    }
  };

  const onWindowResize = () => {
    updatePopoverFallbackPlacement();
  };

  handleBtn.addEventListener("pointerdown", onPointerDown as EventListener);
  handleBtn.addEventListener("pointermove", onPointerMove as EventListener);
  handleBtn.addEventListener("pointerup", finishPointerDrag as EventListener);
  handleBtn.addEventListener(
    "pointercancel",
    finishPointerDrag as EventListener,
  );
  handleBtn.addEventListener("click", onHandleClick);
  handleBtn.addEventListener("keydown", onHandleKeyDown);
  handleBtn.addEventListener("focusout", onFocusOut);
  popoverEl.addEventListener("keydown", onPopoverKeyDown);
  popoverEl.addEventListener("focusout", onFocusOut);
  if (typeof window !== "undefined") {
    window.addEventListener("resize", onWindowResize);
  }

  applyPositionToDom();
  syncOpenStateToDom();

  return {
    open,
    close,
    toggle,
    isOpen: () => openState,
    getPosition: () => ({ ...position }),
    setPosition,
    updateLayout: () => {
      applyPositionToDom();
      updatePopoverFallbackPlacement();
    },
    dispose: () => {
      cancelPendingDragRaf();
      dragState = null;
      handleBtn.style.transform = "";
      delete handleBtn.dataset.dragging;
      delete handleBtn.dataset.edge;
      delete handleBtn.dataset.handleStyle;
      delete popoverEl.dataset.edge;
      delete popoverEl.dataset.open;
      delete popoverEl.dataset.handleStyle;
      handleBtn.removeAttribute("aria-expanded");
      handleBtn.removeAttribute("aria-controls");
      handleBtn.style.removeProperty("--x11-handle-ratio");
      if (supportsAnchor) {
        handleBtn.style.removeProperty("anchor-name");
        popoverEl.style.removeProperty("position-anchor");
      } else {
        popoverEl.style.left = "";
        popoverEl.style.top = "";
      }
      const inertTarget = popoverEl as HTMLElement & { inert?: boolean };
      if ("inert" in inertTarget) {
        inertTarget.inert = false;
      }
      popoverEl.removeAttribute("inert");

      handleBtn.removeEventListener(
        "pointerdown",
        onPointerDown as EventListener,
      );
      handleBtn.removeEventListener(
        "pointermove",
        onPointerMove as EventListener,
      );
      handleBtn.removeEventListener(
        "pointerup",
        finishPointerDrag as EventListener,
      );
      handleBtn.removeEventListener(
        "pointercancel",
        finishPointerDrag as EventListener,
      );
      handleBtn.removeEventListener("click", onHandleClick);
      handleBtn.removeEventListener("keydown", onHandleKeyDown);
      handleBtn.removeEventListener("focusout", onFocusOut);
      popoverEl.removeEventListener("keydown", onPopoverKeyDown);
      popoverEl.removeEventListener("focusout", onFocusOut);
      if (typeof window !== "undefined") {
        window.removeEventListener("resize", onWindowResize);
      }
    },
  };
}
