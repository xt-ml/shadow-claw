import { computeTerminalDimensions, fitTerminal } from "./fit-terminal.js";

describe("fit-terminal", () => {
  it("computes clamped cols and rows from pixel and cell dimensions", () => {
    expect(computeTerminalDimensions(800, 320, 8, 16)).toEqual({
      cols: 98,
      rows: 20,
    });

    // Respects minimum clamps
    expect(computeTerminalDimensions(100, 40, 8, 16)).toEqual({
      cols: 20,
      rows: 6,
    });

    // Rejects invalid sizes
    expect(computeTerminalDimensions(0, 320, 8, 16)).toBeNull();
    expect(computeTerminalDimensions(800, 0, 8, 16)).toBeNull();
    expect(computeTerminalDimensions(800, 320, 0, 16)).toBeNull();
    expect(computeTerminalDimensions(800, 320, 8, 0)).toBeNull();
  });

  it("fits terminal using live cell dimensions and container client rect minus padding", () => {
    const resizeCalls: Array<[number, number]> = [];
    const terminal: any = {
      cols: 80,
      rows: 24,
      options: { fontSize: 13, lineHeight: 1.25 },
      dimensions: { css: { cell: { width: 8, height: 16 } } },
      resize: (cols: number, rows: number) => {
        terminal.cols = cols;
        terminal.rows = rows;
        resizeCalls.push([cols, rows]);
      },
    };

    const container = document.createElement("div");
    Object.defineProperty(container, "clientWidth", { value: 670 });
    Object.defineProperty(container, "clientHeight", { value: 264 });
    container.style.paddingLeft = "8px";
    container.style.paddingRight = "8px";
    container.style.paddingTop = "8px";
    container.style.paddingBottom = "8px";
    document.body.appendChild(container);

    const dims = fitTerminal(terminal, container);
    // width: 670 - 16 padding - 14 scrollbar = 640 / 8 = 80 cols
    // height: 264 - 16 padding = 248 / 16 = 15 rows
    expect(dims).toEqual({ cols: 80, rows: 15 });
    expect(resizeCalls).toEqual([[80, 15]]);

    // Calling again at same dimensions does not trigger duplicate resize
    expect(fitTerminal(terminal, container)).toEqual({ cols: 80, rows: 15 });
    expect(resizeCalls).toHaveLength(1);
  });

  it("falls back to fontSize * 0.6 and lineHeight when cell dimensions are absent", () => {
    const terminal: any = {
      cols: 20,
      rows: 6,
      options: { fontSize: 10, lineHeight: 1.5 },
      resize: (cols: number, rows: number) => {
        terminal.cols = cols;
        terminal.rows = rows;
      },
    };

    const container = document.createElement("div");
    Object.defineProperty(container, "clientWidth", { value: 314 });
    Object.defineProperty(container, "clientHeight", { value: 150 });
    document.body.appendChild(container);

    // cellWidth = 6, cellHeight = 15 -> cols = (314 - 14)/6 = 50, rows = 150/15 = 10
    expect(fitTerminal(terminal, container)).toEqual({ cols: 50, rows: 10 });
  });
});
