// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 ShadowClaw contributors

import domkeys from "x11/browser/domkeys";
import {
  SHIFT_LEFT_KEYSYM,
  parseKeyComboSpec,
  textToKeysymSequence,
} from "./x11-key-spec.js";

const { keyboardEventToKeysym } = domkeys as {
  keyboardEventToKeysym: (ev: KeyboardEvent) => number;
};

const EXPOSURE_MASK = 1 << 15;
const CW_X = 0x0001;
const CW_Y = 0x0002;
const CW_WIDTH = 0x0004;
const CW_HEIGHT = 0x0008;
const CW_STACK_MODE = 0x0040;
const patchedMapServers = new WeakSet<object>();
const patchedConfigureServers = new WeakSet<object>();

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
  getWindow?(wid: number): X11WindowLike;
  damageWindow?(win: X11WindowLike): void;
  injectPointerMove(x: number, y: number): void;
  injectButton(button: number, isPress: boolean): void;
  injectKey(keycode: number, isPress: boolean): void;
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
}

interface TrackedWindow {
  info: X11WindowInfo;
  imageData: ImageData | null;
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
      const wid =
        typeof body?.readUInt32LE === "function"
          ? body.readUInt32LE(0)
          : new DataView(
              body.buffer,
              body.byteOffset,
              body.byteLength,
            ).getUint32(0, true);
      win =
        server.getWindow?.(wid) ??
        (server.resources?.get(wid) as X11WindowLike | undefined);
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
      const wid =
        typeof body?.readUInt32LE === "function"
          ? body.readUInt32LE(0)
          : new DataView(
              body.buffer,
              body.byteOffset,
              body.byteLength,
            ).getUint32(0, true);
      const win =
        server.getWindow?.(wid) ??
        (server.resources?.get(wid) as X11WindowLike | undefined);
      if (win?.mapped && (win.isViewable?.() ?? true)) {
        exposeMappedDescendants(win);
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
  dstW: number,
  dstH: number,
  src: Uint32Array,
  srcW: number,
  srcH: number,
  ox: number,
  oy: number,
): void {
  const xStart = Math.max(0, ox);
  const yStart = Math.max(0, oy);
  const xEnd = Math.min(dstW, ox + srcW);
  const yEnd = Math.min(dstH, oy + srcH);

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
  dstW: number,
  dstH: number,
  rx: number,
  ry: number,
  rw: number,
  rh: number,
  pixel: number,
): void {
  const xStart = Math.max(0, rx);
  const yStart = Math.max(0, ry);
  const xEnd = Math.min(dstW, rx + rw);
  const yEnd = Math.min(dstH, ry + rh);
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
  dstW: number,
  dstH: number,
): void {
  if (win.raster?.data) {
    blitRectRgba(
      dst,
      dstW,
      dstH,
      win.raster.data,
      win.raster.width,
      win.raster.height,
      ox,
      oy,
    );
  }

  for (const child of win.children ?? []) {
    if (!child.mapped) {
      continue;
    }
    const cx = ox + child.x;
    const cy = oy + child.y;
    const bw = child.borderWidth ?? 0;
    if (bw > 0) {
      const bp = child.borderPixel ?? 0;
      fillSolidRectRgba(
        dst,
        dstW,
        dstH,
        cx - bw,
        cy - bw,
        child.width + 2 * bw,
        bw,
        bp,
      );
      fillSolidRectRgba(
        dst,
        dstW,
        dstH,
        cx - bw,
        cy + child.height,
        child.width + 2 * bw,
        bw,
        bp,
      );
      fillSolidRectRgba(dst, dstW, dstH, cx - bw, cy, bw, child.height, bp);
      fillSolidRectRgba(
        dst,
        dstW,
        dstH,
        cx + child.width,
        cy,
        bw,
        child.height,
        bp,
      );
    }
    compositeWindowSubtree(child, cx, cy, dst, dstW, dstH);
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
  private dynamicKeycodeCursor = 0;
  private unicodeKeymapEnabled = true;
  private pendingFrame = 0;
  private pendingIsTimeout = false;
  private disposed = false;

  private readonly onDamage = () => this.scheduleSync();
  private readonly onClientDisconnect = () => this.scheduleSync();

  constructor(server: XServerLike, callbacks: RootlessX11PresenterCallbacks) {
    this.server = server;
    this.callbacks = callbacks;

    installDescendantExposePatch(server);
    installForgetGravityResizePatch(server);
    server.on("damage", this.onDamage);
    server.on("clientDisconnect", this.onClientDisconnect);

    this.scheduleSync();
  }

  getWindowIds(): number[] {
    return [...this.windows.keys()];
  }

  getWindowInfo(windowId: number): X11WindowInfo | undefined {
    return this.windows.get(windowId)?.info;
  }

  private findTopWindow(windowId: number): X11WindowLike | undefined {
    return (this.server.root.children ?? []).find(
      (w) => w.id === windowId && w.mapped,
    );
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
    this.syncNow();
  }

  raiseWindow(windowId: number): void {
    if (this.disposed) return;
    const win = this.findTopWindow(windowId);
    if (!win) return;

    if (typeof this.server.handlers?.[12] === "function") {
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
      if (idx !== -1 && idx !== children.length - 1) {
        children.splice(idx, 1);
        children.push(win);
      }
    }
  }

  syncNow(): void {
    if (this.disposed) return;

    const mappedTops = (this.server.root.children ?? []).filter(
      (w) => w.mapped && w.width > 0 && w.height > 0,
    );
    const activeIds = new Set(mappedTops.map((w) => w.id));

    for (const oldId of [...this.windows.keys()]) {
      if (!activeIds.has(oldId)) {
        this.windows.delete(oldId);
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
        tracked = { info: nextInfo, imageData: null };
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
        }
        tracked.info = nextInfo;
        this.callbacks.onWindowUpdate(nextInfo);
      }

      const ctx = this.callbacks.getCanvasContext(win.id);
      if (!ctx) continue;

      if (
        !tracked.imageData ||
        tracked.imageData.width !== win.width ||
        tracked.imageData.height !== win.height
      ) {
        tracked.imageData = ctx.createImageData(win.width, win.height);
      }

      compositeWindowSubtree(
        win,
        0,
        0,
        tracked.imageData.data,
        win.width,
        win.height,
      );
      ctx.putImageData(tracked.imageData, 0, 0);
    }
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
    } else if (typeof this.server.removeListener === "function") {
      this.server.removeListener("damage", this.onDamage);
      this.server.removeListener("clientDisconnect", this.onClientDisconnect);
    }

    for (const id of [...this.windows.keys()]) {
      this.callbacks.onWindowClose(id);
    }
    this.windows.clear();
    this.keycodeCache.clear();
    this.dynamicSlotToKeysym.clear();
    this.pressedKeycodes.clear();
  }
}
