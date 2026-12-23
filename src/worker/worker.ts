import { handleMessage } from "./agent.js";
import {
  CONFIG_KEYS,
  DEFAULT_VM_BOOT_HOST,
  DEFAULT_VM_BOOT_MODE,
} from "../config/config.js";
import { getConfig } from "../db/get-config.js";
import { openDatabase } from "../db/open-database.js";
import { parseBooleanConfig } from "../utils/parse-boolean-config.js";
import {
  DEFAULT_UNKERNEL_ASSET_BASE_URL,
  DEFAULT_UNKERNEL_DISTRO,
  UNKERNEL_RELEASE_TAG,
} from "../shell/unkernel-assets.js";

import {
  bootVM,
  getVMBootModePreference,
  getVMBootModeRevision,
  getVMStatus,
  normalizeVMEngine,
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
  subscribeVMAudioConnection,
  subscribeVMUsbConnection,
  subscribeVMBluetoothConnection,
  subscribeVMSerialConnection,
  subscribeVMStatus,
  subscribeVMX11Connection,
} from "../shell/vm.js";
import type { VMBootMode, VMStatus } from "../shell/vm.js";

/**
 * ShadowClaw Agent Worker
 *
 * Runs in a dedicated Web Worker. Owns the tool-use loop.
 *
 * Communicates with the main thread via postMessage.
 */

let vmStatusHydrated = false;
let latestVMStatus: VMStatus | null = null;
const explicitSetVmModeKeys = new Set<string>();

subscribeVMStatus((status) => {
  latestVMStatus = status;
  if (!vmStatusHydrated) {
    return;
  }

  self.postMessage({
    type: "vm-status",
    payload: status,
  });
});

subscribeVMAudioConnection?.((port, meta) => {
  (self.postMessage as (message: unknown, transfer?: Transferable[]) => void)(
    {
      type: "vm-audio-connection",
      payload: {
        ...meta,
        port,
      },
    },
    [port],
  );
});

subscribeVMUsbConnection?.((port, meta) => {
  (self.postMessage as (message: unknown, transfer?: Transferable[]) => void)(
    {
      type: "vm-usb-connection",
      payload: {
        ...meta,
        port,
      },
    },
    [port],
  );
});

subscribeVMBluetoothConnection?.((port, meta) => {
  (self.postMessage as (message: unknown, transfer?: Transferable[]) => void)(
    {
      type: "vm-bluetooth-connection",
      payload: {
        ...meta,
        port,
      },
    },
    [port],
  );
});

subscribeVMSerialConnection?.((port, meta) => {
  (self.postMessage as (message: unknown, transfer?: Transferable[]) => void)(
    {
      type: "vm-serial-connection",
      payload: {
        ...meta,
        port,
      },
    },
    [port],
  );
});

subscribeVMX11Connection?.((port, meta) => {
  (self.postMessage as (message: unknown, transfer?: Transferable[]) => void)(
    {
      type: "vm-x11-connection",
      payload: {
        ...meta,
        port,
      },
    },
    [port],
  );
});

// Hydrate persisted VM config before dispatching worker messages (except
// explicit `set-vm-mode` updates, which bump vmBootModeRevision). Eagerly boot
// only when mode is `ext2` or `9p`; in `auto` mode, defer probing/boot until
// the user opens the terminal or invokes `bash`.
const vmConfigReady: Promise<VMBootMode | null> = (async () => {
  try {
    const initialBootModeRevision = getVMBootModeRevision?.();
    const db = await openDatabase();
    const [
      stored,
      storedEngine,
      unkernelAssetBaseUrlRaw,
      unkernelReleaseTagRaw,
      unkernelDistroRaw,
      bootHostRaw,
      networkRelayUrl,
      allowInternetRaw,
      unkernelNetMode,
      unkernelWispUrl,
      unkernelGatewayUrl,
      unkernelAlpineMirror,
      unkernelDebianMirror,
      unkernelMemoryMiB,
      unkernelDataDiskMode,
      unkernelDataDiskSizeGiB,
      unkernelDiskNamespace,
      soundEnabledRaw,
      usbEnabledRaw,
      bluetoothEnabledRaw,
      serialEnabledRaw,
      x11EnabledRaw,
      x11TransportRaw,
    ] = await Promise.all([
      getConfig(db, CONFIG_KEYS.VM_BOOT_MODE),
      getConfig(db, CONFIG_KEYS.VM_ENGINE),
      getConfig(db, CONFIG_KEYS.VM_UNKERNEL_ASSET_BASE_URL),
      CONFIG_KEYS.VM_UNKERNEL_RELEASE_TAG
        ? getConfig(db, CONFIG_KEYS.VM_UNKERNEL_RELEASE_TAG)
        : Promise.resolve(undefined),
      CONFIG_KEYS.VM_UNKERNEL_DISTRO
        ? getConfig(db, CONFIG_KEYS.VM_UNKERNEL_DISTRO)
        : Promise.resolve(undefined),
      getConfig(db, CONFIG_KEYS.VM_BOOT_HOST),
      getConfig(db, CONFIG_KEYS.VM_NETWORK_RELAY_URL),
      getConfig(db, CONFIG_KEYS.VM_BASH_FULL_INTERNET_ACCESS),
      CONFIG_KEYS.VM_UNKERNEL_NET_MODE
        ? getConfig(db, CONFIG_KEYS.VM_UNKERNEL_NET_MODE)
        : Promise.resolve(undefined),
      CONFIG_KEYS.VM_UNKERNEL_WISP_URL
        ? getConfig(db, CONFIG_KEYS.VM_UNKERNEL_WISP_URL)
        : Promise.resolve(undefined),
      CONFIG_KEYS.VM_UNKERNEL_GATEWAY_URL
        ? getConfig(db, CONFIG_KEYS.VM_UNKERNEL_GATEWAY_URL)
        : Promise.resolve(undefined),
      CONFIG_KEYS.VM_UNKERNEL_ALPINE_MIRROR
        ? getConfig(db, CONFIG_KEYS.VM_UNKERNEL_ALPINE_MIRROR)
        : Promise.resolve(undefined),
      CONFIG_KEYS.VM_UNKERNEL_DEBIAN_MIRROR
        ? getConfig(db, CONFIG_KEYS.VM_UNKERNEL_DEBIAN_MIRROR)
        : Promise.resolve(undefined),
      CONFIG_KEYS.VM_UNKERNEL_MEMORY_MIB
        ? getConfig(db, CONFIG_KEYS.VM_UNKERNEL_MEMORY_MIB)
        : Promise.resolve(undefined),
      CONFIG_KEYS.VM_UNKERNEL_DATA_DISK_MODE
        ? getConfig(db, CONFIG_KEYS.VM_UNKERNEL_DATA_DISK_MODE)
        : Promise.resolve(undefined),
      CONFIG_KEYS.VM_UNKERNEL_DATA_DISK_SIZE_GIB
        ? getConfig(db, CONFIG_KEYS.VM_UNKERNEL_DATA_DISK_SIZE_GIB)
        : Promise.resolve(undefined),
      CONFIG_KEYS.VM_UNKERNEL_DISK_NAMESPACE
        ? getConfig(db, CONFIG_KEYS.VM_UNKERNEL_DISK_NAMESPACE)
        : Promise.resolve(undefined),
      CONFIG_KEYS.VM_SOUND_ENABLED
        ? getConfig(db, CONFIG_KEYS.VM_SOUND_ENABLED)
        : Promise.resolve(undefined),
      CONFIG_KEYS.VM_USB_ENABLED
        ? getConfig(db, CONFIG_KEYS.VM_USB_ENABLED)
        : Promise.resolve(undefined),
      CONFIG_KEYS.VM_BLUETOOTH_ENABLED
        ? getConfig(db, CONFIG_KEYS.VM_BLUETOOTH_ENABLED)
        : Promise.resolve(undefined),
      CONFIG_KEYS.VM_SERIAL_ENABLED
        ? getConfig(db, CONFIG_KEYS.VM_SERIAL_ENABLED)
        : Promise.resolve(undefined),
      CONFIG_KEYS.VM_X11_ENABLED
        ? getConfig(db, CONFIG_KEYS.VM_X11_ENABLED)
        : Promise.resolve(undefined),
      CONFIG_KEYS.VM_X11_TRANSPORT
        ? getConfig(db, CONFIG_KEYS.VM_X11_TRANSPORT)
        : Promise.resolve(undefined),
    ]);

    const mode: VMBootMode =
      stored === "disabled" ||
      stored === "9p" ||
      stored === "ext2" ||
      stored === "auto"
        ? stored
        : DEFAULT_VM_BOOT_MODE;

    const engine = normalizeVMEngine(storedEngine);

    const unkernelAssetBaseUrl =
      typeof unkernelAssetBaseUrlRaw === "string"
        ? unkernelAssetBaseUrlRaw
        : DEFAULT_UNKERNEL_ASSET_BASE_URL;

    const unkernelReleaseTag =
      typeof unkernelReleaseTagRaw === "string" && unkernelReleaseTagRaw.trim()
        ? unkernelReleaseTagRaw
        : UNKERNEL_RELEASE_TAG;

    const unkernelDistro =
      typeof unkernelDistroRaw === "string" && unkernelDistroRaw.trim()
        ? unkernelDistroRaw
        : DEFAULT_UNKERNEL_DISTRO;

    const bootHost =
      typeof bootHostRaw === "string" ? bootHostRaw : DEFAULT_VM_BOOT_HOST;

    const allowFullInternetAccess =
      parseBooleanConfig(allowInternetRaw) === true;

    const modeWasExplicitlySet =
      explicitSetVmModeKeys.has("mode") ||
      getVMBootModeRevision?.() !== initialBootModeRevision;

    if (!modeWasExplicitlySet) {
      setVMBootModePreference(mode);
    }
    if (!explicitSetVmModeKeys.has("engine")) {
      setVMEnginePreference(engine);
    }
    if (!explicitSetVmModeKeys.has("unkernelAssetBaseUrl")) {
      setVMUnkernelAssetBaseUrlPreference(unkernelAssetBaseUrl);
    }
    if (!explicitSetVmModeKeys.has("unkernelReleaseTag")) {
      setVMUnkernelReleaseTagPreference?.(unkernelReleaseTag);
    }
    if (!explicitSetVmModeKeys.has("unkernelDistro")) {
      setVMUnkernelDistroPreference?.(unkernelDistro);
    }
    if (!explicitSetVmModeKeys.has("bootHost")) {
      setVMBootHostPreference(bootHost);
    }
    if (!explicitSetVmModeKeys.has("networkRelayUrl")) {
      setVMNetworkRelayURLPreference(networkRelayUrl);
    }
    if (!explicitSetVmModeKeys.has("allowFullInternetAccess")) {
      setVMAllowFullInternetAccessPreference(allowFullInternetAccess);
    }
    if (!explicitSetVmModeKeys.has("unkernelNetMode")) {
      setVMUnkernelNetModePreference(unkernelNetMode);
    }
    if (!explicitSetVmModeKeys.has("unkernelWispUrl")) {
      setVMUnkernelWispUrlPreference(unkernelWispUrl);
    }
    if (!explicitSetVmModeKeys.has("unkernelGatewayUrl")) {
      setVMUnkernelGatewayUrlPreference(unkernelGatewayUrl);
    }
    if (!explicitSetVmModeKeys.has("unkernelAlpineMirror")) {
      setVMUnkernelAlpineMirrorPreference?.(unkernelAlpineMirror);
    }
    if (!explicitSetVmModeKeys.has("unkernelDebianMirror")) {
      setVMUnkernelDebianMirrorPreference?.(unkernelDebianMirror);
    }
    if (!explicitSetVmModeKeys.has("unkernelMemoryMiB")) {
      setVMUnkernelMemoryMiBPreference(unkernelMemoryMiB);
    }
    if (!explicitSetVmModeKeys.has("unkernelDataDiskMode")) {
      setVMUnkernelDataDiskModePreference(unkernelDataDiskMode);
    }
    if (!explicitSetVmModeKeys.has("unkernelDataDiskSizeGiB")) {
      setVMUnkernelDataDiskSizeGiBPreference(unkernelDataDiskSizeGiB);
    }
    if (!explicitSetVmModeKeys.has("unkernelDiskNamespace")) {
      setVMUnkernelDiskNamespacePreference?.(unkernelDiskNamespace);
    }
    if (!explicitSetVmModeKeys.has("soundEnabled")) {
      setVMSoundEnabledPreference?.(
        parseBooleanConfig(soundEnabledRaw) !== false,
      );
    }
    if (!explicitSetVmModeKeys.has("usbEnabled")) {
      setVMUsbEnabledPreference?.(parseBooleanConfig(usbEnabledRaw) !== false);
    }
    if (!explicitSetVmModeKeys.has("bluetoothEnabled")) {
      setVMBluetoothEnabledPreference?.(
        parseBooleanConfig(bluetoothEnabledRaw) !== false,
      );
    }
    if (!explicitSetVmModeKeys.has("serialEnabled")) {
      setVMSerialEnabledPreference?.(
        parseBooleanConfig(serialEnabledRaw) !== false,
      );
    }
    if (!explicitSetVmModeKeys.has("x11Enabled")) {
      setVMX11EnabledPreference?.(parseBooleanConfig(x11EnabledRaw) !== false);
    }
    if (!explicitSetVmModeKeys.has("x11Transport")) {
      setVMX11TransportPreference?.(x11TransportRaw);
    }

    if (modeWasExplicitlySet) {
      const hydratedNeedsReboot =
        (!explicitSetVmModeKeys.has("allowFullInternetAccess") &&
          allowFullInternetAccess) ||
        (!explicitSetVmModeKeys.has("unkernelNetMode") &&
          typeof unkernelNetMode === "string") ||
        (!explicitSetVmModeKeys.has("unkernelDataDiskMode") &&
          typeof unkernelDataDiskMode === "string") ||
        (!explicitSetVmModeKeys.has("unkernelAssetBaseUrl") &&
          typeof unkernelAssetBaseUrlRaw === "string") ||
        (!explicitSetVmModeKeys.has("unkernelReleaseTag") &&
          typeof unkernelReleaseTagRaw === "string") ||
        (!explicitSetVmModeKeys.has("unkernelDistro") &&
          typeof unkernelDistroRaw === "string") ||
        (!explicitSetVmModeKeys.has("unkernelAlpineMirror") &&
          typeof unkernelAlpineMirror === "string" &&
          unkernelAlpineMirror.trim().length > 0) ||
        (!explicitSetVmModeKeys.has("unkernelDebianMirror") &&
          typeof unkernelDebianMirror === "string" &&
          unkernelDebianMirror.trim().length > 0);
      if (hydratedNeedsReboot) {
        const currentStatus = getVMStatus?.();
        if (
          (currentStatus?.booting || currentStatus?.ready) &&
          getVMBootModePreference?.() !== "disabled"
        ) {
          void Promise.resolve(shutdownVM?.())
            .then(() => {
              if (getVMBootModePreference?.() !== "disabled") {
                return bootVM();
              }
            })
            .catch((err) => {
              console.warn("[WebVM] Post-hydration VM reboot failed:", err);
            });
        }
      }
      return null;
    }

    return mode;
  } catch (err) {
    console.warn("[WebVM] Failed to hydrate VM config:", err);
    return null;
  } finally {
    if (!vmStatusHydrated) {
      vmStatusHydrated = true;
      if (latestVMStatus) {
        self.postMessage({
          type: "vm-status",
          payload: latestVMStatus,
        });
      }
    }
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
  if (event?.data?.type === "set-vm-mode") {
    const payload = event.data.payload;
    const hasExplicitMode =
      payload &&
      typeof payload === "object" &&
      Object.prototype.hasOwnProperty.call(payload, "mode");
    if (payload && typeof payload === "object") {
      for (const key of Object.keys(payload)) {
        explicitSetVmModeKeys.add(key);
      }
    }
    if (hasExplicitMode) {
      vmStatusHydrated = true;
    } else {
      await vmConfigReady;
    }
  } else {
    await vmConfigReady;
  }

  return handleMessage(event);
};
