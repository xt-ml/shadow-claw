// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 ShadowClaw contributors

import domkeys from "x11/browser/domkeys";
import {
  SHIFT_LEFT_KEYSYM,
  parseKeyComboSpec,
  textToKeysymSequence,
} from "./x11-key-spec.js";
import {
  installX11CursorPatch,
  resolveEffectiveWindowCursorId,
  resolveX11CursorCss,
  type X11CursorCacheEntry,
} from "./x11-cursor.js";
import { installX11FastPathPatch } from "./x11-fast-path-patch.js";

const { keyboardEventToKeysym } = domkeys as {
  keyboardEventToKeysym: (ev: KeyboardEvent) => number;
};

const EXPOSURE_MASK = 1 << 15;
const KEYMAP_STATE_MASK = 1 << 14;
const FOCUS_CHANGE_MASK = 1 << 21;
const PROPERTY_CHANGE_MASK = 1 << 22;
const NOTIFY_ANCESTOR = 0;
const NOTIFY_VIRTUAL = 1;
const NOTIFY_INFERIOR = 2;
const NOTIFY_NONLINEAR = 3;
const NOTIFY_NONLINEAR_VIRTUAL = 4;
const NOTIFY_POINTER = 5;
const NOTIFY_POINTER_ROOT = 6;
const ATOM_ATOM = 4;
const ATOM_WINDOW = 33;
const CW_X = 0x0001;
const CW_Y = 0x0002;
const CW_WIDTH = 0x0004;
const CW_HEIGHT = 0x0008;
const CW_SIBLING = 0x0020;
const CW_STACK_MODE = 0x0040;
const INPUT_ONLY_CLASS = 2;
const patchedMapServers = new WeakSet<object>();
const patchedConfigureServers = new WeakSet<object>();
const patchedFocusServers = new WeakSet<object>();

export type X11PopupRole = "menu" | "listbox" | "tooltip" | "region";

export const MIN_X11_WINDOW_WIDTH = 160;
export const MIN_X11_WINDOW_HEIGHT = 100;

function makeX11BodyBuffer(bytes: Uint8Array): Uint8Array & {
  readUInt32LE: (offset: number) => number;
  readUInt16LE: (offset: number) => number;
  readInt16LE: (offset: number) => number;
  readUInt8: (offset: number) => number;
  readInt8: (offset: number) => number;
} {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const body = bytes as Uint8Array & {
    readUInt32LE: (offset: number) => number;
    readUInt16LE: (offset: number) => number;
    readInt16LE: (offset: number) => number;
    readUInt8: (offset: number) => number;
    readInt8: (offset: number) => number;
  };
  body.readUInt32LE = (offset: number) => dv.getUint32(offset, true);
  body.readUInt16LE = (offset: number) => dv.getUint16(offset, true);
  body.readInt16LE = (offset: number) => dv.getInt16(offset, true);
  body.readUInt8 = (offset: number) => dv.getUint8(offset);
  body.readInt8 = (offset: number) => dv.getInt8(offset);
  return body;
}

export interface X11WindowProperty {
  type: number;
  format: number;
  data: Uint8Array;
}

export interface X11ClientLike {
  alive?: boolean;
  ready?: boolean;
  sendEvent?(buf: Uint8Array): void;
  destroy?(): void;
}

export interface X11WindowLike {
  id: number;
  type?: string;
  class?: number;
  x: number;
  y: number;
  width: number;
  height: number;
  borderWidth?: number;
  borderPixel?: number;
  backgroundPixel?: number;
  bitGravity?: number;
  overrideRedirect?: boolean;
  mapped: boolean;
  cursor?: number;
  raster?: {
    width: number;
    height: number;
    data: Uint32Array;
  };
  parent?: X11WindowLike | null;
  children?: X11WindowLike[];
  properties?: Map<number, X11WindowProperty>;
  eventMasks?: Map<X11ClientLike, number>;
  owner?: X11ClientLike;
  isViewable?: () => boolean;
  absX?: () => number;
  absY?: () => number;
}

export interface X11SelectionOwnerRecord {
  wid: number;
  client: X11ClientLike;
  time: number;
}

export interface XServerLike {
  width: number;
  height: number;
  root: X11WindowLike;
  atomsByName?: Map<string, number>;
  atomsById?: Map<number, string>;
  nextAtomId?: number;
  resources?: Map<number, unknown>;
  selections?: Map<number, X11SelectionOwnerRecord>;
  clients?: Set<X11ClientLike>;
  pressedKeys?: Uint8Array;
  focus?: { wid: number; revertTo: number };
  grabs?: {
    pointer?: { cursor?: number } | null;
    keyboard?: unknown;
  };
  allocResourceBase?: () => number;
  keymap?: {
    minKeycode?: number;
    maxKeycode?: number;
    keysymsPerKeycode?: number;
    syms?: number[][];
    keycodeForKeysym?: (keysym: number) => number;
  };
  handlers?: Array<
    ((client: any, detail: number, body: any) => void) | undefined
  >;
  now?: () => number;
  on(event: string, listener: (...args: any[]) => void): void;
  off?(event: string, listener: (...args: any[]) => void): void;
  removeListener?(event: string, listener: (...args: any[]) => void): void;
  emit?(event: string, ...args: any[]): void;
  pointerWindow?: () => X11WindowLike | undefined;
  getWindow?(wid: number): X11WindowLike;
  damageWindow?(win: X11WindowLike): void;
  injectPointerMove(x: number, y: number): void;
  injectButton(button: number, isPress: boolean): void;
  injectKey(keycode: number, isPress: boolean): void;
}

export interface X11DamageRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface X11WindowInfo {
  id: number;
  title: string;
  x: number;
  y: number;
  width: number;
  height: number;
  overrideRedirect: boolean;
  isPopup: boolean;
  popupRole?: X11PopupRole;
}

export interface RootlessX11PresenterCallbacks {
  onWindowOpen: (info: X11WindowInfo) => void;
  onWindowUpdate: (info: X11WindowInfo) => void;
  onWindowClose: (windowId: number) => void;
  getCanvasContext: (windowId: number) => CanvasRenderingContext2D | null;
  onCursorChange?: (windowId: number, cssCursor: string) => void;
}

interface TrackedWindow {
  info: X11WindowInfo;
  imageData: ImageData | null;
  imageData32: Uint32Array | null;
  dirtyRect: X11DamageRect | null;
  fullDirty: boolean;
}

const IS_LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;

function isValidDamageRect(rect: unknown): rect is X11DamageRect {
  if (!rect || typeof rect !== "object") {
    return false;
  }
  const r = rect as X11DamageRect;
  return (
    Number.isFinite(r.x) &&
    Number.isFinite(r.y) &&
    Number.isFinite(r.width) &&
    Number.isFinite(r.height) &&
    r.width > 0 &&
    r.height > 0
  );
}

function intersectRect(
  a: X11DamageRect,
  b: X11DamageRect,
): X11DamageRect | null {
  const x0 = Math.max(a.x, b.x);
  const y0 = Math.max(a.y, b.y);
  const x1 = Math.min(a.x + a.width, b.x + b.width);
  const y1 = Math.min(a.y + a.height, b.y + b.height);
  if (x1 <= x0 || y1 <= y0) {
    return null;
  }
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

function unionRect(a: X11DamageRect | null, b: X11DamageRect): X11DamageRect {
  if (!a) {
    return { x: b.x, y: b.y, width: b.width, height: b.height };
  }
  const x0 = Math.min(a.x, b.x);
  const y0 = Math.min(a.y, b.y);
  const x1 = Math.max(a.x + a.width, b.x + b.width);
  const y1 = Math.max(a.y + a.height, b.y + b.height);
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

function buildExposePacket(
  wid: number,
  x: number,
  y: number,
  width: number,
  height: number,
): Uint8Array {
  const buf = new Uint8Array(32);
  const dv = new DataView(buf.buffer);
  buf[0] = 12; // Expose
  dv.setUint32(4, wid >>> 0, true);
  dv.setUint16(8, x & 0xffff, true);
  dv.setUint16(10, y & 0xffff, true);
  dv.setUint16(12, width & 0xffff, true);
  dv.setUint16(14, height & 0xffff, true);
  dv.setUint16(16, 0, true); // count
  return buf;
}

function sendFullWindowExpose(win: X11WindowLike): void {
  if (!win.eventMasks) {
    return;
  }
  const packet = buildExposePacket(win.id, 0, 0, win.width, win.height);
  for (const [client, mask] of win.eventMasks) {
    if ((mask & EXPOSURE_MASK) !== 0) {
      client.sendEvent?.(packet);
    }
  }
}

function exposeMappedDescendants(win: X11WindowLike): void {
  for (const child of win.children ?? []) {
    if (!child.mapped) {
      continue;
    }
    const viewable =
      typeof child.isViewable === "function" ? child.isViewable() : true;
    if (!viewable) {
      continue;
    }
    sendFullWindowExpose(child);
    exposeMappedDescendants(child);
  }
}

function readBodyUint32LE(body: any, offset = 0): number | undefined {
  if (!body || body.byteLength < offset + 4) {
    return undefined;
  }
  if (typeof body.readUInt32LE === "function") {
    return body.readUInt32LE(offset);
  }
  return new DataView(body.buffer, body.byteOffset, body.byteLength).getUint32(
    offset,
    true,
  );
}

function internServerAtom(
  server: XServerLike,
  name: string,
): number | undefined {
  if (!server.atomsByName) {
    return undefined;
  }
  const existing = server.atomsByName.get(name);
  if (existing !== undefined) {
    return existing;
  }
  if (typeof server.nextAtomId !== "number") {
    return undefined;
  }
  const id = server.nextAtomId++;
  server.atomsByName.set(name, id);
  server.atomsById?.set(id, name);
  return id;
}

function buildFocusPacket(
  type: 9 | 10,
  detail: number,
  wid: number,
  mode = 0,
): Uint8Array {
  const buf = new Uint8Array(32);
  const dv = new DataView(buf.buffer);
  buf[0] = type;
  buf[1] = detail & 0xff;
  dv.setUint32(4, wid >>> 0, true);
  buf[8] = mode & 0xff;
  return buf;
}

function buildKeymapNotifyPacket(pressedKeys?: Uint8Array): Uint8Array {
  const buf = new Uint8Array(32);
  buf[0] = 11;
  if (pressedKeys) {
    const count = Math.min(31, Math.max(0, pressedKeys.length - 1));
    for (let i = 1; i <= count; i++) {
      buf[i] = pressedKeys[i]!;
    }
  }
  return buf;
}

function buildPropertyNotifyPacket(
  wid: number,
  atom: number,
  time: number,
  state = 0,
): Uint8Array {
  const buf = new Uint8Array(32);
  const dv = new DataView(buf.buffer);
  buf[0] = 28;
  dv.setUint32(4, wid >>> 0, true);
  dv.setUint32(8, atom >>> 0, true);
  dv.setUint32(12, time >>> 0, true);
  buf[16] = state & 0xff;
  return buf;
}

function deliverPropertyNotify(
  win: X11WindowLike,
  atom: number,
  server: XServerLike,
  state = 0,
): void {
  if (!win.eventMasks) {
    return;
  }
  const pkt = buildPropertyNotifyPacket(
    win.id,
    atom,
    (server.now?.() ?? 0) >>> 0,
    state,
  );
  for (const [client, mask] of win.eventMasks) {
    if ((mask & PROPERTY_CHANGE_MASK) !== 0) {
      client.sendEvent?.(pkt);
    }
  }
}

function readAtomListProperty(win: X11WindowLike, atom: number): number[] {
  const prop = win.properties?.get(atom);
  if (!prop || prop.format !== 32 || prop.data.byteLength < 4) {
    return [];
  }
  const dv = new DataView(
    prop.data.buffer,
    prop.data.byteOffset,
    prop.data.byteLength,
  );
  const out: number[] = [];
  for (let off = 0; off + 4 <= prop.data.byteLength; off += 4) {
    out.push(dv.getUint32(off, true));
  }
  return out;
}

function writeAtomListProperty(
  server: XServerLike,
  win: X11WindowLike,
  propAtom: number,
  typeAtom: number,
  atoms: readonly number[],
): void {
  const rawBytes = new Uint8Array(atoms.length * 4);
  const rawDv = new DataView(rawBytes.buffer);
  for (let i = 0; i < atoms.length; i++) {
    rawDv.setUint32(i * 4, atoms[i]! >>> 0, true);
  }

  const changeProp = server.handlers?.[18];
  if (typeof changeProp === "function") {
    const body = new Uint8Array(20 + rawBytes.byteLength);
    const dv = new DataView(body.buffer);
    dv.setUint32(0, win.id >>> 0, true);
    dv.setUint32(4, propAtom >>> 0, true);
    dv.setUint32(8, typeAtom >>> 0, true);
    body[12] = 32;
    dv.setUint32(16, atoms.length >>> 0, true);
    body.set(rawBytes, 20);
    changeProp(null, 0, makeX11BodyBuffer(body));
    return;
  }

  if (!win.properties) {
    win.properties = new Map();
  }
  win.properties.set(propAtom, { type: typeAtom, format: 32, data: rawBytes });
  deliverPropertyNotify(win, propAtom, server, 0);
}

function writeUtf8Property(
  server: XServerLike,
  win: X11WindowLike,
  propAtom: number,
  typeAtom: number,
  value: string,
): void {
  const rawBytes = new TextEncoder().encode(value);
  const changeProp = server.handlers?.[18];
  if (typeof changeProp === "function") {
    const body = new Uint8Array(20 + rawBytes.byteLength);
    const dv = new DataView(body.buffer);
    dv.setUint32(0, win.id >>> 0, true);
    dv.setUint32(4, propAtom >>> 0, true);
    dv.setUint32(8, typeAtom >>> 0, true);
    body[12] = 8;
    dv.setUint32(16, rawBytes.byteLength >>> 0, true);
    body.set(rawBytes, 20);
    changeProp(null, 0, makeX11BodyBuffer(body));
    return;
  }

  if (!win.properties) {
    win.properties = new Map();
  }
  win.properties.set(propAtom, { type: typeAtom, format: 8, data: rawBytes });
  deliverPropertyNotify(win, propAtom, server, 0);
}

function allocateSupportingWmCheckWindow(
  server: XServerLike,
): X11WindowLike | null {
  if (!server.resources) {
    return null;
  }
  let wid = 0x00100001;
  while (server.resources.has(wid) && wid < 0x001fffff) {
    wid++;
  }
  if (server.resources.has(wid)) {
    return null;
  }
  const win: X11WindowLike = {
    id: wid,
    type: "window",
    x: -1,
    y: -1,
    width: 1,
    height: 1,
    borderWidth: 0,
    overrideRedirect: true,
    mapped: false,
    parent: server.root,
    children: [],
    properties: new Map(),
    eventMasks: new Map(),
    isViewable: () => false,
  };
  server.resources.set(wid, win);
  return win;
}

function ensureEwmhSupported(server: XServerLike): void {
  if (!server.root?.properties || !server.atomsByName) {
    return;
  }
  const netSupported = internServerAtom(server, "_NET_SUPPORTED");
  const netSupportingWmCheck = internServerAtom(
    server,
    "_NET_SUPPORTING_WM_CHECK",
  );
  const netWmName = internServerAtom(server, "_NET_WM_NAME");
  const utf8String = internServerAtom(server, "UTF8_STRING");
  const netActive = internServerAtom(server, "_NET_ACTIVE_WINDOW");
  const netWmState = internServerAtom(server, "_NET_WM_STATE");
  const netWmStateFocused = internServerAtom(server, "_NET_WM_STATE_FOCUSED");
  if (
    netSupported === undefined ||
    netSupportingWmCheck === undefined ||
    netWmName === undefined ||
    utf8String === undefined ||
    netActive === undefined ||
    netWmState === undefined ||
    netWmStateFocused === undefined
  ) {
    return;
  }

  const existingCheck = readAtomListProperty(server.root, netSupportingWmCheck);
  if (existingCheck.length === 0) {
    const wmCheckWin = allocateSupportingWmCheckWindow(server);
    if (wmCheckWin) {
      writeAtomListProperty(
        server,
        server.root,
        netSupportingWmCheck,
        ATOM_WINDOW,
        [wmCheckWin.id],
      );
      writeAtomListProperty(
        server,
        wmCheckWin,
        netSupportingWmCheck,
        ATOM_WINDOW,
        [wmCheckWin.id],
      );
      writeUtf8Property(
        server,
        wmCheckWin,
        netWmName,
        utf8String,
        "ShadowClaw",
      );
    }
  }

  const existing = readAtomListProperty(server.root, netSupported);
  const needed = [
    netSupportingWmCheck,
    netActive,
    netWmState,
    netWmStateFocused,
  ];
  const next = [...existing];
  let changed = false;
  for (const atom of needed) {
    if (!next.includes(atom)) {
      next.push(atom);
      changed = true;
    }
  }
  if (changed) {
    writeAtomListProperty(server, server.root, netSupported, ATOM_ATOM, next);
  }
}

function lookupWindowSafe(
  server: XServerLike,
  wid: number,
): X11WindowLike | undefined {
  const fromRes = server.resources?.get(wid) as X11WindowLike | undefined;
  if (fromRes && fromRes.type === "window") {
    return fromRes;
  }
  if (server.resources) {
    return undefined;
  }
  try {
    return server.getWindow?.(wid);
  } catch {
    return undefined;
  }
}

function resolveTopLevelWindow(
  server: XServerLike,
  win: X11WindowLike | undefined,
): X11WindowLike | undefined {
  if (!win) {
    return undefined;
  }
  for (let cur: X11WindowLike | null | undefined = win; cur; cur = cur.parent) {
    if (cur.parent === server.root) {
      return cur;
    }
  }
  return win;
}

function syncEwmhFocusProperties(
  server: XServerLike,
  prevWid: number,
  nextWid: number,
): void {
  if (!server.root?.properties || !server.atomsByName) {
    return;
  }
  const netActive = internServerAtom(server, "_NET_ACTIVE_WINDOW");
  const netWmState = internServerAtom(server, "_NET_WM_STATE");
  const netWmStateFocused = internServerAtom(server, "_NET_WM_STATE_FOCUSED");
  if (
    netActive === undefined ||
    netWmState === undefined ||
    netWmStateFocused === undefined
  ) {
    return;
  }

  const prevWin =
    prevWid > 1
      ? resolveTopLevelWindow(server, lookupWindowSafe(server, prevWid))
      : undefined;
  const nextWin =
    nextWid > 1
      ? resolveTopLevelWindow(server, lookupWindowSafe(server, nextWid))
      : undefined;
  const prevTopWid = prevWin?.id ?? (prevWid > 1 ? prevWid : 0);
  const nextTopWid = nextWin?.id ?? (nextWid > 1 ? nextWid : 0);

  writeAtomListProperty(server, server.root, netActive, ATOM_WINDOW, [
    nextTopWid,
  ]);

  if (prevWin && prevTopWid > 1 && prevTopWid !== nextTopWid) {
    const stateAtoms = readAtomListProperty(prevWin, netWmState);
    if (stateAtoms.includes(netWmStateFocused)) {
      writeAtomListProperty(
        server,
        prevWin,
        netWmState,
        ATOM_ATOM,
        stateAtoms.filter((a) => a !== netWmStateFocused),
      );
    }
  }

  if (nextWin && nextTopWid > 1) {
    const stateAtoms = readAtomListProperty(nextWin, netWmState);
    if (!stateAtoms.includes(netWmStateFocused)) {
      writeAtomListProperty(server, nextWin, netWmState, ATOM_ATOM, [
        ...stateAtoms,
        netWmStateFocused,
      ]);
    }
  }
}

function windowIsSelfOrDescendant(
  win: X11WindowLike,
  ancestor: X11WindowLike,
): boolean {
  for (let cur: X11WindowLike | null | undefined = win; cur; cur = cur.parent) {
    if (cur === ancestor) {
      return true;
    }
  }
  return false;
}

function revertFocusToPointerRootIfNeeded(
  server: XServerLike,
  unmappedWin: X11WindowLike,
): void {
  const focusedWid = server.focus?.wid ?? 1;
  if (focusedWid <= 1 || typeof server.handlers?.[42] !== "function") {
    return;
  }
  const fw = lookupWindowSafe(server, focusedWid);
  if (!fw || !windowIsSelfOrDescendant(fw, unmappedWin)) {
    return;
  }
  const buf = new Uint8Array(8);
  const dv = new DataView(buf.buffer);
  dv.setUint32(0, 1, true); // PointerRoot
  dv.setUint32(4, 0, true); // CurrentTime
  server.handlers[42](null, 1, makeX11BodyBuffer(buf));
}

/**
 * Coordinates X11 focus transitions and EWMH active/focused window state:
 * - Mirrors SetInputFocus transitions to _NET_ACTIVE_WINDOW & _NET_WM_STATE_FOCUSED.
 * - Reverts focus to PointerRoot when a focused window (or its ancestor) unmaps.
 * - Delivers NotifyNonlinear FocusIn + KeymapNotify when FocusChangeMask is newly
 *   selected on an already-focused mapped window.
 */
function deliverCoreFocusEvent(
  server: XServerLike,
  win: X11WindowLike,
  type: 9 | 10,
  detail: number,
): void {
  if (!win.eventMasks) {
    return;
  }
  const focusPkt = buildFocusPacket(type, detail, win.id, 0);
  for (const [c, mask] of win.eventMasks) {
    if ((mask & FOCUS_CHANGE_MASK) !== 0) {
      c.sendEvent?.(focusPkt);
    }
  }
  if (type === 9) {
    const keymapPkt = buildKeymapNotifyPacket(server.pressedKeys);
    for (const [c, mask] of win.eventMasks) {
      if ((mask & KEYMAP_STATE_MASK) !== 0) {
        c.sendEvent?.(keymapPkt);
      }
    }
  }
}

function commonFocusAncestor(
  a: X11WindowLike,
  b: X11WindowLike,
): X11WindowLike | null {
  const seen = new Set<X11WindowLike>();
  for (let w: X11WindowLike | null | undefined = a; w; w = w.parent) {
    seen.add(w);
  }
  for (let w: X11WindowLike | null | undefined = b; w; w = w.parent) {
    if (seen.has(w)) {
      return w;
    }
  }
  return null;
}

function windowsBetween(
  win: X11WindowLike,
  ancestor: X11WindowLike | null,
): X11WindowLike[] {
  const out: X11WindowLike[] = [];
  for (let w = win.parent; w && w !== ancestor; w = w.parent) {
    out.push(w);
  }
  return out;
}

function emitHierarchyFocusTransition(
  server: XServerLike,
  prevWid: number,
  nextWid: number,
): void {
  if (prevWid === nextWid) {
    return;
  }
  const ow = prevWid > 1 ? lookupWindowSafe(server, prevWid) : undefined;
  const nw = nextWid > 1 ? lookupWindowSafe(server, nextWid) : undefined;
  const pointerWin = server.pointerWindow?.();

  if (ow && nw) {
    if (windowIsSelfOrDescendant(nw, ow)) {
      deliverCoreFocusEvent(server, ow, 10, NOTIFY_INFERIOR);
      for (const w of windowsBetween(nw, ow).reverse()) {
        deliverCoreFocusEvent(server, w, 9, NOTIFY_VIRTUAL);
      }
      deliverCoreFocusEvent(server, nw, 9, NOTIFY_ANCESTOR);
      return;
    }
    if (windowIsSelfOrDescendant(ow, nw)) {
      deliverCoreFocusEvent(server, ow, 10, NOTIFY_ANCESTOR);
      for (const w of windowsBetween(ow, nw)) {
        deliverCoreFocusEvent(server, w, 10, NOTIFY_VIRTUAL);
      }
      deliverCoreFocusEvent(server, nw, 9, NOTIFY_INFERIOR);
      return;
    }
    const common = commonFocusAncestor(ow, nw);
    deliverCoreFocusEvent(server, ow, 10, NOTIFY_NONLINEAR);
    for (const w of windowsBetween(ow, common)) {
      deliverCoreFocusEvent(server, w, 10, NOTIFY_NONLINEAR_VIRTUAL);
    }
    for (const w of windowsBetween(nw, common).reverse()) {
      deliverCoreFocusEvent(server, w, 9, NOTIFY_NONLINEAR_VIRTUAL);
    }
    deliverCoreFocusEvent(server, nw, 9, NOTIFY_NONLINEAR);
    return;
  }

  if (ow) {
    deliverCoreFocusEvent(server, ow, 10, NOTIFY_NONLINEAR);
    for (const w of windowsBetween(ow, null)) {
      deliverCoreFocusEvent(server, w, 10, NOTIFY_NONLINEAR_VIRTUAL);
    }
    if (nextWid === 1 && server.root) {
      deliverCoreFocusEvent(server, server.root, 9, NOTIFY_POINTER_ROOT);
      if (pointerWin && pointerWin !== server.root) {
        for (const w of windowsBetween(pointerWin, server.root).reverse()) {
          deliverCoreFocusEvent(server, w, 9, NOTIFY_POINTER);
        }
        deliverCoreFocusEvent(server, pointerWin, 9, NOTIFY_POINTER);
      }
    }
    return;
  }

  if (nw) {
    if (prevWid === 1 && server.root) {
      if (pointerWin && pointerWin !== server.root) {
        deliverCoreFocusEvent(server, pointerWin, 10, NOTIFY_POINTER);
        for (const w of windowsBetween(pointerWin, server.root)) {
          deliverCoreFocusEvent(server, w, 10, NOTIFY_POINTER);
        }
      }
      deliverCoreFocusEvent(server, server.root, 10, NOTIFY_POINTER_ROOT);
    }
    for (const w of windowsBetween(nw, null).reverse()) {
      deliverCoreFocusEvent(server, w, 9, NOTIFY_NONLINEAR_VIRTUAL);
    }
    deliverCoreFocusEvent(server, nw, 9, NOTIFY_NONLINEAR);
  }
}

function installFocusAndEwmhPatch(server: XServerLike): void {
  if (patchedFocusServers.has(server) || !Array.isArray(server.handlers)) {
    return;
  }
  patchedFocusServers.add(server);
  ensureEwmhSupported(server);

  if (typeof server.now === "function") {
    const getMs = () =>
      typeof performance !== "undefined" &&
      typeof performance.now === "function"
        ? performance.now()
        : Date.now();
    const startMs = getMs();
    let lastTs = 0x1000;
    server.now = () => {
      const elapsed = Math.max(0, Math.floor(getMs() - startMs));
      const candidate = (0x1000 + elapsed) >>> 0;
      lastTs = candidate > lastTs ? candidate : (lastTs + 1) >>> 0;
      if (lastTs === 0) {
        lastTs = 1;
      }
      return lastTs;
    };
  }

  if (typeof server.handlers[42] === "function") {
    const origSetInputFocus = server.handlers[42];
    server.handlers[42] = (client: any, detail: number, body: any) => {
      const prevWid = server.focus?.wid ?? 1;
      // Suppress node-x11's flat detail=0 FocusIn/FocusOut/KeymapNotify packets so we
      // can emit X11-spec hierarchy details (NotifyInferior/NotifyVirtual/etc.) cleanly.
      const savedSendEvents: Array<
        [X11ClientLike, X11ClientLike["sendEvent"]]
      > = [];
      for (const c of server.clients ?? []) {
        if (typeof c.sendEvent === "function") {
          const prevSend = c.sendEvent;
          savedSendEvents.push([c, prevSend]);
          c.sendEvent = (buf: Uint8Array) => {
            const type = buf && buf.length > 0 ? buf[0]! & 0x7f : 0;
            if (type === 9 || type === 10 || type === 11) {
              return;
            }
            prevSend.call(c, buf);
          };
        }
      }
      try {
        origSetInputFocus(client, detail, body);
      } finally {
        for (const [c, prevSend] of savedSendEvents) {
          c.sendEvent = prevSend;
        }
      }
      const nextWid = server.focus?.wid ?? 1;
      if (prevWid !== nextWid) {
        emitHierarchyFocusTransition(server, prevWid, nextWid);
      }
      if (prevWid !== nextWid || nextWid > 1) {
        syncEwmhFocusProperties(server, prevWid, nextWid);
      }
    };
  }

  if (typeof server.handlers[10] === "function") {
    const origUnmapWindow = server.handlers[10];
    server.handlers[10] = (client: any, detail: number, body: any) => {
      const wid = readBodyUint32LE(body, 0);
      const win = wid !== undefined ? lookupWindowSafe(server, wid) : undefined;
      origUnmapWindow(client, detail, body);
      if (win) {
        revertFocusToPointerRootIfNeeded(server, win);
      }
    };
  }

  if (typeof server.handlers[11] === "function") {
    const origUnmapSubwindows = server.handlers[11];
    server.handlers[11] = (client: any, detail: number, body: any) => {
      const wid = readBodyUint32LE(body, 0);
      const parentWin =
        wid !== undefined ? lookupWindowSafe(server, wid) : undefined;
      origUnmapSubwindows(client, detail, body);
      const focusedWid = server.focus?.wid ?? 1;
      if (parentWin && focusedWid > 1) {
        const fw = lookupWindowSafe(server, focusedWid);
        if (fw && fw !== parentWin && windowIsSelfOrDescendant(fw, parentWin)) {
          revertFocusToPointerRootIfNeeded(server, fw);
        }
      }
    };
  }

  if (typeof server.handlers[2] === "function") {
    const origChangeWindowAttributes = server.handlers[2];
    server.handlers[2] = (client: any, detail: number, body: any) => {
      const wid = readBodyUint32LE(body, 0);
      const win = wid !== undefined ? lookupWindowSafe(server, wid) : undefined;
      const prevMask = (client && win?.eventMasks?.get(client)) || 0;
      origChangeWindowAttributes(client, detail, body);
      const nextMask = (client && win?.eventMasks?.get(client)) || 0;
      if (
        client &&
        win &&
        win.mapped &&
        (win.isViewable?.() ?? true) &&
        server.focus?.wid === win.id &&
        (prevMask & FOCUS_CHANGE_MASK) === 0 &&
        (nextMask & FOCUS_CHANGE_MASK) !== 0
      ) {
        client.sendEvent?.(buildFocusPacket(9, NOTIFY_NONLINEAR, win.id, 0));
        if ((nextMask & KEYMAP_STATE_MASK) !== 0) {
          client.sendEvent?.(buildKeymapNotifyPacket(server.pressedKeys));
        }
      }
    };
  }
}

/**
 * Ensures resizing a ForgetGravity (bitGravity === 0) window clears stale
 * pixels to backgroundPixel and emits a full-window Expose (on both grow and
 * shrink), matching X11 Core Protocol semantics so widgets such as Xaw/xcalc
 * do not smudge repainted text across border-drag or maximize resizes.
 */
function installForgetGravityResizePatch(server: XServerLike): void {
  if (
    patchedConfigureServers.has(server) ||
    !Array.isArray(server.handlers) ||
    typeof server.handlers[12] !== "function"
  ) {
    return;
  }
  patchedConfigureServers.add(server);
  const origConfigureWindow = server.handlers[12];
  server.handlers[12] = (client: any, detail: number, body: any) => {
    let win: X11WindowLike | undefined;
    let prevW: number | undefined;
    let prevH: number | undefined;
    try {
      const wid = readBodyUint32LE(body, 0);
      win =
        wid !== undefined
          ? (server.getWindow?.(wid) ??
            (server.resources?.get(wid) as X11WindowLike | undefined))
          : undefined;
      prevW = win?.width;
      prevH = win?.height;
    } catch {
      /* ignore lookup errors before ConfigureWindow validates the packet */
    }

    origConfigureWindow(client, detail, body);

    if (
      win &&
      (win.width !== prevW || win.height !== prevH) &&
      (win.bitGravity ?? 0) === 0
    ) {
      if (win.raster?.data) {
        win.raster.data.fill(win.backgroundPixel ?? 0);
      }
      if (win.mapped && (win.isViewable?.() ?? true)) {
        sendFullWindowExpose(win);
      }
      server.damageWindow?.(win);
    }
  };
}

/**
 * Ensures mapping a top-level window sends Expose events to already-mapped
 * child windows (e.g. xeyes calls MapSubwindows before MapWindow).
 */
function installDescendantExposePatch(server: XServerLike): void {
  if (
    patchedMapServers.has(server) ||
    !Array.isArray(server.handlers) ||
    typeof server.handlers[8] !== "function"
  ) {
    return;
  }
  patchedMapServers.add(server);
  const origMapWindow = server.handlers[8];
  server.handlers[8] = (client: any, detail: number, body: any) => {
    origMapWindow(client, detail, body);
    try {
      const wid = readBodyUint32LE(body, 0);
      const win =
        wid !== undefined
          ? (server.getWindow?.(wid) ??
            (server.resources?.get(wid) as X11WindowLike | undefined))
          : undefined;
      if (win?.mapped && (win.isViewable?.() ?? true)) {
        exposeMappedDescendants(win);
        if (server.focus?.wid === win.id && win.eventMasks) {
          for (const [c, mask] of win.eventMasks) {
            if ((mask & FOCUS_CHANGE_MASK) !== 0) {
              c.sendEvent?.(buildFocusPacket(9, NOTIFY_NONLINEAR, win.id, 0));
              if ((mask & KEYMAP_STATE_MASK) !== 0) {
                c.sendEvent?.(buildKeymapNotifyPacket(server.pressedKeys));
              }
            }
          }
        }
      }
    } catch {
      /* ignore lookup errors */
    }
  };
}

function decodePropertyText(
  prop: X11WindowProperty,
  atomsById?: Map<number, string>,
): string {
  const typeName = atomsById?.get(prop.type);
  const bytes = prop.data;
  if (typeName === "UTF8_STRING") {
    return new TextDecoder("utf-8", { fatal: false })
      .decode(bytes)
      .replace(/\0+$/, "")
      .trim();
  }
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] === 0) break;
    out += String.fromCharCode(bytes[i]);
  }
  return out.trim();
}

function readWindowTitle(win: X11WindowLike, server: XServerLike): string {
  const props = win.properties;
  if (!props || props.size === 0) {
    return "X11 Window";
  }

  const netWmNameAtom = server.atomsByName?.get("_NET_WM_NAME");
  if (netWmNameAtom !== undefined) {
    const prop = props.get(netWmNameAtom);
    if (prop && prop.data.length > 0) {
      const text = decodePropertyText(prop, server.atomsById);
      if (text) return text;
    }
  }

  const wmNameAtom = server.atomsByName?.get("WM_NAME") ?? 39;
  const wmProp = props.get(wmNameAtom);
  if (wmProp && wmProp.data.length > 0) {
    const text = decodePropertyText(wmProp, server.atomsById);
    if (text) return text;
  }

  return "X11 Window";
}

function readPopupRole(
  win: X11WindowLike,
  server: XServerLike,
): X11PopupRole | undefined {
  const typeAtom = server.atomsByName?.get("_NET_WM_WINDOW_TYPE");
  const prop =
    typeAtom !== undefined ? win.properties?.get(typeAtom) : undefined;
  if (prop && prop.format === 32 && prop.data.byteLength >= 4) {
    const dv = new DataView(
      prop.data.buffer,
      prop.data.byteOffset,
      prop.data.byteLength,
    );
    for (let off = 0; off + 4 <= prop.data.byteLength; off += 4) {
      const atomName = server.atomsById?.get(dv.getUint32(off, true));
      switch (atomName) {
        case "_NET_WM_WINDOW_TYPE_TOOLTIP":
          return "tooltip";
        case "_NET_WM_WINDOW_TYPE_COMBO":
          return "listbox";
        case "_NET_WM_WINDOW_TYPE_POPUP_MENU":
        case "_NET_WM_WINDOW_TYPE_DROPDOWN_MENU":
        case "_NET_WM_WINDOW_TYPE_MENU":
          return "menu";
        case "_NET_WM_WINDOW_TYPE_NOTIFICATION":
        case "_NET_WM_WINDOW_TYPE_SPLASH":
        case "_NET_WM_WINDOW_TYPE_DND":
          return "region";
        default:
          break;
      }
    }
  }
  return win.overrideRedirect ? "menu" : undefined;
}

function blitRectRgba(
  dst: Uint8ClampedArray,
  dst32: Uint32Array | null,
  dstW: number,
  dstH: number,
  src: Uint32Array,
  srcW: number,
  srcH: number,
  ox: number,
  oy: number,
  clipX0 = 0,
  clipY0 = 0,
  clipX1 = dstW,
  clipY1 = dstH,
): void {
  const xStart = Math.max(0, clipX0, ox);
  const yStart = Math.max(0, clipY0, oy);
  const xEnd = Math.min(dstW, clipX1, ox + srcW);
  const yEnd = Math.min(dstH, clipY1, oy + srcH);

  if (dst32) {
    for (let y = yStart; y < yEnd; y++) {
      const sy = y - oy;
      const dstRow = y * dstW;
      const srcRow = sy * srcW - ox;
      for (let x = xStart; x < xEnd; x++) {
        const px = src[srcRow + x];
        dst32[dstRow + x] =
          (0xff000000 |
            ((px & 0x0000ff) << 16) |
            (px & 0x00ff00) |
            ((px >>> 16) & 0x0000ff)) >>>
          0;
      }
    }
    return;
  }

  for (let y = yStart; y < yEnd; y++) {
    const sy = y - oy;
    const dstRow = y * dstW;
    const srcRow = sy * srcW;
    for (let x = xStart; x < xEnd; x++) {
      const px = src[srcRow + (x - ox)];
      const o = (dstRow + x) * 4;
      dst[o] = (px >>> 16) & 0xff;
      dst[o + 1] = (px >>> 8) & 0xff;
      dst[o + 2] = px & 0xff;
      dst[o + 3] = 0xff;
    }
  }
}

function fillSolidRectRgba(
  dst: Uint8ClampedArray,
  dst32: Uint32Array | null,
  dstW: number,
  dstH: number,
  rx: number,
  ry: number,
  rw: number,
  rh: number,
  pixel: number,
  clipX0 = 0,
  clipY0 = 0,
  clipX1 = dstW,
  clipY1 = dstH,
): void {
  const xStart = Math.max(0, clipX0, rx);
  const yStart = Math.max(0, clipY0, ry);
  const xEnd = Math.min(dstW, clipX1, rx + rw);
  const yEnd = Math.min(dstH, clipY1, ry + rh);
  if (xEnd <= xStart || yEnd <= yStart) {
    return;
  }

  if (dst32) {
    const packed =
      (0xff000000 |
        ((pixel & 0x0000ff) << 16) |
        (pixel & 0x00ff00) |
        ((pixel >>> 16) & 0x0000ff)) >>>
      0;
    for (let y = yStart; y < yEnd; y++) {
      const rowOff = y * dstW;
      dst32.fill(packed, rowOff + xStart, rowOff + xEnd);
    }
    return;
  }

  const r = (pixel >>> 16) & 0xff;
  const g = (pixel >>> 8) & 0xff;
  const b = pixel & 0xff;

  for (let y = yStart; y < yEnd; y++) {
    const rowOff = y * dstW;
    for (let x = xStart; x < xEnd; x++) {
      const o = (rowOff + x) * 4;
      dst[o] = r;
      dst[o + 1] = g;
      dst[o + 2] = b;
      dst[o + 3] = 0xff;
    }
  }
}

function compositeWindowSubtree(
  win: X11WindowLike,
  ox: number,
  oy: number,
  dst: Uint8ClampedArray,
  dst32: Uint32Array | null,
  dstW: number,
  dstH: number,
  clipX0 = 0,
  clipY0 = 0,
  clipX1 = dstW,
  clipY1 = dstH,
): void {
  if (win.class === INPUT_ONLY_CLASS || clipX1 <= clipX0 || clipY1 <= clipY0) {
    return;
  }
  if (win.raster?.data) {
    blitRectRgba(
      dst,
      dst32,
      dstW,
      dstH,
      win.raster.data,
      win.raster.width,
      win.raster.height,
      ox,
      oy,
      clipX0,
      clipY0,
      clipX1,
      clipY1,
    );
  }

  for (const child of win.children ?? []) {
    if (!child.mapped || child.class === INPUT_ONLY_CLASS) {
      continue;
    }
    const cx = ox + child.x;
    const cy = oy + child.y;
    const bw = child.borderWidth ?? 0;
    const bx0 = cx - bw;
    const by0 = cy - bw;
    const bx1 = cx + child.width + bw;
    const by1 = cy + child.height + bw;
    if (bx1 <= clipX0 || bx0 >= clipX1 || by1 <= clipY0 || by0 >= clipY1) {
      continue;
    }
    if (bw > 0) {
      const bp = child.borderPixel ?? 0;
      fillSolidRectRgba(
        dst,
        dst32,
        dstW,
        dstH,
        bx0,
        by0,
        child.width + 2 * bw,
        bw,
        bp,
        clipX0,
        clipY0,
        clipX1,
        clipY1,
      );
      fillSolidRectRgba(
        dst,
        dst32,
        dstW,
        dstH,
        bx0,
        cy + child.height,
        child.width + 2 * bw,
        bw,
        bp,
        clipX0,
        clipY0,
        clipX1,
        clipY1,
      );
      fillSolidRectRgba(
        dst,
        dst32,
        dstW,
        dstH,
        bx0,
        cy,
        bw,
        child.height,
        bp,
        clipX0,
        clipY0,
        clipX1,
        clipY1,
      );
      fillSolidRectRgba(
        dst,
        dst32,
        dstW,
        dstH,
        cx + child.width,
        cy,
        bw,
        child.height,
        bp,
        clipX0,
        clipY0,
        clipX1,
        clipY1,
      );
    }
    const childClipX0 = Math.max(clipX0, cx);
    const childClipY0 = Math.max(clipY0, cy);
    const childClipX1 = Math.min(clipX1, cx + child.width);
    const childClipY1 = Math.min(clipY1, cy + child.height);
    if (childClipX1 > childClipX0 && childClipY1 > childClipY0) {
      compositeWindowSubtree(
        child,
        cx,
        cy,
        dst,
        dst32,
        dstW,
        dstH,
        childClipX0,
        childClipY0,
        childClipX1,
        childClipY1,
      );
    }
  }
}

const DYNAMIC_KEYCODE_MIN = 200;
const DYNAMIC_KEYCODE_MAX = 250;
const DYNAMIC_KEYCODE_COUNT = DYNAMIC_KEYCODE_MAX - DYNAMIC_KEYCODE_MIN + 1;

function isDynamicUnicodeKeysym(keysym: number): boolean {
  return (
    (keysym >= 0x20 && keysym <= 0xff) ||
    (keysym >= 0x01000100 && keysym <= 0x0110ffff)
  );
}

function makeChangeMappingBody(
  firstKeycode: number,
  keysymsPerKeycode: number,
  keysym: number,
): Uint8Array & {
  readUInt8: (offset: number) => number;
  readUInt32LE: (offset: number) => number;
} {
  const bytes = new Uint8Array(4 + keysymsPerKeycode * 4);
  const dv = new DataView(bytes.buffer);
  bytes[0] = firstKeycode & 0xff;
  bytes[1] = keysymsPerKeycode & 0xff;
  for (let j = 0; j < keysymsPerKeycode; j++) {
    dv.setUint32(4 + j * 4, keysym >>> 0, true);
  }
  const view = bytes as Uint8Array & {
    readUInt8: (offset: number) => number;
    readUInt32LE: (offset: number) => number;
  };
  view.readUInt8 = (offset: number) => dv.getUint8(offset);
  view.readUInt32LE = (offset: number) => dv.getUint32(offset, true);
  return view;
}

/**
 * Presents each mapped top-level window from a node-x11 XServer into its own
 * HTML5 Canvas and forwards DOM pointer/keyboard events back into the server.
 */
export class RootlessX11Presenter {
  readonly server: XServerLike;
  private readonly callbacks: RootlessX11PresenterCallbacks;
  private readonly windows = new Map<number, TrackedWindow>();
  private readonly keycodeCache = new Map<number, number>();
  private readonly dynamicSlotToKeysym = new Map<number, number>();
  private readonly pressedKeycodes = new Set<number>();
  private readonly cursorCache = new WeakMap<object, X11CursorCacheEntry>();
  private readonly lastWindowCursor = new Map<number, string>();
  private dynamicKeycodeCursor = 0;
  private unicodeKeymapEnabled = true;
  private pendingFrame = 0;
  private pendingIsTimeout = false;
  private pendingFullDamage = true;
  private disposed = false;

  private readonly onDamage = (rect?: X11DamageRect) => {
    if (isValidDamageRect(rect)) {
      for (const win of this.server.root.children ?? []) {
        if (!win.mapped || win.width <= 0 || win.height <= 0) {
          continue;
        }
        const tracked = this.windows.get(win.id);
        if (!tracked || tracked.fullDirty) {
          continue;
        }
        const wx = win.x ?? 0;
        const wy = win.y ?? 0;
        const hit = intersectRect(rect, {
          x: wx,
          y: wy,
          width: win.width,
          height: win.height,
        });
        if (hit) {
          tracked.dirtyRect = unionRect(tracked.dirtyRect, {
            x: hit.x - wx,
            y: hit.y - wy,
            width: hit.width,
            height: hit.height,
          });
        }
      }
    } else {
      this.pendingFullDamage = true;
    }
    this.scheduleSync();
  };
  private readonly onClientDisconnect = () => {
    this.pendingFullDamage = true;
    this.scheduleSync();
  };
  private readonly onCursorChangeEvent = (win?: X11WindowLike) => {
    const top = resolveTopLevelWindow(this.server, win);
    this.syncPointerCursor(top?.id);
  };

  constructor(server: XServerLike, callbacks: RootlessX11PresenterCallbacks) {
    this.server = server;
    this.callbacks = callbacks;

    installDescendantExposePatch(server);
    installForgetGravityResizePatch(server);
    installFocusAndEwmhPatch(server);
    installX11FastPathPatch(server);
    installX11CursorPatch(server, (wid) => {
      const win = wid !== undefined ? lookupWindowSafe(server, wid) : undefined;
      const top = resolveTopLevelWindow(server, win);
      this.syncPointerCursor(top?.id);
    });
    server.on("damage", this.onDamage);
    server.on("clientDisconnect", this.onClientDisconnect);
    server.on("cursorChange", this.onCursorChangeEvent);

    this.scheduleSync();
  }

  getWindowIds(): number[] {
    return [...this.windows.keys()];
  }

  getWindowInfo(windowId: number): X11WindowInfo | undefined {
    return this.windows.get(windowId)?.info;
  }

  invalidateWindow(windowId: number): void {
    if (this.disposed) return;
    const tracked = this.windows.get(windowId);
    if (!tracked) return;
    tracked.fullDirty = true;
    tracked.dirtyRect = null;
    this.scheduleSync();
  }

  private findTopWindow(windowId: number): X11WindowLike | undefined {
    return (this.server.root.children ?? []).find(
      (w) => w.id === windowId && w.mapped,
    );
  }

  private syncPointerCursor(hintTopWindowId?: number): void {
    if (this.disposed || !this.callbacks.onCursorChange) {
      return;
    }
    const pointerWin = this.server.pointerWindow?.();
    const targetWin =
      pointerWin && pointerWin !== this.server.root
        ? pointerWin
        : hintTopWindowId !== undefined
          ? this.findTopWindow(hintTopWindowId)
          : undefined;
    const topWin = resolveTopLevelWindow(this.server, targetWin);
    const topWinId = topWin?.id ?? hintTopWindowId;
    if (topWinId === undefined) {
      return;
    }
    const cursorId = resolveEffectiveWindowCursorId(this.server, targetWin);
    const css = resolveX11CursorCss(this.server, cursorId, this.cursorCache);
    if (this.lastWindowCursor.get(topWinId) !== css) {
      this.lastWindowCursor.set(topWinId, css);
      this.callbacks.onCursorChange(topWinId, css);
    }
  }

  handlePointerMove(windowId: number, localX: number, localY: number): void {
    if (this.disposed) return;
    const win = this.findTopWindow(windowId);
    const ox = win?.x ?? 0;
    const oy = win?.y ?? 0;
    this.server.injectPointerMove(
      Math.round(ox + localX),
      Math.round(oy + localY),
    );
    this.syncPointerCursor(windowId);
  }

  handlePointerButton(
    windowId: number,
    localX: number,
    localY: number,
    domButton: number,
    isPress: boolean,
  ): void {
    if (this.disposed) return;
    this.handlePointerMove(windowId, localX, localY);
    const x11Button = domButton === 1 ? 2 : domButton === 2 ? 3 : domButton + 1;
    this.server.injectButton(x11Button, isPress);
  }

  injectRootPointerButton(
    rootX: number,
    rootY: number,
    domButton: number,
    isPress: boolean,
  ): void {
    if (this.disposed) return;
    this.server.injectPointerMove(Math.round(rootX), Math.round(rootY));
    const x11Button = domButton === 1 ? 2 : domButton === 2 ? 3 : domButton + 1;
    this.server.injectButton(x11Button, isPress);
  }

  handleWheel(
    windowId: number,
    localX: number,
    localY: number,
    deltaY: number,
  ): void {
    if (this.disposed || deltaY === 0) return;
    this.handlePointerMove(windowId, localX, localY);
    const btn = deltaY < 0 ? 4 : 5;
    this.server.injectButton(btn, true);
    this.server.injectButton(btn, false);
  }

  handleKey(ev: KeyboardEvent, isPress: boolean): boolean {
    if (this.disposed) return false;
    const keysym = keyboardEventToKeysym(ev);
    if (!keysym) return false;
    return this.injectKeysym(keysym, isPress);
  }

  setUnicodeKeymapEnabled(enabled: boolean): void {
    this.unicodeKeymapEnabled = enabled;
  }

  private isKeycodePressed(keycode: number): boolean {
    if (this.pressedKeycodes.has(keycode)) {
      return true;
    }
    const pk = this.server.pressedKeys;
    if (pk && keycode >> 3 < pk.length) {
      return (pk[keycode >> 3]! & (1 << (keycode & 7))) !== 0;
    }
    return false;
  }

  private allocateDynamicKeycode(keysym: number): number {
    const changeKeyboardMapping = this.server.handlers?.[100];
    if (typeof changeKeyboardMapping !== "function" || !this.server.keymap) {
      return 0;
    }

    const keycode = DYNAMIC_KEYCODE_MIN + this.dynamicKeycodeCursor;
    this.dynamicKeycodeCursor =
      (this.dynamicKeycodeCursor + 1) % DYNAMIC_KEYCODE_COUNT;

    if (this.isKeycodePressed(keycode)) {
      this.server.injectKey(keycode, false);
      this.pressedKeycodes.delete(keycode);
    }

    const evicted = this.dynamicSlotToKeysym.get(keycode);
    if (evicted !== undefined) {
      this.keycodeCache.delete(evicted);
    }
    this.dynamicSlotToKeysym.set(keycode, keysym);
    this.keycodeCache.set(keysym, keycode);

    const kpk = Math.max(2, this.server.keymap.keysymsPerKeycode ?? 2);
    const body = makeChangeMappingBody(keycode, kpk, keysym);
    changeKeyboardMapping({ alive: true, ready: false }, 1, body);
    return keycode;
  }

  injectKeysym(keysym: number, isPress: boolean): boolean {
    if (this.disposed || !keysym) return false;

    let keycode = this.keycodeCache.get(keysym);
    if (
      keycode === undefined ||
      (keycode === 0 &&
        this.unicodeKeymapEnabled &&
        isDynamicUnicodeKeysym(keysym))
    ) {
      keycode = this.server.keymap?.keycodeForKeysym?.(keysym) ?? 0;
      if (
        !keycode &&
        this.unicodeKeymapEnabled &&
        isDynamicUnicodeKeysym(keysym)
      ) {
        keycode = this.allocateDynamicKeycode(keysym);
      } else {
        this.keycodeCache.set(keysym, keycode);
      }
    }
    if (!keycode) return false;

    this.server.injectKey(keycode, isPress);
    if (isPress) {
      this.pressedKeycodes.add(keycode);
    } else {
      this.pressedKeycodes.delete(keycode);
    }
    return true;
  }

  injectText(text: string): number {
    if (this.disposed || !text) return 0;
    let count = 0;
    for (const step of textToKeysymSequence(text)) {
      const shiftAlreadyHeld =
        step.shift && (this.isKeycodePressed(50) || this.isKeycodePressed(62));
      const toggledShift = step.shift && !shiftAlreadyHeld;
      if (toggledShift) {
        this.injectKeysym(SHIFT_LEFT_KEYSYM, true);
      }
      const ok = this.injectKeysym(step.keysym, true);
      this.injectKeysym(step.keysym, false);
      if (toggledShift) {
        this.injectKeysym(SHIFT_LEFT_KEYSYM, false);
      }
      if (ok) {
        count++;
      }
    }
    return count;
  }

  releaseAllPressedKeys(): number {
    const toRelease = new Set<number>(this.pressedKeycodes);
    const pk = this.server.pressedKeys;
    if (pk) {
      const maxKc = Math.min(255, pk.length * 8 - 1);
      for (let kc = 8; kc <= maxKc; kc++) {
        if ((pk[kc >> 3]! & (1 << (kc & 7))) !== 0) {
          toRelease.add(kc);
        }
      }
    }
    for (const kc of toRelease) {
      this.server.injectKey(kc, false);
      this.pressedKeycodes.delete(kc);
    }
    return toRelease.size;
  }

  injectKeyCombo(spec: string): boolean {
    if (this.disposed) return false;
    const parsed = parseKeyComboSpec(spec);
    if (!parsed) return false;

    const pressedModifiers: number[] = [];
    for (const modSym of parsed.modifiers) {
      if (this.injectKeysym(modSym, true)) {
        pressedModifiers.push(modSym);
      }
    }

    const ok = this.injectKeysym(parsed.key, true);
    if (ok) {
      this.injectKeysym(parsed.key, false);
    }

    for (let i = pressedModifiers.length - 1; i >= 0; i--) {
      this.injectKeysym(pressedModifiers[i], false);
    }

    return ok;
  }

  private supportsWmProtocol(
    win: X11WindowLike,
    protocolName: string,
  ): { protocolsAtom: number; targetAtom: number } | null {
    const protocolsAtom = this.server.atomsByName?.get("WM_PROTOCOLS");
    const targetAtom = this.server.atomsByName?.get(protocolName);
    if (protocolsAtom === undefined || targetAtom === undefined) {
      return null;
    }
    const prop = win.properties?.get(protocolsAtom);
    if (!prop || prop.format !== 32 || prop.data.byteLength < 4) {
      return null;
    }
    const dv = new DataView(
      prop.data.buffer,
      prop.data.byteOffset,
      prop.data.byteLength,
    );
    for (let off = 0; off + 4 <= prop.data.byteLength; off += 4) {
      if (dv.getUint32(off, true) === targetAtom) {
        return { protocolsAtom, targetAtom };
      }
    }
    return null;
  }

  private sendWmProtocolMessage(
    win: X11WindowLike,
    protocolsAtom: number,
    targetAtom: number,
    timestamp: number,
  ): boolean {
    if (!win.owner?.sendEvent) {
      return false;
    }
    const msg = new Uint8Array(32);
    const dv = new DataView(msg.buffer);
    msg[0] = 33; // ClientMessage
    msg[1] = 32; // format
    dv.setUint32(4, win.id >>> 0, true);
    dv.setUint32(8, protocolsAtom >>> 0, true);
    dv.setUint32(12, targetAtom >>> 0, true);
    dv.setUint32(16, timestamp >>> 0, true);
    win.owner.sendEvent(msg);
    return true;
  }

  private acceptsWmInput(win: X11WindowLike): boolean {
    const hintsAtom = this.server.atomsByName?.get("WM_HINTS") ?? 35;
    const hintsProp = win.properties?.get(hintsAtom);
    if (
      !hintsProp ||
      hintsProp.format !== 32 ||
      hintsProp.data.byteLength < 8
    ) {
      return true;
    }
    const dv = new DataView(
      hintsProp.data.buffer,
      hintsProp.data.byteOffset,
      hintsProp.data.byteLength,
    );
    const flags = dv.getUint32(0, true);
    if ((flags & 1) === 0) {
      return true; // InputHint not specified
    }
    return dv.getUint32(4, true) !== 0;
  }

  private setServerInputFocus(wid: number, revertTo = 1): void {
    if (typeof this.server.handlers?.[42] === "function") {
      const buf = new Uint8Array(8);
      const dv = new DataView(buf.buffer);
      dv.setUint32(0, wid >>> 0, true);
      dv.setUint32(4, 0, true); // CurrentTime
      this.server.handlers[42](null, revertTo, makeX11BodyBuffer(buf));
    } else if (this.server.focus) {
      this.server.focus = { wid, revertTo };
    }
  }

  /**
   * Assigns X11 keyboard input focus to `windowId` following ICCCM focus models:
   * - Passive / Locally Active: calls SetInputFocus (opcode 42, RevertToPointerRoot).
   * - Locally Active / Globally Active: sends WM_TAKE_FOCUS ClientMessage.
   * - No-Input or override-redirect popups: leaves focus untouched and returns false.
   */
  focusWindow(windowId: number): boolean {
    if (this.disposed) return false;
    const win = this.findTopWindow(windowId);
    if (!win || win.overrideRedirect) {
      return false;
    }
    const acceptsInput = this.acceptsWmInput(win);
    const takeFocus = this.supportsWmProtocol(win, "WM_TAKE_FOCUS");
    if (!acceptsInput && !takeFocus) {
      return false;
    }
    const currentFocusWid = this.server.focus?.wid ?? 1;
    const currentFocusWin =
      currentFocusWid > 1
        ? lookupWindowSafe(this.server, currentFocusWid)
        : undefined;
    if (
      currentFocusWin &&
      (currentFocusWin.mapped || currentFocusWin === win) &&
      (currentFocusWin.isViewable?.() ?? true) &&
      windowIsSelfOrDescendant(currentFocusWin, win)
    ) {
      return true;
    }
    if (acceptsInput) {
      this.setServerInputFocus(win.id, 1);
    }
    if (takeFocus) {
      const ts = (this.server.now?.() || 1) >>> 0;
      this.sendWmProtocolMessage(
        win,
        takeFocus.protocolsAtom,
        takeFocus.targetAtom,
        ts,
      );
    }
    return true;
  }

  /**
   * Reverts X11 keyboard input focus back to PointerRoot (wid = 1).
   */
  resetFocusToPointerRoot(): void {
    if (this.disposed) return;
    this.setServerInputFocus(1, 1);
  }

  closeWindow(windowId: number): void {
    if (this.disposed) return;
    const win = this.findTopWindow(windowId);
    if (!win) return;

    const deleteProto = this.supportsWmProtocol(win, "WM_DELETE_WINDOW");
    if (
      deleteProto &&
      this.sendWmProtocolMessage(
        win,
        deleteProto.protocolsAtom,
        deleteProto.targetAtom,
        (this.server.now?.() ?? 0) >>> 0,
      )
    ) {
      return;
    }

    win.owner?.destroy?.();
    this.scheduleSync();
  }

  moveWindow(windowId: number, x: number, y: number): void {
    if (this.disposed) return;
    const win = this.findTopWindow(windowId);
    if (!win) return;

    const nextX = Math.max(-32768, Math.min(32767, Math.round(x)));
    const nextY = Math.max(-32768, Math.min(32767, Math.round(y)));
    if ((win.x ?? 0) === nextX && (win.y ?? 0) === nextY) {
      return;
    }

    const reqW = Math.max(this.server.width, Math.max(0, nextX) + win.width);
    const reqH = Math.max(this.server.height, Math.max(0, nextY) + win.height);
    if (reqW > this.server.width) {
      this.server.width = reqW;
      if (this.server.root) {
        this.server.root.width = reqW;
      }
    }
    if (reqH > this.server.height) {
      this.server.height = reqH;
      if (this.server.root) {
        this.server.root.height = reqH;
      }
    }

    if (typeof this.server.handlers?.[12] === "function") {
      const buf = new Uint8Array(16);
      const dv = new DataView(buf.buffer);
      dv.setUint32(0, win.id >>> 0, true);
      dv.setUint16(4, CW_X | CW_Y, true);
      dv.setInt16(8, nextX, true);
      dv.setInt16(12, nextY, true);
      this.server.handlers[12](null, 0, makeX11BodyBuffer(buf));
    } else {
      win.x = nextX;
      win.y = nextY;
    }

    const tracked = this.windows.get(windowId);
    if (tracked) {
      tracked.info = {
        ...tracked.info,
        x: win.x ?? nextX,
        y: win.y ?? nextY,
      };
    }
  }

  resizeWindow(windowId: number, width: number, height: number): void {
    if (this.disposed) return;
    const win = this.findTopWindow(windowId);
    if (!win) return;

    const nextW = Math.min(0xffff, Math.max(1, Math.round(width)));
    const nextH = Math.min(0xffff, Math.max(1, Math.round(height)));
    if (win.width === nextW && win.height === nextH) {
      return;
    }

    const reqW = Math.max(this.server.width, (win.x ?? 0) + nextW);
    const reqH = Math.max(this.server.height, (win.y ?? 0) + nextH);
    if (reqW > this.server.width) {
      this.server.width = reqW;
      if (this.server.root) {
        this.server.root.width = reqW;
      }
    }
    if (reqH > this.server.height) {
      this.server.height = reqH;
      if (this.server.root) {
        this.server.root.height = reqH;
      }
    }

    if (typeof this.server.handlers?.[12] === "function") {
      const buf = new Uint8Array(16);
      const dv = new DataView(buf.buffer);
      dv.setUint32(0, win.id >>> 0, true);
      dv.setUint16(4, CW_WIDTH | CW_HEIGHT, true);
      dv.setUint16(8, nextW, true);
      dv.setUint16(12, nextH, true);
      this.server.handlers[12](null, 0, makeX11BodyBuffer(buf));
      const tracked = this.windows.get(windowId);
      if (tracked) {
        tracked.fullDirty = true;
        tracked.dirtyRect = null;
      }
      this.syncNow();
      return;
    }

    const oldW = win.width;
    const oldH = win.height;
    const oldData = win.raster?.data;
    win.width = nextW;
    win.height = nextH;
    if (win.raster) {
      const nextData = new Uint32Array(nextW * nextH);
      if ((win.bitGravity ?? 0) === 0) {
        nextData.fill(win.backgroundPixel ?? 0);
      } else if (oldData) {
        const copyW = Math.min(oldW, nextW);
        const copyH = Math.min(oldH, nextH);
        for (let y = 0; y < copyH; y++) {
          for (let x = 0; x < copyW; x++) {
            nextData[y * nextW + x] = oldData[y * oldW + x];
          }
        }
      }
      win.raster = {
        width: nextW,
        height: nextH,
        data: nextData,
      };
    }
    const tracked = this.windows.get(windowId);
    if (tracked) {
      tracked.fullDirty = true;
      tracked.dirtyRect = null;
    }
    this.syncNow();
  }

  raiseWindow(windowId: number): void {
    if (this.disposed) return;
    const win = this.findTopWindow(windowId);
    if (!win) return;

    const firstMappedPopup = !win.overrideRedirect
      ? (this.server.root?.children ?? []).find(
          (w) => w.mapped && w.overrideRedirect && w !== win,
        )
      : undefined;

    if (typeof this.server.handlers?.[12] === "function") {
      if (firstMappedPopup) {
        const buf = new Uint8Array(16);
        const dv = new DataView(buf.buffer);
        dv.setUint32(0, win.id >>> 0, true);
        dv.setUint16(4, CW_SIBLING | CW_STACK_MODE, true);
        dv.setUint32(8, firstMappedPopup.id >>> 0, true);
        buf[12] = 1; // Below first mapped override-redirect popup
        this.server.handlers[12](null, 0, makeX11BodyBuffer(buf));
        return;
      }
      const buf = new Uint8Array(12);
      const dv = new DataView(buf.buffer);
      dv.setUint32(0, win.id >>> 0, true);
      dv.setUint16(4, CW_STACK_MODE, true);
      buf[8] = 0; // Above
      this.server.handlers[12](null, 0, makeX11BodyBuffer(buf));
      return;
    }

    const children = this.server.root?.children;
    if (Array.isArray(children)) {
      const idx = children.indexOf(win);
      if (idx !== -1) {
        children.splice(idx, 1);
        if (firstMappedPopup) {
          const popIdx = children.indexOf(firstMappedPopup);
          if (popIdx !== -1) {
            children.splice(popIdx, 0, win);
            return;
          }
        }
        children.push(win);
      }
    }
  }

  syncNow(): void {
    if (this.disposed) return;

    const mappedTops = (this.server.root.children ?? []).filter(
      (w) =>
        w.mapped && w.width > 0 && w.height > 0 && w.class !== INPUT_ONLY_CLASS,
    );
    const activeIds = new Set(mappedTops.map((w) => w.id));

    for (const oldId of [...this.windows.keys()]) {
      if (!activeIds.has(oldId)) {
        this.windows.delete(oldId);
        this.lastWindowCursor.delete(oldId);
        this.callbacks.onWindowClose(oldId);
      }
    }

    for (const win of mappedTops) {
      const popupRole = readPopupRole(win, this.server);
      const nextInfo: X11WindowInfo = {
        id: win.id,
        title: readWindowTitle(win, this.server),
        x: win.x ?? 0,
        y: win.y ?? 0,
        width: win.width,
        height: win.height,
        overrideRedirect: Boolean(win.overrideRedirect),
        isPopup: popupRole !== undefined,
        popupRole,
      };

      let tracked = this.windows.get(win.id);
      if (!tracked) {
        tracked = {
          info: nextInfo,
          imageData: null,
          imageData32: null,
          dirtyRect: null,
          fullDirty: true,
        };
        this.windows.set(win.id, tracked);
        this.callbacks.onWindowOpen(nextInfo);
      } else if (
        tracked.info.title !== nextInfo.title ||
        tracked.info.x !== nextInfo.x ||
        tracked.info.y !== nextInfo.y ||
        tracked.info.width !== nextInfo.width ||
        tracked.info.height !== nextInfo.height ||
        tracked.info.isPopup !== nextInfo.isPopup ||
        tracked.info.popupRole !== nextInfo.popupRole
      ) {
        if (
          tracked.info.width !== nextInfo.width ||
          tracked.info.height !== nextInfo.height
        ) {
          tracked.imageData = null;
          tracked.imageData32 = null;
          tracked.fullDirty = true;
          tracked.dirtyRect = null;
        }
        tracked.info = nextInfo;
        this.callbacks.onWindowUpdate(nextInfo);
      }

      if (this.pendingFullDamage) {
        tracked.fullDirty = true;
        tracked.dirtyRect = null;
      }

      const dirty = tracked.fullDirty
        ? { x: 0, y: 0, width: win.width, height: win.height }
        : tracked.dirtyRect
          ? intersectRect(tracked.dirtyRect, {
              x: 0,
              y: 0,
              width: win.width,
              height: win.height,
            })
          : null;
      if (!dirty) {
        continue;
      }

      const ctx = this.callbacks.getCanvasContext(win.id);
      if (!ctx) continue;

      let effectiveDirty = dirty;
      if (
        !tracked.imageData ||
        tracked.imageData.width !== win.width ||
        tracked.imageData.height !== win.height
      ) {
        tracked.imageData = ctx.createImageData(win.width, win.height);
        const data = tracked.imageData.data;
        tracked.imageData32 =
          IS_LITTLE_ENDIAN &&
          (data.byteOffset & 3) === 0 &&
          (data.byteLength & 3) === 0
            ? new Uint32Array(
                data.buffer,
                data.byteOffset,
                data.byteLength >>> 2,
              )
            : null;
        effectiveDirty = { x: 0, y: 0, width: win.width, height: win.height };
      }

      compositeWindowSubtree(
        win,
        0,
        0,
        tracked.imageData.data,
        tracked.imageData32,
        win.width,
        win.height,
        effectiveDirty.x,
        effectiveDirty.y,
        effectiveDirty.x + effectiveDirty.width,
        effectiveDirty.y + effectiveDirty.height,
      );
      ctx.putImageData(
        tracked.imageData,
        0,
        0,
        effectiveDirty.x,
        effectiveDirty.y,
        effectiveDirty.width,
        effectiveDirty.height,
      );
      tracked.dirtyRect = null;
      tracked.fullDirty = false;
    }
    this.pendingFullDamage = false;
  }

  private scheduleSync(): void {
    if (this.disposed || this.pendingFrame !== 0) {
      return;
    }

    if (typeof requestAnimationFrame === "function") {
      this.pendingIsTimeout = false;
      this.pendingFrame = requestAnimationFrame(() => {
        this.pendingFrame = 0;
        this.syncNow();
      });
    } else {
      this.pendingIsTimeout = true;
      this.pendingFrame = setTimeout(() => {
        this.pendingFrame = 0;
        this.syncNow();
      }, 16) as unknown as number;
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.releaseAllPressedKeys();
    this.disposed = true;

    if (this.pendingFrame !== 0) {
      if (this.pendingIsTimeout) {
        clearTimeout(this.pendingFrame);
      } else if (typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(this.pendingFrame);
      }
      this.pendingFrame = 0;
    }

    if (typeof this.server.off === "function") {
      this.server.off("damage", this.onDamage);
      this.server.off("clientDisconnect", this.onClientDisconnect);
      this.server.off("cursorChange", this.onCursorChangeEvent);
    } else if (typeof this.server.removeListener === "function") {
      this.server.removeListener("damage", this.onDamage);
      this.server.removeListener("clientDisconnect", this.onClientDisconnect);
      this.server.removeListener("cursorChange", this.onCursorChangeEvent);
    }

    for (const id of [...this.windows.keys()]) {
      this.callbacks.onWindowClose(id);
    }
    this.windows.clear();
    this.lastWindowCursor.clear();
    this.keycodeCache.clear();
    this.dynamicSlotToKeysym.clear();
    this.pressedKeycodes.clear();
  }
}
