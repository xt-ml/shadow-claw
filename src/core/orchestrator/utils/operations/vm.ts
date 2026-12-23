import {
  CONFIG_KEYS,
  DEFAULT_GROUP_ID,
  DEFAULT_VM_BOOT_MODE,
} from "../../../../config/config.js";
import { setConfig as _defaultSetConfig } from "../../../../db/set-config.js";

import {
  normalizeUnkernelDistro,
  normalizeUnkernelReleaseTag,
  type UnkernelDistro,
} from "../../../../shell/unkernel-assets.js";
import {
  normalizeUnkernelDataDiskMode,
  normalizeUnkernelDataDiskSizeGiB,
  normalizeUnkernelMemoryMiB,
  normalizeUnkernelNetMode,
  normalizeUnkernelPackageMirrorUrl,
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
import type {
  VMStageFileInput,
  VMStagedFileResult,
} from "../../../../shell/vm-stage-files.js";
import type { X11KeyboardRuntimeOverrides } from "../../../../utils/webvm-config.js";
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

export async function setVMUnkernelReleaseTag(
  state: Pick<OrchestratorState, "agentWorker" | "ensureWorkerReady">,
  db: ShadowClawDatabase,
  releaseTag: string,
  _setConfig: SetConfigFn = _defaultSetConfig,
): Promise<string> {
  const normalized = normalizeUnkernelReleaseTag(releaseTag);
  await _setConfig(db, CONFIG_KEYS.VM_UNKERNEL_RELEASE_TAG, normalized);

  if (!state.agentWorker && typeof state.ensureWorkerReady === "function") {
    await state.ensureWorkerReady();
  }

  state.agentWorker?.postMessage({
    payload: { unkernelReleaseTag: normalized },
    type: "set-vm-mode",
  });
  return normalized;
}

export async function setVMUnkernelDistro(
  state: Pick<OrchestratorState, "agentWorker" | "ensureWorkerReady">,
  db: ShadowClawDatabase,
  distro: UnkernelDistro | string,
  _setConfig: SetConfigFn = _defaultSetConfig,
): Promise<UnkernelDistro> {
  const normalized = normalizeUnkernelDistro(distro);
  await _setConfig(db, CONFIG_KEYS.VM_UNKERNEL_DISTRO, normalized);

  if (!state.agentWorker && typeof state.ensureWorkerReady === "function") {
    await state.ensureWorkerReady();
  }

  state.agentWorker?.postMessage({
    payload: { unkernelDistro: normalized },
    type: "set-vm-mode",
  });
  return normalized;
}

export async function setVMUnkernelImage(
  state: Pick<OrchestratorState, "agentWorker" | "ensureWorkerReady">,
  db: ShadowClawDatabase,
  options: {
    releaseTag?: string | null;
    distro?: UnkernelDistro | string | null;
  },
  _setConfig: SetConfigFn = _defaultSetConfig,
): Promise<{ releaseTag: string; distro: UnkernelDistro }> {
  const releaseTag = normalizeUnkernelReleaseTag(options.releaseTag);
  const distro = normalizeUnkernelDistro(options.distro);

  await _setConfig(db, CONFIG_KEYS.VM_UNKERNEL_RELEASE_TAG, releaseTag);
  await _setConfig(db, CONFIG_KEYS.VM_UNKERNEL_DISTRO, distro);

  if (!state.agentWorker && typeof state.ensureWorkerReady === "function") {
    await state.ensureWorkerReady();
  }

  state.agentWorker?.postMessage({
    payload: {
      unkernelReleaseTag: releaseTag,
      unkernelDistro: distro,
    },
    type: "set-vm-mode",
  });

  return { releaseTag, distro };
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

async function setVMUnkernelPackageMirror(
  state: Pick<OrchestratorState, "agentWorker" | "ensureWorkerReady">,
  db: ShadowClawDatabase,
  distro: UnkernelDistro,
  mirrorUrl: string,
  _setConfig: SetConfigFn,
): Promise<void> {
  const normalized = normalizeUnkernelPackageMirrorUrl(mirrorUrl, distro);
  const configKey =
    distro === "debian"
      ? CONFIG_KEYS.VM_UNKERNEL_DEBIAN_MIRROR
      : CONFIG_KEYS.VM_UNKERNEL_ALPINE_MIRROR;
  await _setConfig(db, configKey, normalized);

  if (!state.agentWorker && typeof state.ensureWorkerReady === "function") {
    await state.ensureWorkerReady();
  }

  state.agentWorker?.postMessage({
    payload:
      distro === "debian"
        ? { unkernelDebianMirror: normalized }
        : { unkernelAlpineMirror: normalized },
    type: "set-vm-mode",
  });
}

export async function setVMUnkernelAlpineMirror(
  state: Pick<OrchestratorState, "agentWorker" | "ensureWorkerReady">,
  db: ShadowClawDatabase,
  mirrorUrl: string,
  _setConfig: SetConfigFn = _defaultSetConfig,
): Promise<void> {
  await setVMUnkernelPackageMirror(state, db, "alpine", mirrorUrl, _setConfig);
}

export async function setVMUnkernelDebianMirror(
  state: Pick<OrchestratorState, "agentWorker" | "ensureWorkerReady">,
  db: ShadowClawDatabase,
  mirrorUrl: string,
  _setConfig: SetConfigFn = _defaultSetConfig,
): Promise<void> {
  await setVMUnkernelPackageMirror(state, db, "debian", mirrorUrl, _setConfig);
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

function normalizeKeyboardOverrideChoice<T extends string>(
  value: unknown,
  allowed: readonly T[],
): string {
  return typeof value === "string" &&
    (allowed as readonly string[]).includes(value)
    ? value
    : "";
}

export async function setVMX11KeyboardConfig(
  state: Pick<OrchestratorState, "events">,
  db: ShadowClawDatabase,
  overrides: X11KeyboardRuntimeOverrides,
  _setConfig: SetConfigFn = _defaultSetConfig,
): Promise<X11KeyboardRuntimeOverrides> {
  const normalized: X11KeyboardRuntimeOverrides = {
    virtualKeyboard: normalizeKeyboardOverrideChoice(
      overrides.virtualKeyboard,
      ["auto", "system", "builtin", "off"],
    ),
    showToggleButton: normalizeKeyboardOverrideChoice(
      overrides.showToggleButton,
      ["auto", "always", "never"],
    ),
    showToolbar: normalizeKeyboardOverrideChoice(overrides.showToolbar, [
      "auto",
      "always",
      "never",
    ]),
    layout: typeof overrides.layout === "string" ? overrides.layout.trim() : "",
  };

  await _setConfig(
    db,
    CONFIG_KEYS.VM_X11_KEYBOARD_MODE,
    normalized.virtualKeyboard ?? "",
  );
  await _setConfig(
    db,
    CONFIG_KEYS.VM_X11_KEYBOARD_TOGGLE_BUTTON,
    normalized.showToggleButton ?? "",
  );
  await _setConfig(
    db,
    CONFIG_KEYS.VM_X11_KEYBOARD_TOOLBAR,
    normalized.showToolbar ?? "",
  );
  await _setConfig(
    db,
    CONFIG_KEYS.VM_X11_KEYBOARD_LAYOUT,
    normalized.layout ?? "",
  );

  state.events?.emit?.("vm-x11-keyboard-change", { overrides: normalized });
  return normalized;
}

export function toggleVMX11Keyboard(state: Pick<OrchestratorState, "events">): {
  handled: boolean;
  open: boolean;
} {
  const result = { handled: false, open: false };
  state.events?.emit?.("vm-x11-keyboard-toggle", {
    onResult: (open: boolean) => {
      result.handled = true;
      result.open = Boolean(open);
    },
  });
  return result;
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

export async function setVMUsbEnabled(
  state: Pick<OrchestratorState, "agentWorker" | "ensureWorkerReady">,
  db: ShadowClawDatabase,
  enabled: boolean,
  _setConfig: SetConfigFn = _defaultSetConfig,
): Promise<void> {
  const normalized = Boolean(enabled);
  await _setConfig(
    db,
    CONFIG_KEYS.VM_USB_ENABLED,
    normalized ? "true" : "false",
  );

  if (!state.agentWorker && typeof state.ensureWorkerReady === "function") {
    await state.ensureWorkerReady();
  }

  state.agentWorker?.postMessage({
    payload: { usbEnabled: normalized },
    type: "set-vm-mode",
  });
}

export async function setVMBluetoothEnabled(
  state: Pick<OrchestratorState, "agentWorker" | "ensureWorkerReady">,
  db: ShadowClawDatabase,
  enabled: boolean,
  _setConfig: SetConfigFn = _defaultSetConfig,
): Promise<void> {
  const normalized = Boolean(enabled);
  await _setConfig(
    db,
    CONFIG_KEYS.VM_BLUETOOTH_ENABLED,
    normalized ? "true" : "false",
  );

  if (!state.agentWorker && typeof state.ensureWorkerReady === "function") {
    await state.ensureWorkerReady();
  }

  state.agentWorker?.postMessage({
    payload: { bluetoothEnabled: normalized },
    type: "set-vm-mode",
  });
}

export async function setVMBluetoothServices(
  db: ShadowClawDatabase,
  servicesText: string,
  _setConfig: SetConfigFn = _defaultSetConfig,
): Promise<void> {
  const normalized =
    typeof servicesText === "string" ? servicesText.trim() : "";
  await _setConfig(db, CONFIG_KEYS.VM_BLUETOOTH_SERVICES, normalized);
}

export async function setVMSerialEnabled(
  state: Pick<OrchestratorState, "agentWorker" | "ensureWorkerReady">,
  db: ShadowClawDatabase,
  enabled: boolean,
  _setConfig: SetConfigFn = _defaultSetConfig,
): Promise<void> {
  const normalized = Boolean(enabled);
  await _setConfig(
    db,
    CONFIG_KEYS.VM_SERIAL_ENABLED,
    normalized ? "true" : "false",
  );

  if (!state.agentWorker && typeof state.ensureWorkerReady === "function") {
    await state.ensureWorkerReady();
  }

  state.agentWorker?.postMessage({
    payload: { serialEnabled: normalized },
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

const DEFAULT_STAGE_FILES_TIMEOUT_MS = 60_000;
let stageFilesSeq = 0;

export async function stageFilesToVM(
  state: Pick<
    OrchestratorState,
    "agentWorker" | "ensureWorkerReady" | "events"
  >,
  options: {
    files: VMStageFileInput[];
    groupId?: string;
    stagingDir?: string;
    persistToWorkspace?: boolean;
    maxFileBytes?: number;
    maxTotalBytes?: number;
    maxFilesPerDrop?: number;
    timeoutMs?: number;
  },
): Promise<VMStagedFileResult[]> {
  if (!state.agentWorker && typeof state.ensureWorkerReady === "function") {
    await state.ensureWorkerReady();
  }
  if (!state.agentWorker) {
    throw new Error("VM worker is not available.");
  }

  const requestId = `stage-${Date.now()}-${++stageFilesSeq}`;
  const timeoutMs =
    typeof options.timeoutMs === "number" && options.timeoutMs > 0
      ? options.timeoutMs
      : DEFAULT_STAGE_FILES_TIMEOUT_MS;

  const transferables: ArrayBuffer[] = [];
  const wireFiles = options.files.map((file) => {
    const view = file.bytes;
    const isExactBuffer =
      view.byteOffset === 0 && view.byteLength === view.buffer.byteLength;
    const copy = isExactBuffer
      ? (view.buffer as ArrayBuffer).slice(0)
      : view.slice().buffer;
    transferables.push(copy);
    return {
      name: file.name,
      buffer: copy,
      ...(file.mimeType ? { mimeType: file.mimeType } : {}),
    };
  });

  return new Promise<VMStagedFileResult[]>((resolve, reject) => {
    let settled = false;
    const onResult = (payload: any) => {
      if (settled || !payload || payload.requestId !== requestId) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      state.events?.off?.("vm-stage-files-result", onResult);
      if (payload.ok) {
        resolve(Array.isArray(payload.staged) ? payload.staged : []);
      } else {
        reject(new Error(payload.error || "Failed to stage files into VM."));
      }
    };

    const timer = setTimeout(() => {
      if (settled) {
        return;
      }
      settled = true;
      state.events?.off?.("vm-stage-files-result", onResult);
      reject(
        new Error(`Timed out staging files into VM after ${timeoutMs}ms.`),
      );
    }, timeoutMs);

    state.events?.on?.("vm-stage-files-result", onResult);

    try {
      state.agentWorker!.postMessage(
        {
          type: "vm-stage-files",
          payload: {
            requestId,
            ...(options.groupId ? { groupId: options.groupId } : {}),
            ...(options.stagingDir ? { stagingDir: options.stagingDir } : {}),
            ...(typeof options.persistToWorkspace === "boolean"
              ? { persistToWorkspace: options.persistToWorkspace }
              : {}),
            ...(typeof options.maxFileBytes === "number"
              ? { maxFileBytes: options.maxFileBytes }
              : {}),
            ...(typeof options.maxTotalBytes === "number"
              ? { maxTotalBytes: options.maxTotalBytes }
              : {}),
            ...(typeof options.maxFilesPerDrop === "number"
              ? { maxFilesPerDrop: options.maxFilesPerDrop }
              : {}),
            files: wireFiles,
          },
        },
        transferables,
      );
    } catch (err) {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        state.events?.off?.("vm-stage-files-result", onResult);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    }
  });
}

const DEFAULT_VM_APPS_TIMEOUT_MS = 30_000;
let vmAppsSeq = 0;

/**
 * Request a `.desktop` launcher operation (`list` | `launch` | `icon`) from the
 * VM worker and await its `vm-apps-result`.
 */
export async function requestVMApps<T = unknown>(
  state: Pick<
    OrchestratorState,
    "agentWorker" | "ensureWorkerReady" | "events"
  >,
  request: {
    action: "list" | "launch" | "icon";
    id?: string;
    icon?: string;
    timeoutMs?: number;
  },
): Promise<T> {
  if (!state.agentWorker && typeof state.ensureWorkerReady === "function") {
    await state.ensureWorkerReady();
  }
  if (!state.agentWorker) {
    throw new Error("VM worker is not available.");
  }

  const requestId = `apps-${Date.now()}-${++vmAppsSeq}`;
  const timeoutMs =
    typeof request.timeoutMs === "number" && request.timeoutMs > 0
      ? request.timeoutMs
      : DEFAULT_VM_APPS_TIMEOUT_MS;

  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const finish = () => {
      settled = true;
      clearTimeout(timer);
      state.events?.off?.("vm-apps-result", onResult);
    };
    const onResult = (payload: any) => {
      if (settled || !payload || payload.requestId !== requestId) {
        return;
      }
      finish();
      if (payload.ok) {
        resolve(payload.result as T);
      } else {
        reject(new Error(payload.error || "VM app request failed."));
      }
    };
    const timer = setTimeout(() => {
      if (settled) {
        return;
      }
      finish();
      reject(new Error(`VM app request timed out after ${timeoutMs}ms.`));
    }, timeoutMs);

    state.events?.on?.("vm-apps-result", onResult);

    try {
      state.agentWorker!.postMessage({
        type: "vm-apps-request",
        payload: {
          requestId,
          action: request.action,
          ...(request.id ? { id: request.id } : {}),
          ...(request.icon ? { icon: request.icon } : {}),
        },
      });
    } catch (err) {
      if (!settled) {
        finish();
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    }
  });
}
