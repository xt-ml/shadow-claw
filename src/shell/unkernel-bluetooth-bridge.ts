// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 ShadowClaw contributors

import type {
  VmBtConnectionMeta,
  VmBtDeviceInfo,
  VmBtGattErrorKind,
  VmBtGattPath,
  VmBtGattServiceInfo,
  VmBtMainToWorkerMessage,
  VmBtRpcOp,
  VmBtWorkerToMainMessage,
} from "../utils/vm-bluetooth-host.js";

export interface UnkernelBluetoothHost {
  readonly probed: boolean;
  readonly state: unknown;
  attach(controller: unknown): Promise<void>;
  detach(): Promise<void>;
  onChange(listener: (state: unknown) => void): () => void;
}

export interface UnkernelVirtualLeActivity {
  scanning: boolean;
  connected: string[];
}

export interface UnkernelVirtualLeControllerLike {
  readonly addressText: string;
  readonly activity: UnkernelVirtualLeActivity;
  onActivity(listener: (a: UnkernelVirtualLeActivity) => void): () => void;
}

export interface UnkernelGattCentralLike {
  readonly label?: string;
  devices(): VmBtDeviceInfo[];
  onDevice(listener: (device: VmBtDeviceInfo) => void): () => void;
  onRemove(listener: (id: string) => void): () => void;
  scan(on: boolean): void;
  connect(id: string): Promise<UnkernelGattConnectionLike>;
}

export interface UnkernelGattConnectionLike {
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

export interface UnkernelBluetoothBridgeOptions {
  createMessageChannel?: () => { port1: MessagePort; port2: MessagePort };
}

export interface UnkernelBluetoothBridgeHandle {
  dispose(): void;
}

let nextBtConnSeq = 1;

interface PendingRpc {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
}

interface RemoteConnHandlers {
  onNotify: Set<(path: VmBtGattPath, value: Uint8Array) => void>;
  onDisconnect: Set<() => void>;
}

function makeGattError(
  GattErrorCtor:
    (new (kind: VmBtGattErrorKind, message?: string) => Error) | undefined,
  kind: VmBtGattErrorKind,
  message: string,
): Error {
  if (typeof GattErrorCtor === "function") {
    return new GattErrorCtor(kind, message);
  }
  const err = new Error(message) as Error & { kind?: VmBtGattErrorKind };
  err.name = "GattError";
  err.kind = kind;
  return err;
}

function cloneForTransfer(bytes: Uint8Array): Uint8Array {
  if (
    bytes.buffer instanceof ArrayBuffer &&
    bytes.byteOffset === 0 &&
    bytes.byteLength === bytes.buffer.byteLength
  ) {
    return bytes;
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy;
}

/**
 * Bridges Unkernel's worker-side `kwbt` `BluetoothHost` and
 * `VirtualLeController` to a main-thread MessagePort consumed by
 * `VmBluetoothHost` (since Web Bluetooth is Window-only).
 */
export function attachUnkernelBluetoothBridge(
  kernel: { bluetooth?: UnkernelBluetoothHost },
  sdk: {
    VirtualLeController?: new (opts: {
      central: UnkernelGattCentralLike;
      label?: string;
    }) => UnkernelVirtualLeControllerLike;
    GattError?: new (kind: VmBtGattErrorKind, message?: string) => Error;
  },
  onConnection: (port: MessagePort, meta: VmBtConnectionMeta) => void,
  options: UnkernelBluetoothBridgeOptions = {},
): UnkernelBluetoothBridgeHandle | null {
  const btHost = kernel?.bluetooth;
  const VirtualLeController = sdk?.VirtualLeController;
  if (
    !btHost ||
    typeof btHost.attach !== "function" ||
    typeof VirtualLeController !== "function"
  ) {
    return null;
  }
  if (!options.createMessageChannel && typeof MessageChannel === "undefined") {
    return null;
  }

  const createChannel =
    options.createMessageChannel ?? (() => new MessageChannel());
  const { port1, port2 } = createChannel();
  const connectionId = `unkernel-bt-${nextBtConnSeq++}`;

  let disposed = false;
  let nextCallId = 1;
  let attachedFlag = false;
  const pendingCalls = new Map<number, PendingRpc>();
  const knownDevices = new Map<string, VmBtDeviceInfo>();
  const deviceListeners = new Set<(device: VmBtDeviceInfo) => void>();
  const removeListeners = new Set<(id: string) => void>();
  const activeConns = new Map<number, RemoteConnHandlers>();

  let controller: UnkernelVirtualLeControllerLike | null = null;

  const postToMain = (msg: VmBtWorkerToMainMessage): void => {
    if (disposed) return;
    const transfer: Transferable[] = [];
    if (msg.type === "bt-rpc" && msg.op === "write") {
      const value = msg.args[2];
      if (value instanceof Uint8Array) {
        const cloned = cloneForTransfer(value);
        msg = {
          ...msg,
          args: [msg.args[0], msg.args[1], cloned, msg.args[3]],
        };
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
    const act = controller?.activity ?? { scanning: false, connected: [] };
    postToMain({
      type: "bt-state",
      probed: Boolean(btHost.probed),
      attached: attachedFlag,
      address: controller?.addressText ?? null,
      scanning: Boolean(act.scanning),
      connectedIds: Array.isArray(act.connected) ? [...act.connected] : [],
    });
  };

  const callRpc = (op: VmBtRpcOp, args: unknown[]): Promise<unknown> => {
    if (disposed) {
      return Promise.reject(
        makeGattError(
          sdk.GattError,
          "disconnected",
          "Bluetooth bridge disposed.",
        ),
      );
    }
    const callId = nextCallId++;
    return new Promise<unknown>((resolve, reject) => {
      pendingCalls.set(callId, { resolve, reject });
      postToMain({ type: "bt-rpc", callId, op, args });
    });
  };

  const central: UnkernelGattCentralLike = {
    label: "Web Bluetooth (main thread)",
    devices: () => Array.from(knownDevices.values()).map((d) => ({ ...d })),
    onDevice: (listener) => {
      deviceListeners.add(listener);
      return () => deviceListeners.delete(listener);
    },
    onRemove: (listener) => {
      removeListeners.add(listener);
      return () => removeListeners.delete(listener);
    },
    scan: (on) => {
      postToMain({ type: "bt-scan", on: Boolean(on) });
    },
    connect: async (id) => {
      const res = (await callRpc("connect", [id])) as { connId: number };
      const connId = res.connId;
      const handlers: RemoteConnHandlers = {
        onNotify: new Set(),
        onDisconnect: new Set(),
      };
      activeConns.set(connId, handlers);

      return {
        discover: () =>
          callRpc("discover", [connId]) as Promise<VmBtGattServiceInfo[]>,
        read: (path) => callRpc("read", [connId, path]) as Promise<Uint8Array>,
        write: async (path, value, withResponse) => {
          await callRpc("write", [connId, path, value, withResponse]);
        },
        subscribe: async (path, on) => {
          await callRpc("subscribe", [connId, path, on]);
        },
        onNotify: (listener) => {
          handlers.onNotify.add(listener);
          return () => handlers.onNotify.delete(listener);
        },
        onDisconnect: (listener) => {
          handlers.onDisconnect.add(listener);
          return () => handlers.onDisconnect.delete(listener);
        },
        disconnect: () => {
          activeConns.delete(connId);
          void callRpc("disconnect", [connId]).catch(() => {});
        },
      };
    },
  };

  controller = new VirtualLeController({ central });
  const unsubActivity =
    typeof controller.onActivity === "function"
      ? controller.onActivity(() => publishState())
      : () => {};
  const unsubHostChange =
    typeof btHost.onChange === "function"
      ? btHost.onChange(() => publishState())
      : () => {};

  port1.onmessage = (ev: MessageEvent<VmBtMainToWorkerMessage>) => {
    const msg = ev?.data;
    if (!msg || typeof msg !== "object" || disposed) {
      return;
    }

    switch (msg.type) {
      case "bt-device-added": {
        knownDevices.set(msg.device.id, msg.device);
        for (const l of Array.from(deviceListeners)) {
          try {
            l(msg.device);
          } catch {
            /* ignore listener errors */
          }
        }
        return;
      }

      case "bt-device-removed": {
        knownDevices.delete(msg.id);
        for (const l of Array.from(removeListeners)) {
          try {
            l(msg.id);
          } catch {
            /* ignore listener errors */
          }
        }
        return;
      }

      case "bt-notify": {
        const handlers = activeConns.get(msg.connId);
        if (!handlers) return;
        for (const l of Array.from(handlers.onNotify)) {
          try {
            l(msg.path, msg.value);
          } catch {
            /* ignore notify errors */
          }
        }
        return;
      }

      case "bt-disconnected": {
        const handlers = activeConns.get(msg.connId);
        if (!handlers) return;
        activeConns.delete(msg.connId);
        for (const l of Array.from(handlers.onDisconnect)) {
          try {
            l();
          } catch {
            /* ignore disconnect errors */
          }
        }
        return;
      }

      case "bt-rpc-result": {
        const pending = pendingCalls.get(msg.callId);
        if (!pending) return;
        pendingCalls.delete(msg.callId);
        if (msg.ok) {
          pending.resolve(msg.value);
        } else {
          pending.reject(makeGattError(sdk.GattError, msg.kind, msg.error));
        }
        return;
      }
    }
  };
  port1.start?.();

  onConnection(port2, {
    connectionId,
    engine: "unkernel",
    address: controller.addressText,
  });

  void btHost
    .attach(controller)
    .then(() => {
      if (disposed) return;
      attachedFlag = true;
      publishState();
    })
    .catch((err) => {
      console.warn(
        "[WebVM:bluetooth] Failed to attach VirtualLeController:",
        err,
      );
      publishState();
    });

  publishState();

  return {
    dispose(): void {
      if (disposed) return;
      postToMain({ type: "bt-closed" });
      disposed = true;
      try {
        unsubActivity();
        unsubHostChange();
      } catch {
        /* ignore unsubscribe errors */
      }
      void btHost.detach?.().catch(() => {});
      for (const pending of pendingCalls.values()) {
        pending.reject(
          makeGattError(
            sdk.GattError,
            "disconnected",
            "Bluetooth bridge disposed.",
          ),
        );
      }
      pendingCalls.clear();
      activeConns.clear();
      knownDevices.clear();
      deviceListeners.clear();
      removeListeners.clear();
      try {
        port1.onmessage = null;
        port1.close?.();
      } catch {
        /* ignore port close errors */
      }
    },
  };
}
