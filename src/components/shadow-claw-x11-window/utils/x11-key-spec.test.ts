import {
  ALT_LEFT_KEYSYM,
  CONTROL_LEFT_KEYSYM,
  META_LEFT_KEYSYM,
  SHIFT_LEFT_KEYSYM,
  parseKeyComboSpec,
  textToKeysymSequence,
} from "./x11-key-spec.js";

describe("x11-key-spec", () => {
  describe("parseKeyComboSpec", () => {
    it("parses named keys and modifier combos", () => {
      expect(parseKeyComboSpec("Return")).toEqual({
        modifiers: [],
        key: 0xff0d,
      });
      expect(parseKeyComboSpec("Enter")).toEqual({
        modifiers: [],
        key: 0xff0d,
      });
      expect(parseKeyComboSpec("Escape")).toEqual({
        modifiers: [],
        key: 0xff1b,
      });
      expect(parseKeyComboSpec("esc")).toEqual({
        modifiers: [],
        key: 0xff1b,
      });
      expect(parseKeyComboSpec("Ctrl+c")).toEqual({
        modifiers: [CONTROL_LEFT_KEYSYM],
        key: 0x63,
      });
      expect(parseKeyComboSpec("Ctrl+Shift+Tab")).toEqual({
        modifiers: [CONTROL_LEFT_KEYSYM, SHIFT_LEFT_KEYSYM],
        key: 0xff09,
      });
      expect(parseKeyComboSpec("Alt+F4")).toEqual({
        modifiers: [ALT_LEFT_KEYSYM],
        key: 0xffc1,
      });
      expect(parseKeyComboSpec("Super+ArrowLeft")).toEqual({
        modifiers: [META_LEFT_KEYSYM],
        key: 0xff51,
      });
      expect(parseKeyComboSpec("Meta+Left")).toEqual({
        modifiers: [META_LEFT_KEYSYM],
        key: 0xff51,
      });
      expect(parseKeyComboSpec("Space")).toEqual({
        modifiers: [],
        key: 0x20,
      });
      expect(parseKeyComboSpec("A")).toEqual({
        modifiers: [SHIFT_LEFT_KEYSYM],
        key: 0x41,
      });
      expect(parseKeyComboSpec("+")).toEqual({
        modifiers: [SHIFT_LEFT_KEYSYM],
        key: 0x2b,
      });
      expect(parseKeyComboSpec("Ctrl++")).toEqual({
        modifiers: [CONTROL_LEFT_KEYSYM, SHIFT_LEFT_KEYSYM],
        key: 0x2b,
      });
    });

    it("returns null on invalid or empty key specs", () => {
      expect(parseKeyComboSpec("")).toBeNull();
      expect(parseKeyComboSpec("   ")).toBeNull();
      expect(parseKeyComboSpec("Ctrl+")).toBeNull();
      expect(parseKeyComboSpec("Ctrl")).toBeNull();
      expect(parseKeyComboSpec("UnknownKeyName")).toBeNull();
    });
  });

  describe("textToKeysymSequence", () => {
    it("maps printable ASCII, shifted characters, newlines, tabs, and Unicode characters", () => {
      expect(textToKeysymSequence("Hi!\n\t")).toEqual([
        { keysym: 0x48, shift: true },
        { keysym: 0x69, shift: false },
        { keysym: 0x21, shift: true },
        { keysym: 0xff0d, shift: false },
        { keysym: 0xff09, shift: false },
      ]);

      expect(textToKeysymSequence("é€")).toEqual([
        { keysym: 0xe9, shift: false },
        { keysym: 0x010020ac, shift: false },
      ]);
    });
  });
});
