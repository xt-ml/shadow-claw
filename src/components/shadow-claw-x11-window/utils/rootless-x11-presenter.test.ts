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
      {
        id: 100,
        title: "xeyes",
        x: 10,
        y: 20,
        width: 50,
        height: 40,
        overrideRedirect: false,
        isPopup: false,
        popupRole: undefined,
      },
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
      {
        id: 100,
        title: "xeyes-resized",
        x: 10,
        y: 20,
        width: 60,
        height: 45,
        overrideRedirect: false,
        isPopup: false,
        popupRole: undefined,
      },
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

    const deadline = Date.now() + 500;
    while (Buffer.concat(receivedChunks).length < 40 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 5));
    }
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

    const deadline = Date.now() + 500;
    while (Buffer.concat(receivedChunks).length < 40 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 5));
    }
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

    const deadline = Date.now() + 500;
    while (Buffer.concat(receivedChunks).length < 40 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 5));
    }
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

  it("exposes x, y, overrideRedirect, isPopup, and popupRole from overrideRedirect and _NET_WM_WINDOW_TYPE", () => {
    const server = makeFakeServer();
    server.atomsByName!.set("_NET_WM_WINDOW_TYPE", 300);
    server.atomsById!.set(300, "_NET_WM_WINDOW_TYPE");
    const typeAtoms = new Map<string, number>([
      ["_NET_WM_WINDOW_TYPE_NORMAL", 301],
      ["_NET_WM_WINDOW_TYPE_DIALOG", 302],
      ["_NET_WM_WINDOW_TYPE_POPUP_MENU", 303],
      ["_NET_WM_WINDOW_TYPE_DROPDOWN_MENU", 304],
      ["_NET_WM_WINDOW_TYPE_MENU", 305],
      ["_NET_WM_WINDOW_TYPE_COMBO", 306],
      ["_NET_WM_WINDOW_TYPE_TOOLTIP", 307],
      ["_NET_WM_WINDOW_TYPE_NOTIFICATION", 308],
      ["_NET_WM_WINDOW_TYPE_SPLASH", 309],
      ["_NET_WM_WINDOW_TYPE_DND", 310],
    ]);
    for (const [name, id] of typeAtoms) {
      server.atomsByName!.set(name, id);
      server.atomsById!.set(id, name);
    }

    const atomProp = (...atomIds: number[]) => {
      const data = new Uint8Array(atomIds.length * 4);
      const dv = new DataView(data.buffer);
      atomIds.forEach((id, i) => dv.setUint32(i * 4, id, true));
      return new Map([[300, { type: 4, format: 32, data }]]);
    };

    const normalWin = makeFakeWindow(10, 400, 300, {
      x: 15,
      y: 25,
      properties: atomProp(301),
    });
    const dialogWin = makeFakeWindow(11, 200, 150, {
      x: 30,
      y: 40,
      properties: atomProp(302),
    });
    const overrideMenuWin = {
      ...makeFakeWindow(12, 160, 120, { x: 240, y: 180 }),
      overrideRedirect: true,
    };
    const popupMenuWin = makeFakeWindow(13, 150, 90, {
      x: 100,
      y: 120,
      properties: atomProp(303),
    });
    const dropdownWin = makeFakeWindow(14, 150, 90, {
      x: 110,
      y: 130,
      properties: atomProp(304),
    });
    const menuWin = makeFakeWindow(15, 150, 90, {
      x: 120,
      y: 140,
      properties: atomProp(305),
    });
    const comboWin = makeFakeWindow(16, 180, 110, {
      x: 200,
      y: 210,
      properties: atomProp(306),
    });
    const tooltipWin = {
      ...makeFakeWindow(17, 140, 32, {
        x: 260,
        y: 290,
        properties: atomProp(307),
      }),
      overrideRedirect: true,
    };
    const notifWin = makeFakeWindow(18, 220, 60, {
      x: 50,
      y: 60,
      properties: atomProp(308),
    });
    const splashWin = makeFakeWindow(19, 300, 200, {
      x: 70,
      y: 80,
      properties: atomProp(309),
    });
    const dndWin = makeFakeWindow(20, 48, 48, {
      x: 90,
      y: 100,
      properties: atomProp(310),
    });

    server.root.children!.push(
      normalWin,
      dialogWin,
      overrideMenuWin,
      popupMenuWin,
      dropdownWin,
      menuWin,
      comboWin,
      tooltipWin,
      notifWin,
      splashWin,
      dndWin,
    );

    const opened: X11WindowInfo[] = [];
    const presenter = new RootlessX11Presenter(server, {
      onWindowOpen: (info) => opened.push(info),
      onWindowUpdate: jest.fn(),
      onWindowClose: jest.fn(),
      getCanvasContext: () => null,
    });
    presenter.syncNow();

    const byId = new Map(opened.map((w) => [w.id, w]));
    expect(byId.get(10)).toMatchObject({
      x: 15,
      y: 25,
      overrideRedirect: false,
      isPopup: false,
      popupRole: undefined,
    });
    expect(byId.get(11)).toMatchObject({
      x: 30,
      y: 40,
      overrideRedirect: false,
      isPopup: false,
      popupRole: undefined,
    });
    expect(byId.get(12)).toMatchObject({
      x: 240,
      y: 180,
      overrideRedirect: true,
      isPopup: true,
      popupRole: "menu",
    });
    expect(byId.get(13)).toMatchObject({ isPopup: true, popupRole: "menu" });
    expect(byId.get(14)).toMatchObject({ isPopup: true, popupRole: "menu" });
    expect(byId.get(15)).toMatchObject({ isPopup: true, popupRole: "menu" });
    expect(byId.get(16)).toMatchObject({
      isPopup: true,
      popupRole: "listbox",
    });
    expect(byId.get(17)).toMatchObject({
      overrideRedirect: true,
      isPopup: true,
      popupRole: "tooltip",
    });
    expect(byId.get(18)).toMatchObject({ isPopup: true, popupRole: "region" });
    expect(byId.get(19)).toMatchObject({ isPopup: true, popupRole: "region" });
    expect(byId.get(20)).toMatchObject({ isPopup: true, popupRole: "region" });

    presenter.dispose();
  });

  it("emits onWindowUpdate when a tracked window moves and avoids update feedback loops on moveWindow()", () => {
    const server = makeFakeServer(800, 600);
    const win = makeFakeWindow(55, 200, 120, { x: 100, y: 120 });
    server.root.children!.push(win);

    const updates: X11WindowInfo[] = [];
    const presenter = new RootlessX11Presenter(server, {
      onWindowOpen: jest.fn(),
      onWindowUpdate: (info) => updates.push(info),
      onWindowClose: jest.fn(),
      getCanvasContext: () => null,
    });
    presenter.syncNow();
    expect(updates).toHaveLength(0);

    // Server-driven move -> triggers onWindowUpdate
    win.x = 260;
    win.y = 310;
    presenter.syncNow();
    expect(updates).toHaveLength(1);
    expect(updates[0]).toMatchObject({ id: 55, x: 260, y: 310 });

    // Host-driven move via mock server (no handlers[12]) -> updates win and tracked info without feedback loop
    updates.length = 0;
    presenter.moveWindow(55, 420, 380);
    expect(win.x).toBe(420);
    expect(win.y).toBe(380);
    presenter.syncNow();
    expect(updates).toHaveLength(0);

    presenter.dispose();
  });

  it("moves windows via real node-x11 XServer ConfigureWindow (ConfigureNotify + no feedback loop) and expands root screen", async () => {
    const origSetImmediate = (globalThis as any).setImmediate;
    if (typeof origSetImmediate !== "function") {
      (globalThis as any).setImmediate = (
        fn: (...args: any[]) => void,
        ...args: any[]
      ) => setTimeout(fn, 0, ...args);
    }

    const server = new XServer({ width: 800, height: 600 });
    const [clientStream, serverStream] = createStreamPair();
    server.addClientStream(serverStream);

    const updates: X11WindowInfo[] = [];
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

    const deadline = Date.now() + 500;
    while (Buffer.concat(receivedChunks).length < 40 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 5));
    }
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

    // Create window with StructureNotifyMask (0x20000) and map it
    sendReq(1, 24, [
      winId,
      rootId,
      0,
      (120 << 16) | 160,
      0,
      0,
      0x00000800,
      0x20000,
    ]);
    sendReq(8, 0, [winId]);

    await new Promise((r) => setTimeout(r, 25));
    presenter.syncNow();
    updates.length = 0;
    receivedChunks.length = 0;

    // Move near bottom-right beyond initial 800x600
    presenter.moveWindow(winId, 740, 560);
    await new Promise((r) => setTimeout(r, 25));

    const win = server.getWindow(winId);
    expect(win.x).toBe(740);
    expect(win.y).toBe(560);
    expect(server.width).toBeGreaterThanOrEqual(740 + 160);
    expect(server.height).toBeGreaterThanOrEqual(560 + 120);
    expect(server.root.width).toBe(server.width);
    expect(server.root.height).toBe(server.height);

    // ConfigureNotify (opcode 22) should have been delivered with x=740, y=560
    const reply = Buffer.concat(receivedChunks);
    const configureNotifies: Array<{ x: number; y: number }> = [];
    for (let off = 0; off + 32 <= reply.length; off += 32) {
      if ((reply[off] & 0x7f) === 22 && reply.readUInt32LE(off + 8) === winId) {
        configureNotifies.push({
          x: reply.readInt16LE(off + 16),
          y: reply.readInt16LE(off + 18),
        });
      }
    }
    expect(configureNotifies).toContainEqual({ x: 740, y: 560 });
    expect(updates).toHaveLength(0);

    // Supports negative signed 16-bit coordinates
    receivedChunks.length = 0;
    presenter.moveWindow(winId, -24, -12);
    await new Promise((r) => setTimeout(r, 25));
    expect(win.x).toBe(-24);
    expect(win.y).toBe(-12);
    expect(updates).toHaveLength(0);

    presenter.dispose();
    clientStream.end();
    if (origSetImmediate === undefined) {
      delete (globalThis as any).setImmediate;
    }
  });

  it("forwards root pointer clicks via injectRootPointerButton for outside-popup dismissal", () => {
    const server = makeFakeServer();
    const presenter = new RootlessX11Presenter(server, {
      onWindowOpen: jest.fn(),
      onWindowUpdate: jest.fn(),
      onWindowClose: jest.fn(),
      getCanvasContext: () => null,
    });

    presenter.injectRootPointerButton(12.4, 34.6, 0, true);
    expect(server.injectPointerMove).toHaveBeenCalledWith(12, 35);
    expect(server.injectButton).toHaveBeenCalledWith(1, true);

    presenter.injectRootPointerButton(50, 60, 1, false);
    expect(server.injectButton).toHaveBeenCalledWith(2, false);

    presenter.injectRootPointerButton(70, 80, 2, true);
    expect(server.injectButton).toHaveBeenCalledWith(3, true);

    presenter.dispose();
  });

  it("allocates dynamic Unicode scratch keycodes (200..250), broadcasts MappingNotify, handles LRU eviction, and releases stuck keys", async () => {
    const origSetImmediate = (globalThis as any).setImmediate;
    if (typeof origSetImmediate !== "function") {
      (globalThis as any).setImmediate = (
        fn: (...args: any[]) => void,
        ...args: any[]
      ) => setTimeout(fn, 0, ...args);
    }

    const server = new XServer({ width: 800, height: 600 });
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

    const deadline = Date.now() + 500;
    while (Buffer.concat(receivedChunks).length < 40 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 5));
    }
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

    // KeyPressMask (1) | KeyReleaseMask (2) = 3
    sendReq(1, 24, [winId, rootId, 0, (120 << 16) | 160, 0, 0, 0x00000800, 3]);
    sendReq(8, 0, [winId]);
    // SetInputFocus (opcode 42): revertTo=1 (Parent), focus=winId
    sendReq(42, 1, [winId, 0]);
    await new Promise((r) => setTimeout(r, 25));
    receivedChunks.length = 0;

    // Inject non-ASCII text "é€π"
    const count = presenter.injectText("é€π");
    expect(count).toBe(3);
    await new Promise((r) => setTimeout(r, 25));

    const packetBuf = Buffer.concat(receivedChunks);
    const mappingNotifies: number[] = [];
    const keyPresses: Array<{ keycode: number; keysym: number }> = [];
    for (let off = 0; off + 32 <= packetBuf.length; off += 32) {
      const evType = packetBuf[off]! & 0x7f;
      if (evType === 34) {
        // MappingNotify: byte 5 = firstKeyCode
        mappingNotifies.push(packetBuf[off + 5]!);
      } else if (evType === 2) {
        // KeyPress: byte 1 = keycode
        const kc = packetBuf[off + 1]!;
        keyPresses.push({ keycode: kc, keysym: server.keymap.syms[kc][0] });
      }
    }

    expect(mappingNotifies).toEqual([200, 201, 202]);
    expect(keyPresses.map((k) => k.keycode)).toEqual([200, 201, 202]);
    expect(server.keymap.syms[200][0]).toBe(0xe9);
    expect(server.keymap.syms[201][0]).toBe(0x010020ac);
    expect(server.keymap.syms[202][0]).toBe(0x010003c0);

    // LRU wraparound: inject 52 more distinct characters (wrapping 200..250)
    const extraChars = Array.from({ length: 52 }, (_, i) =>
      String.fromCodePoint(0x03b1 + i),
    ).join("");
    expect(presenter.injectText(extraChars)).toBe(52);
    // Slot 200..202 were overwritten cleanly; re-injecting "é" reallocates a fresh slot
    receivedChunks.length = 0;
    expect(presenter.injectText("é")).toBe(1);
    await new Promise((r) => setTimeout(r, 20));
    const reEv = Buffer.concat(receivedChunks);
    let sawRePress = false;
    for (let off = 0; off + 32 <= reEv.length; off += 32) {
      if ((reEv[off]! & 0x7f) === 2) {
        const kc = reEv[off + 1]!;
        if (server.keymap.syms[kc][0] === 0xe9) {
          sawRePress = true;
        }
      }
    }
    expect(sawRePress).toBe(true);

    // unicodeKeymapEnabled = false blocks new unmapped Unicode chars
    presenter.setUnicodeKeymapEnabled(false);
    expect(presenter.injectText("你好")).toBe(0);
    presenter.setUnicodeKeymapEnabled(true);

    // Hold Shift_L externally and ensure injectText("A") keeps Shift_L pressed
    presenter.injectKeysym(0xffe1, true); // Shift_L (keycode 50)
    expect(presenter.injectText("A")).toBe(1);
    expect((server.pressedKeys[50 >> 3] & (1 << (50 & 7))) !== 0).toBe(true);

    // Also hold Control_L and verify releaseAllPressedKeys() clears both
    presenter.injectKeysym(0xffe3, true); // Control_L (keycode 37)
    receivedChunks.length = 0;
    const releasedCount = presenter.releaseAllPressedKeys();
    expect(releasedCount).toBeGreaterThanOrEqual(2);
    await new Promise((r) => setTimeout(r, 20));
    expect(server.pressedKeys[50 >> 3] & (1 << (50 & 7))).toBe(0);
    expect(server.pressedKeys[37 >> 3] & (1 << (37 & 7))).toBe(0);

    presenter.dispose();
    clientStream.end();
    if (origSetImmediate === undefined) {
      delete (globalThis as any).setImmediate;
    }
  });

  it("sets X11 input focus via SetInputFocus, delivers FocusIn/FocusOut even with pointer outside, honors ICCCM WM_HINTS & WM_TAKE_FOCUS, skips override-redirect, and resets to PointerRoot", async () => {
    const origSetImmediate = (globalThis as any).setImmediate;
    if (typeof origSetImmediate !== "function") {
      (globalThis as any).setImmediate = (
        fn: (...args: any[]) => void,
        ...args: any[]
      ) => setTimeout(fn, 0, ...args);
    }

    const server = new XServer({ width: 800, height: 600 });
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

    const deadline = Date.now() + 500;
    while (Buffer.concat(receivedChunks).length < 40 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 5));
    }
    const setupReply = Buffer.concat(receivedChunks);
    receivedChunks.length = 0;
    const vendorLen = setupReply.readUInt16LE(24);
    const numFormats = setupReply[29];
    const screenOff = 40 + ((vendorLen + 3) & ~3) + numFormats * 8;
    const rootId = setupReply.readUInt32LE(screenOff);
    const baseId = setupReply.readUInt32LE(12);
    const win1 = baseId + 1;
    const win2 = baseId + 2;
    const popupWin = baseId + 3;
    const noInputWin = baseId + 4;
    const globallyActiveWin = baseId + 5;

    const sendReq = (opcode: number, detail: number, bodyWords: number[]) => {
      const b = Buffer.alloc(4 + bodyWords.length * 4);
      b[0] = opcode;
      b[1] = detail;
      b.writeUInt16LE(1 + bodyWords.length, 2);
      bodyWords.forEach((w, i) => b.writeUInt32LE(w >>> 0, 4 + i * 4));
      clientStream.write(b);
    };

    const internAtom = (name: string): number => {
      const existing = server.atomsByName.get(name);
      if (existing !== undefined) return existing;
      const id = server.nextAtomId++;
      server.atomsByName.set(name, id);
      server.atomsById.set(id, name);
      return id;
    };

    const protocolsAtom = internAtom("WM_PROTOCOLS");
    const takeFocusAtom = internAtom("WM_TAKE_FOCUS");

    // KeyPressMask (1) | KeyReleaseMask (2) | FocusChangeMask (1 << 21 = 0x200000)
    const eventMaskVal = 0x200003;
    // Create win1 at (100, 100) 200x150
    sendReq(1, 24, [
      win1,
      rootId,
      (100 << 16) | 100,
      (150 << 16) | 200,
      0,
      0,
      0x00000800,
      eventMaskVal,
    ]);
    // Create win2 at (400, 100) 200x150
    sendReq(1, 24, [
      win2,
      rootId,
      (100 << 16) | 400,
      (150 << 16) | 200,
      0,
      0,
      0x00000800,
      eventMaskVal,
    ]);
    // Create override-redirect popupWin
    sendReq(1, 24, [
      popupWin,
      rootId,
      (120 << 16) | 420,
      (60 << 16) | 120,
      0,
      0,
      0x00000a00, // override-redirect + eventMask
      1,
      eventMaskVal,
    ]);
    // Create noInputWin and globallyActiveWin
    sendReq(1, 24, [
      noInputWin,
      rootId,
      (300 << 16) | 100,
      (80 << 16) | 100,
      0,
      0,
      0x00000800,
      eventMaskVal,
    ]);
    sendReq(1, 24, [
      globallyActiveWin,
      rootId,
      (300 << 16) | 250,
      (80 << 16) | 100,
      0,
      0,
      0x00000800,
      eventMaskVal,
    ]);

    for (const w of [win1, win2, popupWin, noInputWin, globallyActiveWin]) {
      sendReq(8, 0, [w]); // MapWindow
    }
    await new Promise((r) => setTimeout(r, 30));
    presenter.syncNow();
    receivedChunks.length = 0;

    // 1. Focus win1 while X11 pointer sits at root (0, 0) outside win1
    server.injectPointerMove(0, 0);
    expect(presenter.focusWindow(win1)).toBe(true);
    expect(server.focus.wid).toBe(win1);

    // Key injection must still reach win1 even though pointer is over root (0, 0)
    expect(presenter.injectText("a")).toBe(1);
    await new Promise((r) => setTimeout(r, 25));

    const buf1 = Buffer.concat(receivedChunks);
    const events1: Array<{ type: number; wid: number }> = [];
    for (let off = 0; off + 32 <= buf1.length; off += 32) {
      const type = buf1[off]! & 0x7f;
      const wid =
        type === 9 || type === 10
          ? buf1.readUInt32LE(off + 4)
          : buf1.readUInt32LE(off + 12);
      events1.push({ type, wid });
    }
    expect(events1.some((e) => e.type === 9 && e.wid === win1)).toBe(true); // FocusIn
    expect(events1.some((e) => e.type === 2 && e.wid === win1)).toBe(true); // KeyPress

    // 2. Focus win2 (Locally Active: WM_HINTS input=1 + WM_TAKE_FOCUS) while pointer is over win1
    const w2Obj = server.getWindow(win2);
    const hints1 = new Uint8Array(36);
    new DataView(hints1.buffer).setUint32(0, 1, true); // InputHint
    new DataView(hints1.buffer).setUint32(4, 1, true); // input = true
    w2Obj.properties.set(35, { type: 35, format: 32, data: hints1 });
    const protos2 = new Uint8Array(4);
    new DataView(protos2.buffer).setUint32(0, takeFocusAtom, true);
    w2Obj.properties.set(protocolsAtom, {
      type: 4,
      format: 32,
      data: protos2,
    });

    receivedChunks.length = 0;
    server.injectPointerMove(120, 120); // over win1
    expect(presenter.focusWindow(win2)).toBe(true);
    expect(server.focus.wid).toBe(win2);
    expect(presenter.injectText("b")).toBe(1);
    await new Promise((r) => setTimeout(r, 25));

    const buf2 = Buffer.concat(receivedChunks);
    let sawFocusOutWin1 = false;
    let sawFocusInWin2 = false;
    let sawTakeFocusWin2 = false;
    let sawKeyPressWin2 = false;
    for (let off = 0; off + 32 <= buf2.length; off += 32) {
      const type = buf2[off]! & 0x7f;
      if (type === 10 && buf2.readUInt32LE(off + 4) === win1) {
        sawFocusOutWin1 = true;
      } else if (type === 9 && buf2.readUInt32LE(off + 4) === win2) {
        sawFocusInWin2 = true;
      } else if (
        type === 33 &&
        buf2.readUInt32LE(off + 4) === win2 &&
        buf2.readUInt32LE(off + 8) === protocolsAtom &&
        buf2.readUInt32LE(off + 12) === takeFocusAtom &&
        buf2.readUInt32LE(off + 16) > 0
      ) {
        sawTakeFocusWin2 = true;
      } else if (type === 2 && buf2.readUInt32LE(off + 12) === win2) {
        sawKeyPressWin2 = true;
      }
    }
    expect(sawFocusOutWin1).toBe(true);
    expect(sawFocusInWin2).toBe(true);
    expect(sawTakeFocusWin2).toBe(true);
    expect(sawKeyPressWin2).toBe(true);

    // 3. Skip override-redirect popup windows and No-Input windows
    expect(presenter.focusWindow(popupWin)).toBe(false);
    expect(server.focus.wid).toBe(win2);

    const noInputObj = server.getWindow(noInputWin);
    const hints0 = new Uint8Array(36);
    new DataView(hints0.buffer).setUint32(0, 1, true); // InputHint
    new DataView(hints0.buffer).setUint32(4, 0, true); // input = false
    noInputObj.properties.set(35, { type: 35, format: 32, data: hints0 });
    expect(presenter.focusWindow(noInputWin)).toBe(false);
    expect(server.focus.wid).toBe(win2);

    // 4. Globally Active window (input=0, WM_TAKE_FOCUS present): sends WM_TAKE_FOCUS without forcing SetInputFocus
    const gaObj = server.getWindow(globallyActiveWin);
    gaObj.properties.set(35, { type: 35, format: 32, data: hints0 });
    gaObj.properties.set(protocolsAtom, {
      type: 4,
      format: 32,
      data: protos2,
    });
    receivedChunks.length = 0;
    expect(presenter.focusWindow(globallyActiveWin)).toBe(true);
    expect(server.focus.wid).toBe(win2); // unchanged unless client requests SetInputFocus
    await new Promise((r) => setTimeout(r, 20));
    const buf3 = Buffer.concat(receivedChunks);
    let sawTakeFocusGA = false;
    for (let off = 0; off + 32 <= buf3.length; off += 32) {
      if (
        (buf3[off]! & 0x7f) === 33 &&
        buf3.readUInt32LE(off + 4) === globallyActiveWin &&
        buf3.readUInt32LE(off + 12) === takeFocusAtom
      ) {
        sawTakeFocusGA = true;
      }
    }
    expect(sawTakeFocusGA).toBe(true);

    // 5. Reset focus back to PointerRoot
    presenter.resetFocusToPointerRoot();
    expect(server.focus.wid).toBe(1);

    presenter.dispose();
    clientStream.end();
    if (origSetImmediate === undefined) {
      delete (globalThis as any).setImmediate;
    }
  });

  it("reverts focus on UnmapWindow/UnmapSubwindows, delivers FocusIn on late FocusChange selection, and updates EWMH active/focused properties", async () => {
    const origSetImmediate = (globalThis as any).setImmediate;
    if (typeof origSetImmediate !== "function") {
      (globalThis as any).setImmediate = (
        fn: (...args: any[]) => void,
        ...args: any[]
      ) => setTimeout(fn, 0, ...args);
    }

    const server = new XServer({ width: 800, height: 600 });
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

    const deadline = Date.now() + 500;
    while (Buffer.concat(receivedChunks).length < 40 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 5));
    }
    const setupReply = Buffer.concat(receivedChunks);
    receivedChunks.length = 0;
    const vendorLen = setupReply.readUInt16LE(24);
    const numFormats = setupReply[29];
    const screenOff = 40 + ((vendorLen + 3) & ~3) + numFormats * 8;
    const rootId = setupReply.readUInt32LE(screenOff);
    const baseId = setupReply.readUInt32LE(12);
    const win1 = baseId + 1;
    const win2 = baseId + 2;
    const winLate = baseId + 3;
    const parentBox = baseId + 4;
    const childWin = baseId + 5;

    const sendReq = (opcode: number, detail: number, bodyWords: number[]) => {
      const b = Buffer.alloc(4 + bodyWords.length * 4);
      b[0] = opcode;
      b[1] = detail;
      b.writeUInt16LE(1 + bodyWords.length, 2);
      bodyWords.forEach((w, i) => b.writeUInt32LE(w >>> 0, 4 + i * 4));
      clientStream.write(b);
    };

    const internAtom = (name: string): number => {
      const existing = server.atomsByName.get(name);
      if (existing !== undefined) return existing;
      const id = server.nextAtomId++;
      server.atomsByName.set(name, id);
      server.atomsById.set(id, name);
      return id;
    };

    const readAtomList = (wid: number, atomName: string): number[] => {
      const atomId = server.atomsByName.get(atomName);
      if (!atomId) return [];
      const winObj = server.getWindow(wid);
      const prop = winObj.properties.get(atomId);
      if (!prop || prop.data.byteLength < 4) return [];
      const dv = new DataView(
        prop.data.buffer,
        prop.data.byteOffset,
        prop.data.byteLength,
      );
      const out: number[] = [];
      for (let i = 0; i + 4 <= prop.data.byteLength; i += 4) {
        out.push(dv.getUint32(i, true));
      }
      return out;
    };

    const FOCUS_CHANGE_MASK = 1 << 21;
    const KEYMAP_STATE_MASK = 1 << 14;
    const PROPERTY_CHANGE_MASK = 1 << 22;
    const CW_EVENT_MASK = 0x00000800;

    // Select PropertyChange on root so we observe EWMH PropertyNotify events
    sendReq(2, 0, [rootId, CW_EVENT_MASK, PROPERTY_CHANGE_MASK]);

    // Check _NET_SUPPORTED on root includes _NET_ACTIVE_WINDOW, _NET_WM_STATE, _NET_WM_STATE_FOCUSED
    const netActiveAtom = server.atomsByName.get("_NET_ACTIVE_WINDOW")!;
    const netWmStateAtom = server.atomsByName.get("_NET_WM_STATE")!;
    const netWmStateFocusedAtom = server.atomsByName.get(
      "_NET_WM_STATE_FOCUSED",
    )!;
    const stickyAtom = internAtom("_NET_WM_STATE_STICKY");
    expect(netActiveAtom).toBeGreaterThan(0);
    expect(netWmStateAtom).toBeGreaterThan(0);
    expect(netWmStateFocusedAtom).toBeGreaterThan(0);
    const supported = readAtomList(rootId, "_NET_SUPPORTED");
    expect(supported).toContain(netActiveAtom);
    expect(supported).toContain(netWmStateAtom);
    expect(supported).toContain(netWmStateFocusedAtom);

    // Create win1, win2 with FocusChange | PropertyChange, and winLate with eventMask = 0
    sendReq(1, 24, [
      win1,
      rootId,
      0,
      (120 << 16) | 200,
      0,
      0,
      CW_EVENT_MASK,
      FOCUS_CHANGE_MASK | PROPERTY_CHANGE_MASK,
    ]);
    sendReq(1, 24, [
      win2,
      rootId,
      (10 << 16) | 220,
      (120 << 16) | 200,
      0,
      0,
      CW_EVENT_MASK,
      FOCUS_CHANGE_MASK | PROPERTY_CHANGE_MASK,
    ]);
    sendReq(1, 24, [
      winLate,
      rootId,
      (20 << 16) | 440,
      (120 << 16) | 200,
      0,
      0,
      0,
    ]);
    sendReq(1, 24, [parentBox, rootId, 0, (120 << 16) | 200, 0, 0, 0]);
    sendReq(1, 24, [
      childWin,
      parentBox,
      0,
      (80 << 16) | 120,
      0,
      0,
      CW_EVENT_MASK,
      FOCUS_CHANGE_MASK,
    ]);

    for (const w of [win1, win2, winLate, parentBox, childWin]) {
      sendReq(8, 0, [w]);
    }
    await new Promise((r) => setTimeout(r, 25));

    // Give win1 an existing _NET_WM_STATE atom (_NET_WM_STATE_STICKY) to ensure it is preserved
    const stickyBytes = new Uint8Array(4);
    new DataView(stickyBytes.buffer).setUint32(0, stickyAtom, true);
    server.getWindow(win1).properties.set(netWmStateAtom, {
      type: 4,
      format: 32,
      data: Buffer.from(stickyBytes),
    });

    // 1. Focus win1 -> EWMH _NET_ACTIVE_WINDOW=win1, _NET_WM_STATE includes FOCUSED + STICKY, PropertyNotify fired
    receivedChunks.length = 0;
    expect(presenter.focusWindow(win1)).toBe(true);
    await new Promise((r) => setTimeout(r, 25));
    expect(readAtomList(rootId, "_NET_ACTIVE_WINDOW")).toEqual([win1]);
    expect(readAtomList(win1, "_NET_WM_STATE")).toEqual([
      stickyAtom,
      netWmStateFocusedAtom,
    ]);

    const parseEvents = (buf: Buffer) => {
      const out: Array<{
        type: number;
        detail: number;
        wid: number;
        atom?: number;
      }> = [];
      for (let off = 0; off + 32 <= buf.length; off += 32) {
        const type = buf[off]! & 0x7f;
        const detail = buf[off + 1]!;
        const wid = buf.readUInt32LE(off + 4);
        const atom = type === 28 ? buf.readUInt32LE(off + 8) : undefined;
        out.push({ type, detail, wid, atom });
      }
      return out;
    };

    const evs1 = parseEvents(Buffer.concat(receivedChunks));
    expect(evs1.some((e) => e.type === 9 && e.wid === win1)).toBe(true);
    expect(
      evs1.some(
        (e) => e.type === 28 && e.wid === rootId && e.atom === netActiveAtom,
      ),
    ).toBe(true);
    expect(
      evs1.some(
        (e) => e.type === 28 && e.wid === win1 && e.atom === netWmStateAtom,
      ),
    ).toBe(true);

    // 2. Unmap win1 -> focus reverts to PointerRoot (1), FocusOut delivered, _NET_ACTIVE_WINDOW=0, FOCUSED removed
    receivedChunks.length = 0;
    sendReq(10, 0, [win1]); // UnmapWindow
    await new Promise((r) => setTimeout(r, 25));
    expect(server.focus.wid).toBe(1);
    expect(readAtomList(rootId, "_NET_ACTIVE_WINDOW")).toEqual([0]);
    expect(readAtomList(win1, "_NET_WM_STATE")).toEqual([stickyAtom]);
    const evsUnmap = parseEvents(Buffer.concat(receivedChunks));
    expect(evsUnmap.some((e) => e.type === 10 && e.wid === win1)).toBe(true);

    // 3. Re-map win1 and focus again -> fresh FocusIn IS delivered
    receivedChunks.length = 0;
    sendReq(8, 0, [win1]);
    await new Promise((r) => setTimeout(r, 20));
    expect(presenter.focusWindow(win1)).toBe(true);
    await new Promise((r) => setTimeout(r, 20));
    const evsRemap = parseEvents(Buffer.concat(receivedChunks));
    expect(evsRemap.some((e) => e.type === 9 && e.wid === win1)).toBe(true);

    // 4. Move focus from win1 to win2 -> removes FOCUSED from win1, adds to win2
    expect(presenter.focusWindow(win2)).toBe(true);
    await new Promise((r) => setTimeout(r, 20));
    expect(readAtomList(win1, "_NET_WM_STATE")).toEqual([stickyAtom]);
    expect(readAtomList(win2, "_NET_WM_STATE")).toEqual([
      netWmStateFocusedAtom,
    ]);
    expect(readAtomList(rootId, "_NET_ACTIVE_WINDOW")).toEqual([win2]);

    // resetFocusToPointerRoot clears FOCUSED from win2 and sets _NET_ACTIVE_WINDOW to 0
    presenter.resetFocusToPointerRoot();
    expect(readAtomList(win2, "_NET_WM_STATE")).toEqual([]);
    expect(readAtomList(rootId, "_NET_ACTIVE_WINDOW")).toEqual([0]);

    // 5. Late FocusChange selection on already-focused winLate delivers NotifyNonlinear FocusIn + KeymapNotify once
    expect(presenter.focusWindow(winLate)).toBe(true);
    expect(server.focus.wid).toBe(winLate);
    await new Promise((r) => setTimeout(r, 20));
    receivedChunks.length = 0;

    sendReq(2, 0, [
      winLate,
      CW_EVENT_MASK,
      FOCUS_CHANGE_MASK | KEYMAP_STATE_MASK,
    ]);
    await new Promise((r) => setTimeout(r, 25));
    const evsLate = parseEvents(Buffer.concat(receivedChunks));
    expect(
      evsLate.filter(
        (e) => e.type === 9 && e.wid === winLate && e.detail === 3,
      ),
    ).toHaveLength(1);
    expect(evsLate.some((e) => e.type === 11)).toBe(true); // KeymapNotify

    // Repeating ChangeWindowAttributes with FocusChange already set must NOT emit duplicate FocusIn
    receivedChunks.length = 0;
    sendReq(2, 0, [
      winLate,
      CW_EVENT_MASK,
      FOCUS_CHANGE_MASK | KEYMAP_STATE_MASK | PROPERTY_CHANGE_MASK,
    ]);
    await new Promise((r) => setTimeout(r, 20));
    expect(
      parseEvents(Buffer.concat(receivedChunks)).filter(
        (e) => e.type === 9 && e.wid === winLate,
      ),
    ).toHaveLength(0);

    // 6. UnmapSubwindows on parentBox reverts focus when childWin holds focus
    sendReq(42, 1, [childWin, 0]);
    await new Promise((r) => setTimeout(r, 15));
    expect(server.focus.wid).toBe(childWin);
    receivedChunks.length = 0;
    sendReq(11, 0, [parentBox]); // UnmapSubwindows
    await new Promise((r) => setTimeout(r, 25));
    expect(server.focus.wid).toBe(1);
    expect(
      parseEvents(Buffer.concat(receivedChunks)).some(
        (e) => e.type === 10 && e.wid === childWin,
      ),
    ).toBe(true);

    presenter.dispose();
    clientStream.end();
    if (origSetImmediate === undefined) {
      delete (globalThis as any).setImmediate;
    }
  });

  it("publishes _NET_SUPPORTING_WM_CHECK, uses monotonic millisecond timestamps, resolves top-level EWMH focus for child windows, and syncs cursor changes", async () => {
    const origSetImmediate = (globalThis as any).setImmediate;
    if (typeof origSetImmediate !== "function") {
      (globalThis as any).setImmediate = (
        fn: (...args: any[]) => void,
        ...args: any[]
      ) => setTimeout(fn, 0, ...args);
    }

    const server = new XServer({ width: 800, height: 600 });
    const [clientStream, serverStream] = createStreamPair();
    server.addClientStream(serverStream);

    const cursorEvents: Array<{ windowId: number; cssCursor: string }> = [];
    const opened: number[] = [];
    const presenter = new RootlessX11Presenter(server, {
      onWindowOpen: (info) => opened.push(info.id),
      onWindowUpdate: jest.fn(),
      onWindowClose: jest.fn(),
      getCanvasContext: () => null,
      onCursorChange: (windowId, cssCursor) => {
        cursorEvents.push({ windowId, cssCursor });
      },
    });

    const receivedChunks: Buffer[] = [];
    clientStream.on("data", (d: Buffer) => receivedChunks.push(d));

    const setup = Buffer.alloc(12);
    setup[0] = 0x6c;
    setup.writeUInt16LE(11, 2);
    clientStream.write(setup);

    const deadline = Date.now() + 500;
    while (Buffer.concat(receivedChunks).length < 40 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 5));
    }
    const setupReply = Buffer.concat(receivedChunks);
    receivedChunks.length = 0;
    const vendorLen = setupReply.readUInt16LE(24);
    const numFormats = setupReply[29];
    const screenOff = 40 + ((vendorLen + 3) & ~3) + numFormats * 8;
    const rootId = setupReply.readUInt32LE(screenOff);
    const baseId = setupReply.readUInt32LE(12);

    const sendReq = (opcode: number, detail: number, bodyWords: number[]) => {
      const b = Buffer.alloc(4 + bodyWords.length * 4);
      b[0] = opcode;
      b[1] = detail;
      b.writeUInt16LE(1 + bodyWords.length, 2);
      bodyWords.forEach((w, i) => b.writeUInt32LE(w >>> 0, 4 + i * 4));
      clientStream.write(b);
    };

    const readAtomList = (wid: number, atomName: string): number[] => {
      const atomId = server.atomsByName.get(atomName);
      if (!atomId) return [];
      const winObj = server.getWindow(wid);
      const prop = winObj.properties.get(atomId);
      if (!prop || prop.data.byteLength < 4) return [];
      const dv = new DataView(
        prop.data.buffer,
        prop.data.byteOffset,
        prop.data.byteLength,
      );
      const out: number[] = [];
      for (let i = 0; i + 4 <= prop.data.byteLength; i += 4) {
        out.push(dv.getUint32(i, true));
      }
      return out;
    };

    // 1. _NET_SUPPORTING_WM_CHECK is published on root and check window, without opening a DOM dialog
    const wmCheckAtom = server.atomsByName.get("_NET_SUPPORTING_WM_CHECK")!;
    const netWmNameAtom = server.atomsByName.get("_NET_WM_NAME")!;
    expect(wmCheckAtom).toBeGreaterThan(0);
    expect(readAtomList(rootId, "_NET_SUPPORTED")).toContain(wmCheckAtom);
    const rootCheckIds = readAtomList(rootId, "_NET_SUPPORTING_WM_CHECK");
    expect(rootCheckIds).toHaveLength(1);
    const wmCheckWid = rootCheckIds[0]!;
    expect(readAtomList(wmCheckWid, "_NET_SUPPORTING_WM_CHECK")).toEqual([
      wmCheckWid,
    ]);
    const wmNameProp = server
      .getWindow(wmCheckWid)
      .properties.get(netWmNameAtom);
    expect(Buffer.from(wmNameProp.data).toString("utf8")).toBe("ShadowClaw");
    presenter.syncNow();
    expect(opened).not.toContain(wmCheckWid);

    // 2. Monotonic millisecond timestamps on server.now()
    const t1 = server.now();
    await new Promise((r) => setTimeout(r, 15));
    const t2 = server.now();
    expect(t1).toBeGreaterThan(0);
    expect(t2 - t1).toBeGreaterThanOrEqual(10);

    // 3. Child window SetInputFocus preserves EWMH _NET_ACTIVE_WINDOW & _NET_WM_STATE_FOCUSED on top-level window
    const topWin = baseId + 1;
    const childWin = baseId + 2;
    const cursorText = baseId + 3;
    const cursorPointer = baseId + 4;
    const FOCUS_CHANGE_MASK = 1 << 21;
    const CW_EVENT_MASK = 0x00000800;
    const CW_CURSOR = 0x00004000;

    sendReq(1, 24, [
      topWin,
      rootId,
      0,
      (300 << 16) | 400,
      0,
      0,
      CW_EVENT_MASK,
      FOCUS_CHANGE_MASK,
    ]);
    sendReq(1, 24, [
      childWin,
      topWin,
      (20 << 16) | 20,
      (120 << 16) | 120,
      0,
      0,
      CW_EVENT_MASK,
      FOCUS_CHANGE_MASK,
    ]);
    sendReq(8, 0, [topWin]);
    sendReq(8, 0, [childWin]);
    await new Promise((r) => setTimeout(r, 25));
    presenter.syncNow();

    expect(presenter.focusWindow(topWin)).toBe(true);
    expect(readAtomList(rootId, "_NET_ACTIVE_WINDOW")).toEqual([topWin]);

    sendReq(42, 1, [childWin, 0]);
    await new Promise((r) => setTimeout(r, 20));
    expect(server.focus.wid).toBe(childWin);
    expect(readAtomList(rootId, "_NET_ACTIVE_WINDOW")).toEqual([topWin]);
    const netWmStateFocused = server.atomsByName.get("_NET_WM_STATE_FOCUSED")!;
    expect(readAtomList(topWin, "_NET_WM_STATE")).toContain(netWmStateFocused);

    // 4. Cursor resolution propagates across pointer move and CWCursor updates without duplicate callbacks
    server.resources.set(cursorText, {
      type: "cursor",
      id: cursorText,
      sourceChar: 152, // XC_xterm -> "text"
    });
    server.resources.set(cursorPointer, {
      type: "cursor",
      id: cursorPointer,
      sourceChar: 58, // XC_hand1 -> "pointer"
    });

    sendReq(2, 0, [topWin, CW_CURSOR, cursorPointer]);
    sendReq(2, 0, [childWin, CW_CURSOR, cursorText]);
    await new Promise((r) => setTimeout(r, 20));

    cursorEvents.length = 0;
    presenter.handlePointerMove(topWin, 50, 50); // inside childWin
    presenter.handlePointerMove(topWin, 55, 55); // still inside childWin -> deduplicated
    expect(cursorEvents).toEqual([{ windowId: topWin, cssCursor: "text" }]);

    presenter.handlePointerMove(topWin, 10, 10); // outside childWin, over topWin
    expect(cursorEvents).toEqual([
      { windowId: topWin, cssCursor: "text" },
      { windowId: topWin, cssCursor: "pointer" },
    ]);

    presenter.dispose();
    clientStream.end();
    if (origSetImmediate === undefined) {
      delete (globalThis as any).setImmediate;
    }
  });

  it("delivers X11-compliant FocusIn/FocusOut hierarchy details for child focus_window transitions and preserves child focus on focusWindow()", async () => {
    const origSetImmediate = (globalThis as any).setImmediate;
    if (typeof origSetImmediate !== "function") {
      (globalThis as any).setImmediate = (
        fn: (...args: any[]) => void,
        ...args: any[]
      ) => setTimeout(fn, 0, ...args);
    }

    const server = new XServer({ width: 800, height: 600 });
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

    const deadline = Date.now() + 500;
    while (Buffer.concat(receivedChunks).length < 40 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 5));
    }
    const setupReply = Buffer.concat(receivedChunks);
    receivedChunks.length = 0;
    const vendorLen = setupReply.readUInt16LE(24);
    const numFormats = setupReply[29];
    const screenOff = 40 + ((vendorLen + 3) & ~3) + numFormats * 8;
    const rootId = setupReply.readUInt32LE(screenOff);
    const baseId = setupReply.readUInt32LE(12);
    const topWin = baseId + 1;
    const focusChild = baseId + 2;

    const sendReq = (opcode: number, detail: number, bodyWords: number[]) => {
      const b = Buffer.alloc(4 + bodyWords.length * 4);
      b[0] = opcode;
      b[1] = detail;
      b.writeUInt16LE(1 + bodyWords.length, 2);
      bodyWords.forEach((w, i) => b.writeUInt32LE(w >>> 0, 4 + i * 4));
      clientStream.write(b);
    };

    const FOCUS_CHANGE_MASK = 1 << 21;
    const CW_EVENT_MASK = 0x00000800;

    // Top-level window with FocusChangeMask and InputOnly child focus_window (GTK3/LibreOffice pattern)
    sendReq(1, 24, [
      topWin,
      rootId,
      0,
      (400 << 16) | 600,
      0,
      0,
      CW_EVENT_MASK,
      FOCUS_CHANGE_MASK,
    ]);
    sendReq(1, 0, [
      focusChild,
      topWin,
      ((-1 & 0xffff) << 16) | (-1 & 0xffff),
      (1 << 16) | 1,
      2 << 16, // borderWidth=0, class=InputOnly(2)
      0, // visual=CopyFromParent
      CW_EVENT_MASK,
      FOCUS_CHANGE_MASK,
    ]);
    sendReq(8, 0, [focusChild]);
    sendReq(8, 0, [topWin]);
    await new Promise((r) => setTimeout(r, 30));
    presenter.syncNow();

    expect(presenter.focusWindow(topWin)).toBe(true);
    await new Promise((r) => setTimeout(r, 20));
    receivedChunks.length = 0;

    // Client moves focus from topWin to focusChild (WM_TAKE_FOCUS -> XSetInputFocus)
    sendReq(42, 2, [focusChild, 0]);
    await new Promise((r) => setTimeout(r, 25));

    const parseFocusEvents = (buf: Buffer) => {
      const out: Array<{ type: number; detail: number; wid: number }> = [];
      for (let off = 0; off + 32 <= buf.length; off += 32) {
        const type = buf[off]! & 0x7f;
        if (type === 9 || type === 10) {
          out.push({
            type,
            detail: buf[off + 1]!,
            wid: buf.readUInt32LE(off + 4),
          });
        }
      }
      return out;
    };

    const childFocusEvs = parseFocusEvents(Buffer.concat(receivedChunks));
    // topWin must receive NotifyInferior (2), NOT NotifyAncestor (0), so toplevel stays focused
    expect(childFocusEvs).toContainEqual({
      type: 10,
      detail: 2,
      wid: topWin,
    });
    expect(childFocusEvs).toContainEqual({
      type: 9,
      detail: 0,
      wid: focusChild,
    });
    expect(server.focus.wid).toBe(focusChild);

    // Re-calling focusWindow(topWin) while descendant focusChild holds focus must keep focusChild focused
    receivedChunks.length = 0;
    expect(presenter.focusWindow(topWin)).toBe(true);
    await new Promise((r) => setTimeout(r, 20));
    expect(server.focus.wid).toBe(focusChild);
    expect(parseFocusEvents(Buffer.concat(receivedChunks))).toHaveLength(0);

    // Moving focus back from focusChild to topWin sends NotifyAncestor FocusOut on child and NotifyInferior FocusIn on parent
    receivedChunks.length = 0;
    sendReq(42, 1, [topWin, 0]);
    await new Promise((r) => setTimeout(r, 25));
    const backFocusEvs = parseFocusEvents(Buffer.concat(receivedChunks));
    expect(backFocusEvs).toContainEqual({
      type: 10,
      detail: 0,
      wid: focusChild,
    });
    expect(backFocusEvs).toContainEqual({
      type: 9,
      detail: 2,
      wid: topWin,
    });

    presenter.dispose();
    clientStream.end();
    if (origSetImmediate === undefined) {
      delete (globalThis as any).setImmediate;
    }
  });

  it("keeps mapped override-redirect popups stacked above raised normal windows and ignores InputOnly windows in presentation", async () => {
    const origSetImmediate = (globalThis as any).setImmediate;
    if (typeof origSetImmediate !== "function") {
      (globalThis as any).setImmediate = (
        fn: (...args: any[]) => void,
        ...args: any[]
      ) => setTimeout(fn, 0, ...args);
    }

    const server = new XServer({ width: 800, height: 600 });
    const [clientStream, serverStream] = createStreamPair();
    server.addClientStream(serverStream);

    const opened: X11WindowInfo[] = [];
    const { ctx, putImageData } = makeFakeCanvasContext();
    const presenter = new RootlessX11Presenter(server, {
      onWindowOpen: (info) => opened.push(info),
      onWindowUpdate: jest.fn(),
      onWindowClose: jest.fn(),
      getCanvasContext: (wid) =>
        opened.some((w) => w.id === wid) ? ctx : null,
    });

    const receivedChunks: Buffer[] = [];
    clientStream.on("data", (d: Buffer) => receivedChunks.push(d));

    const setup = Buffer.alloc(12);
    setup[0] = 0x6c;
    setup.writeUInt16LE(11, 2);
    clientStream.write(setup);

    const deadline = Date.now() + 500;
    while (Buffer.concat(receivedChunks).length < 40 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 5));
    }
    const setupReply = Buffer.concat(receivedChunks);
    receivedChunks.length = 0;
    const vendorLen = setupReply.readUInt16LE(24);
    const numFormats = setupReply[29];
    const screenOff = 40 + ((vendorLen + 3) & ~3) + numFormats * 8;
    const rootId = setupReply.readUInt32LE(screenOff);
    const baseId = setupReply.readUInt32LE(12);
    const mainWin = baseId + 1;
    const inputOnlyChild = baseId + 2;
    const popupWin = baseId + 3;
    const inputOnlyTop = baseId + 4;

    const sendReq = (opcode: number, detail: number, bodyWords: number[]) => {
      const b = Buffer.alloc(4 + bodyWords.length * 4);
      b[0] = opcode;
      b[1] = detail;
      b.writeUInt16LE(1 + bodyWords.length, 2);
      bodyWords.forEach((w, i) => b.writeUInt32LE(w >>> 0, 4 + i * 4));
      clientStream.write(b);
    };

    // mainWin (InputOutput) with white pixels and an overlapping mapped InputOnly child
    sendReq(1, 24, [mainWin, rootId, 0, (200 << 16) | 300, 0, 0, 0]);
    sendReq(1, 0, [
      inputOnlyChild,
      mainWin,
      0,
      (100 << 16) | 100,
      2 << 16, // borderWidth=0, class=InputOnly(2)
      0,
      0,
    ]);
    sendReq(1, 24, [
      popupWin,
      rootId,
      (20 << 16) | 10,
      (120 << 16) | 140,
      0,
      0,
      0x00000200, // overrideRedirect = true
      1,
    ]);
    sendReq(1, 0, [
      inputOnlyTop,
      rootId,
      (200 << 16) | 200,
      (50 << 16) | 50,
      2 << 16, // borderWidth=0, class=InputOnly(2)
      0,
      0x00000200,
      1,
    ]);
    sendReq(8, 0, [inputOnlyChild]);
    sendReq(8, 0, [mainWin]);
    sendReq(8, 0, [popupWin]);
    sendReq(8, 0, [inputOnlyTop]);
    await new Promise((r) => setTimeout(r, 30));

    // Paint mainWin white (0xffffff) and notify damage (matching X11 drawing requests)
    server.getWindow(mainWin).raster.data.fill(0xffffff);
    server.damageWindow(server.getWindow(mainWin));
    presenter.syncNow();

    // Top-level InputOnly window must NOT be opened as a visible window
    expect(opened.map((w) => w.id)).toEqual([mainWin, popupWin]);

    // InputOnly child must NOT overwrite mainWin's white pixels with black
    const lastMainCall = [...putImageData.mock.calls]
      .reverse()
      .find((c) => c[0].width === 300 && c[0].height === 200);
    expect(lastMainCall).toBeDefined();
    expect(lastMainCall![0].data[0]).toBe(255);
    expect(lastMainCall![0].data[1]).toBe(255);
    expect(lastMainCall![0].data[2]).toBe(255);

    // Raising mainWin while popupWin is mapped must keep popupWin stacked above mainWin
    presenter.raiseWindow(mainWin);
    const rootIds = server.root.children.map((w: any) => w.id);
    expect(rootIds.indexOf(popupWin)).toBeGreaterThan(rootIds.indexOf(mainWin));
    server.injectPointerMove(30, 40);
    expect(server.pointerWindow().id).toBe(popupWin);

    presenter.dispose();
    clientStream.end();
    if (origSetImmediate === undefined) {
      delete (globalThis as any).setImmediate;
    }
  });

  it("tracks per-window dirty rects, skips clean windows, unions multiple damages, preserves child borders, and handles invalidateWindow + null context", () => {
    const server = makeFakeServer(500, 300);
    const ctxMap = new Map<number, ReturnType<typeof makeFakeCanvasContext>>();
    let allowCtxA = true;

    const childWithBorder = makeFakeWindow(101, 20, 20, {
      x: 40,
      y: 40,
      borderWidth: 4,
      borderPixel: 0xff0000,
      fill: 0x00ff00,
    });
    const winA = makeFakeWindow(100, 100, 100, {
      x: 0,
      y: 0,
      fill: 0x111111,
      children: [childWithBorder],
    });
    const winB = makeFakeWindow(200, 100, 100, {
      x: 200,
      y: 0,
      fill: 0x222222,
    });
    server.root.children!.push(winA, winB);

    const presenter = new RootlessX11Presenter(server, {
      onWindowOpen: (info) => {
        ctxMap.set(info.id, makeFakeCanvasContext());
      },
      onWindowUpdate: jest.fn(),
      onWindowClose: (id) => ctxMap.delete(id),
      getCanvasContext: (id) =>
        id === 100 && !allowCtxA ? null : (ctxMap.get(id)?.ctx ?? null),
    });

    presenter.syncNow();
    const ctxA = ctxMap.get(100)!;
    const ctxB = ctxMap.get(200)!;
    expect(ctxA.putImageData).toHaveBeenCalledTimes(1);
    expect(ctxB.putImageData).toHaveBeenCalledTimes(1);
    expect(ctxA.putImageData).toHaveBeenLastCalledWith(
      expect.anything(),
      0,
      0,
      0,
      0,
      100,
      100,
    );

    ctxA.putImageData.mockClear();
    ctxB.putImageData.mockClear();

    // Update pixel inside winA and emit damage only for that sub-rect
    winA.raster!.data[20 * 100 + 10] = 0xabcdef;
    winA.raster!.data[0] = 0xdeadbe; // outside dirty rect, must NOT be recomposited
    server.emitEvent("damage", { x: 10, y: 20, width: 30, height: 15 });
    presenter.syncNow();

    expect(ctxB.putImageData).not.toHaveBeenCalled();
    expect(ctxA.putImageData).toHaveBeenCalledTimes(1);
    expect(ctxA.putImageData).toHaveBeenLastCalledWith(
      expect.anything(),
      0,
      0,
      10,
      20,
      30,
      15,
    );
    const imgA = ctxA.putImageData.mock.calls[0]![0] as ImageData;
    const dirtyOff = (20 * 100 + 10) * 4;
    expect(Array.from(imgA.data.slice(dirtyOff, dirtyOff + 4))).toEqual([
      0xab, 0xcd, 0xef, 0xff,
    ]);
    // Outside dirty rect retains old color 0x111111
    expect(Array.from(imgA.data.slice(0, 4))).toEqual([0x11, 0x11, 0x11, 0xff]);

    // Multiple damages before sync union into one bounding rect
    ctxA.putImageData.mockClear();
    server.emitEvent("damage", { x: 2, y: 3, width: 10, height: 10 });
    server.emitEvent("damage", { x: 20, y: 15, width: 12, height: 8 });
    presenter.syncNow();
    expect(ctxA.putImageData).toHaveBeenCalledTimes(1);
    expect(ctxA.putImageData).toHaveBeenLastCalledWith(
      expect.anything(),
      0,
      0,
      2,
      3,
      30,
      20,
    );

    // Child window border (4px around x=40..60, y=40..60 -> border at x=36..40) touching dirty rect is NOT culled
    ctxA.putImageData.mockClear();
    childWithBorder.borderPixel = 0x336699;
    server.emitEvent("damage", { x: 35, y: 42, width: 3, height: 4 });
    presenter.syncNow();
    expect(ctxA.putImageData).toHaveBeenLastCalledWith(
      expect.anything(),
      0,
      0,
      35,
      42,
      3,
      4,
    );
    const borderOff = (42 * 100 + 36) * 4;
    expect(Array.from(imgA.data.slice(borderOff, borderOff + 4))).toEqual([
      0x33, 0x66, 0x99, 0xff,
    ]);

    // Minimized / null context skips upload and preserves dirty state until context returns
    ctxA.putImageData.mockClear();
    allowCtxA = false;
    winA.raster!.data[5 * 100 + 5] = 0x123456;
    server.emitEvent("damage", { x: 5, y: 5, width: 4, height: 4 });
    presenter.syncNow();
    expect(ctxA.putImageData).not.toHaveBeenCalled();

    allowCtxA = true;
    presenter.syncNow();
    expect(ctxA.putImageData).toHaveBeenCalledTimes(1);
    expect(ctxA.putImageData).toHaveBeenLastCalledWith(
      expect.anything(),
      0,
      0,
      5,
      5,
      4,
      4,
    );
    const restoredOff = (5 * 100 + 5) * 4;
    expect(Array.from(imgA.data.slice(restoredOff, restoredOff + 4))).toEqual([
      0x12, 0x34, 0x56, 0xff,
    ]);

    // invalidateWindow forces full repaint even without damage event
    ctxA.putImageData.mockClear();
    (presenter as any).invalidateWindow(100);
    presenter.syncNow();
    expect(ctxA.putImageData).toHaveBeenCalledTimes(1);
    expect(ctxA.putImageData).toHaveBeenLastCalledWith(
      expect.anything(),
      0,
      0,
      0,
      0,
      100,
      100,
    );

    // Resize resets fullDirty and recreates imageData
    ctxA.putImageData.mockClear();
    winA.width = 120;
    winA.height = 80;
    winA.raster = {
      width: 120,
      height: 80,
      data: new Uint32Array(120 * 80).fill(0x554433),
    };
    server.emitEvent("damage", { x: 0, y: 0, width: 10, height: 10 });
    presenter.syncNow();
    expect(ctxA.putImageData).toHaveBeenLastCalledWith(
      expect.objectContaining({ width: 120, height: 80 }),
      0,
      0,
      0,
      0,
      120,
      80,
    );

    presenter.dispose();
  });

  it("uploads only the damaged sub-rect on a real node-x11 XServer PutImage", () => {
    const server = new XServer({ width: 320, height: 240 });
    const fakeClient = {
      alive: true,
      ready: true,
      resourceBase: 0x200000,
      resourceMask: 0x1fffff,
      seq: 1,
      sendEvent: jest.fn(),
      send: jest.fn(),
      startReply: () => Buffer.alloc(32),
    };
    const wid = 0x200001;
    const gcid = 0x200002;
    const cw = Buffer.alloc(28);
    cw.writeUInt32LE(wid, 0);
    cw.writeUInt32LE(server.root.id, 4);
    cw.writeUInt16LE(200, 12);
    cw.writeUInt16LE(150, 14);
    cw.writeUInt16LE(1, 18);
    cw.writeUInt32LE(server.rootVisual, 20);
    server.handlers[1](fakeClient, 24, cw);
    const mw = Buffer.alloc(4);
    mw.writeUInt32LE(wid, 0);
    server.handlers[8](fakeClient, 0, mw);
    const cg = Buffer.alloc(12);
    cg.writeUInt32LE(gcid, 0);
    cg.writeUInt32LE(wid, 4);
    server.handlers[55](fakeClient, 0, cg);

    const ctx = makeFakeCanvasContext();
    const presenter = new RootlessX11Presenter(server, {
      onWindowOpen: jest.fn(),
      onWindowUpdate: jest.fn(),
      onWindowClose: jest.fn(),
      getCanvasContext: () => ctx.ctx,
    });
    presenter.syncNow();
    ctx.putImageData.mockClear();

    const putBody = Buffer.alloc(20 + 16 * 12 * 4);
    putBody.writeUInt32LE(wid, 0);
    putBody.writeUInt32LE(gcid, 4);
    putBody.writeUInt16LE(16, 8);
    putBody.writeUInt16LE(12, 10);
    putBody.writeInt16LE(25, 12);
    putBody.writeInt16LE(35, 14);
    putBody[17] = 24;
    server.handlers[72](fakeClient, 2, putBody);
    presenter.syncNow();

    expect(ctx.putImageData).toHaveBeenCalledTimes(1);
    expect(ctx.putImageData).toHaveBeenCalledWith(
      expect.anything(),
      0,
      0,
      25,
      35,
      16,
      12,
    );

    presenter.dispose();
  });

  it("matches exact RGBA channels for both aligned Uint32Array fast path and unaligned byte-level fallback", () => {
    const runWithOffset = (byteOffset: number) => {
      const server = makeFakeServer(100, 100);
      const child = makeFakeWindow(101, 12, 10, {
        x: 6,
        y: 6,
        borderWidth: 2,
        borderPixel: 0x336699,
        fill: 0x112233,
      });
      const top = makeFakeWindow(100, 40, 30, {
        x: 0,
        y: 0,
        fill: 0xaabbcc,
        children: [child],
      });
      server.root.children!.push(top);

      const raw = new Uint8ClampedArray(byteOffset + 40 * 30 * 4);
      const unalignedOrAligned = raw.subarray(
        byteOffset,
        byteOffset + 40 * 30 * 4,
      );
      const putImageData = jest.fn();
      const ctx = {
        createImageData: (w: number, h: number) => ({
          width: w,
          height: h,
          data: unalignedOrAligned,
        }),
        putImageData,
      } as unknown as CanvasRenderingContext2D;

      const presenter = new RootlessX11Presenter(server, {
        onWindowOpen: jest.fn(),
        onWindowUpdate: jest.fn(),
        onWindowClose: jest.fn(),
        getCanvasContext: () => ctx,
      });
      presenter.syncNow();
      const snapshot = Array.from(unalignedOrAligned);
      presenter.dispose();
      return snapshot;
    };

    const alignedPixels = runWithOffset(0);
    const unalignedPixels = runWithOffset(1);
    expect(alignedPixels).toEqual(unalignedPixels);
    // Spot-check parent pixel (0,0) = 0xaabbcc, border pixel (4,4) = 0x336699, child pixel (6,6) = 0x112233
    expect(alignedPixels.slice(0, 4)).toEqual([0xaa, 0xbb, 0xcc, 0xff]);
    const borderOff = (4 * 40 + 4) * 4;
    expect(alignedPixels.slice(borderOff, borderOff + 4)).toEqual([
      0x33, 0x66, 0x99, 0xff,
    ]);
    const childOff = (6 * 40 + 6) * 4;
    expect(alignedPixels.slice(childOff, childOff + 4)).toEqual([
      0x11, 0x22, 0x33, 0xff,
    ]);
  });
});
