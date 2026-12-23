// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 ShadowClaw contributors

import { State } from "./signals.js";

export const GATT_PROP_BROADCAST = 0x01;
export const GATT_PROP_READ = 0x02;
export const GATT_PROP_WRITE_NO_RESPONSE = 0x04;
export const GATT_PROP_WRITE = 0x08;
export const GATT_PROP_NOTIFY = 0x10;
export const GATT_PROP_INDICATE = 0x20;
export const GATT_PROP_SIGNED_WRITE = 0x40;
export const GATT_PROP_EXTENDED = 0x80;

const BT_BASE_SUFFIX = "-0000-1000-8000-00805f9b34fb";

/**
 * Normalizes a 16-bit number, 32-bit number, short hex string (`"180d"`,
 * `"0x180d"`), or 128-bit UUID string into canonical lowercase 128-bit format.
 */
export function canonicalizeBluetoothUuid(u: string | number): string {
  if (typeof u === "number") {
    return (u >>> 0).toString(16).padStart(8, "0") + BT_BASE_SUFFIX;
  }
  const s = u.trim().toLowerCase().replace(/^0x/, "");
  if (/^[0-9a-f]{4}$/.test(s)) {
    return `0000${s}${BT_BASE_SUFFIX}`;
  }
  if (/^[0-9a-f]{8}$/.test(s)) {
    return `${s}${BT_BASE_SUFFIX}`;
  }
  if (
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(s)
  ) {
    return s;
  }
  throw new Error(`Invalid Bluetooth UUID: ${u}`);
}

/**
 * Chromium's blocklisted GATT services (HID, FIDO, unauthenticated DFU/OAD).
 */
export const WEB_BLUETOOTH_BLOCKLIST: ReadonlySet<string> = new Set([
  canonicalizeBluetoothUuid(0x1812), // Human Interface Device
  canonicalizeBluetoothUuid(0xfffd), // FIDO
  canonicalizeBluetoothUuid(0xfe59), // Nordic Secure DFU
  "00001530-1212-efde-1523-785feabcd123", // Nordic legacy DFU
  "f000ffc0-0451-4000-b000-000000000000", // TI OAD
  "00060000-f8ce-11e4-abf4-0002a5d5c51b", // Cypress bootloader
]);

/**
 * Standard Bluetooth SIG services (0x1800–0x185f) plus common hobby-board
 * vendor services, excluding Chromium's blocklisted services.
 */
export const DEFAULT_WEB_BLUETOOTH_SERVICES: readonly string[] = [
  ...Array.from({ length: 0x60 }, (_, i) =>
    canonicalizeBluetoothUuid(0x1800 + i),
  ),
  "6e400001-b5a3-f393-e0a9-e50e24dcca9e", // Nordic UART Service
  canonicalizeBluetoothUuid(0xffe0),
  canonicalizeBluetoothUuid(0xfff0),
].filter((u) => !WEB_BLUETOOTH_BLOCKLIST.has(u));

/**
 * Parses a comma/whitespace-separated list of GATT service UUIDs, returning
 * valid deduplicated non-blocklisted canonical UUIDs and any invalid tokens.
 */
export function parseBluetoothServiceUuids(raw: string): {
  uuids: string[];
  invalid: string[];
} {
  const uuids: string[] = [];
  const invalid: string[] = [];
  const seen = new Set<string>();
  const tokens = raw
    .split(/[\s,;]+/)
    .map((t) => t.trim())
    .filter(Boolean);
  for (const token of tokens) {
    try {
      const canonical = canonicalizeBluetoothUuid(token);
      if (WEB_BLUETOOTH_BLOCKLIST.has(canonical)) {
        invalid.push(token);
        continue;
      }
      if (!seen.has(canonical)) {
        seen.add(canonical);
        uuids.push(canonical);
      }
    } catch {
      invalid.push(token);
    }
  }
  return { uuids, invalid };
}

export type VmBtGattErrorKind =
  | "read-not-permitted"
  | "write-not-permitted"
  | "insufficient-authentication"
  | "insufficient-authorization"
  | "insufficient-encryption"
  | "invalid-offset"
  | "invalid-length"
  | "not-supported"
  | "disconnected"
  | "failed";

export function classifyGattDomError(
  err: unknown,
  op: "read" | "write" | "other",
): { kind: VmBtGattErrorKind; message: string } {
  const e = err as { name?: string; message?: string; kind?: string } | null;
  const name = typeof e?.name === "string" ? e.name : "";
  const message =
    typeof e?.message === "string" ? e.message : String(err ?? "GATT error");
  const lower = message.toLowerCase();
  const denied: VmBtGattErrorKind =
    op === "read"
      ? "read-not-permitted"
      : op === "write"
        ? "write-not-permitted"
        : "not-supported";

  if (
    lower.includes("server is disconnected") ||
    lower.includes("no longer in range") ||
    (name === "NetworkError" && lower.includes("disconnected"))
  ) {
    return { kind: "disconnected", message };
  }
  if (name === "SecurityError") {
    if (lower.includes("exclude-reads")) {
      return { kind: "read-not-permitted", message };
    }
    if (lower.includes("exclude-writes")) {
      return { kind: "write-not-permitted", message };
    }
    if (lower.includes("encrypt")) {
      return { kind: "insufficient-encryption", message };
    }
    if (lower.includes("not paired") || lower.includes("authenticat")) {
      return { kind: "insufficient-authentication", message };
    }
    if (lower.includes("not authorized") || lower.includes("authoriz")) {
      return { kind: "insufficient-authorization", message };
    }
    return { kind: denied, message };
  }
  if (lower.includes("not permitted")) {
    return { kind: denied, message };
  }
  if (lower.includes("encrypt")) {
    return { kind: "insufficient-encryption", message };
  }
  if (lower.includes("not paired") || lower.includes("authenticat")) {
    return { kind: "insufficient-authentication", message };
  }
  if (lower.includes("not authorized") || lower.includes("authoriz")) {
    return { kind: "insufficient-authorization", message };
  }
  if (
    name === "InvalidModificationError" ||
    lower.includes("invalid attribute length") ||
    lower.includes("can't exceed")
  ) {
    return { kind: "invalid-length", message };
  }
  if (lower.includes("invalid offset")) {
    return { kind: "invalid-offset", message };
  }
  if (name === "NotSupportedError" || lower.includes("not supported")) {
    return { kind: "not-supported", message };
  }
  return { kind: "failed", message };
}

export interface VmBtDeviceInfo {
  id: string;
  name?: string;
  uuids?: string[];
  rssi?: number;
  txPower?: number;
  seen?: boolean;
}

export interface VmBtGattDescriptorInfo {
  uuid: string;
}

export interface VmBtGattCharacteristicInfo {
  uuid: string;
  properties: number;
  descriptors: VmBtGattDescriptorInfo[];
}

export interface VmBtGattServiceInfo {
  uuid: string;
  primary: boolean;
  characteristics: VmBtGattCharacteristicInfo[];
  includes?: number[];
}

export interface VmBtGattPath {
  service: number;
  char: number;
  desc?: number;
}

export interface VmBtConnectionMeta {
  connectionId: string;
  engine: "unkernel";
  address?: string;
}

export interface VmBtVirtualConnectionLike {
  discover(): Promise<VmBtGattServiceInfo[]>;
  read(path: VmBtGattPath): Promise<Uint8Array>;
  write(
    path: VmBtGattPath,
    value: Uint8Array,
    withResponse: boolean,
  ): Promise<void>;
  subscribe(path: VmBtGattPath, on: boolean): Promise<void>;
  onNotify(
    listener: (path: VmBtGattPath, value: Uint8Array) => void,
  ): () => void;
  onDisconnect(listener: () => void): () => void;
  disconnect(): void;
}

export type VmBtRpcOp =
  "connect" | "discover" | "read" | "write" | "subscribe" | "disconnect";

export type VmBtMainToWorkerMessage =
  | { type: "bt-device-added"; device: VmBtDeviceInfo }
  | { type: "bt-device-removed"; id: string }
  | {
      type: "bt-notify";
      connId: number;
      path: VmBtGattPath;
      value: Uint8Array;
    }
  | { type: "bt-disconnected"; connId: number }
  | { type: "bt-rpc-result"; callId: number; ok: true; value?: unknown }
  | {
      type: "bt-rpc-result";
      callId: number;
      ok: false;
      kind: VmBtGattErrorKind;
      error: string;
    };

export type VmBtWorkerToMainMessage =
  | {
      type: "bt-state";
      probed: boolean;
      attached: boolean;
      address: string | null;
      scanning: boolean;
      connectedIds: string[];
    }
  | { type: "bt-scan"; on: boolean }
  | {
      type: "bt-rpc";
      callId: number;
      op: VmBtRpcOp;
      args: unknown[];
    }
  | { type: "bt-closed" };

export interface WebBluetoothPropertiesLike {
  readonly broadcast: boolean;
  readonly read: boolean;
  readonly writeWithoutResponse: boolean;
  readonly write: boolean;
  readonly notify: boolean;
  readonly indicate: boolean;
  readonly authenticatedSignedWrites: boolean;
  readonly reliableWrite: boolean;
  readonly writableAuxiliaries: boolean;
}

export interface WebBluetoothDescriptorLike {
  readonly uuid: string;
  readValue(): Promise<DataView>;
  writeValue(value: BufferSource): Promise<void>;
}

export interface WebBluetoothCharacteristicLike extends EventTarget {
  readonly uuid: string;
  readonly properties: WebBluetoothPropertiesLike;
  readonly value?: DataView | null;
  getDescriptors(): Promise<WebBluetoothDescriptorLike[]>;
  readValue(): Promise<DataView>;
  writeValue?(value: BufferSource): Promise<void>;
  writeValueWithResponse?(value: BufferSource): Promise<void>;
  writeValueWithoutResponse?(value: BufferSource): Promise<void>;
  startNotifications(): Promise<WebBluetoothCharacteristicLike>;
  stopNotifications(): Promise<WebBluetoothCharacteristicLike>;
}

export interface WebBluetoothServiceLike {
  readonly uuid: string;
  readonly isPrimary: boolean;
  getCharacteristics(): Promise<WebBluetoothCharacteristicLike[]>;
}

export interface WebBluetoothServerLike {
  readonly connected: boolean;
  connect(): Promise<WebBluetoothServerLike>;
  disconnect(): void;
  getPrimaryServices(): Promise<WebBluetoothServiceLike[]>;
}

export interface WebBluetoothDeviceLike extends EventTarget {
  readonly id: string;
  readonly name?: string | null;
  readonly gatt?: WebBluetoothServerLike | null;
  forget?(): Promise<void>;
}

export interface WebBluetoothApiLike extends EventTarget {
  requestDevice(options: {
    acceptAllDevices?: boolean;
    filters?: unknown[];
    optionalServices?: Array<string | number>;
  }): Promise<WebBluetoothDeviceLike>;
  getDevices?(): Promise<WebBluetoothDeviceLike[]>;
  getAvailability?(): Promise<boolean>;
}

export interface WebBluetoothEnvLike {
  isSecureContext?: unknown;
  navigator?: unknown;
  document?: unknown;
}

/**
 * Returns a human-readable blocker reason when Web Bluetooth is unavailable
 * or blocked in the current context, or `null` when usable.
 * Never invokes `requestDevice()`, `getDevices()`, or `getAvailability()`.
 */
export function getWebBluetoothBlocker(
  env?: WebBluetoothEnvLike,
): string | null {
  try {
    const g = (env ?? globalThis) as WebBluetoothEnvLike;
    if (g.isSecureContext === false) {
      return "Web Bluetooth requires a secure context (https:// or http://localhost).";
    }

    const nav = g.navigator as { bluetooth?: unknown } | undefined;
    const bt = nav?.bluetooth as Partial<WebBluetoothApiLike> | undefined;
    if (
      !bt ||
      typeof bt !== "object" ||
      typeof bt.requestDevice !== "function"
    ) {
      return "Web Bluetooth is not supported by this browser (requires a Chromium-based browser).";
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
        if (!policy.allowsFeature("bluetooth")) {
          return "The page's permissions policy does not allow bluetooth.";
        }
      } catch {
        /* ignore policy probe errors */
      }
    }

    return null;
  } catch {
    return "Web Bluetooth is unavailable in this environment.";
  }
}

export function isWebBluetoothSupported(env?: WebBluetoothEnvLike): boolean {
  return getWebBluetoothBlocker(env) === null;
}

function getNavigatorBluetooth(
  env?: WebBluetoothEnvLike,
): WebBluetoothApiLike | null {
  if (getWebBluetoothBlocker(env) !== null) {
    return null;
  }
  try {
    const g = (env ?? globalThis) as WebBluetoothEnvLike;
    const nav = g.navigator as { bluetooth?: WebBluetoothApiLike } | undefined;
    return nav?.bluetooth ?? null;
  } catch {
    return null;
  }
}

function copyDataView(dv: DataView): Uint8Array {
  return new Uint8Array(
    dv.buffer.slice(dv.byteOffset, dv.byteOffset + dv.byteLength),
  );
}

function cloneStandaloneUint8(data: Uint8Array): Uint8Array {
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

function charPropsMask(p: WebBluetoothPropertiesLike): number {
  let mask = 0;
  if (p.broadcast) mask |= GATT_PROP_BROADCAST;
  if (p.read) mask |= GATT_PROP_READ;
  if (p.writeWithoutResponse) mask |= GATT_PROP_WRITE_NO_RESPONSE;
  if (p.write) mask |= GATT_PROP_WRITE;
  if (p.notify) mask |= GATT_PROP_NOTIFY;
  if (p.indicate) mask |= GATT_PROP_INDICATE;
  if (p.authenticatedSignedWrites) mask |= GATT_PROP_SIGNED_WRITE;
  if (p.reliableWrite || p.writableAuxiliaries) mask |= GATT_PROP_EXTENDED;
  return mask;
}

function toBufferSource(data: Uint8Array): BufferSource {
  if (data.buffer instanceof ArrayBuffer) {
    return data as Uint8Array<ArrayBuffer>;
  }
  return data.slice();
}

interface DiscoveredTree {
  services: Array<{
    chars: Array<{
      char: WebBluetoothCharacteristicLike;
      descs: WebBluetoothDescriptorLike[];
    }>;
  }>;
}

class WebBluetoothGattConnection implements VmBtVirtualConnectionLike {
  private readonly device: WebBluetoothDeviceLike;
  private readonly server: WebBluetoothServerLike;
  private tree: DiscoveredTree | null = null;
  private readonly notifyListeners = new Set<
    (path: VmBtGattPath, value: Uint8Array) => void
  >();
  private readonly disconnectListeners = new Set<() => void>();
  private readonly charCleanups = new Map<string, () => void>();
  private readonly onDeviceDisconnect: () => void;
  private disconnected = false;

  constructor(device: WebBluetoothDeviceLike, server: WebBluetoothServerLike) {
    this.device = device;
    this.server = server;
    this.onDeviceDisconnect = () => {
      if (this.disconnected) return;
      this.disconnected = true;
      this.cleanupChars();
      for (const l of Array.from(this.disconnectListeners)) {
        try {
          l();
        } catch {
          /* ignore */
        }
      }
      this.disconnectListeners.clear();
    };
    this.device.addEventListener(
      "gattserverdisconnected",
      this.onDeviceDisconnect,
    );
  }

  async discover(): Promise<VmBtGattServiceInfo[]> {
    const services = await this.server.getPrimaryServices();
    const outServices: VmBtGattServiceInfo[] = [];
    const tree: DiscoveredTree = { services: [] };

    for (const svc of services) {
      const chars = await svc.getCharacteristics();
      const outChars: VmBtGattCharacteristicInfo[] = [];
      const treeChars: DiscoveredTree["services"][number]["chars"] = [];

      for (const ch of chars) {
        let descs: WebBluetoothDescriptorLike[] = [];
        try {
          descs = await ch.getDescriptors();
        } catch {
          descs = [];
        }
        outChars.push({
          uuid: canonicalizeBluetoothUuid(ch.uuid),
          properties: charPropsMask(ch.properties),
          descriptors: descs.map((d) => ({
            uuid: canonicalizeBluetoothUuid(d.uuid),
          })),
        });
        treeChars.push({ char: ch, descs });
      }

      outServices.push({
        uuid: canonicalizeBluetoothUuid(svc.uuid),
        primary: svc.isPrimary,
        characteristics: outChars,
      });
      tree.services.push({ chars: treeChars });
    }

    this.tree = tree;
    return outServices;
  }

  async read(path: VmBtGattPath): Promise<Uint8Array> {
    const node = this.resolvePath(path);
    if (typeof path.desc === "number") {
      const desc = node.descs[path.desc];
      if (!desc) {
        throw new Error("Descriptor not found.");
      }
      return copyDataView(await desc.readValue());
    }
    return copyDataView(await node.char.readValue());
  }

  async write(
    path: VmBtGattPath,
    value: Uint8Array,
    withResponse: boolean,
  ): Promise<void> {
    const node = this.resolvePath(path);
    const src = toBufferSource(value);
    if (typeof path.desc === "number") {
      const desc = node.descs[path.desc];
      if (!desc) {
        throw new Error("Descriptor not found.");
      }
      await desc.writeValue(src);
      return;
    }
    if (
      withResponse &&
      typeof node.char.writeValueWithResponse === "function"
    ) {
      await node.char.writeValueWithResponse(src);
      return;
    }
    if (
      !withResponse &&
      typeof node.char.writeValueWithoutResponse === "function"
    ) {
      await node.char.writeValueWithoutResponse(src);
      return;
    }
    if (typeof node.char.writeValue === "function") {
      await node.char.writeValue(src);
      return;
    }
    throw Object.assign(new Error("Write is not supported."), {
      name: "NotSupportedError",
    });
  }

  async subscribe(path: VmBtGattPath, on: boolean): Promise<void> {
    const node = this.resolvePath(path);
    const key = `${path.service}:${path.char}`;
    if (!on) {
      this.charCleanups.get(key)?.();
      this.charCleanups.delete(key);
      await node.char.stopNotifications().catch(() => {});
      return;
    }

    if (!this.charCleanups.has(key)) {
      const handler = () => {
        const val = node.char.value;
        if (!val) return;
        const bytes = copyDataView(val);
        for (const l of Array.from(this.notifyListeners)) {
          try {
            l({ service: path.service, char: path.char }, bytes);
          } catch {
            /* ignore notify error */
          }
        }
      };
      node.char.addEventListener("characteristicvaluechanged", handler);
      this.charCleanups.set(key, () => {
        node.char.removeEventListener("characteristicvaluechanged", handler);
      });
    }

    await node.char.startNotifications();
  }

  onNotify(
    listener: (path: VmBtGattPath, value: Uint8Array) => void,
  ): () => void {
    this.notifyListeners.add(listener);
    return () => {
      this.notifyListeners.delete(listener);
    };
  }

  onDisconnect(listener: () => void): () => void {
    this.disconnectListeners.add(listener);
    return () => {
      this.disconnectListeners.delete(listener);
    };
  }

  disconnect(): void {
    if (this.disconnected) return;
    this.disconnected = true;
    this.cleanupChars();
    this.device.removeEventListener(
      "gattserverdisconnected",
      this.onDeviceDisconnect,
    );
    try {
      this.server.disconnect();
    } catch {
      /* ignore disconnect errors */
    }
    this.notifyListeners.clear();
    this.disconnectListeners.clear();
  }

  private resolvePath(path: VmBtGattPath) {
    const node = this.tree?.services[path.service]?.chars[path.char];
    if (!node) {
      throw new Error("Characteristic not found.");
    }
    return node;
  }

  private cleanupChars(): void {
    for (const cleanup of this.charCleanups.values()) {
      cleanup();
    }
    this.charCleanups.clear();
  }
}

interface TrackedDevice {
  info: VmBtDeviceInfo;
  rawDevice?: WebBluetoothDeviceLike;
  virtualConnect?: () => Promise<VmBtVirtualConnectionLike>;
}

interface ActiveConnection {
  connId: number;
  deviceId: string;
  conn: VmBtVirtualConnectionLike;
  unsubNotify: () => void;
  unsubDisconnect: () => void;
}

export interface VmBluetoothHostOptions {
  env?: WebBluetoothEnvLike;
}

/**
 * Main-thread coordinator for WebVM Bluetooth (`kwbt`).
 *
 * Security invariants:
 * - Never calls `navigator.bluetooth.requestDevice()`, `getDevices()`, or
 *   `getAvailability()` on construction or VM boot.
 * - Never auto-attaches previously granted devices on boot.
 * - All browser prompts originate strictly from explicit user clicks calling
 *   `requestAndAddDevice()`.
 */
export class VmBluetoothHost {
  readonly connected = new State<boolean>(false);
  readonly probed = new State<boolean>(false);
  readonly attached = new State<boolean>(false);
  readonly address = new State<string | null>(null);
  readonly scanning = new State<boolean>(false);
  readonly connectedIds = new State<string[]>([]);
  readonly devices = new State<VmBtDeviceInfo[]>([]);
  readonly customServices = new State<string[]>([]);
  readonly busy = new State<boolean>(false);
  readonly lastError = new State<string | null>(null);

  private readonly env?: WebBluetoothEnvLike;
  private port: MessagePort | null = null;
  private nextConnId = 1;
  private readonly trackedDevices = new Map<string, TrackedDevice>();
  private readonly activeConns = new Map<number, ActiveConnection>();

  constructor(options: VmBluetoothHostOptions = {}) {
    this.env = options.env;
  }

  getBlocker(): string | null {
    return getWebBluetoothBlocker(this.env);
  }

  isSupported(): boolean {
    return isWebBluetoothSupported(this.env);
  }

  setCustomServices(rawOrList: string | readonly string[]): {
    uuids: string[];
    invalid: string[];
  } {
    const raw =
      typeof rawOrList === "string" ? rawOrList : rawOrList.join(", ");
    const parsed = parseBluetoothServiceUuids(raw);
    this.customServices.set(parsed.uuids);
    return parsed;
  }

  attachMessagePort(port: MessagePort, meta?: VmBtConnectionMeta): void {
    this.dispose();
    this.port = port;
    this.lastError.set(null);
    if (meta?.address) {
      this.address.set(meta.address);
    }
    this.connected.set(true);

    port.onmessage = (ev: MessageEvent<VmBtWorkerToMainMessage>) => {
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
        /* ignore close errors */
      }
    }

    for (const active of Array.from(this.activeConns.values())) {
      this.teardownConnection(active);
    }
    this.activeConns.clear();
    this.trackedDevices.clear();

    this.connected.set(false);
    this.probed.set(false);
    this.attached.set(false);
    this.address.set(null);
    this.scanning.set(false);
    this.connectedIds.set([]);
    this.devices.set([]);
    this.busy.set(false);
  }

  /**
   * Explicitly invokes Chromium's Web Bluetooth chooser from a user gesture and
   * registers the chosen BLE peripheral with the guest's `VirtualLeController`.
   * Returns `null` when the user cancels the chooser.
   */
  async requestAndAddDevice(
    extraServices: readonly string[] = [],
  ): Promise<VmBtDeviceInfo | null> {
    const blocker = this.getBlocker();
    if (blocker) {
      const err = new Error(blocker);
      this.lastError.set(err.message);
      throw err;
    }
    if (!this.port || !this.connected.get()) {
      const err = new Error("WebVM Bluetooth controller is not connected.");
      this.lastError.set(err.message);
      throw err;
    }
    const bt = getNavigatorBluetooth(this.env);
    if (!bt) {
      const err = new Error("Web Bluetooth is unavailable in this browser.");
      this.lastError.set(err.message);
      throw err;
    }

    const optionalSet = new Set<string>(DEFAULT_WEB_BLUETOOTH_SERVICES);
    for (const svc of [...this.customServices.get(), ...extraServices]) {
      try {
        const canonical = canonicalizeBluetoothUuid(svc);
        if (!WEB_BLUETOOTH_BLOCKLIST.has(canonical)) {
          optionalSet.add(canonical);
        }
      } catch {
        /* ignore invalid entries */
      }
    }

    this.busy.set(true);
    this.lastError.set(null);

    try {
      const device = await bt.requestDevice({
        acceptAllDevices: true,
        optionalServices: Array.from(optionalSet),
      });
      const info: VmBtDeviceInfo = {
        id: device.id,
        ...(device.name ? { name: device.name } : {}),
        seen: false,
      };
      this.trackedDevices.set(device.id, { info, rawDevice: device });
      this.syncDevicesSignal();
      this.postToWorker({ type: "bt-device-added", device: info });
      return info;
    } catch (err) {
      if ((err as { name?: string } | null)?.name === "NotFoundError") {
        return null;
      }
      const message = err instanceof Error ? err.message : String(err);
      this.lastError.set(message);
      throw err;
    } finally {
      this.busy.set(false);
    }
  }

  /**
   * Registers a client-side JavaScript virtual BLE peripheral so guest tools
   * (`bluetoothctl`, `bleak`, BlueZ) can scan and connect to it without
   * physical hardware.
   */
  attachVirtualDevice(
    info: VmBtDeviceInfo,
    connectFn: () => Promise<VmBtVirtualConnectionLike>,
  ): VmBtDeviceInfo {
    const normalized: VmBtDeviceInfo = {
      ...info,
      seen: info.seen !== false,
    };
    this.trackedDevices.set(normalized.id, {
      info: normalized,
      virtualConnect: connectFn,
    });
    this.syncDevicesSignal();
    this.postToWorker({ type: "bt-device-added", device: normalized });
    return normalized;
  }

  /**
   * Disconnects and removes a device from the guest's known list, optionally
   * calling `device.forget()` to revoke the browser's persistent grant.
   */
  async removeDevice(id: string, opts?: { forget?: boolean }): Promise<void> {
    for (const active of Array.from(this.activeConns.values())) {
      if (active.deviceId === id) {
        this.teardownConnection(active);
      }
    }
    const entry = this.trackedDevices.get(id);
    this.trackedDevices.delete(id);
    this.syncDevicesSignal();
    this.postToWorker({ type: "bt-device-removed", id });

    if (opts?.forget && entry?.rawDevice?.forget) {
      await entry.rawDevice.forget().catch(() => {});
    }
  }

  private syncDevicesSignal(): void {
    this.devices.set(
      Array.from(this.trackedDevices.values()).map((d) => ({ ...d.info })),
    );
  }

  private teardownConnection(active: ActiveConnection): void {
    if (!this.activeConns.has(active.connId)) {
      return;
    }
    this.activeConns.delete(active.connId);
    try {
      active.unsubNotify();
      active.unsubDisconnect();
      active.conn.disconnect();
    } catch {
      /* ignore teardown errors */
    }
  }

  private postToWorker(msg: VmBtMainToWorkerMessage): void {
    const port = this.port;
    if (!port) return;
    const transfer: Transferable[] = [];
    if (msg.type === "bt-notify") {
      const value = cloneStandaloneUint8(msg.value);
      msg = { ...msg, value };
      if (value.buffer instanceof ArrayBuffer) {
        transfer.push(value.buffer);
      }
    } else if (
      msg.type === "bt-rpc-result" &&
      msg.ok &&
      msg.value instanceof Uint8Array
    ) {
      const value = cloneStandaloneUint8(msg.value);
      msg = { ...msg, value };
      if (value.buffer instanceof ArrayBuffer) {
        transfer.push(value.buffer);
      }
    }
    try {
      if (transfer.length > 0) {
        port.postMessage(msg, transfer);
      } else {
        port.postMessage(msg);
      }
    } catch {
      /* ignore closed port */
    }
  }

  private handleWorkerMessage(
    msg: VmBtWorkerToMainMessage | undefined | null,
  ): void {
    if (!msg || typeof msg !== "object") {
      return;
    }
    switch (msg.type) {
      case "bt-state":
        this.probed.set(msg.probed);
        this.attached.set(msg.attached);
        this.address.set(msg.address);
        this.scanning.set(msg.scanning);
        this.connectedIds.set(
          Array.isArray(msg.connectedIds) ? [...msg.connectedIds] : [],
        );
        return;

      case "bt-scan":
        // Passive scan notification; never triggers requestDevice().
        this.scanning.set(Boolean(msg.on));
        return;

      case "bt-rpc":
        void this.handleRpc(msg);
        return;

      case "bt-closed":
        this.dispose();
        return;
    }
  }

  private async handleRpc(
    msg: Extract<VmBtWorkerToMainMessage, { type: "bt-rpc" }>,
  ): Promise<void> {
    const opKind: "read" | "write" | "other" =
      msg.op === "read" ? "read" : msg.op === "write" ? "write" : "other";
    try {
      switch (msg.op) {
        case "connect": {
          const deviceId = String(msg.args[0] ?? "");
          const entry = this.trackedDevices.get(deviceId);
          if (!entry) {
            throw new Error("Bluetooth device is not known or was removed.");
          }
          let conn: VmBtVirtualConnectionLike;
          if (entry.virtualConnect) {
            conn = await entry.virtualConnect();
          } else if (entry.rawDevice?.gatt) {
            const server = await entry.rawDevice.gatt.connect();
            conn = new WebBluetoothGattConnection(entry.rawDevice, server);
          } else {
            throw new Error("Device does not support GATT connections.");
          }

          const connId = this.nextConnId++;
          const unsubNotify = conn.onNotify((path, value) => {
            this.postToWorker({
              type: "bt-notify",
              connId,
              path,
              value,
            });
          });
          const unsubDisconnect = conn.onDisconnect(() => {
            this.activeConns.delete(connId);
            this.postToWorker({ type: "bt-disconnected", connId });
          });
          this.activeConns.set(connId, {
            connId,
            deviceId,
            conn,
            unsubNotify,
            unsubDisconnect,
          });
          this.postToWorker({
            type: "bt-rpc-result",
            callId: msg.callId,
            ok: true,
            value: { connId },
          });
          return;
        }

        case "discover": {
          const connId = Number(msg.args[0]);
          const active = this.activeConns.get(connId);
          if (!active) {
            throw Object.assign(new Error("GATT server is disconnected."), {
              name: "NetworkError",
            });
          }
          const services = await active.conn.discover();
          this.postToWorker({
            type: "bt-rpc-result",
            callId: msg.callId,
            ok: true,
            value: services,
          });
          return;
        }

        case "read": {
          const connId = Number(msg.args[0]);
          const path = msg.args[1] as VmBtGattPath;
          const active = this.activeConns.get(connId);
          if (!active) {
            throw Object.assign(new Error("GATT server is disconnected."), {
              name: "NetworkError",
            });
          }
          const bytes = await active.conn.read(path);
          this.postToWorker({
            type: "bt-rpc-result",
            callId: msg.callId,
            ok: true,
            value: bytes,
          });
          return;
        }

        case "write": {
          const connId = Number(msg.args[0]);
          const path = msg.args[1] as VmBtGattPath;
          const value = msg.args[2] as Uint8Array;
          const withResponse = Boolean(msg.args[3]);
          const active = this.activeConns.get(connId);
          if (!active) {
            throw Object.assign(new Error("GATT server is disconnected."), {
              name: "NetworkError",
            });
          }
          await active.conn.write(path, value, withResponse);
          this.postToWorker({
            type: "bt-rpc-result",
            callId: msg.callId,
            ok: true,
          });
          return;
        }

        case "subscribe": {
          const connId = Number(msg.args[0]);
          const path = msg.args[1] as VmBtGattPath;
          const on = Boolean(msg.args[2]);
          const active = this.activeConns.get(connId);
          if (!active) {
            throw Object.assign(new Error("GATT server is disconnected."), {
              name: "NetworkError",
            });
          }
          await active.conn.subscribe(path, on);
          this.postToWorker({
            type: "bt-rpc-result",
            callId: msg.callId,
            ok: true,
          });
          return;
        }

        case "disconnect": {
          const connId = Number(msg.args[0]);
          const active = this.activeConns.get(connId);
          if (active) {
            this.teardownConnection(active);
          }
          this.postToWorker({
            type: "bt-rpc-result",
            callId: msg.callId,
            ok: true,
          });
          return;
        }
      }
    } catch (err) {
      const { kind, message } = classifyGattDomError(err, opKind);
      this.postToWorker({
        type: "bt-rpc-result",
        callId: msg.callId,
        ok: false,
        kind,
        error: message,
      });
    }
  }
}

let sharedVmBluetoothHost: VmBluetoothHost | null = null;

export function getSharedVmBluetoothHost(): VmBluetoothHost {
  if (!sharedVmBluetoothHost) {
    sharedVmBluetoothHost = new VmBluetoothHost();
  }
  return sharedVmBluetoothHost;
}

export function resetSharedVmBluetoothHostForTests(
  host?: VmBluetoothHost | null,
): void {
  sharedVmBluetoothHost?.dispose();
  sharedVmBluetoothHost = host ?? null;
}
