import {
  computeUnifiedLineDiff,
  isLikelyUtf8Text,
  threeWayMergeText,
} from "./text-diff.js";

describe("text-diff", () => {
  describe("isLikelyUtf8Text", () => {
    it("accepts plain UTF-8 text and rejects NUL bytes, invalid UTF-8, and oversized payloads", () => {
      expect(isLikelyUtf8Text(new TextEncoder().encode("hello\nworld"))).toBe(
        true,
      );
      expect(isLikelyUtf8Text(new Uint8Array([0x68, 0x00, 0x69]))).toBe(false);
      expect(isLikelyUtf8Text(new Uint8Array([0xff, 0xfe, 0xfd]))).toBe(false);
      expect(isLikelyUtf8Text(new Uint8Array(20), 10)).toBe(false);
    });
  });

  describe("computeUnifiedLineDiff", () => {
    it("emits removed, added, and context lines with counts", () => {
      const diff = computeUnifiedLineDiff(
        "line 1\nAHH YEAH\nline 3",
        "line 1\nAHH YEAH !!!!!\nline 3",
        { contextLines: 1 },
      );

      expect(diff.removed).toBe(1);
      expect(diff.added).toBe(1);
      expect(diff.unchanged).toBe(2);
      expect(diff.truncated).toBe(false);
      expect(diff.lines.map((l) => [l.type, l.text])).toEqual([
        ["context", "line 1"],
        ["removed", "AHH YEAH"],
        ["added", "AHH YEAH !!!!!"],
        ["context", "line 3"],
      ]);
    });

    it("truncates output when maxLines is exceeded", () => {
      const a = Array.from({ length: 20 }, (_, i) => `old-${i}`).join("\n");
      const b = Array.from({ length: 20 }, (_, i) => `new-${i}`).join("\n");
      const diff = computeUnifiedLineDiff(a, b, { maxLines: 5 });

      expect(diff.truncated).toBe(true);
      expect(diff.lines).toHaveLength(5);
    });
  });

  describe("threeWayMergeText", () => {
    it("auto-merges non-overlapping edits cleanly", () => {
      const base = "title\nalpha\nmiddle\nbeta\nfooter";
      const local = "TITLE\nalpha\nmiddle\nbeta\nfooter";
      const remote = "title\nalpha\nmiddle\nbeta\nFOOTER";

      expect(threeWayMergeText(base, local, remote)).toEqual({
        ok: true,
        merged: "TITLE\nalpha\nmiddle\nbeta\nFOOTER",
      });
    });

    it("accepts identical convergent edits on the same line", () => {
      const base = "a\nb\nc";
      expect(threeWayMergeText(base, "a\nB\nc", "a\nB\nc")).toEqual({
        ok: true,
        merged: "a\nB\nc",
      });
    });

    it("returns ok: false on conflicting edits to the same line", () => {
      const base = "a\nb\nc";
      expect(threeWayMergeText(base, "a\nLOCAL\nc", "a\nREMOTE\nc")).toEqual({
        ok: false,
        merged: null,
      });
    });

    it("handles fast-paths when one side is unchanged", () => {
      expect(threeWayMergeText("v1", "v1", "v2")).toEqual({
        ok: true,
        merged: "v2",
      });
      expect(threeWayMergeText("v1", "v2", "v1")).toEqual({
        ok: true,
        merged: "v2",
      });
    });
  });
});
