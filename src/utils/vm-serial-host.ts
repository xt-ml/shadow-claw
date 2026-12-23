// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 ShadowClaw contributors

import { State } from "./signals.js";

export interface VmSerialConfig {
  baudRate: number;
  dataBits: number;
  stopBits: 1 | 2;
  parity: "none" | "even" | "odd";
  flowControl: "none" | "hardware";
}

export interface VmSerialOutputSignals {
  dataTerminalReady?: boolean;
  requestToSend?: boolean;
  break?: boolean;
}

export interface VmSerialInputSignals {
  clearToSend: boolean;
  dataSetReady: boolean;
  dataCarrierDetect: boolean;
  ringIndicator: boolean;
}

export interface VmSerialBackendInfo {
  usbVendorId?: number;
  usbProductId?: number;
  bluetoothServiceClassId?: number | string;
  label?: string;
}

export interface VmSerialBackendLike {
  readonly info?: VmSerialBackendInfo;
  open(config: VmSerialConfig): Promise<void>;
  close(): Promise<void>;
  read(): Promise<Uint8Array | null>;
  write(data: Uint8Array): Promise<void>;
  setSignals(signals: VmSerialOutputSignals): Promise<void>;
  getSignals(): Promise<VmSerialInputSignals>;
  listen?(lost: () => void): () => void;
}

export interface VmSerialPortState {
  slot: number;
  device: string;
  attached: boolean;
  info?: VmSerialBackendInfo;
  guestOpen: boolean;
  hungUp: boolean;
  phase: string;
  config?: VmSerialConfig;
  error?: string;
  backendId?: number;
}

export interface VmSerialConnectionMeta {
  connectionId: string;
  engine: "unkernel";
  ports: number;
}

export type VmSerialRpcOp =
  "open" | "close" | "read" | "write" | "setSignals" | "getSignals";

export type VmSerialMainToWorkerMessage =
  | {
      type: "serial-attach";
      requestId: number;
      backendId: number;
      info: VmSerialBackendInfo;
      slot?: number;
    }
  | {
      type: "serial-detach";
      requestId: number;
      slot: number;
    }
  | {
      type: "serial-backend-lost";
      backendId: number;
    }
  | {
      type: "serial-call-result";
      callId: number;
      ok: true;
      value?: unknown;
    }
  | {
      type: "serial-call-result";
      callId: number;
      ok: false;
      error: string;
      errorName?: string;
    };

export type VmSerialWorkerToMainMessage =
  | {
      type: "serial-state";
      ports: number;
      probed: boolean;
      states: VmSerialPortState[];
    }
  | {
      type: "serial-attach-result";
      requestId: number;
      ok: true;
      slot: number;
      device: string;
    }
  | {
      type: "serial-attach-result";
      requestId: number;
      ok: false;
      error: string;
    }
  | {
      type: "serial-detach-result";
      requestId: number;
      ok: boolean;
      error?: string;
    }
  | {
      type: "serial-wanted";
      slot: number;
    }
  | {
      type: "serial-call";
      callId: number;
      backendId: number;
      op: VmSerialRpcOp;
      args: unknown[];
    }
  | {
      type: "serial-closed";
    };

export interface WebSerialPortLike extends EventTarget {
  readonly readable: ReadableStream<Uint8Array> | null;
  readonly writable: WritableStream<Uint8Array> | null;
  open(options: {
    baudRate: number;
    dataBits?: number;
    stopBits?: number;
    parity?: string;
    flowControl?: string;
    bufferSize?: number;
  }): Promise<void>;
  close(): Promise<void>;
  getInfo(): {
    usbVendorId?: number;
    usbProductId?: number;
    bluetoothServiceClassId?: number | string;
  };
  setSignals(signals: VmSerialOutputSignals): Promise<void>;
  getSignals(): Promise<{
    clearToSend?: boolean;
    dataSetReady?: boolean;
    dataCarrierDetect?: boolean;
    ringIndicator?: boolean;
  }>;
  forget?(): Promise<void>;
}

export interface WebSerialApiLike extends EventTarget {
  requestPort(options?: {
    filters?: Array<{ usbVendorId?: number; usbProductId?: number }>;
  }): Promise<WebSerialPortLike>;
  getPorts?(): Promise<WebSerialPortLike[]>;
}

export interface WebSerialEnvLike {
  isSecureContext?: unknown;
  navigator?: unknown;
  document?: unknown;
}

/**
 * Returns a human-readable blocker reason when Web Serial is unavailable or
 * blocked in the current context, or `null` when usable.
 * Never calls `requestPort()` or `getPorts()` and never throws.
 */
export function getWebSerialBlocker(env?: WebSerialEnvLike): string | null {
  try {
    const g = (env ?? globalThis) as WebSerialEnvLike;
    if (g.isSecureContext === false) {
      return "Web Serial requires a secure context (https:// or http://localhost).";
    }

    const nav = g.navigator as { serial?: unknown } | undefined;
    const serial = nav?.serial as Partial<WebSerialApiLike> | undefined;
    if (
      !serial ||
      typeof serial !== "object" ||
      typeof serial.requestPort !== "function"
    ) {
      return "Web Serial is not supported by this browser (requires a Chromium-based desktop browser).";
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
        if (!policy.allowsFeature("serial")) {
          return "The page's permissions policy does not allow serial.";
        }
      } catch {
        /* ignore policy probe errors */
      }
    }

    return null;
  } catch {
    return "Web Serial is unavailable in this environment.";
  }
}

export function isWebSerialSupported(env?: WebSerialEnvLike): boolean {
  return getWebSerialBlocker(env) === null;
}

function getNavigatorSerial(env?: WebSerialEnvLike): WebSerialApiLike | null {
  if (getWebSerialBlocker(env) !== null) {
    return null;
  }
  try {
    const g = (env ?? globalThis) as WebSerialEnvLike;
    const nav = g.navigator as { serial?: WebSerialApiLike } | undefined;
    return nav?.serial ?? null;
  } catch {
    return null;
  }
}

function hex4(n: number): string {
  return (n & 0xffff).toString(16).padStart(4, "0");
}

export function formatVmSerialLabel(info?: VmSerialBackendInfo): string {
  if (info?.label && info.label.trim()) {
    return info.label.trim();
  }
  if (typeof info?.usbVendorId === "number") {
    const pid =
      typeof info.usbProductId === "number" ? hex4(info.usbProductId) : "????";
    return `USB ${hex4(info.usbVendorId)}:${pid}`;
  }
  if (info?.bluetoothServiceClassId !== undefined) {
    return "Bluetooth serial port";
  }
  return "Serial port";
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

function namedError(name: string, message: string): Error {
  return Object.assign(new Error(message), { name });
}

const DEFAULT_SERIAL_BUFFER_SIZE = 16384;
const CLOSE_FLUSH_TIMEOUT_MS = 1000;

/**
 * Wraps a Web Serial `SerialPort` as a `VmSerialBackendLike` (matching
 * Unkernel's `WebSerialBackend` semantics).
 */
export class WebSerialPortAdapter implements VmSerialBackendLike {
  readonly port: WebSerialPortLike;
  readonly info: VmSerialBackendInfo;
  private readonly bufferSize: number;
  private isOpen = false;
  private closing = false;
  private reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private writer: WritableStreamDefaultWriter<Uint8Array> | null = null;
  private writingCount = 0;

  constructor(port: WebSerialPortLike, opts?: { bufferSize?: number }) {
    this.port = port;
    const rawInfo = port.getInfo();
    this.info = {
      usbVendorId: rawInfo.usbVendorId,
      usbProductId: rawInfo.usbProductId,
      bluetoothServiceClassId: rawInfo.bluetoothServiceClassId,
      label: formatVmSerialLabel(rawInfo),
    };
    this.bufferSize = opts?.bufferSize ?? DEFAULT_SERIAL_BUFFER_SIZE;
  }

  async open(config: VmSerialConfig): Promise<void> {
    const dataBits =
      config.dataBits === 7 || config.dataBits === 8 ? config.dataBits : 8;
    this.closing = false;
    await this.port.open({
      baudRate: config.baudRate,
      dataBits,
      stopBits: config.stopBits,
      parity: config.parity,
      flowControl: config.flowControl,
      bufferSize: this.bufferSize,
    });
    this.isOpen = true;
  }

  async read(): Promise<Uint8Array | null> {
    for (;;) {
      if (!this.isOpen || this.closing) {
        return null;
      }
      if (!this.reader) {
        const readable = this.port.readable;
        if (!readable) {
          throw namedError(
            "NetworkError",
            "The serial port has no readable stream (device disconnected).",
          );
        }
        this.reader = readable.getReader();
      }
      const reader = this.reader;
      try {
        const { value, done } = await reader.read();
        if (done) {
          this.releaseReader(reader);
          continue;
        }
        if (value?.length) {
          return value;
        }
      } catch (err) {
        this.releaseReader(reader);
        if (!this.isOpen || this.closing) {
          return null;
        }
        throw err;
      }
    }
  }

  async write(data: Uint8Array): Promise<void> {
    if (!this.isOpen) {
      throw namedError("InvalidStateError", "The serial port is not open.");
    }
    if (!this.writer) {
      const writable = this.port.writable;
      if (!writable) {
        throw namedError(
          "NetworkError",
          "The serial port has no writable stream (device disconnected).",
        );
      }
      this.writer = writable.getWriter();
    }
    const writer = this.writer;
    this.writingCount++;
    try {
      const payload = data.buffer instanceof ArrayBuffer ? data : data.slice();
      await writer.write(payload);
    } catch (err) {
      try {
        writer.releaseLock();
      } catch {
        /* ignore release errors */
      }
      if (this.writer === writer) {
        this.writer = null;
      }
      throw err;
    } finally {
      this.writingCount--;
    }
  }

  setSignals(signals: VmSerialOutputSignals): Promise<void> {
    return this.port.setSignals({
      dataTerminalReady: signals.dataTerminalReady,
      requestToSend: signals.requestToSend,
      break: signals.break,
    });
  }

  async getSignals(): Promise<VmSerialInputSignals> {
    const s = await this.port.getSignals();
    return {
      clearToSend: Boolean(s.clearToSend),
      dataSetReady: Boolean(s.dataSetReady),
      dataCarrierDetect: Boolean(s.dataCarrierDetect),
      ringIndicator: Boolean(s.ringIndicator),
    };
  }

  async close(): Promise<void> {
    this.closing = true;
    const reader = this.reader;
    if (reader) {
      await reader.cancel().catch(() => {});
      this.releaseReader(reader);
    }
    const writer = this.writer;
    this.writer = null;
    if (writer) {
      const flushed = this.writingCount
        ? Promise.reject(new Error("A write is still pending."))
        : writer.close();
      const ok = await Promise.race([
        flushed.then(
          () => true,
          () => false,
        ),
        new Promise<boolean>((r) =>
          setTimeout(() => r(false), CLOSE_FLUSH_TIMEOUT_MS),
        ),
      ]);
      if (!ok) {
        await writer.abort().catch(() => {});
      }
      try {
        writer.releaseLock();
      } catch {
        /* ignore release errors */
      }
    }
    if (this.isOpen || this.port.readable || this.port.writable) {
      try {
        await this.port.close();
      } catch (err) {
        if ((err as { name?: string } | null)?.name !== "InvalidStateError") {
          throw err;
        }
      }
    }
    this.isOpen = false;
  }

  listen(lost: () => void): () => void {
    const onDisconnect = () => lost();
    this.port.addEventListener("disconnect", onDisconnect);
    return () => {
      this.port.removeEventListener("disconnect", onDisconnect);
    };
  }

  private releaseReader(reader: ReadableStreamDefaultReader<Uint8Array>): void {
    try {
      reader.releaseLock();
    } catch {
      /* ignore release errors */
    }
    if (this.reader === reader) {
      this.reader = null;
    }
  }
}

export interface VmSerialAttachResult {
  slot: number;
  device: string;
  label: string;
  alreadyAttached?: boolean;
}

export interface VmSerialHostOptions {
  env?: WebSerialEnvLike;
}

interface TrackedSerialBackend {
  backendId: number;
  backend: VmSerialBackendLike;
  info: VmSerialBackendInfo;
  rawPort?: WebSerialPortLike;
  slot?: number;
  device?: string;
  unlisten?: () => void;
}

interface PendingRequest<T> {
  resolve: (value: T) => void;
  reject: (err: Error) => void;
}

/**
 * Main-thread coordinator for WebVM Serial ports (`kwserial` → `/dev/ttyACM*`).
 *
 * Security invariants:
 * - Never calls `navigator.serial.requestPort()` or `getPorts()` on
 *   construction or VM boot.
 * - Never auto-attaches previously granted ports on boot.
 * - All browser prompts originate strictly from explicit user clicks calling
 *   `requestAndAttachPort()`.
 */
export class VmSerialHost {
  readonly connected = new State<boolean>(false);
  readonly probed = new State<boolean>(false);
  readonly portsCount = new State<number>(0);
  readonly ports = new State<VmSerialPortState[]>([]);
  readonly wantedSlot = new State<number | null>(null);
  readonly busy = new State<boolean>(false);
  readonly lastError = new State<string | null>(null);

  private readonly env?: WebSerialEnvLike;
  private port: MessagePort | null = null;
  private nextRequestId = 1;
  private nextBackendId = 1;
  private readonly backends = new Map<number, TrackedSerialBackend>();
  private readonly pendingAttaches = new Map<
    number,
    PendingRequest<{ slot: number; device: string }>
  >();
  private readonly pendingDetaches = new Map<number, PendingRequest<void>>();

  constructor(options: VmSerialHostOptions = {}) {
    this.env = options.env;
  }

  getBlocker(): string | null {
    return getWebSerialBlocker(this.env);
  }

  isSupported(): boolean {
    return isWebSerialSupported(this.env);
  }

  attachMessagePort(port: MessagePort, meta?: VmSerialConnectionMeta): void {
    this.dispose();
    this.port = port;
    this.portsCount.set(meta?.ports ?? 0);
    this.lastError.set(null);
    this.connected.set(true);

    port.onmessage = (ev: MessageEvent<VmSerialWorkerToMainMessage>) => {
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

    for (const req of this.pendingAttaches.values()) {
      req.reject(new Error("WebVM serial connection closed."));
    }
    this.pendingAttaches.clear();

    for (const req of this.pendingDetaches.values()) {
      req.reject(new Error("WebVM serial connection closed."));
    }
    this.pendingDetaches.clear();

    for (const entry of this.backends.values()) {
      try {
        entry.unlisten?.();
      } catch {
        /* ignore unlisten errors */
      }
    }
    this.backends.clear();

    this.connected.set(false);
    this.probed.set(false);
    this.portsCount.set(0);
    this.ports.set([]);
    this.wantedSlot.set(null);
    this.busy.set(false);
  }

  /**
   * Explicitly invokes Chromium's Web Serial chooser in response to a user
   * gesture and attaches the selected port to the guest's `/dev/ttyACM*`.
   * Returns `null` when the user cancels the chooser.
   */
  async requestAndAttachPort(
    filters?: Array<{ usbVendorId?: number; usbProductId?: number }>,
  ): Promise<VmSerialAttachResult | null> {
    const blocker = this.getBlocker();
    if (blocker) {
      const err = new Error(blocker);
      this.lastError.set(err.message);
      throw err;
    }
    if (!this.port || !this.connected.get()) {
      const err = new Error("WebVM serial controller is not connected.");
      this.lastError.set(err.message);
      throw err;
    }
    const serial = getNavigatorSerial(this.env);
    if (!serial) {
      const err = new Error("Web Serial is unavailable in this browser.");
      this.lastError.set(err.message);
      throw err;
    }

    let rawPort: WebSerialPortLike;
    try {
      rawPort = await serial.requestPort(filters?.length ? { filters } : {});
    } catch (err) {
      if ((err as { name?: string } | null)?.name === "NotFoundError") {
        return null;
      }
      const message = err instanceof Error ? err.message : String(err);
      this.lastError.set(message);
      throw err;
    }

    for (const entry of this.backends.values()) {
      if (entry.rawPort === rawPort && typeof entry.slot === "number") {
        return {
          slot: entry.slot,
          device: entry.device ?? `/dev/ttyACM${entry.slot}`,
          label: formatVmSerialLabel(entry.info),
          alreadyAttached: true,
        };
      }
    }

    const adapter = new WebSerialPortAdapter(rawPort);
    return this.attachTrackedBackend(adapter, { rawPort });
  }

  /**
   * Attaches any custom/virtual `VmSerialBackendLike` directly from
   * client-side JavaScript to `/dev/ttyACM*`.
   */
  async attachBackend(
    backend: VmSerialBackendLike,
    opts?: { slot?: number },
  ): Promise<VmSerialAttachResult> {
    if (!this.port || !this.connected.get()) {
      const err = new Error("WebVM serial controller is not connected.");
      this.lastError.set(err.message);
      throw err;
    }
    return this.attachTrackedBackend(backend, { slot: opts?.slot });
  }

  /**
   * Detaches the serial backend in `slot` and optionally invokes
   * `port.forget()` to revoke the browser's persistent origin grant.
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
        this.postToWorker({ type: "serial-detach", requestId, slot });
      });

      const entry = this.findBackendBySlot(slot);
      if (entry) {
        this.removeBackend(entry.backendId);
        if (opts?.forget && entry.rawPort?.forget) {
          await entry.rawPort.forget().catch(() => {});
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
    backend: VmSerialBackendLike,
    opts: { rawPort?: WebSerialPortLike; slot?: number },
  ): Promise<VmSerialAttachResult> {
    const backendId = this.nextBackendId++;
    const info: VmSerialBackendInfo = {
      ...backend.info,
      label: formatVmSerialLabel(backend.info),
    };
    const tracked: TrackedSerialBackend = {
      backendId,
      backend,
      info,
      rawPort: opts.rawPort,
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
      const result = await new Promise<{ slot: number; device: string }>(
        (resolve, reject) => {
          this.pendingAttaches.set(requestId, { resolve, reject });
          this.postToWorker({
            type: "serial-attach",
            requestId,
            backendId,
            info,
            ...(typeof opts.slot === "number" ? { slot: opts.slot } : {}),
          });
        },
      );

      tracked.slot = result.slot;
      tracked.device = result.device;
      this.wantedSlot.set(null);

      return {
        slot: result.slot,
        device: result.device,
        label: info.label ?? formatVmSerialLabel(info),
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

  private findBackendBySlot(slot: number): TrackedSerialBackend | undefined {
    for (const entry of this.backends.values()) {
      if (entry.slot === slot) {
        return entry;
      }
    }
    return undefined;
  }

  private removeBackend(backendId: number): void {
    const entry = this.backends.get(backendId);
    if (!entry) return;
    this.backends.delete(backendId);
    try {
      entry.unlisten?.();
    } catch {
      /* ignore unlisten errors */
    }
  }

  private handleBackendLost(backendId: number): void {
    const entry = this.backends.get(backendId);
    if (!entry) return;
    this.postToWorker({ type: "serial-backend-lost", backendId });
    this.removeBackend(backendId);
  }

  private postToWorker(msg: VmSerialMainToWorkerMessage): void {
    const port = this.port;
    if (!port) return;
    const transfer: Transferable[] = [];
    if (
      msg.type === "serial-call-result" &&
      msg.ok &&
      msg.value instanceof Uint8Array
    ) {
      const cloned = cloneStandaloneUint8(msg.value);
      msg = { ...msg, value: cloned };
      if (cloned.buffer instanceof ArrayBuffer) {
        transfer.push(cloned.buffer);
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
    msg: VmSerialWorkerToMainMessage | undefined | null,
  ): void {
    if (!msg || typeof msg !== "object") {
      return;
    }

    switch (msg.type) {
      case "serial-state": {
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
                entry.device = st.device;
              }
            }
          }
        }
        for (const entry of Array.from(this.backends.values())) {
          if (typeof entry.slot === "number" && !activeSlots.has(entry.slot)) {
            this.removeBackend(entry.backendId);
          }
        }
        return;
      }

      case "serial-attach-result": {
        const pending = this.pendingAttaches.get(msg.requestId);
        if (!pending) return;
        this.pendingAttaches.delete(msg.requestId);
        if (msg.ok) {
          pending.resolve({ slot: msg.slot, device: msg.device });
        } else {
          pending.reject(
            new Error(msg.error || "Failed to attach serial port."),
          );
        }
        return;
      }

      case "serial-detach-result": {
        const pending = this.pendingDetaches.get(msg.requestId);
        if (!pending) return;
        this.pendingDetaches.delete(msg.requestId);
        if (msg.ok) {
          pending.resolve();
        } else {
          pending.reject(
            new Error(msg.error || "Failed to detach serial port."),
          );
        }
        return;
      }

      case "serial-wanted":
        this.wantedSlot.set(msg.slot);
        return;

      case "serial-call":
        void this.handleRpcCall(msg);
        return;

      case "serial-closed":
        this.dispose();
        return;
    }
  }

  private async handleRpcCall(
    msg: Extract<VmSerialWorkerToMainMessage, { type: "serial-call" }>,
  ): Promise<void> {
    const entry = this.backends.get(msg.backendId);
    if (!entry) {
      this.postToWorker({
        type: "serial-call-result",
        callId: msg.callId,
        ok: false,
        error: "Serial backend is no longer available.",
        errorName: "NetworkError",
      });
      return;
    }

    const fn = (entry.backend as unknown as Record<string, unknown>)[msg.op];
    if (typeof fn !== "function") {
      this.postToWorker({
        type: "serial-call-result",
        callId: msg.callId,
        ok: false,
        error: `Serial backend does not implement ${msg.op}.`,
        errorName: "NotSupportedError",
      });
      return;
    }

    try {
      const value = await fn.apply(entry.backend, msg.args);
      this.postToWorker({
        type: "serial-call-result",
        callId: msg.callId,
        ok: true,
        value,
      });
    } catch (err) {
      const e = err as { message?: string; name?: string } | null;
      this.postToWorker({
        type: "serial-call-result",
        callId: msg.callId,
        ok: false,
        error: e?.message ?? String(err),
        errorName: typeof e?.name === "string" ? e.name : undefined,
      });
    }
  }
}

let sharedVmSerialHost: VmSerialHost | null = null;

export function getSharedVmSerialHost(): VmSerialHost {
  if (!sharedVmSerialHost) {
    sharedVmSerialHost = new VmSerialHost();
  }
  return sharedVmSerialHost;
}

export function resetSharedVmSerialHostForTests(
  host?: VmSerialHost | null,
): void {
  sharedVmSerialHost?.dispose();
  sharedVmSerialHost = host ?? null;
}
