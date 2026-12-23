// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 ShadowClaw contributors

import {
  getSharedVmSerialHost,
  type VmSerialHost,
} from "../../../utils/vm-serial-host.js";
import type { VMSerialConnectionPayload } from "../../../subsystems/worker/types.js";

/**
 * Attaches an incoming WebVM Serial (`kwserial`) MessagePort to ShadowClaw's
 * shared main-thread `VmSerialHost`. Never invokes `navigator.serial`.
 */
export function handleOrchestratorSerialConnection(
  payload: Partial<VMSerialConnectionPayload> | null | undefined,
  host: VmSerialHost = getSharedVmSerialHost(),
): VmSerialHost | null {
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
          ports: typeof payload.ports === "number" ? payload.ports : 0,
        }
      : undefined,
  );
  return host;
}

/**
 * Disposes any currently active WebVM Serial MessagePort connection.
 */
export function disposeActiveVmSerialConnection(
  host: VmSerialHost = getSharedVmSerialHost(),
): void {
  host.dispose();
}
