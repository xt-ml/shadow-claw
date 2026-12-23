// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 ShadowClaw contributors

import {
  getSharedVmBluetoothHost,
  type VmBluetoothHost,
} from "../../../utils/vm-bluetooth-host.js";
import type { VMBluetoothConnectionPayload } from "../../../subsystems/worker/types.js";

/**
 * Attaches an incoming WebVM Bluetooth (`kwbt`) MessagePort to ShadowClaw's
 * shared main-thread `VmBluetoothHost`. Never invokes `navigator.bluetooth`.
 */
export function handleOrchestratorBluetoothConnection(
  payload: Partial<VMBluetoothConnectionPayload> | null | undefined,
  host: VmBluetoothHost = getSharedVmBluetoothHost(),
): VmBluetoothHost | null {
  const port = payload?.port;
  if (!port) {
    return null;
  }

  if (!host.isSupported()) {
    try {
      port.close?.();
    } catch {
      /* ignore port close errors */
    }
    host.dispose();
    return null;
  }

  host.attachMessagePort(
    port,
    payload.connectionId
      ? {
          connectionId: payload.connectionId,
          engine: "unkernel",
          ...(payload.address ? { address: payload.address } : {}),
        }
      : undefined,
  );
  return host;
}

/**
 * Disposes any currently active WebVM Bluetooth MessagePort connection.
 */
export function disposeActiveVmBluetoothConnection(
  host: VmBluetoothHost = getSharedVmBluetoothHost(),
): void {
  host.dispose();
}
