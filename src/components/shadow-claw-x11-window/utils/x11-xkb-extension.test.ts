import { jest } from "@jest/globals";
import { createRequire } from "node:module";
import { installX11XkbExtension } from "./x11-xkb-extension.js";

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

  const sendReqBytes = (opcode: number, detail: number, body: Uint8Array) => {
    const padded = (body.length + 3) & ~3;
    const b = Buffer.alloc(4 + padded);
    b[0] = opcode;
    b[1] = detail;
    b.writeUInt16LE(1 + padded / 4, 2);
    b.set(body, 4);
    clientStream.write(b);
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
    packets,
    connect,
    queryExtension,
    sendReqBytes,
    waitFor,
    close: () => clientStream.end(),
  };
}

function buildXkbGetMapBody(opts: {
  deviceSpec?: number;
  full?: number;
  partial?: number;
  firstType?: number;
  nTypes?: number;
  firstKeySym?: number;
  nKeySyms?: number;
  firstModMapKey?: number;
  nModMapKeys?: number;
}) {
  const b = Buffer.alloc(24);
  b.writeUInt16LE(opts.deviceSpec ?? 0x0100, 0);
  b.writeUInt16LE(opts.full ?? 0, 2);
  b.writeUInt16LE(opts.partial ?? 0, 4);
  b[6] = opts.firstType ?? 0;
  b[7] = opts.nTypes ?? 0;
  b[8] = opts.firstKeySym ?? 0;
  b[9] = opts.nKeySyms ?? 0;
  b[18] = opts.firstModMapKey ?? 0;
  b[19] = opts.nModMapKeys ?? 0;
  return b;
}

describe("x11-xkb-extension", () => {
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
      installX11XkbExtension({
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

  it("advertises XKEYBOARD 1.0 and handles XkbUseExtension, XkbGetControls, XkbGetNames, and metadata queries", async () => {
    const server = new XServer({ width: 800, height: 600 });
    installX11XkbExtension(server);
    installX11XkbExtension(server);

    const client = createX11TestClient(server);
    await client.connect();

    const xkb = await client.queryExtension("XKEYBOARD");
    expect(xkb.present).toBe(true);
    expect(xkb.majorOpcode).toBeGreaterThanOrEqual(128);
    expect(xkb.firstEvent).toBeGreaterThan(0);
    expect(xkb.firstError).toBeGreaterThan(0);

    // XkbUseExtension (minor 0): supported for major 1, unsupported for major 2
    let before = client.packets.length;
    const use1 = Buffer.alloc(4);
    use1.writeUInt16LE(1, 0);
    use1.writeUInt16LE(0, 2);
    client.sendReqBytes(xkb.majorOpcode, 0, use1);
    await client.waitFor(() => client.packets.length > before);
    const use1Rep = client.packets.pop()!.raw;
    expect(use1Rep[1]).toBe(1);
    expect(use1Rep.readUInt16LE(8)).toBe(1);
    expect(use1Rep.readUInt16LE(10)).toBe(0);

    before = client.packets.length;
    const use2 = Buffer.alloc(4);
    use2.writeUInt16LE(2, 0);
    use2.writeUInt16LE(0, 2);
    client.sendReqBytes(xkb.majorOpcode, 0, use2);
    await client.waitFor(() => client.packets.length > before);
    const use2Rep = client.packets.pop()!.raw;
    expect(use2Rep[1]).toBe(0);

    // XkbGetControls (minor 6): 92-byte reply (15 extra words)
    before = client.packets.length;
    const getCtrls = Buffer.alloc(4);
    getCtrls.writeUInt16LE(0x0100, 0);
    client.sendReqBytes(xkb.majorOpcode, 6, getCtrls);
    await client.waitFor(() => client.packets.length > before);
    const ctrlsRep = client.packets.pop()!.raw;
    expect(ctrlsRep.length).toBe(92);
    expect(ctrlsRep.readUInt32LE(4)).toBe(15);
    expect(ctrlsRep[9]).toBe(1); // numGroups
    expect(ctrlsRep.readUInt16LE(20)).toBeGreaterThan(0); // repeatDelay
    expect(ctrlsRep.readUInt16LE(22)).toBeGreaterThan(0); // repeatInterval
    expect(ctrlsRep[60]).toBe(0); // keycodes 0..7 not repeating
    expect(ctrlsRep[61]).toBe(0xff); // keycodes 8..15 repeatable

    // XkbGetNames (minor 17)
    before = client.packets.length;
    const getNames = Buffer.alloc(8);
    getNames.writeUInt16LE(0x0100, 0);
    client.sendReqBytes(xkb.majorOpcode, 17, getNames);
    await client.waitFor(() => client.packets.length > before);
    const namesRep = client.packets.pop()!.raw;
    expect(namesRep.length).toBe(32);
    expect(namesRep[12]).toBe(8);
    expect(namesRep[13]).toBe(255);
    expect(namesRep[14]).toBe(4);

    // XkbGetCompatMap (10), GetIndicatorState (12), GetIndicatorMap (13), GetNamedIndicator (15), ListComponents (22), GetDeviceInfo (24)
    for (const [minor, bodyLen] of [
      [10, 8],
      [12, 4],
      [13, 8],
      [15, 12],
      [22, 4],
      [24, 12],
    ] as const) {
      before = client.packets.length;
      const body = Buffer.alloc(bodyLen);
      body.writeUInt16LE(0x0100, 0);
      if (minor === 15) body.writeUInt32LE(123, 8);
      client.sendReqBytes(xkb.majorOpcode, minor, body);
      await client.waitFor(() => client.packets.length > before);
      const rep = client.packets.pop()!;
      expect(rep.kind).toBe("reply");
      expect(rep.raw.length).toBe(32);
      if (minor === 15) {
        expect(rep.raw.readUInt32LE(8)).toBe(123);
        expect(rep.raw[28]).toBe(1); // supported
      }
    }

    // XkbPerClientFlags (minor 21)
    before = client.packets.length;
    const pcf = Buffer.alloc(24);
    pcf.writeUInt16LE(0x0100, 0);
    pcf.writeUInt32LE(0x03, 4); // change
    pcf.writeUInt32LE(0x01, 8); // value: DetectableAutoRepeat
    client.sendReqBytes(xkb.majorOpcode, 21, pcf);
    await client.waitFor(() => client.packets.length > before);
    const pcfRep = client.packets.pop()!.raw;
    expect(pcfRep.readUInt32LE(8)).toBe(0x1f); // supported
    expect(pcfRep.readUInt32LE(12)).toBe(0x01); // value

    // Unknown minor -> Implementation error (17)
    before = client.packets.length;
    client.sendReqBytes(xkb.majorOpcode, 250, Buffer.alloc(4));
    await client.waitFor(() => client.packets.length > before);
    const errPkt = client.packets.pop()!;
    expect(errPkt.kind).toBe("error");
    expect(errPkt.raw[1]).toBe(17);

    client.close();
  });

  it("serializes full and partial XkbGetMap replies (types, key syms, modifier map) from server.keymap", async () => {
    const server = new XServer({ width: 800, height: 600 });
    installX11XkbExtension(server);

    const client = createX11TestClient(server);
    await client.connect();
    const xkb = await client.queryExtension("XKEYBOARD");

    // Full map: XkbKeyTypesMask (1) | XkbKeySymsMask (2) | XkbModifierMapMask (4) = 0x07
    let before = client.packets.length;
    client.sendReqBytes(xkb.majorOpcode, 8, buildXkbGetMapBody({ full: 0x07 }));
    await client.waitFor(() => client.packets.length > before);
    const fullRep = client.packets.pop()!.raw;
    expect(fullRep.readUInt32LE(4)).toBe((fullRep.length - 32) / 4);
    expect(fullRep[10]).toBe(8); // minKeyCode
    expect(fullRep[11]).toBe(255); // maxKeyCode
    expect(fullRep.readUInt16LE(12)).toBe(0x07); // present
    expect(fullRep[14]).toBe(0); // firstType
    expect(fullRep[15]).toBe(4); // nTypes
    expect(fullRep[16]).toBe(4); // totalTypes
    expect(fullRep[17]).toBe(8); // firstKeySym
    const totalSyms = fullRep.readUInt16LE(18);
    expect(fullRep[20]).toBe(248); // nKeySyms
    expect(fullRep[31]).toBe(8); // firstModMapKey
    expect(fullRep[32]).toBe(248); // nModMapKeys
    const totalModMapKeys = fullRep.readUInt16LE(33) & 0xff;
    expect(totalModMapKeys).toBeGreaterThanOrEqual(6);

    // Walk KeyTypes (starts at offset 40)
    let off = 40;
    const typeCounts: number[] = [];
    for (let t = 0; t < 4; t++) {
      const nMapEntries = fullRep[off + 5]!;
      const preserve = fullRep[off + 6]!;
      typeCounts.push(nMapEntries);
      off += 8 + nMapEntries * 8 + (preserve ? nMapEntries * 4 : 0);
    }
    expect(typeCounts).toEqual([0, 1, 2, 1]);

    // Walk KeySyms for 248 keycodes (8..255); capture keycodes 9 (Escape), 10 ('1'/'!'), and 38 ('a'/'A')
    let parsedSyms = 0;
    const byKeycode = new Map<
      number,
      { kt0: number; width: number; syms: number[] }
    >();
    for (let kc = 8; kc <= 255; kc++) {
      const kt0 = fullRep[off]!;
      const width = fullRep[off + 5]!;
      const nSyms = fullRep.readUInt16LE(off + 6);
      off += 8;
      const syms: number[] = [];
      for (let i = 0; i < nSyms; i++) {
        syms.push(fullRep.readUInt32LE(off));
        off += 4;
      }
      parsedSyms += nSyms;
      byKeycode.set(kc, { kt0, width, syms });
    }
    expect(parsedSyms).toBe(totalSyms);
    expect(byKeycode.get(9)).toEqual({ kt0: 0, width: 1, syms: [0xff1b] });
    expect(byKeycode.get(10)).toEqual({
      kt0: 1,
      width: 2,
      syms: [0x0031, 0x0021],
    });
    expect(byKeycode.get(38)).toEqual({
      kt0: 2,
      width: 2,
      syms: [0x0061, 0x0041],
    });

    // Walk ModifierMap entries
    const modEntries = new Map<number, number>();
    for (let i = 0; i < totalModMapKeys; i++) {
      modEntries.set(fullRep[off]!, fullRep[off + 1]!);
      off += 2;
    }
    off = (off + 3) & ~3;
    expect(off).toBe(fullRep.length);
    expect(modEntries.get(50)).toBe(0x01); // Shift_L
    expect(modEntries.get(37)).toBe(0x04); // Control_L
    expect(modEntries.get(64)).toBe(0x08); // Alt_L (Mod1)

    // Partial map: only KeySyms for keycodes 38..39
    before = client.packets.length;
    client.sendReqBytes(
      xkb.majorOpcode,
      8,
      buildXkbGetMapBody({ partial: 0x02, firstKeySym: 38, nKeySyms: 2 }),
    );
    await client.waitFor(() => client.packets.length > before);
    const partRep = client.packets.pop()!.raw;
    expect(partRep.readUInt16LE(12)).toBe(0x02);
    expect(partRep[15]).toBe(0); // nTypes
    expect(partRep[17]).toBe(38); // firstKeySym
    expect(partRep[20]).toBe(2); // nKeySyms
    expect(partRep.readUInt16LE(18)).toBe(4); // 'a','A' + 's','S'

    client.close();
  });

  it("tracks XkbGetState, XkbLatchLockState, XkbBell, and delivers XkbMapNotify on ChangeKeyboardMapping", async () => {
    const server = new XServer({ width: 800, height: 600 });
    installX11XkbExtension(server);
    const onBell = jest.fn();
    server.on("bell", onBell);

    const client = createX11TestClient(server);
    await client.connect();
    const xkb = await client.queryExtension("XKEYBOARD");

    // Press Shift_L (keycode 50 -> mod bit 0x01)
    server.injectKey(50, true);
    let before = client.packets.length;
    const getStateBody = Buffer.alloc(4);
    getStateBody.writeUInt16LE(0x0100, 0);
    client.sendReqBytes(xkb.majorOpcode, 4, getStateBody);
    await client.waitFor(() => client.packets.length > before);
    const stateRep1 = client.packets.pop()!.raw;
    expect(stateRep1[9]).toBe(0x01); // baseMods
    expect(stateRep1[8]).toBe(0x01); // mods

    // XkbLatchLockState (minor 5): lock LockMask (0x02)
    const latchBody = Buffer.alloc(12);
    latchBody.writeUInt16LE(0x0100, 0);
    latchBody[2] = 0x02; // affectModLocks
    latchBody[3] = 0x02; // modLocks
    client.sendReqBytes(xkb.majorOpcode, 5, latchBody);

    before = client.packets.length;
    client.sendReqBytes(xkb.majorOpcode, 4, getStateBody);
    await client.waitFor(() => client.packets.length > before);
    const stateRep2 = client.packets.pop()!.raw;
    expect(stateRep2[11]).toBe(0x02); // lockedMods
    expect(stateRep2[8]).toBe(0x03); // combined mods (base | locked)

    // XkbBell (minor 3)
    const bellBody = Buffer.alloc(24);
    bellBody.writeUInt16LE(0x0100, 0);
    bellBody.writeInt8(-25, 6);
    client.sendReqBytes(xkb.majorOpcode, 3, bellBody);
    await client.waitFor(() => onBell.mock.calls.length > 0);
    expect(onBell).toHaveBeenCalledWith(-25);

    // XkbSelectEvents (minor 1) selecting XkbMapNotifyMask (1 << 1)
    const selBody = Buffer.alloc(12);
    selBody.writeUInt16LE(0x0100, 0);
    selBody.writeUInt16LE(0x0002, 2); // affectWhich = XkbMapNotifyMask
    selBody.writeUInt16LE(0x0000, 4); // clear
    selBody.writeUInt16LE(0x0002, 6); // selectAll = XkbMapNotifyMask
    client.sendReqBytes(xkb.majorOpcode, 1, selBody);

    // Wait a tick for XkbSelectEvents to process before calling ChangeKeyboardMapping
    await new Promise((r) => setTimeout(r, 20));
    before = client.packets.length;
    const changeBody = Buffer.alloc(12);
    changeBody[0] = 200; // firstKeyCode
    changeBody[1] = 2; // keysymsPerKeycode
    changeBody.writeUInt32LE(0x010000e9, 4); // Unicode é
    changeBody.writeUInt32LE(0x010000c9, 8); // Unicode É
    server.handlers[100]({ alive: true, ready: false }, 1, changeBody);

    await client.waitFor(() =>
      client.packets
        .slice(before)
        .some(
          (p) =>
            p.kind === "event" && p.raw[0] === xkb.firstEvent && p.raw[1] === 1,
        ),
    );
    const xkbMapEvt = client.packets
      .slice(before)
      .find(
        (p) =>
          p.kind === "event" && p.raw[0] === xkb.firstEvent && p.raw[1] === 1,
      )!.raw;
    expect(xkbMapEvt.readUInt16LE(10)).toBe(0x02); // changed = XkbKeySymsMask
    expect(xkbMapEvt[16]).toBe(200); // firstKeySym
    expect(xkbMapEvt[17]).toBe(1); // nKeySyms

    client.close();
  });

  it("serializes full libxkbcommon-x11 XkbGetMap (0x00df) and XkbGetNames (0x1ff5) replies in exact XKB wire order", async () => {
    const server = new XServer({ width: 800, height: 600 });
    installX11XkbExtension(server);

    const client = createX11TestClient(server);
    await client.connect();
    const xkb = await client.queryExtension("XKEYBOARD");

    // 1. XkbGetMap with full=0x00df (exact mask requested by libxkbcommon-x11 / Qt QXcbKeyboard)
    let before = client.packets.length;
    client.sendReqBytes(
      xkb.majorOpcode,
      8,
      buildXkbGetMapBody({ full: 0x00df }),
    );
    await client.waitFor(() => client.packets.length > before);
    const mapRep = client.packets.pop()!.raw;
    expect(mapRep.readUInt32LE(4)).toBe((mapRep.length - 32) / 4);
    expect(mapRep.readUInt16LE(12)).toBe(0x00df); // present includes KeyActions, ExplicitComponents, VirtualMods, VirtualModMap
    expect(mapRep[21]).toBe(8); // firstKeyAct
    expect(mapRep.readUInt16LE(22)).toBe(0); // totalActs
    expect(mapRep[24]).toBe(248); // nKeyActs = maxKc - minKc + 1
    expect(mapRep[28]).toBe(8); // firstKeyExplicit
    expect(mapRep[29]).toBe(248); // nKeyExplicit
    expect(mapRep[30]).toBe(0); // totalKeyExplicit
    expect(mapRep[31]).toBe(8); // firstModMapKey
    expect(mapRep[32]).toBe(248); // nModMapKeys
    const totalModMapKeys = mapRep[33]!;
    expect(mapRep[34]).toBe(8); // firstVModMapKey
    expect(mapRep[35]).toBe(248); // nVModMapKeys
    expect(mapRep[36]).toBe(0); // totalVModMapKeys

    // Walk exact wire layout: KeyTypes -> KeySyms -> KeyActions (acts_rtrn_count[248]) -> ModifierMap
    let off = 40;
    for (let t = 0; t < 4; t++) {
      const nMapEntries = mapRep[off + 5]!;
      const preserve = mapRep[off + 6]!;
      off += 8 + nMapEntries * 8 + (preserve ? nMapEntries * 4 : 0);
    }
    for (let kc = 8; kc <= 255; kc++) {
      const nSyms = mapRep.readUInt16LE(off + 6);
      off += 8 + nSyms * 4;
    }
    // acts_rtrn_count: 248 bytes (all 0)
    for (let i = 0; i < 248; i++) {
      expect(mapRep[off + i]).toBe(0);
    }
    off += 248;
    // modmap_rtrn follows immediately (vmods/explicit are 0 bytes)
    const modEntries = new Map<number, number>();
    for (let i = 0; i < totalModMapKeys; i++) {
      modEntries.set(mapRep[off]!, mapRep[off + 1]!);
      off += 2;
    }
    off = (off + 3) & ~3;
    expect(off).toBe(mapRep.length);
    expect(modEntries.get(50)).toBe(0x01); // Shift_L

    // 2. XkbGetNames with which=0x1ff5 (exact mask requested by libxkbcommon-x11)
    before = client.packets.length;
    const namesReq = Buffer.alloc(8);
    namesReq.writeUInt16LE(0x0100, 0);
    namesReq.writeUInt32LE(0x1ff5, 4);
    client.sendReqBytes(xkb.majorOpcode, 17, namesReq);
    await client.waitFor(() => client.packets.length > before);
    const namesRep = client.packets.pop()!.raw;
    expect(namesRep.readUInt32LE(4)).toBe((namesRep.length - 32) / 4);
    expect(namesRep.readUInt32LE(8)).toBe(0x1ff5);
    expect(namesRep[12]).toBe(8); // minKeyCode
    expect(namesRep[13]).toBe(255); // maxKeyCode
    expect(namesRep[14]).toBe(4); // nTypes
    expect(namesRep[15]).toBe(0x01); // groupNames bitmask (group 0)
    expect(namesRep[18]).toBe(8); // firstKey
    expect(namesRep[19]).toBe(248); // nKeys
    expect(namesRep.readUInt16LE(26)).toBe(7); // nKTLevels (1 + 2 + 2 + 2)

    // Walk exact XKB GetNames value list wire order:
    // keycodes, symbols, types, compat, typeNames[4], nLevelsPerType[4], ktLevelNames[7], groups[1], keyNames[248*4]
    let nOff = 32;
    const atomName = (id: number) => server.atomsById.get(id);
    expect(atomName(namesRep.readUInt32LE(nOff))).toBe("evdev");
    nOff += 4;
    expect(atomName(namesRep.readUInt32LE(nOff))).toBe("pc+us");
    nOff += 4;
    expect(atomName(namesRep.readUInt32LE(nOff))).toBe("complete");
    nOff += 4;
    expect(atomName(namesRep.readUInt32LE(nOff))).toBe("complete");
    nOff += 4;
    const typeNames = [0, 1, 2, 3].map((i) =>
      atomName(namesRep.readUInt32LE(nOff + i * 4)),
    );
    expect(typeNames).toEqual([
      "ONE_LEVEL",
      "TWO_LEVEL",
      "ALPHABETIC",
      "KEYPAD",
    ]);
    nOff += 16;
    expect([
      namesRep[nOff],
      namesRep[nOff + 1],
      namesRep[nOff + 2],
      namesRep[nOff + 3],
    ]).toEqual([1, 2, 2, 2]);
    nOff += 4;
    const levelNames = Array.from({ length: 7 }, (_, i) =>
      atomName(namesRep.readUInt32LE(nOff + i * 4)),
    );
    expect(levelNames).toEqual([
      "Base",
      "Base",
      "Shift",
      "Base",
      "Shift",
      "Base",
      "Number",
    ]);
    nOff += 7 * 4;
    // groups[1] comes BEFORE keyNames[248] in XKB protocol wire order
    expect(atomName(namesRep.readUInt32LE(nOff))).toBe("English (US)");
    nOff += 4;
    expect(namesRep.subarray(nOff, nOff + 4).toString("ascii")).toBe("K008");
    expect(
      namesRep.subarray(nOff + 247 * 4, nOff + 248 * 4).toString("ascii"),
    ).toBe("K255");
    nOff += 248 * 4;
    expect(nOff).toBe(namesRep.length);

    client.close();
  });

  it("parses XkbSelectEvents detail masks (selectAll=0) and emits XkbStateNotify on modifier changes and XkbLatchLockState", async () => {
    const server = new XServer({ width: 800, height: 600 });
    installX11XkbExtension(server);

    const client = createX11TestClient(server);
    await client.connect();
    const xkb = await client.queryExtension("XKEYBOARD");

    // Subscribe the way Qt QXcbKeyboard does: selectAll=0, clear=0,
    // affectWhich = NewKeyboardNotify (1) | MapNotify (2) | StateNotify (4) = 0x0007,
    // affectMap/map = 0x0007/0x0007, trailing details for NewKeyboard (u16,u16) and State (u16,u16)
    const selBody = Buffer.alloc(20);
    selBody.writeUInt16LE(0x0100, 0); // deviceSpec
    selBody.writeUInt16LE(0x0007, 2); // affectWhich
    selBody.writeUInt16LE(0x0000, 4); // clear
    selBody.writeUInt16LE(0x0000, 6); // selectAll = 0!
    selBody.writeUInt16LE(0x0007, 8); // affectMap
    selBody.writeUInt16LE(0x0007, 10); // map
    selBody.writeUInt16LE(0x0005, 12); // affectNewKeyboard
    selBody.writeUInt16LE(0x0005, 14); // newKeyboardDetails
    selBody.writeUInt16LE(0x00ff, 16); // affectState
    selBody.writeUInt16LE(0x00ff, 18); // stateDetails
    client.sendReqBytes(xkb.majorOpcode, 1, selBody);
    await new Promise((r) => setTimeout(r, 20));

    // 1. Press Shift_L (keycode 50) -> emits XkbStateNotify (xkbType = 2) with baseMods = 0x01, mods = 0x01
    let before = client.packets.length;
    server.injectKey(50, true);
    await client.waitFor(() =>
      client.packets
        .slice(before)
        .some(
          (p) =>
            p.kind === "event" && p.raw[0] === xkb.firstEvent && p.raw[1] === 2,
        ),
    );
    const statePress = client.packets
      .slice(before)
      .find(
        (p) =>
          p.kind === "event" && p.raw[0] === xkb.firstEvent && p.raw[1] === 2,
      )!.raw;
    expect(statePress[8]).toBe(3); // deviceID
    expect(statePress[9]).toBe(0x01); // mods
    expect(statePress[10]).toBe(0x01); // baseMods
    expect(statePress[28]).toBe(50); // keycode
    expect(statePress[29]).toBe(2); // eventType = KeyPress

    // 2. Release Shift_L (keycode 50) -> emits XkbStateNotify with baseMods = 0x00, mods = 0x00
    before = client.packets.length;
    server.injectKey(50, false);
    await client.waitFor(() =>
      client.packets
        .slice(before)
        .some(
          (p) =>
            p.kind === "event" && p.raw[0] === xkb.firstEvent && p.raw[1] === 2,
        ),
    );
    const stateRel = client.packets
      .slice(before)
      .find(
        (p) =>
          p.kind === "event" && p.raw[0] === xkb.firstEvent && p.raw[1] === 2,
      )!.raw;
    expect(stateRel[9]).toBe(0x00); // mods
    expect(stateRel[10]).toBe(0x00); // baseMods
    expect(stateRel[29]).toBe(3); // eventType = KeyRelease

    // 3. Pressing a non-modifier key ('a' = 38) must NOT emit spurious XkbStateNotify
    before = client.packets.length;
    server.injectKey(38, true);
    server.injectKey(38, false);
    await new Promise((r) => setTimeout(r, 15));
    expect(
      client.packets
        .slice(before)
        .some(
          (p) =>
            p.kind === "event" && p.raw[0] === xkb.firstEvent && p.raw[1] === 2,
        ),
    ).toBe(false);

    // 4. XkbLatchLockState locking LockMask (0x02) emits XkbStateNotify
    before = client.packets.length;
    const latchBody = Buffer.alloc(12);
    latchBody.writeUInt16LE(0x0100, 0);
    latchBody[2] = 0x02;
    latchBody[3] = 0x02;
    client.sendReqBytes(xkb.majorOpcode, 5, latchBody);
    await client.waitFor(() =>
      client.packets
        .slice(before)
        .some(
          (p) =>
            p.kind === "event" && p.raw[0] === xkb.firstEvent && p.raw[1] === 2,
        ),
    );
    const stateLock = client.packets
      .slice(before)
      .find(
        (p) =>
          p.kind === "event" && p.raw[0] === xkb.firstEvent && p.raw[1] === 2,
      )!.raw;
    expect(stateLock[9]).toBe(0x02); // mods
    expect(stateLock[12]).toBe(0x02); // lockedMods

    // 5. MapNotify selected via affectMap/map (with selectAll=0) STILL triggers on ChangeKeyboardMapping
    before = client.packets.length;
    const changeBody = Buffer.alloc(12);
    changeBody[0] = 201;
    changeBody[1] = 2;
    changeBody.writeUInt32LE(0x010020ac, 4); // €
    changeBody.writeUInt32LE(0x010020ac, 8);
    server.handlers[100]({ alive: true, ready: false }, 1, changeBody);
    await client.waitFor(() =>
      client.packets
        .slice(before)
        .some(
          (p) =>
            p.kind === "event" && p.raw[0] === xkb.firstEvent && p.raw[1] === 1,
        ),
    );

    client.close();
  });
});
