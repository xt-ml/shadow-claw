// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 ShadowClaw contributors

export type X11OskLayer = "abc" | "sym" | "special" | "special2" | "nav";

export type X11OskKeySpec =
  | {
      kind: "char";
      value: string;
      shiftedValue?: string;
      label?: string;
      ariaLabel?: string;
      width?: "normal" | "wide" | "space";
      dataset?: Record<string, string>;
    }
  | {
      kind: "keysym";
      label: string;
      ariaLabel: string;
      keysym: number;
      repeatable?: boolean;
      width?: "normal" | "wide";
      dataset?: Record<string, string>;
    }
  | {
      kind: "combo";
      label: string;
      ariaLabel: string;
      combo: string;
      width?: "normal" | "wide";
      dataset?: Record<string, string>;
    }
  | {
      kind: "action";
      action: "shift" | "done" | "layer";
      label: string;
      ariaLabel: string;
      targetLayer?: X11OskLayer;
      width?: "normal" | "wide";
      dataset?: Record<string, string>;
    };

export interface X11OskRowSpec {
  keys: ReadonlyArray<X11OskKeySpec>;
  scrollable?: boolean;
  name?: string;
}

export interface X11OskLayerSpec {
  label: string;
  announcement: string;
  rows: ReadonlyArray<X11OskRowSpec>;
}

export interface X11OskLayoutDefinition {
  id: string;
  label: string;
  locale: string;
  layers: Record<X11OskLayer, X11OskLayerSpec>;
}

const BACKSPACE_KEYSYM = 0xff08;
const TAB_KEYSYM = 0xff09;
const RETURN_KEYSYM = 0xff0d;
const ESCAPE_KEYSYM = 0xff1b;
const DELETE_KEYSYM = 0xffff;
const KEYSYM_F1 = 0xffbe;
const KEYSYM_HOME = 0xff50;
const KEYSYM_LEFT = 0xff51;
const KEYSYM_UP = 0xff52;
const KEYSYM_RIGHT = 0xff53;
const KEYSYM_DOWN = 0xff54;
const KEYSYM_PAGE_UP = 0xff55;
const KEYSYM_PAGE_DOWN = 0xff56;
const KEYSYM_END = 0xff57;
const KEYSYM_INSERT = 0xff63;

function charKey(
  value: string,
  ariaLabel?: string,
  opts?: {
    shiftedValue?: string;
    label?: string;
    width?: "normal" | "wide" | "space";
    dataset?: Record<string, string>;
  },
): X11OskKeySpec {
  return {
    kind: "char",
    value,
    ...(opts?.shiftedValue !== undefined
      ? { shiftedValue: opts.shiftedValue }
      : {}),
    ...(opts?.label !== undefined ? { label: opts.label } : {}),
    ...(ariaLabel !== undefined ? { ariaLabel } : {}),
    ...(opts?.width !== undefined ? { width: opts.width } : {}),
    ...(opts?.dataset !== undefined ? { dataset: opts.dataset } : {}),
  };
}

function alphaKey(lower: string): X11OskKeySpec {
  const upper = lower.toUpperCase();
  return charKey(lower, lower, {
    shiftedValue: upper,
    dataset: { oskChar: lower },
  });
}

function accentKey(
  lower: string,
  upper: string,
  ariaLabel: string,
): X11OskKeySpec {
  return charKey(lower, ariaLabel, {
    shiftedValue: upper,
    dataset: { oskChar: lower },
  });
}

function symKey(value: string, ariaLabel: string): X11OskKeySpec {
  return charKey(value, ariaLabel, { dataset: { oskChar: value } });
}

function layerKey(
  label: string,
  targetLayer: X11OskLayer,
  ariaLabel: string,
): X11OskKeySpec {
  return {
    kind: "action",
    action: "layer",
    label,
    ariaLabel,
    targetLayer,
    width: "wide",
    dataset: { oskAction: "layer", targetLayer },
  };
}

const SHIFT_KEY: X11OskKeySpec = {
  kind: "action",
  action: "shift",
  label: "Shift",
  ariaLabel: "Shift",
  width: "wide",
  dataset: { oskAction: "shift" },
};

const BACKSPACE_KEY: X11OskKeySpec = {
  kind: "keysym",
  label: "⌫",
  ariaLabel: "Backspace",
  keysym: BACKSPACE_KEYSYM,
  repeatable: true,
  width: "wide",
  dataset: { oskAction: "backspace" },
};

const ENTER_KEY: X11OskKeySpec = {
  kind: "keysym",
  label: "↵",
  ariaLabel: "Enter",
  keysym: RETURN_KEYSYM,
  width: "wide",
  dataset: { oskAction: "enter" },
};

export const DEFAULT_X11_OSK_LAYOUT_ID = "en";

/**
 * Default English layout covering 100% of printable ASCII (terminal-ready)
 * alongside regional currency, typography, Māori macron, and loanword accents
 * used across Europe, the UK, Canada, Australia, New Zealand, and the US.
 */
export const EN_X11_OSK_LAYOUT: X11OskLayoutDefinition = {
  id: "en",
  label: "English (US/UK/CA/AU/NZ/EU)",
  locale: "en",
  layers: {
    abc: {
      label: "Letters",
      announcement: "Letters keyboard layer",
      rows: [
        {
          name: "row-1",
          keys: [..."qwertyuiop"].map(alphaKey),
        },
        {
          name: "row-2",
          keys: [..."asdfghjkl"].map(alphaKey),
        },
        {
          name: "row-3",
          keys: [SHIFT_KEY, ...[..."zxcvbnm"].map(alphaKey), BACKSPACE_KEY],
        },
        {
          name: "row-4",
          keys: [
            layerKey("123", "sym", "Symbols layer"),
            layerKey("£€", "special", "Special keys layer"),
            symKey(",", "Comma"),
            charKey(" ", "Space", {
              label: "Space",
              width: "space",
              dataset: { oskAction: "space" },
            }),
            symKey(".", "Period"),
            layerKey("Nav", "nav", "Navigation and function keys layer"),
            ENTER_KEY,
          ],
        },
      ],
    },
    sym: {
      label: "Symbols & Digits",
      announcement: "Symbols keyboard layer",
      rows: [
        {
          name: "sym-row-1",
          keys: [..."1234567890"].map((d) => symKey(d, d)),
        },
        {
          name: "sym-row-2",
          keys: [
            symKey("-", "Hyphen minus"),
            symKey("_", "Underscore"),
            symKey("/", "Slash"),
            symKey("\\", "Backslash"),
            symKey("|", "Vertical bar pipe"),
            symKey(":", "Colon"),
            symKey(";", "Semicolon"),
            symKey("=", "Equals"),
            symKey("+", "Plus"),
            symKey("*", "Asterisk"),
          ],
        },
        {
          name: "sym-row-3",
          keys: [
            symKey("~", "Tilde"),
            symKey("@", "At sign"),
            symKey("#", "Hash number sign"),
            symKey("$", "Dollar sign"),
            symKey("%", "Percent sign"),
            symKey("&", "Ampersand"),
            symKey("(", "Left parenthesis"),
            symKey(")", "Right parenthesis"),
            symKey('"', "Double quote"),
            symKey("'", "Apostrophe single quote"),
          ],
        },
        {
          name: "sym-row-4",
          keys: [
            layerKey("ABC", "abc", "Letters layer"),
            layerKey("£€", "special", "Special keys layer"),
            symKey(".", "Period"),
            symKey(",", "Comma"),
            symKey("?", "Question mark"),
            symKey("!", "Exclamation mark"),
            BACKSPACE_KEY,
            ENTER_KEY,
          ],
        },
      ],
    },
    special: {
      label: "Special Keys",
      announcement: "Special keys layer",
      rows: [
        {
          name: "special-row-1",
          keys: [
            symKey("`", "Backtick grave accent"),
            symKey("^", "Caret circumflex"),
            symKey("[", "Left square bracket"),
            symKey("]", "Right square bracket"),
            symKey("{", "Left curly brace"),
            symKey("}", "Right curly brace"),
            symKey("<", "Less than"),
            symKey(">", "Greater than"),
            symKey("–", "En dash"),
            symKey("—", "Em dash"),
          ],
        },
        {
          name: "special-row-2",
          keys: [
            symKey("£", "Pound sterling"),
            symKey("€", "Euro"),
            symKey("¢", "Cent sign"),
            symKey("¥", "Yen sign"),
            symKey("¬", "Not sign"),
            symKey("¦", "Broken bar"),
            symKey("§", "Section sign"),
            symKey("°", "Degree sign"),
            symKey("±", "Plus-minus sign"),
            symKey("×", "Multiplication sign"),
          ],
        },
        {
          name: "special-row-3",
          keys: [
            SHIFT_KEY,
            accentKey("é", "É", "e acute"),
            accentKey("è", "È", "e grave"),
            accentKey("à", "À", "a grave"),
            accentKey("ç", "Ç", "c cedilla"),
            accentKey("ā", "Ā", "a macron"),
            accentKey("ē", "Ē", "e macron"),
            accentKey("ī", "Ī", "i macron"),
            accentKey("ō", "Ō", "o macron"),
            accentKey("ū", "Ū", "u macron"),
          ],
        },
        {
          name: "special-row-4",
          keys: [
            layerKey("ABC", "abc", "Letters layer"),
            layerKey("123", "sym", "Symbols layer"),
            layerKey("More", "special2", "More special keys"),
            symKey("÷", "Division sign"),
            symKey("•", "Bullet"),
            BACKSPACE_KEY,
            ENTER_KEY,
          ],
        },
      ],
    },
    special2: {
      label: "Extended Special Keys",
      announcement: "Extended special keys layer",
      rows: [
        {
          name: "special2-row-1",
          keys: [
            accentKey("ê", "Ê", "e circumflex"),
            accentKey("ë", "Ë", "e diaeresis"),
            accentKey("â", "Â", "a circumflex"),
            accentKey("î", "Î", "i circumflex"),
            accentKey("ï", "Ï", "i diaeresis"),
            accentKey("ô", "Ô", "o circumflex"),
            accentKey("ù", "Ù", "u grave"),
            accentKey("û", "Û", "u circumflex"),
            accentKey("ü", "Ü", "u diaeresis"),
            accentKey("ñ", "Ñ", "n tilde"),
          ],
        },
        {
          name: "special2-row-2",
          keys: [
            accentKey("á", "Á", "a acute"),
            accentKey("í", "Í", "i acute"),
            accentKey("ó", "Ó", "o acute"),
            accentKey("ú", "Ú", "u acute"),
            accentKey("œ", "Œ", "oe ligature"),
            accentKey("æ", "Æ", "ae ligature"),
            symKey("ß", "Sharp s"),
            symKey("¿", "Inverted question mark"),
            symKey("¡", "Inverted exclamation mark"),
            symKey("…", "Horizontal ellipsis"),
          ],
        },
        {
          name: "special2-row-3",
          keys: [
            SHIFT_KEY,
            symKey("«", "Left guillemet"),
            symKey("»", "Right guillemet"),
            symKey("‘", "Left single quotation mark"),
            symKey("’", "Right single quotation mark"),
            symKey("“", "Left double quotation mark"),
            symKey("”", "Right double quotation mark"),
            symKey("©", "Copyright sign"),
            symKey("®", "Registered sign"),
            symKey("™", "Trademark sign"),
          ],
        },
        {
          name: "special2-row-4",
          keys: [
            layerKey("ABC", "abc", "Letters layer"),
            layerKey("123", "sym", "Symbols layer"),
            layerKey("Back", "special", "Primary special keys"),
            symKey("µ", "Micro sign"),
            symKey("¶", "Pilcrow sign"),
            BACKSPACE_KEY,
            ENTER_KEY,
          ],
        },
      ],
    },
    nav: {
      label: "Navigation & Functions",
      announcement: "Navigation and function keys layer",
      rows: [
        {
          name: "nav-fn-row",
          scrollable: true,
          keys: Array.from({ length: 12 }, (_, idx): X11OskKeySpec => {
            const name = `F${idx + 1}`;
            return {
              kind: "keysym",
              label: name,
              ariaLabel: name,
              keysym: KEYSYM_F1 + idx,
              dataset: { oskKey: name },
            };
          }),
        },
        {
          name: "nav-row-2",
          keys: [
            {
              kind: "keysym",
              label: "Home",
              ariaLabel: "Home",
              keysym: KEYSYM_HOME,
              dataset: { oskKey: "Home" },
            },
            {
              kind: "keysym",
              label: "↑",
              ariaLabel: "Up arrow",
              keysym: KEYSYM_UP,
              repeatable: true,
              dataset: { oskKey: "↑" },
            },
            {
              kind: "keysym",
              label: "End",
              ariaLabel: "End",
              keysym: KEYSYM_END,
              dataset: { oskKey: "End" },
            },
            {
              kind: "keysym",
              label: "PgUp",
              ariaLabel: "Page Up",
              keysym: KEYSYM_PAGE_UP,
              dataset: { oskKey: "PgUp" },
            },
            {
              kind: "keysym",
              label: "Ins",
              ariaLabel: "Insert",
              keysym: KEYSYM_INSERT,
              dataset: { oskKey: "Ins" },
            },
            {
              kind: "keysym",
              label: "Del",
              ariaLabel: "Delete",
              keysym: DELETE_KEYSYM,
              dataset: { oskKey: "Del" },
            },
            {
              kind: "combo",
              label: "^C",
              ariaLabel: "Interrupt Control C",
              combo: "Ctrl+c",
              dataset: { oskCombo: "Ctrl+c", oskKey: "^C" },
            },
            {
              kind: "combo",
              label: "^D",
              ariaLabel: "End of file Control D",
              combo: "Ctrl+d",
              dataset: { oskCombo: "Ctrl+d", oskKey: "^D" },
            },
          ],
        },
        {
          name: "nav-row-3",
          keys: [
            {
              kind: "keysym",
              label: "←",
              ariaLabel: "Left arrow",
              keysym: KEYSYM_LEFT,
              repeatable: true,
              dataset: { oskKey: "←" },
            },
            {
              kind: "keysym",
              label: "↓",
              ariaLabel: "Down arrow",
              keysym: KEYSYM_DOWN,
              repeatable: true,
              dataset: { oskKey: "↓" },
            },
            {
              kind: "keysym",
              label: "→",
              ariaLabel: "Right arrow",
              keysym: KEYSYM_RIGHT,
              repeatable: true,
              dataset: { oskKey: "→" },
            },
            {
              kind: "keysym",
              label: "PgDn",
              ariaLabel: "Page Down",
              keysym: KEYSYM_PAGE_DOWN,
              dataset: { oskKey: "PgDn" },
            },
            {
              kind: "combo",
              label: "Copy",
              ariaLabel: "Copy",
              combo: "Ctrl+c",
              dataset: { oskCombo: "Ctrl+c" },
            },
            {
              kind: "combo",
              label: "Cut",
              ariaLabel: "Cut",
              combo: "Ctrl+x",
              dataset: { oskCombo: "Ctrl+x" },
            },
            {
              kind: "combo",
              label: "Paste",
              ariaLabel: "Paste",
              combo: "Ctrl+v",
              dataset: { oskCombo: "Ctrl+v" },
            },
            {
              kind: "combo",
              label: "^L",
              ariaLabel: "Clear terminal Control L",
              combo: "Ctrl+l",
              dataset: { oskCombo: "Ctrl+l", oskKey: "^L" },
            },
          ],
        },
        {
          name: "nav-row-4",
          keys: [
            layerKey("ABC", "abc", "Letters layer"),
            layerKey("123", "sym", "Symbols layer"),
            layerKey("£€", "special", "Special keys layer"),
            {
              kind: "keysym",
              label: "Esc",
              ariaLabel: "Escape",
              keysym: ESCAPE_KEYSYM,
            },
            {
              kind: "keysym",
              label: "Tab",
              ariaLabel: "Tab",
              keysym: TAB_KEYSYM,
            },
            {
              kind: "combo",
              label: "^Z",
              ariaLabel: "Suspend or undo Control Z",
              combo: "Ctrl+z",
              dataset: { oskCombo: "Ctrl+z", oskKey: "^Z" },
            },
            ENTER_KEY,
          ],
        },
      ],
    },
  },
};

const LAYOUT_REGISTRY = new Map<string, X11OskLayoutDefinition>([
  [DEFAULT_X11_OSK_LAYOUT_ID, EN_X11_OSK_LAYOUT],
]);

/**
 * Registers or overrides a declarative X11 OSK layout so future locales (such
 * as French, German, Spanish, or CJK symbol extensions) plug in without
 * changing renderer logic.
 */
export function registerX11OskLayout(layout: X11OskLayoutDefinition): void {
  const id = layout.id.trim().toLowerCase();
  if (!id) {
    throw new Error("X11 OSK layout id must be a non-empty string.");
  }
  LAYOUT_REGISTRY.set(id, { ...layout, id });
}

/**
 * Resolves a registered OSK layout by exact id or BCP-47 language prefix
 * (e.g. `"en-GB"`, `"en-NZ"`, `"en-CA"` -> `"en"`), degrading gracefully to the
 * default English layout when no exact match is registered.
 */
export function getX11OskLayout(idOrLocale?: string): X11OskLayoutDefinition {
  if (typeof idOrLocale === "string") {
    const normalized = idOrLocale.trim().toLowerCase().replace(/_/g, "-");
    if (normalized) {
      const exact = LAYOUT_REGISTRY.get(normalized);
      if (exact) {
        return exact;
      }
      const baseLang = normalized.split("-")[0];
      if (baseLang) {
        const baseMatch = LAYOUT_REGISTRY.get(baseLang);
        if (baseMatch) {
          return baseMatch;
        }
      }
    }
  }
  return LAYOUT_REGISTRY.get(DEFAULT_X11_OSK_LAYOUT_ID) ?? EN_X11_OSK_LAYOUT;
}

export function listX11OskLayouts(): X11OskLayoutDefinition[] {
  return Array.from(LAYOUT_REGISTRY.values());
}

/**
 * Collects every printable character (including `shiftedValue` variants)
 * reachable across all layers of the given OSK layout.
 */
export function collectLayoutPrintableChars(
  layout: X11OskLayoutDefinition,
): Set<string> {
  const chars = new Set<string>();
  for (const layer of Object.values(layout.layers)) {
    for (const row of layer.rows) {
      for (const key of row.keys) {
        if (key.kind === "char") {
          chars.add(key.value);
          if (key.shiftedValue) {
            chars.add(key.shiftedValue);
          }
        }
      }
    }
  }
  return chars;
}
