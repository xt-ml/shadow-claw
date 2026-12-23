// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 ShadowClaw contributors

import type { X11WindowLike, XServerLike } from "./rootless-x11-presenter.js";

const GX_COPY = 3;
const IS_LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
const patchedFastPathServers = new WeakSet<object>();

interface DrawableLike {
  type?: string;
  id?: number;
  depth?: number;
  width?: number;
  height?: number;
  mapped?: boolean;
  x?: number;
  y?: number;
  raster?: {
    width: number;
    height: number;
    depth?: number;
    data: Uint32Array;
  };
  absX?: () => number;
  absY?: () => number;
  isViewable?: () => boolean;
}

interface RenderPictureLike {
  id?: number;
  type?: string;
  drawable?: DrawableLike;
}

interface GCLike {
  values?: {
    graphicsExposures?: number;
  };
  rasterGC?: () => {
    func?: number;
    planeMask?: number;
    clip?: unknown[] | null;
  };
}

function readInt16LE(body: any, offset: number): number {
  if (typeof body.readInt16LE === "function") {
    return body.readInt16LE(offset);
  }
  return new DataView(body.buffer, body.byteOffset, body.byteLength).getInt16(
    offset,
    true,
  );
}

function readUInt16LE(body: any, offset: number): number {
  if (typeof body.readUInt16LE === "function") {
    return body.readUInt16LE(offset);
  }
  return new DataView(body.buffer, body.byteOffset, body.byteLength).getUint16(
    offset,
    true,
  );
}

function readUInt32LE(body: any, offset: number): number {
  if (typeof body.readUInt32LE === "function") {
    return body.readUInt32LE(offset);
  }
  return new DataView(body.buffer, body.byteOffset, body.byteLength).getUint32(
    offset,
    true,
  );
}

function readUInt8(body: any, offset: number): number {
  if (typeof body.readUInt8 === "function") {
    return body.readUInt8(offset);
  }
  return body[offset] ?? 0;
}

function isFullPlaneMask(
  planeMask: number | undefined,
  depth: number | undefined,
): boolean {
  if (planeMask === undefined) {
    return true;
  }
  const unsigned = planeMask >>> 0;
  if (unsigned === 0xffffffff) {
    return true;
  }
  return depth === 24 && (unsigned & 0x00ffffff) === 0x00ffffff;
}

function lookupDrawableSafe(
  server: XServerLike,
  xid: number,
): DrawableLike | undefined {
  const res = server.resources?.get(xid) as DrawableLike | undefined;
  if (res && (res.type === "window" || res.type === "pixmap")) {
    return res;
  }
  return undefined;
}

function lookupWindowSafe(
  server: XServerLike,
  xid: number,
): X11WindowLike | undefined {
  const res = server.resources?.get(xid) as X11WindowLike | undefined;
  if (res && res.type === "window") {
    return res;
  }
  return undefined;
}

function lookupGCSafe(server: XServerLike, xid: number): GCLike | undefined {
  const res = server.resources?.get(xid) as GCLike | undefined;
  if (res && typeof res.rasterGC === "function") {
    return res;
  }
  return undefined;
}

function lookupRenderPictureSafe(
  server: XServerLike,
  xid: number,
): RenderPictureLike | undefined {
  const res = server.resources?.get(xid) as RenderPictureLike | undefined;
  if (res && res.type === "picture") {
    return res;
  }
  return undefined;
}

function emitSubRectDamage(
  server: XServerLike,
  win: DrawableLike | undefined,
  localX: number,
  localY: number,
  width: number,
  height: number,
): void {
  if (!win || win.type !== "window" || !win.mapped) {
    return;
  }
  if (typeof win.isViewable === "function" && !win.isViewable()) {
    return;
  }
  const winW = win.width ?? win.raster?.width ?? 0;
  const winH = win.height ?? win.raster?.height ?? 0;
  if (winW <= 0 || winH <= 0 || width <= 0 || height <= 0) {
    return;
  }

  let x0 = Math.max(0, localX);
  let y0 = Math.max(0, localY);
  let x1 = Math.min(winW, localX + width);
  let y1 = Math.min(winH, localY + height);
  if (x1 <= x0 || y1 <= y0) {
    return;
  }

  const absX = typeof win.absX === "function" ? win.absX() : (win.x ?? 0);
  const absY = typeof win.absY === "function" ? win.absY() : (win.y ?? 0);
  x0 = Math.max(0, x0 + absX);
  y0 = Math.max(0, y0 + absY);
  x1 = Math.min(server.width, x1 + absX);
  y1 = Math.min(server.height, y1 + absY);
  if (x1 > x0 && y1 > y0) {
    server.emit?.("damage", {
      x: x0,
      y: y0,
      width: x1 - x0,
      height: y1 - y0,
    });
  }
}

function runWithSuppressedDamage<T>(server: XServerLike, fn: () => T): T {
  const origDamageWindow = server.damageWindow;
  if (typeof origDamageWindow !== "function") {
    return fn();
  }
  server.damageWindow = () => {};
  try {
    return fn();
  } finally {
    server.damageWindow = origDamageWindow;
  }
}

function buildNoExposurePacket(
  drawableId: number,
  majorOpcode: number,
): Uint8Array {
  const buf = new Uint8Array(32);
  const dv = new DataView(buf.buffer);
  buf[0] = 14; // NoExposure
  dv.setUint32(4, drawableId >>> 0, true);
  dv.setUint16(8, 0, true); // minor opcode
  buf[10] = majorOpcode & 0xff;
  return buf;
}

function unionRectsFromBody(
  body: any,
  offset: number,
): { x: number; y: number; width: number; height: number } | null {
  const len = body?.byteLength ?? body?.length ?? 0;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let off = offset; off + 8 <= len; off += 8) {
    const rx = readInt16LE(body, off);
    const ry = readInt16LE(body, off + 2);
    const rw = readUInt16LE(body, off + 4);
    const rh = readUInt16LE(body, off + 6);
    if (rw === 0 || rh === 0) {
      continue;
    }
    if (rx < minX) minX = rx;
    if (ry < minY) minY = ry;
    if (rx + rw > maxX) maxX = rx + rw;
    if (ry + rh > maxY) maxY = ry + rh;
  }
  if (maxX <= minX || maxY <= minY) {
    return null;
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

/**
 * Installs idempotent, non-invasive performance patches on a node-x11 XServer:
 * - Intercepts sub-rect damage on ClearArea (61), CopyArea (62),
 *   PolyFillRectangle (70), PutImage (72), and RENDER Composite (8) /
 *   FillRectangles (26) so small updates do not repaint full windows.
 * - Accelerates unclipped GXcopy full-planeMask depth 24/32 ZPixmap PutImage
 *   (72) and in-bounds CopyArea (62) with direct typed-array row copies,
 *   delegating all other cases to stock node-x11 handlers.
 */
export function installX11FastPathPatch(server: XServerLike): void {
  if (patchedFastPathServers.has(server) || !Array.isArray(server.handlers)) {
    return;
  }
  patchedFastPathServers.add(server);

  // ClearArea (61)
  if (typeof server.handlers[61] === "function") {
    const origClearArea = server.handlers[61];
    server.handlers[61] = (client: any, exposures: number, body: any) => {
      const len = body?.byteLength ?? body?.length ?? 0;
      if (len < 12) {
        origClearArea(client, exposures, body);
        return;
      }
      const wid = readUInt32LE(body, 0);
      const win = lookupWindowSafe(server, wid);
      if (!win) {
        origClearArea(client, exposures, body);
        return;
      }
      const x = readInt16LE(body, 4);
      const y = readInt16LE(body, 6);
      let width = readUInt16LE(body, 8);
      let height = readUInt16LE(body, 10);
      if (width === 0) {
        width = Math.max(0, win.width - x);
      }
      if (height === 0) {
        height = Math.max(0, win.height - y);
      }
      runWithSuppressedDamage(server, () => {
        origClearArea(client, exposures, body);
      });
      emitSubRectDamage(server, win, x, y, width, height);
    };
  }

  // PolyFillRectangle (70)
  if (typeof server.handlers[70] === "function") {
    const origPolyFillRect = server.handlers[70];
    server.handlers[70] = (client: any, detail: number, body: any) => {
      const len = body?.byteLength ?? body?.length ?? 0;
      if (len < 8) {
        origPolyFillRect(client, detail, body);
        return;
      }
      const target = lookupDrawableSafe(server, readUInt32LE(body, 0));
      if (!target || target.type !== "window") {
        origPolyFillRect(client, detail, body);
        return;
      }
      const union = unionRectsFromBody(body, 8);
      runWithSuppressedDamage(server, () => {
        origPolyFillRect(client, detail, body);
      });
      if (union) {
        emitSubRectDamage(
          server,
          target,
          union.x,
          union.y,
          union.width,
          union.height,
        );
      }
    };
  }

  // PutImage (72)
  if (typeof server.handlers[72] === "function") {
    const origPutImage = server.handlers[72];
    server.handlers[72] = (client: any, format: number, body: any) => {
      const len = body?.byteLength ?? body?.length ?? 0;
      if (len < 20) {
        origPutImage(client, format, body);
        return;
      }
      const dstId = readUInt32LE(body, 0);
      const gcId = readUInt32LE(body, 4);
      const width = readUInt16LE(body, 8);
      const height = readUInt16LE(body, 10);
      const dstX = readInt16LE(body, 12);
      const dstY = readInt16LE(body, 14);
      const leftPad = readUInt8(body, 16);
      const depth = readUInt8(body, 17);
      const target = lookupDrawableSafe(server, dstId);
      const gc = lookupGCSafe(server, gcId);

      // Fast path: ZPixmap depth 24/32, unclipped GXcopy, full planeMask, leftPad=0
      if (
        format === 2 &&
        leftPad === 0 &&
        target?.raster &&
        gc &&
        (target.depth === 24 || target.depth === 32) &&
        (depth === target.depth || (target.depth === 24 && depth === 32)) &&
        len >= 20 + width * height * 4
      ) {
        const rgc = gc.rasterGC!();
        const func = rgc.func ?? GX_COPY;
        if (
          func === GX_COPY &&
          !rgc.clip &&
          isFullPlaneMask(rgc.planeMask, target.depth)
        ) {
          const dstRaster = target.raster;
          const dstData = dstRaster.data;
          const dstW = dstRaster.width;
          const dstH = dstRaster.height;
          const x0 = Math.max(0, dstX);
          const y0 = Math.max(0, dstY);
          const x1 = Math.min(dstW, dstX + width);
          const y1 = Math.min(dstH, dstY + height);

          if (x1 > x0 && y1 > y0) {
            const mask = target.depth === 32 ? 0xffffffff : 0x00ffffff;
            const srcByteOff = body.byteOffset + 20;
            if (IS_LITTLE_ENDIAN && (srcByteOff & 3) === 0) {
              const src32 = new Uint32Array(
                body.buffer,
                srcByteOff,
                width * height,
              );
              const sx0 = x0 - dstX;
              const copyW = x1 - x0;
              if (mask === 0xffffffff) {
                for (let y = y0; y < y1; y++) {
                  const srcOff = (y - dstY) * width + sx0;
                  dstData.set(
                    src32.subarray(srcOff, srcOff + copyW),
                    y * dstW + x0,
                  );
                }
              } else {
                for (let y = y0; y < y1; y++) {
                  const srcRow = (y - dstY) * width - dstX;
                  const dstRow = y * dstW;
                  for (let x = x0; x < x1; x++) {
                    dstData[dstRow + x] = (src32[srcRow + x] & mask) >>> 0;
                  }
                }
              }
            } else {
              const dv = new DataView(body.buffer, body.byteOffset, len);
              for (let y = y0; y < y1; y++) {
                const srcRowBytes = 20 + (y - dstY) * width * 4;
                const dstRow = y * dstW;
                for (let x = x0; x < x1; x++) {
                  const px = dv.getUint32(srcRowBytes + (x - dstX) * 4, true);
                  dstData[dstRow + x] = (px & mask) >>> 0;
                }
              }
            }
          }

          if (target.type === "window") {
            emitSubRectDamage(server, target, dstX, dstY, width, height);
          }
          return;
        }
      }

      if (target?.type === "window") {
        runWithSuppressedDamage(server, () => {
          origPutImage(client, format, body);
        });
        emitSubRectDamage(server, target, dstX, dstY, width, height);
        return;
      }

      origPutImage(client, format, body);
    };
  }

  // CopyArea (62)
  if (typeof server.handlers[62] === "function") {
    const origCopyArea = server.handlers[62];
    server.handlers[62] = (client: any, detail: number, body: any) => {
      const len = body?.byteLength ?? body?.length ?? 0;
      if (len < 24) {
        origCopyArea(client, detail, body);
        return;
      }
      const src = lookupDrawableSafe(server, readUInt32LE(body, 0));
      const dst = lookupDrawableSafe(server, readUInt32LE(body, 4));
      const gc = lookupGCSafe(server, readUInt32LE(body, 8));
      const srcX = readInt16LE(body, 12);
      const srcY = readInt16LE(body, 14);
      const dstX = readInt16LE(body, 16);
      const dstY = readInt16LE(body, 18);
      const width = readUInt16LE(body, 20);
      const height = readUInt16LE(body, 22);

      // Fast path: in-bounds source, matching depth, unclipped GXcopy, full planeMask
      if (
        src?.raster &&
        dst?.raster &&
        gc &&
        src.depth === dst.depth &&
        srcX >= 0 &&
        srcY >= 0 &&
        srcX + width <= src.raster.width &&
        srcY + height <= src.raster.height
      ) {
        const rgc = gc.rasterGC!();
        const func = rgc.func ?? GX_COPY;
        if (
          func === GX_COPY &&
          !rgc.clip &&
          isFullPlaneMask(rgc.planeMask, dst.depth)
        ) {
          const srcRaster = src.raster;
          const dstRaster = dst.raster;
          const dstData = dstRaster.data;
          const srcData = srcRaster.data;
          const srcW = srcRaster.width;
          const dstW = dstRaster.width;

          let sx = srcX;
          let sy = srcY;
          let dx = dstX;
          let dy = dstY;
          let cw = width;
          let ch = height;

          if (dx < 0) {
            sx -= dx;
            cw += dx;
            dx = 0;
          }
          if (dy < 0) {
            sy -= dy;
            ch += dy;
            dy = 0;
          }
          if (dx + cw > dstRaster.width) {
            cw = dstRaster.width - dx;
          }
          if (dy + ch > dstRaster.height) {
            ch = dstRaster.height - dy;
          }

          if (cw > 0 && ch > 0) {
            if (srcRaster === dstRaster) {
              if (dy > sy) {
                for (let row = ch - 1; row >= 0; row--) {
                  const sStart = (sy + row) * srcW + sx;
                  dstData.copyWithin(
                    (dy + row) * dstW + dx,
                    sStart,
                    sStart + cw,
                  );
                }
              } else {
                for (let row = 0; row < ch; row++) {
                  const sStart = (sy + row) * srcW + sx;
                  dstData.copyWithin(
                    (dy + row) * dstW + dx,
                    sStart,
                    sStart + cw,
                  );
                }
              }
            } else {
              for (let row = 0; row < ch; row++) {
                const sStart = (sy + row) * srcW + sx;
                dstData.set(
                  srcData.subarray(sStart, sStart + cw),
                  (dy + row) * dstW + dx,
                );
              }
            }
          }

          if (gc.values?.graphicsExposures) {
            client?.sendEvent?.(buildNoExposurePacket(dst.id ?? 0, 62));
          }
          if (dst.type === "window") {
            emitSubRectDamage(server, dst, dstX, dstY, width, height);
          }
          return;
        }
      }

      if (dst?.type === "window") {
        runWithSuppressedDamage(server, () => {
          origCopyArea(client, detail, body);
        });
        emitSubRectDamage(server, dst, dstX, dstY, width, height);
        return;
      }

      origCopyArea(client, detail, body);
    };
  }

  // RENDER extension: Composite (minor 8) & FillRectangles (minor 26)
  const renderExt = (
    server as XServerLike & {
      extensions?: Map<
        string,
        { handleRequest?: (client: any, minor: number, body: any) => void }
      >;
    }
  ).extensions?.get("RENDER");
  if (renderExt && typeof renderExt.handleRequest === "function") {
    const origRenderHandle = renderExt.handleRequest;
    renderExt.handleRequest = function (client: any, minor: number, body: any) {
      const len = body?.byteLength ?? body?.length ?? 0;
      if (minor === 8 && len >= 32) {
        const dstPict = lookupRenderPictureSafe(server, readUInt32LE(body, 12));
        if (dstPict?.drawable?.type === "window") {
          const dstX = readInt16LE(body, 24);
          const dstY = readInt16LE(body, 26);
          const w = readUInt16LE(body, 28);
          const h = readUInt16LE(body, 30);
          runWithSuppressedDamage(server, () => {
            origRenderHandle.call(this, client, minor, body);
          });
          emitSubRectDamage(server, dstPict.drawable, dstX, dstY, w, h);
          return;
        }
      } else if (minor === 26 && len >= 16) {
        const dstPict = lookupRenderPictureSafe(server, readUInt32LE(body, 4));
        if (dstPict?.drawable?.type === "window") {
          const union = unionRectsFromBody(body, 16);
          runWithSuppressedDamage(server, () => {
            origRenderHandle.call(this, client, minor, body);
          });
          if (union) {
            emitSubRectDamage(
              server,
              dstPict.drawable,
              union.x,
              union.y,
              union.width,
              union.height,
            );
          }
          return;
        }
      }
      return origRenderHandle.call(this, client, minor, body);
    };
  }
}
