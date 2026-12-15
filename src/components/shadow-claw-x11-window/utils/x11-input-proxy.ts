// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 ShadowClaw contributors

export const X11_IME_SENTINEL = " ";

const BACKSPACE_KEYSYM = 0xff08;
const TAB_KEYSYM = 0xff09;
const RETURN_KEYSYM = 0xff0d;
const ESCAPE_KEYSYM = 0xff1b;
const DELETE_KEYSYM = 0xffff;

const MODIFIER_ONLY_KEYSYMS = new Set<number>([
  0xffe1, // Shift_L
  0xffe2, // Shift_R
  0xffe3, // Control_L
  0xffe4, // Control_R
  0xffe5, // Caps_Lock
  0xffe7, // Meta_L
  0xffe8, // Meta_R
  0xffe9, // Alt_L
  0xffea, // Alt_R
  0xffeb, // Super_L
  0xffec, // Super_R
]);

const BROWSER_CTRL_SHORTCUT_KEYS = new Set<string>([
  "a",
  "b",
  "d",
  "e",
  "f",
  "g",
  "h",
  "k",
  "l",
  "n",
  "o",
  "p",
  "r",
  "s",
  "t",
  "u",
  "w",
  "y",
  "z",
  "+",
  "=",
  "-",
  "_",
  "0",
  "tab",
]);

const NON_PREVENTED_FUNCTION_KEYS = new Set<string>(["F12"]);

const INTERCEPTED_FUNCTION_KEYS = new Set<string>([
  "Tab",
  "F1",
  "F3",
  "F5",
  "F6",
  "F7",
  "F10",
  "F11",
]);

export interface X11InputPresenter {
  handleKey(ev: KeyboardEvent, isPress: boolean): boolean;
  injectKeysym(keysym: number, isPress: boolean): boolean;
  injectText(text: string): number;
  releaseAllPressedKeys?: () => number;
}

export interface X11InputProxyOptions {
  presenter: X11InputPresenter;
  captureShortcuts?: boolean;
  getStickyModifierKeysyms?: () => number[];
  consumeOneShotModifiers?: () => void;
  onFocusChange?: (focused: boolean) => void;
  onInputActivity?: () => void;
}

/**
 * Returns `true` when the given `KeyboardEvent` is a browser-reserved shortcut
 * (such as `Ctrl+S`, `Ctrl+P`, `Ctrl+R`, `Tab`, or `F1`) that should be
 * intercepted via `preventDefault()` while an X11 window holds focus.
 *
 * Allows native `Ctrl+V`/`Meta+V` paste and `Ctrl+Shift+I`/`J` / `F12` DevTools.
 */
export function shouldPreventX11BrowserShortcut(
  ev: Pick<
    KeyboardEvent,
    "ctrlKey" | "metaKey" | "altKey" | "shiftKey" | "key" | "code"
  >,
): boolean {
  const key = ev.key ?? "";
  if (NON_PREVENTED_FUNCTION_KEYS.has(key)) {
    return false;
  }
  if (!ev.ctrlKey && !ev.metaKey && !ev.altKey) {
    return INTERCEPTED_FUNCTION_KEYS.has(key);
  }
  if (ev.ctrlKey || ev.metaKey) {
    const lower = key.toLowerCase();
    // Preserve native paste event and browser DevTools toggle shortcuts.
    if (lower === "v" && !ev.altKey) {
      return false;
    }
    if (ev.shiftKey && (lower === "i" || lower === "j")) {
      return false;
    }
    if (BROWSER_CTRL_SHORTCUT_KEYS.has(lower)) {
      return true;
    }
  }
  if (
    ev.altKey &&
    (key === "ArrowLeft" || key === "ArrowRight" || key === "Home")
  ) {
    return true;
  }
  return false;
}

/**
 * Hidden `16px` `<textarea>` sentinel proxy bridging physical desktop
 * keyboards, mobile OSKs (Android Gboard / iOS Safari), and CJK/dead-key IME
 * compositions into `RootlessX11Presenter`.
 */
export class X11InputProxy {
  readonly element: HTMLTextAreaElement;
  private readonly presenter: X11InputPresenter;
  private captureShortcuts: boolean;
  private getStickyModifierKeysyms: () => number[];
  private consumeOneShotModifiers: () => void;
  private readonly onFocusChange?: (focused: boolean) => void;
  private readonly onInputActivity?: () => void;

  private composing = false;
  private suppressNextInput = false;
  private disposed = false;

  private readonly onKeyDown = (ev: KeyboardEvent) => this.handleKeyDown(ev);
  private readonly onKeyUp = (ev: KeyboardEvent) => this.handleKeyUp(ev);
  private readonly onCompositionStart = () => {
    this.composing = true;
    this.suppressNextInput = false;
    this.onInputActivity?.();
  };
  private readonly onCompositionEnd = (ev: CompositionEvent) =>
    this.handleCompositionEnd(ev);
  private readonly onBeforeInput = (ev: InputEvent) =>
    this.handleBeforeInput(ev);
  private readonly onInput = () => this.handleInput();
  private readonly onPaste = (ev: ClipboardEvent) => this.handlePaste(ev);
  private readonly onFocus = () => {
    this.resetSentinel();
    this.onFocusChange?.(true);
  };
  private readonly onBlur = () => {
    this.composing = false;
    this.suppressNextInput = false;
    this.presenter.releaseAllPressedKeys?.();
    this.onFocusChange?.(false);
  };

  constructor(options: X11InputProxyOptions) {
    this.presenter = options.presenter;
    this.captureShortcuts = options.captureShortcuts ?? true;
    this.getStickyModifierKeysyms =
      options.getStickyModifierKeysyms ?? (() => []);
    this.consumeOneShotModifiers =
      options.consumeOneShotModifiers ?? (() => {});
    this.onFocusChange = options.onFocusChange;
    this.onInputActivity = options.onInputActivity;

    const textarea = document.createElement("textarea");
    textarea.className = "x11-ime-proxy";
    textarea.setAttribute("aria-label", "X11 keyboard input");
    textarea.setAttribute("autocapitalize", "off");
    textarea.setAttribute("autocomplete", "off");
    textarea.setAttribute("autocorrect", "off");
    textarea.setAttribute("enterkeyhint", "enter");
    textarea.spellcheck = false;
    textarea.tabIndex = -1;
    // Enforce >=16px font-size inline as well so iOS Safari never auto-zooms.
    textarea.style.fontSize = "16px";
    this.element = textarea;
    this.resetSentinel();

    textarea.addEventListener("keydown", this.onKeyDown);
    textarea.addEventListener("keyup", this.onKeyUp);
    textarea.addEventListener("compositionstart", this.onCompositionStart);
    textarea.addEventListener("compositionend", this.onCompositionEnd);
    textarea.addEventListener(
      "beforeinput",
      this.onBeforeInput as EventListener,
    );
    textarea.addEventListener("input", this.onInput);
    textarea.addEventListener("paste", this.onPaste as EventListener);
    textarea.addEventListener("focus", this.onFocus);
    textarea.addEventListener("blur", this.onBlur);
  }

  setCaptureShortcuts(enabled: boolean): void {
    this.captureShortcuts = enabled;
  }

  setModifierHooks(
    getStickyModifierKeysyms: () => number[],
    consumeOneShotModifiers: () => void,
  ): void {
    this.getStickyModifierKeysyms = getStickyModifierKeysyms;
    this.consumeOneShotModifiers = consumeOneShotModifiers;
  }

  isFocused(): boolean {
    return (
      !this.disposed &&
      typeof document !== "undefined" &&
      document.activeElement === this.element
    );
  }

  focus(): void {
    if (this.disposed) return;
    this.resetSentinel();
    this.element.focus({ preventScroll: true });
  }

  blur(): void {
    if (this.disposed) return;
    this.element.blur();
  }

  resetSentinel(): void {
    if (this.element.value !== X11_IME_SENTINEL) {
      this.element.value = X11_IME_SENTINEL;
    }
    try {
      this.element.setSelectionRange(
        X11_IME_SENTINEL.length,
        X11_IME_SENTINEL.length,
      );
    } catch {
      /* ignore selection range failures before mount */
    }
  }

  private withStickyModifiers(
    fn: () => boolean,
    skipModifiers = false,
  ): boolean {
    const mods = skipModifiers ? [] : this.getStickyModifierKeysyms();
    const pressed: number[] = [];
    for (const sym of mods) {
      if (this.presenter.injectKeysym(sym, true)) {
        pressed.push(sym);
      }
    }
    const ok = fn();
    for (let i = pressed.length - 1; i >= 0; i--) {
      this.presenter.injectKeysym(pressed[i]!, false);
    }
    if (pressed.length > 0 && ok) {
      this.consumeOneShotModifiers();
    }
    return ok;
  }

  private injectSingleKeysymWithModifiers(keysym: number): boolean {
    return this.withStickyModifiers(() => {
      const ok = this.presenter.injectKeysym(keysym, true);
      if (ok) {
        this.presenter.injectKeysym(keysym, false);
      }
      return ok;
    });
  }

  private injectTextWithModifiers(text: string): number {
    if (!text) return 0;
    let count = 0;
    this.withStickyModifiers(() => {
      count = this.presenter.injectText(text);
      return count > 0;
    });
    return count;
  }

  private handleKeyDown(ev: KeyboardEvent): void {
    if (this.disposed) return;
    this.onInputActivity?.();

    // Ignore Android/IME synthetic 229 Process events; let composition/input handle them.
    if (
      ev.isComposing ||
      ev.keyCode === 229 ||
      ev.key === "Process" ||
      ev.key === "Unidentified"
    ) {
      return;
    }

    if (this.captureShortcuts && shouldPreventX11BrowserShortcut(ev)) {
      ev.preventDefault();
    }

    // Leave Ctrl+V / Meta+V unconsumed on keydown so native `paste` fires cleanly
    // with clipboardData for text paste, unless no clipboard listener path is needed.
    if (
      (ev.ctrlKey || ev.metaKey) &&
      ev.key.toLowerCase() === "v" &&
      !ev.altKey
    ) {
      return;
    }

    const sticky = this.getStickyModifierKeysyms();
    const pressedSticky: number[] = [];
    if (sticky.length > 0 && !isModifierKeyEvent(ev)) {
      for (const sym of sticky) {
        if (this.presenter.injectKeysym(sym, true)) {
          pressedSticky.push(sym);
        }
      }
    }

    const handled = this.presenter.handleKey(ev, true);

    for (let i = pressedSticky.length - 1; i >= 0; i--) {
      this.presenter.injectKeysym(pressedSticky[i]!, false);
    }
    if (pressedSticky.length > 0 && handled) {
      this.consumeOneShotModifiers();
    }

    if (handled) {
      ev.preventDefault();
      this.suppressNextInput = true;
      this.resetSentinel();
    }
  }

  private handleKeyUp(ev: KeyboardEvent): void {
    if (this.disposed) return;
    if (
      ev.isComposing ||
      ev.keyCode === 229 ||
      ev.key === "Process" ||
      ev.key === "Unidentified"
    ) {
      return;
    }
    this.presenter.handleKey(ev, false);
  }

  private handleCompositionEnd(ev: CompositionEvent): void {
    if (this.disposed) return;
    this.composing = false;
    this.onInputActivity?.();
    const data = ev.data ?? "";
    if (data.length > 0) {
      this.injectTextWithModifiers(data);
    }
    this.suppressNextInput = true;
    this.resetSentinel();
  }

  private handleBeforeInput(ev: InputEvent): void {
    if (this.disposed || this.composing) return;
    this.onInputActivity?.();

    const type = ev.inputType;
    if (type === "insertText" || type === "insertReplacementText") {
      if (typeof ev.data === "string" && ev.data.length > 0) {
        ev.preventDefault();
        this.injectTextWithModifiers(ev.data);
        this.suppressNextInput = true;
        this.resetSentinel();
      }
      return;
    }

    if (type === "insertLineBreak" || type === "insertParagraph") {
      ev.preventDefault();
      this.injectSingleKeysymWithModifiers(RETURN_KEYSYM);
      this.suppressNextInput = true;
      this.resetSentinel();
      return;
    }

    if (type === "deleteContentBackward") {
      ev.preventDefault();
      this.injectSingleKeysymWithModifiers(BACKSPACE_KEYSYM);
      this.suppressNextInput = true;
      this.resetSentinel();
      return;
    }

    if (type === "deleteContentForward") {
      ev.preventDefault();
      this.injectSingleKeysymWithModifiers(DELETE_KEYSYM);
      this.suppressNextInput = true;
      this.resetSentinel();
    }
  }

  private handleInput(): void {
    if (this.disposed || this.composing) return;
    this.onInputActivity?.();

    const val = this.element.value;
    if (this.suppressNextInput) {
      this.suppressNextInput = false;
      this.resetSentinel();
      return;
    }

    if (val.length === 0) {
      this.injectSingleKeysymWithModifiers(BACKSPACE_KEYSYM);
      this.resetSentinel();
      return;
    }

    if (val !== X11_IME_SENTINEL) {
      let added = val;
      if (val.startsWith(X11_IME_SENTINEL)) {
        added = val.slice(X11_IME_SENTINEL.length);
      } else if (val.endsWith(X11_IME_SENTINEL)) {
        added = val.slice(0, val.length - X11_IME_SENTINEL.length);
      }
      if (added.length > 0) {
        this.injectTextWithModifiers(added);
      }
    }
    this.resetSentinel();
  }

  private handlePaste(ev: ClipboardEvent): void {
    if (this.disposed) return;
    ev.preventDefault();
    this.onInputActivity?.();
    const text = ev.clipboardData?.getData("text/plain") ?? "";
    if (text.length > 0) {
      this.injectTextWithModifiers(text);
    } else {
      // Fall back to sending synthetic Ctrl+V inside the X11 app when clipboard
      // data wasn't exposed on the event (e.g. internal X11 selection copy/paste).
      this.withStickyModifiers(() => {
        const ctrlOk = this.presenter.injectKeysym(0xffe3, true);
        const vOk = this.presenter.injectKeysym(0x76, true);
        if (vOk) this.presenter.injectKeysym(0x76, false);
        if (ctrlOk) this.presenter.injectKeysym(0xffe3, false);
        return Boolean(vOk);
      }, true);
    }
    this.suppressNextInput = true;
    this.resetSentinel();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.element.removeEventListener("keydown", this.onKeyDown);
    this.element.removeEventListener("keyup", this.onKeyUp);
    this.element.removeEventListener(
      "compositionstart",
      this.onCompositionStart,
    );
    this.element.removeEventListener("compositionend", this.onCompositionEnd);
    this.element.removeEventListener(
      "beforeinput",
      this.onBeforeInput as EventListener,
    );
    this.element.removeEventListener("input", this.onInput);
    this.element.removeEventListener("paste", this.onPaste as EventListener);
    this.element.removeEventListener("focus", this.onFocus);
    this.element.removeEventListener("blur", this.onBlur);
    this.element.remove();
  }
}

export function isModifierKeyEvent(ev: Pick<KeyboardEvent, "key">): boolean {
  return (
    ev.key === "Shift" ||
    ev.key === "Control" ||
    ev.key === "Alt" ||
    ev.key === "Meta" ||
    ev.key === "Super" ||
    ev.key === "CapsLock"
  );
}

export {
  BACKSPACE_KEYSYM,
  DELETE_KEYSYM,
  ESCAPE_KEYSYM,
  MODIFIER_ONLY_KEYSYMS,
  RETURN_KEYSYM,
  TAB_KEYSYM,
};
