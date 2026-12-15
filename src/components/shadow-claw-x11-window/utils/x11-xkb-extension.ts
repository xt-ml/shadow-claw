// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 ShadowClaw contributors

import type { X11ClientLike, XServerLike } from "./rootless-x11-presenter.js";

// XKB request minor opcodes (X11/extensions/XKB.h)
const X_KB_USE_EXTENSION = 0;
const X_KB_SELECT_EVENTS = 1;
const X_KB_BELL = 3;
const X_KB_GET_STATE = 4;
const X_KB_LATCH_LOCK_STATE = 5;
const X_KB_GET_CONTROLS = 6;
const X_KB_SET_CONTROLS = 7;
const X_KB_GET_MAP = 8;
const X_KB_SET_MAP = 9;
const X_KB_GET_COMPAT_MAP = 10;
const X_KB_SET_COMPAT_MAP = 11;
const X_KB_GET_INDICATOR_STATE = 12;
const X_KB_GET_INDICATOR_MAP = 13;
const X_KB_SET_INDICATOR_MAP = 14;
const X_KB_GET_NAMED_INDICATOR = 15;
const X_KB_SET_NAMED_INDICATOR = 16;
const X_KB_GET_NAMES = 17;
const X_KB_SET_NAMES = 18;
const X_KB_GET_GEOMETRY = 19;
const X_KB_SET_GEOMETRY = 20;
const X_KB_PER_CLIENT_FLAGS = 21;
const X_KB_LIST_COMPONENTS = 22;
const X_KB_GET_KBD_BY_NAME = 23;
const X_KB_GET_DEVICE_INFO = 24;
const X_KB_SET_DEVICE_INFO = 25;

// XKB constants
const XKB_MAJOR_VERSION = 1;
const XKB_MINOR_VERSION = 0;
const DEVICE_MASTER_KEYBOARD = 3;
const MIN_KEYCODE = 8;
const MAX_KEYCODE = 255;

const XKB_KEY_TYPES_MASK = 1 << 0;
const XKB_KEY_SYMS_MASK = 1 << 1;
const XKB_MODIFIER_MAP_MASK = 1 << 2;
const XKB_VIRTUAL_MODS_MASK = 1 << 6;

const XKB_MAP_NOTIFY = 1;
const XKB_MAP_NOTIFY_MASK = 1 << 1;
const XKB_PCF_ALL_FLAGS_MASK = 0x1f;

const XKB_ONE_LEVEL_INDEX = 0;
const XKB_TWO_LEVEL_INDEX = 1;
const XKB_ALPHABETIC_INDEX = 2;

const CORE_ERROR_IMPLEMENTATION = 17;

interface XkbExtensionMeta {
  name: string;
  majorOpcode: number;
  firstEvent: number;
  firstError: number;
}

interface XkbClientLike extends X11ClientLike {
  startReply?: (extraWords: number, detail: number) => Uint8Array;
  send?: (buf: Uint8Array) => void;
  sendError?: (
    code: number,
    badValue: number,
    major: number,
    minor: number,
  ) => void;
}

interface XkbKeymapLike {
  minKeycode?: number;
  maxKeycode?: number;
  syms?: number[][];
  modifierBit?: (keycode: number) => number;
}

interface XkbServerLike extends XServerLike {
  extensions?: Map<string, XkbExtensionMeta>;
  registerExtension?: (
    name: string,
    def: {
      eventsCount?: number;
      errorsCount?: number;
      init?: (server: XkbServerLike, ext: XkbExtensionMeta) => void;
      handleRequest: (
        server: XkbServerLike,
        client: XkbClientLike,
        minor: number,
        body: Uint8Array,
      ) => void;
    },
  ) => XkbExtensionMeta;
  pointer?: { x: number; y: number; buttons: number };
  keymap?: XkbKeymapLike;
}

interface XkbKeyTypeEntrySpec {
  active: number;
  mask: number;
  level: number;
  realMods: number;
  virtualMods: number;
}

interface XkbKeyTypeSpec {
  mask: number;
  realMods: number;
  virtualMods: number;
  numLevels: number;
  entries: readonly XkbKeyTypeEntrySpec[];
}

// 4 XKB required key types: ONE_LEVEL(0), TWO_LEVEL(1), ALPHABETIC(2), KEYPAD(3)
const REQUIRED_KEY_TYPES: readonly XkbKeyTypeSpec[] = [
  { mask: 0x00, realMods: 0x00, virtualMods: 0, numLevels: 1, entries: [] },
  {
    mask: 0x01,
    realMods: 0x01,
    virtualMods: 0,
    numLevels: 2,
    entries: [
      { active: 1, mask: 0x01, level: 1, realMods: 0x01, virtualMods: 0 },
    ],
  },
  {
    mask: 0x03,
    realMods: 0x03,
    virtualMods: 0,
    numLevels: 2,
    entries: [
      { active: 1, mask: 0x01, level: 1, realMods: 0x01, virtualMods: 0 },
      { active: 1, mask: 0x02, level: 1, realMods: 0x02, virtualMods: 0 },
    ],
  },
  {
    mask: 0x01,
    realMods: 0x01,
    virtualMods: 0,
    numLevels: 2,
    entries: [
      { active: 1, mask: 0x01, level: 1, realMods: 0x01, virtualMods: 0 },
    ],
  },
];

const installedServers = new WeakSet<object>();

function asDataView(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function pad4(len: number): number {
  return (len + 3) & ~3;
}

function computeBaseModifiers(server: XkbServerLike): number {
  let mods = 0;
  const pk = server.pressedKeys;
  const km = server.keymap;
  if (!pk || typeof km?.modifierBit !== "function") {
    return 0;
  }
  const maxKc = Math.min(MAX_KEYCODE, pk.length * 8 - 1);
  for (let kc = MIN_KEYCODE; kc <= maxKc; kc++) {
    if ((pk[kc >> 3]! & (1 << (kc & 7))) !== 0) {
      mods |= km.modifierBit(kc);
    }
  }
  return mods & 0xff;
}

function clampKeyRange(
  start: number,
  count: number,
  minKc: number,
  maxKc: number,
): { first: number; count: number } {
  if (count <= 0) {
    return { first: minKc, count: 0 };
  }
  const first = Math.max(minKc, Math.min(maxKc, start));
  const clampedCount = Math.max(0, Math.min(count, maxKc - first + 1));
  return { first, count: clampedCount };
}

function buildKeySymsForRange(
  keymap: XkbKeymapLike | undefined,
  firstKeySym: number,
  nKeySyms: number,
): { bytes: Uint8Array; totalSyms: number } {
  if (nKeySyms <= 0) {
    return { bytes: new Uint8Array(0), totalSyms: 0 };
  }
  const entries: Array<{ kt0: number; width: number; syms: number[] }> = [];
  let totalSyms = 0;
  for (let i = 0; i < nKeySyms; i++) {
    const kc = firstKeySym + i;
    const row = keymap?.syms?.[kc] ?? [0, 0];
    const s0 = row[0] ?? 0;
    const s1 = row[1] ?? 0;
    if (s0 === 0 && s1 === 0) {
      entries.push({ kt0: XKB_ONE_LEVEL_INDEX, width: 0, syms: [] });
    } else if (s1 === 0 || s1 === s0) {
      entries.push({ kt0: XKB_ONE_LEVEL_INDEX, width: 1, syms: [s0] });
      totalSyms += 1;
    } else if (s0 >= 0x61 && s0 <= 0x7a && s1 === s0 - 0x20) {
      entries.push({ kt0: XKB_ALPHABETIC_INDEX, width: 2, syms: [s0, s1] });
      totalSyms += 2;
    } else {
      entries.push({ kt0: XKB_TWO_LEVEL_INDEX, width: 2, syms: [s0, s1] });
      totalSyms += 2;
    }
  }

  const bytes = new Uint8Array(nKeySyms * 8 + totalSyms * 4);
  const dv = asDataView(bytes);
  let off = 0;
  for (const entry of entries) {
    bytes[off] = entry.kt0;
    bytes[off + 4] = entry.width > 0 ? 1 : 0; // groupInfo (1 group or 0)
    bytes[off + 5] = entry.width;
    dv.setUint16(off + 6, entry.syms.length, true);
    off += 8;
    for (const sym of entry.syms) {
      dv.setUint32(off, sym >>> 0, true);
      off += 4;
    }
  }
  return { bytes, totalSyms };
}

function buildKeyTypesBytes(firstType: number, nTypes: number): Uint8Array {
  if (nTypes <= 0) {
    return new Uint8Array(0);
  }
  let size = 0;
  for (let i = 0; i < nTypes; i++) {
    const spec = REQUIRED_KEY_TYPES[firstType + i];
    if (!spec) continue;
    size += 8 + spec.entries.length * 8;
  }
  const out = new Uint8Array(size);
  const dv = asDataView(out);
  let off = 0;
  for (let i = 0; i < nTypes; i++) {
    const spec = REQUIRED_KEY_TYPES[firstType + i];
    if (!spec) continue;
    out[off] = spec.mask;
    out[off + 1] = spec.realMods;
    dv.setUint16(off + 2, spec.virtualMods, true);
    out[off + 4] = spec.numLevels;
    out[off + 5] = spec.entries.length;
    out[off + 6] = 0; // preserve = false
    off += 8;
    for (const entry of spec.entries) {
      out[off] = entry.active;
      out[off + 1] = entry.mask;
      out[off + 2] = entry.level;
      out[off + 3] = entry.realMods;
      dv.setUint16(off + 4, entry.virtualMods, true);
      off += 8;
    }
  }
  return out;
}

function buildModMapBytes(
  keymap: XkbKeymapLike | undefined,
  firstKey: number,
  nKeys: number,
): { bytes: Uint8Array; totalModMapKeys: number } {
  if (nKeys <= 0 || typeof keymap?.modifierBit !== "function") {
    return { bytes: new Uint8Array(0), totalModMapKeys: 0 };
  }
  const pairs: Array<[number, number]> = [];
  for (let i = 0; i < nKeys; i++) {
    const kc = firstKey + i;
    const mods = keymap.modifierBit(kc) & 0xff;
    if (mods !== 0) {
      pairs.push([kc, mods]);
    }
  }
  const bytes = new Uint8Array(pad4(pairs.length * 2));
  let off = 0;
  for (const [kc, mods] of pairs) {
    bytes[off] = kc & 0xff;
    bytes[off + 1] = mods & 0xff;
    off += 2;
  }
  return { bytes, totalModMapKeys: pairs.length };
}

function buildXkbMapNotifyEvent(opts: {
  firstEvent: number;
  time: number;
  minKeyCode: number;
  maxKeyCode: number;
  changed: number;
  firstKeySym: number;
  nKeySyms: number;
  firstModMapKey: number;
  nModMapKeys: number;
}): Uint8Array {
  const pkt = new Uint8Array(32);
  const dv = asDataView(pkt);
  pkt[0] = opts.firstEvent & 0xff;
  pkt[1] = XKB_MAP_NOTIFY;
  dv.setUint32(4, opts.time >>> 0, true);
  pkt[8] = DEVICE_MASTER_KEYBOARD;
  pkt[9] = 0;
  dv.setUint16(10, opts.changed & 0xffff, true);
  pkt[12] = opts.minKeyCode & 0xff;
  pkt[13] = opts.maxKeyCode & 0xff;
  pkt[14] = 0; // firstType
  pkt[15] = 0; // nTypes
  pkt[16] = opts.firstKeySym & 0xff;
  pkt[17] = opts.nKeySyms & 0xff;
  pkt[24] = opts.firstModMapKey & 0xff;
  pkt[25] = opts.nModMapKeys & 0xff;
  return pkt;
}

/**
 * Registers a minimal XKEYBOARD (XKB 1.0) extension on a `node-x11` `XServer`
 * instance so GTK3 + XI2 and XKB-aware X11 clients initialize keymaps without
 * hitting non-XKB fallback paths.
 * Degrades gracefully as a no-op on mock servers lacking `registerExtension`.
 */
export function installX11XkbExtension(server: XServerLike): void {
  if (!server || installedServers.has(server)) {
    return;
  }
  const xkbServer = server as XkbServerLike;
  if (typeof xkbServer.registerExtension !== "function") {
    return;
  }
  if (xkbServer.extensions?.has("XKEYBOARD")) {
    installedServers.add(server);
    return;
  }
  installedServers.add(server);

  const selectedMasks = new Map<XkbClientLike, number>();
  const perClientFlags = new Map<XkbClientLike, number>();
  let latchedMods = 0;
  let lockedMods = 0;
  let latchedGroup = 0;
  let lockedGroup = 0;

  xkbServer.on("clientDisconnect", (client: XkbClientLike) => {
    selectedMasks.delete(client);
    perClientFlags.delete(client);
  });

  const xkbMeta: XkbExtensionMeta = xkbServer.registerExtension("XKEYBOARD", {
    eventsCount: 1,
    errorsCount: 1,
    handleRequest(s, client, minor, body) {
      const dv = asDataView(body);

      switch (minor) {
        case X_KB_USE_EXTENSION: {
          const wantedMajor = body.length >= 2 ? dv.getUint16(0, true) : 0;
          const supported = wantedMajor === XKB_MAJOR_VERSION ? 1 : 0;
          const reply = client.startReply?.(0, supported);
          if (!reply) return;
          const rdv = asDataView(reply);
          rdv.setUint16(8, XKB_MAJOR_VERSION, true);
          rdv.setUint16(10, XKB_MINOR_VERSION, true);
          client.send?.(reply);
          return;
        }

        case X_KB_SELECT_EVENTS: {
          if (body.length < 8) return;
          const affectWhich = dv.getUint16(2, true);
          const clear = dv.getUint16(4, true);
          const selectAll = dv.getUint16(6, true);
          let mask = selectedMasks.get(client) ?? 0;
          mask = (mask & ~(affectWhich & clear)) | (affectWhich & selectAll);
          if (mask === 0) {
            selectedMasks.delete(client);
          } else {
            selectedMasks.set(client, mask);
          }
          return;
        }

        case X_KB_BELL: {
          if (body.length >= 7) {
            const raw = body[6]!;
            const percent = raw > 127 ? raw - 256 : raw;
            (s as { emit?: (ev: string, ...args: unknown[]) => void }).emit?.(
              "bell",
              percent,
            );
          }
          return;
        }

        case X_KB_GET_STATE: {
          const baseMods = computeBaseModifiers(s);
          const effMods = (baseMods | latchedMods | lockedMods) & 0xff;
          const effGroup = Math.max(
            0,
            Math.min(3, (lockedGroup + latchedGroup) & 0x03),
          );
          const reply = client.startReply?.(0, DEVICE_MASTER_KEYBOARD);
          if (!reply) return;
          const rdv = asDataView(reply);
          reply[8] = effMods; // mods
          reply[9] = baseMods; // baseMods
          reply[10] = latchedMods & 0xff;
          reply[11] = lockedMods & 0xff;
          reply[12] = effGroup; // group
          reply[13] = lockedGroup & 0x03;
          rdv.setInt16(14, 0, true); // baseGroup
          rdv.setInt16(16, latchedGroup, true);
          reply[18] = effMods; // compatState
          reply[19] = effMods; // grabMods
          reply[20] = effMods; // compatGrabMods
          reply[21] = effMods; // lookupMods
          reply[22] = effMods; // compatLookupMods
          rdv.setUint16(24, ((s.pointer?.buttons ?? 0) << 8) & 0xffff, true);
          client.send?.(reply);
          return;
        }

        case X_KB_LATCH_LOCK_STATE: {
          if (body.length >= 8) {
            const affectModLocks = body[2]!;
            const modLocks = body[3]!;
            lockedMods =
              ((lockedMods & ~affectModLocks) | (modLocks & affectModLocks)) &
              0xff;
            const lockGroupFlag = body[4]! !== 0;
            if (lockGroupFlag) {
              lockedGroup = body[5]! & 0x03;
            }
            const affectModLatches = body[6]!;
            const modLatches = body[7]!;
            latchedMods =
              ((latchedMods & ~affectModLatches) |
                (modLatches & affectModLatches)) &
              0xff;
            if (body.length >= 12 && body[9]! !== 0) {
              latchedGroup = dv.getInt16(10, true);
            }
          }
          return;
        }

        case X_KB_GET_CONTROLS: {
          const reply = client.startReply?.(15, DEVICE_MASTER_KEYBOARD);
          if (!reply) return;
          const rdv = asDataView(reply);
          reply[8] = 1; // mkDfltBtn
          reply[9] = 1; // numGroups
          rdv.setUint16(20, 660, true); // repeatDelay
          rdv.setUint16(22, 40, true); // repeatInterval
          rdv.setUint32(56, 1, true); // enabledCtrls (RepeatKeysMask)
          // perKeyRepeat[32] at offsets 60..91: keycodes 8..255 enabled
          reply[60] = 0x00;
          for (let i = 1; i < 32; i++) {
            reply[60 + i] = 0xff;
          }
          client.send?.(reply);
          return;
        }

        case X_KB_GET_MAP: {
          const minKc = s.keymap?.minKeycode ?? MIN_KEYCODE;
          const maxKc = s.keymap?.maxKeycode ?? MAX_KEYCODE;
          const full = body.length >= 4 ? dv.getUint16(2, true) : 0;
          const partial = body.length >= 6 ? dv.getUint16(4, true) : 0;
          const reqMask = full | partial;

          let firstType = 0;
          let nTypes = 0;
          let totalTypes = REQUIRED_KEY_TYPES.length;
          let firstKeySym = minKc;
          let nKeySyms = 0;
          let firstModMapKey = minKc;
          let nModMapKeys = 0;

          if (reqMask & XKB_KEY_TYPES_MASK) {
            if (full & XKB_KEY_TYPES_MASK) {
              firstType = 0;
              nTypes = REQUIRED_KEY_TYPES.length;
            } else {
              const reqFirst = body.length > 6 ? body[6]! : 0;
              const reqN =
                body.length > 7 ? body[7]! : REQUIRED_KEY_TYPES.length;
              firstType = Math.min(REQUIRED_KEY_TYPES.length - 1, reqFirst);
              nTypes = Math.max(
                0,
                Math.min(reqN, REQUIRED_KEY_TYPES.length - firstType),
              );
            }
          } else {
            totalTypes = 0;
          }

          if (reqMask & XKB_KEY_SYMS_MASK) {
            if (full & XKB_KEY_SYMS_MASK) {
              firstKeySym = minKc;
              nKeySyms = maxKc - minKc + 1;
            } else {
              const reqFirst = body.length > 8 ? body[8]! : minKc;
              const reqN = body.length > 9 ? body[9]! : 0;
              const clamped = clampKeyRange(reqFirst, reqN, minKc, maxKc);
              firstKeySym = clamped.first;
              nKeySyms = clamped.count;
            }
          }

          if (reqMask & XKB_MODIFIER_MAP_MASK) {
            if (full & XKB_MODIFIER_MAP_MASK) {
              firstModMapKey = minKc;
              nModMapKeys = maxKc - minKc + 1;
            } else {
              const reqFirst = body.length > 18 ? body[18]! : minKc;
              const reqN = body.length > 19 ? body[19]! : 0;
              const clamped = clampKeyRange(reqFirst, reqN, minKc, maxKc);
              firstModMapKey = clamped.first;
              nModMapKeys = clamped.count;
            }
          }

          const typesBytes = buildKeyTypesBytes(firstType, nTypes);
          const keySymsResult = buildKeySymsForRange(
            s.keymap,
            firstKeySym,
            nKeySyms,
          );
          const modMapResult = buildModMapBytes(
            s.keymap,
            firstModMapKey,
            nModMapKeys,
          );

          let present = 0;
          if (typesBytes.length > 0) present |= XKB_KEY_TYPES_MASK;
          if (nKeySyms > 0) present |= XKB_KEY_SYMS_MASK;
          if (nModMapKeys > 0) present |= XKB_MODIFIER_MAP_MASK;
          if (reqMask & XKB_VIRTUAL_MODS_MASK) present |= XKB_VIRTUAL_MODS_MASK;

          const payloadLen =
            typesBytes.length +
            keySymsResult.bytes.length +
            modMapResult.bytes.length;
          // xkbGetMapReply header is 40 bytes (2 extra words beyond 32B base reply)
          const reply = client.startReply?.(
            2 + payloadLen / 4,
            DEVICE_MASTER_KEYBOARD,
          );
          if (!reply) return;
          const rdv = asDataView(reply);
          reply[10] = minKc & 0xff;
          reply[11] = maxKc & 0xff;
          rdv.setUint16(12, present, true);
          reply[14] = firstType & 0xff;
          reply[15] = nTypes & 0xff;
          reply[16] = totalTypes & 0xff;
          reply[17] = firstKeySym & 0xff;
          rdv.setUint16(18, keySymsResult.totalSyms, true);
          reply[20] = nKeySyms & 0xff;
          reply[21] = minKc & 0xff; // firstKeyAct
          rdv.setUint16(22, 0, true); // totalActs
          reply[24] = 0; // nKeyActs
          reply[25] = minKc & 0xff; // firstKeyBehavior
          reply[26] = 0;
          reply[27] = 0;
          reply[28] = minKc & 0xff; // firstKeyExplicit
          reply[29] = 0;
          reply[30] = 0;
          reply[31] = firstModMapKey & 0xff;
          reply[32] = nModMapKeys & 0xff;
          reply[33] = modMapResult.totalModMapKeys & 0xff;
          reply[34] = minKc & 0xff; // firstVModMapKey
          reply[35] = 0;
          reply[36] = 0;
          rdv.setUint16(38, 0, true); // virtualMods

          let off = 40;
          reply.set(typesBytes, off);
          off += typesBytes.length;
          reply.set(keySymsResult.bytes, off);
          off += keySymsResult.bytes.length;
          reply.set(modMapResult.bytes, off);
          client.send?.(reply);
          return;
        }

        case X_KB_GET_COMPAT_MAP:
        case X_KB_GET_INDICATOR_MAP:
        case X_KB_GET_GEOMETRY:
        case X_KB_LIST_COMPONENTS:
        case X_KB_GET_DEVICE_INFO: {
          const reply = client.startReply?.(0, DEVICE_MASTER_KEYBOARD);
          if (!reply) return;
          client.send?.(reply);
          return;
        }

        case X_KB_GET_KBD_BY_NAME: {
          const minKc = s.keymap?.minKeycode ?? MIN_KEYCODE;
          const maxKc = s.keymap?.maxKeycode ?? MAX_KEYCODE;
          const reply = client.startReply?.(0, DEVICE_MASTER_KEYBOARD);
          if (!reply) return;
          reply[8] = minKc & 0xff;
          reply[9] = maxKc & 0xff;
          client.send?.(reply);
          return;
        }

        case X_KB_GET_INDICATOR_STATE: {
          const reply = client.startReply?.(0, DEVICE_MASTER_KEYBOARD);
          if (!reply) return;
          const rdv = asDataView(reply);
          rdv.setUint32(8, (lockedMods & 0x02) !== 0 ? 1 : 0, true);
          client.send?.(reply);
          return;
        }

        case X_KB_GET_NAMED_INDICATOR: {
          const indicator = body.length >= 12 ? dv.getUint32(8, true) : 0;
          const reply = client.startReply?.(0, DEVICE_MASTER_KEYBOARD);
          if (!reply) return;
          const rdv = asDataView(reply);
          rdv.setUint32(8, indicator >>> 0, true);
          reply[12] = 0; // found = false
          reply[28] = 1; // supported = true
          client.send?.(reply);
          return;
        }

        case X_KB_GET_NAMES: {
          const minKc = s.keymap?.minKeycode ?? MIN_KEYCODE;
          const maxKc = s.keymap?.maxKeycode ?? MAX_KEYCODE;
          const reply = client.startReply?.(0, DEVICE_MASTER_KEYBOARD);
          if (!reply) return;
          const rdv = asDataView(reply);
          rdv.setUint32(8, 0, true); // which = 0
          reply[12] = minKc & 0xff;
          reply[13] = maxKc & 0xff;
          reply[14] = REQUIRED_KEY_TYPES.length;
          client.send?.(reply);
          return;
        }

        case X_KB_PER_CLIENT_FLAGS: {
          const change = body.length >= 8 ? dv.getUint32(4, true) : 0;
          const value = body.length >= 12 ? dv.getUint32(8, true) : 0;
          let flags = perClientFlags.get(client) ?? 0;
          const maskedChange = change & XKB_PCF_ALL_FLAGS_MASK;
          flags =
            ((flags & ~maskedChange) | (value & maskedChange)) &
            XKB_PCF_ALL_FLAGS_MASK;
          perClientFlags.set(client, flags);
          const reply = client.startReply?.(0, DEVICE_MASTER_KEYBOARD);
          if (!reply) return;
          const rdv = asDataView(reply);
          rdv.setUint32(8, XKB_PCF_ALL_FLAGS_MASK, true);
          rdv.setUint32(12, flags >>> 0, true);
          client.send?.(reply);
          return;
        }

        case X_KB_SET_CONTROLS:
        case X_KB_SET_MAP:
        case X_KB_SET_COMPAT_MAP:
        case X_KB_SET_INDICATOR_MAP:
        case X_KB_SET_NAMED_INDICATOR:
        case X_KB_SET_NAMES:
        case X_KB_SET_GEOMETRY:
        case X_KB_SET_DEVICE_INFO:
          return;

        default:
          client.sendError?.(
            CORE_ERROR_IMPLEMENTATION,
            0,
            xkbMeta.majorOpcode,
            minor,
          );
      }
    },
  });

  // Notify XKB clients when core ChangeKeyboardMapping (100) or SetModifierMapping (118) updates the keymap.
  if (Array.isArray(xkbServer.handlers)) {
    const notifyMapSubscribers = (opts: {
      changed: number;
      firstKeySym: number;
      nKeySyms: number;
      firstModMapKey: number;
      nModMapKeys: number;
    }) => {
      if (selectedMasks.size === 0) return;
      const minKc = xkbServer.keymap?.minKeycode ?? MIN_KEYCODE;
      const maxKc = xkbServer.keymap?.maxKeycode ?? MAX_KEYCODE;
      const time = (xkbServer.now?.() ?? 0) >>> 0;
      const pkt = buildXkbMapNotifyEvent({
        firstEvent: xkbMeta.firstEvent,
        time,
        minKeyCode: minKc,
        maxKeyCode: maxKc,
        ...opts,
      });
      for (const [c, mask] of selectedMasks) {
        if (c.alive && c.ready && (mask & XKB_MAP_NOTIFY_MASK) !== 0) {
          c.sendEvent?.(pkt);
        }
      }
    };

    if (typeof xkbServer.handlers[100] === "function") {
      const origChangeKeyboardMapping = xkbServer.handlers[100];
      xkbServer.handlers[100] = (client: any, detail: number, body: any) => {
        origChangeKeyboardMapping(client, detail, body);
        const firstKeySym = body?.[0] ?? MIN_KEYCODE;
        notifyMapSubscribers({
          changed: XKB_KEY_SYMS_MASK,
          firstKeySym,
          nKeySyms: detail,
          firstModMapKey: 0,
          nModMapKeys: 0,
        });
      };
    }

    if (typeof xkbServer.handlers[118] === "function") {
      const origSetModifierMapping = xkbServer.handlers[118];
      xkbServer.handlers[118] = (client: any, detail: number, body: any) => {
        origSetModifierMapping(client, detail, body);
        const minKc = xkbServer.keymap?.minKeycode ?? MIN_KEYCODE;
        const maxKc = xkbServer.keymap?.maxKeycode ?? MAX_KEYCODE;
        notifyMapSubscribers({
          changed: XKB_MODIFIER_MAP_MASK,
          firstKeySym: 0,
          nKeySyms: 0,
          firstModMapKey: minKc,
          nModMapKeys: maxKc - minKc + 1,
        });
      };
    }
  }
}
