import { CONFIG_KEYS, DEFAULT_GROUP_ID } from "../../config/config.js";
import { openDatabase } from "../../db/open-database.js";
import { setConfig } from "../../db/set-config.js";

import {
  attachTerminalWorkspaceAutoSync,
  bootVM,
  createTerminalSession,
  flushVMWorkspaceToHost,
  getVMBootModePreference,
  getVMStatus,
  isVMBusy,
  resetUnkernelVMDataDisk,
  setVMAllowFullInternetAccessPreference,
  setVMBootHostPreference,
  setVMBootModePreference,
  setVMEnginePreference,
  setVMNetworkRelayURLPreference,
  setVMUnkernelAlpineMirrorPreference,
  setVMUnkernelAssetBaseUrlPreference,
  setVMUnkernelDataDiskModePreference,
  setVMUnkernelDataDiskSizeGiBPreference,
  setVMUnkernelDebianMirrorPreference,
  setVMUnkernelDiskNamespacePreference,
  setVMUnkernelDistroPreference,
  setVMUnkernelGatewayUrlPreference,
  setVMUnkernelMemoryMiBPreference,
  setVMUnkernelNetModePreference,
  setVMUnkernelReleaseTagPreference,
  setVMUnkernelWispUrlPreference,
  setVMSoundEnabledPreference,
  setVMUsbEnabledPreference,
  setVMBluetoothEnabledPreference,
  setVMSerialEnabledPreference,
  setVMX11EnabledPreference,
  setVMX11TransportPreference,
  shutdownVM,
  stageFilesInVM,
  subscribeVMBootOutput,
  syncVMWorkspaceFromHost,
} from "../../shell/vm.js";

import { setStorageRoot } from "../../storage/storage.js";
import { runWebVMKioskPipeline } from "../../shell/vm-recipe-runner.js";
import type { NormalizedSiteConfigWebVM } from "../../utils/webvm-config.js";
import { handleVMAppsRequest } from "./handle-vm-apps-request.js";
import { executeTool } from "./execute-tool.js";
import { executeToolChain } from "./tool-chain.js";
import { resolveX11Request } from "../tools/vm/x11-rpc.js";
import { handleCompact } from "./handle-compact.js";
import { handleInvoke } from "./handle-invoke.js";
import { pendingTasks } from "./pending-tasks.js";
import { post } from "./post.js";
import { getToolState, setToolState } from "./tool-state.js";
import { resolveMcpReauth } from "../tools/remote-mcp/utils/resolve-mcp-reauth.js";

/** In-flight abort controllers for group tasks */
const inFlightControllers = new Map<string, AbortController>();

/** Active WebVM terminal session */
let activeTerminalSession: any = null;

let activeTerminalGroupId: string = DEFAULT_GROUP_ID;

/** Cleanup function for VM workspace auto-sync */
let detachTerminalWorkspaceAutoSync: (() => void) | null = null;

let terminalSyncWarningShown: boolean = false;

/** Active workspace sync operation to avoid parallel overlap */
let terminalWorkspaceSyncPromise: Promise<void> | null = null;

/** Queued workspace sync when one is already in flight */
let queuedTerminalWorkspaceSync: { db: any; groupId: string } | null = null;

let terminalConnectionInProgress: boolean = false;
let terminalOpenGeneration: number = 0;
let terminalOpenPromise: Promise<void> | null = null;
let pendingVMReboot: boolean = false;
let activeKioskAbortController: AbortController | null = null;
let lastKioskConfig: NormalizedSiteConfigWebVM | null = null;

/**
 * Request a 9p workspace sync from host into the VM.
 */
function requestTerminalWorkspaceSync(
  db: any,
  groupId: string,
  options: {
    emitSyncedOnSuccess?: boolean;
    showWarningOnFailure?: boolean;
  } = {},
): void {
  if (!activeTerminalSession || groupId !== activeTerminalGroupId) {
    return;
  }

  const { emitSyncedOnSuccess = false, showWarningOnFailure = false } = options;

  if (terminalWorkspaceSyncPromise) {
    queuedTerminalWorkspaceSync = { db, groupId };

    return;
  }

  terminalWorkspaceSyncPromise = syncVMWorkspaceFromHost({ db, groupId })
    .then(() => {
      if (emitSyncedOnSuccess) {
        post({
          type: "vm-workspace-synced",
          payload: { groupId },
        });
      }
    })
    .catch((err: any) => {
      console.warn("[WebVM] Failed to sync host workspace into VM:", err);

      if (showWarningOnFailure && !terminalSyncWarningShown) {
        terminalSyncWarningShown = true;
        post({
          type: "show-toast",
          payload: {
            message:
              "WebVM terminal connected, but workspace sync failed. File changes may not appear until the next sync.",
            type: "warning",
            duration: 5000,
          },
        });
      }
    })
    .finally(() => {
      terminalWorkspaceSyncPromise = null;

      if (queuedTerminalWorkspaceSync) {
        const next = queuedTerminalWorkspaceSync;
        queuedTerminalWorkspaceSync = null;
        requestTerminalWorkspaceSync(next.db, next.groupId, {
          emitSyncedOnSuccess,
          showWarningOnFailure: false,
        });
      }
    });
}

function closeTerminalSession(): boolean {
  if (detachTerminalWorkspaceAutoSync) {
    detachTerminalWorkspaceAutoSync();
    detachTerminalWorkspaceAutoSync = null;
  }

  const wasConnecting = terminalConnectionInProgress;
  terminalSyncWarningShown = false;
  terminalOpenGeneration += 1;
  terminalConnectionInProgress = false;
  terminalOpenPromise = null;

  if (activeTerminalSession) {
    activeTerminalSession.close();
    activeTerminalSession = null;
    activeTerminalGroupId = DEFAULT_GROUP_ID;

    return true;
  }

  return wasConnecting;
}

async function handleTerminalProcessExit(
  db: any,
  groupId: string,
  openToken: number,
): Promise<void> {
  if (openToken !== terminalOpenGeneration || !activeTerminalSession) {
    return;
  }

  closeTerminalSession();
  await flushVMWorkspaceToHost({ db, groupId })
    .then(() => {
      post({
        type: "vm-workspace-synced",
        payload: { groupId },
      });
    })
    .catch(() => {});

  pendingVMReboot = false;
  setVMBootModePreference("disabled");
  await setConfig(db, CONFIG_KEYS.VM_BOOT_MODE, "disabled").catch(() => {});
  await shutdownVM();

  post({
    type: "vm-terminal-closed",
    payload: { ok: true, exited: true, bootMode: "disabled" },
  });
}

export type WorkerIncomingMessageHandler = (
  db: any,
  payload: any,
  event: any,
) => Promise<void> | void;

export const INCOMING_MESSAGE_HANDLERS = new Map<
  string,
  WorkerIncomingMessageHandler
>();

// ── Agent Execution & Compaction ────────────────────────────────────────────

INCOMING_MESSAGE_HANDLERS.set("invoke", async (db, payload) => {
  const groupId = payload?.groupId;
  const controller = new AbortController();

  if (groupId) {
    const previous = inFlightControllers.get(groupId);
    if (previous) {
      previous.abort();
    }

    inFlightControllers.set(groupId, controller);
  }

  try {
    await handleInvoke(db, payload, controller.signal);
  } finally {
    if (groupId && inFlightControllers.get(groupId) === controller) {
      inFlightControllers.delete(groupId);
    }
  }
});

INCOMING_MESSAGE_HANDLERS.set("compact", async (db, payload) => {
  const groupId = payload?.groupId;
  const controller = new AbortController();

  if (groupId) {
    const previous = inFlightControllers.get(groupId);
    if (previous) {
      previous.abort();
    }

    inFlightControllers.set(groupId, controller);
  }

  try {
    await handleCompact(db, payload, controller.signal);
  } finally {
    if (groupId && inFlightControllers.get(groupId) === controller) {
      inFlightControllers.delete(groupId);
    }
  }
});

// ── Direct / Task / Skill Tool Execution ────────────────────────────────────

INCOMING_MESSAGE_HANDLERS.set("execute-direct-tool", async (db, payload) => {
  const groupId = payload?.groupId;
  const name = payload?.name;
  const input =
    payload?.input && typeof payload.input === "object" ? payload.input : {};

  if (!groupId || !name) {
    post({
      type: "error",
      payload: {
        groupId: groupId || DEFAULT_GROUP_ID,
        error: "Invalid execute-direct-tool payload.",
      },
    });

    return;
  }

  const output = await executeTool(db, name, input, groupId);
  post({ type: "response", payload: { groupId, text: output } });
});

INCOMING_MESSAGE_HANDLERS.set("execute-task-tools", async (db, payload) => {
  const groupId = payload?.groupId;
  const tools = Array.isArray(payload?.tools) ? payload.tools : [];

  if (!groupId || tools.length === 0) {
    post({
      type: "error",
      payload: {
        groupId: groupId || DEFAULT_GROUP_ID,
        error: "Invalid execute-task-tools payload.",
      },
    });

    return;
  }

  const { results } = await executeToolChain(db, groupId, tools, {
    isManual: payload.isManual,
    isTaskExecution: true,
    onStep: (tool) => {
      if (!tool.suppressToast) {
        post({
          type: "show-toast",
          payload: {
            message: `Running task tool: ${tool.name}...`,
            duration: 3000,
          },
        });
      }
    },
  });

  if (results.length > 0) {
    post({
      type: "response",
      payload: {
        groupId,
        text: results.join("\n\n"),
      },
    });
  }
});

INCOMING_MESSAGE_HANDLERS.set("execute-skill-tools", async (db, payload) => {
  const groupId = payload?.groupId;
  const tools = Array.isArray(payload?.tools) ? payload.tools : [];

  if (!groupId || tools.length === 0) {
    post({
      type: "error",
      payload: {
        groupId: groupId || DEFAULT_GROUP_ID,
        error: "Invalid execute-skill-tools payload.",
      },
    });
    return;
  }

  const { results } = await executeToolChain(db, groupId, tools, {
    isManual: true,
    isTaskExecution: false,
    onStep: (tool) => {
      if (!tool.suppressToast) {
        post({
          type: "show-toast",
          payload: {
            message: `Running skill tool: ${tool.name}...`,
            duration: 3000,
          },
        });
      }
    },
  });

  if (results.length > 0) {
    post({
      type: "response",
      payload: { groupId, text: results.join("\n\n") },
    });
  }
});

// ── Storage & Tool State ────────────────────────────────────────────────────

INCOMING_MESSAGE_HANDLERS.set("set-storage", (_db, payload) => {
  if (payload.storageHandle) {
    setStorageRoot(payload.storageHandle);
  }
});

INCOMING_MESSAGE_HANDLERS.set("update-tools", (_db, payload) => {
  const { groupId, enabledTools, systemPromptOverride } = payload;
  setToolState(groupId, enabledTools, systemPromptOverride);
});

INCOMING_MESSAGE_HANDLERS.set("execute-tool", async (db, payload, event) => {
  try {
    const toolState = getToolState(payload.groupId);
    const allowedTools = toolState?.enabledTools;
    const result = await executeTool(
      db,
      payload.name,
      payload.input,
      payload.groupId,
      { allowedTools },
    );
    (self as any).postMessage({
      type: "execute-tool-result",
      callId: event.data.callId,
      result,
    });
  } catch (err: any) {
    (self as any).postMessage({
      type: "execute-tool-result",
      callId: event.data.callId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
});

// ── Virtual Machine & Terminal ──────────────────────────────────────────────

INCOMING_MESSAGE_HANDLERS.set("set-vm-mode", async (_db, payload) => {
  const mode = payload?.mode;
  const hasMode =
    mode === "disabled" || mode === "auto" || mode === "9p" || mode === "ext2";

  const engine = payload?.engine;
  const hasEngine = engine === "unkernel" || engine === "v86";

  const hasBootHost = Object.prototype.hasOwnProperty.call(
    payload || {},
    "bootHost",
  );

  const hasNetworkRelayUrl = Object.prototype.hasOwnProperty.call(
    payload || {},
    "networkRelayUrl",
  );

  const hasUnkernelAssetBaseUrl = Object.prototype.hasOwnProperty.call(
    payload || {},
    "unkernelAssetBaseUrl",
  );

  const hasUnkernelReleaseTag = Object.prototype.hasOwnProperty.call(
    payload || {},
    "unkernelReleaseTag",
  );

  const hasUnkernelDistro = Object.prototype.hasOwnProperty.call(
    payload || {},
    "unkernelDistro",
  );

  const hasAllowFullInternetAccess = Object.prototype.hasOwnProperty.call(
    payload || {},
    "allowFullInternetAccess",
  );

  const hasUnkernelNetMode = Object.prototype.hasOwnProperty.call(
    payload || {},
    "unkernelNetMode",
  );

  const hasUnkernelWispUrl = Object.prototype.hasOwnProperty.call(
    payload || {},
    "unkernelWispUrl",
  );

  const hasUnkernelGatewayUrl = Object.prototype.hasOwnProperty.call(
    payload || {},
    "unkernelGatewayUrl",
  );

  const hasUnkernelAlpineMirror = Object.prototype.hasOwnProperty.call(
    payload || {},
    "unkernelAlpineMirror",
  );

  const hasUnkernelDebianMirror = Object.prototype.hasOwnProperty.call(
    payload || {},
    "unkernelDebianMirror",
  );

  const hasUnkernelMemoryMiB = Object.prototype.hasOwnProperty.call(
    payload || {},
    "unkernelMemoryMiB",
  );

  const hasUnkernelDataDiskMode = Object.prototype.hasOwnProperty.call(
    payload || {},
    "unkernelDataDiskMode",
  );

  const hasUnkernelDataDiskSizeGiB = Object.prototype.hasOwnProperty.call(
    payload || {},
    "unkernelDataDiskSizeGiB",
  );

  const hasSoundEnabled = Object.prototype.hasOwnProperty.call(
    payload || {},
    "soundEnabled",
  );

  const hasUsbEnabled = Object.prototype.hasOwnProperty.call(
    payload || {},
    "usbEnabled",
  );

  const hasBluetoothEnabled = Object.prototype.hasOwnProperty.call(
    payload || {},
    "bluetoothEnabled",
  );

  const hasSerialEnabled = Object.prototype.hasOwnProperty.call(
    payload || {},
    "serialEnabled",
  );

  const hasX11Enabled = Object.prototype.hasOwnProperty.call(
    payload || {},
    "x11Enabled",
  );

  const hasX11Transport = Object.prototype.hasOwnProperty.call(
    payload || {},
    "x11Transport",
  );

  const hasUnkernelDiskNamespace = Object.prototype.hasOwnProperty.call(
    payload || {},
    "unkernelDiskNamespace",
  );

  if (
    hasMode ||
    hasEngine ||
    hasBootHost ||
    hasNetworkRelayUrl ||
    hasUnkernelAssetBaseUrl ||
    hasUnkernelReleaseTag ||
    hasUnkernelDistro ||
    hasAllowFullInternetAccess ||
    hasUnkernelNetMode ||
    hasUnkernelWispUrl ||
    hasUnkernelGatewayUrl ||
    hasUnkernelAlpineMirror ||
    hasUnkernelDebianMirror ||
    hasUnkernelMemoryMiB ||
    hasUnkernelDataDiskMode ||
    hasUnkernelDataDiskSizeGiB ||
    hasSoundEnabled ||
    hasUsbEnabled ||
    hasBluetoothEnabled ||
    hasSerialEnabled ||
    hasX11Enabled ||
    hasX11Transport ||
    hasUnkernelDiskNamespace
  ) {
    if (hasMode) {
      setVMBootModePreference(mode);
    }

    if (hasEngine) {
      setVMEnginePreference(engine);
    }

    if (hasUnkernelAssetBaseUrl) {
      setVMUnkernelAssetBaseUrlPreference(payload?.unkernelAssetBaseUrl);
    }

    if (hasUnkernelReleaseTag) {
      setVMUnkernelReleaseTagPreference?.(payload?.unkernelReleaseTag);
    }

    if (hasUnkernelDistro) {
      setVMUnkernelDistroPreference?.(payload?.unkernelDistro);
    }

    if (hasBootHost) {
      setVMBootHostPreference(payload?.bootHost);
    }

    if (hasNetworkRelayUrl) {
      setVMNetworkRelayURLPreference(payload?.networkRelayUrl);
    }

    if (hasAllowFullInternetAccess) {
      setVMAllowFullInternetAccessPreference(
        Boolean(payload?.allowFullInternetAccess),
      );
    }

    if (hasUnkernelNetMode) {
      setVMUnkernelNetModePreference(payload?.unkernelNetMode);
    }

    if (hasUnkernelWispUrl) {
      setVMUnkernelWispUrlPreference(payload?.unkernelWispUrl);
    }

    if (hasUnkernelGatewayUrl) {
      setVMUnkernelGatewayUrlPreference(payload?.unkernelGatewayUrl);
    }

    if (hasUnkernelAlpineMirror) {
      setVMUnkernelAlpineMirrorPreference?.(payload?.unkernelAlpineMirror);
    }

    if (hasUnkernelDebianMirror) {
      setVMUnkernelDebianMirrorPreference?.(payload?.unkernelDebianMirror);
    }

    if (hasUnkernelMemoryMiB) {
      setVMUnkernelMemoryMiBPreference(payload?.unkernelMemoryMiB);
    }

    if (hasUnkernelDataDiskMode) {
      setVMUnkernelDataDiskModePreference(payload?.unkernelDataDiskMode);
    }

    if (hasUnkernelDataDiskSizeGiB) {
      setVMUnkernelDataDiskSizeGiBPreference(payload?.unkernelDataDiskSizeGiB);
    }

    if (hasSoundEnabled) {
      setVMSoundEnabledPreference(Boolean(payload?.soundEnabled));
    }

    if (hasUsbEnabled) {
      setVMUsbEnabledPreference?.(Boolean(payload?.usbEnabled));
    }

    if (hasBluetoothEnabled) {
      setVMBluetoothEnabledPreference?.(Boolean(payload?.bluetoothEnabled));
    }

    if (hasSerialEnabled) {
      setVMSerialEnabledPreference?.(Boolean(payload?.serialEnabled));
    }

    if (hasX11Enabled) {
      setVMX11EnabledPreference(Boolean(payload?.x11Enabled));
    }

    if (hasX11Transport) {
      setVMX11TransportPreference(payload?.x11Transport);
    }

    if (hasUnkernelDiskNamespace) {
      setVMUnkernelDiskNamespacePreference?.(payload?.unkernelDiskNamespace);
    }

    // Defer reboot only when a non-terminal command is running; when the
    // interactive terminal is open (or VM is idle), apply new VM/network
    // settings immediately by closing the stale session and rebooting.
    if (!hasMode && isVMBusy() && !activeTerminalSession) {
      pendingVMReboot = true;
      return;
    }

    pendingVMReboot = false;

    const sessionWasClosed = closeTerminalSession();
    if (sessionWasClosed) {
      post({ type: "vm-terminal-closed", payload: { ok: true } });
    }

    const effectiveMode = hasMode ? mode : getVMBootModePreference();

    await shutdownVM();

    if (effectiveMode !== "disabled") {
      Promise.resolve(bootVM()).catch((err) => {
        console.warn("[WebVM] Reboot after mode change failed:", err);
      });
    }
  }
});

INCOMING_MESSAGE_HANDLERS.set("vm-unkernel-reset-data-disk", async (db) => {
  pendingVMReboot = false;
  const sessionWasClosed = closeTerminalSession();
  if (sessionWasClosed) {
    post({ type: "vm-terminal-closed", payload: { ok: true } });
  }

  try {
    await resetUnkernelVMDataDisk();
    if (CONFIG_KEYS.VM_RECIPE_STATE) {
      await setConfig(db, CONFIG_KEYS.VM_RECIPE_STATE, "").catch(() => {});
    }
    post({ type: "vm-unkernel-data-disk-reset", payload: { ok: true } });

    if (getVMBootModePreference() !== "disabled") {
      Promise.resolve(bootVM()).catch((err) => {
        console.warn("[WebVM] Reboot after data disk reset failed:", err);
      });
    }
  } catch (err) {
    post({
      type: "vm-unkernel-data-disk-reset",
      payload: {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      },
    });
  }
});

INCOMING_MESSAGE_HANDLERS.set("vm-kiosk-start", async (db, payload) => {
  const config = payload?.config as NormalizedSiteConfigWebVM | undefined;
  if (!config || typeof config !== "object") {
    post({
      type: "vm-kiosk-stage",
      payload: {
        stage: "error",
        message: "Missing kiosk WebVM configuration.",
      },
    });
    return;
  }

  activeKioskAbortController?.abort();
  const controller = new AbortController();
  activeKioskAbortController = controller;
  lastKioskConfig = config;

  if (config.storage?.diskNamespace !== undefined) {
    setVMUnkernelDiskNamespacePreference?.(config.storage.diskNamespace);
  }

  await runWebVMKioskPipeline({
    config,
    db,
    forceReprovision: Boolean(payload?.forceReprovision),
    signal: controller.signal,
    onStage: (stagePayload) => {
      if (!controller.signal.aborted) {
        post({ type: "vm-kiosk-stage", payload: stagePayload });
      }
    },
  });
});

INCOMING_MESSAGE_HANDLERS.set("vm-kiosk-relaunch", async (db) => {
  if (!lastKioskConfig) {
    post({
      type: "vm-kiosk-stage",
      payload: {
        stage: "error",
        message: "No active kiosk configuration to relaunch.",
      },
    });
    return;
  }

  activeKioskAbortController?.abort();
  const controller = new AbortController();
  activeKioskAbortController = controller;

  await runWebVMKioskPipeline({
    config: lastKioskConfig,
    db,
    launchOnly: true,
    signal: controller.signal,
    onStage: (stagePayload) => {
      if (!controller.signal.aborted) {
        post({ type: "vm-kiosk-stage", payload: stagePayload });
      }
    },
  });
});

INCOMING_MESSAGE_HANDLERS.set("vm-terminal-open", (db, payload) => {
  const groupId =
    typeof payload?.groupId === "string" && payload.groupId
      ? payload.groupId
      : DEFAULT_GROUP_ID;

  if (activeTerminalSession) {
    activeTerminalGroupId = groupId;
    post({ type: "vm-terminal-opened", payload: { ok: true } });
    return;
  }

  if (terminalConnectionInProgress) {
    const inFlightGeneration = terminalOpenGeneration;
    void terminalOpenPromise?.then(() => {
      if (inFlightGeneration !== terminalOpenGeneration) {
        return;
      }
      if (activeTerminalSession) {
        activeTerminalGroupId = groupId;
        post({ type: "vm-terminal-opened", payload: { ok: true } });
      }
    });
    return;
  }

  const openToken = ++terminalOpenGeneration;
  terminalConnectionInProgress = true;

  const openPromise = (async () => {
    let detachBootOutput: (() => void) | null = null;

    try {
      if (pendingVMReboot) {
        pendingVMReboot = false;
        await shutdownVM();
        if (openToken !== terminalOpenGeneration) {
          return;
        }
      }

      if (!getVMStatus().ready) {
        detachBootOutput = subscribeVMBootOutput((chunk: string) => {
          if (openToken !== terminalOpenGeneration) {
            return;
          }
          post({
            type: "vm-terminal-output",
            payload: { chunk },
          });
        });

        await bootVM().catch((err: any) => {
          console.warn("[WebVM] Terminal boot failed:", err);
        });

        detachBootOutput?.();
        detachBootOutput = null;
      }

      if (openToken !== terminalOpenGeneration) {
        return;
      }

      const status = getVMStatus();
      if (!status.ready) {
        post({
          type: "vm-terminal-error",
          payload: {
            error: status.error || "WebVM is still booting.",
          },
        });
        return;
      }

      const context = { db, groupId };
      activeTerminalGroupId = groupId;

      activeTerminalSession = createTerminalSession(
        (chunk: string) => {
          post({
            type: "vm-terminal-output",
            payload: { chunk },
          });
        },
        () => {
          void handleTerminalProcessExit(db, groupId, openToken);
        },
      );

      post({ type: "vm-terminal-opened", payload: { ok: true } });
      if (status.engine !== "unkernel") {
        activeTerminalSession.send("\n");
      }

      requestTerminalWorkspaceSync(context.db, groupId, {
        emitSyncedOnSuccess: true,
        showWarningOnFailure: true,
      });

      detachTerminalWorkspaceAutoSync = (
        attachTerminalWorkspaceAutoSync as any
      )(context, () => {
        post({
          type: "vm-workspace-synced",
          payload: { groupId },
        });
      });
    } catch (err: any) {
      if (openToken !== terminalOpenGeneration) {
        return;
      }
      const msg = err instanceof Error ? err.message : String(err);
      post({
        type: "vm-terminal-error",
        payload: { error: msg },
      });
    } finally {
      if (openToken === terminalOpenGeneration) {
        terminalConnectionInProgress = false;
        terminalOpenPromise = null;
      }
      detachBootOutput?.();
    }
  })();

  terminalOpenPromise = openPromise;
});

INCOMING_MESSAGE_HANDLERS.set("vm-terminal-input", (_db, payload) => {
  const data = payload?.data;
  if (!activeTerminalSession) {
    post({
      type: "vm-terminal-error",
      payload: { error: "WebVM terminal is not connected." },
    });
    return;
  }

  if (typeof data === "string" && data.length > 0) {
    activeTerminalSession.send(data);
  }
});

INCOMING_MESSAGE_HANDLERS.set("vm-terminal-resize", (_db, payload) => {
  const cols = Number(payload?.cols);
  const rows = Number(payload?.rows);
  if (
    activeTerminalSession?.resize &&
    Number.isInteger(cols) &&
    Number.isInteger(rows) &&
    cols > 0 &&
    rows > 0
  ) {
    activeTerminalSession.resize(cols, rows);
  }
});

INCOMING_MESSAGE_HANDLERS.set("vm-terminal-close", (db, payload) => {
  const groupId =
    typeof payload?.groupId === "string" && payload.groupId
      ? payload.groupId
      : activeTerminalGroupId;

  closeTerminalSession();
  flushVMWorkspaceToHost({ db, groupId })
    .then(() => {
      post({
        type: "vm-workspace-synced",
        payload: { groupId },
      });
    })
    .catch(() => {});
  post({ type: "vm-terminal-closed", payload: { ok: true } });
});

INCOMING_MESSAGE_HANDLERS.set("vm-workspace-sync", (db, payload) => {
  const groupId =
    typeof payload?.groupId === "string" && payload.groupId
      ? payload.groupId
      : activeTerminalGroupId;

  requestTerminalWorkspaceSync(db, groupId);
});

INCOMING_MESSAGE_HANDLERS.set("vm-workspace-flush", (db, payload) => {
  const groupId =
    typeof payload?.groupId === "string" && payload.groupId
      ? payload.groupId
      : activeTerminalGroupId;

  flushVMWorkspaceToHost({ db, groupId })
    .then(() => {
      post({
        type: "vm-workspace-synced",
        payload: { groupId },
      });
    })
    .catch(() => {});
});

INCOMING_MESSAGE_HANDLERS.set("vm-stage-files", (db, payload) => {
  const requestId =
    typeof payload?.requestId === "string" ? payload.requestId : "";
  const groupId =
    typeof payload?.groupId === "string" && payload.groupId
      ? payload.groupId
      : activeTerminalGroupId;
  const rawFiles: Array<{
    name?: string;
    buffer?: ArrayBuffer;
    mimeType?: string;
  }> = Array.isArray(payload?.files) ? payload.files : [];
  const files = rawFiles.map((f) => ({
    name: typeof f?.name === "string" ? f.name : "drop",
    bytes:
      f?.buffer instanceof ArrayBuffer
        ? new Uint8Array(f.buffer)
        : new Uint8Array(0),
    ...(typeof f?.mimeType === "string" ? { mimeType: f.mimeType } : {}),
  }));

  const persistToWorkspace = Boolean(payload?.persistToWorkspace);

  stageFilesInVM(files, {
    stagingDir:
      typeof payload?.stagingDir === "string" ? payload.stagingDir : undefined,
    persistToWorkspace,
    groupId,
    db,
    ...(typeof payload?.maxFileBytes === "number"
      ? { maxFileBytes: payload.maxFileBytes }
      : {}),
    ...(typeof payload?.maxTotalBytes === "number"
      ? { maxTotalBytes: payload.maxTotalBytes }
      : {}),
    ...(typeof payload?.maxFilesPerDrop === "number"
      ? { maxFilesPerDrop: payload.maxFilesPerDrop }
      : {}),
  })
    .then((staged) => {
      if (persistToWorkspace && groupId) {
        post({
          type: "vm-workspace-synced",
          payload: { groupId },
        });
      }
      post({
        type: "vm-stage-files-result",
        payload: {
          requestId,
          ok: true,
          staged,
        },
      });
    })
    .catch((err) => {
      post({
        type: "vm-stage-files-result",
        payload: {
          requestId,
          ok: false,
          staged: [],
          error: err instanceof Error ? err.message : String(err),
        },
      });
    });
});

INCOMING_MESSAGE_HANDLERS.set("vm-apps-request", (db, payload) => {
  const requestId =
    typeof payload?.requestId === "string" ? payload.requestId : "";

  handleVMAppsRequest(db, payload)
    .then((result) => {
      post({
        type: "vm-apps-result",
        payload: { requestId, ok: true, result },
      });
    })
    .catch((err) => {
      post({
        type: "vm-apps-result",
        payload: {
          requestId,
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        },
      });
    });
});

// ── Coordination & Task Control ─────────────────────────────────────────────

INCOMING_MESSAGE_HANDLERS.set("task-list-response", (_db, payload) => {
  const { groupId, tasks } = payload;

  const resolve = pendingTasks.get(groupId);
  if (resolve) {
    resolve(tasks);
    pendingTasks.delete(groupId);
  }
});

INCOMING_MESSAGE_HANDLERS.set("cancel", (_db, payload) => {
  if (payload?.groupId) {
    const controller = inFlightControllers.get(payload.groupId);
    if (controller) {
      controller.abort();
      inFlightControllers.delete(payload.groupId);
    }
  } else {
    for (const controller of inFlightControllers.values()) {
      controller.abort();
    }

    inFlightControllers.clear();
  }
});

INCOMING_MESSAGE_HANDLERS.set("mcp-reauth-result", (_db, payload) => {
  const { connectionId, success } = payload;
  resolveMcpReauth(connectionId, !!success);
});

INCOMING_MESSAGE_HANDLERS.set("ask-user-response", (_db, payload) => {
  const { id, response } = payload;
  const resolvers = (globalThis as any).pendingAskUserResolvers;
  if (resolvers && resolvers[id]) {
    resolvers[id](response ?? "");
    delete resolvers[id];
  }
});

INCOMING_MESSAGE_HANDLERS.set("vm-x11-response", (_db, payload) => {
  resolveX11Request(payload);
});

INCOMING_MESSAGE_HANDLERS.set("native-ai-task-response", (_db, payload) => {
  const { id, response, error } = payload;
  const resolvers = (globalThis as any).pendingNativeAiResolvers;
  if (resolvers && resolvers[id]) {
    if (error) {
      resolvers[id].reject(new Error(error));
    } else {
      resolvers[id].resolve(response);
    }
    delete resolvers[id];
  }
});

// ── Dispatcher Entry Point ──────────────────────────────────────────────────

export async function handleMessage(event: any): Promise<void> {
  const { type, payload } = event.data;

  let db: any;
  try {
    db = await openDatabase();
  } catch (err) {
    console.error("[Worker] Failed to open database:", err);

    return;
  }

  const handler = INCOMING_MESSAGE_HANDLERS.get(type);
  if (handler) {
    await handler(db, payload, event);
  }
}
