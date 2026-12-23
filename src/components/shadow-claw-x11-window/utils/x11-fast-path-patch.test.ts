import { jest } from "@jest/globals";
import { createRequire } from "node:module";
import { installX11FastPathPatch } from "./x11-fast-path-patch.js";

const require = createRequire(import.meta.url);
const { XServer } = require("x11/lib/xserver");

function makeFakeClient(resourceBase = 0x200000) {
  const sentEvents: Uint8Array[] = [];
  return {
    alive: true,
    ready: true,
    resourceBase,
    resourceMask: 0x1fffff,
    seq: 1,
    sentEvents,
    sendEvent: jest.fn((buf: Uint8Array) => {
      sentEvents.push(new Uint8Array(buf));
    }),
    send: jest.fn(),
    startReply: (extraWords = 0, detail = 0) => {
      const b = Buffer.alloc(32 + extraWords * 4);
      b[0] = 1;
      b[1] = detail & 0xff;
      return b;
    },
  };
}

function createWindow(
  server: any,
  client: any,
  wid: number,
  parentId: number,
  x: number,
  y: number,
  w: number,
  h: number,
  depth = 24,
  eventMask = 0,
  bgPixel = 0x112233,
) {
  const mask = (eventMask ? 0x800 : 0) | 0x002;
  const words: number[] = [bgPixel];
  if (eventMask) words.push(eventMask);
  const b = Buffer.alloc(28 + words.length * 4);
  b.writeUInt32LE(wid, 0);
  b.writeUInt32LE(parentId, 4);
  b.writeInt16LE(x, 8);
  b.writeInt16LE(y, 10);
  b.writeUInt16LE(w, 12);
  b.writeUInt16LE(h, 14);
  b.writeUInt16LE(0, 16);
  b.writeUInt16LE(1, 18);
  b.writeUInt32LE(server.rootVisual, 20);
  b.writeUInt32LE(mask, 24);
  words.forEach((val, idx) => b.writeUInt32LE(val, 28 + idx * 4));
  server.handlers[1](client, depth, b);
  const m = Buffer.alloc(4);
  m.writeUInt32LE(wid, 0);
  server.handlers[8](client, 0, m);
  return server.getWindow(wid);
}

function createPixmap(
  server: any,
  client: any,
  pid: number,
  drawableId: number,
  w: number,
  h: number,
  depth = 24,
) {
  const b = Buffer.alloc(12);
  b.writeUInt32LE(pid, 0);
  b.writeUInt32LE(drawableId, 4);
  b.writeUInt16LE(w, 8);
  b.writeUInt16LE(h, 10);
  server.handlers[53](client, depth, b);
  return server.resources.get(pid);
}

function createGC(
  server: any,
  client: any,
  gcid: number,
  drawableId: number,
  opts: {
    func?: number;
    planeMask?: number;
    foreground?: number;
    background?: number;
    graphicsExposures?: number;
  } = {},
) {
  const entries: Array<[number, number]> = [];
  if (opts.func !== undefined) entries.push([0x00000001, opts.func]);
  if (opts.planeMask !== undefined) entries.push([0x00000002, opts.planeMask]);
  if (opts.foreground !== undefined)
    entries.push([0x00000004, opts.foreground]);
  if (opts.background !== undefined)
    entries.push([0x00000008, opts.background]);
  if (opts.graphicsExposures !== undefined)
    entries.push([0x00010000, opts.graphicsExposures]);
  entries.sort((a, b) => a[0] - b[0]);
  let mask = 0;
  for (const [bit] of entries) mask |= bit;
  const b = Buffer.alloc(12 + entries.length * 4);
  b.writeUInt32LE(gcid, 0);
  b.writeUInt32LE(drawableId, 4);
  b.writeUInt32LE(mask, 8);
  entries.forEach(([, v], i) => b.writeUInt32LE(v >>> 0, 12 + i * 4));
  server.handlers[55](client, 0, b);
}

function setGCClipRects(
  server: any,
  client: any,
  gcid: number,
  rects: Array<{ x: number; y: number; w: number; h: number }>,
) {
  const b = Buffer.alloc(8 + rects.length * 8);
  b.writeUInt32LE(gcid, 0);
  b.writeInt16LE(0, 4);
  b.writeInt16LE(0, 6);
  rects.forEach((r, i) => {
    b.writeInt16LE(r.x, 8 + i * 8);
    b.writeInt16LE(r.y, 10 + i * 8);
    b.writeUInt16LE(r.w, 12 + i * 8);
    b.writeUInt16LE(r.h, 14 + i * 8);
  });
  server.handlers[59](client, 0, b);
}

function makePutImageBody(
  wid: number,
  gcid: number,
  w: number,
  h: number,
  dstX: number,
  dstY: number,
  depth: number,
  pixels: Uint32Array,
  padLeadingBytes = 0,
) {
  const raw = Buffer.alloc(padLeadingBytes + 20 + w * h * 4);
  const body = raw.subarray(padLeadingBytes);
  body.writeUInt32LE(wid, 0);
  body.writeUInt32LE(gcid, 4);
  body.writeUInt16LE(w, 8);
  body.writeUInt16LE(h, 10);
  body.writeInt16LE(dstX, 12);
  body.writeInt16LE(dstY, 14);
  body[16] = 0;
  body[17] = depth;
  for (let i = 0; i < w * h; i++) {
    body.writeUInt32LE(pixels[i] >>> 0, 20 + i * 4);
  }
  return body;
}

function makeCopyAreaBody(
  srcId: number,
  dstId: number,
  gcid: number,
  srcX: number,
  srcY: number,
  dstX: number,
  dstY: number,
  w: number,
  h: number,
) {
  const b = Buffer.alloc(24);
  b.writeUInt32LE(srcId, 0);
  b.writeUInt32LE(dstId, 4);
  b.writeUInt32LE(gcid, 8);
  b.writeInt16LE(srcX, 12);
  b.writeInt16LE(srcY, 14);
  b.writeInt16LE(dstX, 16);
  b.writeInt16LE(dstY, 18);
  b.writeUInt16LE(w, 20);
  b.writeUInt16LE(h, 22);
  return b;
}

function setupRenderPicture(
  server: any,
  client: any,
  pid: number,
  drawableId: number,
  formatId: number,
) {
  const render = server.extensions.get("RENDER");
  const b = Buffer.alloc(16);
  b.writeUInt32LE(pid, 0);
  b.writeUInt32LE(drawableId, 4);
  b.writeUInt32LE(formatId, 8);
  b.writeUInt32LE(0, 12);
  render.handleRequest(client, 4, b);
}

describe("installX11FastPathPatch", () => {
  it("emits sub-rect damage for ClearArea, CopyArea, PolyFillRectangle, PutImage, RENDER Composite, and RENDER FillRectangles (including child offsets and clipping)", () => {
    const server = new XServer({ width: 400, height: 300 });
    const client = makeFakeClient();
    const top = createWindow(
      server,
      client,
      0x200001,
      server.root.id,
      10,
      20,
      200,
      150,
    );
    const child = createWindow(
      server,
      client,
      0x200002,
      top.id,
      30,
      40,
      100,
      80,
    );
    const gcid = 0x200003;
    createGC(server, client, gcid, child.id, { foreground: 0x00ff00 });
    const pixId = 0x200004;
    createPixmap(server, client, pixId, child.id, 20, 20, 24);

    // RENDER format ID for rgb24 is fetched from QueryPictFormats or known constant 1/2
    const pictWin = 0x200010;
    const pictPix = 0x200011;
    const renderExt = server.extensions.get("RENDER");
    const fmtReply = Buffer.alloc(0);
    void fmtReply;
    // QueryPictFormats reply lists format IDs starting at byte 32 (28-byte stride)
    let rgb24FmtId = 0;
    client.send.mockImplementationOnce((reply: Buffer) => {
      const count = reply.readUInt32LE(8);
      for (let i = 0; i < count; i++) {
        const off = 32 + i * 28;
        if (reply[off + 5] === 24) {
          rgb24FmtId = reply.readUInt32LE(off);
          break;
        }
      }
    });
    renderExt.handleRequest(client, 1, Buffer.alloc(0));
    setupRenderPicture(server, client, pictWin, child.id, rgb24FmtId);
    setupRenderPicture(server, client, pictPix, pixId, rgb24FmtId);

    installX11FastPathPatch(server);
    // Calling twice must be idempotent
    installX11FastPathPatch(server);

    const damages: Array<{
      x: number;
      y: number;
      width: number;
      height: number;
    }> = [];
    server.on("damage", (rect: any) => damages.push(rect));

    // child abs origin = (10 + 30, 20 + 40) = (40, 60)

    // 1. ClearArea (61) with sub-rect
    damages.length = 0;
    const clearBody = Buffer.alloc(12);
    clearBody.writeUInt32LE(child.id, 0);
    clearBody.writeInt16LE(5, 4);
    clearBody.writeInt16LE(6, 6);
    clearBody.writeUInt16LE(20, 8);
    clearBody.writeUInt16LE(15, 10);
    server.handlers[61](client, 0, clearBody);
    expect(damages).toEqual([{ x: 45, y: 66, width: 20, height: 15 }]);

    // ClearArea with width=0, height=0 extends to bottom-right of child
    damages.length = 0;
    clearBody.writeInt16LE(50, 4);
    clearBody.writeInt16LE(40, 6);
    clearBody.writeUInt16LE(0, 8);
    clearBody.writeUInt16LE(0, 10);
    server.handlers[61](client, 0, clearBody);
    expect(damages).toEqual([{ x: 90, y: 100, width: 50, height: 40 }]);

    // 2. PolyFillRectangle (70) multi-rect union
    damages.length = 0;
    const fillBody = Buffer.alloc(8 + 16);
    fillBody.writeUInt32LE(child.id, 0);
    fillBody.writeUInt32LE(gcid, 4);
    fillBody.writeInt16LE(2, 8);
    fillBody.writeInt16LE(3, 10);
    fillBody.writeUInt16LE(10, 12);
    fillBody.writeUInt16LE(12, 14);
    fillBody.writeInt16LE(20, 16);
    fillBody.writeInt16LE(15, 18);
    fillBody.writeUInt16LE(8, 20);
    fillBody.writeUInt16LE(10, 22);
    server.handlers[70](client, 0, fillBody);
    expect(damages).toEqual([{ x: 42, y: 63, width: 26, height: 22 }]);

    // 3. PutImage (72)
    damages.length = 0;
    const putBody = makePutImageBody(
      child.id,
      gcid,
      12,
      8,
      7,
      9,
      24,
      new Uint32Array(12 * 8).fill(0xabcdef),
    );
    server.handlers[72](client, 2, putBody);
    expect(damages).toEqual([{ x: 47, y: 69, width: 12, height: 8 }]);

    // 4. CopyArea (62)
    damages.length = 0;
    const copyBody = makeCopyAreaBody(
      pixId,
      child.id,
      gcid,
      0,
      0,
      11,
      13,
      16,
      14,
    );
    server.handlers[62](client, 0, copyBody);
    expect(damages).toEqual([{ x: 51, y: 73, width: 16, height: 14 }]);

    // 5. RENDER Composite (minor 8)
    damages.length = 0;
    const compBody = Buffer.alloc(32);
    compBody[0] = 1; // Src
    compBody.writeUInt32LE(pictPix, 4);
    compBody.writeUInt32LE(0, 8);
    compBody.writeUInt32LE(pictWin, 12);
    compBody.writeInt16LE(0, 16);
    compBody.writeInt16LE(0, 18);
    compBody.writeInt16LE(0, 20);
    compBody.writeInt16LE(0, 22);
    compBody.writeInt16LE(14, 24);
    compBody.writeInt16LE(16, 26);
    compBody.writeUInt16LE(18, 28);
    compBody.writeUInt16LE(12, 30);
    renderExt.handleRequest(client, 8, compBody);
    expect(damages).toEqual([{ x: 54, y: 76, width: 18, height: 12 }]);

    // 6. RENDER FillRectangles (minor 26)
    damages.length = 0;
    const rFill = Buffer.alloc(16 + 16);
    rFill[0] = 1; // Src
    rFill.writeUInt32LE(pictWin, 4);
    // color RGBA 16-bit
    rFill.writeUInt16LE(0xffff, 8);
    rFill.writeUInt16LE(0x0000, 10);
    rFill.writeUInt16LE(0x0000, 12);
    rFill.writeUInt16LE(0xffff, 14);
    rFill.writeInt16LE(4, 16);
    rFill.writeInt16LE(5, 18);
    rFill.writeUInt16LE(10, 20);
    rFill.writeUInt16LE(10, 22);
    rFill.writeInt16LE(25, 24);
    rFill.writeInt16LE(20, 26);
    rFill.writeUInt16LE(10, 28);
    rFill.writeUInt16LE(12, 30);
    renderExt.handleRequest(client, 26, rFill);
    expect(damages).toEqual([{ x: 44, y: 65, width: 31, height: 27 }]);
  });

  it("produces pixel-exact PutImage and CopyArea output matching stock node-x11 across fast-path and fallback cases", () => {
    const stock = new XServer({ width: 64, height: 64 });
    const fast = new XServer({ width: 64, height: 64 });
    installX11FastPathPatch(fast);

    const runScenario = (server: any) => {
      const client = makeFakeClient();
      const win = createWindow(
        server,
        client,
        0x200001,
        server.root.id,
        0,
        0,
        32,
        32,
        24,
        0,
        0x102030,
      );
      const pix = createPixmap(server, client, 0x200002, win.id, 16, 16, 24);
      const gcCopy = 0x200003;
      const gcXor = 0x200004;
      const gcClip = 0x200005;
      const gcMask = 0x200006;
      const gcExp = 0x200007;
      createGC(server, client, gcCopy, win.id, { func: 3 });
      createGC(server, client, gcXor, win.id, { func: 6 });
      createGC(server, client, gcClip, win.id, { func: 3 });
      setGCClipRects(server, client, gcClip, [{ x: 2, y: 2, w: 6, h: 6 }]);
      createGC(server, client, gcMask, win.id, {
        func: 3,
        planeMask: 0x00ff00,
      });
      createGC(server, client, gcExp, win.id, {
        func: 3,
        graphicsExposures: 1,
      });

      // Aligned PutImage (fast path) + negative/overflow coords
      const pxA = new Uint32Array(12 * 10);
      for (let i = 0; i < pxA.length; i++)
        pxA[i] = 0xff000000 | ((i * 0x010305) & 0xffffff);
      server.handlers[72](
        client,
        2,
        makePutImageBody(win.id, gcCopy, 12, 10, -2, 1, 24, pxA, 0),
      );

      // Unaligned PutImage (byteOffset % 4 === 1)
      const pxB = new Uint32Array(8 * 6).fill(0xaabbccdd);
      server.handlers[72](
        client,
        2,
        makePutImageBody(win.id, gcCopy, 8, 6, 10, 4, 24, pxB, 1),
      );

      // Fallback PutImage: XOR, clip, partial planeMask
      const pxC = new Uint32Array(8 * 8).fill(0x55aa33);
      server.handlers[72](
        client,
        2,
        makePutImageBody(win.id, gcXor, 8, 8, 0, 12, 24, pxC),
      );
      server.handlers[72](
        client,
        2,
        makePutImageBody(win.id, gcClip, 8, 8, 0, 0, 24, pxC),
      );
      server.handlers[72](
        client,
        2,
        makePutImageBody(win.id, gcMask, 8, 8, 12, 12, 24, pxC),
      );

      // Populate pixmap & cross-drawable CopyArea
      server.handlers[72](
        client,
        2,
        makePutImageBody(
          pix.id,
          gcCopy,
          10,
          10,
          0,
          0,
          24,
          pxA.subarray(0, 100),
        ),
      );
      server.handlers[62](
        client,
        0,
        makeCopyAreaBody(pix.id, win.id, gcExp, 0, 0, 20, 0, 10, 10),
      );

      // Same-drawable overlapping CopyArea in all 4 directions
      server.handlers[62](
        client,
        0,
        makeCopyAreaBody(win.id, win.id, gcCopy, 4, 4, 4, 8, 12, 12),
      ); // dstY > srcY
      server.handlers[62](
        client,
        0,
        makeCopyAreaBody(win.id, win.id, gcCopy, 4, 8, 4, 2, 12, 12),
      ); // dstY < srcY
      server.handlers[62](
        client,
        0,
        makeCopyAreaBody(win.id, win.id, gcCopy, 2, 2, 6, 2, 10, 10),
      ); // dstX > srcX
      server.handlers[62](
        client,
        0,
        makeCopyAreaBody(win.id, win.id, gcCopy, 6, 2, 2, 2, 10, 10),
      ); // dstX < srcX

      // OOB CopyArea fallback (should emit GraphicsExposure opcode 13)
      server.handlers[62](
        client,
        0,
        makeCopyAreaBody(pix.id, win.id, gcExp, 10, 10, 0, 20, 10, 10),
      );

      return {
        pixels: Array.from(win.raster.data),
        eventOpcodes: client.sentEvents.map((e) => e[0] & 0x7f),
      };
    };

    const stockOut = runScenario(stock);
    const fastOut = runScenario(fast);
    expect(fastOut.pixels).toEqual(stockOut.pixels);
    expect(fastOut.eventOpcodes).toEqual(stockOut.eventOpcodes);
    // Confirm NoExposure (14) and GraphicsExposure (13) both fired
    expect(fastOut.eventOpcodes).toContain(14);
    expect(fastOut.eventOpcodes).toContain(13);
  });

  it("restores damageWindow when a patched handler throws an XError", () => {
    const server = new XServer({ width: 200, height: 200 });
    const client = makeFakeClient();
    const win = createWindow(
      server,
      client,
      0x200001,
      server.root.id,
      0,
      0,
      100,
      100,
    );
    const gcid = 0x200002;
    createGC(server, client, gcid, win.id);
    installX11FastPathPatch(server);

    const damages: any[] = [];
    server.on("damage", (r: any) => damages.push(r));

    // Truncated PutImage triggers XError(Length)
    const badPut = Buffer.alloc(24);
    badPut.writeUInt32LE(win.id, 0);
    badPut.writeUInt32LE(gcid, 4);
    badPut.writeUInt16LE(10, 8);
    badPut.writeUInt16LE(10, 10);
    badPut[17] = 24;
    expect(() => server.handlers[72](client, 2, badPut)).toThrow();

    // Subsequent damageWindow call must NOT be suppressed
    server.damageWindow(win);
    expect(damages).toHaveLength(1);
    expect(damages[0]).toEqual({ x: 0, y: 0, width: 100, height: 100 });
  });
});
