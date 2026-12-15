import { jest } from "@jest/globals";
import { createRequire } from "node:module";
import { X11OnScreenKeyboard } from "./x11-osk.js";
import { EN_X11_OSK_LAYOUT, registerX11OskLayout } from "./x11-osk-layouts.js";
import { RootlessX11Presenter } from "./rootless-x11-presenter.js";
import {
  BACKSPACE_KEYSYM,
  ESCAPE_KEYSYM,
  RETURN_KEYSYM,
  type X11InputPresenter,
} from "./x11-input-proxy.js";
import { CONTROL_LEFT_KEYSYM, SHIFT_LEFT_KEYSYM } from "./x11-key-spec.js";

const require = createRequire(import.meta.url);
const { XServer } = require("x11/lib/xserver");

function makeFakePresenter(): jest.Mocked<Required<X11InputPresenter>> {
  return {
    handleKey: jest.fn(() => true),
    injectKeysym: jest.fn(() => true),
    injectText: jest.fn((t: string) => t.length),
    releaseAllPressedKeys: jest.fn(() => 0),
  };
}

function pointerTap(el: Element): void {
  el.dispatchEvent(
    new Event("pointerdown", { bubbles: true, cancelable: true }),
  );
  el.dispatchEvent(new Event("pointerup", { bubbles: true }));
}

describe("X11OnScreenKeyboard", () => {
  it("renders ARIA toolbar + hidden 3-layer built-in OSK and switches layers cleanly", () => {
    const presenter = makeFakePresenter();
    const announcements: string[] = [];
    const osk = new X11OnScreenKeyboard({
      presenter,
      onAnnounce: (msg) => announcements.push(msg),
    });

    expect(osk.toolbarEl.getAttribute("role")).toBe("toolbar");
    expect(osk.toolbarEl.hidden).toBe(true);
    expect(osk.oskEl.getAttribute("role")).toBe("group");
    expect(osk.oskEl.hidden).toBe(true);
    expect(osk.getLayer()).toBe("abc");

    osk.setToolbarVisible(true);
    expect(osk.toolbarEl.hidden).toBe(false);

    osk.setBuiltInKeyboardVisible(true);
    expect(osk.oskEl.hidden).toBe(false);
    expect(osk.oskEl.dataset.layer).toBe("abc");

    // Switch to symbols layer
    const symBtn = osk.oskEl.querySelector('[data-target-layer="sym"]')!;
    pointerTap(symBtn);
    expect(osk.getLayer()).toBe("sym");
    expect(osk.oskEl.querySelector('[data-osk-char="@"]')).not.toBeNull();

    // Switch to nav layer (F1..F12, Copy, Home, etc.)
    const abcBtn = osk.oskEl.querySelector('[data-target-layer="abc"]')!;
    pointerTap(abcBtn);
    const navBtn = osk.oskEl.querySelector('[data-target-layer="nav"]')!;
    pointerTap(navBtn);
    expect(osk.getLayer()).toBe("nav");
    expect(osk.oskEl.querySelector('[data-osk-key="F12"]')).not.toBeNull();
    expect(announcements.length).toBeGreaterThan(0);

    osk.dispose();
  });

  it("supports sticky once vs locked modifiers and combines them with keys while keeping focus", () => {
    const presenter = makeFakePresenter();
    const osk = new X11OnScreenKeyboard({ presenter });
    osk.setToolbarVisible(true);
    osk.setBuiltInKeyboardVisible(true);

    const ctrlBtn = osk.toolbarEl.querySelector('[data-modifier="ctrl"]')!;
    // Tap 1: off -> once
    pointerTap(ctrlBtn);
    expect(osk.getModifierState("ctrl")).toBe("once");
    expect(ctrlBtn.getAttribute("aria-pressed")).toBe("true");
    expect(osk.getActiveModifierKeysyms()).toEqual([CONTROL_LEFT_KEYSYM]);

    // Tap 'c' key on ABC layer -> sends Ctrl+c and clears one-shot Ctrl
    const cBtn = osk.oskEl.querySelector('[data-osk-char="c"]')!;
    const pd = new Event("pointerdown", { bubbles: true, cancelable: true });
    cBtn.dispatchEvent(pd);
    cBtn.dispatchEvent(new Event("pointerup", { bubbles: true }));
    expect(pd.defaultPrevented).toBe(true);

    expect(presenter.injectKeysym).toHaveBeenCalledWith(
      CONTROL_LEFT_KEYSYM,
      true,
    );
    expect(presenter.injectKeysym).toHaveBeenCalledWith(
      "c".charCodeAt(0),
      true,
    );
    expect(presenter.injectKeysym).toHaveBeenCalledWith(
      "c".charCodeAt(0),
      false,
    );
    expect(presenter.injectKeysym).toHaveBeenCalledWith(
      CONTROL_LEFT_KEYSYM,
      false,
    );
    expect(osk.getModifierState("ctrl")).toBe("off");

    // Tap Shift twice -> locked (stays active across multiple taps)
    const shiftBtn = osk.toolbarEl.querySelector('[data-modifier="shift"]')!;
    pointerTap(shiftBtn);
    expect(osk.getModifierState("shift")).toBe("once");
    pointerTap(shiftBtn);
    expect(osk.getModifierState("shift")).toBe("locked");
    expect(osk.oskEl.querySelector('[data-osk-char="a"]')?.textContent).toBe(
      "A",
    );

    pointerTap(osk.oskEl.querySelector('[data-osk-char="a"]')!);
    expect(osk.getModifierState("shift")).toBe("locked");
    expect(presenter.injectKeysym).toHaveBeenCalledWith(
      SHIFT_LEFT_KEYSYM,
      true,
    );
    expect(presenter.injectKeysym).toHaveBeenCalledWith(
      "A".charCodeAt(0),
      true,
    );

    // Tap 3 clears lock
    pointerTap(shiftBtn);
    expect(osk.getModifierState("shift")).toBe("off");
    expect(osk.oskEl.querySelector('[data-osk-char="a"]')?.textContent).toBe(
      "a",
    );

    osk.dispose();
  });

  it("handles Esc, Undo, Paste, Enter, Done, and hold-to-repeat Backspace", async () => {
    jest.useFakeTimers();
    try {
      const presenter = makeFakePresenter();
      const onDone = jest.fn();
      const onPasteRequest = jest.fn(async () => "from-clipboard");
      const osk = new X11OnScreenKeyboard({
        presenter,
        onDone,
        onPasteRequest,
      });
      osk.setToolbarVisible(true);
      osk.setBuiltInKeyboardVisible(true);

      // Escape
      const escBtn = osk.toolbarEl.querySelector('[aria-label="Escape"]')!;
      pointerTap(escBtn);
      expect(presenter.injectKeysym).toHaveBeenCalledWith(ESCAPE_KEYSYM, true);
      expect(presenter.injectKeysym).toHaveBeenCalledWith(ESCAPE_KEYSYM, false);

      // Undo -> Ctrl+z
      presenter.injectKeysym.mockClear();
      const undoBtn = osk.toolbarEl.querySelector('[data-combo="Ctrl+z"]')!;
      pointerTap(undoBtn);
      expect(presenter.injectKeysym).toHaveBeenCalledWith(
        CONTROL_LEFT_KEYSYM,
        true,
      );
      expect(presenter.injectKeysym).toHaveBeenCalledWith(
        "z".charCodeAt(0),
        true,
      );

      // Paste -> injects clipboard text
      const pasteBtn = osk.toolbarEl.querySelector(
        '[data-key-action="paste"]',
      )!;
      pointerTap(pasteBtn);
      await jest.advanceTimersByTimeAsync(0);
      expect(onPasteRequest).toHaveBeenCalledTimes(1);
      expect(presenter.injectText).toHaveBeenCalledWith("from-clipboard");

      // Hold-to-repeat Backspace
      presenter.injectKeysym.mockClear();
      const bsBtn = osk.oskEl.querySelector('[data-osk-action="backspace"]')!;
      bsBtn.dispatchEvent(
        new Event("pointerdown", { bubbles: true, cancelable: true }),
      );
      expect(presenter.injectKeysym).toHaveBeenCalledWith(
        BACKSPACE_KEYSYM,
        true,
      );
      await jest.advanceTimersByTimeAsync(600);
      bsBtn.dispatchEvent(new Event("pointerup", { bubbles: true }));
      const bsPressCount = presenter.injectKeysym.mock.calls.filter(
        ([sym, press]) => sym === BACKSPACE_KEYSYM && press === true,
      ).length;
      expect(bsPressCount).toBeGreaterThanOrEqual(3);

      // Enter & Done
      const enterBtn = osk.oskEl.querySelector('[data-osk-action="enter"]')!;
      pointerTap(enterBtn);
      expect(presenter.injectKeysym).toHaveBeenCalledWith(RETURN_KEYSYM, true);

      const doneBtn = osk.toolbarEl.querySelector('[data-key-action="done"]')!;
      pointerTap(doneBtn);
      expect(onDone).toHaveBeenCalledTimes(1);

      osk.dispose();
    } finally {
      jest.useRealTimers();
    }
  });

  it("navigates special & special2 layers, handles regional shiftable accents without corrupting explicit symbols, and sends terminal controls", () => {
    const presenter = makeFakePresenter();
    const announcements: string[] = [];
    const osk = new X11OnScreenKeyboard({
      presenter,
      onAnnounce: (msg) => announcements.push(msg),
    });
    osk.setToolbarVisible(true);
    osk.setBuiltInKeyboardVisible(true);

    // abc -> special ("£€") -> special2 ("More") -> nav -> abc
    pointerTap(osk.oskEl.querySelector('[data-target-layer="special"]')!);
    expect(osk.getLayer()).toBe("special");
    expect(osk.oskEl.querySelector('[data-osk-char="£"]')).not.toBeNull();
    expect(osk.oskEl.querySelector('[data-osk-char="€"]')).not.toBeNull();
    expect(osk.oskEl.querySelector('[data-osk-char="ā"]')).not.toBeNull();

    // Tap sticky Shift twice (locked) -> regional accents flip to uppercase Ā / É
    const shiftBtn = osk.toolbarEl.querySelector('[data-modifier="shift"]')!;
    pointerTap(shiftBtn);
    pointerTap(shiftBtn);
    expect(osk.getModifierState("shift")).toBe("locked");
    expect(osk.oskEl.querySelector('[data-osk-char="ā"]')?.textContent).toBe(
      "Ā",
    );
    expect(osk.oskEl.querySelector('[data-osk-char="é"]')?.textContent).toBe(
      "É",
    );

    // Tapping explicit symbol `[` while Shift is locked must NOT emit Shift
    presenter.injectKeysym.mockClear();
    pointerTap(osk.oskEl.querySelector('[data-osk-char="["]')!);
    expect(presenter.injectKeysym).not.toHaveBeenCalledWith(
      SHIFT_LEFT_KEYSYM,
      true,
    );
    expect(presenter.injectKeysym).toHaveBeenCalledWith(
      "[".charCodeAt(0),
      true,
    );

    // Explicit `Ctrl` + `[` combines properly without leaking locked Shift
    const ctrlBtn = osk.toolbarEl.querySelector('[data-modifier="ctrl"]')!;
    pointerTap(ctrlBtn);
    presenter.injectKeysym.mockClear();
    pointerTap(osk.oskEl.querySelector('[data-osk-char="["]')!);
    expect(presenter.injectKeysym).toHaveBeenCalledWith(
      CONTROL_LEFT_KEYSYM,
      true,
    );
    expect(presenter.injectKeysym).toHaveBeenCalledWith(
      "[".charCodeAt(0),
      true,
    );
    expect(presenter.injectKeysym).not.toHaveBeenCalledWith(
      SHIFT_LEFT_KEYSYM,
      true,
    );

    // Clear Shift lock, switch to special2 ("More"), verify extended accents & typography
    pointerTap(shiftBtn);
    expect(osk.getModifierState("shift")).toBe("off");
    pointerTap(osk.oskEl.querySelector('[data-target-layer="special2"]')!);
    expect(osk.getLayer()).toBe("special2");
    expect(osk.oskEl.querySelector('[data-osk-char="ê"]')).not.toBeNull();
    expect(osk.oskEl.querySelector('[data-osk-char="œ"]')).not.toBeNull();
    expect(osk.oskEl.querySelector('[data-osk-char="…"]')).not.toBeNull();

    // Back -> special -> abc -> nav -> check terminal control combos (^C, ^D, ^L, ^Z)
    pointerTap(osk.oskEl.querySelector('[data-target-layer="special"]')!);
    expect(osk.getLayer()).toBe("special");
    pointerTap(osk.oskEl.querySelector('[data-target-layer="abc"]')!);
    pointerTap(osk.oskEl.querySelector('[data-target-layer="nav"]')!);
    expect(osk.getLayer()).toBe("nav");

    const scrollableRow = osk.oskEl.querySelector(".x11-osk__row--scrollable");
    expect(scrollableRow).not.toBeNull();

    presenter.injectKeysym.mockClear();
    pointerTap(osk.oskEl.querySelector('[data-osk-combo="Ctrl+l"]')!);
    expect(presenter.injectKeysym).toHaveBeenCalledWith(
      CONTROL_LEFT_KEYSYM,
      true,
    );
    expect(presenter.injectKeysym).toHaveBeenCalledWith(
      "l".charCodeAt(0),
      true,
    );
    expect(announcements).toContain("Special keys layer");
    expect(announcements).toContain("Extended special keys layer");

    osk.dispose();
  });

  it("injects regional Unicode chars (£, €, ā, Ā, —) through real RootlessX11Presenter and supports extensible locale layouts", () => {
    const server = new XServer({ width: 640, height: 480 });
    const presenter = new RootlessX11Presenter(server, {
      onWindowOpen: jest.fn(),
      onWindowUpdate: jest.fn(),
      onWindowClose: jest.fn(),
      getCanvasContext: () => null,
    });

    const osk = new X11OnScreenKeyboard({
      presenter,
      layout: "en-NZ",
    });
    expect(osk.getLayout().id).toBe("en");
    osk.setBuiltInKeyboardVisible(true);

    pointerTap(osk.oskEl.querySelector('[data-target-layer="special"]')!);
    pointerTap(osk.oskEl.querySelector('[data-osk-char="£"]')!);
    pointerTap(osk.oskEl.querySelector('[data-osk-char="€"]')!);
    pointerTap(osk.oskEl.querySelector('[data-osk-char="—"]')!);
    pointerTap(osk.oskEl.querySelector('[data-osk-char="ā"]')!);

    // Shift + ā -> Ā
    pointerTap(osk.toolbarEl.querySelector('[data-modifier="shift"]')!);
    pointerTap(osk.oskEl.querySelector('[data-osk-char="ā"]')!);

    // Dynamic scratch slots 200+ in server.keymap should now contain Unicode keysyms for €, —, ā, Ā
    const mappedSyms = new Set<number>();
    for (let kc = 200; kc <= 250; kc++) {
      const s = server.keymap.syms[kc]?.[0];
      if (s) mappedSyms.add(s);
    }
    expect(mappedSyms.has(0x010020ac)).toBe(true); // €
    expect(mappedSyms.has(0x01002014)).toBe(true); // —
    expect(mappedSyms.has(0x01000101)).toBe(true); // ā
    expect(mappedSyms.has(0x01000100)).toBe(true); // Ā

    // Custom layout registration & live switch
    registerX11OskLayout({
      ...EN_X11_OSK_LAYOUT,
      id: "de-custom",
      label: "German (Custom)",
      locale: "de",
    });
    osk.setLayout("de-custom");
    expect(osk.getLayout().id).toBe("de-custom");
    expect(osk.oskEl.dataset.layout).toBe("de-custom");

    // Unknown locale degrades gracefully to English
    osk.setLayout("zz-UNKNOWN");
    expect(osk.getLayout().id).toBe("en");

    osk.dispose();
    presenter.dispose();
  });

  it("invokes onBeforeKeyInject prior to key, keysym, combo, and paste injection", async () => {
    const order: string[] = [];
    const presenter = {
      handleKey: jest.fn(() => true),
      injectKeysym: jest.fn(() => {
        order.push("keysym");
        return true;
      }),
      injectText: jest.fn(() => {
        order.push("text");
        return 1;
      }),
      injectKeyCombo: jest.fn(() => true),
    };

    const osk = new X11OnScreenKeyboard({
      presenter,
      onBeforeKeyInject: () => order.push("before"),
      onPasteRequest: async () => "hi",
    });
    osk.setBuiltInKeyboardVisible(true);

    pointerTap(osk.oskEl.querySelector('[data-osk-char="a"]')!);
    expect(order[0]).toBe("before");
    expect(order[1]).toBe("keysym");

    order.length = 0;
    pointerTap(osk.toolbarEl.querySelector('[data-key-label="Escape"]')!);
    expect(order[0]).toBe("before");
    expect(order[1]).toBe("keysym");

    order.length = 0;
    pointerTap(osk.toolbarEl.querySelector('[data-key-action="combo"]')!);
    expect(order[0]).toBe("before");
    expect(order[1]).toBe("keysym");

    order.length = 0;
    pointerTap(osk.toolbarEl.querySelector('[data-key-action="paste"]')!);
    await new Promise((r) => setTimeout(r, 10));
    expect(order[0]).toBe("before");
    expect(order[1]).toBe("text");

    osk.dispose();
  });
});
