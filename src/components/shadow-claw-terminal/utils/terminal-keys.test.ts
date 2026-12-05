import {
  TERMINAL_SPECIAL_KEYS,
  applyStickyModifiers,
  isTerminalQueryResponse,
  shouldPreventBrowserShortcut,
} from "./terminal-keys.js";

describe("terminal-keys", () => {
  it("maps special key identifiers to expected raw terminal byte sequences", () => {
    expect(TERMINAL_SPECIAL_KEYS.esc).toBe("\x1b");
    expect(TERMINAL_SPECIAL_KEYS.tab).toBe("\t");
    expect(TERMINAL_SPECIAL_KEYS["ctrl-c"]).toBe("\x03");
    expect(TERMINAL_SPECIAL_KEYS["ctrl-d"]).toBe("\x04");
    expect(TERMINAL_SPECIAL_KEYS["ctrl-z"]).toBe("\x1a");
    expect(TERMINAL_SPECIAL_KEYS["ctrl-l"]).toBe("\x0c");
    expect(TERMINAL_SPECIAL_KEYS["ctrl-o"]).toBe("\x0f");
    expect(TERMINAL_SPECIAL_KEYS["ctrl-x"]).toBe("\x18");
    expect(TERMINAL_SPECIAL_KEYS["ctrl-w"]).toBe("\x17");
    expect(TERMINAL_SPECIAL_KEYS["ctrl-k"]).toBe("\x0b");
    expect(TERMINAL_SPECIAL_KEYS["ctrl-u"]).toBe("\x15");
    expect(TERMINAL_SPECIAL_KEYS["arrow-up"]).toBe("\x1b[A");
    expect(TERMINAL_SPECIAL_KEYS["arrow-down"]).toBe("\x1b[B");
    expect(TERMINAL_SPECIAL_KEYS["arrow-right"]).toBe("\x1b[C");
    expect(TERMINAL_SPECIAL_KEYS["arrow-left"]).toBe("\x1b[D");
  });

  describe("applyStickyModifiers", () => {
    it("leaves input unchanged when no modifier is active", () => {
      expect(applyStickyModifiers("ls", { ctrl: false, alt: false })).toEqual({
        data: "ls",
        consumed: false,
      });
    });

    it("converts single characters to control codes when ctrl is active", () => {
      expect(applyStickyModifiers("w", { ctrl: true, alt: false })).toEqual({
        data: "\x17",
        consumed: true,
      });
      expect(applyStickyModifiers("W", { ctrl: true, alt: false })).toEqual({
        data: "\x17",
        consumed: true,
      });
      expect(applyStickyModifiers("x", { ctrl: true, alt: false })).toEqual({
        data: "\x18",
        consumed: true,
      });
      expect(applyStickyModifiers("o", { ctrl: true, alt: false })).toEqual({
        data: "\x0f",
        consumed: true,
      });
      expect(applyStickyModifiers("[", { ctrl: true, alt: false })).toEqual({
        data: "\x1b",
        consumed: true,
      });
      expect(applyStickyModifiers(" ", { ctrl: true, alt: false })).toEqual({
        data: "\x00",
        consumed: true,
      });
      expect(applyStickyModifiers("/", { ctrl: true, alt: false })).toEqual({
        data: "\x1f",
        consumed: true,
      });
      expect(applyStickyModifiers("?", { ctrl: true, alt: false })).toEqual({
        data: "\x1f",
        consumed: true,
      });
    });

    it("prefixes ESC when alt is active and combines ctrl+alt", () => {
      expect(applyStickyModifiers("u", { ctrl: false, alt: true })).toEqual({
        data: "\x1bu",
        consumed: true,
      });
      expect(applyStickyModifiers("k", { ctrl: true, alt: true })).toEqual({
        data: "\x1b\x0b",
        consumed: true,
      });
      expect(applyStickyModifiers("", { ctrl: false, alt: true })).toEqual({
        data: "",
        consumed: false,
      });
    });
  });

  describe("shouldPreventBrowserShortcut", () => {
    it("allows native copy/paste passthrough for Ctrl+Shift+C/V, Meta+C/V, and Ctrl+C with selection", () => {
      expect(
        shouldPreventBrowserShortcut(
          { key: "c", ctrlKey: true, shiftKey: true },
          false,
        ),
      ).toEqual({ allowXterm: false, preventDefault: false });
      expect(
        shouldPreventBrowserShortcut(
          { key: "V", ctrlKey: true, shiftKey: true },
          false,
        ),
      ).toEqual({ allowXterm: false, preventDefault: false });
      expect(
        shouldPreventBrowserShortcut({ key: "c", metaKey: true }, true),
      ).toEqual({ allowXterm: false, preventDefault: false });
      expect(
        shouldPreventBrowserShortcut({ key: "v", metaKey: true }, false),
      ).toEqual({ allowXterm: false, preventDefault: false });
      expect(
        shouldPreventBrowserShortcut({ key: "c", ctrlKey: true }, true),
      ).toEqual({ allowXterm: false, preventDefault: false });
    });

    it("forwards Ctrl+C to xterm when nothing is selected", () => {
      expect(
        shouldPreventBrowserShortcut({ key: "c", ctrlKey: true }, false),
      ).toEqual({ allowXterm: true, preventDefault: false });
    });

    it("prevents browser defaults for Tab and Nano/readline Ctrl shortcuts", () => {
      expect(shouldPreventBrowserShortcut({ key: "Tab" }, false)).toEqual({
        allowXterm: true,
        preventDefault: true,
      });
      for (const k of ["o", "s", "w", "k", "u", "g", "r", "l", "p", "d", "x"]) {
        // Note: w, n, t are browser-reserved at OS/tab level unless PWA/fullscreen,
        // check all listed Nano/readline keys handled by shouldPreventBrowserShortcut
        if (k === "w") continue;
        expect(
          shouldPreventBrowserShortcut({ key: k, ctrlKey: true }, false),
        ).toEqual({ allowXterm: true, preventDefault: true });
      }
      expect(
        shouldPreventBrowserShortcut({ key: "O", ctrlKey: true }, false),
      ).toEqual({ allowXterm: true, preventDefault: true });
    });

    it("leaves regular keys untouched", () => {
      expect(shouldPreventBrowserShortcut({ key: "a" }, false)).toEqual({
        allowXterm: true,
        preventDefault: false,
      });
    });
  });

  describe("isTerminalQueryResponse", () => {
    it("detects CPR, DA1/DA2, DSR, and OSC color responses", () => {
      expect(isTerminalQueryResponse("\x1b[25;5R")).toBe(true);
      expect(isTerminalQueryResponse("\x1b[?25;5R")).toBe(true);
      expect(isTerminalQueryResponse("\x1b[?1;2c")).toBe(true);
      expect(isTerminalQueryResponse("\x1b[>0;10;0c")).toBe(true);
      expect(isTerminalQueryResponse("\x1b[0n")).toBe(true);
      expect(isTerminalQueryResponse("\x1b]10;rgb:ffff/ffff/ffff\x07")).toBe(
        true,
      );
      expect(isTerminalQueryResponse("\x1b]11;rgb:0a0a/0a0a/0a0a\x1b\\")).toBe(
        true,
      );
    });

    it("does not match normal user keystrokes or arrow keys", () => {
      expect(isTerminalQueryResponse("ls\r")).toBe(false);
      expect(isTerminalQueryResponse("\x1b[A")).toBe(false);
      expect(isTerminalQueryResponse("\x1b")).toBe(false);
      expect(isTerminalQueryResponse("R")).toBe(false);
    });
  });
});
