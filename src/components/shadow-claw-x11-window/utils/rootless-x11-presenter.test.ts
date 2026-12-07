import { jest } from "@jest/globals";
import { createRequire } from "node:module";
import {
  RootlessX11Presenter,
  type X11WindowInfo,
  type XServerLike,
} from "./rootless-x11-presenter.js";

const require = createRequire(import.meta.url);
const { XServer, createStreamPair } = require("x11/lib/xserver");

function makeFakeWindow(
  id: number,
  width: number,
  height: number,
  opts: {
    x?: number;
    y?: number;
    mapped?: boolean;
    borderWidth?: number;
    borderPixel?: number;
    fill?: number;
    children?: any[];
    properties?: Map<
      number,
      { type: number; format: number; data: Uint8Array }
    >;
    owner?: any;
  } = {},
) {
  const data = new Uint32Array(width * height);
  if (opts.fill !== undefined) {
    data.fill(opts.fill);
  }
  return {
    id,
    x: opts.x ?? 0,
    y: opts.y ?? 0,
    width,
    height,
    borderWidth: opts.borderWidth ?? 0,
    borderPixel: opts.borderPixel ?? 0,
    mapped: opts.mapped ?? true,
    raster: { width, height, data },
    children: opts.children ?? [],
    properties: opts.properties ?? new Map(),
    eventMasks: new Map(),
    owner: opts.owner,
    isViewable: () => opts.mapped ?? true,
  };
}

function makeFakeServer(width = 800, height = 600) {
  const listeners = new Map<string, Set<(...args: any[]) => void>>();
  const atomsByName = new Map<string, number>([
    ["WM_NAME", 39],
    ["WM_PROTOCOLS", 200],
    ["WM_DELETE_WINDOW", 201],
    ["_NET_WM_NAME", 202],
    ["UTF8_STRING", 203],
    ["STRING", 31],
  ]);
  const atomsById = new Map<number, string>(
    [...atomsByName.entries()].map(([k, v]) => [v, k]),
  );

  const server: XServerLike & {
    emitEvent: (ev: string, ...args: any[]) => void;
    resources: Map<number, any>;
  } = {
    width,
    height,
    root: makeFakeWindow(1, width, height, { children: [] }),
    atomsByName,
    atomsById,
    resources: new Map(),
    keymap: {
      keycodeForKeysym: jest.fn((ks: number) => (ks === 0x61 ? 38 : 0)),
    },
    handlers: [],
    now: () => 1234,
    on(event: string, fn: (...args: any[]) => void) {
      let set = listeners.get(event);
      if (!set) {
        set = new Set();
        listeners.set(event, set);
      }
      set.add(fn);
    },
    off(event: string, fn: (...args: any[]) => void) {
      listeners.get(event)?.delete(fn);
    },
    emitEvent(event: string, ...args: any[]) {
      for (const fn of listeners.get(event) ?? []) {
        fn(...args);
      }
    },
    injectPointerMove: jest.fn(),
    injectButton: jest.fn(),
    injectKey: jest.fn(),
  };

  return server;
}

function makeFakeCanvasContext() {
  const putImageData = jest.fn();
  const createImageData = jest.fn((w: number, h: number) => ({
    width: w,
    height: h,
    data: new Uint8ClampedArray(w * h * 4),
  }));
  return {
    ctx: {
      createImageData,
      putImageData,
    } as unknown as CanvasRenderingContext2D,
    putImageData,
    createImageData,
  };
}

describe("RootlessX11Presenter", () => {
  it("opens, updates, composites descendant windows, and closes top-level windows", async () => {
    const server = makeFakeServer();
    const opened: X11WindowInfo[] = [];
    const updated: X11WindowInfo[] = [];
    const closed: number[] = [];
    const ctxMap = new Map<number, ReturnType<typeof makeFakeCanvasContext>>();

    const child = makeFakeWindow(101, 20, 10, {
      x: 5,
      y: 4,
      fill: 0x112233,
    });
    const props = new Map<
      number,
      { type: number; format: number; data: Uint8Array }
    >();
    props.set(202, {
      type: 203,
      format: 8,
      data: new TextEncoder().encode("xeyes"),
    });
    const top = makeFakeWindow(100, 50, 40, {
      x: 10,
      y: 20,
      fill: 0xffffff,
      children: [child],
      properties: props,
    });
    server.root.children!.push(top);

    const presenter = new RootlessX11Presenter(server, {
      onWindowOpen: (info) => {
        opened.push(info);
        ctxMap.set(info.id, makeFakeCanvasContext());
      },
      onWindowUpdate: (info) => updated.push(info),
      onWindowClose: (id) => {
        closed.push(id);
        ctxMap.delete(id);
      },
      getCanvasContext: (id) => ctxMap.get(id)?.ctx ?? null,
    });

    await new Promise((r) => setTimeout(r, 30));

    expect(opened).toEqual([
      { id: 100, title: "xeyes", width: 50, height: 40 },
    ]);
    const fakeCtx = ctxMap.get(100)!;
    expect(fakeCtx.putImageData).toHaveBeenCalled();
    const img = fakeCtx.putImageData.mock.calls.at(-1)![0] as ImageData;
    // Pixel (0, 0) from parent = 0xffffff -> [255, 255, 255, 255]
    expect(Array.from(img.data.slice(0, 4))).toEqual([255, 255, 255, 255]);
    // Pixel (5, 4) from child = 0x112233 -> [0x11, 0x22, 0x33, 255]
    const childPixelOffset = (4 * 50 + 5) * 4;
    expect(
      Array.from(img.data.slice(childPixelOffset, childPixelOffset + 4)),
    ).toEqual([0x11, 0x22, 0x33, 255]);

    // Resize and rename top window
    top.width = 60;
    top.height = 45;
    top.raster = {
      width: 60,
      height: 45,
      data: new Uint32Array(60 * 45).fill(0x445566),
    };
    props.set(202, {
      type: 203,
      format: 8,
      data: new TextEncoder().encode("xeyes-resized"),
    });
    server.emitEvent("damage", { x: 10, y: 20, width: 60, height: 45 });
    await new Promise((r) => setTimeout(r, 30));

    expect(updated).toEqual([
      { id: 100, title: "xeyes-resized", width: 60, height: 45 },
    ]);

    // Unmap window -> closes dialog
    top.mapped = false;
    server.emitEvent("damage", { x: 10, y: 20, width: 60, height: 45 });
    await new Promise((r) => setTimeout(r, 30));
    expect(closed).toEqual([100]);

    presenter.dispose();
  });

  it("forwards pointer, button, wheel, and keyboard events and sends WM_DELETE_WINDOW or destroys owner on close", () => {
    const server = makeFakeServer();
    const sendEvent = jest.fn();
    const destroyOwner = jest.fn();
    const protocolsBuf = new Uint8Array(4);
    new DataView(protocolsBuf.buffer).setUint32(0, 201, true); // WM_DELETE_WINDOW

    const winWithDelete = makeFakeWindow(100, 120, 80, {
      x: 30,
      y: 40,
      owner: { sendEvent, destroy: destroyOwner },
      properties: new Map([[200, { type: 4, format: 32, data: protocolsBuf }]]),
    });
    const winWithoutDelete = makeFakeWindow(102, 100, 80, {
      owner: { sendEvent: jest.fn(), destroy: destroyOwner },
    });
    server.root.children!.push(winWithDelete, winWithoutDelete);

    const presenter = new RootlessX11Presenter(server, {
      onWindowOpen: jest.fn(),
      onWindowUpdate: jest.fn(),
      onWindowClose: jest.fn(),
      getCanvasContext: () => null,
    });

    presenter.handlePointerMove(100, 12, 18);
    expect(server.injectPointerMove).toHaveBeenCalledWith(42, 58);

    presenter.handlePointerButton(100, 12, 18, 2, true);
    expect(server.injectPointerMove).toHaveBeenCalledWith(42, 58);
    expect(server.injectButton).toHaveBeenCalledWith(3, true);

    presenter.handleWheel(100, 12, 18, -120);
    expect(server.injectButton).toHaveBeenCalledWith(4, true);
    expect(server.injectButton).toHaveBeenCalledWith(4, false);

    presenter.handleKey({ code: "KeyA", key: "a" } as KeyboardEvent, true);
    expect(server.injectKey).toHaveBeenCalledWith(38, true);

    presenter.closeWindow(100);
    expect(sendEvent).toHaveBeenCalledTimes(1);
    const packet = sendEvent.mock.calls[0][0] as Uint8Array;
    expect(packet[0]).toBe(33); // ClientMessage
    expect(packet[1]).toBe(32); // format 32
    const dv = new DataView(
      packet.buffer,
      packet.byteOffset,
      packet.byteLength,
    );
    expect(dv.getUint32(4, true)).toBe(100);
    expect(dv.getUint32(8, true)).toBe(200);
    expect(dv.getUint32(12, true)).toBe(201);

    presenter.closeWindow(102);
    expect(destroyOwner).toHaveBeenCalledTimes(1);

    presenter.dispose();
  });

  it("propagates Expose to already-mapped child windows on MapWindow against real XServer", async () => {
    const origSetImmediate = (globalThis as any).setImmediate;
    if (typeof (globalThis as any).setImmediate !== "function") {
      (globalThis as any).setImmediate = (
        fn: (...a: any[]) => void,
        ...args: any[]
      ) => setTimeout(fn, 0, ...args);
    }
    const server = new XServer({ width: 320, height: 240 });
    const [clientStream, serverStream] = createStreamPair();
    server.addClientStream(serverStream);

    const childExposes: number[] = [];
    const presenter = new RootlessX11Presenter(server, {
      onWindowOpen: jest.fn(),
      onWindowUpdate: jest.fn(),
      onWindowClose: jest.fn(),
      getCanvasContext: () => null,
    });

    // Perform raw X11 handshake + CreateWindow(top) + CreateWindow(child with ExposureMask) + MapSubwindows + MapWindow
    const receivedChunks: Buffer[] = [];
    clientStream.on("data", (d: Buffer) => receivedChunks.push(d));

    // Setup handshake (little endian 'l', proto 11.0)
    const setup = Buffer.alloc(12);
    setup[0] = 0x6c;
    setup.writeUInt16LE(11, 2);
    setup.writeUInt16LE(0, 4);
    clientStream.write(setup);

    await new Promise((r) => setTimeout(r, 20));
    const setupReply = Buffer.concat(receivedChunks);
    receivedChunks.length = 0;
    const vendorLen = setupReply.readUInt16LE(24);
    const numFormats = setupReply[29];
    const screenOff = 40 + ((vendorLen + 3) & ~3) + numFormats * 8;
    const rootId = setupReply.readUInt32LE(screenOff);
    const baseId = setupReply.readUInt32LE(12);
    const topId = baseId + 1;
    const childId = baseId + 2;

    const sendReq = (opcode: number, detail: number, bodyWords: number[]) => {
      const b = Buffer.alloc(4 + bodyWords.length * 4);
      b[0] = opcode;
      b[1] = detail;
      b.writeUInt16LE(1 + bodyWords.length, 2);
      bodyWords.forEach((w, i) => b.writeUInt32LE(w >>> 0, 4 + i * 4));
      clientStream.write(b);
    };

    // CreateWindow top (no event mask)
    sendReq(1, 24, [topId, rootId, 0, (100 << 16) | 120, 0, 0, 0]);
    // CreateWindow child (eventMask = ExposureMask 0x8000)
    sendReq(1, 24, [
      childId,
      topId,
      0,
      (100 << 16) | 120,
      0,
      0,
      0x00000800, // CWEventMask
      0x8000,
    ]);
    // MapSubwindows(top) before MapWindow(top)
    sendReq(9, 0, [topId]);
    // MapWindow(top)
    sendReq(8, 0, [topId]);

    await new Promise((r) => setTimeout(r, 30));
    const eventsBuf = Buffer.concat(receivedChunks);
    for (let off = 0; off + 32 <= eventsBuf.length; off += 32) {
      if ((eventsBuf[off] & 0x7f) === 12) {
        childExposes.push(eventsBuf.readUInt32LE(off + 4));
      }
    }

    expect(childExposes).toContain(childId);

    presenter.dispose();
    clientStream.end();
    if (origSetImmediate === undefined) {
      delete (globalThis as any).setImmediate;
    }
  });

  it("resizes and raises windows on minimal fake servers without ConfigureWindow handler", () => {
    const win1 = {
      id: 101,
      x: 10,
      y: 20,
      width: 150,
      height: 100,
      mapped: true,
      raster: {
        width: 150,
        height: 100,
        data: new Uint32Array(150 * 100).fill(0x112233),
      },
      children: [],
    };
    const win2 = {
      id: 102,
      x: 30,
      y: 40,
      width: 200,
      height: 120,
      mapped: true,
      raster: {
        width: 200,
        height: 120,
        data: new Uint32Array(200 * 120).fill(0x445566),
      },
      children: [],
    };

    const server: XServerLike = {
      width: 300,
      height: 200,
      root: {
        id: 1,
        x: 0,
        y: 0,
        width: 300,
        height: 200,
        mapped: true,
        children: [win1, win2],
      },
      on: jest.fn(),
      off: jest.fn(),
      injectPointerMove: jest.fn(),
      injectButton: jest.fn(),
      injectKey: jest.fn(),
    };

    const opens: any[] = [];
    const updates: any[] = [];
    const presenter = new RootlessX11Presenter(server, {
      onWindowOpen: (info) => opens.push(info),
      onWindowUpdate: (info) => updates.push(info),
      onWindowClose: jest.fn(),
      getCanvasContext: () => null,
    });
    presenter.syncNow();
    expect(opens.map((o) => o.id)).toEqual([101, 102]);

    presenter.resizeWindow(101, 420, 310);
    expect(win1.width).toBe(420);
    expect(win1.height).toBe(310);
    expect(win1.raster.width).toBe(420);
    expect(win1.raster.height).toBe(310);
    expect(server.width).toBeGreaterThanOrEqual(430);
    expect(server.height).toBeGreaterThanOrEqual(330);
    expect(server.root.width).toBe(server.width);
    expect(server.root.height).toBe(server.height);
    expect(updates).toContainEqual(
      expect.objectContaining({ id: 101, width: 420, height: 310 }),
    );

    presenter.raiseWindow(101);
    expect(server.root.children).toEqual([win2, win1]);

    presenter.dispose();
  });

  it("resizes and raises windows via real node-x11 XServer ConfigureWindow (ConfigureNotify + Expose)", async () => {
    const origSetImmediate = (globalThis as any).setImmediate;
    if (typeof origSetImmediate !== "function") {
      (globalThis as any).setImmediate = (
        fn: (...args: any[]) => void,
        ...args: any[]
      ) => setTimeout(fn, 0, ...args);
    }

    const xserverPkg = await import("x11/lib/xserver");
    const streampairPkg = await import("x11/lib/xserver/streampair");
    const { XServer } = xserverPkg.default as any;
    const { createStreamPair } = streampairPkg.default as any;

    const server = new XServer({ width: 1280, height: 800 });
    const [clientStream, serverStream] = createStreamPair();
    server.addClientStream(serverStream);

    const updates: any[] = [];
    const presenter = new RootlessX11Presenter(server, {
      onWindowOpen: jest.fn(),
      onWindowUpdate: (info) => updates.push(info),
      onWindowClose: jest.fn(),
      getCanvasContext: () => null,
    });

    const receivedChunks: Buffer[] = [];
    clientStream.on("data", (d: Buffer) => receivedChunks.push(d));

    const setup = Buffer.alloc(12);
    setup[0] = 0x6c;
    setup.writeUInt16LE(11, 2);
    clientStream.write(setup);

    await new Promise((r) => setTimeout(r, 20));
    const setupReply = Buffer.concat(receivedChunks);
    receivedChunks.length = 0;
    const vendorLen = setupReply.readUInt16LE(24);
    const numFormats = setupReply[29];
    const screenOff = 40 + ((vendorLen + 3) & ~3) + numFormats * 8;
    const rootId = setupReply.readUInt32LE(screenOff);
    const baseId = setupReply.readUInt32LE(12);
    const win1Id = baseId + 1;
    const win2Id = baseId + 2;

    const sendReq = (opcode: number, detail: number, bodyWords: number[]) => {
      const b = Buffer.alloc(4 + bodyWords.length * 4);
      b[0] = opcode;
      b[1] = detail;
      b.writeUInt16LE(1 + bodyWords.length, 2);
      bodyWords.forEach((w, i) => b.writeUInt32LE(w >>> 0, 4 + i * 4));
      clientStream.write(b);
    };

    // Create win1 (StructureNotifyMask 0x20000 | ExposureMask 0x8000 = 0x28000) & win2, then map both
    sendReq(1, 24, [
      win1Id,
      rootId,
      0,
      (120 << 16) | 160,
      0,
      0,
      0x00000800,
      0x28000,
    ]);
    sendReq(1, 24, [win2Id, rootId, 0, (100 << 16) | 140, 0, 0, 0]);
    sendReq(8, 0, [win1Id]);
    sendReq(8, 0, [win2Id]);

    await new Promise((r) => setTimeout(r, 30));
    receivedChunks.length = 0;

    // Resize beyond initial 1280x800 server dimensions
    presenter.resizeWindow(win1Id, 1920, 1080);

    await new Promise((r) => setTimeout(r, 20));
    const win1 = server.getWindow(win1Id);
    expect(win1.width).toBe(1920);
    expect(win1.height).toBe(1080);
    expect(win1.raster.width).toBe(1920);
    expect(win1.raster.height).toBe(1080);
    expect(server.width).toBeGreaterThanOrEqual(1920);
    expect(server.height).toBeGreaterThanOrEqual(1080);
    expect(updates).toContainEqual(
      expect.objectContaining({ id: win1Id, width: 1920, height: 1080 }),
    );

    const eventsBuf = Buffer.concat(receivedChunks);
    let sawConfigureNotify = false;
    let sawExpose = false;
    for (let off = 0; off + 32 <= eventsBuf.length; off += 32) {
      const evType = eventsBuf[off] & 0x7f;
      if (evType === 22 && eventsBuf.readUInt32LE(off + 8) === win1Id) {
        if (
          eventsBuf.readUInt16LE(off + 20) === 1920 &&
          eventsBuf.readUInt16LE(off + 22) === 1080
        ) {
          sawConfigureNotify = true;
        }
      }
      if (evType === 12 && eventsBuf.readUInt32LE(off + 4) === win1Id) {
        sawExpose = true;
      }
    }
    expect(sawConfigureNotify).toBe(true);
    expect(sawExpose).toBe(true);

    // Ensure pointer injection works beyond 1280x800 without clamping to 1279x799
    presenter.handlePointerMove(win1Id, 1800, 1000);
    expect(server.pointer.x).toBe(1800);
    expect(server.pointer.y).toBe(1000);

    // Raise win1 above win2
    expect(server.root.children.map((w: any) => w.id)).toEqual([
      win1Id,
      win2Id,
    ]);
    presenter.raiseWindow(win1Id);
    expect(server.root.children.map((w: any) => w.id)).toEqual([
      win2Id,
      win1Id,
    ]);

    presenter.dispose();
    clientStream.end();
    if (origSetImmediate === undefined) {
      delete (globalThis as any).setImmediate;
    }
  });

  it("clears ForgetGravity (bitGravity=0) windows to backgroundPixel and emits full Expose on grow and shrink", async () => {
    const origSetImmediate = (globalThis as any).setImmediate;
    if (typeof origSetImmediate !== "function") {
      (globalThis as any).setImmediate = (
        fn: (...args: any[]) => void,
        ...args: any[]
      ) => setTimeout(fn, 0, ...args);
    }

    const server = new XServer({ width: 400, height: 300 });
    const [clientStream, serverStream] = createStreamPair();
    server.addClientStream(serverStream);

    const presenter = new RootlessX11Presenter(server, {
      onWindowOpen: jest.fn(),
      onWindowUpdate: jest.fn(),
      onWindowClose: jest.fn(),
      getCanvasContext: () => null,
    });

    const receivedChunks: Buffer[] = [];
    clientStream.on("data", (d: Buffer) => receivedChunks.push(d));

    const setup = Buffer.alloc(12);
    setup[0] = 0x6c;
    setup.writeUInt16LE(11, 2);
    clientStream.write(setup);

    await new Promise((r) => setTimeout(r, 20));
    const setupReply = Buffer.concat(receivedChunks);
    receivedChunks.length = 0;
    const vendorLen = setupReply.readUInt16LE(24);
    const numFormats = setupReply[29];
    const screenOff = 40 + ((vendorLen + 3) & ~3) + numFormats * 8;
    const rootId = setupReply.readUInt32LE(screenOff);
    const baseId = setupReply.readUInt32LE(12);
    const topId = baseId + 1;
    const childId = baseId + 2;

    const sendReq = (opcode: number, detail: number, bodyWords: number[]) => {
      const b = Buffer.alloc(4 + bodyWords.length * 4);
      b[0] = opcode;
      b[1] = detail;
      b.writeUInt16LE(1 + bodyWords.length, 2);
      bodyWords.forEach((w, i) => b.writeUInt32LE(w >>> 0, 4 + i * 4));
      clientStream.write(b);
    };

    const parseExposeEvents = (wid: number) => {
      const buf = Buffer.concat(receivedChunks);
      const exposes: Array<{
        x: number;
        y: number;
        width: number;
        height: number;
      }> = [];
      for (let off = 0; off + 32 <= buf.length; off += 32) {
        if ((buf[off] & 0x7f) === 12 && buf.readUInt32LE(off + 4) === wid) {
          exposes.push({
            x: buf.readUInt16LE(off + 8),
            y: buf.readUInt16LE(off + 10),
            width: buf.readUInt16LE(off + 12),
            height: buf.readUInt16LE(off + 14),
          });
        }
      }
      return exposes;
    };

    // Create mapped top-level window and child window with white backgroundPixel and ExposureMask (default bitGravity=0)
    sendReq(1, 24, [
      topId,
      rootId,
      0,
      (200 << 16) | 300,
      0,
      0,
      0x00000802,
      0xffffff,
      0x8000,
    ]);
    sendReq(1, 24, [
      childId,
      topId,
      0,
      (30 << 16) | 60,
      0,
      0,
      0x00000802,
      0xffffff,
      0x8000,
    ]);
    sendReq(8, 0, [childId]);
    sendReq(8, 0, [topId]);

    await new Promise((r) => setTimeout(r, 30));
    receivedChunks.length = 0;

    // Simulate drawn black text inside the child button window, then grow via ConfigureWindow (60x30 -> 100x50)
    const childWin = server.getWindow(childId);
    childWin.raster.data.fill(0x000000);
    sendReq(12, 0, [childId, 0x000c, 100, 50]);

    await new Promise((r) => setTimeout(r, 20));
    expect(childWin.width).toBe(100);
    expect(childWin.height).toBe(50);
    expect(childWin.raster.data.every((px: number) => px === 0xffffff)).toBe(
      true,
    );
    expect(parseExposeEvents(childId)).toContainEqual({
      x: 0,
      y: 0,
      width: 100,
      height: 50,
    });

    // Draw black text again, then shrink via ConfigureWindow (100x50 -> 50x25)
    receivedChunks.length = 0;
    childWin.raster.data.fill(0x000000);
    sendReq(12, 0, [childId, 0x000c, 50, 25]);

    await new Promise((r) => setTimeout(r, 20));
    expect(childWin.width).toBe(50);
    expect(childWin.height).toBe(25);
    expect(childWin.raster.data.every((px: number) => px === 0xffffff)).toBe(
      true,
    );
    expect(parseExposeEvents(childId)).toContainEqual({
      x: 0,
      y: 0,
      width: 50,
      height: 25,
    });

    presenter.dispose();
    clientStream.end();
    if (origSetImmediate === undefined) {
      delete (globalThis as any).setImmediate;
    }
  });

  it("preserves pixels on resize when bitGravity is non-zero (NorthWestGravity=1)", async () => {
    const origSetImmediate = (globalThis as any).setImmediate;
    if (typeof origSetImmediate !== "function") {
      (globalThis as any).setImmediate = (
        fn: (...args: any[]) => void,
        ...args: any[]
      ) => setTimeout(fn, 0, ...args);
    }

    const server = new XServer({ width: 400, height: 300 });
    const [clientStream, serverStream] = createStreamPair();
    server.addClientStream(serverStream);

    const presenter = new RootlessX11Presenter(server, {
      onWindowOpen: jest.fn(),
      onWindowUpdate: jest.fn(),
      onWindowClose: jest.fn(),
      getCanvasContext: () => null,
    });

    const receivedChunks: Buffer[] = [];
    clientStream.on("data", (d: Buffer) => receivedChunks.push(d));

    const setup = Buffer.alloc(12);
    setup[0] = 0x6c;
    setup.writeUInt16LE(11, 2);
    clientStream.write(setup);

    await new Promise((r) => setTimeout(r, 20));
    const setupReply = Buffer.concat(receivedChunks);
    receivedChunks.length = 0;
    const vendorLen = setupReply.readUInt16LE(24);
    const numFormats = setupReply[29];
    const screenOff = 40 + ((vendorLen + 3) & ~3) + numFormats * 8;
    const rootId = setupReply.readUInt32LE(screenOff);
    const baseId = setupReply.readUInt32LE(12);
    const winId = baseId + 1;

    const sendReq = (opcode: number, detail: number, bodyWords: number[]) => {
      const b = Buffer.alloc(4 + bodyWords.length * 4);
      b[0] = opcode;
      b[1] = detail;
      b.writeUInt16LE(1 + bodyWords.length, 2);
      bodyWords.forEach((w, i) => b.writeUInt32LE(w >>> 0, 4 + i * 4));
      clientStream.write(b);
    };

    // CWBackPixel (0x02) | CWBitGravity (0x10) | CWEventMask (0x800) = 0x0812
    sendReq(1, 24, [
      winId,
      rootId,
      0,
      (40 << 16) | 40,
      0,
      0,
      0x00000812,
      0xffffff,
      1,
      0x8000,
    ]);
    sendReq(8, 0, [winId]);

    await new Promise((r) => setTimeout(r, 20));
    const win = server.getWindow(winId);
    expect(win.bitGravity).toBe(1);
    win.raster.data[2 * 40 + 2] = 0x123456;

    sendReq(12, 0, [winId, 0x000c, 80, 60]);
    await new Promise((r) => setTimeout(r, 20));

    expect(win.raster.data[2 * 80 + 2]).toBe(0x123456);

    presenter.dispose();
    clientStream.end();
    if (origSetImmediate === undefined) {
      delete (globalThis as any).setImmediate;
    }
  });

  it("injects keysyms, text with Shift handling, and key combos programmatically", () => {
    const keycodeMap = new Map<number, number>([
      [0xffe1, 50], // Shift_L
      [0xffe3, 37], // Control_L
      [0x48, 43], // H
      [0x69, 31], // i
      [0x63, 54], // c
    ]);
    const injectKey = jest.fn();
    const server: XServerLike = {
      width: 800,
      height: 600,
      root: { id: 1, x: 0, y: 0, width: 800, height: 600, mapped: true },
      keymap: {
        keycodeForKeysym: (sym: number) => keycodeMap.get(sym) ?? 0,
      },
      on: jest.fn(),
      injectPointerMove: jest.fn(),
      injectButton: jest.fn(),
      injectKey,
    };

    const presenter = new RootlessX11Presenter(server, {
      onWindowOpen: jest.fn(),
      onWindowUpdate: jest.fn(),
      onWindowClose: jest.fn(),
      getCanvasContext: () => null,
    });

    expect(presenter.injectKeysym(0x69, true)).toBe(true);
    expect(presenter.injectKeysym(0x69, false)).toBe(true);
    expect(injectKey).toHaveBeenNthCalledWith(1, 31, true);
    expect(injectKey).toHaveBeenNthCalledWith(2, 31, false);

    injectKey.mockClear();
    expect(presenter.injectText("Hi")).toBe(2);
    expect(injectKey.mock.calls).toEqual([
      [50, true],
      [43, true],
      [43, false],
      [50, false],
      [31, true],
      [31, false],
    ]);

    injectKey.mockClear();
    expect(presenter.injectKeyCombo("Ctrl+c")).toBe(true);
    expect(injectKey.mock.calls).toEqual([
      [37, true],
      [54, true],
      [54, false],
      [37, false],
    ]);

    expect(presenter.injectKeyCombo("InvalidKeyName")).toBe(false);
    presenter.dispose();
  });
});
