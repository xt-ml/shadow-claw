// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 ShadowClaw contributors

import { bytesToBase64 } from "../../../utils/base64.js";
import type { X11WindowLike, XServerLike } from "./rootless-x11-presenter.js";

export interface X11CursorCacheEntry {
  version: number;
  css: string;
}

interface X11CursorResource {
  type?: string;
  id?: number;
  source?: number;
  mask?: number;
  sourceChar?: number;
  fore?: [number, number, number];
  back?: [number, number, number];
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  pixels?: Uint32Array;
  frames?: Array<{ cursor: number; delay?: number }>;
  _sourceWidth?: number;
  _sourceHeight?: number;
  _sourcePixels?: Uint32Array;
  _maskPixels?: Uint32Array | null;
  _cursorVersion?: number;
}

interface X11PixmapLike {
  type?: string;
  raster?: {
    width: number;
    height: number;
    data: Uint32Array;
  };
}

/**
 * Standard X11 cursorfont.h glyph indices mapped to CSS cursor keywords.
 */
export const X11_GLYPH_CURSOR_TO_CSS: Readonly<Record<number, string>> = {
  0: "default", // XC_X_cursor
  2: "default", // XC_arrow
  12: "nesw-resize", // XC_bottom_left_corner
  14: "nwse-resize", // XC_bottom_right_corner
  16: "ns-resize", // XC_bottom_side
  24: "default", // XC_center_ptr
  26: "wait", // XC_clock
  30: "crosshair", // XC_cross
  34: "crosshair", // XC_crosshair
  42: "ns-resize", // XC_double_arrow
  52: "move", // XC_fleur
  58: "pointer", // XC_hand1
  60: "pointer", // XC_hand2
  68: "default", // XC_left_ptr
  70: "ew-resize", // XC_left_side
  88: "not-allowed", // XC_pirate
  92: "help", // XC_question_arrow
  96: "ew-resize", // XC_right_side
  108: "ew-resize", // XC_sb_h_double_arrow
  116: "ns-resize", // XC_sb_v_double_arrow
  120: "nwse-resize", // XC_sizing
  130: "crosshair", // XC_tcross
  132: "default", // XC_top_left_arrow
  134: "nwse-resize", // XC_top_left_corner
  136: "nesw-resize", // XC_top_right_corner
  138: "ns-resize", // XC_top_side
  150: "wait", // XC_watch
  152: "text", // XC_xterm
};

const MAX_NATIVE_CURSOR_DIM = 128;
const DOWNSCALED_CURSOR_DIM = 64;
const CW_CURSOR = 0x00004000;
const PNG_SIGNATURE = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array, start = 0, end = bytes.length): number {
  let c = 0xffffffff;
  for (let i = start; i < end; i++) {
    c = CRC_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function adler32(bytes: Uint8Array): number {
  let s1 = 1;
  let s2 = 0;
  const MOD = 65521;
  for (let i = 0; i < bytes.length; i++) {
    s1 += bytes[i]!;
    if (s1 >= MOD) s1 -= MOD;
    s2 += s1;
    if (s2 >= MOD) s2 -= MOD;
  }
  return ((s2 << 16) | s1) >>> 0;
}

function writeChunk(
  out: Uint8Array,
  offset: number,
  type: string,
  data: Uint8Array,
): number {
  const dv = new DataView(out.buffer, out.byteOffset, out.byteLength);
  dv.setUint32(offset, data.length >>> 0, false);
  out[offset + 4] = type.charCodeAt(0);
  out[offset + 5] = type.charCodeAt(1);
  out[offset + 6] = type.charCodeAt(2);
  out[offset + 7] = type.charCodeAt(3);
  if (data.length > 0) {
    out.set(data, offset + 8);
  }
  const crc = crc32(out, offset + 4, offset + 8 + data.length);
  dv.setUint32(offset + 8 + data.length, crc, false);
  return offset + 12 + data.length;
}

/**
 * Encodes a straight-RGBA pixel buffer into a `data:image/png;base64,...` URI
 * using zero-dependency stored DEFLATE blocks.
 */
export function encodeRgbaToPngDataUri(
  rgba: Uint8Array,
  width: number,
  height: number,
): string {
  const w = Math.max(1, width | 0);
  const h = Math.max(1, height | 0);
  const rowBytes = w * 4;
  const rawLen = h * (1 + rowBytes);
  const raw = new Uint8Array(rawLen);
  for (let y = 0; y < h; y++) {
    const dstOff = y * (1 + rowBytes);
    raw[dstOff] = 0; // filter: None
    raw.set(rgba.subarray(y * rowBytes, (y + 1) * rowBytes), dstOff + 1);
  }

  const maxBlock = 65535;
  const blockCount = Math.max(1, Math.ceil(rawLen / maxBlock));
  const idatPayload = new Uint8Array(2 + blockCount * 5 + rawLen + 4);
  idatPayload[0] = 0x78;
  idatPayload[1] = 0x01;

  let p = 2;
  let srcOff = 0;
  for (let b = 0; b < blockCount; b++) {
    const isFinal = b === blockCount - 1;
    const len = Math.min(maxBlock, rawLen - srcOff);
    const nlen = ~len & 0xffff;
    idatPayload[p++] = isFinal ? 0x01 : 0x00;
    idatPayload[p++] = len & 0xff;
    idatPayload[p++] = (len >>> 8) & 0xff;
    idatPayload[p++] = nlen & 0xff;
    idatPayload[p++] = (nlen >>> 8) & 0xff;
    if (len > 0) {
      idatPayload.set(raw.subarray(srcOff, srcOff + len), p);
      p += len;
      srcOff += len;
    }
  }

  const adler = adler32(raw);
  idatPayload[p++] = (adler >>> 24) & 0xff;
  idatPayload[p++] = (adler >>> 16) & 0xff;
  idatPayload[p++] = (adler >>> 8) & 0xff;
  idatPayload[p++] = adler & 0xff;

  const ihdr = new Uint8Array(13);
  const ihdrDv = new DataView(ihdr.buffer);
  ihdrDv.setUint32(0, w >>> 0, false);
  ihdrDv.setUint32(4, h >>> 0, false);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const totalBytes =
    PNG_SIGNATURE.length + (12 + ihdr.length) + (12 + idatPayload.length) + 12;
  const png = new Uint8Array(totalBytes);
  png.set(PNG_SIGNATURE, 0);
  let off = PNG_SIGNATURE.length;
  off = writeChunk(png, off, "IHDR", ihdr);
  off = writeChunk(png, off, "IDAT", idatPayload);
  writeChunk(png, off, "IEND", new Uint8Array(0));

  return `data:image/png;base64,${bytesToBase64(png)}`;
}

function clampAndScaleCursorRgba(
  rgba: Uint8Array,
  width: number,
  height: number,
  hotX: number,
  hotY: number,
): {
  rgba: Uint8Array;
  width: number;
  height: number;
  hotX: number;
  hotY: number;
} {
  if (width <= MAX_NATIVE_CURSOR_DIM && height <= MAX_NATIVE_CURSOR_DIM) {
    return {
      rgba,
      width,
      height,
      hotX: Math.max(0, Math.min(width - 1, hotX | 0)),
      hotY: Math.max(0, Math.min(height - 1, hotY | 0)),
    };
  }
  const scale = Math.min(
    DOWNSCALED_CURSOR_DIM / width,
    DOWNSCALED_CURSOR_DIM / height,
  );
  const dstW = Math.max(1, Math.round(width * scale));
  const dstH = Math.max(1, Math.round(height * scale));
  const out = new Uint8Array(dstW * dstH * 4);
  for (let y = 0; y < dstH; y++) {
    const sy = Math.min(height - 1, Math.floor((y * height) / dstH));
    for (let x = 0; x < dstW; x++) {
      const sx = Math.min(width - 1, Math.floor((x * width) / dstW));
      const si = (sy * width + sx) * 4;
      const di = (y * dstW + x) * 4;
      out[di] = rgba[si]!;
      out[di + 1] = rgba[si + 1]!;
      out[di + 2] = rgba[si + 2]!;
      out[di + 3] = rgba[si + 3]!;
    }
  }
  return {
    rgba: out,
    width: dstW,
    height: dstH,
    hotX: Math.max(0, Math.min(dstW - 1, Math.round(hotX * scale))),
    hotY: Math.max(0, Math.min(dstH - 1, Math.round(hotY * scale))),
  };
}

function readU32LE(body: any, offset: number): number {
  if (!body || body.byteLength < offset + 4) return 0;
  if (typeof body.readUInt32LE === "function") {
    return body.readUInt32LE(offset);
  }
  return new DataView(body.buffer, body.byteOffset, body.byteLength).getUint32(
    offset,
    true,
  );
}

const patchedCursorServers = new WeakSet<object>();

/**
 * Installs idempotent cursor lifecycle hooks on a `node-x11` `XServer` so:
 * - Core `CreateCursor` (93) snapshots 1-bit source/mask pixmap pixels before `FreePixmap`.
 * - `RecolorCursor` (96) bumps cursor version for cache invalidation.
 * - `ChangeWindowAttributes` (2, `CWCursor`), `GrabPointer` (26), `UngrabPointer` (27),
 *   and `ChangeActivePointerGrab` (30) invoke `onCursorMutated`.
 */
export function installX11CursorPatch(
  server: XServerLike,
  onCursorMutated: (windowId?: number) => void,
): void {
  if (
    !server ||
    patchedCursorServers.has(server) ||
    !Array.isArray(server.handlers)
  ) {
    return;
  }
  patchedCursorServers.add(server);

  if (typeof server.handlers[93] === "function") {
    const origCreateCursor = server.handlers[93];
    server.handlers[93] = (client: any, detail: number, body: any) => {
      const cid = readU32LE(body, 0);
      const srcId = readU32LE(body, 4);
      const maskId = readU32LE(body, 8);
      const srcRes = server.resources?.get(srcId) as X11PixmapLike | undefined;
      const maskRes =
        maskId !== 0
          ? (server.resources?.get(maskId) as X11PixmapLike | undefined)
          : undefined;
      const srcRaster = srcRes?.raster;
      const maskRaster = maskRes?.raster;
      origCreateCursor(client, detail, body);
      const cursorRes = server.resources?.get(cid) as
        X11CursorResource | undefined;
      if (cursorRes && srcRaster?.data) {
        cursorRes._sourceWidth = srcRaster.width;
        cursorRes._sourceHeight = srcRaster.height;
        cursorRes._sourcePixels = srcRaster.data.slice();
        cursorRes._maskPixels = maskRaster?.data
          ? maskRaster.data.slice()
          : null;
        cursorRes._cursorVersion = 1;
      }
    };
  }

  if (typeof server.handlers[96] === "function") {
    const origRecolorCursor = server.handlers[96];
    server.handlers[96] = (client: any, detail: number, body: any) => {
      const cid = readU32LE(body, 0);
      origRecolorCursor(client, detail, body);
      const cursorRes = server.resources?.get(cid) as
        X11CursorResource | undefined;
      if (cursorRes) {
        cursorRes._cursorVersion = (cursorRes._cursorVersion ?? 0) + 1;
      }
      onCursorMutated();
    };
  }

  if (typeof server.handlers[2] === "function") {
    const origChangeWinAttrs = server.handlers[2];
    server.handlers[2] = (client: any, detail: number, body: any) => {
      const wid = readU32LE(body, 0);
      const bitmask = readU32LE(body, 4);
      origChangeWinAttrs(client, detail, body);
      if ((bitmask & CW_CURSOR) !== 0) {
        onCursorMutated(wid);
      }
    };
  }

  for (const opcode of [26, 27, 30] as const) {
    if (typeof server.handlers[opcode] === "function") {
      const origHandler = server.handlers[opcode];
      server.handlers[opcode] = (client: any, detail: number, body: any) => {
        origHandler(client, detail, body);
        onCursorMutated();
      };
    }
  }
}

/**
 * Resolves the effective X11 cursor resource ID for `win`, honoring an active
 * pointer grab cursor first and otherwise walking up the window ancestor chain.
 */
export function resolveEffectiveWindowCursorId(
  server: XServerLike,
  win: X11WindowLike | undefined,
): number {
  const grabCursor = server.grabs?.pointer?.cursor;
  if (typeof grabCursor === "number" && grabCursor !== 0) {
    return grabCursor;
  }
  for (let cur: X11WindowLike | null | undefined = win; cur; cur = cur.parent) {
    if (typeof cur.cursor === "number" && cur.cursor !== 0) {
      return cur.cursor;
    }
  }
  return 0;
}

function buildRgbaFromRenderCursor(
  cursor: X11CursorResource,
): { rgba: Uint8Array; width: number; height: number } | null {
  const width = cursor.width ?? 0;
  const height = cursor.height ?? 0;
  const pixels = cursor.pixels;
  if (!pixels || width <= 0 || height <= 0 || pixels.length < width * height) {
    return null;
  }
  const rgba = new Uint8Array(width * height * 4);
  let hasVisiblePixel = false;
  for (let i = 0; i < width * height; i++) {
    const px = pixels[i]!;
    const a = (px >>> 24) & 0xff;
    const o = i * 4;
    if (a === 0) {
      rgba[o] = 0;
      rgba[o + 1] = 0;
      rgba[o + 2] = 0;
      rgba[o + 3] = 0;
      continue;
    }
    hasVisiblePixel = true;
    const pr = (px >>> 16) & 0xff;
    const pg = (px >>> 8) & 0xff;
    const pb = px & 0xff;
    if (a === 255) {
      rgba[o] = pr;
      rgba[o + 1] = pg;
      rgba[o + 2] = pb;
    } else {
      rgba[o] = Math.min(255, Math.round((pr * 255) / a));
      rgba[o + 1] = Math.min(255, Math.round((pg * 255) / a));
      rgba[o + 2] = Math.min(255, Math.round((pb * 255) / a));
    }
    rgba[o + 3] = a;
  }
  return hasVisiblePixel ? { rgba, width, height } : null;
}

function buildRgbaFromCoreCursor(
  server: XServerLike,
  cursor: X11CursorResource,
): { rgba: Uint8Array; width: number; height: number } | null {
  let width = cursor._sourceWidth ?? 0;
  let height = cursor._sourceHeight ?? 0;
  let srcPixels = cursor._sourcePixels;
  let maskPixels = cursor._maskPixels;

  if (!srcPixels && typeof cursor.source === "number") {
    const srcRes = server.resources?.get(cursor.source) as
      X11PixmapLike | undefined;
    if (srcRes?.raster?.data) {
      width = srcRes.raster.width;
      height = srcRes.raster.height;
      srcPixels = srcRes.raster.data;
    }
  }
  if (
    maskPixels === undefined &&
    typeof cursor.mask === "number" &&
    cursor.mask !== 0
  ) {
    const maskRes = server.resources?.get(cursor.mask) as
      X11PixmapLike | undefined;
    maskPixels = maskRes?.raster?.data ?? null;
  }

  if (
    !srcPixels ||
    width <= 0 ||
    height <= 0 ||
    srcPixels.length < width * height
  ) {
    return null;
  }

  const fore = cursor.fore ?? [0, 0, 0];
  const back = cursor.back ?? [65535, 65535, 65535];
  const fr = (fore[0] >>> 8) & 0xff;
  const fg = (fore[1] >>> 8) & 0xff;
  const fb = (fore[2] >>> 8) & 0xff;
  const br = (back[0] >>> 8) & 0xff;
  const bg = (back[1] >>> 8) & 0xff;
  const bb = (back[2] >>> 8) & 0xff;

  const rgba = new Uint8Array(width * height * 4);
  let hasVisiblePixel = false;
  for (let i = 0; i < width * height; i++) {
    const maskSet = !maskPixels || maskPixels[i] !== 0;
    const o = i * 4;
    if (!maskSet) {
      rgba[o] = 0;
      rgba[o + 1] = 0;
      rgba[o + 2] = 0;
      rgba[o + 3] = 0;
      continue;
    }
    hasVisiblePixel = true;
    const srcSet = srcPixels[i] !== 0;
    if (srcSet) {
      rgba[o] = fr;
      rgba[o + 1] = fg;
      rgba[o + 2] = fb;
    } else {
      rgba[o] = br;
      rgba[o + 1] = bg;
      rgba[o + 2] = bb;
    }
    rgba[o + 3] = 255;
  }
  return hasVisiblePixel ? { rgba, width, height } : null;
}

/**
 * Resolves an X11 cursor resource ID to a CSS `cursor` string using a `WeakMap`
 * keyed by cursor resource identity for O(1) hot-path lookups.
 */
export function resolveX11CursorCss(
  server: XServerLike,
  cursorId: number,
  cache: WeakMap<object, X11CursorCacheEntry>,
  visited?: Set<number>,
): string {
  if (!cursorId || !server.resources) {
    return "";
  }
  const cursor = server.resources.get(cursorId) as
    X11CursorResource | undefined;
  if (!cursor || cursor.type !== "cursor") {
    return "";
  }

  const version = cursor._cursorVersion ?? 0;
  const cached = cache.get(cursor);
  if (cached && cached.version === version) {
    return cached.css;
  }

  let css = "";
  if (typeof cursor.sourceChar === "number") {
    css = X11_GLYPH_CURSOR_TO_CSS[cursor.sourceChar] ?? "default";
  } else if (Array.isArray(cursor.frames) && cursor.frames.length > 0) {
    const seen = visited ?? new Set<number>();
    if (!seen.has(cursorId)) {
      seen.add(cursorId);
      for (const frame of cursor.frames) {
        if (
          frame &&
          typeof frame.cursor === "number" &&
          !seen.has(frame.cursor)
        ) {
          const resolved = resolveX11CursorCss(
            server,
            frame.cursor,
            cache,
            seen,
          );
          if (resolved) {
            css = resolved;
            break;
          }
        }
      }
    }
  } else {
    const raw =
      cursor.pixels instanceof Uint32Array
        ? buildRgbaFromRenderCursor(cursor)
        : buildRgbaFromCoreCursor(server, cursor);
    if (raw) {
      const scaled = clampAndScaleCursorRgba(
        raw.rgba,
        raw.width,
        raw.height,
        cursor.x ?? 0,
        cursor.y ?? 0,
      );
      const uri = encodeRgbaToPngDataUri(
        scaled.rgba,
        scaled.width,
        scaled.height,
      );
      css = `url("${uri}") ${scaled.hotX} ${scaled.hotY}, auto`;
    }
  }

  cache.set(cursor, { version, css });
  return css;
}
