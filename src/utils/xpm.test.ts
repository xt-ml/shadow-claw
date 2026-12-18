import { describe, expect, it } from "@jest/globals";

import { DEFAULT_X11_COLORS, xpmToPng } from "./xpm.js";

function createFakeDoc() {
  const fills: Array<{ x: number; y: number; color: string }> = [];
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => {
      const ctx = {
        fillStyle: "",
        fillRect(x: number, y: number) {
          fills.push({ x, y, color: ctx.fillStyle });
        },
      };
      return ctx;
    },
    toDataURL: (type: string) => `data:${type};base64,FAKE`,
  };
  const doc = { createElement: () => canvas } as unknown as Document;
  return { doc, canvas, fills };
}

const SAMPLE = `/* XPM */
static char * a_xpm[] = {
"2 2 3 1",
"  c None",
". c #FF0000",
"# c gray50",
".#",
" ."
};`;

describe("xpmToPng", () => {
  it("renders pixels with hex, X11 and transparent colors", () => {
    const { doc, canvas, fills } = createFakeDoc();
    const url = xpmToPng(SAMPLE, { doc });

    expect(url).toBe("data:image/png;base64,FAKE");
    expect(canvas.width).toBe(2);
    expect(canvas.height).toBe(2);
    expect(fills).toEqual([
      { x: 0, y: 0, color: "#FF0000" },
      { x: 1, y: 0, color: "#808080" },
      { x: 0, y: 1, color: "rgba(0,0,0,0)" },
      { x: 1, y: 1, color: "#FF0000" },
    ]);
  });

  it("throws when no document is available", () => {
    expect(() => xpmToPng(SAMPLE, { doc: {} as unknown as Document })).toThrow(
      /document/i,
    );
  });

  it("throws on malformed input", () => {
    const { doc } = createFakeDoc();
    expect(() => xpmToPng("nothing here", { doc })).toThrow(/Invalid XPM/);
  });

  it("rejects dimensions that could exhaust browser canvas memory", () => {
    const { doc } = createFakeDoc();
    expect(() =>
      xpmToPng(`static char *x[] = {"2049 1 1 1", ". c #fff", "."};`, { doc }),
    ).toThrow(/dimensions/i);
  });

  it("exposes generated gray ramps", () => {
    expect(DEFAULT_X11_COLORS.gray50).toBe("#808080");
    expect(DEFAULT_X11_COLORS.grey100).toBe("#ffffff");
    expect(DEFAULT_X11_COLORS.gray0).toBe("#000000");
  });
});
