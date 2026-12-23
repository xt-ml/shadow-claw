// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 ShadowClaw contributors

import {
  getSharedVmUsbHost,
  type VmUsbHost,
} from "../../../utils/vm-usb-host.js";
import type { VMUsbConnectionPayload } from "../../../subsystems/worker/types.js";

/**
 * Attaches an incoming WebVM USB (`kwusb`) MessagePort to ShadowClaw's shared
 * main-thread `VmUsbHost`. Never calls `navigator.usb` or prompts the user.
 */
export function handleOrchestratorUsbConnection(
  payload: Partial<VMUsbConnectionPayload> | null | undefined,
  host: VmUsbHost = getSharedVmUsbHost(),
): VmUsbHost | null {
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
 * Disposes any currently active WebVM USB MessagePort connection.
 */
export function disposeActiveVmUsbConnection(
  host: VmUsbHost = getSharedVmUsbHost(),
): void {
  host.dispose();
}
