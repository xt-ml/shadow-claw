// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 ShadowClaw contributors

import { jest } from "@jest/globals";
import { attachX11WindowMoreMenu } from "./x11-window-more-menu.js";

function createMenuFixture() {
  const container = document.createElement("div");

  const triggerBtn = document.createElement("button");
  triggerBtn.type = "button";
  triggerBtn.id = "more-trigger-1";

  const popoverEl = document.createElement("div");
  popoverEl.id = "more-menu-1";

  const listEl = document.createElement("div");
  listEl.setAttribute("focusgroup", "menu nomemory");

  const appsBtn = document.createElement("button");
  appsBtn.type = "button";
  appsBtn.textContent = "Applications";

  const importBtn = document.createElement("button");
  importBtn.type = "button";
  importBtn.textContent = "Import file";

  const keyboardBtn = document.createElement("button");
  keyboardBtn.type = "button";
  keyboardBtn.setAttribute("role", "menuitemcheckbox");
  keyboardBtn.setAttribute("aria-checked", "false");
  keyboardBtn.textContent = "Keyboard";

  const sep = document.createElement("hr");
  sep.setAttribute("aria-hidden", "true");

  const usbBtn = document.createElement("button");
  usbBtn.type = "button";
  usbBtn.textContent = "WebUSB";

  const btBtn = document.createElement("button");
  btBtn.type = "button";
  btBtn.textContent = "Web Bluetooth";

  const serialBtn = document.createElement("button");
  serialBtn.type = "button";
  serialBtn.textContent = "Web Serial";

  listEl.append(appsBtn, importBtn, keyboardBtn, sep, usbBtn, btBtn, serialBtn);
  popoverEl.appendChild(listEl);
  container.append(triggerBtn, popoverEl);
  document.body.appendChild(container);

  return {
    container,
    triggerBtn,
    popoverEl,
    listEl,
    appsBtn,
    importBtn,
    keyboardBtn,
    sep,
    usbBtn,
    btBtn,
    serialBtn,
  };
}

describe("attachX11WindowMoreMenu", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("configures ARIA roles and fallback attributes when focusgroup/popover are absent", () => {
    const f = createMenuFixture();
    const ctrl = attachX11WindowMoreMenu({
      triggerBtn: f.triggerBtn,
      popoverEl: f.popoverEl,
      listEl: f.listEl,
      topGroupItems: [f.appsBtn, f.importBtn, f.keyboardBtn],
      hardwareGroupItems: [f.usbBtn, f.btBtn, f.serialBtn],
      separatorEl: f.sep,
    });

    try {
      expect(f.popoverEl.getAttribute("popover")).toBe("auto");
      expect(f.triggerBtn.getAttribute("aria-haspopup")).toBe("menu");
      expect(f.triggerBtn.getAttribute("aria-expanded")).toBe("false");
      expect(f.listEl.getAttribute("aria-labelledby")).toBe(f.triggerBtn.id);
      expect(f.listEl.getAttribute("role")).toBe("menu");
      expect(f.appsBtn.getAttribute("role")).toBe("menuitem");
      expect(f.importBtn.getAttribute("role")).toBe("menuitem");
      expect(f.keyboardBtn.getAttribute("role")).toBe("menuitemcheckbox");
      expect(f.usbBtn.getAttribute("role")).toBe("menuitem");
      expect(f.sep.getAttribute("aria-hidden")).toBe("true");
      expect(f.triggerBtn.hidden).toBe(false);
    } finally {
      ctrl.dispose();
    }
  });

  it("supports pointer open (no item focused), keyboard open (focuses first), arrow/Home/End navigation, Escape (stops propagation and restores focus), and Tab dismiss", () => {
    const f = createMenuFixture();
    f.importBtn.hidden = true;
    const ctrl = attachX11WindowMoreMenu({
      triggerBtn: f.triggerBtn,
      popoverEl: f.popoverEl,
      listEl: f.listEl,
      topGroupItems: [f.appsBtn, f.importBtn, f.keyboardBtn],
      hardwareGroupItems: [f.usbBtn, f.btBtn, f.serialBtn],
      separatorEl: f.sep,
    });

    try {
      // Pointer open leaves focus on trigger (no item focused)
      f.triggerBtn.focus();
      f.triggerBtn.dispatchEvent(
        new MouseEvent("pointerdown", { bubbles: true }),
      );
      f.triggerBtn.click();
      expect(ctrl.isOpen()).toBe(true);
      expect(f.triggerBtn.getAttribute("aria-expanded")).toBe("true");
      expect(f.popoverEl.dataset.open).toBe("true");
      expect(document.activeElement).toBe(f.triggerBtn);

      // Clicking again closes
      f.triggerBtn.dispatchEvent(
        new MouseEvent("pointerdown", { bubbles: true }),
      );
      f.triggerBtn.click();
      expect(ctrl.isOpen()).toBe(false);
      expect(f.triggerBtn.getAttribute("aria-expanded")).toBe("false");

      // ArrowDown opens and focuses first visible enabled item
      f.triggerBtn.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
      );
      expect(ctrl.isOpen()).toBe(true);
      expect(document.activeElement).toBe(f.appsBtn);

      // ArrowDown skips hidden importBtn -> keyboardBtn
      f.listEl.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
      );
      expect(document.activeElement).toBe(f.keyboardBtn);

      // End -> serialBtn
      f.listEl.dispatchEvent(
        new KeyboardEvent("keydown", { key: "End", bubbles: true }),
      );
      expect(document.activeElement).toBe(f.serialBtn);

      // ArrowDown wraps -> appsBtn
      f.listEl.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
      );
      expect(document.activeElement).toBe(f.appsBtn);

      // ArrowUp wraps -> serialBtn
      f.listEl.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }),
      );
      expect(document.activeElement).toBe(f.serialBtn);

      // Home -> appsBtn
      f.listEl.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Home", bubbles: true }),
      );
      expect(document.activeElement).toBe(f.appsBtn);

      // Escape stops propagation and restores focus to trigger
      const docKeyListener = jest.fn();
      document.addEventListener("keydown", docKeyListener);
      try {
        f.listEl.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Escape",
            bubbles: true,
            cancelable: true,
          }),
        );
        expect(ctrl.isOpen()).toBe(false);
        expect(document.activeElement).toBe(f.triggerBtn);
        expect(docKeyListener).not.toHaveBeenCalled();
      } finally {
        document.removeEventListener("keydown", docKeyListener);
      }

      // ArrowUp on trigger opens and focuses last item
      f.triggerBtn.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }),
      );
      expect(ctrl.isOpen()).toBe(true);
      expect(document.activeElement).toBe(f.serialBtn);

      // Tab closes without restoring focus to trigger or trapping
      f.listEl.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Tab", bubbles: true }),
      );
      expect(ctrl.isOpen()).toBe(false);
    } finally {
      ctrl.dispose();
    }
  });

  it("hides separator when either group is empty, hides trigger when all items hidden, and tracks active indicator", () => {
    const f = createMenuFixture();
    const ctrl = attachX11WindowMoreMenu({
      triggerBtn: f.triggerBtn,
      popoverEl: f.popoverEl,
      listEl: f.listEl,
      topGroupItems: [f.appsBtn, f.importBtn, f.keyboardBtn],
      hardwareGroupItems: [f.usbBtn, f.btBtn, f.serialBtn],
      separatorEl: f.sep,
    });

    try {
      expect(f.sep.hidden).toBe(false);
      expect(f.triggerBtn.hidden).toBe(false);
      expect(f.triggerBtn.dataset.hasActive).toBe("false");

      // Active keyboard checkbox lights up hasActive
      f.keyboardBtn.setAttribute("aria-checked", "true");
      ctrl.syncVisibility();
      expect(f.triggerBtn.dataset.hasActive).toBe("true");

      // Clearing keyboard + active USB still lights up hasActive
      f.keyboardBtn.setAttribute("aria-checked", "false");
      f.usbBtn.dataset.usbActive = "true";
      ctrl.syncVisibility();
      expect(f.triggerBtn.dataset.hasActive).toBe("true");

      // Hiding all hardware items hides separator
      f.usbBtn.hidden = true;
      f.btBtn.hidden = true;
      f.serialBtn.hidden = true;
      ctrl.syncVisibility();
      expect(f.sep.hidden).toBe(true);
      expect(f.triggerBtn.hidden).toBe(false);
      expect(f.triggerBtn.dataset.hasActive).toBe("false");

      // Open menu, then hide all remaining items -> auto-closes and hides trigger
      ctrl.open({ focus: "first" });
      expect(ctrl.isOpen()).toBe(true);
      f.appsBtn.hidden = true;
      f.importBtn.hidden = true;
      f.keyboardBtn.hidden = true;
      ctrl.syncVisibility();
      expect(ctrl.isOpen()).toBe(false);
      expect(f.triggerBtn.hidden).toBe(true);
    } finally {
      ctrl.dispose();
    }
  });

  it("dismisses on outside pointerdown and outside focusin, and positions fallback anchored below/flipped above trigger", () => {
    const f = createMenuFixture();
    const outsideBtn = document.createElement("button");
    document.body.appendChild(outsideBtn);

    f.triggerBtn.getBoundingClientRect = () =>
      ({
        left: 300,
        right: 330,
        top: 100,
        bottom: 128,
        width: 30,
        height: 28,
        x: 300,
        y: 100,
        toJSON: () => ({}),
      }) as DOMRect;
    f.popoverEl.getBoundingClientRect = () =>
      ({
        left: 0,
        right: 200,
        top: 0,
        bottom: 150,
        width: 200,
        height: 150,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }) as DOMRect;

    const ctrl = attachX11WindowMoreMenu({
      triggerBtn: f.triggerBtn,
      popoverEl: f.popoverEl,
      listEl: f.listEl,
      topGroupItems: [f.appsBtn, f.importBtn, f.keyboardBtn],
      hardwareGroupItems: [f.usbBtn, f.btBtn, f.serialBtn],
      separatorEl: f.sep,
    });

    try {
      ctrl.open({ focus: "first" });
      expect(f.popoverEl.style.left).toBe("130px");
      expect(f.popoverEl.style.top).toBe("132px");

      // Outside pointerdown closes
      outsideBtn.dispatchEvent(
        new MouseEvent("pointerdown", { bubbles: true }),
      );
      expect(ctrl.isOpen()).toBe(false);

      // Reopen near bottom edge -> flips above trigger
      f.triggerBtn.getBoundingClientRect = () =>
        ({
          left: 300,
          right: 330,
          top: 720,
          bottom: 748,
          width: 30,
          height: 28,
          x: 300,
          y: 720,
          toJSON: () => ({}),
        }) as DOMRect;
      ctrl.open({ focus: "first" });
      expect(f.popoverEl.style.top).toBe("566px");

      // Outside focusin closes
      outsideBtn.focus();
      expect(ctrl.isOpen()).toBe(false);
    } finally {
      ctrl.dispose();
    }
  });
});
