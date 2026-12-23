import { CONFIG_KEYS } from "../../config/config.js";
import type { ShadowClawDatabase } from "../../db/db.js";
import { getConfig as _defaultGetConfig } from "../../db/get-config.js";
import { setConfig as _defaultSetConfig } from "../../db/set-config.js";
import {
  normalizeSiteConfigWebVM,
  type NormalizedSiteConfigWebVM,
} from "../../utils/webvm-config.js";

export interface ApplyWebVMSiteConfigDeps {
  getConfig?: (
    db: ShadowClawDatabase,
    key: string,
  ) => Promise<string | null | undefined>;
  setConfig?: (
    db: ShadowClawDatabase,
    key: string,
    value: string,
  ) => Promise<void>;
}

function mapBootPreferenceToWorkerBootMode(
  bootMode: NormalizedSiteConfigWebVM["runtime"]["bootMode"],
  engine: "unkernel" | "v86",
): "disabled" | "auto" | "9p" | "ext2" {
  if (bootMode === "disabled") {
    return "disabled";
  }
  if (bootMode === "eager") {
    return engine === "v86" ? "9p" : "auto";
  }
  if (bootMode === "9p" || bootMode === "ext2") {
    return bootMode;
  }
  return "auto";
}

export async function applyWebVMSiteConfig(
  db: ShadowClawDatabase,
  rawSiteConfig: Record<string, any> | null | undefined,
  orchestrator?: {
    vmBashFullInternetAccess?: boolean;
    vmBootMode?: string;
    vmEngine?: string;
    agentWorker?: { postMessage: (msg: any) => void } | null;
  } | null,
  deps: ApplyWebVMSiteConfigDeps = {},
): Promise<NormalizedSiteConfigWebVM | null> {
  const normalized = normalizeSiteConfigWebVM(rawSiteConfig);
  if (!normalized) {
    return null;
  }

  const readCfg = deps.getConfig ?? _defaultGetConfig;
  const writeCfg = deps.setConfig ?? _defaultSetConfig;
  const enforce = normalized.policy === "enforce";
  const hasExplicitWebVM = Boolean(
    rawSiteConfig?.webvm && typeof rawSiteConfig.webvm === "object",
  );

  const seedOrEnforce = async (
    key: string,
    value: string,
    onlyWhenExplicit = true,
  ): Promise<boolean> => {
    if (onlyWhenExplicit && !hasExplicitWebVM) {
      return false;
    }
    const existing = await readCfg(db, key);
    if (enforce) {
      if (existing !== value) {
        await writeCfg(db, key, value);
        return true;
      }
      return false;
    }
    if (existing === undefined || existing === null || existing === "") {
      await writeCfg(db, key, value);
      return true;
    }
    return false;
  };

  const workerBootMode = mapBootPreferenceToWorkerBootMode(
    normalized.runtime.bootMode,
    normalized.runtime.engine,
  );
  const runtimeInternetAccess = normalized.network.runtime.internetAccess;

  let changed = false;
  if (hasExplicitWebVM) {
    // The launcher allowList is a site-declared restriction, not a user
    // preference, so it is always written (regardless of `policy`).
    const allowListJson = JSON.stringify(normalized.display.launcher.allowList);
    if (
      (await readCfg(db, CONFIG_KEYS.VM_LAUNCHER_ALLOW_LIST)) !== allowListJson
    ) {
      await writeCfg(db, CONFIG_KEYS.VM_LAUNCHER_ALLOW_LIST, allowListJson);
    }
    changed =
      (await seedOrEnforce(CONFIG_KEYS.VM_ENGINE, normalized.runtime.engine)) ||
      changed;
    changed =
      (await seedOrEnforce(CONFIG_KEYS.VM_BOOT_MODE, workerBootMode)) ||
      changed;
    if (normalized.runtime.assetBaseUrl) {
      changed =
        (await seedOrEnforce(
          CONFIG_KEYS.VM_UNKERNEL_ASSET_BASE_URL,
          normalized.runtime.assetBaseUrl,
        )) || changed;
    }
    if (normalized.runtime.bootHost) {
      changed =
        (await seedOrEnforce(
          CONFIG_KEYS.VM_BOOT_HOST,
          normalized.runtime.bootHost,
        )) || changed;
    }
    changed =
      (await seedOrEnforce(
        CONFIG_KEYS.VM_UNKERNEL_MEMORY_MIB,
        String(normalized.runtime.memoryMiB),
      )) || changed;
    changed =
      (await seedOrEnforce(
        CONFIG_KEYS.VM_BASH_TIMEOUT_SEC,
        String(normalized.runtime.commandTimeoutSec),
      )) || changed;
    changed =
      (await seedOrEnforce(
        CONFIG_KEYS.VM_UNKERNEL_DATA_DISK_MODE,
        normalized.storage.dataDiskMode,
      )) || changed;
    changed =
      (await seedOrEnforce(
        CONFIG_KEYS.VM_UNKERNEL_DATA_DISK_SIZE_GIB,
        String(normalized.storage.dataDiskSizeGiB),
      )) || changed;
    if (
      normalized.storage.diskNamespace &&
      CONFIG_KEYS.VM_UNKERNEL_DISK_NAMESPACE
    ) {
      changed =
        (await seedOrEnforce(
          CONFIG_KEYS.VM_UNKERNEL_DISK_NAMESPACE,
          normalized.storage.diskNamespace,
        )) || changed;
    }
    changed =
      (await seedOrEnforce(
        CONFIG_KEYS.VM_UNKERNEL_NET_MODE,
        normalized.network.runtime.netMode,
      )) || changed;
    if (normalized.network.wispUrl) {
      changed =
        (await seedOrEnforce(
          CONFIG_KEYS.VM_UNKERNEL_WISP_URL,
          normalized.network.wispUrl,
        )) || changed;
    }
    if (normalized.network.gatewayUrl) {
      changed =
        (await seedOrEnforce(
          CONFIG_KEYS.VM_UNKERNEL_GATEWAY_URL,
          normalized.network.gatewayUrl,
        )) || changed;
    }
    if (normalized.network.relayUrl) {
      changed =
        (await seedOrEnforce(
          CONFIG_KEYS.VM_NETWORK_RELAY_URL,
          normalized.network.relayUrl,
        )) || changed;
    }
    changed =
      (await seedOrEnforce(
        CONFIG_KEYS.VM_BASH_FULL_INTERNET_ACCESS,
        runtimeInternetAccess ? "true" : "false",
      )) || changed;
    changed =
      (await seedOrEnforce(
        CONFIG_KEYS.VM_X11_ENABLED,
        normalized.display.x11 ? "true" : "false",
      )) || changed;
    changed =
      (await seedOrEnforce(
        CONFIG_KEYS.VM_X11_TRANSPORT,
        normalized.display.x11Transport,
      )) || changed;
    changed =
      (await seedOrEnforce(
        CONFIG_KEYS.VM_X11_BACKDROP,
        normalized.display.x11Backdrop ? "true" : "false",
      )) || changed;
    changed =
      (await seedOrEnforce(
        CONFIG_KEYS.VM_SOUND_ENABLED,
        normalized.audio.enabled ? "true" : "false",
      )) || changed;
    if (CONFIG_KEYS.VM_USB_ENABLED) {
      changed =
        (await seedOrEnforce(
          CONFIG_KEYS.VM_USB_ENABLED,
          normalized.usb.enabled ? "true" : "false",
        )) || changed;
    }
    if (CONFIG_KEYS.VM_BLUETOOTH_ENABLED) {
      changed =
        (await seedOrEnforce(
          CONFIG_KEYS.VM_BLUETOOTH_ENABLED,
          normalized.bluetooth.enabled ? "true" : "false",
        )) || changed;
    }
    if (CONFIG_KEYS.VM_SERIAL_ENABLED) {
      changed =
        (await seedOrEnforce(
          CONFIG_KEYS.VM_SERIAL_ENABLED,
          normalized.serial.enabled ? "true" : "false",
        )) || changed;
    }
    if (
      CONFIG_KEYS.VM_BLUETOOTH_SERVICES &&
      normalized.bluetooth.services.length > 0
    ) {
      changed =
        (await seedOrEnforce(
          CONFIG_KEYS.VM_BLUETOOTH_SERVICES,
          normalized.bluetooth.services.join(", "),
        )) || changed;
    }
  }

  if (orchestrator && hasExplicitWebVM) {
    if (enforce || changed) {
      orchestrator.vmBashFullInternetAccess = runtimeInternetAccess;
      orchestrator.vmBootMode = workerBootMode;
      orchestrator.vmEngine = normalized.runtime.engine;
    }

    if (changed && orchestrator.agentWorker) {
      orchestrator.agentWorker.postMessage({
        type: "set-vm-mode",
        payload: {
          mode: workerBootMode,
          engine: normalized.runtime.engine,
          allowFullInternetAccess: runtimeInternetAccess,
          unkernelNetMode: normalized.network.runtime.netMode,
          unkernelMemoryMiB: normalized.runtime.memoryMiB,
          unkernelDataDiskMode: normalized.storage.dataDiskMode,
          unkernelDataDiskSizeGiB: normalized.storage.dataDiskSizeGiB,
          ...(normalized.storage.diskNamespace
            ? { unkernelDiskNamespace: normalized.storage.diskNamespace }
            : {}),
          soundEnabled: normalized.audio.enabled,
          usbEnabled: normalized.usb.enabled,
          bluetoothEnabled: normalized.bluetooth.enabled,
          serialEnabled: normalized.serial.enabled,
          x11Enabled: normalized.display.x11,
          x11Transport: normalized.display.x11Transport,
          ...(normalized.runtime.assetBaseUrl
            ? { unkernelAssetBaseUrl: normalized.runtime.assetBaseUrl }
            : {}),
        },
      });
    }
  }

  return normalized;
}
