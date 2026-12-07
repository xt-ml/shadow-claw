import { isHeadlessMode } from "../../../config/headless.js";
import type { ShadowClawDatabase } from "../../../db/types.js";
import {
  getVMBootModePreference,
  getVMEnginePreference,
  getVMStatus,
  getVMUnkernelDataDiskModePreference,
  getVMUnkernelNetModePreference,
  getVMX11EnabledPreference,
  getVMX11TransportPreference,
  isVMBusy,
} from "../../../shell/vm.js";
import { getX11DisplayForTransport } from "../../../shell/x11-guest-helper.js";
import { getAllowFullInternetAccess } from "../utils/get-allow-full-internet-access.js";

export interface VMStatusToolResult {
  runtime: "unkernel" | "v86" | "just-bash" | "headless";
  arch: "aarch64" | "x86" | "js-sandbox" | "host";
  distro: string | null;
  bootMode: "auto" | "9p" | "ext2" | "disabled" | "native";
  engine: string | null;
  ready: boolean;
  booting: boolean;
  bootAttempted: boolean;
  busy: boolean;
  workspacePath: string | null;
  allowFullInternetAccess: boolean;
  netMode: string | null;
  diskMode: string | null;
  x11: {
    enabled: boolean;
    transport: string | null;
    display: string | null;
  };
  error: string | null;
}

/**
 * Inspect the active bash/WebVM execution environment without booting the VM or
 * mutating state.
 */
export async function executeVmStatus(db: ShadowClawDatabase): Promise<string> {
  const allowFullInternetAccess = await getAllowFullInternetAccess(db);

  if (isHeadlessMode()) {
    const result: VMStatusToolResult = {
      runtime: "headless",
      arch: "host",
      distro: null,
      bootMode: "native",
      engine: null,
      ready: true,
      booting: false,
      bootAttempted: false,
      busy: false,
      workspacePath: null,
      allowFullInternetAccess,
      netMode: "host",
      diskMode: "host",
      x11: {
        enabled: false,
        transport: null,
        display: null,
      },
      error: null,
    };
    return JSON.stringify(result, null, 2);
  }

  const bootMode = getVMBootModePreference();
  const status = getVMStatus();

  if (bootMode === "disabled") {
    const result: VMStatusToolResult = {
      runtime: "just-bash",
      arch: "js-sandbox",
      distro: null,
      bootMode: "disabled",
      engine: null,
      ready: false,
      booting: false,
      bootAttempted: false,
      busy: false,
      workspacePath: "/home/user",
      allowFullInternetAccess,
      netMode: allowFullInternetAccess ? "fetch" : "offline",
      diskMode: null,
      x11: {
        enabled: false,
        transport: null,
        display: null,
      },
      error: status.error ?? null,
    };
    return JSON.stringify(result, null, 2);
  }

  const engine = status.engine ?? getVMEnginePreference();

  if (engine === "v86") {
    const result: VMStatusToolResult = {
      runtime: "v86",
      arch: "x86",
      distro: "alpine",
      bootMode,
      engine: "v86",
      ready: Boolean(status.ready),
      booting: Boolean(status.booting),
      bootAttempted: Boolean(status.bootAttempted),
      busy: isVMBusy(),
      workspacePath: "/home/user",
      allowFullInternetAccess,
      netMode:
        status.netMode ?? (allowFullInternetAccess ? "relay" : "offline"),
      diskMode: status.diskMode ?? null,
      x11: {
        enabled: false,
        transport: null,
        display: null,
      },
      error: status.error ?? null,
    };
    return JSON.stringify(result, null, 2);
  }

  const x11Enabled = getVMX11EnabledPreference();
  const x11Transport = x11Enabled ? getVMX11TransportPreference() : null;
  const x11Display =
    x11Enabled && x11Transport ? getX11DisplayForTransport(x11Transport) : null;

  const result: VMStatusToolResult = {
    runtime: "unkernel",
    arch: "aarch64",
    distro: "alpine",
    bootMode,
    engine: "unkernel",
    ready: Boolean(status.ready),
    booting: Boolean(status.booting),
    bootAttempted: Boolean(status.bootAttempted),
    busy: isVMBusy(),
    workspacePath: "/home/user",
    allowFullInternetAccess,
    netMode:
      status.netMode ??
      (allowFullInternetAccess ? getVMUnkernelNetModePreference() : "offline"),
    diskMode: status.diskMode ?? getVMUnkernelDataDiskModePreference(),
    x11: {
      enabled: x11Enabled,
      transport: x11Transport,
      display: x11Display,
    },
    error: status.error ?? null,
  };

  return JSON.stringify(result, null, 2);
}
