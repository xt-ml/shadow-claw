import { jest } from "@jest/globals";
import { createRequire } from "node:module";
import {
  X11_GLYPH_CURSOR_TO_CSS,
  encodeRgbaToPngDataUri,
  installX11CursorPatch,
  resolveEffectiveWindowCursorId,
  resolveX11CursorCss,
  type X11CursorCacheEntry,
} from "./x11-cursor.js";

const require = createRequire(import.meta.url);
const { XServer } = require("x11/lib/xserver");

function decodePngDataUri(uri: string): {
  width: number;
  height: number;
  bytes: Uint8Array;
} {
  const prefix = "data:image/png;base64,";
  expect(uri.startsWith(prefix)).toBe(true);
  const b64 = uri.slice(prefix.length);
  const bytes = Uint8Array.from(Buffer.from(b64, "base64"));
  // PNG signature: 89 50 4E 47 0D 0A 1A 0A
  expect(Array.from(bytes.subarray(0, 8))).toEqual([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  ]);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // IHDR chunk starts at offset 8
  expect(
    String.fromCharCode(bytes[12]!, bytes[13]!, bytes[14]!, bytes[15]!),
  ).toBe("IHDR");
  const width = dv.getUint32(16, false);
  const height = dv.getUint32(20, false);
  // IEND chunk at end (12 bytes)
  const iendOff = bytes.length - 12;
  expect(
    String.fromCharCode(
      bytes[iendOff + 4]!,
      bytes[iendOff + 5]!,
      bytes[iendOff + 6]!,
      bytes[iendOff + 7]!,
    ),
  ).toBe("IEND");
  return { width, height, bytes };
}

function makeBody(bytes: Uint8Array): Uint8Array & {
  readUInt32LE: (o: number) => number;
  readUInt16LE: (o: number) => number;
  readInt16LE: (o: number) => number;
  readUInt8: (o: number) => number;
} {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const b = bytes as any;
  b.readUInt32LE = (o: number) => dv.getUint32(o, true);
  b.readUInt16LE = (o: number) => dv.getUint16(o, true);
  b.readInt16LE = (o: number) => dv.getInt16(o, true);
  b.readUInt8 = (o: number) => dv.getUint8(o);
  return b;
}

describe("x11-cursor", () => {
  it("maps standard X11 cursorfont glyph IDs to CSS cursor keywords", () => {
    expect(X11_GLYPH_CURSOR_TO_CSS[0]).toBe("default");
    expect(X11_GLYPH_CURSOR_TO_CSS[2]).toBe("default");
    expect(X11_GLYPH_CURSOR_TO_CSS[68]).toBe("default");
    expect(X11_GLYPH_CURSOR_TO_CSS[152]).toBe("text");
    expect(X11_GLYPH_CURSOR_TO_CSS[58]).toBe("pointer");
    expect(X11_GLYPH_CURSOR_TO_CSS[60]).toBe("pointer");
    expect(X11_GLYPH_CURSOR_TO_CSS[52]).toBe("move");
    expect(X11_GLYPH_CURSOR_TO_CSS[150]).toBe("wait");
    expect(X11_GLYPH_CURSOR_TO_CSS[88]).toBe("not-allowed");
    expect(X11_GLYPH_CURSOR_TO_CSS[108]).toBe("ew-resize");
    expect(X11_GLYPH_CURSOR_TO_CSS[116]).toBe("ns-resize");
    expect(X11_GLYPH_CURSOR_TO_CSS[134]).toBe("nwse-resize");
    expect(X11_GLYPH_CURSOR_TO_CSS[136]).toBe("nesw-resize");

    const server = new XServer({ width: 800, height: 600 });
    const cache = new WeakMap<object, X11CursorCacheEntry>();
    server.resources.set(0x200010, {
      type: "cursor",
      id: 0x200010,
      sourceChar: 152,
    });
    expect(resolveX11CursorCss(server, 0x200010, cache)).toBe("text");
    // Unmapped glyph falls back to default
    server.resources.set(0x200011, {
      type: "cursor",
      id: 0x200011,
      sourceChar: 999,
    });
    expect(resolveX11CursorCss(server, 0x200011, cache)).toBe("default");
    expect(resolveX11CursorCss(server, 0, cache)).toBe("");
  });

  it("encodes RGBA buffers into valid PNG data URIs", () => {
    const rgba = new Uint8Array([
      255, 0, 0, 255, 0, 255, 0, 128, 0, 0, 255, 255, 255, 255, 255, 0,
    ]);
    const uri = encodeRgbaToPngDataUri(rgba, 2, 2);
    const decoded = decodePngDataUri(uri);
    expect(decoded.width).toBe(2);
    expect(decoded.height).toBe(2);
  });

  it("resolves RENDER ARGB32 cursors with unpremultiplication, caching, transparent guard, and oversized clamping", () => {
    const server = new XServer({ width: 800, height: 600 });
    const cache = new WeakMap<object, X11CursorCacheEntry>();

    // Semi-transparent red premultiplied ARGB32 (a=128, r=128, g=0, b=0)
    const pixels = new Uint32Array([
      0x80800000, 0xffffffff, 0x00000000, 0xff00ff00,
    ]);
    const cursorObj = {
      type: "cursor",
      id: 0x200020,
      width: 2,
      height: 2,
      x: 1,
      y: 1,
      pixels,
    };
    server.resources.set(0x200020, cursorObj);

    const css1 = resolveX11CursorCss(server, 0x200020, cache);
    expect(css1).toMatch(/^url\("data:image\/png;base64,[^"]+"\) 1 1, auto$/);
    const uriMatch = css1.match(/^url\("([^"]+)"\)/);
    expect(uriMatch).not.toBeNull();
    const decoded = decodePngDataUri(uriMatch![1]!);
    expect(decoded.width).toBe(2);
    expect(decoded.height).toBe(2);

    // Cache hit returns identical string without re-encoding
    const css2 = resolveX11CursorCss(server, 0x200020, cache);
    expect(css2).toBe(css1);

    // Fully transparent cursor returns "" so browser pointer stays visible
    server.resources.set(0x200021, {
      type: "cursor",
      id: 0x200021,
      width: 2,
      height: 2,
      x: 0,
      y: 0,
      pixels: new Uint32Array([0, 0, 0, 0]),
    });
    expect(resolveX11CursorCss(server, 0x200021, cache)).toBe("");

    // Oversized cursor (> 128x128) is downscaled to <= 64x64 with proportional hotspot
    const bigPixels = new Uint32Array(256 * 256);
    bigPixels.fill(0xff112233);
    server.resources.set(0x200022, {
      type: "cursor",
      id: 0x200022,
      width: 256,
      height: 256,
      x: 128,
      y: 64,
      pixels: bigPixels,
    });
    const bigCss = resolveX11CursorCss(server, 0x200022, cache);
    const bigUri = bigCss.match(/^url\("([^"]+)"\)\s+(\d+)\s+(\d+), auto$/);
    expect(bigUri).not.toBeNull();
    const bigDecoded = decodePngDataUri(bigUri![1]!);
    expect(bigDecoded.width).toBe(64);
    expect(bigDecoded.height).toBe(64);
    expect(Number(bigUri![2])).toBe(32);
    expect(Number(bigUri![3])).toBe(16);
  });

  it("snapshots core CreateCursor 1-bit pixmaps before FreePixmap and invalidates cache on RecolorCursor", () => {
    const server = new XServer({ width: 800, height: 600 });
    const onMutated = jest.fn();
    installX11CursorPatch(server, onMutated);
    installX11CursorPatch(server, onMutated); // idempotent

    const client = {
      resourceBase: 0x200000,
      resourceMask: 0x1fffff,
      alive: true,
      ready: true,
      send: jest.fn(),
      sendEvent: jest.fn(),
      startReply: () => Buffer.alloc(32),
    };

    const rootId = server.root.id;
    // CreatePixmap (53): depth=1, pid=0x200001, drawable=root, 2x2
    const makeCreatePixmapBody = (pid: number) => {
      const b = Buffer.alloc(12);
      b.writeUInt32LE(pid, 0);
      b.writeUInt32LE(rootId, 4);
      b.writeUInt16LE(2, 8);
      b.writeUInt16LE(2, 10);
      return makeBody(b);
    };
    server.handlers[53](client, 1, makeCreatePixmapBody(0x200001));
    server.handlers[53](client, 1, makeCreatePixmapBody(0x200002));

    const srcPixmap = server.resources.get(0x200001);
    const maskPixmap = server.resources.get(0x200002);
    srcPixmap.raster.data.set([1, 0, 1, 0]);
    maskPixmap.raster.data.set([1, 1, 1, 0]);

    // CreateCursor (93): cid=0x200003, src=0x200001, mask=0x200002, fore=0,0,0, back=65535,65535,65535, x=1, y=0
    const ccBody = Buffer.alloc(28);
    ccBody.writeUInt32LE(0x200003, 0);
    ccBody.writeUInt32LE(0x200001, 4);
    ccBody.writeUInt32LE(0x200002, 8);
    ccBody.writeUInt16LE(0, 12);
    ccBody.writeUInt16LE(0, 14);
    ccBody.writeUInt16LE(0, 16);
    ccBody.writeUInt16LE(65535, 18);
    ccBody.writeUInt16LE(65535, 20);
    ccBody.writeUInt16LE(65535, 22);
    ccBody.writeUInt16LE(1, 24);
    ccBody.writeUInt16LE(0, 26);
    server.handlers[93](client, 0, makeBody(ccBody));

    // FreePixmap (54) for both pixmaps before resolving the cursor
    const freeBody1 = Buffer.alloc(4);
    freeBody1.writeUInt32LE(0x200001, 0);
    server.handlers[54](client, 0, makeBody(freeBody1));
    const freeBody2 = Buffer.alloc(4);
    freeBody2.writeUInt32LE(0x200002, 0);
    server.handlers[54](client, 0, makeBody(freeBody2));

    const cache = new WeakMap<object, X11CursorCacheEntry>();
    const cssBefore = resolveX11CursorCss(server, 0x200003, cache);
    expect(cssBefore).toMatch(
      /^url\("data:image\/png;base64,[^"]+"\) 1 0, auto$/,
    );

    // RecolorCursor (96) invalidates cache and triggers onMutated
    const rcBody = Buffer.alloc(16);
    rcBody.writeUInt32LE(0x200003, 0);
    rcBody.writeUInt16LE(65535, 4);
    rcBody.writeUInt16LE(0, 6);
    rcBody.writeUInt16LE(0, 8);
    rcBody.writeUInt16LE(0, 10);
    rcBody.writeUInt16LE(65535, 12);
    rcBody.writeUInt16LE(0, 14);
    server.handlers[96](client, 0, makeBody(rcBody));

    expect(onMutated).toHaveBeenCalledTimes(1);
    const cssAfter = resolveX11CursorCss(server, 0x200003, cache);
    expect(cssAfter).not.toBe(cssBefore);
    expect(cssAfter).toMatch(
      /^url\("data:image\/png;base64,[^"]+"\) 1 0, auto$/,
    );
  });

  it("resolves CreateAnimCursor frames and inherits cursor from parent window or active pointer grab", () => {
    const server = new XServer({ width: 800, height: 600 });
    const cache = new WeakMap<object, X11CursorCacheEntry>();

    server.resources.set(0x200030, {
      type: "cursor",
      id: 0x200030,
      sourceChar: 58, // pointer
    });
    server.resources.set(0x200031, {
      type: "cursor",
      id: 0x200031,
      frames: [{ cursor: 0x200030, delay: 100 }],
    });
    expect(resolveX11CursorCss(server, 0x200031, cache)).toBe("pointer");

    const parent = {
      id: 10,
      x: 0,
      y: 0,
      width: 200,
      height: 200,
      mapped: true,
      cursor: 0x200030,
      parent: server.root,
    };
    const child = {
      id: 11,
      x: 10,
      y: 10,
      width: 100,
      height: 100,
      mapped: true,
      cursor: 0,
      parent,
    };
    expect(resolveEffectiveWindowCursorId(server, child)).toBe(0x200030);

    server.grabs.pointer = { cursor: 0x200031 };
    expect(resolveEffectiveWindowCursorId(server, child)).toBe(0x200031);
  });
});
