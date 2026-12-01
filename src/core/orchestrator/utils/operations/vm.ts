import { CONFIG_KEYS, DEFAULT_GROUP_ID } from "../../../../config/config.js";
import { setConfig as _defaultSetConfig } from "../../../../db/set-config.js";

import { normalizeVMEngine } from "../../../../shell/vm.js";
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
      : "disabled";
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
