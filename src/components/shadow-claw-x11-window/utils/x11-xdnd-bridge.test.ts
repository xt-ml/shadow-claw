import { createRequire } from "node:module";
import { X11XdndBridge } from "./x11-xdnd-bridge.js";

const require = createRequire(import.meta.url);
const { XServer, createStreamPair } = require("x11/lib/xserver");

interface TestXClient {
  rootId: number;
  baseId: number;
  internAtom(name: string): Promise<number>;
  createWindow(
    wid: number,
    parent: number,
    x?: number,
    y?: number,
    w?: number,
    h?: number,
  ): void;
  mapWindow(wid: number): void;
  changeProperty32(
    wid: number,
    atom: number,
    typeAtom: number,
    words: number[],
  ): void;
  sendClientMessage(
    destWid: number,
    aboutWid: number,
    typeAtom: number,
    data: number[],
  ): void;
  convertSelection(
    requestor: number,
    selection: number,
    target: number,
    property: number,
    time?: number,
  ): void;
  getProperty(
    wid: number,
    atom: number,
    typeAtom?: number,
  ): Promise<{
    type: number;
    format: number;
    data: Buffer;
  }>;
  events: Buffer[];
  waitForEvent(
    predicate: (ev: Buffer) => boolean,
    timeoutMs?: number,
  ): Promise<Buffer>;
}

async function connectTestClient(server: any): Promise<TestXClient> {
  if (typeof (globalThis as any).setImmediate !== "function") {
    (globalThis as any).setImmediate = (
      fn: (...a: any[]) => void,
      ...a: any[]
    ) => setTimeout(fn, 0, ...a);
  }

  const [clientStream, serverStream] = createStreamPair();
  server.addClientStream(serverStream);

  const chunks: Buffer[] = [];
  let seq = 0;
  let setupDone = false;
  let buffer = Buffer.alloc(0);
  const events: Buffer[] = [];
  const replyQueue: Array<(pkt: Buffer) => void> = [];

  clientStream.on("data", (d: Buffer) => {
    chunks.push(d);
    if (!setupDone) {
      return;
    }
    buffer = Buffer.concat([buffer, d]);
    while (buffer.length >= 32) {
      const code = buffer[0];
      if (code === 1) {
        // Reply: length in 4-byte words after byte 32 is at offset 4..8
        const extraWords = buffer.readUInt32LE(4);
        const total = 32 + extraWords * 4;
        if (buffer.length < total) {
          break;
        }
        const pkt = buffer.subarray(0, total);
        buffer = buffer.subarray(total);
        const resolve = replyQueue.shift();
        resolve?.(pkt);
      } else {
        const pkt = buffer.subarray(0, 32);
        buffer = buffer.subarray(32);
        events.push(pkt);
      }
    }
  });

  const setup = Buffer.alloc(12);
  setup[0] = 0x6c;
  setup.writeUInt16LE(11, 2);
  clientStream.write(setup);

  const deadline = Date.now() + 500;
  while (Buffer.concat(chunks).length < 40 && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 5));
  }
  const setupReply = Buffer.concat(chunks);
  const vendorLen = setupReply.readUInt16LE(24);
  const numFormats = setupReply[29];
  const screenOff = 40 + ((vendorLen + 3) & ~3) + numFormats * 8;
  const rootId = setupReply.readUInt32LE(screenOff);
  const baseId = setupReply.readUInt32LE(12);
  setupDone = true;

  const sendRaw = (buf: Buffer) => {
    seq += 1;
    clientStream.write(buf);
  };

  const sendWithReply = (buf: Buffer): Promise<Buffer> =>
    new Promise((resolve) => {
      replyQueue.push(resolve);
      sendRaw(buf);
    });

  const sendReq = (opcode: number, detail: number, bodyWords: number[]) => {
    const b = Buffer.alloc(4 + bodyWords.length * 4);
    b[0] = opcode;
    b[1] = detail;
    b.writeUInt16LE(1 + bodyWords.length, 2);
    bodyWords.forEach((w, i) => b.writeUInt32LE(w >>> 0, 4 + i * 4));
    sendRaw(b);
  };

  return {
    rootId,
    baseId,
    events,
    async internAtom(name: string): Promise<number> {
      const nameBytes = Buffer.from(name, "latin1");
      const padded = (nameBytes.length + 3) & ~3;
      const b = Buffer.alloc(8 + padded);
      b[0] = 16; // InternAtom
      b[1] = 0; // onlyIfExists = false
      b.writeUInt16LE((8 + padded) / 4, 2);
      b.writeUInt16LE(nameBytes.length, 4);
      nameBytes.copy(b, 8);
      const reply = await sendWithReply(b);
      return reply.readUInt32LE(8);
    },
    createWindow(wid: number, parent: number, x = 0, y = 0, w = 200, h = 200) {
      sendReq(1, 24, [
        wid,
        parent,
        ((y & 0xffff) << 16) | (x & 0xffff),
        ((h & 0xffff) << 16) | (w & 0xffff),
        0,
        0,
        0,
      ]);
    },
    mapWindow(wid: number) {
      sendReq(8, 0, [wid]);
    },
    changeProperty32(
      wid: number,
      atom: number,
      typeAtom: number,
      words: number[],
    ) {
      const b = Buffer.alloc(24 + words.length * 4);
      b[0] = 18; // ChangeProperty
      b[1] = 0; // Replace
      b.writeUInt16LE((24 + words.length * 4) / 4, 2);
      b.writeUInt32LE(wid >>> 0, 4);
      b.writeUInt32LE(atom >>> 0, 8);
      b.writeUInt32LE(typeAtom >>> 0, 12);
      b[16] = 32; // format
      b.writeUInt32LE(words.length, 20);
      words.forEach((word, i) => b.writeUInt32LE(word >>> 0, 24 + i * 4));
      sendRaw(b);
    },
    sendClientMessage(
      destWid: number,
      aboutWid: number,
      typeAtom: number,
      data: number[],
    ) {
      const b = Buffer.alloc(44);
      b[0] = 25; // SendEvent
      b[1] = 0; // propagate = false
      b.writeUInt16LE(11, 2);
      b.writeUInt32LE(destWid >>> 0, 4);
      b.writeUInt32LE(0, 8); // sendMask = 0 -> deliver to window owner
      b[12] = 33; // ClientMessage
      b[13] = 32;
      b.writeUInt32LE(aboutWid >>> 0, 16);
      b.writeUInt32LE(typeAtom >>> 0, 20);
      for (let i = 0; i < 5; i++) {
        b.writeUInt32LE((data[i] ?? 0) >>> 0, 24 + i * 4);
      }
      sendRaw(b);
    },
    convertSelection(
      requestor: number,
      selection: number,
      target: number,
      property: number,
      time = 0,
    ) {
      sendReq(24, 0, [requestor, selection, target, property, time]);
    },
    async getProperty(wid: number, atom: number, typeAtom = 0) {
      const b = Buffer.alloc(24);
      b[0] = 20; // GetProperty
      b[1] = 0; // delete = false
      b.writeUInt16LE(6, 2);
      b.writeUInt32LE(wid >>> 0, 4);
      b.writeUInt32LE(atom >>> 0, 8);
      b.writeUInt32LE(typeAtom >>> 0, 12);
      b.writeUInt32LE(0, 16); // longOffset
      b.writeUInt32LE(1024, 20); // longLength
      const reply = await sendWithReply(b);
      const format = reply[1];
      const propType = reply.readUInt32LE(8);
      const count = reply.readUInt32LE(16);
      const byteLen = count * (format >> 3);
      return {
        type: propType,
        format,
        data: Buffer.from(reply.subarray(32, 32 + byteLen)),
      };
    },
    async waitForEvent(
      predicate: (ev: Buffer) => boolean,
      timeoutMs = 500,
    ): Promise<Buffer> {
      const start = Date.now();
      while (Date.now() - start < timeoutMs) {
        const idx = events.findIndex(predicate);
        if (idx !== -1) {
          return events.splice(idx, 1)[0]!;
        }
        await new Promise((r) => setTimeout(r, 5));
      }
      throw new Error("Timed out waiting for X11 event");
    },
  };
}

describe("X11XdndBridge (real node-x11 XServer)", () => {
  it("reports non-XDND windows as unsupported", async () => {
    const server = new XServer({ width: 800, height: 600 });
    const client = await connectTestClient(server);
    const bridge = new X11XdndBridge(server);

    const winId = client.baseId + 1;
    client.createWindow(winId, client.rootId);
    client.mapWindow(winId);
    await new Promise((r) => setTimeout(r, 20));

    expect(bridge.resolveTarget(winId)).toBeNull();
    expect(bridge.isWindowXdndAware(winId)).toBe(false);
    expect(bridge.enter(winId, ["text/uri-list"])).toBe(false);
    const feedback = bridge.position(winId, 10, 10);
    expect(feedback.xdndSupported).toBe(false);
    const dropRes = await bridge.drop(winId, 10, 10, {
      uris: ["file:///drops/a.png"],
    });
    expect(dropRes).toEqual({
      xdndSupported: false,
      accepted: false,
      finished: false,
      timedOut: false,
    });

    bridge.dispose();
  });

  it("completes full XDND v5 file URI drop handshake (Enter -> Position -> Status -> Drop -> Selection -> GetProperty -> Finished)", async () => {
    const server = new XServer({ width: 1024, height: 768 });
    const client = await connectTestClient(server);
    const bridge = new X11XdndBridge(server);

    const winId = client.baseId + 1;
    client.createWindow(winId, client.rootId, 0, 0, 500, 400);
    client.mapWindow(winId);

    const xdndAware = await client.internAtom("XdndAware");
    const atomType = await client.internAtom("ATOM");
    const xdndEnter = await client.internAtom("XdndEnter");
    const xdndPosition = await client.internAtom("XdndPosition");
    const xdndStatus = await client.internAtom("XdndStatus");
    const xdndDrop = await client.internAtom("XdndDrop");
    const xdndSelection = await client.internAtom("XdndSelection");
    const xdndFinished = await client.internAtom("XdndFinished");
    const xdndActionCopy = await client.internAtom("XdndActionCopy");
    const targetsAtom = await client.internAtom("TARGETS");
    const uriListAtom = await client.internAtom("text/uri-list");
    const dropDestProp = await client.internAtom("SHADOW_DROP_DATA");

    client.changeProperty32(winId, xdndAware, atomType, [5]);
    await new Promise((r) => setTimeout(r, 20));

    expect(bridge.isWindowXdndAware(winId)).toBe(true);

    // 1. Hover: enter + position
    expect(bridge.enter(winId, ["text/uri-list"])).toBe(true);
    const enterEv = await client.waitForEvent(
      (ev) => (ev[0] & 0x7f) === 33 && ev.readUInt32LE(8) === xdndEnter,
    );
    expect(enterEv.readUInt32LE(4)).toBe(winId);
    expect(enterEv.readUInt32LE(12)).toBe(bridge.sourceWid);
    expect(enterEv.readUInt32LE(16) >>> 24).toBe(5);
    expect(enterEv.readUInt32LE(20)).toBe(uriListAtom);

    const posStatus = bridge.position(winId, 120, 80, ["text/uri-list"]);
    expect(posStatus.xdndSupported).toBe(true);
    await client.waitForEvent(
      (ev) => (ev[0] & 0x7f) === 33 && ev.readUInt32LE(8) === xdndPosition,
    );

    // Client responds with XdndStatus (accepted=1, wantPosition=1 -> bitmask 3)
    client.sendClientMessage(bridge.sourceWid, bridge.sourceWid, xdndStatus, [
      winId,
      3,
      0,
      0,
      xdndActionCopy,
    ]);
    await new Promise((r) => setTimeout(r, 15));

    const updatedStatus = bridge.position(winId, 125, 85);
    expect(updatedStatus.accepted).toBe(true);
    expect(updatedStatus.actionAtom).toBe(xdndActionCopy);

    // 2. Drop
    client.events.length = 0;
    const dropPromise = bridge.drop(winId, 130, 90, {
      uris: ["file:///drops/test%20image.png", "file:///drops/notes.txt"],
    });

    const dropEv = await client.waitForEvent(
      (ev) => (ev[0] & 0x7f) === 33 && ev.readUInt32LE(8) === xdndDrop,
    );
    const dropTs = dropEv.readUInt32LE(20);
    expect(dropEv.readUInt32LE(12)).toBe(bridge.sourceWid);

    // 3. Target queries TARGETS via ConvertSelection
    client.convertSelection(
      winId,
      xdndSelection,
      targetsAtom,
      dropDestProp,
      dropTs,
    );
    const targetsNotify = await client.waitForEvent(
      (ev) => (ev[0] & 0x7f) === 31,
    );
    expect(targetsNotify.readUInt32LE(20)).toBe(dropDestProp);

    const targetsProp = await client.getProperty(winId, dropDestProp);
    const returnedTargets: number[] = [];
    for (let i = 0; i < targetsProp.data.length; i += 4) {
      returnedTargets.push(targetsProp.data.readUInt32LE(i));
    }
    expect(returnedTargets).toContain(targetsAtom);
    expect(returnedTargets).toContain(uriListAtom);

    // 4. Target queries text/uri-list via ConvertSelection + reads property via GetProperty
    client.convertSelection(
      winId,
      xdndSelection,
      uriListAtom,
      dropDestProp,
      dropTs,
    );
    const uriNotify = await client.waitForEvent((ev) => (ev[0] & 0x7f) === 31);
    expect(uriNotify.readUInt32LE(20)).toBe(dropDestProp);

    const uriProp = await client.getProperty(winId, dropDestProp);
    expect(uriProp.type).toBe(uriListAtom);
    expect(uriProp.data.toString("utf8")).toBe(
      "file:///drops/test%20image.png\r\nfile:///drops/notes.txt\r\n",
    );

    // 5. Target sends XdndFinished (accepted=1)
    client.sendClientMessage(bridge.sourceWid, bridge.sourceWid, xdndFinished, [
      winId,
      1,
      xdndActionCopy,
      0,
      0,
    ]);

    const dropResult = await dropPromise;
    expect(dropResult).toEqual({
      xdndSupported: true,
      accepted: true,
      finished: true,
      timedOut: false,
    });

    bridge.dispose();
  });

  it("follows XdndProxy chains and advertises XdndTypeList when > 3 MIME types are offered", async () => {
    const server = new XServer({ width: 800, height: 600 });
    const client = await connectTestClient(server);
    const bridge = new X11XdndBridge(server);

    const topWid = client.baseId + 1;
    const proxyWid = client.baseId + 2;
    client.createWindow(topWid, client.rootId, 0, 0, 400, 300);
    client.createWindow(proxyWid, client.rootId, 0, 0, 1, 1);
    client.mapWindow(topWid);

    const xdndAware = await client.internAtom("XdndAware");
    const xdndProxy = await client.internAtom("XdndProxy");
    const xdndTypeList = await client.internAtom("XdndTypeList");
    const xdndEnter = await client.internAtom("XdndEnter");
    const xdndLeave = await client.internAtom("XdndLeave");
    const atomType = await client.internAtom("ATOM");
    const windowType = await client.internAtom("WINDOW");

    client.changeProperty32(topWid, xdndProxy, windowType, [proxyWid]);
    client.changeProperty32(proxyWid, xdndProxy, windowType, [proxyWid]);
    client.changeProperty32(proxyWid, xdndAware, atomType, [5]);
    await new Promise((r) => setTimeout(r, 20));

    const target = bridge.resolveTarget(topWid);
    expect(target).toEqual({
      targetWid: topWid,
      protocolWid: proxyWid,
      version: 5,
    });

    const mimes = [
      "text/uri-list",
      "UTF8_STRING",
      "text/plain;charset=utf-8",
      "text/plain",
      "STRING",
    ];
    expect(bridge.enter(topWid, mimes)).toBe(true);

    const enterEv = await client.waitForEvent(
      (ev) => (ev[0] & 0x7f) === 33 && ev.readUInt32LE(8) === xdndEnter,
    );
    // Bit 0 of flags marks XdndTypeList presence
    expect(enterEv.readUInt32LE(16) & 1).toBe(1);

    const typeListProp = await client.getProperty(
      bridge.sourceWid,
      xdndTypeList,
    );
    expect(typeListProp.data.length).toBe(mimes.length * 4);

    bridge.leave();
    const leaveEv = await client.waitForEvent(
      (ev) => (ev[0] & 0x7f) === 33 && ev.readUInt32LE(8) === xdndLeave,
    );
    expect(leaveEv.readUInt32LE(12)).toBe(bridge.sourceWid);

    bridge.dispose();
  });

  it("fulfills UTF8_STRING text drops and resolves timed-out drops cleanly", async () => {
    const server = new XServer({ width: 800, height: 600 });
    const client = await connectTestClient(server);
    const bridge = new X11XdndBridge(server, { finishTimeoutMs: 80 });

    const winId = client.baseId + 1;
    client.createWindow(winId, client.rootId);
    client.mapWindow(winId);

    const xdndAware = await client.internAtom("XdndAware");
    const atomType = await client.internAtom("ATOM");
    const xdndSelection = await client.internAtom("XdndSelection");
    const utf8Atom = await client.internAtom("UTF8_STRING");
    const textPropAtom = await client.internAtom("DROP_TEXT_PROP");

    client.changeProperty32(winId, xdndAware, atomType, [5]);
    await new Promise((r) => setTimeout(r, 20));

    const dropPromise = bridge.drop(winId, 20, 20, {
      text: "Hello ShadowClaw π!",
    });
    await new Promise((r) => setTimeout(r, 20));

    client.convertSelection(winId, xdndSelection, utf8Atom, textPropAtom, 0);
    await client.waitForEvent((ev) => (ev[0] & 0x7f) === 31);

    const prop = await client.getProperty(winId, textPropAtom);
    expect(prop.data.toString("utf8")).toBe("Hello ShadowClaw π!");

    // Wait past finishTimeoutMs without sending XdndFinished
    const res = await dropPromise;
    expect(res).toEqual({
      xdndSupported: true,
      accepted: false,
      finished: false,
      timedOut: true,
    });

    bridge.dispose();
  });
});
