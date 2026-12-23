// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 ShadowClaw contributors

export interface X11WindowMoreMenuOptions {
  triggerBtn: HTMLButtonElement;
  popoverEl: HTMLElement;
  listEl: HTMLElement;
  topGroupItems: HTMLButtonElement[];
  hardwareGroupItems: HTMLButtonElement[];
  separatorEl?: HTMLHRElement;
  onOpenChange?: (open: boolean) => void;
}

export interface X11WindowMoreMenuController {
  open: (opts?: { focus?: "first" | "last" | "none" }) => void;
  close: (opts?: { restoreFocus?: "trigger" | "none" }) => void;
  isOpen: () => boolean;
  syncVisibility: () => void;
  dispose: () => void;
}

const VIEWPORT_MARGIN_PX = 8;
const MENU_GAP_PX = 4;
const DEFAULT_MENU_WIDTH_PX = 200;
const DEFAULT_MENU_HEIGHT_PX = 160;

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

function getVisibleEnabledItems(listEl: HTMLElement): HTMLButtonElement[] {
  return Array.from(listEl.querySelectorAll("button")).filter(
    (btn): btn is HTMLButtonElement =>
      !btn.hidden &&
      !btn.disabled &&
      btn.getAttribute("aria-disabled") !== "true",
  );
}

function isEventInsideElement(ev: Event, el: HTMLElement): boolean {
  const path = typeof ev.composedPath === "function" ? ev.composedPath() : [];
  if (path.includes(el)) {
    return true;
  }
  const target = ev.target;
  return Boolean(target instanceof Node && el.contains(target));
}

function positionMenuFallback(
  triggerBtn: HTMLButtonElement,
  popoverEl: HTMLElement,
): void {
  const tRect = triggerBtn.getBoundingClientRect?.();
  if (!tRect || (tRect.width === 0 && tRect.height === 0)) {
    return;
  }
  const pRect = popoverEl.getBoundingClientRect?.();
  const menuW =
    (pRect && pRect.width > 0 ? pRect.width : popoverEl.offsetWidth) ||
    DEFAULT_MENU_WIDTH_PX;
  const menuH =
    (pRect && pRect.height > 0 ? pRect.height : popoverEl.offsetHeight) ||
    DEFAULT_MENU_HEIGHT_PX;

  const vpW = (typeof window !== "undefined" && window.innerWidth) || 1280;
  const vpH = (typeof window !== "undefined" && window.innerHeight) || 800;

  let left = tRect.right - menuW;
  let top = tRect.bottom + MENU_GAP_PX;

  if (top + menuH > vpH - VIEWPORT_MARGIN_PX) {
    const above = tRect.top - menuH - MENU_GAP_PX;
    if (above >= VIEWPORT_MARGIN_PX) {
      top = above;
    }
  }

  const maxLeft = Math.max(
    VIEWPORT_MARGIN_PX,
    vpW - menuW - VIEWPORT_MARGIN_PX,
  );
  const maxTop = Math.max(VIEWPORT_MARGIN_PX, vpH - menuH - VIEWPORT_MARGIN_PX);

  left = Math.round(Math.max(VIEWPORT_MARGIN_PX, Math.min(maxLeft, left)));
  top = Math.round(Math.max(VIEWPORT_MARGIN_PX, Math.min(maxTop, top)));

  popoverEl.style.left = `${left}px`;
  popoverEl.style.top = `${top}px`;
}

/**
 * Attaches an ARIA-compliant overflow menu popover controller to an X11 window
 * titlebar `more_vert` button, following Modern Web Guidance for `menu` and
 * `viewport-aware-dropdowns` with progressive enhancement and full fallbacks.
 */
export function attachX11WindowMoreMenu(
  options: X11WindowMoreMenuOptions,
): X11WindowMoreMenuController {
  const {
    triggerBtn,
    popoverEl,
    listEl,
    topGroupItems,
    hardwareGroupItems,
    separatorEl,
    onOpenChange,
  } = options;

  const doc = triggerBtn.ownerDocument ?? document;
  const supportsPopover =
    typeof HTMLElement !== "undefined" &&
    Object.hasOwn(HTMLElement.prototype, "popover");
  const supportsInvoker =
    supportsPopover &&
    typeof HTMLButtonElement !== "undefined" &&
    "commandForElement" in HTMLButtonElement.prototype;
  const supportsFocusGroup =
    typeof HTMLElement !== "undefined" && "focusGroup" in HTMLElement.prototype;
  const supportsAnchor =
    typeof CSS !== "undefined" &&
    typeof CSS.supports === "function" &&
    CSS.supports("position-area: block-end");

  const addedMenuItemRoles: HTMLButtonElement[] = [];
  let addedMenuRole = false;
  let openState = false;
  let pendingFocus: "first" | "last" | "none" = "none";
  let pointerInitiated = false;

  popoverEl.setAttribute("popover", "auto");
  triggerBtn.setAttribute("aria-haspopup", "menu");
  triggerBtn.setAttribute("aria-expanded", "false");
  if (triggerBtn.id) {
    listEl.setAttribute("aria-labelledby", triggerBtn.id);
  }

  if (supportsInvoker && popoverEl.id) {
    triggerBtn.setAttribute("commandfor", popoverEl.id);
    triggerBtn.setAttribute("command", "toggle-popover");
  } else if (supportsPopover && popoverEl.id) {
    triggerBtn.setAttribute("popovertarget", popoverEl.id);
  }

  if (!supportsFocusGroup) {
    if (!listEl.hasAttribute("role")) {
      listEl.setAttribute("role", "menu");
      addedMenuRole = true;
    }
    for (const btn of listEl.querySelectorAll("button")) {
      if (!btn.hasAttribute("role")) {
        btn.setAttribute("role", "menuitem");
        addedMenuItemRoles.push(btn);
      }
    }
  }

  const focusItem = (which: "first" | "last") => {
    const items = getVisibleEnabledItems(listEl);
    if (items.length === 0) {
      return;
    }
    const target = which === "last" ? items[items.length - 1] : items[0];
    target?.focus?.({ preventScroll: true });
  };

  const applyFallbackOpenState = (nextOpen: boolean) => {
    if (nextOpen) {
      popoverEl.dataset.open = "true";
    } else {
      delete popoverEl.dataset.open;
    }
  };

  const onDocPointerDown = (ev: Event) => {
    if (!openState) {
      return;
    }
    if (
      isEventInsideElement(ev, triggerBtn) ||
      isEventInsideElement(ev, popoverEl)
    ) {
      return;
    }
    close({ restoreFocus: "none" });
  };

  const onDocFocusIn = (ev: FocusEvent) => {
    if (!openState) {
      return;
    }
    if (
      isEventInsideElement(ev, triggerBtn) ||
      isEventInsideElement(ev, popoverEl)
    ) {
      return;
    }
    close({ restoreFocus: "none" });
  };

  const onWindowResize = () => {
    if (openState && !supportsAnchor) {
      positionMenuFallback(triggerBtn, popoverEl);
    }
  };

  const enterOpenState = (focusMode: "first" | "last" | "none") => {
    const wasOpen = openState;
    openState = true;
    triggerBtn.setAttribute("aria-expanded", "true");
    if (!supportsPopover) {
      applyFallbackOpenState(true);
      doc.addEventListener("pointerdown", onDocPointerDown, true);
    }
    doc.addEventListener("focusin", onDocFocusIn, true);
    if (!supportsAnchor) {
      positionMenuFallback(triggerBtn, popoverEl);
      if (typeof window !== "undefined") {
        window.addEventListener("resize", onWindowResize);
      }
    }
    if (focusMode === "first" || focusMode === "last") {
      focusItem(focusMode);
    } else if (!wasOpen) {
      const active = getActiveElementInRoot(popoverEl);
      if (
        !active ||
        (!triggerBtn.contains(active) && !popoverEl.contains(active))
      ) {
        triggerBtn.focus?.({ preventScroll: true });
      }
    }
    if (!wasOpen) {
      onOpenChange?.(true);
    }
  };

  const exitOpenState = () => {
    const wasOpen = openState;
    openState = false;
    pendingFocus = "none";
    triggerBtn.setAttribute("aria-expanded", "false");
    if (!supportsPopover) {
      applyFallbackOpenState(false);
      doc.removeEventListener("pointerdown", onDocPointerDown, true);
    }
    doc.removeEventListener("focusin", onDocFocusIn, true);
    if (typeof window !== "undefined") {
      window.removeEventListener("resize", onWindowResize);
    }
    if (wasOpen) {
      onOpenChange?.(false);
    }
  };

  const open = (opts?: { focus?: "first" | "last" | "none" }) => {
    const focusMode = opts?.focus ?? "none";
    if (openState) {
      if (focusMode === "first" || focusMode === "last") {
        focusItem(focusMode);
      }
      return;
    }
    pendingFocus = focusMode;
    if (supportsPopover) {
      const anyEl = popoverEl as HTMLElement & {
        showPopover?: () => void;
      };
      if (typeof anyEl.showPopover === "function") {
        try {
          if (!popoverEl.matches?.(":popover-open")) {
            anyEl.showPopover();
            if (!openState) {
              enterOpenState(pendingFocus);
              pendingFocus = "none";
            }
            return;
          }
        } catch {
          /* fall through to non-native state */
        }
      }
    }
    enterOpenState(pendingFocus);
    pendingFocus = "none";
  };

  const close = (opts?: { restoreFocus?: "trigger" | "none" }) => {
    if (!openState) {
      return;
    }
    const restore = opts?.restoreFocus ?? "none";
    if (restore === "trigger") {
      triggerBtn.focus?.({ preventScroll: true });
    }
    if (supportsPopover) {
      const anyEl = popoverEl as HTMLElement & {
        hidePopover?: () => void;
      };
      if (typeof anyEl.hidePopover === "function") {
        try {
          if (popoverEl.matches?.(":popover-open")) {
            anyEl.hidePopover();
          }
        } catch {
          /* ignore hidePopover errors */
        }
      }
    }
    exitOpenState();
  };

  const onToggle = (ev: Event) => {
    const toggleEv = ev as Event & { newState?: string };
    if (toggleEv.newState === "open") {
      const mode = pendingFocus;
      pendingFocus = "none";
      enterOpenState(mode);
    } else if (toggleEv.newState === "closed") {
      exitOpenState();
    }
  };

  const onTriggerPointerDown = () => {
    pointerInitiated = true;
  };

  const onTriggerClick = () => {
    const fromPointer = pointerInitiated;
    pointerInitiated = false;

    if (supportsPopover) {
      if (!openState) {
        pendingFocus = fromPointer ? "none" : "first";
      }
      return;
    }

    if (openState) {
      close({ restoreFocus: "none" });
    } else {
      open({ focus: fromPointer ? "none" : "first" });
    }
  };

  const onTriggerKeyDown = (ev: KeyboardEvent) => {
    if (ev.key === "ArrowDown") {
      ev.preventDefault();
      ev.stopPropagation();
      open({ focus: "first" });
      return;
    }
    if (ev.key === "ArrowUp") {
      ev.preventDefault();
      ev.stopPropagation();
      open({ focus: "last" });
      return;
    }
    if (ev.key === "Escape" && openState) {
      ev.preventDefault();
      ev.stopPropagation();
      close({ restoreFocus: "trigger" });
    }
  };

  const onListKeyDown = (ev: KeyboardEvent) => {
    if (ev.key === "Escape") {
      ev.preventDefault();
      ev.stopPropagation();
      close({ restoreFocus: "trigger" });
      return;
    }

    if (ev.key === "Tab") {
      close({ restoreFocus: "none" });
      return;
    }

    const isHomeEnd = ev.key === "Home" || ev.key === "End";
    const isArrow = ev.key === "ArrowDown" || ev.key === "ArrowUp";
    if (!isHomeEnd && (!isArrow || supportsFocusGroup)) {
      return;
    }

    const items = getVisibleEnabledItems(listEl);
    if (items.length === 0) {
      return;
    }

    ev.preventDefault();
    ev.stopPropagation();

    if (ev.key === "Home") {
      items[0]?.focus?.({ preventScroll: true });
      return;
    }
    if (ev.key === "End") {
      items[items.length - 1]?.focus?.({ preventScroll: true });
      return;
    }

    const active = getActiveElementInRoot(listEl);
    const currentIdx = active ? items.indexOf(active as HTMLButtonElement) : -1;
    const nextIdx =
      ev.key === "ArrowDown"
        ? currentIdx < 0
          ? 0
          : (currentIdx + 1) % items.length
        : currentIdx < 0
          ? items.length - 1
          : (currentIdx - 1 + items.length) % items.length;
    items[nextIdx]?.focus?.({ preventScroll: true });
  };

  const onListPointerMove = (ev: PointerEvent) => {
    const target = ev.target as HTMLElement | null;
    const item = target?.closest?.("button") as HTMLButtonElement | null;
    if (
      !item ||
      !listEl.contains(item) ||
      item.hidden ||
      item.disabled ||
      item.getAttribute("aria-disabled") === "true"
    ) {
      return;
    }
    const active = getActiveElementInRoot(listEl);
    if (active !== item) {
      item.focus?.({ preventScroll: true });
    }
  };

  const syncVisibility = () => {
    const hasTop = topGroupItems.some((btn) => !btn.hidden);
    const hasHardware = hardwareGroupItems.some((btn) => !btn.hidden);
    if (separatorEl) {
      separatorEl.hidden = !(hasTop && hasHardware);
    }
    const hasAny = hasTop || hasHardware;
    triggerBtn.hidden = !hasAny;
    if (!hasAny && openState) {
      close({ restoreFocus: "none" });
    }
    const allItems = [...topGroupItems, ...hardwareGroupItems];
    const hasActive = allItems.some(
      (btn) =>
        !btn.hidden &&
        (btn.getAttribute("aria-checked") === "true" ||
          btn.dataset.usbActive === "true" ||
          btn.dataset.btActive === "true" ||
          btn.dataset.serialActive === "true"),
    );
    triggerBtn.dataset.hasActive = hasActive ? "true" : "false";
  };

  triggerBtn.addEventListener("pointerdown", onTriggerPointerDown);
  triggerBtn.addEventListener("click", onTriggerClick);
  triggerBtn.addEventListener("keydown", onTriggerKeyDown);
  listEl.addEventListener("keydown", onListKeyDown);
  listEl.addEventListener("pointermove", onListPointerMove as EventListener);
  if (supportsPopover) {
    popoverEl.addEventListener("toggle", onToggle);
  }

  syncVisibility();

  return {
    open,
    close,
    isOpen: () => openState,
    syncVisibility,
    dispose: () => {
      close({ restoreFocus: "none" });
      triggerBtn.removeEventListener("pointerdown", onTriggerPointerDown);
      triggerBtn.removeEventListener("click", onTriggerClick);
      triggerBtn.removeEventListener("keydown", onTriggerKeyDown);
      listEl.removeEventListener("keydown", onListKeyDown);
      listEl.removeEventListener(
        "pointermove",
        onListPointerMove as EventListener,
      );
      if (supportsPopover) {
        popoverEl.removeEventListener("toggle", onToggle);
      }
      doc.removeEventListener("pointerdown", onDocPointerDown, true);
      doc.removeEventListener("focusin", onDocFocusIn, true);
      if (typeof window !== "undefined") {
        window.removeEventListener("resize", onWindowResize);
      }
      triggerBtn.removeAttribute("aria-haspopup");
      triggerBtn.removeAttribute("aria-expanded");
      triggerBtn.removeAttribute("commandfor");
      triggerBtn.removeAttribute("command");
      triggerBtn.removeAttribute("popovertarget");
      popoverEl.removeAttribute("popover");
      delete popoverEl.dataset.open;
      popoverEl.style.left = "";
      popoverEl.style.top = "";
      listEl.removeAttribute("aria-labelledby");
      if (addedMenuRole) {
        listEl.removeAttribute("role");
      }
      for (const btn of addedMenuItemRoles) {
        btn.removeAttribute("role");
      }
    },
  };
}
