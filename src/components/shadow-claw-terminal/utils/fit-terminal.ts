import type { Terminal } from "@xterm/xterm";

const MIN_COLS = 20;
const MIN_ROWS = 6;
const DEFAULT_SCROLLBAR_WIDTH_PX = 14;
const DEFAULT_FONT_SIZE_PX = 13;
const DEFAULT_LINE_HEIGHT = 1.25;

export interface TerminalDimensions {
  cols: number;
  rows: number;
}

/**
 * Compute terminal grid dimensions from container pixel size and cell metrics.
 */
export function computeTerminalDimensions(
  containerWidth: number,
  containerHeight: number,
  cellWidth: number,
  cellHeight: number,
  scrollbarWidth: number = DEFAULT_SCROLLBAR_WIDTH_PX,
): TerminalDimensions | null {
  if (
    !Number.isFinite(containerWidth) ||
    !Number.isFinite(containerHeight) ||
    !Number.isFinite(cellWidth) ||
    !Number.isFinite(cellHeight) ||
    containerWidth <= 0 ||
    containerHeight <= 0 ||
    cellWidth <= 0 ||
    cellHeight <= 0
  ) {
    return null;
  }

  const usableWidth = Math.max(0, containerWidth - scrollbarWidth);
  return {
    cols: Math.max(MIN_COLS, Math.floor(usableWidth / cellWidth)),
    rows: Math.max(MIN_ROWS, Math.floor(containerHeight / cellHeight)),
  };
}

function readCellMetrics(terminal: Terminal): {
  width: number;
  height: number;
} {
  const anyTerm = terminal as unknown as {
    dimensions?: { css?: { cell?: { width?: number; height?: number } } };
    _core?: {
      _renderService?: {
        dimensions?: { css?: { cell?: { width?: number; height?: number } } };
      };
    };
    options?: { fontSize?: number; lineHeight?: number };
  };

  const cell =
    anyTerm.dimensions?.css?.cell ??
    anyTerm._core?._renderService?.dimensions?.css?.cell;

  if (
    cell &&
    typeof cell.width === "number" &&
    cell.width > 0 &&
    typeof cell.height === "number" &&
    cell.height > 0
  ) {
    return { width: cell.width, height: cell.height };
  }

  const fontSize =
    typeof anyTerm.options?.fontSize === "number" &&
    anyTerm.options.fontSize > 0
      ? anyTerm.options.fontSize
      : DEFAULT_FONT_SIZE_PX;
  const lineHeight =
    typeof anyTerm.options?.lineHeight === "number" &&
    anyTerm.options.lineHeight > 0
      ? anyTerm.options.lineHeight
      : DEFAULT_LINE_HEIGHT;

  return {
    width: fontSize * 0.6,
    height: fontSize * lineHeight,
  };
}

/**
 * Resize an xterm.js Terminal instance to fill `container` cleanly.
 */
export function fitTerminal(
  terminal: Terminal,
  container: HTMLElement,
): TerminalDimensions | null {
  const view = container.ownerDocument?.defaultView;
  const style = view?.getComputedStyle?.(container);

  const paddingX = style
    ? (parseFloat(style.paddingLeft) || 0) +
      (parseFloat(style.paddingRight) || 0)
    : 0;
  const paddingY = style
    ? (parseFloat(style.paddingTop) || 0) +
      (parseFloat(style.paddingBottom) || 0)
    : 0;

  const innerWidth = Math.max(0, container.clientWidth - paddingX);
  const innerHeight = Math.max(0, container.clientHeight - paddingY);
  const cell = readCellMetrics(terminal);

  const dims = computeTerminalDimensions(
    innerWidth,
    innerHeight,
    cell.width,
    cell.height,
  );
  if (!dims) {
    return null;
  }

  if (terminal.cols !== dims.cols || terminal.rows !== dims.rows) {
    terminal.resize(dims.cols, dims.rows);
  }

  return dims;
}
