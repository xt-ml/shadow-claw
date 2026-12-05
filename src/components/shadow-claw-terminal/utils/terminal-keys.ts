export type TerminalSpecialKeyId =
  | "esc"
  | "tab"
  | "ctrl-c"
  | "ctrl-d"
  | "ctrl-z"
  | "ctrl-l"
  | "ctrl-o"
  | "ctrl-x"
  | "ctrl-w"
  | "ctrl-k"
  | "ctrl-u"
  | "arrow-up"
  | "arrow-down"
  | "arrow-right"
  | "arrow-left";

export const TERMINAL_SPECIAL_KEYS: Readonly<
  Record<TerminalSpecialKeyId, string>
> = {
  esc: "\x1b",
  tab: "\t",
  "ctrl-c": "\x03",
  "ctrl-d": "\x04",
  "ctrl-z": "\x1a",
  "ctrl-l": "\x0c",
  "ctrl-o": "\x0f",
  "ctrl-x": "\x18",
  "ctrl-w": "\x17",
  "ctrl-k": "\x0b",
  "ctrl-u": "\x15",
  "arrow-up": "\x1b[A",
  "arrow-down": "\x1b[B",
  "arrow-right": "\x1b[C",
  "arrow-left": "\x1b[D",
};

export interface StickyModifierState {
  ctrl: boolean;
  alt: boolean;
}

const PREVENT_CTRL_KEYS = new Set([
  "a",
  "b",
  "d",
  "e",
  "f",
  "g",
  "h",
  "k",
  "l",
  "o",
  "p",
  "r",
  "s",
  "u",
  "v",
  "x",
  "y",
  "z",
]);

function toCtrlByte(ch: string): string {
  if (ch === " " || ch === "@") {
    return "\x00";
  }
  if (ch === "/" || ch === "?") {
    return "\x1f";
  }
  const upper = ch.toUpperCase();
  const code = upper.charCodeAt(0);
  if (code >= 64 && code <= 95) {
    return String.fromCharCode(code & 0x1f);
  }
  return ch;
}

/**
 * Apply active sticky Ctrl / Alt modifiers to the next xterm data payload.
 */
export function applyStickyModifiers(
  data: string,
  modifiers: StickyModifierState,
): { data: string; consumed: boolean } {
  if ((!modifiers.ctrl && !modifiers.alt) || !data) {
    return { data, consumed: false };
  }

  let next = data;
  if (modifiers.ctrl && next.length === 1) {
    next = toCtrlByte(next);
  }

  if (modifiers.alt && next.length > 0) {
    next = `\x1b${next}`;
  }

  return { data: next, consumed: true };
}

const TERMINAL_QUERY_RESPONSE_RE =
  /^(?:\x1b\[\??\d+;\d+R|\x1b\[[>?=]?\d*(?:;\d+)*c|\x1b\[[03]n|\x1b\]1[01];rgb:[0-9a-fA-F/]+(?:\x07|\x1b\\))$/;

/**
 * Returns true for terminal-generated query replies (CPR, DA1/DA2, DSR, OSC
 * color queries) emitted through xterm's `onData` callback.
 */
export function isTerminalQueryResponse(data: string): boolean {
  return Boolean(data) && TERMINAL_QUERY_RESPONSE_RE.test(data);
}

export interface KeyEventLike {
  key: string;
  ctrlKey?: boolean;
  altKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
}

/**
 * Decide whether xterm.js should handle a keyboard event and whether to call
 * `preventDefault()` to stop browser shortcuts (such as Ctrl+O / Ctrl+S / Tab)
 * from hijacking Nano, Vim, or shell completion.
 */
export function shouldPreventBrowserShortcut(
  event: KeyEventLike,
  hasSelection: boolean,
): { allowXterm: boolean; preventDefault: boolean } {
  const key = (event.key || "").toLowerCase();
  const ctrl = Boolean(event.ctrlKey);
  const alt = Boolean(event.altKey);
  const meta = Boolean(event.metaKey);
  const shift = Boolean(event.shiftKey);

  // Native clipboard shortcuts: let the browser handle copy/paste.
  if (ctrl && shift && !alt && !meta && (key === "c" || key === "v")) {
    return { allowXterm: false, preventDefault: false };
  }
  if (meta && !ctrl && !alt && ((key === "c" && hasSelection) || key === "v")) {
    return { allowXterm: false, preventDefault: false };
  }
  if (ctrl && !shift && !alt && !meta && key === "c" && hasSelection) {
    return { allowXterm: false, preventDefault: false };
  }

  // Keep Tab inside the terminal for shell completion and editor indentation.
  if (key === "tab" && !meta) {
    return { allowXterm: true, preventDefault: true };
  }

  // Keep Nano / readline Ctrl combinations out of browser Chrome (Ctrl+O, Ctrl+S, etc.).
  if (ctrl && !alt && !meta && !shift && PREVENT_CTRL_KEYS.has(key)) {
    return { allowXterm: true, preventDefault: true };
  }

  return { allowXterm: true, preventDefault: false };
}
