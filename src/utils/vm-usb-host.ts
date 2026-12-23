// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 ShadowClaw contributors

import { State } from "./signals.js";

export type VmUsbSpeed = "low" | "full" | "high" | "super";
export type VmUsbPhase = "empty" | "opening" | "connected";
export type VmUsbTransferStatus = "ok" | "stall" | "babble";

export interface VmUsbBackendInfo {
  vendorId?: number;
  productId?: number;
  serialNumber?: string;
  manufacturerName?: string;
  productName?: string;
  label?: string;
}

export interface VmUsbDeviceKey {
  vendorId: number;
  productId: number;
  serialNumber?: string;
  manufacturerName?: string;
  productName?: string;
  deviceVersion?: string;
}

export interface VmUsbControlSetup {
  requestType: "standard" | "class" | "vendor";
  recipient: "device" | "interface" | "endpoint" | "other";
  request: number;
  value: number;
  index: number;
}

export interface VmUsbInResult {
  status: VmUsbTransferStatus;
  data?: Uint8Array;
}

export interface VmUsbOutResult {
  status: VmUsbTransferStatus;
  bytesWritten: number;
}

export interface VmUsbIsoInResult {
  packets: Array<{
    status: VmUsbTransferStatus;
    data?: Uint8Array;
  }>;
}

export interface VmUsbIsoOutResult {
  packets: Array<{
    status: VmUsbTransferStatus;
    bytesWritten: number;
  }>;
}

export interface VmUsbBackendLike {
  readonly info?: VmUsbBackendInfo;
  open(): Promise<void>;
  close(): Promise<void>;
  selectConfiguration(value: number): Promise<void>;
  claimInterface(n: number): Promise<void>;
  releaseInterface(n: number): Promise<void>;
  selectAlternateInterface(n: number, alt: number): Promise<void>;
  clearHalt(direction: "in" | "out", endpoint: number): Promise<void>;
  controlTransferIn(
    setup: VmUsbControlSetup,
    length: number,
  ): Promise<VmUsbInResult>;
  controlTransferOut(
    setup: VmUsbControlSetup,
    data?: Uint8Array,
  ): Promise<VmUsbOutResult>;
  transferIn(endpoint: number, length: number): Promise<VmUsbInResult>;
  transferOut(endpoint: number, data: Uint8Array): Promise<VmUsbOutResult>;
  isochronousTransferIn?(
    endpoint: number,
    packetLengths: number[],
  ): Promise<VmUsbIsoInResult>;
  isochronousTransferOut?(
    endpoint: number,
    data: Uint8Array,
    packetLengths: number[],
  ): Promise<VmUsbIsoOutResult>;
  reset(): Promise<void>;
  listen?(lost: () => void): () => void;
  workerKey?(): Promise<VmUsbDeviceKey | undefined>;
}

export interface VmUsbPortState {
  slot: number;
  attached: boolean;
  info?: VmUsbBackendInfo;
  phase: VmUsbPhase;
  speed?: VmUsbSpeed;
  configuration: number;
  claimed: number[];
  hidden: number[];
  runs: "inline" | "worker" | "owner";
  error?: string;
  backendId?: number;
}

export interface VmUsbConnectionMeta {
  connectionId: string;
  engine: "unkernel";
  ports: number;
}

export type VmUsbRpcOp =
  | "open"
  | "close"
  | "reset"
  | "selectConfiguration"
  | "claimInterface"
  | "releaseInterface"
  | "selectAlternateInterface"
  | "clearHalt"
  | "controlTransferIn"
  | "controlTransferOut"
  | "transferIn"
  | "transferOut"
  | "isochronousTransferIn"
  | "isochronousTransferOut";

export type VmUsbMainToWorkerMessage =
  | {
      type: "usb-attach";
      requestId: number;
      backendId: number;
      info: VmUsbBackendInfo;
      workerKey?: VmUsbDeviceKey;
      slot?: number;
      speed?: VmUsbSpeed;
    }
  | {
      type: "usb-detach";
      requestId: number;
      slot: number;
    }
  | {
      type: "usb-backend-lost";
      backendId: number;
    }
  | {
      type: "usb-call-result";
      callId: number;
      ok: true;
      value?: unknown;
    }
  | {
      type: "usb-call-result";
      callId: number;
      ok: false;
      error: string;
      errorName?: string;
    };

export type VmUsbWorkerToMainMessage =
  | {
      type: "usb-state";
      ports: number;
      probed: boolean;
      states: VmUsbPortState[];
    }
  | {
      type: "usb-attach-result";
      requestId: number;
      ok: true;
      slot: number;
      runs: "worker" | "owner";
    }
  | {
      type: "usb-attach-result";
      requestId: number;
      ok: false;
      error: string;
    }
  | {
      type: "usb-detach-result";
      requestId: number;
      ok: boolean;
      error?: string;
    }
  | {
      type: "usb-call";
      callId: number;
      backendId: number;
      op: VmUsbRpcOp;
      args: unknown[];
    }
  | {
      type: "usb-closed";
    };

export interface WebUsbDeviceLike extends EventTarget {
  readonly vendorId: number;
  readonly productId: number;
  readonly serialNumber?: string | null;
  readonly manufacturerName?: string | null;
  readonly productName?: string | null;
  readonly deviceVersionMajor?: number;
  readonly deviceVersionMinor?: number;
  readonly deviceVersionSubminor?: number;
  readonly opened: boolean;
  readonly configuration: { configurationValue: number } | null;
  open(): Promise<void>;
  close(): Promise<void>;
  reset(): Promise<void>;
  selectConfiguration(value: number): Promise<void>;
  claimInterface(n: number): Promise<void>;
  releaseInterface(n: number): Promise<void>;
  selectAlternateInterface(n: number, alt: number): Promise<void>;
  clearHalt(direction: "in" | "out", endpoint: number): Promise<void>;
  controlTransferIn(
    setup: VmUsbControlSetup,
    length: number,
  ): Promise<{ status: string; data?: DataView | null }>;
  controlTransferOut(
    setup: VmUsbControlSetup,
    data?: BufferSource,
  ): Promise<{ status: string; bytesWritten: number }>;
  transferIn(
    endpoint: number,
    length: number,
  ): Promise<{ status: string; data?: DataView | null }>;
  transferOut(
    endpoint: number,
    data: BufferSource,
  ): Promise<{ status: string; bytesWritten: number }>;
  isochronousTransferIn(
    endpoint: number,
    packetLengths: number[],
  ): Promise<{
    packets: Array<{ status: string; data?: DataView | null }>;
  }>;
  isochronousTransferOut(
    endpoint: number,
    data: BufferSource,
    packetLengths: number[],
  ): Promise<{
    packets: Array<{ status: string; bytesWritten: number }>;
  }>;
  forget?(): Promise<void>;
}

export interface WebUsbApiLike extends EventTarget {
  requestDevice(options: { filters: unknown[] }): Promise<WebUsbDeviceLike>;
  getDevices(): Promise<WebUsbDeviceLike[]>;
}

export interface WebUsbEnvLike {
  isSecureContext?: unknown;
  navigator?: unknown;
  document?: unknown;
}

/**
 * Returns a human-readable blocker reason when WebUSB is unavailable or
 * forbidden in the current execution context, or `null` when usable.
 * Never calls `requestDevice()` or `getDevices()` and never throws.
 */
export function getWebUsbBlocker(env?: WebUsbEnvLike): string | null {
  try {
    const g = (env ?? globalThis) as WebUsbEnvLike;
    if (g.isSecureContext === false) {
      return "WebUSB requires a secure context (https:// or http://localhost).";
    }

    const nav = g.navigator as { usb?: unknown } | undefined;
    const usb = nav?.usb as Partial<WebUsbApiLike> | undefined;
    if (
      !usb ||
      typeof usb !== "object" ||
      typeof usb.requestDevice !== "function" ||
      typeof usb.getDevices !== "function"
    ) {
      return "WebUSB is not supported by this browser (requires a Chromium-based browser).";
    }

    const doc = g.document as
      | {
          permissionsPolicy?: { allowsFeature?: (feature: string) => boolean };
          featurePolicy?: { allowsFeature?: (feature: string) => boolean };
        }
      | undefined;
    const policy = doc?.permissionsPolicy ?? doc?.featurePolicy;
    if (policy && typeof policy.allowsFeature === "function") {
      try {
        if (!policy.allowsFeature("usb")) {
          return "The page's permissions policy does not allow usb.";
        }
      } catch {
        /* ignore policy probe errors */
      }
    }

    return null;
  } catch {
    return "WebUSB is unavailable in this environment.";
  }
}

/**
 * Returns true strictly when WebUSB is available and permitted in this context.
 */
export function isWebUsbSupported(env?: WebUsbEnvLike): boolean {
  return getWebUsbBlocker(env) === null;
}

function getNavigatorUsb(env?: WebUsbEnvLike): WebUsbApiLike | null {
  if (getWebUsbBlocker(env) !== null) {
    return null;
  }
  try {
    const g = (env ?? globalThis) as WebUsbEnvLike;
    const nav = g.navigator as { usb?: WebUsbApiLike } | undefined;
    return nav?.usb ?? null;
  } catch {
    return null;
  }
}

function hex4(n: number | undefined): string {
  const val = typeof n === "number" && Number.isFinite(n) ? n & 0xffff : 0;
  return val.toString(16).padStart(4, "0");
}

export function formatVmUsbLabel(info?: VmUsbBackendInfo): string {
  if (info?.label && info.label.trim()) {
    return info.label.trim();
  }
  const hasIds =
    typeof info?.vendorId === "number" || typeof info?.productId === "number";
  const prefix = hasIds
    ? `USB ${hex4(info?.vendorId)}:${hex4(info?.productId)}`
    : "USB device";
  const name = info?.productName?.trim();
  return name ? `${prefix} ${name}` : prefix;
}

function deviceVersionOf(device: {
  deviceVersionMajor?: number;
  deviceVersionMinor?: number;
  deviceVersionSubminor?: number;
}): string | undefined {
  if (typeof device.deviceVersionMajor !== "number") {
    return undefined;
  }
  const minor = device.deviceVersionMinor ?? 0;
  const sub = device.deviceVersionSubminor ?? 0;
  return `${device.deviceVersionMajor}.${minor}.${sub}`;
}

export function buildVmUsbDeviceKey(device: {
  vendorId: number;
  productId: number;
  serialNumber?: string | null;
  manufacturerName?: string | null;
  productName?: string | null;
  deviceVersionMajor?: number;
  deviceVersionMinor?: number;
  deviceVersionSubminor?: number;
}): VmUsbDeviceKey {
  return {
    vendorId: device.vendorId,
    productId: device.productId,
    serialNumber: device.serialNumber ?? undefined,
    manufacturerName: device.manufacturerName ?? undefined,
    productName: device.productName ?? undefined,
    deviceVersion: deviceVersionOf(device),
  };
}

export function isSameVmUsbDeviceKey(
  a: VmUsbDeviceKey,
  b: VmUsbDeviceKey,
): boolean {
  return (
    a.vendorId === b.vendorId &&
    a.productId === b.productId &&
    a.serialNumber === b.serialNumber &&
    a.manufacturerName === b.manufacturerName &&
    a.productName === b.productName &&
    a.deviceVersion === b.deviceVersion
  );
}

/**
 * Ensures a Uint8Array is backed by a standalone transferable ArrayBuffer
 * (never a SharedArrayBuffer and never a larger shared backing store).
 */
export function cloneToTransferableUint8Array(data: Uint8Array): Uint8Array {
  if (
    data.buffer instanceof ArrayBuffer &&
    data.byteOffset === 0 &&
    data.byteLength === data.buffer.byteLength
  ) {
    return data;
  }
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  return copy;
}

/**
 * Walks an RPC payload/args structure and returns unique transferable
 * ArrayBuffers for `postMessage(msg, transfer)`. Views backed by
 * SharedArrayBuffer or partial slices are copied to standalone ArrayBuffers
 * only when normalized beforehand via `prepareUsbMessageForTransfer`.
 */
export function extractUsbTransferables(value: unknown): Transferable[] {
  const seen = new Set<ArrayBuffer>();
  const visit = (item: unknown): void => {
    if (!item || typeof item !== "object") {
      return;
    }
    if (item instanceof ArrayBuffer) {
      seen.add(item);
      return;
    }
    if (ArrayBuffer.isView(item)) {
      if (item.buffer instanceof ArrayBuffer) {
        seen.add(item.buffer);
      }
      return;
    }
    if (Array.isArray(item)) {
      for (const el of item) {
        visit(el);
      }
      return;
    }
    const obj = item as Record<string, unknown>;
    for (const key of Object.keys(obj)) {
      visit(obj[key]);
    }
  };
  visit(value);
  return Array.from(seen);
}

/**
 * Normalizes any Uint8Array fields in an RPC value so they own standalone
 * ArrayBuffers safe for zero-copy transfer across MessagePorts.
 */
export function normalizeUsbRpcValue(value: unknown): unknown {
  if (!value || typeof value !== "object") {
    return value;
  }
  if (value instanceof Uint8Array) {
    return cloneToTransferableUint8Array(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => normalizeUsbRpcValue(item));
  }
  const src = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(src)) {
    out[key] = normalizeUsbRpcValue(src[key]);
  }
  return out;
}

function dataViewToUint8Array(
  dv: DataView | null | undefined,
): Uint8Array | undefined {
  if (!dv) {
    return undefined;
  }
  return new Uint8Array(dv.buffer, dv.byteOffset, dv.byteLength);
}

function normalizeTransferStatus(raw: string): VmUsbTransferStatus {
  if (raw === "stall" || raw === "babble") {
    return raw;
  }
  return "ok";
}

function toBufferSource(data: Uint8Array): BufferSource {
  if (data.buffer instanceof ArrayBuffer) {
    return data as Uint8Array<ArrayBuffer>;
  }
  return data.slice();
}

/**
 * Wraps a WebUSB `USBDevice` as a `VmUsbBackendLike`.
 */
export class WebUsbDeviceAdapter implements VmUsbBackendLike {
  readonly device: WebUsbDeviceLike;
  readonly info: VmUsbBackendInfo;
  private readonly usb: WebUsbApiLike | null;

  constructor(device: WebUsbDeviceLike, usb: WebUsbApiLike | null) {
    this.device = device;
    this.usb = usb;
    const baseInfo: VmUsbBackendInfo = {
      vendorId: device.vendorId,
      productId: device.productId,
      serialNumber: device.serialNumber ?? undefined,
      manufacturerName: device.manufacturerName ?? undefined,
      productName: device.productName ?? undefined,
    };
    this.info = {
      ...baseInfo,
      label: formatVmUsbLabel(baseInfo),
    };
  }

  async open(): Promise<void> {
    if (!this.device.opened) {
      await this.device.open();
    }
  }

  async close(): Promise<void> {
    if (this.device.opened) {
      await this.device.close();
    }
  }

  reset(): Promise<void> {
    return this.device.reset();
  }

  async selectConfiguration(value: number): Promise<void> {
    if (this.device.configuration?.configurationValue !== value) {
      await this.device.selectConfiguration(value);
    }
  }

  claimInterface(n: number): Promise<void> {
    return this.device.claimInterface(n);
  }

  releaseInterface(n: number): Promise<void> {
    return this.device.releaseInterface(n);
  }

  selectAlternateInterface(n: number, alt: number): Promise<void> {
    return this.device.selectAlternateInterface(n, alt);
  }

  clearHalt(direction: "in" | "out", endpoint: number): Promise<void> {
    return this.device.clearHalt(direction, endpoint);
  }

  async controlTransferIn(
    setup: VmUsbControlSetup,
    length: number,
  ): Promise<VmUsbInResult> {
    const r = await this.device.controlTransferIn(setup, length);
    return {
      status: normalizeTransferStatus(r.status),
      data: dataViewToUint8Array(r.data),
    };
  }

  async controlTransferOut(
    setup: VmUsbControlSetup,
    data?: Uint8Array,
  ): Promise<VmUsbOutResult> {
    const r = await (data?.length
      ? this.device.controlTransferOut(setup, toBufferSource(data))
      : this.device.controlTransferOut(setup));
    return {
      status: normalizeTransferStatus(r.status),
      bytesWritten: r.bytesWritten,
    };
  }

  async transferIn(endpoint: number, length: number): Promise<VmUsbInResult> {
    const r = await this.device.transferIn(endpoint, length);
    return {
      status: normalizeTransferStatus(r.status),
      data: dataViewToUint8Array(r.data),
    };
  }

  async transferOut(
    endpoint: number,
    data: Uint8Array,
  ): Promise<VmUsbOutResult> {
    const r = await this.device.transferOut(endpoint, toBufferSource(data));
    return {
      status: normalizeTransferStatus(r.status),
      bytesWritten: r.bytesWritten,
    };
  }

  async isochronousTransferIn(
    endpoint: number,
    packetLengths: number[],
  ): Promise<VmUsbIsoInResult> {
    const r = await this.device.isochronousTransferIn(endpoint, packetLengths);
    return {
      packets: r.packets.map((p) => ({
        status: normalizeTransferStatus(p.status),
        data: dataViewToUint8Array(p.data),
      })),
    };
  }

  async isochronousTransferOut(
    endpoint: number,
    data: Uint8Array,
    packetLengths: number[],
  ): Promise<VmUsbIsoOutResult> {
    const r = await this.device.isochronousTransferOut(
      endpoint,
      toBufferSource(data),
      packetLengths,
    );
    return {
      packets: r.packets.map((p) => ({
        status: normalizeTransferStatus(p.status),
        bytesWritten: p.bytesWritten,
      })),
    };
  }

  listen(lost: () => void): () => void {
    const usb = this.usb;
    if (!usb || typeof usb.addEventListener !== "function") {
      return () => {};
    }
    const onDisconnect = (ev: Event) => {
      if (
        (ev as Event & { device?: WebUsbDeviceLike }).device === this.device
      ) {
        lost();
      }
    };
    usb.addEventListener("disconnect", onDisconnect);
    return () => {
      usb.removeEventListener?.("disconnect", onDisconnect);
    };
  }

  async workerKey(): Promise<VmUsbDeviceKey | undefined> {
    const usb = this.usb;
    if (!usb) {
      return undefined;
    }
    const key = buildVmUsbDeviceKey(this.device);
    const devices = await usb.getDevices();
    const matches = devices.filter((d) =>
      isSameVmUsbDeviceKey(buildVmUsbDeviceKey(d), key),
    );
    return matches.length === 1 ? key : undefined;
  }
}

export interface VmUsbAttachResult {
  slot: number;
  label: string;
  runs: "worker" | "owner";
  alreadyAttached?: boolean;
}

export interface VmUsbHostOptions {
  env?: WebUsbEnvLike;
}

interface TrackedBackend {
  backendId: number;
  backend: VmUsbBackendLike;
  info: VmUsbBackendInfo;
  rawDevice?: WebUsbDeviceLike;
  slot?: number;
  runs?: "worker" | "owner";
  unlisten?: () => void;
}

interface PendingRequest<T> {
  resolve: (val: T) => void;
  reject: (err: Error) => void;
}

/**
 * Main-thread coordinator for WebVM USB (`kwusb`).
 *
 * Security invariants:
 * - Never calls `navigator.usb.requestDevice()` or `getDevices()` on
 *   construction or VM boot.
 * - Never auto-attaches previously granted devices on boot.
 * - All browser prompts originate strictly from explicit user clicks calling
 *   `requestAndAttachDevice()`.
 */
export class VmUsbHost {
  readonly connected = new State<boolean>(false);
  readonly probed = new State<boolean>(false);
  readonly portsCount = new State<number>(0);
  readonly ports = new State<VmUsbPortState[]>([]);
  readonly busy = new State<boolean>(false);
  readonly lastError = new State<string | null>(null);

  private readonly env?: WebUsbEnvLike;
  private port: MessagePort | null = null;
  private nextRequestId = 1;
  private nextBackendId = 1;
  private readonly backends = new Map<number, TrackedBackend>();
  private readonly pendingAttaches = new Map<
    number,
    PendingRequest<{ slot: number; runs: "worker" | "owner" }>
  >();
  private readonly pendingDetaches = new Map<number, PendingRequest<void>>();

  constructor(options: VmUsbHostOptions = {}) {
    this.env = options.env;
  }

  getBlocker(): string | null {
    return getWebUsbBlocker(this.env);
  }

  isSupported(): boolean {
    return isWebUsbSupported(this.env);
  }

  attachMessagePort(port: MessagePort, meta?: VmUsbConnectionMeta): void {
    this.dispose();
    this.port = port;
    this.portsCount.set(meta?.ports ?? 0);
    this.lastError.set(null);
    this.connected.set(true);

    port.onmessage = (ev: MessageEvent<VmUsbWorkerToMainMessage>) => {
      this.handleWorkerMessage(ev?.data);
    };
    port.start?.();
  }

  dispose(): void {
    const port = this.port;
    this.port = null;

    if (port) {
      try {
        port.onmessage = null;
        port.close?.();
      } catch {
        /* ignore port close failures */
      }
    }

    for (const req of this.pendingAttaches.values()) {
      req.reject(new Error("WebVM USB connection closed."));
    }
    this.pendingAttaches.clear();

    for (const req of this.pendingDetaches.values()) {
      req.reject(new Error("WebVM USB connection closed."));
    }
    this.pendingDetaches.clear();

    for (const entry of this.backends.values()) {
      try {
        entry.unlisten?.();
      } catch {
        /* ignore unlisten failures */
      }
    }
    this.backends.clear();

    this.connected.set(false);
    this.probed.set(false);
    this.portsCount.set(0);
    this.ports.set([]);
    this.busy.set(false);
  }

  /**
   * Explicitly invokes Chromium's WebUSB chooser in response to a user gesture
   * and attaches the selected device to the WebVM `kwusb` root hub.
   * Returns `null` when the user cancels the chooser.
   */
  async requestAndAttachDevice(
    filters: unknown[] = [],
  ): Promise<VmUsbAttachResult | null> {
    const blocker = this.getBlocker();
    if (blocker) {
      const err = new Error(blocker);
      this.lastError.set(err.message);
      throw err;
    }
    if (!this.port || !this.connected.get()) {
      const err = new Error("WebVM USB controller is not connected.");
      this.lastError.set(err.message);
      throw err;
    }
    const usb = getNavigatorUsb(this.env);
    if (!usb) {
      const err = new Error("WebUSB is unavailable in this browser.");
      this.lastError.set(err.message);
      throw err;
    }

    let device: WebUsbDeviceLike;
    try {
      device = await usb.requestDevice({ filters });
    } catch (err) {
      if ((err as { name?: string } | null)?.name === "NotFoundError") {
        return null;
      }
      const message = err instanceof Error ? err.message : String(err);
      this.lastError.set(message);
      throw err;
    }

    // Avoid re-attaching a device already connected to a slot.
    for (const entry of this.backends.values()) {
      if (entry.rawDevice === device && typeof entry.slot === "number") {
        return {
          slot: entry.slot,
          label: formatVmUsbLabel(entry.info),
          runs: entry.runs ?? "owner",
          alreadyAttached: true,
        };
      }
    }

    const adapter = new WebUsbDeviceAdapter(device, usb);
    let workerKey: VmUsbDeviceKey | undefined;
    try {
      workerKey = await adapter.workerKey();
    } catch {
      workerKey = undefined;
    }

    return this.attachTrackedBackend(adapter, {
      workerKey,
      rawDevice: device,
    });
  }

  /**
   * Attaches any custom or virtual `VmUsbBackendLike` directly from client-side
   * JavaScript to the WebVM `kwusb` root hub (proxied in `"owner"` mode).
   */
  async attachBackend(
    backend: VmUsbBackendLike,
    opts?: { slot?: number; speed?: VmUsbSpeed },
  ): Promise<VmUsbAttachResult> {
    if (!this.port || !this.connected.get()) {
      const err = new Error("WebVM USB controller is not connected.");
      this.lastError.set(err.message);
      throw err;
    }
    return this.attachTrackedBackend(backend, {
      slot: opts?.slot,
      speed: opts?.speed,
    });
  }

  /**
   * Detaches the USB device in `slot` from the guest and optionally calls
   * `device.forget()` to revoke the browser's persistent origin grant.
   */
  async detachSlot(slot: number, opts?: { forget?: boolean }): Promise<void> {
    if (!this.port || !this.connected.get()) {
      return;
    }

    const requestId = this.nextRequestId++;
    this.busy.set(true);
    this.lastError.set(null);

    try {
      await new Promise<void>((resolve, reject) => {
        this.pendingDetaches.set(requestId, { resolve, reject });
        this.postToWorker({ type: "usb-detach", requestId, slot });
      });

      const entry = this.findBackendBySlot(slot);
      if (entry) {
        this.removeBackend(entry.backendId);
        if (opts?.forget && entry.rawDevice?.forget) {
          await entry.rawDevice.forget().catch(() => {});
        }
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.lastError.set(message);
      throw err;
    } finally {
      this.busy.set(false);
    }
  }

  private async attachTrackedBackend(
    backend: VmUsbBackendLike,
    opts: {
      workerKey?: VmUsbDeviceKey;
      rawDevice?: WebUsbDeviceLike;
      slot?: number;
      speed?: VmUsbSpeed;
    },
  ): Promise<VmUsbAttachResult> {
    const backendId = this.nextBackendId++;
    const info: VmUsbBackendInfo = {
      ...backend.info,
      label: formatVmUsbLabel(backend.info),
    };
    const tracked: TrackedBackend = {
      backendId,
      backend,
      info,
      rawDevice: opts.rawDevice,
    };

    if (typeof backend.listen === "function") {
      try {
        tracked.unlisten = backend.listen(() => {
          this.handleBackendLost(backendId);
        });
      } catch {
        /* ignore listen setup failures */
      }
    }

    this.backends.set(backendId, tracked);

    const requestId = this.nextRequestId++;
    this.busy.set(true);
    this.lastError.set(null);

    try {
      const result = await new Promise<{
        slot: number;
        runs: "worker" | "owner";
      }>((resolve, reject) => {
        this.pendingAttaches.set(requestId, { resolve, reject });
        this.postToWorker({
          type: "usb-attach",
          requestId,
          backendId,
          info,
          ...(opts.workerKey ? { workerKey: opts.workerKey } : {}),
          ...(typeof opts.slot === "number" ? { slot: opts.slot } : {}),
          ...(opts.speed ? { speed: opts.speed } : {}),
        });
      });

      tracked.slot = result.slot;
      tracked.runs = result.runs;

      return {
        slot: result.slot,
        label: info.label ?? formatVmUsbLabel(info),
        runs: result.runs,
      };
    } catch (err) {
      this.removeBackend(backendId);
      const message = err instanceof Error ? err.message : String(err);
      this.lastError.set(message);
      throw err;
    } finally {
      this.busy.set(false);
    }
  }

  private findBackendBySlot(slot: number): TrackedBackend | undefined {
    for (const entry of this.backends.values()) {
      if (entry.slot === slot) {
        return entry;
      }
    }
    return undefined;
  }

  private removeBackend(backendId: number): void {
    const entry = this.backends.get(backendId);
    if (!entry) {
      return;
    }
    this.backends.delete(backendId);
    try {
      entry.unlisten?.();
    } catch {
      /* ignore unlisten failures */
    }
  }

  private handleBackendLost(backendId: number): void {
    const entry = this.backends.get(backendId);
    if (!entry) {
      return;
    }
    this.postToWorker({ type: "usb-backend-lost", backendId });
    this.removeBackend(backendId);
  }

  private postToWorker(msg: VmUsbMainToWorkerMessage): void {
    const port = this.port;
    if (!port) {
      return;
    }
    const normalized = normalizeUsbRpcValue(msg) as VmUsbMainToWorkerMessage;
    const transfer = extractUsbTransferables(normalized);
    try {
      if (transfer.length > 0) {
        port.postMessage(normalized, transfer);
      } else {
        port.postMessage(normalized);
      }
    } catch {
      /* ignore closed port */
    }
  }

  private handleWorkerMessage(
    msg: VmUsbWorkerToMainMessage | undefined | null,
  ): void {
    if (!msg || typeof msg !== "object") {
      return;
    }

    switch (msg.type) {
      case "usb-state": {
        this.portsCount.set(msg.ports);
        this.probed.set(msg.probed);
        this.ports.set(msg.states);

        const activeSlots = new Set<number>();
        for (const st of msg.states) {
          if (st.attached) {
            activeSlots.add(st.slot);
            if (typeof st.backendId === "number") {
              const entry = this.backends.get(st.backendId);
              if (entry) {
                entry.slot = st.slot;
                entry.runs = st.runs === "worker" ? "worker" : "owner";
              }
            }
          }
        }
        // Clean up tracked backends whose slots are no longer attached
        for (const entry of Array.from(this.backends.values())) {
          if (typeof entry.slot === "number" && !activeSlots.has(entry.slot)) {
            this.removeBackend(entry.backendId);
          }
        }
        return;
      }

      case "usb-attach-result": {
        const pending = this.pendingAttaches.get(msg.requestId);
        if (!pending) {
          return;
        }
        this.pendingAttaches.delete(msg.requestId);
        if (msg.ok) {
          pending.resolve({ slot: msg.slot, runs: msg.runs });
        } else {
          pending.reject(
            new Error(msg.error || "Failed to attach USB device."),
          );
        }
        return;
      }

      case "usb-detach-result": {
        const pending = this.pendingDetaches.get(msg.requestId);
        if (!pending) {
          return;
        }
        this.pendingDetaches.delete(msg.requestId);
        if (msg.ok) {
          pending.resolve();
        } else {
          pending.reject(
            new Error(msg.error || "Failed to detach USB device."),
          );
        }
        return;
      }

      case "usb-call": {
        void this.handleRpcCall(msg);
        return;
      }

      case "usb-closed": {
        this.dispose();
        return;
      }
    }
  }

  private async handleRpcCall(
    msg: Extract<VmUsbWorkerToMainMessage, { type: "usb-call" }>,
  ): Promise<void> {
    const entry = this.backends.get(msg.backendId);
    if (!entry) {
      this.postToWorker({
        type: "usb-call-result",
        callId: msg.callId,
        ok: false,
        error: "USB backend is no longer available.",
        errorName: "NotFoundError",
      });
      return;
    }

    const fn = (entry.backend as unknown as Record<string, unknown>)[msg.op];
    if (typeof fn !== "function") {
      this.postToWorker({
        type: "usb-call-result",
        callId: msg.callId,
        ok: false,
        error: `USB backend does not implement ${msg.op}.`,
        errorName: "NotSupportedError",
      });
      return;
    }

    try {
      const value = await fn.apply(entry.backend, msg.args);
      this.postToWorker({
        type: "usb-call-result",
        callId: msg.callId,
        ok: true,
        value,
      });
    } catch (err) {
      const e = err as { message?: string; name?: string } | null;
      this.postToWorker({
        type: "usb-call-result",
        callId: msg.callId,
        ok: false,
        error: e?.message ?? String(err),
        errorName: typeof e?.name === "string" ? e.name : undefined,
      });
    }
  }
}

let sharedVmUsbHost: VmUsbHost | null = null;

export function getSharedVmUsbHost(): VmUsbHost {
  if (!sharedVmUsbHost) {
    sharedVmUsbHost = new VmUsbHost();
  }
  return sharedVmUsbHost;
}

export function resetSharedVmUsbHostForTests(host?: VmUsbHost | null): void {
  sharedVmUsbHost?.dispose();
  sharedVmUsbHost = host ?? null;
}
