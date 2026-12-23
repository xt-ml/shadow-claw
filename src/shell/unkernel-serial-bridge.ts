// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 ShadowClaw contributors

import type {
  VmSerialBackendInfo,
  VmSerialBackendLike,
  VmSerialConfig,
  VmSerialConnectionMeta,
  VmSerialInputSignals,
  VmSerialMainToWorkerMessage,
  VmSerialOutputSignals,
  VmSerialPortState,
  VmSerialRpcOp,
  VmSerialWorkerToMainMessage,
} from "../utils/vm-serial-host.js";

export interface UnkernelSerialPortStateLike {
  slot: number;
  device: string;
  attached: boolean;
  info?: VmSerialBackendInfo;
  guestOpen: boolean;
  hungUp: boolean;
  phase: string;
  config?: VmSerialConfig;
  error?: string;
}

export interface UnkernelSerialHost {
  readonly ports: number;
  readonly probed: boolean;
  readonly states: UnkernelSerialPortStateLike[];
  state(slot: number): UnkernelSerialPortStateLike;
  attach(backend: VmSerialBackendLike, slot?: number): number;
  detach(slot: number): Promise<void>;
  onChange(listener: (state: UnkernelSerialPortStateLike) => void): () => void;
  onWanted?(listener: (slot: number) => void): () => void;
}

export interface UnkernelSerialBridgeOptions {
  createMessageChannel?: () => { port1: MessagePort; port2: MessagePort };
}

export interface UnkernelSerialBridgeHandle {
  readonly ports: number;
  dispose(): void;
}

let nextSerialConnSeq = 1;

interface PendingCall {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
}

interface AttachedRecord {
  backendId: number;
  slot: number;
  proxy: MessagePortSerialBackend;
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

class MessagePortSerialBackend implements VmSerialBackendLike {
  readonly info: VmSerialBackendInfo;
  private readonly callRpc: (
    op: VmSerialRpcOp,
    args: unknown[],
  ) => Promise<unknown>;
  private readonly lostListeners = new Set<() => void>();

  constructor(
    info: VmSerialBackendInfo,
    callRpc: (op: VmSerialRpcOp, args: unknown[]) => Promise<unknown>,
  ) {
    this.info = info;
    this.callRpc = callRpc;
  }

  notifyLost(): void {
    for (const cb of Array.from(this.lostListeners)) {
      try {
        cb();
      } catch {
        /* ignore lost listener errors */
      }
    }
    this.lostListeners.clear();
  }

  open(config: VmSerialConfig): Promise<void> {
    return this.callRpc("open", [config]) as Promise<void>;
  }

  close(): Promise<void> {
    return this.callRpc("close", []) as Promise<void>;
  }

  read(): Promise<Uint8Array | null> {
    return this.callRpc("read", []) as Promise<Uint8Array | null>;
  }

  write(data: Uint8Array): Promise<void> {
    return this.callRpc("write", [data]) as Promise<void>;
  }

  setSignals(signals: VmSerialOutputSignals): Promise<void> {
    return this.callRpc("setSignals", [signals]) as Promise<void>;
  }

  getSignals(): Promise<VmSerialInputSignals> {
    return this.callRpc("getSignals", []) as Promise<VmSerialInputSignals>;
  }

  listen(lost: () => void): () => void {
    this.lostListeners.add(lost);
    return () => {
      this.lostListeners.delete(lost);
    };
  }
}

/**
 * Bridges Unkernel's worker-side `kwserial` `SerialHost` (`/dev/ttyACM0..3`)
 * to a transferable main-thread MessagePort consumed by `VmSerialHost`.
 */
export function attachUnkernelSerialBridge(
  kernel: { serial?: UnkernelSerialHost },
  onConnection: (port: MessagePort, meta: VmSerialConnectionMeta) => void,
  options: UnkernelSerialBridgeOptions = {},
): UnkernelSerialBridgeHandle | null {
  const serialHost = kernel?.serial;
  if (!serialHost || typeof serialHost.attach !== "function") {
    return null;
  }
  if (!options.createMessageChannel && typeof MessageChannel === "undefined") {
    return null;
  }

  const createChannel =
    options.createMessageChannel ?? (() => new MessageChannel());
  const { port1, port2 } = createChannel();
  const connectionId = `unkernel-serial-${nextSerialConnSeq++}`;

  let disposed = false;
  let nextCallId = 1;
  const pendingCalls = new Map<number, PendingCall>();
  const attachedByBackendId = new Map<number, AttachedRecord>();
  const attachedBySlot = new Map<number, AttachedRecord>();

  const postToMain = (msg: VmSerialWorkerToMainMessage): void => {
    if (disposed) return;
    const transfer: Transferable[] = [];
    if (msg.type === "serial-call" && msg.op === "write") {
      const data = msg.args[0];
      if (data instanceof Uint8Array) {
        const cloned = cloneStandaloneUint8(data);
        msg = { ...msg, args: [cloned] };
        if (cloned.buffer instanceof ArrayBuffer) {
          transfer.push(cloned.buffer);
        }
      }
    }
    try {
      if (transfer.length > 0) {
        port1.postMessage(msg, transfer);
      } else {
        port1.postMessage(msg);
      }
    } catch {
      /* ignore closed port */
    }
  };

  const publishState = (): void => {
    if (disposed) return;
    const states: VmSerialPortState[] = serialHost.states.map((st) => {
      const rec = attachedBySlot.get(st.slot);
      return {
        slot: st.slot,
        device: st.device,
        attached: st.attached,
        ...(st.info ? { info: st.info } : {}),
        guestOpen: Boolean(st.guestOpen),
        hungUp: Boolean(st.hungUp),
        phase: st.phase,
        ...(st.config ? { config: st.config } : {}),
        ...(st.error ? { error: st.error } : {}),
        ...(rec ? { backendId: rec.backendId } : {}),
      };
    });

    for (const [slot, rec] of Array.from(attachedBySlot.entries())) {
      const st = serialHost.states.find((s) => s.slot === slot);
      if (!st || !st.attached) {
        attachedBySlot.delete(slot);
        attachedByBackendId.delete(rec.backendId);
      }
    }

    postToMain({
      type: "serial-state",
      ports: serialHost.ports,
      probed: serialHost.probed,
      states,
    });
  };

  const callRpc = (
    backendId: number,
    op: VmSerialRpcOp,
    args: unknown[],
  ): Promise<unknown> => {
    if (disposed) {
      return Promise.reject(new Error("Serial bridge disposed."));
    }
    const callId = nextCallId++;
    return new Promise<unknown>((resolve, reject) => {
      pendingCalls.set(callId, { resolve, reject });
      postToMain({
        type: "serial-call",
        callId,
        backendId,
        op,
        args,
      });
    });
  };

  const unsubscribeOnChange =
    typeof serialHost.onChange === "function"
      ? serialHost.onChange(() => publishState())
      : () => {};
  const unsubscribeOnWanted =
    typeof serialHost.onWanted === "function"
      ? serialHost.onWanted((slot) =>
          postToMain({ type: "serial-wanted", slot }),
        )
      : () => {};

  const handleAttach = (
    msg: Extract<VmSerialMainToWorkerMessage, { type: "serial-attach" }>,
  ): void => {
    try {
      const proxy = new MessagePortSerialBackend(msg.info, (op, args) =>
        callRpc(msg.backendId, op, args),
      );
      const slot = serialHost.attach(proxy, msg.slot);
      const rec: AttachedRecord = {
        backendId: msg.backendId,
        slot,
        proxy,
      };
      attachedByBackendId.set(msg.backendId, rec);
      attachedBySlot.set(slot, rec);

      postToMain({
        type: "serial-attach-result",
        requestId: msg.requestId,
        ok: true,
        slot,
        device: `/dev/ttyACM${slot}`,
      });
      publishState();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      postToMain({
        type: "serial-attach-result",
        requestId: msg.requestId,
        ok: false,
        error: message,
      });
    }
  };

  const handleDetach = async (
    msg: Extract<VmSerialMainToWorkerMessage, { type: "serial-detach" }>,
  ): Promise<void> => {
    try {
      await serialHost.detach(msg.slot);
      const rec = attachedBySlot.get(msg.slot);
      if (rec) {
        attachedBySlot.delete(msg.slot);
        attachedByBackendId.delete(rec.backendId);
      }
      postToMain({
        type: "serial-detach-result",
        requestId: msg.requestId,
        ok: true,
      });
      publishState();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      postToMain({
        type: "serial-detach-result",
        requestId: msg.requestId,
        ok: false,
        error: message,
      });
    }
  };

  port1.onmessage = (ev: MessageEvent<VmSerialMainToWorkerMessage>) => {
    const msg = ev?.data;
    if (!msg || typeof msg !== "object" || disposed) {
      return;
    }

    switch (msg.type) {
      case "serial-attach":
        handleAttach(msg);
        return;

      case "serial-detach":
        void handleDetach(msg);
        return;

      case "serial-backend-lost": {
        const rec = attachedByBackendId.get(msg.backendId);
        if (rec) {
          rec.proxy.notifyLost();
        }
        return;
      }

      case "serial-call-result": {
        const pending = pendingCalls.get(msg.callId);
        if (!pending) return;
        pendingCalls.delete(msg.callId);
        if (msg.ok) {
          pending.resolve(msg.value);
        } else {
          const err = new Error(msg.error);
          if (msg.errorName) {
            err.name = msg.errorName;
          }
          pending.reject(err);
        }
        return;
      }
    }
  };
  port1.start?.();

  onConnection(port2, {
    connectionId,
    engine: "unkernel",
    ports: serialHost.ports,
  });
  publishState();

  return {
    ports: serialHost.ports,
    dispose(): void {
      if (disposed) return;
      postToMain({ type: "serial-closed" });
      disposed = true;
      try {
        unsubscribeOnChange();
        unsubscribeOnWanted();
      } catch {
        /* ignore unsubscribe errors */
      }
      for (const pending of pendingCalls.values()) {
        pending.reject(new Error("Serial bridge disposed."));
      }
      pendingCalls.clear();
      attachedByBackendId.clear();
      attachedBySlot.clear();
      try {
        port1.onmessage = null;
        port1.close?.();
      } catch {
        /* ignore close errors */
      }
    },
  };
}
