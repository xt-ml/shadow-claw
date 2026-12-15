import { jest } from "@jest/globals";
import {
  BACKSPACE_KEYSYM,
  DELETE_KEYSYM,
  RETURN_KEYSYM,
  X11_IME_SENTINEL,
  X11InputProxy,
  shouldPreventX11BrowserShortcut,
  type X11InputPresenter,
} from "./x11-input-proxy.js";

function makeFakePresenter(): jest.Mocked<Required<X11InputPresenter>> {
  return {
    handleKey: jest.fn(() => true),
    injectKeysym: jest.fn(() => true),
    injectText: jest.fn((t: string) => t.length),
    releaseAllPressedKeys: jest.fn(() => 0),
  };
}

describe("shouldPreventX11BrowserShortcut", () => {
  it("intercepts common browser shortcuts while preserving Ctrl+V paste and DevTools shortcuts", () => {
    expect(
      shouldPreventX11BrowserShortcut({
        ctrlKey: true,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        key: "s",
        code: "KeyS",
      }),
    ).toBe(true);

    expect(
      shouldPreventX11BrowserShortcut({
        ctrlKey: false,
        metaKey: true,
        altKey: false,
        shiftKey: false,
        key: "r",
        code: "KeyR",
      }),
    ).toBe(true);

    expect(
      shouldPreventX11BrowserShortcut({
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        key: "Tab",
        code: "Tab",
      }),
    ).toBe(true);

    // Native Ctrl+V / Meta+V must remain unprevented so paste fires cleanly
    expect(
      shouldPreventX11BrowserShortcut({
        ctrlKey: true,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        key: "v",
        code: "KeyV",
      }),
    ).toBe(false);

    // DevTools Ctrl+Shift+I & F12 stay unprevented
    expect(
      shouldPreventX11BrowserShortcut({
        ctrlKey: true,
        metaKey: false,
        altKey: false,
        shiftKey: true,
        key: "I",
        code: "KeyI",
      }),
    ).toBe(false);

    expect(
      shouldPreventX11BrowserShortcut({
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        key: "F12",
        code: "F12",
      }),
    ).toBe(false);
  });
});

describe("X11InputProxy", () => {
  it("creates an accessible 16px textarea with sentinel text", () => {
    const presenter = makeFakePresenter();
    const proxy = new X11InputProxy({ presenter });
    document.body.appendChild(proxy.element);

    expect(proxy.element.tagName).toBe("TEXTAREA");
    expect(proxy.element.style.fontSize).toBe("16px");
    expect(proxy.element.value).toBe(X11_IME_SENTINEL);
    expect(proxy.element.getAttribute("autocapitalize")).toBe("off");
    expect(proxy.element.spellcheck).toBe(false);

    proxy.dispose();
  });

  it("handles physical keydown/keyup, sticky modifiers, and skips input double-typing", () => {
    const presenter = makeFakePresenter();
    let mods = [0xffe3]; // sticky Ctrl
    const consumeOnce = jest.fn(() => {
      mods = [];
    });
    const proxy = new X11InputProxy({
      presenter,
      getStickyModifierKeysyms: () => mods,
      consumeOneShotModifiers: consumeOnce,
    });
    document.body.appendChild(proxy.element);

    const kd = new KeyboardEvent("keydown", {
      key: "c",
      code: "KeyC",
      cancelable: true,
    });
    proxy.element.dispatchEvent(kd);

    expect(kd.defaultPrevented).toBe(true);
    expect(presenter.injectKeysym).toHaveBeenNthCalledWith(1, 0xffe3, true);
    expect(presenter.handleKey).toHaveBeenCalledWith(kd, true);
    expect(presenter.injectKeysym).toHaveBeenNthCalledWith(2, 0xffe3, false);
    expect(consumeOnce).toHaveBeenCalledTimes(1);

    // Follow-up synthetic `input` event must be suppressed and sentinel restored
    proxy.element.value = " c";
    proxy.element.dispatchEvent(new Event("input"));
    expect(presenter.injectText).not.toHaveBeenCalled();
    expect(proxy.element.value).toBe(X11_IME_SENTINEL);

    const ku = new KeyboardEvent("keyup", { key: "c", code: "KeyC" });
    proxy.element.dispatchEvent(ku);
    expect(presenter.handleKey).toHaveBeenCalledWith(ku, false);

    proxy.dispose();
  });

  it("defers IME keyCode 229 and injects composed text on compositionend", () => {
    const presenter = makeFakePresenter();
    const proxy = new X11InputProxy({ presenter });
    document.body.appendChild(proxy.element);

    const k229 = new KeyboardEvent("keydown", {
      key: "Process",
      keyCode: 229,
      cancelable: true,
    });
    proxy.element.dispatchEvent(k229);
    expect(presenter.handleKey).not.toHaveBeenCalled();

    proxy.element.dispatchEvent(new Event("compositionstart"));
    proxy.element.value = " 漢字";
    proxy.element.dispatchEvent(new Event("input"));
    expect(presenter.injectText).not.toHaveBeenCalled();

    const compEnd = new Event("compositionend") as CompositionEvent & {
      data?: string;
    };
    Object.defineProperty(compEnd, "data", { value: "漢字" });
    proxy.element.dispatchEvent(compEnd);

    expect(presenter.injectText).toHaveBeenCalledWith("漢字");
    expect(proxy.element.value).toBe(X11_IME_SENTINEL);

    proxy.dispose();
  });

  it("handles beforeinput insertText, insertLineBreak, deleteContentBackward, and deleteContentForward", () => {
    const presenter = makeFakePresenter();
    const proxy = new X11InputProxy({ presenter });
    document.body.appendChild(proxy.element);

    const mkBeforeInput = (inputType: string, data: string | null = null) => {
      const ev = new Event("beforeinput", { cancelable: true }) as any;
      ev.inputType = inputType;
      ev.data = data;
      return ev as InputEvent;
    };

    const insertEv = mkBeforeInput("insertText", "é€");
    proxy.element.dispatchEvent(insertEv);
    expect(insertEv.defaultPrevented).toBe(true);
    expect(presenter.injectText).toHaveBeenCalledWith("é€");

    proxy.element.dispatchEvent(mkBeforeInput("insertLineBreak"));
    expect(presenter.injectKeysym).toHaveBeenCalledWith(RETURN_KEYSYM, true);
    expect(presenter.injectKeysym).toHaveBeenCalledWith(RETURN_KEYSYM, false);

    proxy.element.dispatchEvent(mkBeforeInput("deleteContentBackward"));
    expect(presenter.injectKeysym).toHaveBeenCalledWith(BACKSPACE_KEYSYM, true);
    expect(presenter.injectKeysym).toHaveBeenCalledWith(
      BACKSPACE_KEYSYM,
      false,
    );

    proxy.element.dispatchEvent(mkBeforeInput("deleteContentForward"));
    expect(presenter.injectKeysym).toHaveBeenCalledWith(DELETE_KEYSYM, true);
    expect(presenter.injectKeysym).toHaveBeenCalledWith(DELETE_KEYSYM, false);

    proxy.dispose();
  });

  it("handles Android Gboard input-diff fallback when beforeinput is absent (typing and backspace)", () => {
    const presenter = makeFakePresenter();
    const proxy = new X11InputProxy({ presenter });
    document.body.appendChild(proxy.element);

    // Simulate OSK swipe/typing directly mutating value without beforeinput
    proxy.element.value = " hello";
    proxy.element.dispatchEvent(new Event("input"));
    expect(presenter.injectText).toHaveBeenCalledWith("hello");
    expect(proxy.element.value).toBe(X11_IME_SENTINEL);

    // Simulate OSK backspace deleting the sentinel character
    proxy.element.value = "";
    proxy.element.dispatchEvent(new Event("input"));
    expect(presenter.injectKeysym).toHaveBeenCalledWith(BACKSPACE_KEYSYM, true);
    expect(presenter.injectKeysym).toHaveBeenCalledWith(
      BACKSPACE_KEYSYM,
      false,
    );
    expect(proxy.element.value).toBe(X11_IME_SENTINEL);

    proxy.dispose();
  });

  it("injects clipboard text on paste and releases stuck keys on blur", () => {
    const presenter = makeFakePresenter();
    const onFocusChange = jest.fn();
    const proxy = new X11InputProxy({ presenter, onFocusChange });
    document.body.appendChild(proxy.element);

    const pasteEv = new Event("paste", { cancelable: true }) as any;
    pasteEv.clipboardData = {
      getData: (type: string) => (type === "text/plain" ? "pasted π" : ""),
    };
    proxy.element.dispatchEvent(pasteEv);
    expect(pasteEv.defaultPrevented).toBe(true);
    expect(presenter.injectText).toHaveBeenCalledWith("pasted π");

    proxy.element.dispatchEvent(new Event("focus"));
    expect(onFocusChange).toHaveBeenCalledWith(true);

    proxy.element.dispatchEvent(new Event("blur"));
    expect(presenter.releaseAllPressedKeys).toHaveBeenCalledTimes(1);
    expect(onFocusChange).toHaveBeenCalledWith(false);

    proxy.dispose();
  });
});
