import { handleMessage } from "./agent.js";
import { CONFIG_KEYS, DEFAULT_VM_BOOT_HOST } from "../config/config.js";
import { getConfig } from "../db/get-config.js";
import { openDatabase } from "../db/open-database.js";

import {
  bootVM,
  getVMBootModeRevision,
  normalizeVMEngine,
  setVMBootHostPreference,
  setVMBootModePreference,
  setVMEnginePreference,
  setVMNetworkRelayURLPreference,
  setVMUnkernelAssetBaseUrlPreference,
  subscribeVMStatus,
} from "../shell/vm.js";
import type { VMBootMode } from "../shell/vm.js";

/**
 * ShadowClaw Agent Worker
 *
 * Runs in a dedicated Web Worker. Owns the tool-use loop.
 *
 * Communicates with the main thread via postMessage.
 */

subscribeVMStatus((status) => {
  self.postMessage({
    type: "vm-status",
    payload: status,
  });
});

// Hydrate persisted VM config before dispatching worker messages (except
// explicit `set-vm-mode` updates, which bump vmBootModeRevision). Eagerly boot
// only when mode is `ext2` or `9p`; in `auto` mode, defer probing/boot until
// the user opens the terminal or invokes `bash`.
const vmConfigReady: Promise<VMBootMode | null> = (async () => {
  try {
    const initialBootModeRevision = getVMBootModeRevision?.();
    const db = await openDatabase();
    const stored = await getConfig(db, CONFIG_KEYS.VM_BOOT_MODE);
    const mode: VMBootMode =
      stored === "disabled" ||
      stored === "9p" ||
      stored === "ext2" ||
      stored === "auto"
        ? stored
        : "disabled";

    const storedEngine = await getConfig(db, CONFIG_KEYS.VM_ENGINE);
    const engine = normalizeVMEngine(storedEngine);

    const unkernelAssetBaseUrlRaw = await getConfig(
      db,
      CONFIG_KEYS.VM_UNKERNEL_ASSET_BASE_URL,
    );
    const unkernelAssetBaseUrl =
      typeof unkernelAssetBaseUrlRaw === "string"
        ? unkernelAssetBaseUrlRaw
        : DEFAULT_VM_BOOT_HOST;

    const bootHostRaw = await getConfig(db, CONFIG_KEYS.VM_BOOT_HOST);
    const bootHost =
      typeof bootHostRaw === "string" ? bootHostRaw : DEFAULT_VM_BOOT_HOST;

    const networkRelayUrl = await getConfig(
      db,
      CONFIG_KEYS.VM_NETWORK_RELAY_URL,
    );

    if (getVMBootModeRevision?.() !== initialBootModeRevision) {
      return null;
    }

    setVMEnginePreference(engine);
    setVMUnkernelAssetBaseUrlPreference(unkernelAssetBaseUrl);
    setVMBootModePreference(mode);
    setVMBootHostPreference(bootHost);
    setVMNetworkRelayURLPreference(networkRelayUrl);

    return mode;
  } catch (err) {
    console.warn("[WebVM] Failed to hydrate VM config:", err);
    return null;
  }
})();

void vmConfigReady.then((mode) => {
  if (mode === "ext2" || mode === "9p") {
    return Promise.resolve(bootVM()).catch((err) => {
      console.warn("[WebVM] Eager boot failed:", err);
    });
  }
});

// ── Expose toast helpers on worker globalThis for JavaScript tasks ──

/**
 * Show a toast notification (from worker context)
 */
function showToast(
  message: string,
  type: "success" | "error" | "warning" | "info" = "info",
  duration: number,
) {
  self.postMessage({
    type: "show-toast",
    payload: { message, type, duration },
  });
}

/**
 * Show a success toast
 */
function showSuccess(message: string, duration: number) {
  showToast(message, "success", duration);
}

/**
 * Show an error toast
 */
function showError(message: string, duration: number) {
  showToast(message, "error", duration);
}

/**
 * Show a warning toast
 */
function showWarning(message: string, duration: number) {
  showToast(message, "warning", duration);
}

/**
 * Show an info toast
 */
function showInfo(message: string, duration: number) {
  showToast(message, "info", duration);
}

// Attach to globalThis for JavaScript tasks executed via eval()
(globalThis as any).showToast = showToast;
(globalThis as any).showSuccess = showSuccess;
(globalThis as any).showError = showError;
(globalThis as any).showWarning = showWarning;
(globalThis as any).showInfo = showInfo;

self.onmessage = async (event) => {
  if (event?.data?.type !== "set-vm-mode") {
    await vmConfigReady;
  }

  return handleMessage(event);
};
