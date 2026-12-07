// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 ShadowClaw contributors

export const SHIFT_LEFT_KEYSYM = 0xffe1;
export const CONTROL_LEFT_KEYSYM = 0xffe3;
export const ALT_LEFT_KEYSYM = 0xffe9;
export const META_LEFT_KEYSYM = 0xffeb;

const MODIFIER_KEYSYMS = new Map<string, number>([
  ["ctrl", CONTROL_LEFT_KEYSYM],
  ["control", CONTROL_LEFT_KEYSYM],
  ["shift", SHIFT_LEFT_KEYSYM],
  ["alt", ALT_LEFT_KEYSYM],
  ["meta", META_LEFT_KEYSYM],
  ["super", META_LEFT_KEYSYM],
  ["cmd", META_LEFT_KEYSYM],
  ["command", META_LEFT_KEYSYM],
]);

const NAMED_KEYSYMS = new Map<string, number>([
  ["return", 0xff0d],
  ["enter", 0xff0d],
  ["escape", 0xff1b],
  ["esc", 0xff1b],
  ["tab", 0xff09],
  ["backspace", 0xff08],
  ["delete", 0xffff],
  ["del", 0xffff],
  ["insert", 0xff63],
  ["ins", 0xff63],
  ["space", 0x20],
  ["home", 0xff50],
  ["end", 0xff57],
  ["pageup", 0xff55],
  ["pgup", 0xff55],
  ["pagedown", 0xff56],
  ["pgdn", 0xff56],
  ["arrowleft", 0xff51],
  ["left", 0xff51],
  ["arrowup", 0xff52],
  ["up", 0xff52],
  ["arrowright", 0xff53],
  ["right", 0xff53],
  ["arrowdown", 0xff54],
  ["down", 0xff54],
  ["f1", 0xffbe],
  ["f2", 0xffbf],
  ["f3", 0xffc0],
  ["f4", 0xffc1],
  ["f5", 0xffc2],
  ["f6", 0xffc3],
  ["f7", 0xffc4],
  ["f8", 0xffc5],
  ["f9", 0xffc6],
  ["f10", 0xffc7],
  ["f11", 0xffc8],
  ["f12", 0xffc9],
  ["plus", 0x2b],
  ["minus", 0x2d],
]);

const SHIFTED_US_SYMBOLS = new Set('~!@#$%^&*()_+{}|:"<>?');

function needsShiftForChar(ch: string): boolean {
  if (ch >= "A" && ch <= "Z") {
    return true;
  }
  return SHIFTED_US_SYMBOLS.has(ch);
}

/**
 * Convert a single character into an X11 keysym and whether Shift is required.
 */
export function charToKeysym(ch: string): { keysym: number; shift: boolean } {
  if (ch === "\n" || ch === "\r") {
    return { keysym: 0xff0d, shift: false };
  }
  if (ch === "\t") {
    return { keysym: 0xff09, shift: false };
  }

  const code = ch.codePointAt(0);
  if (code === undefined) {
    return { keysym: 0, shift: false };
  }

  const keysym = code >= 0x20 && code <= 0xff ? code : 0x01000000 | code;
  return {
    keysym,
    shift: needsShiftForChar(ch),
  };
}

/**
 * Convert a text string into a sequence of X11 keysym steps.
 */
export function textToKeysymSequence(
  text: string,
): Array<{ keysym: number; shift: boolean }> {
  const sequence: Array<{ keysym: number; shift: boolean }> = [];
  for (const ch of text) {
    const mapped = charToKeysym(ch);
    if (mapped.keysym) {
      sequence.push(mapped);
    }
  }
  return sequence;
}

/**
 * Parse a key combination specification such as `"Ctrl+c"`, `"Alt+F4"`,
 * `"Ctrl+Shift+Tab"`, `"Return"`, or `"+"` into modifier keysyms and primary
 * key keysym. Returns `null` when invalid.
 */
export function parseKeyComboSpec(
  spec: string,
): { modifiers: number[]; key: number } | null {
  if (typeof spec !== "string") {
    return null;
  }
  const trimmed = spec.trim();
  if (!trimmed) {
    return null;
  }

  let tokens: string[];
  if (trimmed === "+") {
    tokens = ["+"];
  } else if (trimmed.endsWith("++")) {
    const prefix = trimmed.slice(0, -2);
    tokens = prefix ? [...prefix.split("+"), "+"] : ["+"];
  } else {
    if (trimmed.endsWith("+")) {
      return null;
    }
    tokens = trimmed.split("+");
  }

  if (tokens.some((t) => t.trim().length === 0)) {
    return null;
  }

  const modifiers: number[] = [];
  for (let i = 0; i < tokens.length - 1; i++) {
    const modKeysym = MODIFIER_KEYSYMS.get(tokens[i].trim().toLowerCase());
    if (!modKeysym) {
      return null;
    }
    if (!modifiers.includes(modKeysym)) {
      modifiers.push(modKeysym);
    }
  }

  const keyToken = tokens[tokens.length - 1].trim();
  if (MODIFIER_KEYSYMS.has(keyToken.toLowerCase())) {
    return null;
  }

  const namedKeysym = NAMED_KEYSYMS.get(keyToken.toLowerCase());
  if (namedKeysym !== undefined) {
    return { modifiers, key: namedKeysym };
  }

  const chars = Array.from(keyToken);
  if (chars.length === 1) {
    const mapped = charToKeysym(chars[0]);
    if (!mapped.keysym) {
      return null;
    }
    if (mapped.shift && !modifiers.includes(SHIFT_LEFT_KEYSYM)) {
      modifiers.push(SHIFT_LEFT_KEYSYM);
    }
    return { modifiers, key: mapped.keysym };
  }

  return null;
}
