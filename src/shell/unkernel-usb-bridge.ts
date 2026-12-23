// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 ShadowClaw contributors

import {
  extractUsbTransferables,
  normalizeUsbRpcValue,
  type VmUsbBackendInfo,
  type VmUsbBackendLike,
  type VmUsbConnectionMeta,
  type VmUsbControlSetup,
  type VmUsbDeviceKey,
  type VmUsbInResult,
  type VmUsbIsoInResult,
  type VmUsbIsoOutResult,
  type VmUsbMainToWorkerMessage,
  type VmUsbOutResult,
  type VmUsbPortState,
  type VmUsbRpcOp,
  type VmUsbSpeed,
  type VmUsbWorkerToMainMessage,
} from "../utils/vm-usb-host.js";

export interface UnkernelUsbPortStateLike {
  slot: number;
  attached: boolean;
  info?: VmUsbBackendInfo;
  phase: "empty" | "opening" | "connected";
  speed?: VmUsbSpeed;
  configuration: number;
  claimed: number[];
  hidden: number[];
  runs: "inline" | "worker" | "owner";
  error?: string;
}

export interface UnkernelUsbHost {
  readonly ports: number;
  readonly probed: boolean;
  readonly states: UnkernelUsbPortStateLike[];
  state(slot: number): UnkernelUsbPortStateLike;
  attach(
    backend: VmUsbBackendLike,
    opts?: { slot?: number; speed?: VmUsbSpeed },
  ): Promise<number>;
  detach(slot: number): Promise<void>;
  onChange(listener: (state: UnkernelUsbPortStateLike) => void): () => void;
}

export interface UnkernelUsbBridgeOptions {
  createMessageChannel?: () => { port1: MessagePort; port2: MessagePort };
}

export interface UnkernelUsbBridgeHandle {
  readonly ports: number;
  dispose(): void;
}

let nextUsbConnSeq = 1;

interface PendingCall {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
}

interface AttachedRecord {
  backendId: number;
  slot: number;
  runs: "worker" | "owner";
  proxy?: MessagePortUsbBackend;
}

class MessagePortUsbBackend implements VmUsbBackendLike {
  readonly info: VmUsbBackendInfo;
  private readonly backendId: number;
  private readonly callRpc: (
    op: VmUsbRpcOp,
    args: unknown[],
  ) => Promise<unknown>;
  private readonly lostListeners = new Set<() => void>();

  constructor(
    backendId: number,
    info: VmUsbBackendInfo,
    callRpc: (op: VmUsbRpcOp, args: unknown[]) => Promise<unknown>,
  ) {
    this.backendId = backendId;
    this.info = info;
    this.callRpc = callRpc;
  }

  get id(): number {
    return this.backendId;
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

  open(): Promise<void> {
    return this.callRpc("open", []) as Promise<void>;
  }

  close(): Promise<void> {
    return this.callRpc("close", []) as Promise<void>;
  }

  reset(): Promise<void> {
    return this.callRpc("reset", []) as Promise<void>;
  }

  selectConfiguration(value: number): Promise<void> {
    return this.callRpc("selectConfiguration", [value]) as Promise<void>;
  }

  claimInterface(n: number): Promise<void> {
    return this.callRpc("claimInterface", [n]) as Promise<void>;
  }

  releaseInterface(n: number): Promise<void> {
    return this.callRpc("releaseInterface", [n]) as Promise<void>;
  }

  selectAlternateInterface(n: number, alt: number): Promise<void> {
    return this.callRpc("selectAlternateInterface", [n, alt]) as Promise<void>;
  }

  clearHalt(direction: "in" | "out", endpoint: number): Promise<void> {
    return this.callRpc("clearHalt", [direction, endpoint]) as Promise<void>;
  }

  controlTransferIn(
    setup: VmUsbControlSetup,
    length: number,
  ): Promise<VmUsbInResult> {
    return this.callRpc("controlTransferIn", [
      setup,
      length,
    ]) as Promise<VmUsbInResult>;
  }

  controlTransferOut(
    setup: VmUsbControlSetup,
    data?: Uint8Array,
  ): Promise<VmUsbOutResult> {
    return this.callRpc("controlTransferOut", [
      setup,
      data,
    ]) as Promise<VmUsbOutResult>;
  }

  transferIn(endpoint: number, length: number): Promise<VmUsbInResult> {
    return this.callRpc("transferIn", [
      endpoint,
      length,
    ]) as Promise<VmUsbInResult>;
  }

  transferOut(endpoint: number, data: Uint8Array): Promise<VmUsbOutResult> {
    return this.callRpc("transferOut", [
      endpoint,
      data,
    ]) as Promise<VmUsbOutResult>;
  }

  isochronousTransferIn(
    endpoint: number,
    packetLengths: number[],
  ): Promise<VmUsbIsoInResult> {
    return this.callRpc("isochronousTransferIn", [
      endpoint,
      packetLengths,
    ]) as Promise<VmUsbIsoInResult>;
  }

  isochronousTransferOut(
    endpoint: number,
    data: Uint8Array,
    packetLengths: number[],
  ): Promise<VmUsbIsoOutResult> {
    return this.callRpc("isochronousTransferOut", [
      endpoint,
      data,
      packetLengths,
    ]) as Promise<VmUsbIsoOutResult>;
  }

  listen(lost: () => void): () => void {
    this.lostListeners.add(lost);
    return () => {
      this.lostListeners.delete(lost);
    };
  }
}

/**
 * Bridges Unkernel's worker-side `kwusb` `UsbHost` to a transferable
 * main-thread MessagePort consumed by `VmUsbHost`.
 *
 * Uses a hybrid strategy:
 * - Fast path: if the main thread supplies a unique `workerKey` and the
 *   worker supports `sdk.openWebUsbByKey(key)`, the worker opens the device
 *   directly (zero cross-thread hops per URB).
 * - Fallback / virtual-device path: proxies `UsbBackend` RPC calls over the
 *   MessagePort with transferable ArrayBuffers.
 */
export function attachUnkernelUsbBridge(
  kernel: { usb?: UnkernelUsbHost },
  sdk: {
    openWebUsbByKey?: (
      key: VmUsbDeviceKey,
    ) => Promise<VmUsbBackendLike | undefined>;
  },
  onConnection: (port: MessagePort, meta: VmUsbConnectionMeta) => void,
  options: UnkernelUsbBridgeOptions = {},
): UnkernelUsbBridgeHandle | null {
  const usbHost = kernel?.usb;
  if (!usbHost || typeof usbHost.attach !== "function") {
    return null;
  }
  if (!options.createMessageChannel && typeof MessageChannel === "undefined") {
    return null;
  }

  const createChannel =
    options.createMessageChannel ?? (() => new MessageChannel());
  const { port1, port2 } = createChannel();
  const connectionId = `unkernel-usb-${nextUsbConnSeq++}`;

  let disposed = false;
  let nextCallId = 1;
  const pendingCalls = new Map<number, PendingCall>();
  const attachedByBackendId = new Map<number, AttachedRecord>();
  const attachedBySlot = new Map<number, AttachedRecord>();

  const postToMain = (msg: VmUsbWorkerToMainMessage): void => {
    if (disposed) {
      return;
    }
    const normalized = normalizeUsbRpcValue(msg) as VmUsbWorkerToMainMessage;
    const transfer = extractUsbTransferables(normalized);
    try {
      if (transfer.length > 0) {
        port1.postMessage(normalized, transfer);
      } else {
        port1.postMessage(normalized);
      }
    } catch {
      /* ignore closed port */
    }
  };

  const publishState = (): void => {
    if (disposed) {
      return;
    }
    const states: VmUsbPortState[] = usbHost.states.map((st) => {
      const rec = attachedBySlot.get(st.slot);
      return {
        slot: st.slot,
        attached: st.attached,
        ...(st.info ? { info: st.info } : {}),
        phase: st.phase,
        ...(st.speed ? { speed: st.speed } : {}),
        configuration: st.configuration,
        claimed: Array.isArray(st.claimed) ? [...st.claimed] : [],
        hidden: Array.isArray(st.hidden) ? [...st.hidden] : [],
        runs: rec ? rec.runs : st.runs,
        ...(st.error ? { error: st.error } : {}),
        ...(rec ? { backendId: rec.backendId } : {}),
      };
    });

    // Drop tracking for slots that are no longer attached
    for (const [slot, rec] of Array.from(attachedBySlot.entries())) {
      const st = usbHost.states.find((s) => s.slot === slot);
      if (!st || !st.attached) {
        attachedBySlot.delete(slot);
        attachedByBackendId.delete(rec.backendId);
      }
    }

    postToMain({
      type: "usb-state",
      ports: usbHost.ports,
      probed: usbHost.probed,
      states,
    });
  };

  const callRpc = (
    backendId: number,
    op: VmUsbRpcOp,
    args: unknown[],
  ): Promise<unknown> => {
    if (disposed) {
      return Promise.reject(new Error("USB bridge disposed."));
    }
    const callId = nextCallId++;
    return new Promise<unknown>((resolve, reject) => {
      pendingCalls.set(callId, { resolve, reject });
      postToMain({
        type: "usb-call",
        callId,
        backendId,
        op,
        args,
      });
    });
  };

  const unsubscribeOnChange =
    typeof usbHost.onChange === "function"
      ? usbHost.onChange(() => publishState())
      : () => {};

  const handleAttach = async (
    msg: Extract<VmUsbMainToWorkerMessage, { type: "usb-attach" }>,
  ): Promise<void> => {
    try {
      let backend: VmUsbBackendLike | undefined;
      let runs: "worker" | "owner" = "owner";
      let proxy: MessagePortUsbBackend | undefined;

      if (msg.workerKey && typeof sdk?.openWebUsbByKey === "function") {
        try {
          const workerBackend = await sdk.openWebUsbByKey(msg.workerKey);
          if (workerBackend) {
            backend = workerBackend;
            runs = "worker";
          }
        } catch {
          /* fall back to owner proxy */
        }
      }

      if (!backend) {
        proxy = new MessagePortUsbBackend(msg.backendId, msg.info, (op, args) =>
          callRpc(msg.backendId, op, args),
        );
        backend = proxy;
        runs = "owner";
      }

      const attachOpts =
        typeof msg.slot === "number" || msg.speed
          ? {
              ...(typeof msg.slot === "number" ? { slot: msg.slot } : {}),
              ...(msg.speed ? { speed: msg.speed } : {}),
            }
          : undefined;
      const slot = await usbHost.attach(backend, attachOpts);

      const rec: AttachedRecord = {
        backendId: msg.backendId,
        slot,
        runs,
        proxy,
      };
      attachedByBackendId.set(msg.backendId, rec);
      attachedBySlot.set(slot, rec);

      postToMain({
        type: "usb-attach-result",
        requestId: msg.requestId,
        ok: true,
        slot,
        runs,
      });
      publishState();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      postToMain({
        type: "usb-attach-result",
        requestId: msg.requestId,
        ok: false,
        error: message,
      });
    }
  };

  const handleDetach = async (
    msg: Extract<VmUsbMainToWorkerMessage, { type: "usb-detach" }>,
  ): Promise<void> => {
    try {
      await usbHost.detach(msg.slot);
      const rec = attachedBySlot.get(msg.slot);
      if (rec) {
        attachedBySlot.delete(msg.slot);
        attachedByBackendId.delete(rec.backendId);
      }
      postToMain({
        type: "usb-detach-result",
        requestId: msg.requestId,
        ok: true,
      });
      publishState();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      postToMain({
        type: "usb-detach-result",
        requestId: msg.requestId,
        ok: false,
        error: message,
      });
    }
  };

  port1.onmessage = (ev: MessageEvent<VmUsbMainToWorkerMessage>) => {
    const msg = ev?.data;
    if (!msg || typeof msg !== "object" || disposed) {
      return;
    }

    switch (msg.type) {
      case "usb-attach":
        void handleAttach(msg);
        return;

      case "usb-detach":
        void handleDetach(msg);
        return;

      case "usb-backend-lost": {
        const rec = attachedByBackendId.get(msg.backendId);
        if (rec?.proxy) {
          rec.proxy.notifyLost();
        }
        return;
      }

      case "usb-call-result": {
        const pending = pendingCalls.get(msg.callId);
        if (!pending) {
          return;
        }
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
    ports: usbHost.ports,
  });
  publishState();

  return {
    ports: usbHost.ports,
    dispose(): void {
      if (disposed) {
        return;
      }
      postToMain({ type: "usb-closed" });
      disposed = true;
      try {
        unsubscribeOnChange();
      } catch {
        /* ignore unsubscribe errors */
      }
      for (const pending of pendingCalls.values()) {
        pending.reject(new Error("USB bridge disposed."));
      }
      pendingCalls.clear();
      attachedByBackendId.clear();
      attachedBySlot.clear();
      try {
        port1.onmessage = null;
        port1.close?.();
      } catch {
        /* ignore port close errors */
      }
    },
  };
}
