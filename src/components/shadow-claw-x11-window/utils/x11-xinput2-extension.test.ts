import { jest } from "@jest/globals";
import { createRequire } from "node:module";
import { installX11XInput2Extension } from "./x11-xinput2-extension.js";

const require = createRequire(import.meta.url);
const { XServer, createStreamPair } = require("x11/lib/xserver");

interface ParsedPacket {
  kind: "reply" | "error" | "event";
  raw: Buffer;
}

function createX11TestClient(server: any) {
  const [clientStream, serverStream] = createStreamPair();
  server.addClientStream(serverStream);

  let buf = Buffer.alloc(0);
  const packets: ParsedPacket[] = [];
  let initialized = false;
  let seq = 0;

  clientStream.on("data", (chunk: Buffer) => {
    buf = Buffer.concat([buf, chunk]);
    if (!initialized) {
      if (buf.length < 8) return;
      const extraWords = buf.readUInt16LE(6);
      const total = 8 + extraWords * 4;
      if (buf.length < total) return;
      packets.push({ kind: "reply", raw: buf.subarray(0, total) });
      buf = buf.subarray(total);
      initialized = true;
    }
    while (buf.length >= 32) {
      const code = buf[0]!;
      let total = 32;
      if (code === 1 || code === 35) {
        const extraWords = buf.readUInt32LE(4);
        total = 32 + extraWords * 4;
      }
      if (buf.length < total) break;
      const pkt = Buffer.from(buf.subarray(0, total));
      buf = buf.subarray(total);
      packets.push({
        kind: code === 0 ? "error" : code === 1 ? "reply" : "event",
        raw: pkt,
      });
    }
  });

  const sendRaw = (bytes: Uint8Array) => {
    seq = (seq + 1) & 0xffff;
    clientStream.write(Buffer.from(bytes));
  };

  const sendReq = (opcode: number, detail: number, bodyWords: number[]) => {
    const b = Buffer.alloc(4 + bodyWords.length * 4);
    b[0] = opcode;
    b[1] = detail;
    b.writeUInt16LE(1 + bodyWords.length, 2);
    bodyWords.forEach((w, i) => b.writeUInt32LE(w >>> 0, 4 + i * 4));
    sendRaw(b);
  };

  const sendReqBytes = (opcode: number, detail: number, body: Uint8Array) => {
    const padded = (body.length + 3) & ~3;
    const b = Buffer.alloc(4 + padded);
    b[0] = opcode;
    b[1] = detail;
    b.writeUInt16LE(1 + padded / 4, 2);
    b.set(body, 4);
    sendRaw(b);
  };

  const waitFor = async (
    predicate: () => boolean,
    timeoutMs = 500,
  ): Promise<void> => {
    const deadline = Date.now() + timeoutMs;
    while (!predicate() && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 5));
    }
    if (!predicate()) {
      throw new Error("Timed out waiting for X11 packet");
    }
  };

  const connect = async () => {
    const setup = Buffer.alloc(12);
    setup[0] = 0x6c;
    setup.writeUInt16LE(11, 2);
    clientStream.write(setup);
    await waitFor(() => initialized);
    const setupReply = packets.shift()!.raw;
    const vendorLen = setupReply.readUInt16LE(24);
    const numFormats = setupReply[29]!;
    const screenOff = 40 + ((vendorLen + 3) & ~3) + numFormats * 8;
    return {
      rootId: setupReply.readUInt32LE(screenOff),
      baseId: setupReply.readUInt32LE(12),
    };
  };

  const queryExtension = async (name: string) => {
    const nameBytes = Buffer.from(name, "latin1");
    const padded = (nameBytes.length + 3) & ~3;
    const body = Buffer.alloc(4 + padded);
    body.writeUInt16LE(nameBytes.length, 0);
    nameBytes.copy(body, 4);
    const before = packets.length;
    sendReqBytes(98, 0, body);
    await waitFor(() => packets.length > before);
    const rep = packets.pop()!.raw;
    return {
      present: rep[8] === 1,
      majorOpcode: rep[9]!,
      firstEvent: rep[10]!,
      firstError: rep[11]!,
    };
  };

  return {
    stream: clientStream,
    packets,
    connect,
    queryExtension,
    sendReq,
    sendReqBytes,
    waitFor,
    close: () => clientStream.end(),
  };
}

describe("x11-xinput2-extension", () => {
  let origSetImmediate: any;

  beforeAll(() => {
    origSetImmediate = (globalThis as any).setImmediate;
    if (typeof origSetImmediate !== "function") {
      (globalThis as any).setImmediate = (
        fn: (...args: any[]) => void,
        ...args: any[]
      ) => setTimeout(fn, 0, ...args);
    }
  });

  afterAll(() => {
    if (origSetImmediate === undefined) {
      delete (globalThis as any).setImmediate;
    }
  });

  it("degrades gracefully on minimal mock servers lacking registerExtension", () => {
    expect(() =>
      installX11XInput2Extension({
        width: 800,
        height: 600,
        root: { id: 1, x: 0, y: 0, width: 800, height: 600, mapped: true },
        on: jest.fn(),
        injectPointerMove: jest.fn(),
        injectButton: jest.fn(),
        injectKey: jest.fn(),
      }),
    ).not.toThrow();
  });

  it("advertises Generic Event Extension (1.0) and XInputExtension (2.2) with virtual devices, masks, and XIQueryPointer", async () => {
    const server = new XServer({ width: 800, height: 600 });
    installX11XInput2Extension(server);
    // Idempotent second call
    installX11XInput2Extension(server);

    const client = createX11TestClient(server);
    const { rootId, baseId } = await client.connect();

    const ge = await client.queryExtension("Generic Event Extension");
    expect(ge.present).toBe(true);
    const xi = await client.queryExtension("XInputExtension");
    expect(xi.present).toBe(true);
    expect(xi.firstEvent).toBeGreaterThanOrEqual(64);

    // GEQueryVersion (minor 0)
    client.packets.length = 0;
    client.sendReq(ge.majorOpcode, 0, [(0 << 16) | 1]);
    await client.waitFor(() => client.packets.some((p) => p.kind === "reply"));
    const geRep = client.packets.find((p) => p.kind === "reply")!.raw;
    expect(geRep.readUInt16LE(8)).toBe(1);
    expect(geRep.readUInt16LE(10)).toBe(0);

    // XIQueryVersion (minor 47) requesting 2.3 -> returns 2.2
    client.packets.length = 0;
    client.sendReq(xi.majorOpcode, 47, [(3 << 16) | 2]);
    await client.waitFor(() => client.packets.some((p) => p.kind === "reply"));
    const xiVerRep = client.packets.find((p) => p.kind === "reply")!.raw;
    expect(xiVerRep.readUInt16LE(8)).toBe(2);
    expect(xiVerRep.readUInt16LE(10)).toBe(2);

    // XIQueryDevice(XIAllDevices = 0, minor 48) -> 4 virtual devices
    client.packets.length = 0;
    client.sendReq(xi.majorOpcode, 48, [0]);
    await client.waitFor(() => client.packets.some((p) => p.kind === "reply"));
    const devRep = client.packets.find((p) => p.kind === "reply")!.raw;
    expect(devRep.readUInt16LE(8)).toBe(4);
    expect(devRep.readUInt16LE(32)).toBe(2); // Virtual core pointer
    expect(devRep.readUInt16LE(34)).toBe(1); // XIMasterPointer

    // XIQueryDevice(unknown = 99) -> BadDevice error (firstError + 0)
    client.packets.length = 0;
    client.sendReq(xi.majorOpcode, 48, [99]);
    await client.waitFor(() => client.packets.some((p) => p.kind === "error"));
    const badDev = client.packets.find((p) => p.kind === "error")!.raw;
    expect(badDev[1]).toBe(xi.firstError);

    // Create & map window, select XI2 events, and round-trip XIGetSelectedEvents
    const winId = baseId + 1;
    client.sendReq(1, 24, [
      winId,
      rootId,
      (40 << 16) | 50,
      (160 << 16) | 220,
      0,
      0,
      0,
    ]);
    client.sendReq(8, 0, [winId]);
    await new Promise((r) => setTimeout(r, 20));

    // XISelectEvents (minor 46): winId, num_masks=1, deviceid=1 (XIAllMasterDevices), mask_len=1, mask=(1<<2)|(1<<6)
    const selectBody = new Uint8Array(16);
    const sdv = new DataView(selectBody.buffer);
    sdv.setUint32(0, winId, true);
    sdv.setUint16(4, 1, true);
    sdv.setUint16(8, 1, true); // XIAllMasterDevices
    sdv.setUint16(10, 1, true); // mask_len = 1 word
    sdv.setUint32(12, (1 << 2) | (1 << 6), true);
    client.sendReqBytes(xi.majorOpcode, 46, selectBody);

    // XIGetSelectedEvents (minor 60)
    client.packets.length = 0;
    client.sendReq(xi.majorOpcode, 60, [winId]);
    await client.waitFor(() => client.packets.some((p) => p.kind === "reply"));
    const selRep = client.packets.find((p) => p.kind === "reply")!.raw;
    expect(selRep.readUInt16LE(8)).toBe(1);
    expect(selRep.readUInt16LE(32)).toBe(1); // XIAllMasterDevices
    expect(selRep.readUInt16LE(34)).toBe(1); // mask_len
    expect(selRep.readUInt32LE(36)).toBe((1 << 2) | (1 << 6));

    // Move pointer to (80, 70) inside winId (at 50, 40) and press button 1 -> XIQueryPointer
    server.injectPointerMove(80, 70);
    server.injectButton(1, true);
    client.packets.length = 0;
    client.sendReq(xi.majorOpcode, 40, [winId, 2]);
    await client.waitFor(() => client.packets.some((p) => p.kind === "reply"));
    const ptrRep = client.packets.find((p) => p.kind === "reply")!.raw;
    expect(ptrRep.readUInt32LE(8)).toBe(rootId);
    expect(ptrRep.readInt32LE(16)).toBe(80 << 16); // root_x FP1616
    expect(ptrRep.readInt32LE(20)).toBe(70 << 16); // root_y FP1616
    expect(ptrRep.readInt32LE(24)).toBe(30 << 16); // win_x FP1616
    expect(ptrRep.readInt32LE(28)).toBe(30 << 16); // win_y FP1616
    expect(ptrRep.readUInt8(32)).toBe(1); // same_screen
    expect(ptrRep.readUInt16LE(34)).toBe(1); // buttons_len
    // Button 1 bit is (1 << 1) = 2 in XI2 button mask at byte 56
    expect(ptrRep.readUInt32LE(56) & (1 << 1)).toBe(1 << 1);

    client.close();
  });

  it("delivers XI2 GenericEvents without duplicate core events for XI2 clients, while non-XI2 clients still receive core events", async () => {
    const server = new XServer({ width: 800, height: 600 });
    installX11XInput2Extension(server);

    const xiClient = createX11TestClient(server);
    const coreClient = createX11TestClient(server);
    const { rootId, baseId: xiBase } = await xiClient.connect();
    const { baseId: coreBase } = await coreClient.connect();

    const xi = await xiClient.queryExtension("XInputExtension");

    const xiWin = xiBase + 1;
    const coreWin = coreBase + 1;
    const fullCoreMask =
      0x000001 | // KeyPress
      0x000002 | // KeyRelease
      0x000004 | // ButtonPress
      0x000008 | // ButtonRelease
      0x000040 | // PointerMotion
      0x000010 | // EnterWindow
      0x000020 | // LeaveWindow
      0x200000; // FocusChange

    xiClient.sendReq(1, 24, [
      xiWin,
      rootId,
      (20 << 16) | 20,
      (120 << 16) | 120,
      0,
      0,
      0x00000800,
      fullCoreMask,
    ]);
    xiClient.sendReq(8, 0, [xiWin]);

    coreClient.sendReq(1, 24, [
      coreWin,
      rootId,
      (20 << 16) | 200,
      (120 << 16) | 120,
      0,
      0,
      0x00000800,
      fullCoreMask,
    ]);
    coreClient.sendReq(8, 0, [coreWin]);
    await new Promise((r) => setTimeout(r, 25));

    // xiClient selects XI_KeyPress..XI_FocusOut (bits 2..10) for XIAllMasterDevices on xiWin
    const selectBody = new Uint8Array(16);
    const sdv = new DataView(selectBody.buffer);
    sdv.setUint32(0, xiWin, true);
    sdv.setUint16(4, 1, true);
    sdv.setUint16(8, 1, true); // XIAllMasterDevices
    sdv.setUint16(10, 1, true);
    sdv.setUint32(
      12,
      (1 << 2) |
        (1 << 3) |
        (1 << 4) |
        (1 << 5) |
        (1 << 6) |
        (1 << 7) |
        (1 << 8) |
        (1 << 9) |
        (1 << 10),
      true,
    );
    xiClient.sendReqBytes(xi.majorOpcode, 46, selectBody);
    await new Promise((r) => setTimeout(r, 20));

    xiClient.packets.length = 0;
    coreClient.packets.length = 0;

    // Focus xiWin, move inside xiWin, click & release button 1, press & release key 38
    server.handlers[42](
      null,
      1,
      Buffer.from([
        xiWin & 0xff,
        (xiWin >> 8) & 0xff,
        (xiWin >> 16) & 0xff,
        (xiWin >> 24) & 0xff,
        0,
        0,
        0,
        0,
      ]),
    );
    server.injectPointerMove(50, 50);
    server.injectButton(1, true);
    server.injectButton(1, false);
    server.injectKey(38, true);
    server.injectKey(38, false);

    // Move to coreWin and press key 38 there
    server.handlers[42](
      null,
      1,
      Buffer.from([
        coreWin & 0xff,
        (coreWin >> 8) & 0xff,
        (coreWin >> 16) & 0xff,
        (coreWin >> 24) & 0xff,
        0,
        0,
        0,
        0,
      ]),
    );
    server.injectPointerMove(230, 50);
    server.injectButton(1, true);
    server.injectButton(1, false);
    server.injectKey(38, true);
    server.injectKey(38, false);

    await new Promise((r) => setTimeout(r, 30));

    const xiEvents = xiClient.packets.filter((p) => p.kind === "event");
    const xiGeTypes = xiEvents
      .filter((p) => p.raw[0] === 35 && p.raw[1] === xi.majorOpcode)
      .map((p) => p.raw.readUInt16LE(8));
    const xiCoreDupes = xiEvents.filter(
      (p) => (p.raw[0]! & 0x7f) >= 2 && (p.raw[0]! & 0x7f) <= 10,
    );

    // XI2 client got FocusIn(9), Enter(7), Motion(6), ButtonPress(4), ButtonRelease(5), KeyPress(2), KeyRelease(3), Leave(8), FocusOut(10)
    expect(xiGeTypes).toEqual(
      expect.arrayContaining([9, 7, 6, 4, 5, 2, 3, 8, 10]),
    );
    // And ZERO duplicate core events 2..10
    expect(xiCoreDupes).toHaveLength(0);

    // Non-XI2 client still receives normal core events 2..10
    const coreTypes = coreClient.packets
      .filter((p) => p.kind === "event")
      .map((p) => p.raw[0]! & 0x7f);
    expect(coreTypes).toEqual(expect.arrayContaining([9, 7, 6, 4, 5, 2, 3]));

    xiClient.close();
    coreClient.close();
  });

  it("routes explicit XIGrabDevice motion/release cleanly and releases on XIUngrabDevice and implicit button release", async () => {
    const server = new XServer({ width: 800, height: 600 });
    installX11XInput2Extension(server);

    const client = createX11TestClient(server);
    const { rootId, baseId } = await client.connect();
    const xi = await client.queryExtension("XInputExtension");

    const winId = baseId + 1;
    client.sendReq(1, 24, [
      winId,
      rootId,
      (50 << 16) | 50,
      (100 << 16) | 100,
      0,
      0,
      0,
    ]);
    client.sendReq(8, 0, [winId]);
    await new Promise((r) => setTimeout(r, 20));

    // Explicit XIGrabDevice (minor 51): grab_window=winId, deviceid=2, mask=(1<<6)|(1<<5)
    const grabBody = new Uint8Array(24);
    const gdv = new DataView(grabBody.buffer);
    gdv.setUint32(0, winId, true); // grab_window
    gdv.setUint32(4, 0, true); // time
    gdv.setUint32(8, 0, true); // cursor
    gdv.setUint16(12, 2, true); // Master Pointer
    grabBody[14] = 1; // Async
    grabBody[15] = 1; // Async
    grabBody[16] = 0; // owner_events = false
    gdv.setUint16(18, 1, true); // mask_len = 1 word
    gdv.setUint32(20, (1 << 5) | (1 << 6), true); // XI_ButtonRelease | XI_Motion

    client.packets.length = 0;
    client.sendReqBytes(xi.majorOpcode, 51, grabBody);
    await client.waitFor(() => client.packets.some((p) => p.kind === "reply"));
    const grabRep = client.packets.find((p) => p.kind === "reply")!.raw;
    expect(grabRep[8]).toBe(0); // XIGrabSuccess

    // Move pointer OUTSIDE winId (at 10, 10) -> grabbed client still receives XI_Motion on winId
    client.packets.length = 0;
    server.injectPointerMove(10, 10);
    await new Promise((r) => setTimeout(r, 20));
    const motionEv = client.packets.find(
      (p) =>
        p.kind === "event" && p.raw[0] === 35 && p.raw.readUInt16LE(8) === 6,
    );
    expect(motionEv).toBeDefined();
    expect(motionEv!.raw.readUInt32LE(24)).toBe(winId);

    // XIUngrabDevice (minor 52): time=0, deviceid=2
    const ungrabBody = new Uint8Array(8);
    new DataView(ungrabBody.buffer).setUint16(4, 2, true);
    client.sendReqBytes(xi.majorOpcode, 52, ungrabBody);
    await new Promise((r) => setTimeout(r, 15));

    // After ungrab, moving at (10, 10) outside winId delivers nothing to winId
    client.packets.length = 0;
    server.injectPointerMove(12, 12);
    await new Promise((r) => setTimeout(r, 15));
    expect(
      client.packets.some(
        (p) =>
          p.kind === "event" && p.raw[0] === 35 && p.raw.readUInt16LE(8) === 6,
      ),
    ).toBe(false);

    client.close();
  });

  it("supports XISetFocus / XIGetFocus round-trip and reports XIModeRelative valuators with slave sourceids", async () => {
    const server = new XServer({ width: 800, height: 600 });
    installX11XInput2Extension(server);

    const client = createX11TestClient(server);
    const { rootId, baseId } = await client.connect();
    const xi = await client.queryExtension("XInputExtension");

    const winId = baseId + 1;
    client.sendReq(1, 24, [winId, rootId, 0, (100 << 16) | 100, 0, 0, 0]);
    client.sendReq(8, 0, [winId]);
    await new Promise((r) => setTimeout(r, 20));

    // XISetFocus (minor 49): focus=winId, time=0, deviceid=3
    client.sendReq(xi.majorOpcode, 49, [winId, 0, 3]);
    client.packets.length = 0;
    // XIGetFocus (minor 50): deviceid=3
    client.sendReq(xi.majorOpcode, 50, [3]);
    await client.waitFor(() => client.packets.some((p) => p.kind === "reply"));
    const focusRep = client.packets.find((p) => p.kind === "reply")!.raw;
    expect(focusRep.readUInt32LE(8)).toBe(winId);
    expect(server.focus.wid).toBe(winId);

    // XIQueryDevice(2 = Virtual core pointer) -> check valuator mode is 0 (XIModeRelative) and class sourceid is 4 (slave pointer)
    client.packets.length = 0;
    client.sendReq(xi.majorOpcode, 48, [2]);
    await client.waitFor(() => client.packets.some((p) => p.kind === "reply"));
    const devRep = client.packets.find((p) => p.kind === "reply")!.raw;
    const nameLen = devRep.readUInt16LE(32 + 8);
    const namePadded = (nameLen + 3) & ~3;
    const buttonClassOff = 32 + 12 + namePadded;
    expect(devRep.readUInt16LE(buttonClassOff + 4)).toBe(4); // sourceid = Virtual core XTEST pointer
    const val0Off = buttonClassOff + 32;
    expect(devRep.readUInt16LE(val0Off + 4)).toBe(4);
    expect(devRep.readUInt8(val0Off + 40)).toBe(0); // XIModeRelative

    client.close();
  });

  it("delivers XI_FocusIn immediately when XI_SelectEvents newly enables it on an already-focused window without duplicating", async () => {
    const server = new XServer({ width: 800, height: 600 });
    installX11XInput2Extension(server);

    const client = createX11TestClient(server);
    const { rootId, baseId } = await client.connect();
    const xi = await client.queryExtension("XInputExtension");

    const winId = baseId + 1;
    client.sendReq(1, 24, [winId, rootId, 0, (100 << 16) | 100, 0, 0, 0]);
    client.sendReq(8, 0, [winId]);
    await new Promise((r) => setTimeout(r, 20));

    // Focus winId before client selects XI_FocusIn on it
    const focusBody = new Uint8Array(8);
    new DataView(focusBody.buffer).setUint32(0, winId, true);
    server.handlers[42](null, 1, Buffer.from(focusBody));
    expect(server.focus.wid).toBe(winId);
    client.packets.length = 0;

    // Now call XISelectEvents enabling XI_FocusIn (bit 9 -> 1 << 9 = 0x200)
    const buildSelectBody = (maskBits: number) => {
      const body = new Uint8Array(16);
      const dv = new DataView(body.buffer);
      dv.setUint32(0, winId, true);
      dv.setUint16(4, 1, true); // num_masks
      dv.setUint16(8, 3, true); // Virtual core keyboard
      dv.setUint16(10, 1, true); // mask_len = 1 word
      dv.setUint32(12, maskBits, true);
      return body;
    };

    client.sendReqBytes(xi.majorOpcode, 46, buildSelectBody(1 << 9));
    await client.waitFor(() =>
      client.packets.some(
        (p) =>
          p.kind === "event" && p.raw[0] === 35 && p.raw.readUInt16LE(8) === 9,
      ),
    );
    const focusInEvents = client.packets.filter(
      (p) =>
        p.kind === "event" && p.raw[0] === 35 && p.raw.readUInt16LE(8) === 9,
    );
    expect(focusInEvents).toHaveLength(1);
    const ev = focusInEvents[0]!.raw;
    expect(ev.readUInt8(19)).toBe(3); // detail = NOTIFY_NONLINEAR
    expect(ev.readUInt32LE(24)).toBe(winId);
    expect(ev.readUInt8(49)).toBe(1); // focus = true

    // Calling XISelectEvents again while XI_FocusIn was already selected must not emit a duplicate
    client.packets.length = 0;
    client.sendReqBytes(
      xi.majorOpcode,
      46,
      buildSelectBody((1 << 9) | (1 << 10)),
    );
    await new Promise((r) => setTimeout(r, 20));
    expect(
      client.packets.some(
        (p) =>
          p.kind === "event" && p.raw[0] === 35 && p.raw.readUInt16LE(8) === 9,
      ),
    ).toBe(false);

    client.close();
  });

  it("updates window cursor and emits cursorChange on XI_CHANGE_CURSOR", async () => {
    const server = new XServer({ width: 800, height: 600 });
    installX11XInput2Extension(server);

    const client = createX11TestClient(server);
    const { rootId, baseId } = await client.connect();
    const xi = await client.queryExtension("XInputExtension");

    const winId = baseId + 1;
    const cursorId = baseId + 2;
    client.sendReq(1, 24, [winId, rootId, 0, (100 << 16) | 100, 0, 0, 0]);
    await new Promise((r) => setTimeout(r, 20));

    const cursorChanges: any[] = [];
    server.on("cursorChange", (w: any) => cursorChanges.push(w));

    // xXIChangeCursorReq: win(4) + cursor(4) + deviceid(2) + pad(2)
    const body = new Uint8Array(12);
    const dv = new DataView(body.buffer);
    dv.setUint32(0, winId, true);
    dv.setUint32(4, cursorId, true);
    dv.setUint16(8, 2, true);
    client.sendReqBytes(xi.majorOpcode, 42, body);
    await new Promise((r) => setTimeout(r, 20));

    const win = server.resources.get(winId);
    expect(win.cursor).toBe(cursorId);
    expect(cursorChanges).toHaveLength(1);
    expect(cursorChanges[0]).toBe(win);

    client.close();
  });

  it("delivers XI_RawMotion/XI_RawButton*/XI_RawKey* on root window without suppressing Expose", async () => {
    const server = new XServer({ width: 800, height: 600 });
    installX11XInput2Extension(server);

    const rootClient = createX11TestClient(server);
    const nonRootClient = createX11TestClient(server);
    const { rootId } = await rootClient.connect();
    const { baseId } = await nonRootClient.connect();
    const xi = await rootClient.queryExtension("XInputExtension");
    await nonRootClient.queryExtension("XInputExtension");

    const buildRawSelectBody = (
      wid: number,
      deviceid: number,
      maskBits: number,
    ) => {
      const body = new Uint8Array(16);
      const dv = new DataView(body.buffer);
      dv.setUint32(0, wid, true);
      dv.setUint16(4, 1, true); // num_masks
      dv.setUint16(8, deviceid, true);
      dv.setUint16(10, 1, true); // mask_len = 1 word
      dv.setUint32(12, maskBits, true);
      return body;
    };

    const rawAllMask =
      (1 << 13) | // XI_RawKeyPress
      (1 << 14) | // XI_RawKeyRelease
      (1 << 15) | // XI_RawButtonPress
      (1 << 16) | // XI_RawButtonRelease
      (1 << 17); // XI_RawMotion

    // rootClient selects all XI2 raw events on root window for XIAllMasterDevices (1)
    rootClient.sendReqBytes(
      xi.majorOpcode,
      46,
      buildRawSelectBody(rootId, 1, rawAllMask),
    );

    // nonRootClient selects XI_RawMotion on a non-root window (must NOT receive raw events)
    const childWinId = baseId + 1;
    nonRootClient.sendReq(1, 24, [
      childWinId,
      rootId,
      0,
      (100 << 16) | 100,
      0,
      0,
      0x00000800, // CWEventMask
      0x00008000, // ExposureMask
    ]);
    nonRootClient.sendReqBytes(
      xi.majorOpcode,
      46,
      buildRawSelectBody(childWinId, 1, 1 << 17),
    );
    await new Promise((r) => setTimeout(r, 20));

    rootClient.packets.length = 0;
    nonRootClient.packets.length = 0;

    // Move pointer twice and verify delta valuators + FP3232 encoding
    server.injectPointerMove(120, 90);
    server.injectPointerMove(135, 80);

    await rootClient.waitFor(
      () =>
        rootClient.packets.filter(
          (p) =>
            p.kind === "event" &&
            p.raw[0] === 35 &&
            p.raw.readUInt16LE(8) === 17,
        ).length >= 2,
    );

    const rawMotions = rootClient.packets
      .filter(
        (p) =>
          p.kind === "event" && p.raw[0] === 35 && p.raw.readUInt16LE(8) === 17,
      )
      .map((p) => p.raw);
    expect(rawMotions).toHaveLength(2);
    const second = rawMotions[1]!;
    expect(second.length).toBe(68);
    expect(second[1]).toBe(xi.majorOpcode);
    expect(second.readUInt32LE(4)).toBe(9); // (68 - 32) / 4
    expect(second.readUInt16LE(10)).toBe(2); // Virtual core pointer
    expect(second.readUInt16LE(20)).toBe(4); // Virtual core XTEST pointer (sourceid)
    expect(second.readUInt16LE(22)).toBe(1); // valuators_len = 1 word
    expect(second[32]).toBe(0x03); // mask bits for X & Y
    expect(second.readInt32LE(36)).toBe(15); // dx integral
    expect(second.readUInt32LE(40)).toBe(0);
    expect(second.readInt32LE(44)).toBe(-10); // dy integral
    expect(second.readUInt32LE(48)).toBe(0);
    expect(second.readInt32LE(52)).toBe(15); // raw dx integral
    expect(second.readInt32LE(60)).toBe(-10); // raw dy integral

    // nonRootClient must NOT receive XI_RawMotion for non-root selection
    expect(
      nonRootClient.packets.some(
        (p) =>
          p.kind === "event" && p.raw[0] === 35 && p.raw.readUInt16LE(8) === 17,
      ),
    ).toBe(false);

    // Raw button and raw key events
    rootClient.packets.length = 0;
    server.injectButton(1, true);
    server.injectButton(1, false);
    server.injectKey(38, true);
    server.injectKey(38, false);

    await rootClient.waitFor(
      () =>
        rootClient.packets.filter((p) => p.kind === "event" && p.raw[0] === 35)
          .length >= 4,
    );
    const rawButtonsAndKeys = rootClient.packets
      .filter((p) => p.kind === "event" && p.raw[0] === 35)
      .map((p) => ({
        len: p.raw.length,
        wordLen: p.raw.readUInt32LE(4),
        evtype: p.raw.readUInt16LE(8),
        deviceid: p.raw.readUInt16LE(10),
        detail: p.raw.readUInt32LE(16),
        sourceid: p.raw.readUInt16LE(20),
        valLen: p.raw.readUInt16LE(22),
      }));
    expect(rawButtonsAndKeys).toEqual([
      {
        len: 32,
        wordLen: 0,
        evtype: 15,
        deviceid: 2,
        detail: 1,
        sourceid: 4,
        valLen: 0,
      },
      {
        len: 32,
        wordLen: 0,
        evtype: 16,
        deviceid: 2,
        detail: 1,
        sourceid: 4,
        valLen: 0,
      },
      {
        len: 32,
        wordLen: 0,
        evtype: 13,
        deviceid: 3,
        detail: 38,
        sourceid: 5,
        valLen: 0,
      },
      {
        len: 32,
        wordLen: 0,
        evtype: 14,
        deviceid: 3,
        detail: 38,
        sourceid: 5,
        valLen: 0,
      },
    ]);

    // Mapping childWinId delivers core Expose (opcode 12) intact even with XI2 enabled
    nonRootClient.packets.length = 0;
    nonRootClient.sendReq(8, 0, [childWinId]);
    await nonRootClient.waitFor(() =>
      nonRootClient.packets.some((p) => p.kind === "event" && p.raw[0] === 12),
    );
    expect(
      nonRootClient.packets.some((p) => p.kind === "event" && p.raw[0] === 12),
    ).toBe(true);

    rootClient.close();
    nonRootClient.close();
  });

  it("emits XI_FOCUS_OUT/XI_FOCUS_IN with NotifyInferior/NotifyAncestor details when moving focus between parent and child", async () => {
    const server = new XServer({ width: 800, height: 600 });
    installX11XInput2Extension(server);

    const client = createX11TestClient(server);
    const { rootId, baseId } = await client.connect();
    const xi = await client.queryExtension("XInputExtension");

    const topWin = baseId + 1;
    const childWin = baseId + 2;
    client.sendReq(1, 24, [topWin, rootId, 0, (120 << 16) | 120, 0, 0, 0]);
    client.sendReq(1, 0, [childWin, topWin, 0, (1 << 16) | 1, 2 << 16, 0, 0]);
    client.sendReq(8, 0, [childWin]);
    client.sendReq(8, 0, [topWin]);

    const selectFocus = (wid: number) => {
      const body = new Uint8Array(16);
      const dv = new DataView(body.buffer);
      dv.setUint32(0, wid, true);
      dv.setUint16(4, 1, true);
      dv.setUint16(8, 3, true); // Virtual core keyboard
      dv.setUint16(10, 1, true);
      dv.setUint32(12, (1 << 9) | (1 << 10), true); // XI_FocusIn | XI_FocusOut
      client.sendReqBytes(xi.majorOpcode, 46, body);
    };
    selectFocus(topWin);
    selectFocus(childWin);
    await new Promise((r) => setTimeout(r, 20));

    // Focus topWin first
    const focusBody = (wid: number) => {
      const b = new Uint8Array(8);
      new DataView(b.buffer).setUint32(0, wid, true);
      return Buffer.from(b);
    };
    server.handlers[42](null, 1, focusBody(topWin));
    await new Promise((r) => setTimeout(r, 20));
    client.packets.length = 0;

    // Move focus from topWin to childWin -> topWin must get XI_FOCUS_OUT with detail=2 (NotifyInferior)
    server.handlers[42](null, 2, focusBody(childWin));
    await client.waitFor(
      () =>
        client.packets.filter(
          (p) =>
            p.kind === "event" &&
            p.raw[0] === 35 &&
            (p.raw.readUInt16LE(8) === 9 || p.raw.readUInt16LE(8) === 10),
        ).length >= 2,
    );

    const xiFocusEvs = client.packets
      .filter(
        (p) =>
          p.kind === "event" &&
          p.raw[0] === 35 &&
          (p.raw.readUInt16LE(8) === 9 || p.raw.readUInt16LE(8) === 10),
      )
      .map((p) => ({
        evtype: p.raw.readUInt16LE(8),
        detail: p.raw.readUInt8(19),
        wid: p.raw.readUInt32LE(24),
      }));

    expect(xiFocusEvs).toContainEqual({
      evtype: 10,
      detail: 2,
      wid: topWin,
    });
    expect(xiFocusEvs).toContainEqual({
      evtype: 9,
      detail: 0,
      wid: childWin,
    });

    client.close();
  });
});
