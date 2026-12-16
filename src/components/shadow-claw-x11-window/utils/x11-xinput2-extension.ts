// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 ShadowClaw contributors

import type {
  X11ClientLike,
  X11WindowLike,
  XServerLike,
} from "./rootless-x11-presenter.js";

const GENERIC_EVENT_TYPE = 35;

// XI2 request minor opcodes (X11/extensions/XI2proto.h)
const XI_GET_EXTENSION_VERSION = 1;
const XI_QUERY_POINTER = 40;
const XI_WARP_POINTER = 41;
const XI_CHANGE_CURSOR = 42;
const XI_SET_CLIENT_POINTER = 44;
const XI_GET_CLIENT_POINTER = 45;
const XI_SELECT_EVENTS = 46;
const XI_QUERY_VERSION = 47;
const XI_QUERY_DEVICE = 48;
const XI_SET_FOCUS = 49;
const XI_GET_FOCUS = 50;
const XI_GRAB_DEVICE = 51;
const XI_UNGRAB_DEVICE = 52;
const XI_ALLOW_EVENTS = 53;
const XI_PASSIVE_GRAB_DEVICE = 54;
const XI_PASSIVE_UNGRAB_DEVICE = 55;
const XI_LIST_PROPERTIES = 56;
const XI_CHANGE_PROPERTY = 57;
const XI_DELETE_PROPERTY = 58;
const XI_GET_PROPERTY = 59;
const XI_GET_SELECTED_EVENTS = 60;

// XI2 constants (X11/extensions/XI2.h)
const XI_MAJOR = 2;
const XI_MINOR = 2;
const XI_ALL_DEVICES = 0;
const XI_ALL_MASTER_DEVICES = 1;
const DEVICE_MASTER_POINTER = 2;
const DEVICE_MASTER_KEYBOARD = 3;
const DEVICE_SLAVE_POINTER = 4;
const DEVICE_SLAVE_KEYBOARD = 5;

const XI_USE_MASTER_POINTER = 1;
const XI_USE_MASTER_KEYBOARD = 2;
const XI_USE_SLAVE_POINTER = 3;
const XI_USE_SLAVE_KEYBOARD = 4;

const XI_KEY_CLASS = 0;
const XI_BUTTON_CLASS = 1;
const XI_VALUATOR_CLASS = 2;
const XI_MODE_RELATIVE = 0;

const XI_LEGACY_EVENTS_COUNT = 17; // IEVENTS in X11/extensions/XIproto.h (non-GenericEvent XI1 event slots)

const XI_KEY_PRESS = 2;
const XI_KEY_RELEASE = 3;
const XI_BUTTON_PRESS = 4;
const XI_BUTTON_RELEASE = 5;
const XI_MOTION = 6;
const XI_ENTER = 7;
const XI_LEAVE = 8;
const XI_FOCUS_IN = 9;
const XI_FOCUS_OUT = 10;
const XI_RAW_KEY_PRESS = 13;
const XI_RAW_KEY_RELEASE = 14;
const XI_RAW_BUTTON_PRESS = 15;
const XI_RAW_BUTTON_RELEASE = 16;
const XI_RAW_MOTION = 17;

const NOTIFY_ANCESTOR = 0;
const NOTIFY_VIRTUAL = 1;
const NOTIFY_INFERIOR = 2;
const NOTIFY_NONLINEAR = 3;
const NOTIFY_NONLINEAR_VIRTUAL = 4;

const CORE_ERROR_VALUE = 2;
const CORE_ERROR_WINDOW = 3;
const CORE_ERROR_IMPLEMENTATION = 17;

interface XI2ExtensionMeta {
  name: string;
  majorOpcode: number;
  firstEvent: number;
  firstError: number;
}

interface XI2ClientLike extends X11ClientLike {
  startReply?: (extraWords: number, detail: number) => Uint8Array;
  send?: (buf: Uint8Array) => void;
  sendError?: (
    code: number,
    badValue: number,
    major: number,
    minor: number,
  ) => void;
}

interface XI2WindowLike extends X11WindowLike {
  isDescendantOf?: (ancestor: XI2WindowLike) => boolean;
}

interface XI2ServerLike extends XServerLike {
  extensions?: Map<string, XI2ExtensionMeta>;
  registerExtension?: (
    name: string,
    def: {
      eventsCount?: number;
      errorsCount?: number;
      init?: (server: XI2ServerLike, ext: XI2ExtensionMeta) => void;
      handleRequest: (
        server: XI2ServerLike,
        client: XI2ClientLike,
        minor: number,
        body: Uint8Array,
      ) => void;
    },
  ) => XI2ExtensionMeta;
  pointer?: { x: number; y: number; buttons: number };
  pointerWindow?: () => XI2WindowLike | undefined;
  keymap?: XServerLike["keymap"] & {
    modifierBit?: (keycode: number) => number;
  };
}

interface XI2GrabState {
  client: XI2ClientLike;
  wid: number;
  deviceid: number;
  ownerEvents: boolean;
  implicit: boolean;
  mask: Uint8Array;
}

interface XI2DeviceDescriptor {
  deviceid: number;
  use: number;
  attachment: number;
  name: string;
  isPointer: boolean;
}

const VIRTUAL_DEVICES: readonly XI2DeviceDescriptor[] = [
  {
    deviceid: DEVICE_MASTER_POINTER,
    use: XI_USE_MASTER_POINTER,
    attachment: DEVICE_MASTER_KEYBOARD,
    name: "Virtual core pointer",
    isPointer: true,
  },
  {
    deviceid: DEVICE_MASTER_KEYBOARD,
    use: XI_USE_MASTER_KEYBOARD,
    attachment: DEVICE_MASTER_POINTER,
    name: "Virtual core keyboard",
    isPointer: false,
  },
  {
    deviceid: DEVICE_SLAVE_POINTER,
    use: XI_USE_SLAVE_POINTER,
    attachment: DEVICE_MASTER_POINTER,
    name: "Virtual core XTEST pointer",
    isPointer: true,
  },
  {
    deviceid: DEVICE_SLAVE_KEYBOARD,
    use: XI_USE_SLAVE_KEYBOARD,
    attachment: DEVICE_MASTER_KEYBOARD,
    name: "Virtual core XTEST keyboard",
    isPointer: false,
  },
];

const installedServers = new WeakSet<object>();
const asciiEncoder = new TextEncoder();

function pad4(len: number): number {
  return (len + 3) & ~3;
}

function asDataView(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function maskHasEvent(mask: Uint8Array | undefined, evtype: number): boolean {
  if (!mask) return false;
  const byteIdx = evtype >> 3;
  if (byteIdx >= mask.length) return false;
  return (mask[byteIdx]! & (1 << (evtype & 7))) !== 0;
}

function isKeyboardEventType(evtype: number): boolean {
  return (
    evtype === XI_KEY_PRESS ||
    evtype === XI_KEY_RELEASE ||
    evtype === XI_FOCUS_IN ||
    evtype === XI_FOCUS_OUT ||
    evtype === XI_RAW_KEY_PRESS ||
    evtype === XI_RAW_KEY_RELEASE
  );
}

function deviceMatchesEventType(deviceid: number, evtype: number): boolean {
  if (deviceid === XI_ALL_DEVICES || deviceid === XI_ALL_MASTER_DEVICES) {
    return true;
  }
  if (isKeyboardEventType(evtype)) {
    return (
      deviceid === DEVICE_MASTER_KEYBOARD || deviceid === DEVICE_SLAVE_KEYBOARD
    );
  }
  return (
    deviceid === DEVICE_MASTER_POINTER || deviceid === DEVICE_SLAVE_POINTER
  );
}

function currentModifiersMask(server: XI2ServerLike): number {
  let mods = 0;
  const pk = server.pressedKeys;
  const km = server.keymap;
  if (!pk || typeof km?.modifierBit !== "function") {
    return 0;
  }
  const maxKc = Math.min(255, pk.length * 8 - 1);
  for (let kc = 8; kc <= maxKc; kc++) {
    if (pk[kc >> 3]! & (1 << (kc & 7))) {
      mods |= km.modifierBit(kc);
    }
  }
  return mods & 0xff;
}

function currentXi2ButtonMask(buttons: number): number {
  return (buttons << 1) & 0xff;
}

function absX(win: XI2WindowLike): number {
  if (typeof win.absX === "function") return win.absX();
  let x = 0;
  for (let w: XI2WindowLike | null | undefined = win; w?.parent; w = w.parent) {
    x += w.x ?? 0;
  }
  return x;
}

function absY(win: XI2WindowLike): number {
  if (typeof win.absY === "function") return win.absY();
  let y = 0;
  for (let w: XI2WindowLike | null | undefined = win; w?.parent; w = w.parent) {
    y += w.y ?? 0;
  }
  return y;
}

function chainFrom(win: XI2WindowLike): XI2WindowLike[] {
  const chain: XI2WindowLike[] = [];
  for (let w: XI2WindowLike | null | undefined = win; w; w = w.parent) {
    chain.push(w);
  }
  return chain;
}

function childToward(ancestor: XI2WindowLike, source: XI2WindowLike): number {
  if (source === ancestor) return 0;
  for (let w: XI2WindowLike | null | undefined = source; w; w = w.parent) {
    if (w.parent === ancestor) return w.id;
  }
  return 0;
}

function isDescendant(win: XI2WindowLike, ancestor: XI2WindowLike): boolean {
  if (typeof win.isDescendantOf === "function") {
    return win.isDescendantOf(ancestor);
  }
  for (let w = win.parent; w; w = w.parent) {
    if (w === ancestor) return true;
  }
  return false;
}

function betweenWindows(
  win: XI2WindowLike,
  top: XI2WindowLike | null,
): XI2WindowLike[] {
  const out: XI2WindowLike[] = [];
  for (let w = win.parent; w && w !== top; w = w.parent) {
    out.push(w);
  }
  return out;
}

function commonAncestor(
  a: XI2WindowLike,
  b: XI2WindowLike,
): XI2WindowLike | null {
  const above = new Set(chainFrom(a));
  for (let w: XI2WindowLike | null | undefined = b; w; w = w.parent) {
    if (above.has(w)) return w;
  }
  return null;
}

function focusReachesWindow(
  server: XI2ServerLike,
  win: XI2WindowLike,
): boolean {
  const f = server.focus?.wid ?? 1;
  if (f === 0) return false;
  if (f === 1) return true;
  const fw = server.resources?.get(f) as XI2WindowLike | undefined;
  return Boolean(
    fw && fw.type === "window" && (fw === win || isDescendant(win, fw)),
  );
}

function buildDeviceInfoBytes(
  desc: XI2DeviceDescriptor,
  server: XI2ServerLike,
): Uint8Array {
  const nameBytes = asciiEncoder.encode(desc.name);
  const namePadded = pad4(nameBytes.length);

  if (desc.isPointer) {
    // 12B xXIDeviceInfo + padded name + XIButtonClass (32B) + 2x XIValuatorClass (44B each)
    const buttonClassBytes = 32; // 8 words
    const valuatorClassBytes = 44; // 11 words
    const total = 12 + namePadded + buttonClassBytes + valuatorClassBytes * 2;
    const out = new Uint8Array(total);
    const dv = new DataView(out.buffer);
    dv.setUint16(0, desc.deviceid, true);
    dv.setUint16(2, desc.use, true);
    dv.setUint16(4, desc.attachment, true);
    dv.setUint16(6, 3, true); // num_classes
    dv.setUint16(8, nameBytes.length, true);
    out[10] = 1; // enabled
    out.set(nameBytes, 12);

    let off = 12 + namePadded;
    const classSourceId =
      desc.deviceid === DEVICE_MASTER_POINTER
        ? DEVICE_SLAVE_POINTER
        : desc.deviceid;
    // XIButtonClass: type=1, length=8 words, sourceid, num_buttons=5
    dv.setUint16(off, XI_BUTTON_CLASS, true);
    dv.setUint16(off + 2, 8, true);
    dv.setUint16(off + 4, classSourceId, true);
    dv.setUint16(off + 6, 5, true);
    off += buttonClassBytes;

    // XIValuatorClass #0 (X) & #1 (Y)
    const axes = [
      {
        num: 0,
        max: Math.max(1, server.width || 800),
        val: server.pointer?.x ?? 0,
      },
      {
        num: 1,
        max: Math.max(1, server.height || 600),
        val: server.pointer?.y ?? 0,
      },
    ];
    for (const axis of axes) {
      dv.setUint16(off, XI_VALUATOR_CLASS, true);
      dv.setUint16(off + 2, 11, true);
      dv.setUint16(off + 4, classSourceId, true);
      dv.setUint16(off + 6, axis.num, true);
      dv.setUint32(off + 8, 0, true); // label atom (None)
      // min FP3232 = 0
      dv.setInt32(off + 20, axis.max | 0, true); // max integral
      dv.setInt32(off + 28, axis.val | 0, true); // current integral
      out[off + 40] = XI_MODE_RELATIVE;
      off += valuatorClassBytes;
    }
    return out;
  }

  // Keyboard: 12B xXIDeviceInfo + padded name + XIKeyClass (8 + 248*4 = 1000B = 250 words)
  const keyCount = 248; // keycodes 8..255
  const keyClassBytes = 8 + keyCount * 4;
  const total = 12 + namePadded + keyClassBytes;
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  dv.setUint16(0, desc.deviceid, true);
  dv.setUint16(2, desc.use, true);
  dv.setUint16(4, desc.attachment, true);
  dv.setUint16(6, 1, true); // num_classes
  dv.setUint16(8, nameBytes.length, true);
  out[10] = 1; // enabled
  out.set(nameBytes, 12);

  const off = 12 + namePadded;
  const keyClassSourceId =
    desc.deviceid === DEVICE_MASTER_KEYBOARD
      ? DEVICE_SLAVE_KEYBOARD
      : desc.deviceid;
  dv.setUint16(off, XI_KEY_CLASS, true);
  dv.setUint16(off + 2, 2 + keyCount, true);
  dv.setUint16(off + 4, keyClassSourceId, true);
  dv.setUint16(off + 6, keyCount, true);
  for (let i = 0; i < keyCount; i++) {
    dv.setUint32(off + 8 + i * 4, 8 + i, true);
  }
  return out;
}

function buildXIDeviceEventPacket(opts: {
  extensionOpcode: number;
  evtype: number;
  deviceid: number;
  sourceid: number;
  time: number;
  detail: number;
  rootId: number;
  eventId: number;
  childId: number;
  rootX: number;
  rootY: number;
  eventX: number;
  eventY: number;
  mods: number;
  buttonsMask: number;
}): Uint8Array {
  const pkt = new Uint8Array(84);
  const dv = new DataView(pkt.buffer);
  pkt[0] = GENERIC_EVENT_TYPE;
  pkt[1] = opts.extensionOpcode & 0xff;
  dv.setUint32(4, 13, true); // (84 - 32) / 4 = 13 words
  dv.setUint16(8, opts.evtype, true);
  dv.setUint16(10, opts.deviceid, true);
  dv.setUint32(12, opts.time >>> 0, true);
  dv.setUint32(16, opts.detail >>> 0, true);
  dv.setUint32(20, opts.rootId >>> 0, true);
  dv.setUint32(24, opts.eventId >>> 0, true);
  dv.setUint32(28, opts.childId >>> 0, true);
  dv.setInt32(32, (opts.rootX | 0) << 16, true);
  dv.setInt32(36, (opts.rootY | 0) << 16, true);
  dv.setInt32(40, (opts.eventX | 0) << 16, true);
  dv.setInt32(44, (opts.eventY | 0) << 16, true);
  dv.setUint16(48, 1, true); // buttons_len = 1 word
  dv.setUint16(50, 0, true); // valuators_len = 0
  dv.setUint16(52, opts.sourceid, true);
  dv.setUint32(60, opts.mods >>> 0, true); // base_mods
  dv.setUint32(72, opts.mods >>> 0, true); // effective_mods
  pkt[80] = opts.buttonsMask & 0xff;
  return pkt;
}

function buildXIEnterFocusPacket(opts: {
  extensionOpcode: number;
  evtype: number;
  deviceid: number;
  sourceid: number;
  time: number;
  mode: number;
  detail: number;
  rootId: number;
  eventId: number;
  childId: number;
  rootX: number;
  rootY: number;
  eventX: number;
  eventY: number;
  focus: boolean;
  mods: number;
  buttonsMask: number;
}): Uint8Array {
  const pkt = new Uint8Array(76);
  const dv = new DataView(pkt.buffer);
  pkt[0] = GENERIC_EVENT_TYPE;
  pkt[1] = opts.extensionOpcode & 0xff;
  dv.setUint32(4, 11, true); // (76 - 32) / 4 = 11 words
  dv.setUint16(8, opts.evtype, true);
  dv.setUint16(10, opts.deviceid, true);
  dv.setUint32(12, opts.time >>> 0, true);
  dv.setUint16(16, opts.sourceid, true);
  pkt[18] = opts.mode & 0xff;
  pkt[19] = opts.detail & 0xff;
  dv.setUint32(20, opts.rootId >>> 0, true);
  dv.setUint32(24, opts.eventId >>> 0, true);
  dv.setUint32(28, opts.childId >>> 0, true);
  dv.setInt32(32, (opts.rootX | 0) << 16, true);
  dv.setInt32(36, (opts.rootY | 0) << 16, true);
  dv.setInt32(40, (opts.eventX | 0) << 16, true);
  dv.setInt32(44, (opts.eventY | 0) << 16, true);
  pkt[48] = 1; // same_screen
  pkt[49] = opts.focus ? 1 : 0;
  dv.setUint16(50, 1, true); // buttons_len = 1 word
  dv.setUint32(52, opts.mods >>> 0, true); // base_mods
  dv.setUint32(64, opts.mods >>> 0, true); // effective_mods
  pkt[72] = opts.buttonsMask & 0xff;
  return pkt;
}

function writeFP3232(dv: DataView, offset: number, value: number): void {
  const integral = Math.floor(value);
  const frac = Math.round((value - integral) * 0x100000000) >>> 0;
  dv.setInt32(offset, integral | 0, true);
  dv.setUint32(offset + 4, frac, true);
}

function buildXIRawEventPacket(opts: {
  extensionOpcode: number;
  evtype: number;
  deviceid: number;
  sourceid: number;
  time: number;
  detail: number;
  valuators?: readonly [number, number];
}): Uint8Array {
  const hasValuators = opts.valuators !== undefined;
  // 32-byte xXIRawEvent header + optional (4-byte mask + 2x FP3232 normal + 2x FP3232 raw = 36 bytes)
  const totalBytes = hasValuators ? 68 : 32;
  const pkt = new Uint8Array(totalBytes);
  const dv = new DataView(pkt.buffer);
  pkt[0] = GENERIC_EVENT_TYPE;
  pkt[1] = opts.extensionOpcode & 0xff;
  dv.setUint32(4, (totalBytes - 32) / 4, true); // 9 words with 2 axes, 0 without
  dv.setUint16(8, opts.evtype, true);
  dv.setUint16(10, opts.deviceid, true);
  dv.setUint32(12, opts.time >>> 0, true);
  dv.setUint32(16, opts.detail >>> 0, true);
  dv.setUint16(20, opts.sourceid, true);
  dv.setUint16(22, hasValuators ? 1 : 0, true); // valuators_len in 4-byte units
  // flags (24..27) and pad2 (28..31) remain 0
  if (opts.valuators) {
    pkt[32] = 0x03; // axes 0 (X) and 1 (Y)
    writeFP3232(dv, 36, opts.valuators[0]);
    writeFP3232(dv, 44, opts.valuators[1]);
    writeFP3232(dv, 52, opts.valuators[0]); // raw_values X
    writeFP3232(dv, 60, opts.valuators[1]); // raw_values Y
  }
  return pkt;
}

/**
 * Registers minimal Generic Event Extension (1.0) and XInputExtension (XI 2.2)
 * handlers on a `node-x11` `XServer` instance so GTK4 and XI2-capable X11
 * toolkits run cleanly without duplicate core/XI2 events.
 * Degrades gracefully as a no-op on mock servers lacking `registerExtension`.
 */
export function installX11XInput2Extension(server: XServerLike): void {
  if (!server || installedServers.has(server)) {
    return;
  }
  const xiServer = server as XI2ServerLike;
  if (typeof xiServer.registerExtension !== "function") {
    return;
  }
  installedServers.add(server);

  const geMeta: XI2ExtensionMeta | undefined =
    xiServer.extensions?.get("Generic Event Extension") ??
    xiServer.registerExtension("Generic Event Extension", {
      eventsCount: 0,
      errorsCount: 0,
      handleRequest(_s, client, minor) {
        if (minor !== 0 || typeof client.startReply !== "function") {
          client.sendError?.(
            CORE_ERROR_IMPLEMENTATION,
            0,
            geMeta?.majorOpcode ?? 0,
            minor,
          );
          return;
        }
        const reply = client.startReply(0, 0);
        const rdv = asDataView(reply);
        rdv.setUint16(8, 1, true); // major 1
        rdv.setUint16(10, 0, true); // minor 0
        client.send?.(reply);
      },
    });

  // Per-client -> wid -> deviceid -> event mask bytes
  const selections = new Map<
    XI2ClientLike,
    Map<number, Map<number, Uint8Array>>
  >();
  const clientPointers = new Map<XI2ClientLike, number>();
  let pointerGrab: XI2GrabState | null = null;
  let keyboardGrab: XI2GrabState | null = null;

  const getClientMaskForWindow = (
    client: XI2ClientLike,
    wid: number,
    evtype: number,
  ): boolean => {
    const winMap = selections.get(client)?.get(wid);
    if (!winMap) return false;
    for (const [deviceid, mask] of winMap) {
      if (
        deviceMatchesEventType(deviceid, evtype) &&
        maskHasEvent(mask, evtype)
      ) {
        return true;
      }
    }
    return false;
  };

  const hasGrabForClient = (
    client: XI2ClientLike,
    wid: number,
    evtype: number,
  ): boolean => {
    const grab = isKeyboardEventType(evtype) ? keyboardGrab : pointerGrab;
    if (!grab || grab.client !== client || !client.alive) return false;
    if (grab.wid === wid) return true;
    return grab.implicit || maskHasEvent(grab.mask, evtype);
  };

  const sendRawEvent = (client: XI2ClientLike, pkt: Uint8Array): void => {
    const orig = (client as any).__xi2OrigSendEvent as
      ((buf: Uint8Array) => void) | undefined;
    if (orig) {
      orig.call(client, pkt);
    } else {
      client.sendEvent?.(pkt);
    }
  };

  const wrapClient = (client: XI2ClientLike): void => {
    if (
      (client as any).__xi2Wrapped ||
      typeof client.sendEvent !== "function"
    ) {
      return;
    }
    (client as any).__xi2Wrapped = true;
    const origSendEvent = client.sendEvent;
    (client as any).__xi2OrigSendEvent = origSendEvent;

    client.sendEvent = (buf: Uint8Array) => {
      if (buf && buf.length >= 16 && (buf[0]! & 0x80) === 0) {
        const type = buf[0]! & 0x7f;
        if (type >= XI_KEY_PRESS && type <= XI_FOCUS_OUT) {
          const dv = asDataView(buf);
          const eventWid =
            type >= XI_FOCUS_IN
              ? dv.getUint32(4, true)
              : dv.getUint32(12, true);
          if (
            getClientMaskForWindow(client, eventWid, type) ||
            hasGrabForClient(client, eventWid, type)
          ) {
            return;
          }
        }
      }
      origSendEvent.call(client, buf);
    };
  };

  for (const existing of xiServer.clients ?? []) {
    wrapClient(existing as XI2ClientLike);
  }
  xiServer.on("clientConnect", (client: XI2ClientLike) => wrapClient(client));
  xiServer.on("clientDisconnect", (client: XI2ClientLike) => {
    selections.delete(client);
    clientPointers.delete(client);
    if (pointerGrab?.client === client) pointerGrab = null;
    if (keyboardGrab?.client === client) keyboardGrab = null;
  });

  const xiMeta: XI2ExtensionMeta =
    xiServer.extensions?.get("XInputExtension") ??
    xiServer.registerExtension("XInputExtension", {
      // Reserve IEVENTS (17) legacy event slots so libXi does not install
      // XInputWireToEvent over core event opcodes 0..16 (including Expose = 12).
      eventsCount: XI_LEGACY_EVENTS_COUNT,
      errorsCount: 5,
      handleRequest(s, client, minor, body) {
        const dv = asDataView(body);
        const major = xiMeta.majorOpcode;
        const badDeviceErr = xiMeta.firstError;

        switch (minor) {
          case XI_GET_EXTENSION_VERSION: {
            const reply = client.startReply?.(0, XI_GET_EXTENSION_VERSION);
            if (!reply) return;
            const rdv = asDataView(reply);
            rdv.setUint16(8, XI_MAJOR, true);
            rdv.setUint16(10, 0, true);
            reply[12] = 1; // present
            client.send?.(reply);
            return;
          }

          case XI_QUERY_VERSION: {
            const reqMajor = dv.getUint16(0, true);
            const reqMinor = dv.getUint16(2, true);
            if (reqMajor < 2) {
              client.sendError?.(CORE_ERROR_VALUE, reqMajor, major, minor);
              return;
            }
            const reply = client.startReply?.(0, XI_QUERY_VERSION);
            if (!reply) return;
            const rdv = asDataView(reply);
            rdv.setUint16(8, XI_MAJOR, true);
            rdv.setUint16(10, Math.min(XI_MINOR, reqMinor), true);
            client.send?.(reply);
            return;
          }

          case XI_QUERY_DEVICE: {
            const devId = dv.getUint16(0, true);
            let list: readonly XI2DeviceDescriptor[];
            if (devId === XI_ALL_DEVICES) {
              list = VIRTUAL_DEVICES;
            } else if (devId === XI_ALL_MASTER_DEVICES) {
              list = VIRTUAL_DEVICES.filter(
                (d) =>
                  d.deviceid === DEVICE_MASTER_POINTER ||
                  d.deviceid === DEVICE_MASTER_KEYBOARD,
              );
            } else {
              const found = VIRTUAL_DEVICES.find((d) => d.deviceid === devId);
              if (!found) {
                client.sendError?.(badDeviceErr, devId, major, minor);
                return;
              }
              list = [found];
            }
            const chunks = list.map((d) => buildDeviceInfoBytes(d, s));
            const totalBytes = chunks.reduce((sum, c) => sum + c.length, 0);
            const reply = client.startReply?.(totalBytes / 4, XI_QUERY_DEVICE);
            if (!reply) return;
            const rdv = asDataView(reply);
            rdv.setUint16(8, list.length, true);
            let off = 32;
            for (const c of chunks) {
              reply.set(c, off);
              off += c.length;
            }
            client.send?.(reply);
            return;
          }

          case XI_SELECT_EVENTS: {
            const wid = dv.getUint32(0, true);
            const win = s.resources?.get(wid) as XI2WindowLike | undefined;
            if (!win || win.type !== "window") {
              client.sendError?.(CORE_ERROR_WINDOW, wid, major, minor);
              return;
            }
            const numMasks = dv.getUint16(4, true);
            let clientMap = selections.get(client);
            if (!clientMap) {
              clientMap = new Map();
              selections.set(client, clientMap);
            }
            let winMap = clientMap.get(wid);
            if (!winMap) {
              winMap = new Map();
              clientMap.set(wid, winMap);
            }

            const hadFocusIn = getClientMaskForWindow(client, wid, XI_FOCUS_IN);
            let off = 8;
            for (let i = 0; i < numMasks && off + 4 <= body.length; i++) {
              const deviceid = dv.getUint16(off, true);
              const maskWords = dv.getUint16(off + 2, true);
              off += 4;
              const maskByteLen = maskWords * 4;
              if (off + maskByteLen > body.length) break;
              const maskSlice = body.slice(off, off + maskByteLen);
              off += maskByteLen;

              if (maskWords === 0 || maskSlice.every((b) => b === 0)) {
                winMap.delete(deviceid);
              } else {
                winMap.set(deviceid, maskSlice);
              }
            }
            const hasFocusIn = getClientMaskForWindow(client, wid, XI_FOCUS_IN);
            if (winMap.size === 0) clientMap.delete(wid);
            if (clientMap.size === 0) selections.delete(client);
            if (
              !hadFocusIn &&
              hasFocusIn &&
              s.focus?.wid === wid &&
              win.mapped &&
              (win.isViewable?.() ?? true)
            ) {
              const px = s.pointer?.x ?? 0;
              const py = s.pointer?.y ?? 0;
              const rootId = s.root?.id ?? 1;
              const time = (s.now?.() ?? 0) >>> 0;
              sendRawEvent(
                client,
                buildXIEnterFocusPacket({
                  extensionOpcode: major,
                  evtype: XI_FOCUS_IN,
                  deviceid: DEVICE_MASTER_KEYBOARD,
                  sourceid: DEVICE_SLAVE_KEYBOARD,
                  time,
                  mode: 0,
                  detail: NOTIFY_NONLINEAR,
                  rootId,
                  eventId: win.id,
                  childId: 0,
                  rootX: px,
                  rootY: py,
                  eventX: px - absX(win),
                  eventY: py - absY(win),
                  focus: true,
                  mods: currentModifiersMask(s),
                  buttonsMask: currentXi2ButtonMask(s.pointer?.buttons ?? 0),
                }),
              );
            }
            return;
          }

          case XI_GET_SELECTED_EVENTS: {
            const wid = dv.getUint32(0, true);
            const win = s.resources?.get(wid) as XI2WindowLike | undefined;
            if (!win || win.type !== "window") {
              client.sendError?.(CORE_ERROR_WINDOW, wid, major, minor);
              return;
            }
            const winMap = selections.get(client)?.get(wid);
            const entries = winMap ? [...winMap.entries()] : [];
            let payloadBytes = 0;
            for (const [, mask] of entries) {
              payloadBytes += 4 + pad4(mask.length);
            }
            const reply = client.startReply?.(
              payloadBytes / 4,
              XI_GET_SELECTED_EVENTS,
            );
            if (!reply) return;
            const rdv = asDataView(reply);
            rdv.setUint16(8, entries.length, true);
            let off = 32;
            for (const [deviceid, mask] of entries) {
              const paddedLen = pad4(mask.length);
              rdv.setUint16(off, deviceid, true);
              rdv.setUint16(off + 2, paddedLen / 4, true);
              reply.set(mask, off + 4);
              off += 4 + paddedLen;
            }
            client.send?.(reply);
            return;
          }

          case XI_QUERY_POINTER: {
            const wid = dv.getUint32(0, true);
            const devId = dv.getUint16(4, true);
            const win = s.resources?.get(wid) as XI2WindowLike | undefined;
            if (!win || win.type !== "window") {
              client.sendError?.(CORE_ERROR_WINDOW, wid, major, minor);
              return;
            }
            if (
              devId !== DEVICE_MASTER_POINTER &&
              devId !== DEVICE_SLAVE_POINTER
            ) {
              client.sendError?.(badDeviceErr, devId, major, minor);
              return;
            }
            const px = s.pointer?.x ?? 0;
            const py = s.pointer?.y ?? 0;
            const wx = px - absX(win);
            const wy = py - absY(win);
            let child = 0;
            const children = win.children ?? [];
            for (let i = children.length - 1; i >= 0; i--) {
              const c = children[i]!;
              if (
                c.mapped &&
                wx >= c.x &&
                wy >= c.y &&
                wx < c.x + c.width &&
                wy < c.y + c.height
              ) {
                child = c.id;
                break;
              }
            }
            // xXIQueryPointerReply = 56B + 4B button mask = 60B (7 extra words)
            const reply = client.startReply?.(7, XI_QUERY_POINTER);
            if (!reply) return;
            const rdv = asDataView(reply);
            const mods = currentModifiersMask(s);
            rdv.setUint32(8, (s.root?.id ?? 1) >>> 0, true);
            rdv.setUint32(12, child >>> 0, true);
            rdv.setInt32(16, (px | 0) << 16, true);
            rdv.setInt32(20, (py | 0) << 16, true);
            rdv.setInt32(24, (wx | 0) << 16, true);
            rdv.setInt32(28, (wy | 0) << 16, true);
            reply[32] = 1; // same_screen
            rdv.setUint16(34, 1, true); // buttons_len = 1 word
            rdv.setUint32(36, mods >>> 0, true);
            rdv.setUint32(48, mods >>> 0, true);
            reply[56] = currentXi2ButtonMask(s.pointer?.buttons ?? 0);
            client.send?.(reply);
            return;
          }

          case XI_WARP_POINTER: {
            const dstWid = dv.getUint32(4, true);
            const dstX = dv.getInt32(20, true) >> 16;
            const dstY = dv.getInt32(24, true) >> 16;
            if (dstWid === 0) {
              s.injectPointerMove(
                (s.pointer?.x ?? 0) + dstX,
                (s.pointer?.y ?? 0) + dstY,
              );
            } else {
              const dst = s.resources?.get(dstWid) as XI2WindowLike | undefined;
              if (!dst || dst.type !== "window") {
                client.sendError?.(CORE_ERROR_WINDOW, dstWid, major, minor);
                return;
              }
              s.injectPointerMove(absX(dst) + dstX, absY(dst) + dstY);
            }
            return;
          }

          case XI_CHANGE_CURSOR: {
            if (body.length >= 8) {
              const wid = dv.getUint32(0, true);
              const cursor = dv.getUint32(4, true);
              const win = s.resources?.get(wid) as XI2WindowLike | undefined;
              if (win && win.type === "window") {
                win.cursor = cursor;
                (
                  s as { emit?: (event: string, ...args: unknown[]) => void }
                ).emit?.("cursorChange", win);
              }
            }
            return;
          }

          case XI_ALLOW_EVENTS:
          case XI_PASSIVE_UNGRAB_DEVICE:
          case XI_CHANGE_PROPERTY:
          case XI_DELETE_PROPERTY:
            return;

          case XI_SET_CLIENT_POINTER: {
            const devId = dv.getUint16(4, true);
            clientPointers.set(
              client,
              devId === DEVICE_SLAVE_POINTER
                ? DEVICE_SLAVE_POINTER
                : DEVICE_MASTER_POINTER,
            );
            return;
          }

          case XI_GET_CLIENT_POINTER: {
            const reply = client.startReply?.(0, XI_GET_CLIENT_POINTER);
            if (!reply) return;
            const rdv = asDataView(reply);
            reply[8] = 1; // set = true
            rdv.setUint16(
              10,
              clientPointers.get(client) ?? DEVICE_MASTER_POINTER,
              true,
            );
            client.send?.(reply);
            return;
          }

          case XI_SET_FOCUS: {
            const wid = dv.getUint32(0, true);
            if (typeof s.handlers?.[42] === "function") {
              const focusBody = new Uint8Array(8) as Uint8Array & {
                readUInt32LE: (offset: number) => number;
              };
              const fdv = new DataView(focusBody.buffer);
              fdv.setUint32(0, wid >>> 0, true);
              fdv.setUint32(4, dv.getUint32(4, true) >>> 0, true);
              focusBody.readUInt32LE = (offset: number) =>
                fdv.getUint32(offset, true);
              s.handlers[42](client, 1, focusBody);
            }
            return;
          }

          case XI_GET_FOCUS: {
            const reply = client.startReply?.(0, XI_GET_FOCUS);
            if (!reply) return;
            const rdv = asDataView(reply);
            rdv.setUint32(8, (s.focus?.wid ?? 1) >>> 0, true);
            client.send?.(reply);
            return;
          }

          case XI_GRAB_DEVICE: {
            const grabWin = dv.getUint32(0, true);
            const devId = dv.getUint16(12, true);
            const ownerEvents = body[16] !== 0;
            const maskWords = dv.getUint16(18, true);
            const mask = body.slice(
              20,
              Math.min(body.length, 20 + maskWords * 4),
            );
            const grab: XI2GrabState = {
              client,
              wid: grabWin,
              deviceid: devId,
              ownerEvents,
              implicit: false,
              mask,
            };
            if (
              devId === DEVICE_MASTER_KEYBOARD ||
              devId === DEVICE_SLAVE_KEYBOARD
            ) {
              keyboardGrab = grab;
            } else {
              pointerGrab = grab;
            }
            const reply = client.startReply?.(0, XI_GRAB_DEVICE);
            if (!reply) return;
            reply[8] = 0; // XIGrabSuccess
            client.send?.(reply);
            return;
          }

          case XI_UNGRAB_DEVICE: {
            const devId = dv.getUint16(4, true);
            if (
              (devId === DEVICE_MASTER_KEYBOARD ||
                devId === DEVICE_SLAVE_KEYBOARD) &&
              keyboardGrab?.client === client
            ) {
              keyboardGrab = null;
            } else if (pointerGrab?.client === client) {
              pointerGrab = null;
            }
            return;
          }

          case XI_PASSIVE_GRAB_DEVICE: {
            const reply = client.startReply?.(0, XI_PASSIVE_GRAB_DEVICE);
            if (!reply) return;
            client.send?.(reply);
            return;
          }

          case XI_LIST_PROPERTIES: {
            const reply = client.startReply?.(0, XI_LIST_PROPERTIES);
            if (!reply) return;
            client.send?.(reply);
            return;
          }

          case XI_GET_PROPERTY: {
            const reply = client.startReply?.(0, XI_GET_PROPERTY);
            if (!reply) return;
            client.send?.(reply);
            return;
          }

          default:
            client.sendError?.(CORE_ERROR_IMPLEMENTATION, 0, major, minor);
        }
      },
    });

  const deliverXi2ToWindow = (
    win: XI2WindowLike,
    evtype: number,
    buildForWin: (eventWin: XI2WindowLike) => Uint8Array,
  ): XI2ClientLike | null => {
    let firstClient: XI2ClientLike | null = null;
    for (const [client, winMap] of selections) {
      if (!client.alive || !client.ready) continue;
      const masks = winMap.get(win.id);
      if (!masks) continue;
      let matched = false;
      for (const [deviceid, mask] of masks) {
        if (
          deviceMatchesEventType(deviceid, evtype) &&
          maskHasEvent(mask, evtype)
        ) {
          matched = true;
          break;
        }
      }
      if (matched) {
        sendRawEvent(client, buildForWin(win));
        if (!firstClient) firstClient = client;
      }
    }
    return firstClient;
  };

  const resolveChain = (
    forKey: boolean,
  ): { source: XI2WindowLike; chain: XI2WindowLike[] } => {
    const source = (xiServer.pointerWindow?.() ??
      xiServer.root) as XI2WindowLike;
    let chain = chainFrom(source);
    if (forKey) {
      const f = xiServer.focus?.wid ?? 1;
      if (f === 0) return { source, chain: [] };
      if (f !== 1) {
        const fw = xiServer.resources?.get(f) as XI2WindowLike | undefined;
        if (fw && fw.type === "window") {
          const i = chain.indexOf(fw);
          chain = i !== -1 ? chain.slice(0, i + 1) : [fw];
        }
      }
    }
    return { source, chain };
  };

  const dispatchXi2DeviceEvent = (
    evtype: number,
    detail: number,
    mods: number,
    buttonsMask: number,
  ): { client: XI2ClientLike; win: XI2WindowLike } | null => {
    const forKey = evtype === XI_KEY_PRESS || evtype === XI_KEY_RELEASE;
    const deviceid = forKey ? DEVICE_MASTER_KEYBOARD : DEVICE_MASTER_POINTER;
    const sourceid = forKey ? DEVICE_SLAVE_KEYBOARD : DEVICE_SLAVE_POINTER;
    const time = (xiServer.now?.() ?? 0) >>> 0;
    const px = xiServer.pointer?.x ?? 0;
    const py = xiServer.pointer?.y ?? 0;
    const rootId = xiServer.root?.id ?? 1;
    const { source, chain } = resolveChain(forKey);

    const buildFor = (eventWin: XI2WindowLike) =>
      buildXIDeviceEventPacket({
        extensionOpcode: xiMeta.majorOpcode,
        evtype,
        deviceid,
        sourceid,
        time,
        detail,
        rootId,
        eventId: eventWin.id,
        childId: childToward(eventWin, source),
        rootX: px,
        rootY: py,
        eventX: px - absX(eventWin),
        eventY: py - absY(eventWin),
        mods,
        buttonsMask,
      });

    const grab = forKey ? keyboardGrab : pointerGrab;
    if (grab) {
      if (!grab.client.alive) {
        if (forKey) keyboardGrab = null;
        else pointerGrab = null;
      } else {
        if (grab.ownerEvents) {
          for (const w of chain) {
            if (getClientMaskForWindow(grab.client, w.id, evtype)) {
              sendRawEvent(grab.client, buildFor(w));
              return { client: grab.client, win: w };
            }
          }
        }
        const gwin = xiServer.resources?.get(grab.wid) as
          XI2WindowLike | undefined;
        if (
          gwin &&
          gwin.type === "window" &&
          (grab.implicit || maskHasEvent(grab.mask, evtype))
        ) {
          sendRawEvent(grab.client, buildFor(gwin));
          return { client: grab.client, win: gwin };
        }
        return null;
      }
    }

    for (const w of chain) {
      const firstClient = deliverXi2ToWindow(w, evtype, buildFor);
      if (firstClient) {
        return { client: firstClient, win: w };
      }
    }
    return null;
  };

  const emitXi2Crossing = (
    evtype: number,
    win: XI2WindowLike,
    detail: number,
    childId: number,
    mods: number,
    buttonsMask: number,
    time: number,
  ): void => {
    const px = xiServer.pointer?.x ?? 0;
    const py = xiServer.pointer?.y ?? 0;
    const rootId = xiServer.root?.id ?? 1;
    const focus = focusReachesWindow(xiServer, win);
    deliverXi2ToWindow(win, evtype, (eventWin) =>
      buildXIEnterFocusPacket({
        extensionOpcode: xiMeta.majorOpcode,
        evtype,
        deviceid: DEVICE_MASTER_POINTER,
        sourceid: DEVICE_SLAVE_POINTER,
        time,
        mode: 0,
        detail,
        rootId,
        eventId: eventWin.id,
        childId,
        rootX: px,
        rootY: py,
        eventX: px - absX(eventWin),
        eventY: py - absY(eventWin),
        focus,
        mods,
        buttonsMask,
      }),
    );
  };

  const emitXi2PointerCrossing = (
    from: XI2WindowLike,
    to: XI2WindowLike,
    mods: number,
    buttonsMask: number,
  ): void => {
    const time = (xiServer.now?.() ?? 0) >>> 0;
    if (isDescendant(to, from)) {
      emitXi2Crossing(
        XI_LEAVE,
        from,
        NOTIFY_INFERIOR,
        0,
        mods,
        buttonsMask,
        time,
      );
      for (const w of betweenWindows(to, from).reverse()) {
        emitXi2Crossing(
          XI_ENTER,
          w,
          NOTIFY_VIRTUAL,
          childToward(w, to),
          mods,
          buttonsMask,
          time,
        );
      }
      emitXi2Crossing(
        XI_ENTER,
        to,
        NOTIFY_ANCESTOR,
        0,
        mods,
        buttonsMask,
        time,
      );
    } else if (isDescendant(from, to)) {
      emitXi2Crossing(
        XI_LEAVE,
        from,
        NOTIFY_ANCESTOR,
        0,
        mods,
        buttonsMask,
        time,
      );
      for (const w of betweenWindows(from, to)) {
        emitXi2Crossing(
          XI_LEAVE,
          w,
          NOTIFY_VIRTUAL,
          childToward(w, from),
          mods,
          buttonsMask,
          time,
        );
      }
      emitXi2Crossing(
        XI_ENTER,
        to,
        NOTIFY_INFERIOR,
        0,
        mods,
        buttonsMask,
        time,
      );
    } else {
      const common = commonAncestor(from, to);
      emitXi2Crossing(
        XI_LEAVE,
        from,
        NOTIFY_NONLINEAR,
        0,
        mods,
        buttonsMask,
        time,
      );
      for (const w of betweenWindows(from, common)) {
        emitXi2Crossing(
          XI_LEAVE,
          w,
          NOTIFY_NONLINEAR_VIRTUAL,
          childToward(w, from),
          mods,
          buttonsMask,
          time,
        );
      }
      for (const w of betweenWindows(to, common).reverse()) {
        emitXi2Crossing(
          XI_ENTER,
          w,
          NOTIFY_NONLINEAR_VIRTUAL,
          childToward(w, to),
          mods,
          buttonsMask,
          time,
        );
      }
      emitXi2Crossing(
        XI_ENTER,
        to,
        NOTIFY_NONLINEAR,
        0,
        mods,
        buttonsMask,
        time,
      );
    }
  };

  const emitXi2FocusChange = (
    evtype: number,
    win: XI2WindowLike,
    focus: boolean,
    detail = NOTIFY_NONLINEAR,
  ): void => {
    const px = xiServer.pointer?.x ?? 0;
    const py = xiServer.pointer?.y ?? 0;
    const rootId = xiServer.root?.id ?? 1;
    const time = (xiServer.now?.() ?? 0) >>> 0;
    const mods = currentModifiersMask(xiServer);
    const buttonsMask = currentXi2ButtonMask(xiServer.pointer?.buttons ?? 0);
    deliverXi2ToWindow(win, evtype, (eventWin) =>
      buildXIEnterFocusPacket({
        extensionOpcode: xiMeta.majorOpcode,
        evtype,
        deviceid: DEVICE_MASTER_KEYBOARD,
        sourceid: DEVICE_SLAVE_KEYBOARD,
        time,
        mode: 0,
        detail,
        rootId,
        eventId: eventWin.id,
        childId: 0,
        rootX: px,
        rootY: py,
        eventX: px - absX(eventWin),
        eventY: py - absY(eventWin),
        focus,
        mods,
        buttonsMask,
      }),
    );
  };

  const dispatchXi2RawEvent = (
    evtype: number,
    detail: number,
    valuators?: readonly [number, number],
  ): void => {
    const rootId = xiServer.root?.id;
    if (rootId === undefined) return;
    const isKey = isKeyboardEventType(evtype);
    const masterId = isKey ? DEVICE_MASTER_KEYBOARD : DEVICE_MASTER_POINTER;
    const slaveId = isKey ? DEVICE_SLAVE_KEYBOARD : DEVICE_SLAVE_POINTER;
    const time = (xiServer.now?.() ?? 0) >>> 0;

    for (const [client, clientMap] of selections) {
      if (!client.alive) continue;
      const rootMap = clientMap.get(rootId);
      if (!rootMap) continue;
      const hasMaster =
        maskHasEvent(rootMap.get(XI_ALL_MASTER_DEVICES), evtype) ||
        maskHasEvent(rootMap.get(XI_ALL_DEVICES), evtype) ||
        maskHasEvent(rootMap.get(masterId), evtype);
      const hasSlave = !hasMaster && maskHasEvent(rootMap.get(slaveId), evtype);
      if (!hasMaster && !hasSlave) continue;

      sendRawEvent(
        client,
        buildXIRawEventPacket({
          extensionOpcode: xiMeta.majorOpcode,
          evtype,
          deviceid: hasMaster ? masterId : slaveId,
          sourceid: slaveId,
          time,
          detail,
          valuators,
        }),
      );
    }
  };

  // Wrap core input injection + SetInputFocus so XI2 events follow core state transitions.
  const origInjectPointerMove = xiServer.injectPointerMove.bind(xiServer);
  xiServer.injectPointerMove = (x: number, y: number) => {
    const prevX = xiServer.pointer?.x ?? 0;
    const prevY = xiServer.pointer?.y ?? 0;
    const oldWin = (xiServer.pointerWindow?.() ??
      xiServer.root) as XI2WindowLike;
    const mods = currentModifiersMask(xiServer);
    const buttonsMask = currentXi2ButtonMask(xiServer.pointer?.buttons ?? 0);
    origInjectPointerMove(x, y);
    const newWin = (xiServer.pointerWindow?.() ??
      xiServer.root) as XI2WindowLike;
    if (oldWin !== newWin) {
      emitXi2PointerCrossing(oldWin, newWin, mods, buttonsMask);
    }
    dispatchXi2DeviceEvent(XI_MOTION, 0, mods, buttonsMask);
    const dx = (xiServer.pointer?.x ?? x) - prevX;
    const dy = (xiServer.pointer?.y ?? y) - prevY;
    dispatchXi2RawEvent(XI_RAW_MOTION, 0, [dx, dy]);
  };

  const origInjectButton = xiServer.injectButton.bind(xiServer);
  xiServer.injectButton = (button: number, isPress: boolean) => {
    const mods = currentModifiersMask(xiServer);
    const preButtonsMask = currentXi2ButtonMask(xiServer.pointer?.buttons ?? 0);
    origInjectButton(button, isPress);
    if (isPress) {
      const delivered = dispatchXi2DeviceEvent(
        XI_BUTTON_PRESS,
        button,
        mods,
        preButtonsMask,
      );
      if (!pointerGrab && delivered) {
        pointerGrab = {
          client: delivered.client,
          wid: delivered.win.id,
          deviceid: DEVICE_MASTER_POINTER,
          ownerEvents: false,
          implicit: true,
          mask: new Uint8Array(0),
        };
      }
    } else {
      dispatchXi2DeviceEvent(XI_BUTTON_RELEASE, button, mods, preButtonsMask);
      if ((xiServer.pointer?.buttons ?? 0) === 0 && pointerGrab?.implicit) {
        pointerGrab = null;
      }
    }
    dispatchXi2RawEvent(
      isPress ? XI_RAW_BUTTON_PRESS : XI_RAW_BUTTON_RELEASE,
      button,
    );
  };

  const origInjectKey = xiServer.injectKey.bind(xiServer);
  xiServer.injectKey = (keycode: number, isPress: boolean) => {
    const mods = currentModifiersMask(xiServer);
    const buttonsMask = currentXi2ButtonMask(xiServer.pointer?.buttons ?? 0);
    origInjectKey(keycode, isPress);
    dispatchXi2DeviceEvent(
      isPress ? XI_KEY_PRESS : XI_KEY_RELEASE,
      keycode,
      mods,
      buttonsMask,
    );
    dispatchXi2RawEvent(
      isPress ? XI_RAW_KEY_PRESS : XI_RAW_KEY_RELEASE,
      keycode,
    );
  };

  if (
    Array.isArray(xiServer.handlers) &&
    typeof xiServer.handlers[42] === "function"
  ) {
    const origSetInputFocus = xiServer.handlers[42];
    xiServer.handlers[42] = (client: any, detail: number, body: any) => {
      const oldWid = xiServer.focus?.wid ?? 1;
      origSetInputFocus(client, detail, body);
      const newWid = xiServer.focus?.wid ?? 1;
      if (oldWid === newWid) {
        return;
      }
      const ow =
        oldWid > 1
          ? (xiServer.resources?.get(oldWid) as XI2WindowLike | undefined)
          : undefined;
      const nw =
        newWid > 1
          ? (xiServer.resources?.get(newWid) as XI2WindowLike | undefined)
          : undefined;
      const validOw = ow && ow.type === "window" ? ow : undefined;
      const validNw = nw && nw.type === "window" ? nw : undefined;
      if (validOw && validNw) {
        if (isDescendant(validNw, validOw)) {
          emitXi2FocusChange(XI_FOCUS_OUT, validOw, false, NOTIFY_INFERIOR);
          for (const w of betweenWindows(validNw, validOw).reverse()) {
            emitXi2FocusChange(XI_FOCUS_IN, w, true, NOTIFY_VIRTUAL);
          }
          emitXi2FocusChange(XI_FOCUS_IN, validNw, true, NOTIFY_ANCESTOR);
          return;
        }
        if (isDescendant(validOw, validNw)) {
          emitXi2FocusChange(XI_FOCUS_OUT, validOw, false, NOTIFY_ANCESTOR);
          for (const w of betweenWindows(validOw, validNw)) {
            emitXi2FocusChange(XI_FOCUS_OUT, w, false, NOTIFY_VIRTUAL);
          }
          emitXi2FocusChange(XI_FOCUS_IN, validNw, true, NOTIFY_INFERIOR);
          return;
        }
        const common = commonAncestor(validOw, validNw);
        emitXi2FocusChange(XI_FOCUS_OUT, validOw, false, NOTIFY_NONLINEAR);
        for (const w of betweenWindows(validOw, common)) {
          emitXi2FocusChange(XI_FOCUS_OUT, w, false, NOTIFY_NONLINEAR_VIRTUAL);
        }
        for (const w of betweenWindows(validNw, common).reverse()) {
          emitXi2FocusChange(XI_FOCUS_IN, w, true, NOTIFY_NONLINEAR_VIRTUAL);
        }
        emitXi2FocusChange(XI_FOCUS_IN, validNw, true, NOTIFY_NONLINEAR);
        return;
      }
      if (validOw) {
        emitXi2FocusChange(XI_FOCUS_OUT, validOw, false, NOTIFY_NONLINEAR);
        for (const w of betweenWindows(validOw, null)) {
          emitXi2FocusChange(XI_FOCUS_OUT, w, false, NOTIFY_NONLINEAR_VIRTUAL);
        }
      }
      if (validNw) {
        for (const w of betweenWindows(validNw, null).reverse()) {
          emitXi2FocusChange(XI_FOCUS_IN, w, true, NOTIFY_NONLINEAR_VIRTUAL);
        }
        emitXi2FocusChange(XI_FOCUS_IN, validNw, true, NOTIFY_NONLINEAR);
      }
    };
  }
}
