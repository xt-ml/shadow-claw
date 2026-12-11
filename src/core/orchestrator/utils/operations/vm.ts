import {
  CONFIG_KEYS,
  DEFAULT_GROUP_ID,
  DEFAULT_VM_BOOT_MODE,
} from "../../../../config/config.js";
import { setConfig as _defaultSetConfig } from "../../../../db/set-config.js";

import {
  normalizeUnkernelDataDiskMode,
  normalizeUnkernelDataDiskSizeGiB,
  normalizeUnkernelMemoryMiB,
  normalizeUnkernelNetMode,
  type UnkernelDataDiskMode,
  type UnkernelMemorySetting,
  type UnkernelNetMode,
} from "../../../../shell/unkernel-vm.js";
import { normalizeVMEngine } from "../../../../shell/vm.js";
import {
  normalizeX11Transport,
  type X11Transport,
} from "../../../../shell/x11-guest-helper.js";
import type { ShadowClawDatabase } from "../../../../db/db.js";
import type { VMBootMode, VMEngine } from "../../../../shell/vm.js";
import type { OrchestratorState } from "../../orchestrator-state.js";

type SetConfigFn = (
  db: ShadowClawDatabase,
  key: string,
  value: string,
) => Promise<void>;

export function openTerminalSession(
  state: Pick<OrchestratorState, "agentWorker" | "ensureWorkerReady">,
  groupId = DEFAULT_GROUP_ID,
): void {
  if (state.agentWorker) {
    state.agentWorker.postMessage({
      payload: { groupId },
      type: "vm-terminal-open",
    });

    return;
  }

  if (typeof state.ensureWorkerReady === "function") {
    void state
      .ensureWorkerReady()
      .then(() => {
        state.agentWorker?.postMessage({
          payload: { groupId },
          type: "vm-terminal-open",
        });
      })
      .catch((err) => {
        console.warn("[WebVM] Failed to initialize worker for terminal:", err);
      });
  }
}

export function closeTerminalSession(
  state: Pick<OrchestratorState, "agentWorker">,
  groupId = DEFAULT_GROUP_ID,
): void {
  state.agentWorker?.postMessage({
    payload: { groupId },
    type: "vm-terminal-close",
  });
}

export function sendTerminalInput(
  state: Pick<OrchestratorState, "agentWorker">,
  data: string,
): void {
  state.agentWorker?.postMessage({
    payload: { data },
    type: "vm-terminal-input",
  });
}

export function resizeTerminalSession(
  state: Pick<OrchestratorState, "agentWorker">,
  cols: number,
  rows: number,
): void {
  state.agentWorker?.postMessage({
    payload: { cols, rows },
    type: "vm-terminal-resize",
  });
}

export function syncTerminalWorkspace(
  state: Pick<OrchestratorState, "agentWorker">,
  groupId = DEFAULT_GROUP_ID,
): void {
  state.agentWorker?.postMessage({
    payload: { groupId },
    type: "vm-workspace-sync",
  });
}

export function flushTerminalWorkspace(
  state: Pick<OrchestratorState, "agentWorker">,
  groupId = DEFAULT_GROUP_ID,
): void {
  state.agentWorker?.postMessage({
    payload: { groupId },
    type: "vm-workspace-flush",
  });
}

export function answerUserPrompt(
  state: Pick<OrchestratorState, "agentWorker">,
  id: string,
  response: string | null,
): void {
  state.agentWorker?.postMessage({
    payload: { id, response },
    type: "ask-user-response",
  });
}

export async function setVMBootMode(
  state: Pick<
    OrchestratorState,
    "vmBootMode" | "agentWorker" | "ensureWorkerReady"
  >,
  db: ShadowClawDatabase,
  mode: VMBootMode,
  _setConfig: SetConfigFn = _defaultSetConfig,
): Promise<void> {
  const normalized =
    mode === "disabled" || mode === "9p" || mode === "ext2" || mode === "auto"
      ? mode
      : DEFAULT_VM_BOOT_MODE;
  state.vmBootMode = normalized;
  await _setConfig(db, CONFIG_KEYS.VM_BOOT_MODE, normalized);

  if (
    normalized !== "disabled" &&
    !state.agentWorker &&
    typeof state.ensureWorkerReady === "function"
  ) {
    await state.ensureWorkerReady();
  }

  state.agentWorker?.postMessage({
    payload: { mode: normalized },
    type: "set-vm-mode",
  });
}

export async function setVMBootHost(
  state: Pick<OrchestratorState, "agentWorker" | "ensureWorkerReady">,
  db: ShadowClawDatabase,
  bootHost: string,
  _setConfig: SetConfigFn = _defaultSetConfig,
): Promise<void> {
  const normalized = typeof bootHost === "string" ? bootHost.trim() : "";
  await _setConfig(db, CONFIG_KEYS.VM_BOOT_HOST, normalized);

  if (!state.agentWorker && typeof state.ensureWorkerReady === "function") {
    await state.ensureWorkerReady();
  }

  state.agentWorker?.postMessage({
    payload: { bootHost: normalized },
    type: "set-vm-mode",
  });
}

export async function setVMNetworkRelayURL(
  state: Pick<OrchestratorState, "agentWorker" | "ensureWorkerReady">,
  db: ShadowClawDatabase,
  relayUrl: string,
  _setConfig: SetConfigFn = _defaultSetConfig,
): Promise<void> {
  const normalized = typeof relayUrl === "string" ? relayUrl.trim() : "";
  await _setConfig(db, CONFIG_KEYS.VM_NETWORK_RELAY_URL, normalized);

  if (!state.agentWorker && typeof state.ensureWorkerReady === "function") {
    await state.ensureWorkerReady();
  }

  state.agentWorker?.postMessage({
    payload: { networkRelayUrl: normalized },
    type: "set-vm-mode",
  });
}

export async function setVMEngine(
  state: Pick<
    OrchestratorState,
    "vmEngine" | "agentWorker" | "ensureWorkerReady"
  >,
  db: ShadowClawDatabase,
  engine: VMEngine,
  _setConfig: SetConfigFn = _defaultSetConfig,
): Promise<void> {
  const normalized = normalizeVMEngine(engine);
  state.vmEngine = normalized;
  await _setConfig(db, CONFIG_KEYS.VM_ENGINE, normalized);

  if (!state.agentWorker && typeof state.ensureWorkerReady === "function") {
    await state.ensureWorkerReady();
  }

  state.agentWorker?.postMessage({
    payload: { engine: normalized },
    type: "set-vm-mode",
  });
}

export async function setVMUnkernelAssetBaseUrl(
  state: Pick<OrchestratorState, "agentWorker" | "ensureWorkerReady">,
  db: ShadowClawDatabase,
  assetBaseUrl: string,
  _setConfig: SetConfigFn = _defaultSetConfig,
): Promise<void> {
  const normalized =
    typeof assetBaseUrl === "string" ? assetBaseUrl.trim() : "";
  await _setConfig(db, CONFIG_KEYS.VM_UNKERNEL_ASSET_BASE_URL, normalized);

  if (!state.agentWorker && typeof state.ensureWorkerReady === "function") {
    await state.ensureWorkerReady();
  }

  state.agentWorker?.postMessage({
    payload: { unkernelAssetBaseUrl: normalized },
    type: "set-vm-mode",
  });
}

export async function setVMUnkernelNetMode(
  state: Pick<OrchestratorState, "agentWorker" | "ensureWorkerReady">,
  db: ShadowClawDatabase,
  netMode: UnkernelNetMode | string,
  _setConfig: SetConfigFn = _defaultSetConfig,
): Promise<void> {
  const normalized = normalizeUnkernelNetMode(netMode);
  await _setConfig(db, CONFIG_KEYS.VM_UNKERNEL_NET_MODE, normalized);

  if (!state.agentWorker && typeof state.ensureWorkerReady === "function") {
    await state.ensureWorkerReady();
  }

  state.agentWorker?.postMessage({
    payload: { unkernelNetMode: normalized },
    type: "set-vm-mode",
  });
}

export async function setVMUnkernelWispUrl(
  state: Pick<OrchestratorState, "agentWorker" | "ensureWorkerReady">,
  db: ShadowClawDatabase,
  wispUrl: string,
  _setConfig: SetConfigFn = _defaultSetConfig,
): Promise<void> {
  const normalized = typeof wispUrl === "string" ? wispUrl.trim() : "";
  await _setConfig(db, CONFIG_KEYS.VM_UNKERNEL_WISP_URL, normalized);

  if (!state.agentWorker && typeof state.ensureWorkerReady === "function") {
    await state.ensureWorkerReady();
  }

  state.agentWorker?.postMessage({
    payload: { unkernelWispUrl: normalized },
    type: "set-vm-mode",
  });
}

export async function setVMUnkernelGatewayUrl(
  state: Pick<OrchestratorState, "agentWorker" | "ensureWorkerReady">,
  db: ShadowClawDatabase,
  gatewayUrl: string,
  _setConfig: SetConfigFn = _defaultSetConfig,
): Promise<void> {
  const normalized = typeof gatewayUrl === "string" ? gatewayUrl.trim() : "";
  await _setConfig(db, CONFIG_KEYS.VM_UNKERNEL_GATEWAY_URL, normalized);

  if (!state.agentWorker && typeof state.ensureWorkerReady === "function") {
    await state.ensureWorkerReady();
  }

  state.agentWorker?.postMessage({
    payload: { unkernelGatewayUrl: normalized },
    type: "set-vm-mode",
  });
}

export async function setVMUnkernelMemoryMiB(
  state: Pick<OrchestratorState, "agentWorker" | "ensureWorkerReady">,
  db: ShadowClawDatabase,
  memoryMiB: UnkernelMemorySetting | string | number,
  _setConfig: SetConfigFn = _defaultSetConfig,
): Promise<void> {
  const normalized = normalizeUnkernelMemoryMiB(memoryMiB);
  await _setConfig(db, CONFIG_KEYS.VM_UNKERNEL_MEMORY_MIB, String(normalized));

  if (!state.agentWorker && typeof state.ensureWorkerReady === "function") {
    await state.ensureWorkerReady();
  }

  state.agentWorker?.postMessage({
    payload: { unkernelMemoryMiB: normalized },
    type: "set-vm-mode",
  });
}

export async function setVMUnkernelDataDiskMode(
  state: Pick<OrchestratorState, "agentWorker" | "ensureWorkerReady">,
  db: ShadowClawDatabase,
  mode: UnkernelDataDiskMode | string,
  _setConfig: SetConfigFn = _defaultSetConfig,
): Promise<void> {
  const normalized = normalizeUnkernelDataDiskMode(mode);
  await _setConfig(db, CONFIG_KEYS.VM_UNKERNEL_DATA_DISK_MODE, normalized);

  if (!state.agentWorker && typeof state.ensureWorkerReady === "function") {
    await state.ensureWorkerReady();
  }

  state.agentWorker?.postMessage({
    payload: { unkernelDataDiskMode: normalized },
    type: "set-vm-mode",
  });
}

export async function setVMUnkernelDataDiskSizeGiB(
  state: Pick<OrchestratorState, "agentWorker" | "ensureWorkerReady">,
  db: ShadowClawDatabase,
  sizeGiB: number | string,
  _setConfig: SetConfigFn = _defaultSetConfig,
): Promise<void> {
  const normalized = normalizeUnkernelDataDiskSizeGiB(sizeGiB);
  await _setConfig(
    db,
    CONFIG_KEYS.VM_UNKERNEL_DATA_DISK_SIZE_GIB,
    String(normalized),
  );

  if (!state.agentWorker && typeof state.ensureWorkerReady === "function") {
    await state.ensureWorkerReady();
  }

  state.agentWorker?.postMessage({
    payload: { unkernelDataDiskSizeGiB: normalized },
    type: "set-vm-mode",
  });
}

export async function setVMX11Backdrop(
  state: Pick<OrchestratorState, "events">,
  db: ShadowClawDatabase,
  enabled: boolean,
  _setConfig: SetConfigFn = _defaultSetConfig,
): Promise<void> {
  const normalized = Boolean(enabled);
  await _setConfig(
    db,
    CONFIG_KEYS.VM_X11_BACKDROP,
    normalized ? "true" : "false",
  );

  state.events?.emit?.("vm-x11-backdrop-change", { enabled: normalized });
}

export async function setVMSoundEnabled(
  state: Pick<OrchestratorState, "agentWorker" | "ensureWorkerReady">,
  db: ShadowClawDatabase,
  enabled: boolean,
  _setConfig: SetConfigFn = _defaultSetConfig,
): Promise<void> {
  const normalized = Boolean(enabled);
  await _setConfig(
    db,
    CONFIG_KEYS.VM_SOUND_ENABLED,
    normalized ? "true" : "false",
  );

  if (!state.agentWorker && typeof state.ensureWorkerReady === "function") {
    await state.ensureWorkerReady();
  }

  state.agentWorker?.postMessage({
    payload: { soundEnabled: normalized },
    type: "set-vm-mode",
  });
}

export async function setVMX11Enabled(
  state: Pick<OrchestratorState, "agentWorker" | "ensureWorkerReady">,
  db: ShadowClawDatabase,
  enabled: boolean,
  _setConfig: SetConfigFn = _defaultSetConfig,
): Promise<void> {
  const normalized = Boolean(enabled);
  await _setConfig(
    db,
    CONFIG_KEYS.VM_X11_ENABLED,
    normalized ? "true" : "false",
  );

  if (!state.agentWorker && typeof state.ensureWorkerReady === "function") {
    await state.ensureWorkerReady();
  }

  state.agentWorker?.postMessage({
    payload: { x11Enabled: normalized },
    type: "set-vm-mode",
  });
}

export async function setVMX11Transport(
  state: Pick<OrchestratorState, "agentWorker" | "ensureWorkerReady">,
  db: ShadowClawDatabase,
  transport: X11Transport | string,
  _setConfig: SetConfigFn = _defaultSetConfig,
): Promise<void> {
  const normalized = normalizeX11Transport(transport);
  await _setConfig(db, CONFIG_KEYS.VM_X11_TRANSPORT, normalized);

  if (!state.agentWorker && typeof state.ensureWorkerReady === "function") {
    await state.ensureWorkerReady();
  }

  state.agentWorker?.postMessage({
    payload: { x11Transport: normalized },
    type: "set-vm-mode",
  });
}

export async function resetVMUnkernelDataDisk(
  state: Pick<OrchestratorState, "agentWorker" | "ensureWorkerReady">,
): Promise<void> {
  if (!state.agentWorker && typeof state.ensureWorkerReady === "function") {
    await state.ensureWorkerReady();
  }

  state.agentWorker?.postMessage({
    type: "vm-unkernel-reset-data-disk",
  });
}

export async function startWebVMKiosk(
  state: Pick<OrchestratorState, "agentWorker" | "ensureWorkerReady">,
  config: Record<string, unknown>,
  options?: { forceReprovision?: boolean; groupId?: string },
): Promise<void> {
  if (!state.agentWorker && typeof state.ensureWorkerReady === "function") {
    await state.ensureWorkerReady();
  }

  state.agentWorker?.postMessage({
    type: "vm-kiosk-start",
    payload: {
      config,
      ...(options?.forceReprovision ? { forceReprovision: true } : {}),
      ...(options?.groupId ? { groupId: options.groupId } : {}),
    },
  });
}

export async function relaunchWebVMKiosk(
  state: Pick<OrchestratorState, "agentWorker" | "ensureWorkerReady">,
  groupId?: string,
): Promise<void> {
  if (!state.agentWorker && typeof state.ensureWorkerReady === "function") {
    await state.ensureWorkerReady();
  }

  state.agentWorker?.postMessage({
    type: "vm-kiosk-relaunch",
    payload: groupId ? { groupId } : {},
  });
}

export function respondX11Request(
  state: {
    agentWorker?: { postMessage: (msg: any) => void } | null;
  },
  id: string,
  result?: unknown,
  error?: string,
): void {
  state.agentWorker?.postMessage({
    type: "vm-x11-response",
    payload:
      typeof error === "string" && error.length > 0
        ? { id, error }
        : { id, result },
  });
}
