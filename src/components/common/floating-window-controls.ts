// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 ShadowClaw contributors

export type FloatingWindowMode =
  "normal" | "minimized" | "maximized" | "fullscreen";

export type ResizeDirection = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";

export type ControlIconName =
  | "minimize"
  | "maximize"
  | "restore"
  | "fullscreen"
  | "exit-fullscreen"
  | "close"
  | "audio-on"
  | "audio-muted"
  | "audio-waiting"
  | "keyboard"
  | "import"
  | "apps"
  | "usb"
  | "bluetooth"
  | "serial"
  | "kiosk-exit"
  | "more-vert";

export const RESIZE_DIRECTIONS: readonly ResizeDirection[] = [
  "n",
  "s",
  "e",
  "w",
  "ne",
  "nw",
  "se",
  "sw",
];

export const DRAG_RESTORE_THRESHOLD_PX = 4;

const DEFAULT_TRAY_VIEWPORT_WIDTH = 1280;
const MINIMIZED_TRAY_WIDTH = 220;
const MINIMIZED_TRAY_GAP = 8;
const MINIMIZED_TRAY_ROW_HEIGHT = 40;
const MINIMIZED_TRAY_EDGE_OFFSET = 8;
const SVG_NS = "http://www.w3.org/2000/svg";

let floatingWindowZIndex = 1000;
const minimizedDialogs = new Set<HTMLDialogElement>();

export function nextFloatingWindowZIndex(): number {
  return ++floatingWindowZIndex;
}

export function setFloatingWindowControlIcon(
  btn: HTMLButtonElement,
  icon: ControlIconName,
): void {
  if (btn.dataset.icon === icon && btn.firstElementChild) {
    return;
  }
  btn.dataset.icon = icon;
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 14 14");
  svg.setAttribute("width", "14");
  svg.setAttribute("height", "14");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.5");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");

  const addPath = (d: string) => {
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", d);
    svg.appendChild(path);
  };

  switch (icon) {
    case "minimize":
      addPath("M3 10.5H11");
      break;
    case "maximize": {
      const rect = document.createElementNS(SVG_NS, "rect");
      rect.setAttribute("x", "2.5");
      rect.setAttribute("y", "2.5");
      rect.setAttribute("width", "9");
      rect.setAttribute("height", "9");
      rect.setAttribute("rx", "1");
      svg.appendChild(rect);
      break;
    }
    case "restore": {
      const rect = document.createElementNS(SVG_NS, "rect");
      rect.setAttribute("x", "2.5");
      rect.setAttribute("y", "4.5");
      rect.setAttribute("width", "7");
      rect.setAttribute("height", "7");
      rect.setAttribute("rx", "1");
      svg.appendChild(rect);
      addPath(
        "M4.5 4.5V3a1 1 0 0 1 1-1H11a1 1 0 0 1 1 1v5.5a1 1 0 0 1-1 1H9.5",
      );
      break;
    }
    case "fullscreen":
      addPath(
        "M2.5 5.5V2.5H5.5 M8.5 2.5H11.5V5.5 M11.5 8.5V11.5H8.5 M5.5 11.5H2.5V8.5",
      );
      break;
    case "exit-fullscreen":
      addPath(
        "M5.5 2.5V5.5H2.5 M8.5 2.5V5.5H11.5 M8.5 11.5V8.5H11.5 M5.5 11.5V8.5H2.5",
      );
      break;
    case "close":
      addPath("M3.5 3.5L10.5 10.5 M10.5 3.5L3.5 10.5");
      break;
    case "audio-on":
      addPath("M2.5 5.5H4.5L7.5 3V11L4.5 8.5H2.5Z");
      addPath("M9.5 5.2C10.3 6.1 10.3 7.9 9.5 8.8");
      addPath("M11.2 3.8C12.6 5.5 12.6 8.5 11.2 10.2");
      break;
    case "audio-muted":
      addPath("M2.5 5.5H4.5L7.5 3V11L4.5 8.5H2.5Z");
      addPath("M9.5 5L12.5 9 M12.5 5L9.5 9");
      break;
    case "audio-waiting":
      addPath("M2.5 5.5H4.5L7.5 3V11L4.5 8.5H2.5Z");
      addPath("M9.8 5.2C10.5 6.1 10.5 7.9 9.8 8.8");
      break;
    case "keyboard": {
      const rect = document.createElementNS(SVG_NS, "rect");
      rect.setAttribute("x", "1.5");
      rect.setAttribute("y", "3.5");
      rect.setAttribute("width", "11");
      rect.setAttribute("height", "7");
      rect.setAttribute("rx", "1");
      svg.appendChild(rect);
      addPath("M3.5 5.8H4.5 M6.5 5.8H7.5 M9.5 5.8H10.5 M4.2 8.2H9.8");
      break;
    }
    case "import":
      addPath("M7 2.5V8.5 M4.5 6L7 8.5L9.5 6 M2.5 9.5V11.5H11.5V9.5");
      break;
    case "apps":
      addPath(
        "M2.5 2.5H6V6H2.5Z M8 2.5H11.5V6H8Z M2.5 8H6V11.5H2.5Z M8 8H11.5V11.5H8Z",
      );
      break;
    case "usb": {
      const circle = document.createElementNS(SVG_NS, "circle");
      circle.setAttribute("cx", "7");
      circle.setAttribute("cy", "11.5");
      circle.setAttribute("r", "1.1");
      svg.appendChild(circle);
      addPath("M7 10.4V2.4 M5.5 3.9L7 2.4L8.5 3.9");
      addPath("M7 8.4L4.2 6.8V5.2 M7 7.4L9.8 5.8V4.6");
      break;
    }
    case "bluetooth":
      addPath("M4 4.5L10 9.5L7 12V2L10 4.5L4 9.5");
      break;
    case "serial": {
      const trap = document.createElementNS(SVG_NS, "path");
      trap.setAttribute("d", "M2.5 4.5H11.5L10.5 9.5H3.5Z");
      svg.appendChild(trap);
      addPath("M5 6.4H5.2 M7 6.4H7.2 M9 6.4H9.2 M6 8H6.2 M8 8H8.2");
      break;
    }
    case "kiosk-exit":
      addPath("M5.5 2.5H3.5a1 1 0 0 0-1 1v7a1 1 0 0 0 1 1h2");
      addPath("M8.5 4.5L11.5 7L8.5 9.5");
      addPath("M5.5 7H11.5");
      break;
    case "more-vert":
      svg.setAttribute("viewBox", "0 0 24 24");
      svg.setAttribute("width", "18");
      svg.setAttribute("height", "18");
      svg.setAttribute("fill", "currentColor");
      svg.removeAttribute("stroke");
      svg.removeAttribute("stroke-width");
      svg.removeAttribute("stroke-linecap");
      svg.removeAttribute("stroke-linejoin");
      addPath(
        "M12,20q-0.82,0-1.41-0.59T10,18t0.59-1.41T12,16t1.41,0.59Q14,17.18 14,18t-0.59,1.41T12,20Zm0-6q-0.82,0-1.41-0.59T10,12t0.59-1.41T12,10t1.41,0.59Q14,11.18 14,12t-0.59,1.41T12,14Zm0-6q-0.82,0-1.41-0.59T10,6t0.59-1.41T12,4t1.41,0.59Q14,5.18 14,6T13.41,7.41T12,8Z",
      );
      break;
  }

  const existingSvg = Array.from(btn.children).find(
    (child) => child.tagName?.toLowerCase() === "svg",
  );
  if (existingSvg) {
    existingSvg.replaceWith(svg);
  } else if (btn.childElementCount > 0) {
    btn.prepend(svg);
  } else {
    btn.replaceChildren(svg);
  }
}

export function openNonModalPopoverDialog(dialog: HTMLElement): void {
  const anyDialog = dialog as any;
  if (typeof anyDialog.showPopover === "function") {
    try {
      if (!dialog.matches?.(":popover-open")) {
        anyDialog.showPopover();
      }
      return;
    } catch {
      /* fallback below when Popover API is unavailable or blocked */
    }
  }
  if (typeof anyDialog.show === "function") {
    try {
      if (!anyDialog.open) {
        anyDialog.show();
      }
      return;
    } catch {
      /* fallback to attribute */
    }
  }
  dialog.setAttribute("open", "");
}

export function closeNonModalPopoverDialog(dialog: HTMLElement): void {
  const anyDialog = dialog as any;
  if (typeof anyDialog.hidePopover === "function") {
    try {
      if (dialog.matches?.(":popover-open")) {
        anyDialog.hidePopover();
      }
    } catch {
      /* ignore hidePopover errors */
    }
  }
  if (typeof anyDialog.close === "function" && anyDialog.open) {
    try {
      anyDialog.close();
    } catch {
      /* ignore close errors */
    }
  }
  dialog.removeAttribute("open");
}

export function layoutMinimizedFloatingWindows(): void {
  for (const dialog of [...minimizedDialogs]) {
    if (!dialog.isConnected) {
      minimizedDialogs.delete(dialog);
    }
  }
  if (minimizedDialogs.size === 0) {
    return;
  }

  const vpW =
    (typeof window !== "undefined" && window.innerWidth) ||
    DEFAULT_TRAY_VIEWPORT_WIDTH;
  const stepX = MINIMIZED_TRAY_WIDTH + MINIMIZED_TRAY_GAP;
  const perRow = Math.max(
    1,
    Math.floor(
      (vpW - MINIMIZED_TRAY_EDGE_OFFSET * 2 + MINIMIZED_TRAY_GAP) / stepX,
    ),
  );

  let idx = 0;
  for (const dialog of minimizedDialogs) {
    const col = idx % perRow;
    const row = Math.floor(idx / perRow);
    dialog.style.left = `${MINIMIZED_TRAY_EDGE_OFFSET + col * stepX}px`;
    dialog.style.top = "";
    dialog.style.bottom = `${MINIMIZED_TRAY_EDGE_OFFSET + row * (MINIMIZED_TRAY_ROW_HEIGHT + MINIMIZED_TRAY_GAP)}px`;
    idx++;
  }
}

export function registerMinimizedFloatingWindow(
  dialog: HTMLDialogElement,
): void {
  minimizedDialogs.add(dialog);
  layoutMinimizedFloatingWindows();
}

export function unregisterMinimizedFloatingWindow(
  dialog: HTMLDialogElement,
): void {
  if (minimizedDialogs.delete(dialog)) {
    layoutMinimizedFloatingWindows();
  }
}
