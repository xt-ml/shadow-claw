// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 ShadowClaw contributors

import type {
  X11ClientLike,
  X11WindowLike,
  XServerLike,
} from "./rootless-x11-presenter.js";

const XDND_VERSION = 5;
const DEFAULT_DROP_FINISH_TIMEOUT_MS = 15_000;
const SELECTION_REQUEST_EVENT = 30;
const SELECTION_NOTIFY_EVENT = 31;
const CLIENT_MESSAGE_EVENT = 33;

export interface X11XdndStatusFeedback {
  xdndSupported: boolean;
  accepted: boolean;
  wantPosition: boolean;
  actionAtom: number;
  suppressRect: { x: number; y: number; width: number; height: number } | null;
}

export interface X11XdndDropPayload {
  uris?: string[];
  text?: string;
}

export interface X11XdndDropResult {
  xdndSupported: boolean;
  accepted: boolean;
  finished: boolean;
  timedOut: boolean;
}

interface ActiveDragState {
  topWindowId: number;
  protocolWid: number;
  targetWid: number;
  version: number;
  types: number[];
  accepted: boolean;
  wantPosition: boolean;
  actionAtom: number;
  suppressRect: { x: number; y: number; width: number; height: number } | null;
  lastSentAt: number;
}

interface PendingDropSession {
  protocolWid: number;
  targetWid: number;
  uris: string[];
  text?: string;
  offeredTypes: number[];
  accepted: boolean;
  settled: boolean;
  timer: ReturnType<typeof setTimeout>;
  resolve: (result: X11XdndDropResult) => void;
}

function makeBodyWithReaders(bytes: Uint8Array): Uint8Array & {
  readUInt32LE: (offset: number) => number;
  readUInt16LE: (offset: number) => number;
  readUInt8: (offset: number) => number;
  subarray: (start?: number, end?: number) => Uint8Array;
} {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const view = bytes as Uint8Array & {
    readUInt32LE: (offset: number) => number;
    readUInt16LE: (offset: number) => number;
    readUInt8: (offset: number) => number;
  };
  view.readUInt32LE = (offset: number) => dv.getUint32(offset, true);
  view.readUInt16LE = (offset: number) => dv.getUint16(offset, true);
  view.readUInt8 = (offset: number) => dv.getUint8(offset);
  return view;
}

function ensureBufferCompatible(bytes: Uint8Array): Uint8Array {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(bytes);
  }
  const clone = new Uint8Array(bytes);
  (clone as any).copy = (
    target: Uint8Array,
    targetStart = 0,
    sourceStart = 0,
    sourceEnd = clone.length,
  ) => {
    const slice = clone.subarray(sourceStart, sourceEnd);
    target.set(slice, targetStart);
    return slice.length;
  };
  return clone;
}

function readUint32Property(
  win: X11WindowLike | undefined,
  atomId: number,
): number {
  const prop = win?.properties?.get(atomId);
  if (!prop || prop.data.byteLength < 4) {
    return 0;
  }
  const dv = new DataView(
    prop.data.buffer,
    prop.data.byteOffset,
    prop.data.byteLength,
  );
  return dv.getUint32(0, true);
}

/**
 * In-process XDND v5 protocol source backed by a synthetic X11 window on the
 * embedded `node-x11` XServer, enabling native drag-and-drop into GTK, Qt, and
 * LibreOffice guest applications without modifying guest recipes.
 */
export class X11XdndBridge {
  readonly server: XServerLike;
  readonly sourceWid: number;
  private readonly virtualClient: X11ClientLike;
  private readonly finishTimeoutMs: number;
  private readonly dropSessions = new Map<number, PendingDropSession>();
  private activeDrag: ActiveDragState | null = null;
  private latestSession: PendingDropSession | null = null;
  private disposed = false;

  constructor(server: XServerLike, options: { finishTimeoutMs?: number } = {}) {
    this.server = server;
    this.finishTimeoutMs =
      typeof options.finishTimeoutMs === "number" && options.finishTimeoutMs > 0
        ? options.finishTimeoutMs
        : DEFAULT_DROP_FINISH_TIMEOUT_MS;

    this.virtualClient = {
      alive: true,
      ready: true,
      sendEvent: (buf: Uint8Array) => this.handleServerEvent(buf),
    };

    this.sourceWid = this.allocateSourceWindowId();
    const sourceWin: X11WindowLike = {
      id: this.sourceWid,
      type: "window",
      x: -1,
      y: -1,
      width: 1,
      height: 1,
      borderWidth: 0,
      mapped: false,
      parent: null,
      children: [],
      properties: new Map(),
      eventMasks: new Map(),
      owner: this.virtualClient,
      absX: () => -1,
      absY: () => -1,
      isViewable: () => false,
    };
    this.server.resources?.set(this.sourceWid, sourceWin);
  }

  private allocateSourceWindowId(): number {
    let candidate =
      typeof this.server.allocResourceBase === "function"
        ? this.server.allocResourceBase() + 1
        : 0x100001;
    while (this.server.resources?.has(candidate)) {
      candidate += 1;
    }
    return candidate;
  }

  private now(): number {
    return typeof this.server.now === "function"
      ? this.server.now()
      : Date.now() & 0x7fffffff;
  }

  internAtom(name: string): number {
    const byName = this.server.atomsByName;
    const byId = this.server.atomsById;
    if (!byName || !byId) {
      return 0;
    }
    const existing = byName.get(name);
    if (existing !== undefined && existing > 0) {
      return existing;
    }
    const nextId =
      typeof this.server.nextAtomId === "number" && this.server.nextAtomId > 0
        ? this.server.nextAtomId
        : Math.max(68, ...byId.keys()) + 1;
    this.server.nextAtomId = nextId + 1;
    byName.set(name, nextId);
    byId.set(nextId, name);
    return nextId;
  }

  private getWindow(wid: number): X11WindowLike | undefined {
    try {
      if (typeof this.server.getWindow === "function") {
        return this.server.getWindow(wid);
      }
    } catch {
      /* ignore missing window lookup */
    }
    const res = this.server.resources?.get(wid) as X11WindowLike | undefined;
    if (!res) {
      return undefined;
    }
    return res.type && res.type !== "window" ? undefined : res;
  }

  private setWindowProperty(
    wid: number,
    atomId: number,
    typeAtomId: number,
    format: 8 | 16 | 32,
    rawBytes: Uint8Array,
  ): void {
    const win = this.getWindow(wid);
    if (!win || !atomId || !typeAtomId) {
      return;
    }

    const changeProp = this.server.handlers?.[18];
    if (typeof changeProp === "function") {
      const dataLen = rawBytes.byteLength / (format >> 3);
      const body = new Uint8Array(20 + rawBytes.byteLength);
      const dv = new DataView(body.buffer);
      dv.setUint32(0, wid >>> 0, true);
      dv.setUint32(4, atomId >>> 0, true);
      dv.setUint32(8, typeAtomId >>> 0, true);
      body[12] = format;
      dv.setUint32(16, dataLen >>> 0, true);
      body.set(rawBytes, 20);
      changeProp(this.virtualClient, 0, makeBodyWithReaders(body));
      return;
    }

    if (!win.properties) {
      win.properties = new Map();
    }
    win.properties.set(atomId, {
      type: typeAtomId,
      format,
      data: ensureBufferCompatible(rawBytes),
    });
  }

  private sendClientMessage(
    destinationWid: number,
    aboutWid: number,
    messageTypeAtom: number,
    data: readonly number[],
  ): boolean {
    const destWin = this.getWindow(destinationWid);
    if (!destWin?.owner?.sendEvent) {
      return false;
    }
    const buf = new Uint8Array(32);
    const dv = new DataView(buf.buffer);
    buf[0] = CLIENT_MESSAGE_EVENT | 0x80; // SendEvent bit
    buf[1] = 32; // format
    dv.setUint32(4, aboutWid >>> 0, true);
    dv.setUint32(8, messageTypeAtom >>> 0, true);
    for (let i = 0; i < 5; i++) {
      dv.setUint32(12 + i * 4, (data[i] ?? 0) >>> 0, true);
    }
    destWin.owner.sendEvent(ensureBufferCompatible(buf));
    return true;
  }

  private resolveXdndProxy(win: X11WindowLike): X11WindowLike {
    const proxyAtom = this.internAtom("XdndProxy");
    const proxyWid = readUint32Property(win, proxyAtom);
    if (!proxyWid || proxyWid === win.id) {
      return win;
    }
    const proxyWin = this.getWindow(proxyWid);
    if (!proxyWin) {
      return win;
    }
    const backPtr = readUint32Property(proxyWin, proxyAtom);
    return backPtr === proxyWid ? proxyWin : win;
  }

  resolveTarget(
    topWindowId: number,
    localX?: number,
    localY?: number,
  ): { targetWid: number; protocolWid: number; version: number } | null {
    const topWin = this.getWindow(topWindowId);
    if (!topWin) {
      return null;
    }
    const xdndAwareAtom = this.internAtom("XdndAware");
    if (!xdndAwareAtom) {
      return null;
    }

    const findDescendantAt = (
      win: X11WindowLike,
      lx: number,
      ly: number,
    ): X11WindowLike[] => {
      const chain: X11WindowLike[] = [];
      let current: X11WindowLike | undefined = win;
      let cx = lx;
      let cy = ly;
      while (current) {
        chain.unshift(current);
        const children: X11WindowLike[] = current.children ?? [];
        let matched: X11WindowLike | undefined;
        for (let i = children.length - 1; i >= 0; i--) {
          const child: X11WindowLike = children[i]!;
          if (
            child.mapped &&
            cx >= child.x &&
            cy >= child.y &&
            cx < child.x + child.width &&
            cy < child.y + child.height
          ) {
            matched = child;
            cx -= child.x;
            cy -= child.y;
            break;
          }
        }
        current = matched;
      }
      return chain;
    };

    const candidates =
      typeof localX === "number" && typeof localY === "number"
        ? findDescendantAt(topWin, localX, localY)
        : [topWin];

    for (const candidate of candidates) {
      const protocolWin = this.resolveXdndProxy(candidate);
      const version = readUint32Property(protocolWin, xdndAwareAtom);
      if (version > 0) {
        return {
          targetWid: candidate.id,
          protocolWid: protocolWin.id,
          version: Math.min(XDND_VERSION, version),
        };
      }
    }

    return null;
  }

  isWindowXdndAware(windowId: number): boolean {
    return this.resolveTarget(windowId) !== null;
  }

  private resolvePayloadTypeAtoms(mimeNames: string[]): number[] {
    const uniqueAtoms: number[] = [];
    for (const name of mimeNames) {
      const atom = this.internAtom(name);
      if (atom && !uniqueAtoms.includes(atom)) {
        uniqueAtoms.push(atom);
      }
    }
    return uniqueAtoms;
  }

  private writeTypeListProperty(typeAtoms: number[]): void {
    const typeListAtom = this.internAtom("XdndTypeList");
    const atomType = this.internAtom("ATOM") || 4;
    const raw = new Uint8Array(typeAtoms.length * 4);
    const dv = new DataView(raw.buffer);
    typeAtoms.forEach((atom, idx) => dv.setUint32(idx * 4, atom >>> 0, true));
    this.setWindowProperty(this.sourceWid, typeListAtom, atomType, 32, raw);
  }

  enter(
    windowId: number,
    mimeTypes: string[],
    localX?: number,
    localY?: number,
  ): boolean {
    if (this.disposed) {
      return false;
    }
    const resolved = this.resolveTarget(windowId, localX, localY);
    if (!resolved) {
      if (this.activeDrag) {
        this.leave();
      }
      return false;
    }

    if (
      this.activeDrag &&
      this.activeDrag.protocolWid === resolved.protocolWid &&
      this.activeDrag.targetWid === resolved.targetWid
    ) {
      return true;
    }

    if (this.activeDrag) {
      this.leave();
    }

    const typeAtoms = this.resolvePayloadTypeAtoms(mimeTypes);
    if (typeAtoms.length > 3) {
      this.writeTypeListProperty(typeAtoms);
    }

    const enterAtom = this.internAtom("XdndEnter");
    const flags = (resolved.version << 24) | (typeAtoms.length > 3 ? 1 : 0);
    const sent = this.sendClientMessage(
      resolved.protocolWid,
      resolved.targetWid,
      enterAtom,
      [
        this.sourceWid,
        flags,
        typeAtoms[0] ?? 0,
        typeAtoms[1] ?? 0,
        typeAtoms[2] ?? 0,
      ],
    );
    if (!sent) {
      return false;
    }

    this.activeDrag = {
      topWindowId: windowId,
      protocolWid: resolved.protocolWid,
      targetWid: resolved.targetWid,
      version: resolved.version,
      types: typeAtoms,
      accepted: false,
      wantPosition: true,
      actionAtom: this.internAtom("XdndActionCopy"),
      suppressRect: null,
      lastSentAt: 0,
    };
    return true;
  }

  position(
    windowId: number,
    rootX: number,
    rootY: number,
    mimeTypes: string[] = ["text/uri-list"],
    localX?: number,
    localY?: number,
  ): X11XdndStatusFeedback {
    if (this.disposed) {
      return {
        xdndSupported: false,
        accepted: false,
        wantPosition: false,
        actionAtom: 0,
        suppressRect: null,
      };
    }

    if (!this.activeDrag || this.activeDrag.topWindowId !== windowId) {
      const entered = this.enter(windowId, mimeTypes, localX, localY);
      if (!entered || !this.activeDrag) {
        return {
          xdndSupported: false,
          accepted: false,
          wantPosition: false,
          actionAtom: 0,
          suppressRect: null,
        };
      }
    }

    const drag = this.activeDrag;
    const rx = Math.round(rootX);
    const ry = Math.round(rootY);
    const rect = drag.suppressRect;
    const inSuppressRect =
      rect &&
      rx >= rect.x &&
      ry >= rect.y &&
      rx < rect.x + rect.width &&
      ry < rect.y + rect.height;

    if (!drag.wantPosition && inSuppressRect && drag.lastSentAt > 0) {
      return {
        xdndSupported: true,
        accepted: drag.accepted,
        wantPosition: drag.wantPosition,
        actionAtom: drag.actionAtom,
        suppressRect: drag.suppressRect,
      };
    }

    const posAtom = this.internAtom("XdndPosition");
    const copyAtom = this.internAtom("XdndActionCopy");
    const ts = this.now();
    drag.lastSentAt = ts;
    this.sendClientMessage(drag.protocolWid, drag.targetWid, posAtom, [
      this.sourceWid,
      0,
      ((rx & 0xffff) << 16) | (ry & 0xffff),
      ts,
      copyAtom,
    ]);

    return {
      xdndSupported: true,
      accepted: drag.accepted,
      wantPosition: drag.wantPosition,
      actionAtom: drag.actionAtom,
      suppressRect: drag.suppressRect,
    };
  }

  leave(): void {
    const drag = this.activeDrag;
    if (!drag) {
      return;
    }
    this.activeDrag = null;
    const leaveAtom = this.internAtom("XdndLeave");
    this.sendClientMessage(drag.protocolWid, drag.targetWid, leaveAtom, [
      this.sourceWid,
      0,
      0,
      0,
      0,
    ]);
  }

  async drop(
    windowId: number,
    rootX: number,
    rootY: number,
    payload: X11XdndDropPayload,
    localX?: number,
    localY?: number,
  ): Promise<X11XdndDropResult> {
    if (this.disposed) {
      return {
        xdndSupported: false,
        accepted: false,
        finished: false,
        timedOut: false,
      };
    }

    const uris = Array.isArray(payload.uris)
      ? payload.uris.filter(Boolean)
      : [];
    const offeredNames: string[] = [];
    if (uris.length > 0) {
      offeredNames.push("text/uri-list", "UTF8_STRING", "text/plain");
    } else if (typeof payload.text === "string" && payload.text.length > 0) {
      offeredNames.push(
        "UTF8_STRING",
        "text/plain;charset=utf-8",
        "text/plain",
        "STRING",
      );
    }

    if (offeredNames.length === 0) {
      this.leave();
      return {
        xdndSupported: this.isWindowXdndAware(windowId),
        accepted: false,
        finished: false,
        timedOut: false,
      };
    }

    // Re-enter with actual payload MIME types so the target gets exact atoms.
    this.activeDrag = null;
    const entered = this.enter(windowId, offeredNames, localX, localY);
    const drag = this.activeDrag as ActiveDragState | null;
    if (!entered || !drag) {
      return {
        xdndSupported: false,
        accepted: false,
        finished: false,
        timedOut: false,
      };
    }

    drag.suppressRect = null;
    drag.wantPosition = true;
    this.position(windowId, rootX, rootY, offeredNames, localX, localY);

    const ts = this.now();
    const xdndSelectionAtom = this.internAtom("XdndSelection");
    if (this.server.selections) {
      const prev = this.server.selections.get(xdndSelectionAtom);
      this.server.selections.set(xdndSelectionAtom, {
        wid: this.sourceWid,
        client: this.virtualClient,
        time: ts,
      });
      if (
        prev &&
        prev.client !== this.virtualClient &&
        prev.client.alive !== false &&
        prev.wid !== this.sourceWid
      ) {
        const clearBuf = new Uint8Array(32);
        const dv = new DataView(clearBuf.buffer);
        clearBuf[0] = 29; // SelectionClear
        dv.setUint32(4, ts >>> 0, true);
        dv.setUint32(8, prev.wid >>> 0, true);
        dv.setUint32(12, xdndSelectionAtom >>> 0, true);
        prev.client.sendEvent?.(ensureBufferCompatible(clearBuf));
      }
    }

    return new Promise<X11XdndDropResult>((resolve) => {
      const existing = this.dropSessions.get(drag.protocolWid);
      if (existing && !existing.settled) {
        clearTimeout(existing.timer);
        existing.settled = true;
        existing.resolve({
          xdndSupported: true,
          accepted: existing.accepted,
          finished: false,
          timedOut: false,
        });
      }

      const session: PendingDropSession = {
        protocolWid: drag.protocolWid,
        targetWid: drag.targetWid,
        uris,
        text: payload.text,
        offeredTypes: [...drag.types],
        accepted: drag.accepted,
        settled: false,
        timer: setTimeout(() => {
          if (session.settled) {
            return;
          }
          session.settled = true;
          this.dropSessions.delete(session.protocolWid);
          if (this.latestSession === session) {
            this.latestSession = null;
          }
          resolve({
            xdndSupported: true,
            accepted: session.accepted,
            finished: false,
            timedOut: true,
          });
        }, this.finishTimeoutMs),
        resolve,
      };

      this.dropSessions.set(drag.protocolWid, session);
      this.latestSession = session;
      this.activeDrag = null;

      const dropAtom = this.internAtom("XdndDrop");
      const sent = this.sendClientMessage(
        session.protocolWid,
        session.targetWid,
        dropAtom,
        [this.sourceWid, 0, ts, 0, 0],
      );
      if (!sent && !session.settled) {
        clearTimeout(session.timer);
        session.settled = true;
        this.dropSessions.delete(session.protocolWid);
        if (this.latestSession === session) {
          this.latestSession = null;
        }
        resolve({
          xdndSupported: true,
          accepted: false,
          finished: false,
          timedOut: false,
        });
      }
    });
  }

  private handleServerEvent(buf: Uint8Array): void {
    if (this.disposed || !buf || buf.byteLength < 32) {
      return;
    }
    const eventType = buf[0] & 0x7f;
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);

    if (eventType === CLIENT_MESSAGE_EVENT) {
      const msgType = dv.getUint32(8, true);
      const data0 = dv.getUint32(12, true);
      const data1 = dv.getUint32(16, true);
      const data2 = dv.getUint32(20, true);
      const data3 = dv.getUint32(24, true);
      const data4 = dv.getUint32(28, true);

      const statusAtom = this.internAtom("XdndStatus");
      const finishedAtom = this.internAtom("XdndFinished");

      if (msgType === statusAtom && this.activeDrag) {
        if (
          data0 === this.activeDrag.targetWid ||
          data0 === this.activeDrag.protocolWid
        ) {
          this.activeDrag.accepted = (data1 & 1) !== 0;
          this.activeDrag.wantPosition = (data1 & 2) !== 0;
          const x = (data2 >>> 16) & 0xffff;
          const y = data2 & 0xffff;
          const w = (data3 >>> 16) & 0xffff;
          const h = data3 & 0xffff;
          this.activeDrag.suppressRect =
            w > 0 && h > 0 ? { x, y, width: w, height: h } : null;
          if (data4) {
            this.activeDrag.actionAtom = data4;
          }
        }
        return;
      }

      if (msgType === finishedAtom) {
        const session =
          this.dropSessions.get(data0) ??
          Array.from(this.dropSessions.values()).find(
            (s) => s.targetWid === data0 || s.protocolWid === data0,
          ) ??
          this.latestSession;
        if (session && !session.settled) {
          clearTimeout(session.timer);
          session.settled = true;
          this.dropSessions.delete(session.protocolWid);
          if (this.latestSession === session) {
            this.latestSession = null;
          }
          const accepted = (data1 & 1) !== 0 || session.accepted;
          session.resolve({
            xdndSupported: true,
            accepted,
            finished: true,
            timedOut: false,
          });
        }
      }
      return;
    }

    if (eventType === SELECTION_REQUEST_EVENT) {
      const time = dv.getUint32(4, true);
      const requestor = dv.getUint32(12, true);
      const selection = dv.getUint32(16, true);
      const target = dv.getUint32(20, true);
      const property = dv.getUint32(24, true);
      this.fulfillSelectionRequest(
        time,
        requestor,
        selection,
        target,
        property,
      );
    }
  }

  private fulfillSelectionRequest(
    time: number,
    requestorWid: number,
    selection: number,
    target: number,
    property: number,
  ): void {
    const reqWin = this.getWindow(requestorWid);
    const xdndSelectionAtom = this.internAtom("XdndSelection");
    const session =
      this.latestSession ?? Array.from(this.dropSessions.values())[0];

    const sendSelectionNotify = (propAtom: number) => {
      if (!reqWin?.owner?.sendEvent) {
        return;
      }
      const notify = new Uint8Array(32);
      const dv = new DataView(notify.buffer);
      notify[0] = SELECTION_NOTIFY_EVENT;
      dv.setUint32(4, time >>> 0, true);
      dv.setUint32(8, requestorWid >>> 0, true);
      dv.setUint32(12, selection >>> 0, true);
      dv.setUint32(16, target >>> 0, true);
      dv.setUint32(20, propAtom >>> 0, true);
      reqWin.owner.sendEvent(ensureBufferCompatible(notify));
    };

    if (!reqWin || selection !== xdndSelectionAtom || !session) {
      sendSelectionNotify(0);
      return;
    }

    const destProp = property || target;
    const targetsAtom = this.internAtom("TARGETS");
    const atomType = this.internAtom("ATOM") || 4;
    const uriListAtom = this.internAtom("text/uri-list");
    const utf8Atom = this.internAtom("UTF8_STRING");
    const plainUtf8Atom = this.internAtom("text/plain;charset=utf-8");
    const plainAtom = this.internAtom("text/plain");
    const stringAtom = this.internAtom("STRING") || 31;

    if (target === targetsAtom) {
      const raw = new Uint8Array((1 + session.offeredTypes.length) * 4);
      const dv = new DataView(raw.buffer);
      dv.setUint32(0, targetsAtom >>> 0, true);
      session.offeredTypes.forEach((atomId, idx) => {
        dv.setUint32((idx + 1) * 4, atomId >>> 0, true);
      });
      this.setWindowProperty(requestorWid, destProp, atomType, 32, raw);
      sendSelectionNotify(destProp);
      return;
    }

    if (target === uriListAtom && session.uris.length > 0) {
      const bodyStr = `${session.uris.join("\r\n")}\r\n`;
      this.setWindowProperty(
        requestorWid,
        destProp,
        uriListAtom,
        8,
        new TextEncoder().encode(bodyStr),
      );
      sendSelectionNotify(destProp);
      return;
    }

    const textPayload =
      typeof session.text === "string" && session.text.length > 0
        ? session.text
        : session.uris.join("\n");

    if (
      textPayload &&
      (target === utf8Atom ||
        target === plainUtf8Atom ||
        target === plainAtom ||
        target === stringAtom)
    ) {
      const bytes =
        target === stringAtom
          ? Uint8Array.from(textPayload, (c) => {
              const code = c.charCodeAt(0);
              return code <= 0xff ? code : 0x3f;
            })
          : new TextEncoder().encode(textPayload);
      this.setWindowProperty(requestorWid, destProp, target, 8, bytes);
      sendSelectionNotify(destProp);
      return;
    }

    sendSelectionNotify(0);
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.leave();
    for (const session of this.dropSessions.values()) {
      clearTimeout(session.timer);
      if (!session.settled) {
        session.settled = true;
        session.resolve({
          xdndSupported: true,
          accepted: false,
          finished: false,
          timedOut: false,
        });
      }
    }
    this.dropSessions.clear();
    this.latestSession = null;

    const xdndSelectionAtom = this.server.atomsByName?.get("XdndSelection");
    if (xdndSelectionAtom && this.server.selections) {
      const owner = this.server.selections.get(xdndSelectionAtom);
      if (owner?.wid === this.sourceWid) {
        this.server.selections.delete(xdndSelectionAtom);
      }
    }
    this.server.resources?.delete(this.sourceWid);
    this.virtualClient.alive = false;
  }
}
