// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 ShadowClaw contributors

import { getGroupDir } from "../storage/get-group-dir.js";
import { createUnkernelGatewayBackend } from "./unkernel-gateway-backend.js";
import {
  normalizeUnkernelDistro,
  resolveUnkernelAssetUrls,
  type UnkernelDistro,
} from "./unkernel-assets.js";
import {
  fetchCachedUnkernelResponse,
  isUnkernelAssetCacheAvailable,
  loadCachedDistroBlockDevice,
  loadCachedUnkernelKernel,
  loadCachedUnkernelSdk,
} from "./unkernel-asset-cache.js";
import {
  createUnkernelAudioBridge,
  type UnkernelAudioBridgeHandle,
  type UnkernelSoundSink,
  type UnkernelSoundSource,
} from "./unkernel-audio-bridge.js";
import type { VmAudioConnectionMeta } from "../utils/audio-pcm-stream.js";
import {
  attachUnkernelSerialBridge,
  type UnkernelSerialBridgeHandle,
  type UnkernelSerialHost,
} from "./unkernel-serial-bridge.js";
import type { VmSerialConnectionMeta } from "../utils/vm-serial-host.js";
import {
  attachUnkernelBluetoothBridge,
  type UnkernelBluetoothBridgeHandle,
  type UnkernelBluetoothHost,
  type UnkernelGattCentralLike,
  type UnkernelVirtualLeControllerLike,
} from "./unkernel-bluetooth-bridge.js";
import type {
  VmBtConnectionMeta,
  VmBtGattErrorKind,
} from "../utils/vm-bluetooth-host.js";
import {
  attachUnkernelUsbBridge,
  type UnkernelUsbBridgeHandle,
  type UnkernelUsbHost,
} from "./unkernel-usb-bridge.js";
import type {
  VmUsbBackendLike,
  VmUsbConnectionMeta,
  VmUsbDeviceKey,
} from "../utils/vm-usb-host.js";
import {
  DEFAULT_X11_VSOCK_PORT,
  attachUnkernelX11Bridge,
  type UnkernelVsockHost,
  type UnkernelX11BridgeHandle,
  type VMX11ConnectionMeta,
} from "./unkernel-x11-bridge.js";
import {
  buildX11GuestBootSetupCmd,
  getX11DisplayForTransport,
  normalizeX11Transport,
  type X11Transport,
} from "./x11-guest-helper.js";
import type {
  VMExecuteContext,
  VMInstance,
  VMResult,
  VMTerminalSession,
} from "./vm.js";
import {
  guestPathToFileUri,
  normalizeStagingDir,
  resolveUniqueStagedName,
  sanitizeStagedFileName,
  stagingDirToWorkspaceRelDir,
  uint8ToBase64,
  validateStagingFiles,
  type VMStageFileInput,
  type VMStageFilesOptions,
  type VMStagedFileResult,
} from "./vm-stage-files.js";

export type UnkernelDataDiskMode = "persistent" | "ephemeral" | "off";
export type UnkernelActiveDiskMode = "persistent" | "ephemeral" | "tmpfs";
export type UnkernelMemorySetting = "auto" | number;

export const DEFAULT_UNKERNEL_DATA_DISK_MODE: UnkernelDataDiskMode =
  "persistent";
export const DEFAULT_UNKERNEL_DATA_DISK_SIZE_GIB = 4;
export const DEFAULT_UNKERNEL_MEMORY_MIB = 512;

const GIB_BYTES = 1024 ** 3;
const MIN_DATA_DISK_GIB = 4;
const MAX_DATA_DISK_GIB = 32;
const MIN_MEMORY_MIB = 128;
const MAX_MEMORY_MIB = 2048;
const DATA_DISK_NAME = "kwdata";
const DATA_DISK_SYNC_TIMEOUT_MS = 3_000;
const DEFAULT_BOOT_READY_TIMEOUT_MS = 30_000;
const DEFAULT_TERM = "xterm-256color";
const DEFAULT_PTY_COLS = 80;
const DEFAULT_PTY_ROWS = 24;
const DESTROY_EXIT_TIMEOUT_MS = 2_000;
const WORKSPACE_MOUNT_PATH = "/home/user";
const WORKSPACE_AUTO_SYNC_DEBOUNCE_MS = 200;
const GUEST_DEFAULT_ENV: Record<string, string> = {
  HOME: WORKSPACE_MOUNT_PATH,
  PWD: WORKSPACE_MOUNT_PATH,
  PATH: "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
};

export const UNKERNEL_JSPI_UNSUPPORTED_MESSAGE =
  "Unkernel requires WebAssembly JSPI (Chrome/Edge 137+, Firefox 153+, Safari 27+). " +
  "Switch WebVM Backend to v86 (compatibility) in Settings or use the JavaScript Bash Emulator.";

export interface UnkernelSupportReport {
  ok: boolean;
  wasm: boolean;
  bigint: boolean;
  jspi: boolean;
  memory64?: boolean;
  problems: string[];
}

export interface UnkernelMemoryFsChange {
  type:
    | "create"
    | "write"
    | "truncate"
    | "setattr"
    | "mkdir"
    | "symlink"
    | "remove"
    | "rename";
  path: string;
  to?: string;
}

export interface UnkernelMemoryFs {
  writeFile(
    path: string,
    content: string | Uint8Array,
    opts?: { mode?: number },
  ): void;
  readFile(path: string): Uint8Array;
  mkdirp(path: string, opts?: { mode?: number }): void;
  rm(path: string, opts?: { recursive?: boolean; force?: boolean }): void;
  list(path?: string): string[];
  stat(
    path: string,
  ): { type: "file" | "dir" | "symlink"; size?: number } | undefined;
  exists(path: string): boolean;
  onChange(listener: (change: UnkernelMemoryFsChange) => void): () => void;
}

export interface UnkernelExecResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  signal: number | null;
}

export interface UnkernelPty {
  readonly output: ReadableStream<Uint8Array>;
  write(data: Uint8Array | string): Promise<void>;
  resize(cols: number, rows: number, xpixel?: number, ypixel?: number): void;
  kill(signal?: string): void;
  close(): Promise<void>;
  readonly ended: Promise<unknown>;
}

export interface UnkernelSubprocess {
  readonly stdin: WritableStream<Uint8Array | string>;
  readonly stdout: ReadableStream<Uint8Array>;
  readonly stderr: ReadableStream<Uint8Array>;
  readonly ended: Promise<
    | { type: "exit"; code: number }
    | { type: "signal"; signal: number }
    | { type: "closed" | "lost" }
  >;
  kill(signal?: string): void;
  close(): Promise<void>;
}

export interface UnkernelKernelInstance {
  readonly exited: Promise<unknown>;
  readonly distro?: { name?: string };
  readonly vsock?: UnkernelVsockHost;
  readonly usb?: UnkernelUsbHost;
  readonly bluetooth?: UnkernelBluetoothHost;
  readonly serial?: UnkernelSerialHost;
  exec(
    file: string,
    args?: readonly string[],
    opts?: {
      cwd?: string;
      env?: Record<string, string>;
      encoding?: "utf8" | "buffer";
      signal?: AbortSignal;
    },
  ): Promise<UnkernelExecResult>;
  spawn(
    file?: string,
    args?: readonly string[],
    opts?: {
      cwd?: string;
      env?: Record<string, string>;
      cols?: number;
      rows?: number;
      term?: string;
      signal?: AbortSignal;
      pty?: boolean;
    },
  ): Promise<UnkernelPty | UnkernelSubprocess>;
  sync?: (opts?: { timeout?: number }) => Promise<boolean>;
  stop(): void;
}

export interface UnkernelBlockDevice {
  size: number;
  flags?: number;
  readOnly?: boolean;
  blockSize?: number;
  read(off: number, views: Uint8Array[]): void | Promise<void>;
  write(off: number, views: Uint8Array[]): unknown;
  snapshotState?: () => {
    name: string;
    identity: string;
    gen: number;
    stamp?: string;
  };
}

export interface UnkernelWebSdk {
  checkSupport?: () => Promise<UnkernelSupportReport>;
  autoMemoryMiB?: () => { mib: number; why: string };
  resetDataDisk?: (opts?: { name?: string; version?: string }) => Promise<void>;
  MemoryFs: new () => UnkernelMemoryFs;
  wispBackend?: (url: string) => unknown;
  fetchRoutes?: (
    inner: unknown,
    routes: Record<string, unknown>,
    opts?: { log?: (msg: string) => void },
  ) => unknown;
  openWebUsbByKey?: (
    key: VmUsbDeviceKey,
  ) => Promise<VmUsbBackendLike | undefined>;
  VirtualLeController?: new (opts: {
    central: UnkernelGattCentralLike;
    label?: string;
  }) => UnkernelVirtualLeControllerLike;
  GattError?: new (kind: VmBtGattErrorKind, message?: string) => Error;
  createKernel(opts: {
    kernel: string | Response | Uint8Array | WebAssembly.Module;
    distro: string | UnkernelBlockDevice;
    disks?: unknown[];
    mounts?: Record<string, UnkernelMemoryFs>;
    net?: unknown;
    sound?: UnkernelSoundSink | boolean;
    soundIn?: UnkernelSoundSource | boolean;
    usb?: boolean | { ports?: number };
    bluetooth?: boolean;
    serial?: boolean | { ports?: number };
    memoryMiB?: number;
    onOutput?: (chunk: Uint8Array) => void;
  }): Promise<UnkernelKernelInstance>;
}

export type UnkernelNetMode = "auto" | "wisp" | "gateway" | "packages" | "off";
export type UnkernelActiveNetMode = "offline" | "wisp" | "gateway" | "packages";

export interface UnkernelNetCapabilities {
  wisp?: boolean;
  gateway?: boolean;
  wispPath?: string;
  gatewayPath?: string;
}

export interface UnkernelAdapterOptions {
  assetBaseUrl?: string | null;
  releaseTag?: string | null;
  distro?: UnkernelDistro | string | null;
  serverBaseUrl?: string | null;
  allowFullInternetAccess?: boolean;
  netMode?: UnkernelNetMode;
  wispUrl?: string | null;
  gatewayUrl?: string | null;
  alpineMirror?: string | null;
  alpineCacheMirror?: string | null;
  debianMirror?: string | null;
  allowLoopbackProxy?: boolean;
  probeNetCapabilities?: (
    baseUrl: string,
  ) => Promise<UnkernelNetCapabilities | null>;
  memoryMiB?: UnkernelMemorySetting;
  minMemoryMiB?: number;
  dataDiskMode?: UnkernelDataDiskMode;
  dataDiskSizeGiB?: number;
  diskNamespace?: string;
  acquireDiskLock?: (
    name?: string,
  ) => Promise<{ held: boolean; release: () => void }>;
  estimateStorageQuota?: () => Promise<number | undefined>;
  metadataCacheWindowMs?: number;
  waitForReady?: boolean;
  bootReadyTimeoutMs?: number;
  onBootOutput?: (chunk: string) => void;
  onExit?: (result: unknown) => void;
  x11Enabled?: boolean;
  x11Transport?: X11Transport;
  x11Port?: number;
  onX11Connection?: (port: MessagePort, meta: VMX11ConnectionMeta) => void;
  soundEnabled?: boolean;
  onAudioConnection?: (port: MessagePort, meta: VmAudioConnectionMeta) => void;
  usbEnabled?: boolean;
  onUsbConnection?: (port: MessagePort, meta: VmUsbConnectionMeta) => void;
  bluetoothEnabled?: boolean;
  onBluetoothConnection?: (port: MessagePort, meta: VmBtConnectionMeta) => void;
  serialEnabled?: boolean;
  onSerialConnection?: (
    port: MessagePort,
    meta: VmSerialConnectionMeta,
  ) => void;
  loadSdk?: (url: string) => Promise<UnkernelWebSdk>;
  loadKernel?: (
    url: string,
  ) => Promise<string | Response | Uint8Array | WebAssembly.Module>;
  loadDistro?: (
    url: string,
  ) => Promise<Uint8Array | UnkernelBlockDevice | string>;
}

export interface UnkernelRuntimeSupport {
  supported: boolean;
  reason?: string;
}

/**
 * Deterministic check for WebAssembly JSPI primitives required by unkernel.
 */
export function checkUnkernelRuntimeSupport(
  ...args: [wasmObj?: unknown]
): UnkernelRuntimeSupport {
  const rawWasm =
    args.length === 0
      ? typeof WebAssembly === "object"
        ? WebAssembly
        : undefined
      : args[0];
  const wasm = rawWasm as
    | {
        instantiate?: unknown;
        Suspending?: unknown;
        promising?: unknown;
      }
    | undefined;

  if (!wasm || typeof wasm.instantiate !== "function") {
    return {
      supported: false,
      reason: "WebAssembly is unavailable in this runtime.",
    };
  }

  if (
    typeof wasm.Suspending !== "function" ||
    typeof wasm.promising !== "function"
  ) {
    return {
      supported: false,
      reason: UNKERNEL_JSPI_UNSUPPORTED_MESSAGE,
    };
  }

  return { supported: true };
}

/**
 * Returns true if the hostname points to loopback, link-local, or private IP space.
 */
export function isPrivateOrLoopbackHost(hostname: string): boolean {
  const normalized = hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
  if (!normalized) {
    return true;
  }

  if (
    normalized === "localhost" ||
    normalized.endsWith(".localhost") ||
    normalized === "0.0.0.0" ||
    normalized === "::" ||
    normalized === "::1"
  ) {
    return true;
  }

  // IPv4-mapped IPv6 addresses such as ::ffff:127.0.0.1
  const v4Mapped = /^::ffff:([0-9]+\.[0-9]+\.[0-9]+\.[0-9]+)$/.exec(normalized);
  const candidateV4 = v4Mapped ? v4Mapped[1] : normalized;

  const ipv4Parts = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(
    candidateV4,
  );
  if (ipv4Parts) {
    const octets = ipv4Parts.slice(1).map((part) => Number(part));
    if (octets.some((o) => !Number.isInteger(o) || o < 0 || o > 255)) {
      return true;
    }

    const [a, b] = octets;
    if (a === 0 || a === 10 || a === 127) {
      return true;
    }
    if (a === 169 && b === 254) {
      return true;
    }
    if (a === 172 && b >= 16 && b <= 31) {
      return true;
    }
    if (a === 192 && b === 168) {
      return true;
    }
    if (a === 100 && b >= 64 && b <= 127) {
      return true;
    }

    return false;
  }

  // IPv6 unique local (fc00::/7) and link-local (fe80::/10)
  if (normalized.includes(":")) {
    const firstHextet = normalized.split(":")[0] || "";
    const parsed = parseInt(firstHextet, 16);
    if (Number.isFinite(parsed)) {
      if ((parsed & 0xfe00) === 0xfc00) {
        return true;
      }
      if ((parsed & 0xffc0) === 0xfe80) {
        return true;
      }
    }
  }

  return false;
}

export const ALPINE_PACKAGES_HTTP_REWRITE_CMD = [
  "set -e",
  'repos="${ALPINE_REPOS_FILE:-/etc/apk/repositories}"',
  'lazy="${ALPINE_LAZY_REPOS_FILE:-/etc/kw-apk-lazy}"',
  'rel="${ALPINE_RELEASE_FILE:-/etc/alpine-release}"',
  "changed=0",
  "run_root() {",
  '  if [ "$(id -u)" = 0 ]; then',
  '    "$@"',
  "  elif command -v sudo >/dev/null 2>&1; then",
  '    sudo -n "$@"',
  "  else",
  '    "$@"',
  "  fi",
  "}",
  "resolve_target() {",
  '  readlink -f "$1" 2>/dev/null || printf "%s" "$1"',
  "}",
  "write_file_atomic() {",
  '  dst="$1"',
  '  content="$2"',
  '  tmp="${dst}.sc-tmp.$$"',
  '  dir=$(dirname "$dst")',
  '  [ -d "$dir" ] || run_root mkdir -p "$dir"',
  '  printf "%s\\n" "$content" | run_root tee "$tmp" >/dev/null',
  '  run_root chmod 644 "$tmp" 2>/dev/null || true',
  "  run_root sync 2>/dev/null || sync 2>/dev/null || true",
  '  run_root mv -f "$tmp" "$dst"',
  "  changed=1",
  "}",
  "detect_ver() {",
  '  for cand in "$repos" "$lazy"; do',
  '    [ -f "$cand" ] || continue',
  '    t=$(resolve_target "$cand")',
  "    v=$(sed -n 's|^https\\{0,1\\}://dl-cdn\\.alpinelinux\\.org/alpine/\\(v[0-9.]*\\)/.*|\\1|p' \"$t\" 2>/dev/null | head -n 1)",
  '    if [ -z "$v" ]; then',
  "      v=$(sed -n 's|^https\\{0,1\\}://dl-cdn\\.alpinelinux\\.org/alpine/\\(v[0-9.]*\\) .*|\\1|p' \"$t\" 2>/dev/null | head -n 1)",
  "    fi",
  '    if [ -n "$v" ]; then',
  '      printf "%s" "$v"',
  "      return 0",
  "    fi",
  "  done",
  '  if [ -f "$rel" ]; then',
  "    v=$(sed -n 's|^\\([0-9][0-9]*\\.[0-9][0-9]*\\).*|v\\1|p' \"$rel\" 2>/dev/null | head -n 1)",
  '    if [ -n "$v" ]; then',
  '      printf "%s" "$v"',
  "      return 0",
  "    fi",
  "  fi",
  '  printf "v3.24"',
  "}",
  "rewrite_file() {",
  '  f="$1"',
  '  [ -f "$f" ] || return 0',
  '  target=$(resolve_target "$f")',
  "  if grep -qE '^((@[A-Za-z0-9._-]+[[:space:]]+)?https://dl-cdn\\.alpinelinux\\.org/alpine/|http://dl-cdn\\.alpinelinux\\.org/alpine/v[0-9.]* main community$)' \"$target\" 2>/dev/null; then",
  "    updated=$(sed \\",
  "      -e 's|^http://dl-cdn\\.alpinelinux\\.org/alpine/\\(v[0-9.]*\\) main community$|http://dl-cdn.alpinelinux.org/alpine/\\1/main\\nhttp://dl-cdn.alpinelinux.org/alpine/\\1/community|' \\",
  "      -e 's|^\\(@[A-Za-z0-9._-][A-Za-z0-9._-]*[[:space:]][[:space:]]*\\)https://dl-cdn\\.alpinelinux\\.org/alpine/|\\1http://dl-cdn.alpinelinux.org/alpine/|' \\",
  "      -e 's|^https://dl-cdn\\.alpinelinux\\.org/alpine/|http://dl-cdn.alpinelinux.org/alpine/|' \\",
  '      "$target")',
  '    write_file_atomic "$target" "$updated"',
  "  fi",
  "}",
  'rewrite_file "$repos"',
  'rewrite_file "$lazy"',
  "ver=$(detect_ver)",
  'main_repo="http://dl-cdn.alpinelinux.org/alpine/${ver}/main"',
  'comm_repo="http://dl-cdn.alpinelinux.org/alpine/${ver}/community"',
  'target=$(resolve_target "$repos")',
  'if [ ! -f "$target" ] || ! grep -qE \'^[[:space:]]*[^[:space:]#]\' "$target" 2>/dev/null; then',
  '  write_file_atomic "$target" "$(printf \'%s\\n%s\' "$main_repo" "$comm_repo")"',
  'elif grep -qxF "$main_repo" "$target" 2>/dev/null && ! grep -qxF "$comm_repo" "$target" 2>/dev/null; then',
  '  existing=$(cat "$target")',
  '  write_file_atomic "$target" "$(printf \'%s\\n%s\' "$existing" "$comm_repo")"',
  "fi",
  'if [ -f "$lazy" ]; then',
  '  lazy_target=$(resolve_target "$lazy")',
  "  if ! grep -qE '^[[:space:]]*[^[:space:]#]' \"$lazy_target\" 2>/dev/null; then",
  '    write_file_atomic "$lazy_target" "$comm_repo"',
  "  fi",
  "fi",
  'if [ "$changed" = 1 ]; then',
  "  run_root sync 2>/dev/null || sync 2>/dev/null || true",
  '  printf "changed\\n"',
  "fi",
].join("\n");

export const DEBIAN_PACKAGES_HTTP_REWRITE_CMD = [
  "set -e",
  'sources_list="${DEBIAN_SOURCES_LIST_FILE:-/etc/apt/sources.list}"',
  'sources_dir="${DEBIAN_SOURCES_DIR:-/etc/apt/sources.list.d}"',
  "changed=0",
  "run_root() {",
  '  if [ "$(id -u)" = 0 ]; then',
  '    "$@"',
  "  elif command -v sudo >/dev/null 2>&1; then",
  '    sudo -n "$@"',
  "  else",
  '    "$@"',
  "  fi",
  "}",
  "resolve_target() {",
  '  readlink -f "$1" 2>/dev/null || printf "%s" "$1"',
  "}",
  "write_file_atomic() {",
  '  dst="$1"',
  '  content="$2"',
  '  tmp="${dst}.sc-tmp.$$"',
  '  dir=$(dirname "$dst")',
  '  [ -d "$dir" ] || run_root mkdir -p "$dir"',
  '  printf "%s\\n" "$content" | run_root tee "$tmp" >/dev/null',
  '  run_root chmod 644 "$tmp" 2>/dev/null || true',
  "  run_root sync 2>/dev/null || sync 2>/dev/null || true",
  '  run_root mv -f "$tmp" "$dst"',
  "  changed=1",
  "}",
  "rewrite_file() {",
  '  f="$1"',
  '  [ -f "$f" ] || return 0',
  '  target=$(resolve_target "$f")',
  "  if grep -qE 'https://(deb|security)\\.debian\\.org/' \"$target\" 2>/dev/null; then",
  "    updated=$(sed \\",
  "      -e 's|https://deb\\.debian\\.org/|http://deb.debian.org/|g' \\",
  "      -e 's|https://security\\.debian\\.org/|http://security.debian.org/|g' \\",
  '      "$target")',
  '    write_file_atomic "$target" "$updated"',
  "  fi",
  "}",
  'rewrite_file "$sources_list"',
  'if [ -d "$sources_dir" ]; then',
  '  for f in "$sources_dir"/*.list "$sources_dir"/*.sources; do',
  '    [ -f "$f" ] || continue',
  '    rewrite_file "$f"',
  "  done",
  "fi",
  'if [ "$changed" = 1 ]; then',
  "  run_root sync 2>/dev/null || sync 2>/dev/null || true",
  '  printf "changed\\n"',
  "fi",
].join("\n");

export const DEFAULT_ALPINE_CORS_MIRRORS: readonly string[] = [
  "https://mirrors.sdu.edu.cn",
];
export const DEFAULT_DEBIAN_CORS_MIRRORS: readonly string[] = [
  "https://mirrors.sustech.edu.cn",
  "https://mirrors.sdu.edu.cn",
];
export const UNKERNEL_LOCALHOST_DEBIAN_CORS_MIRROR =
  "https://mirror.unkernel.dev/deb";

export function getDefaultDebianCorsMirrors(origin?: string | null): string[] {
  const effectiveOrigin =
    typeof origin === "string"
      ? origin.trim()
      : ((globalThis as { location?: { origin?: string } }).location?.origin ??
        "");
  if (
    /^http:\/\/localhost(?::\d+)?$/i.test(effectiveOrigin) ||
    /^https:\/\/(?:[a-z0-9-]+\.)*unkernel\.dev$/i.test(effectiveOrigin)
  ) {
    return [
      UNKERNEL_LOCALHOST_DEBIAN_CORS_MIRROR,
      ...DEFAULT_DEBIAN_CORS_MIRRORS,
    ];
  }
  return [...DEFAULT_DEBIAN_CORS_MIRRORS];
}

let nextAlpineMirrorCursor = Math.floor(
  Math.random() * DEFAULT_ALPINE_CORS_MIRRORS.length,
);
let nextDebianMirrorCursor = Math.floor(
  Math.random() * DEFAULT_DEBIAN_CORS_MIRRORS.length,
);

export interface PackagesBackendOptions {
  fetchImpl?: typeof fetch;
  alpineMirrors?: readonly string[];
  alpineCacheMirror?: string | null;
  debianMirrors?: readonly string[];
  origin?: string | null;
  alpineStartIndex?: number;
  debianStartIndex?: number;
}
const NET_CAPABILITIES_TIMEOUT_MS = 2_000;

export function normalizeUnkernelDataDiskMode(
  value: unknown,
): UnkernelDataDiskMode {
  if (value === "persistent" || value === "ephemeral" || value === "off") {
    return value;
  }
  return DEFAULT_UNKERNEL_DATA_DISK_MODE;
}

export function normalizeUnkernelDataDiskSizeGiB(value: unknown): number {
  const num =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim()
        ? Number(value.trim())
        : NaN;
  if (!Number.isFinite(num)) {
    return DEFAULT_UNKERNEL_DATA_DISK_SIZE_GIB;
  }
  const rounded = Math.floor(num);
  if (rounded <= MIN_DATA_DISK_GIB) {
    return MIN_DATA_DISK_GIB;
  }
  if (rounded >= MAX_DATA_DISK_GIB) {
    return MAX_DATA_DISK_GIB;
  }
  return rounded;
}

export function normalizeUnkernelMemoryMiB(
  value: unknown,
): UnkernelMemorySetting {
  if (
    value === undefined ||
    value === null ||
    value === "" ||
    value === "auto"
  ) {
    return "auto";
  }
  const num =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim()
        ? Number(value.trim())
        : NaN;
  if (!Number.isFinite(num)) {
    return "auto";
  }
  return Math.min(Math.max(Math.floor(num), MIN_MEMORY_MIB), MAX_MEMORY_MIB);
}

export function resolveUnkernelMemoryMiB(
  setting: UnkernelMemorySetting | unknown,
  sdk?: Pick<UnkernelWebSdk, "autoMemoryMiB">,
  options?: { minMemoryMiB?: number },
): number {
  const normalized = normalizeUnkernelMemoryMiB(setting);
  if (normalized !== "auto") {
    return normalized;
  }
  let resolved = DEFAULT_UNKERNEL_MEMORY_MIB;
  if (typeof sdk?.autoMemoryMiB === "function") {
    try {
      const auto = sdk.autoMemoryMiB();
      if (auto && Number.isFinite(auto.mib) && auto.mib >= MIN_MEMORY_MIB) {
        resolved = Math.min(Math.floor(auto.mib), MAX_MEMORY_MIB);
      }
    } catch {
      /* ignore autoMemoryMiB failures */
    }
  }
  const minFloor = options?.minMemoryMiB;
  if (
    typeof minFloor === "number" &&
    Number.isFinite(minFloor) &&
    minFloor >= MIN_MEMORY_MIB
  ) {
    resolved = Math.max(resolved, Math.floor(minFloor));
  }
  return Math.min(resolved, MAX_MEMORY_MIB);
}

export async function acquireUnkernelDataDiskLock(
  name: string = DATA_DISK_NAME,
): Promise<{ held: boolean; release: () => void }> {
  const locks = (
    globalThis as {
      navigator?: {
        locks?: {
          request?: (
            name: string,
            options: { ifAvailable: boolean },
            callback: (lock: unknown) => Promise<void> | void,
          ) => Promise<void>;
        };
      };
    }
  ).navigator?.locks;

  if (typeof locks?.request !== "function") {
    return { held: true, release: () => {} };
  }

  return await new Promise<{ held: boolean; release: () => void }>(
    (resolve) => {
      let resolved = false;
      locks.request!(`kwdisk:${name}`, { ifAvailable: true }, (lock) => {
        if (!lock) {
          if (!resolved) {
            resolved = true;
            resolve({ held: false, release: () => {} });
          }
          return;
        }
        return new Promise<void>((releaseLock) => {
          if (!resolved) {
            resolved = true;
            resolve({ held: true, release: releaseLock });
          } else {
            releaseLock();
          }
        });
      }).catch(() => {
        if (!resolved) {
          resolved = true;
          resolve({ held: true, release: () => {} });
        }
      });
    },
  );
}

async function defaultEstimateStorageQuota(): Promise<number | undefined> {
  try {
    const estimate = await (
      globalThis as {
        navigator?: {
          storage?: { estimate?: () => Promise<{ quota?: number }> };
        };
      }
    ).navigator?.storage?.estimate?.();
    if (
      typeof estimate?.quota === "number" &&
      Number.isFinite(estimate.quota) &&
      estimate.quota > 0
    ) {
      return estimate.quota;
    }
  } catch {
    /* ignore storage.estimate() failures */
  }
  return undefined;
}

export function resolveUnkernelDataDiskName(diskNamespace?: unknown): string {
  if (typeof diskNamespace !== "string") {
    return DATA_DISK_NAME;
  }
  const cleaned = diskNamespace
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return cleaned ? `${DATA_DISK_NAME}-${cleaned}` : DATA_DISK_NAME;
}

export async function resolveUnkernelDataDiskSpec(options: {
  mode?: UnkernelDataDiskMode;
  sizeGiB?: number;
  diskNamespace?: string;
  acquireDiskLock?: (
    name?: string,
  ) => Promise<{ held: boolean; release: () => void }>;
  estimateStorageQuota?: () => Promise<number | undefined>;
}): Promise<{
  disks: unknown[] | undefined;
  activeMode: UnkernelActiveDiskMode;
  releaseLock: (() => void) | null;
}> {
  const mode = normalizeUnkernelDataDiskMode(options.mode);
  if (mode === "off") {
    return { disks: undefined, activeMode: "tmpfs", releaseLock: null };
  }

  const sizeGiB = normalizeUnkernelDataDiskSizeGiB(options.sizeGiB);
  const requestedBytes = sizeGiB * GIB_BYTES;
  const diskName = resolveUnkernelDataDiskName(options.diskNamespace);
  const customNameProps = diskName !== DATA_DISK_NAME ? { name: diskName } : {};

  if (mode === "ephemeral") {
    return {
      disks: [
        {
          kind: "data",
          template: "bundled",
          mode: "snapshot",
          snapshotLimit: 0,
          size: requestedBytes,
          ...customNameProps,
        },
      ],
      activeMode: "ephemeral",
      releaseLock: null,
    };
  }

  const acquire = options.acquireDiskLock ?? acquireUnkernelDataDiskLock;
  const lock = await acquire(diskName);
  if (!lock.held) {
    return {
      disks: [
        {
          kind: "data",
          template: "bundled",
          mode: "snapshot",
          snapshotLimit: 0,
          size: requestedBytes,
          ...customNameProps,
        },
      ],
      activeMode: "ephemeral",
      releaseLock: null,
    };
  }

  const quota = await (
    options.estimateStorageQuota ?? defaultEstimateStorageQuota
  )();
  const effectiveBytes =
    typeof quota === "number" && Number.isFinite(quota) && quota > 0
      ? Math.max(
          MIN_DATA_DISK_GIB * GIB_BYTES,
          Math.min(requestedBytes, Math.floor(quota / 4096) * 4096),
        )
      : requestedBytes;

  return {
    disks: [
      {
        kind: "data",
        template: "bundled",
        mode: "persistent",
        size: effectiveBytes,
        ...customNameProps,
      },
    ],
    activeMode: "persistent",
    releaseLock: lock.release,
  };
}

export async function resetUnkernelDataDisk(
  options: {
    assetBaseUrl?: string | null;
    releaseTag?: string | null;
    distro?: UnkernelDistro | string | null;
    loadSdk?: (url: string) => Promise<UnkernelWebSdk>;
  } = {},
): Promise<void> {
  const urls = resolveUnkernelAssetUrls(options.assetBaseUrl || undefined, {
    releaseTag: options.releaseTag,
    distro: options.distro,
  });
  const loadSdk = options.loadSdk ?? defaultLoadSdk;
  const sdk = await loadSdk(urls.sdk);
  if (typeof sdk?.resetDataDisk !== "function") {
    throw new Error(
      "Unkernel SDK does not expose resetDataDisk() for clearing persistent storage.",
    );
  }
  await sdk.resetDataDisk();
}

export function normalizeUnkernelNetMode(value: unknown): UnkernelNetMode {
  if (
    value === "auto" ||
    value === "wisp" ||
    value === "gateway" ||
    value === "packages" ||
    value === "off"
  ) {
    return value;
  }
  return "auto";
}

function isLoopbackHost(hostname: string): boolean {
  const normalized = hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
  return (
    normalized === "localhost" ||
    normalized.endsWith(".localhost") ||
    normalized === "127.0.0.1" ||
    normalized === "::1"
  );
}

function validateWsProxyUrl(
  rawUrl: string,
  label: string,
  allowLoopbackProxy: boolean,
): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(
      `Unkernel ${label} URL must be a valid ws:// or wss:// URL`,
    );
  }

  if (parsed.protocol !== "ws:" && parsed.protocol !== "wss:") {
    throw new Error(`Unkernel ${label} URL must use ws:// or wss://`);
  }

  if (isPrivateOrLoopbackHost(parsed.hostname)) {
    if (!(allowLoopbackProxy && isLoopbackHost(parsed.hostname))) {
      throw new Error(
        `Unkernel ${label} host "${parsed.hostname}" is blocked (private/loopback address).`,
      );
    }
  }

  return parsed.href;
}

function toWebSocketOriginUrl(baseUrl: string, wsPath: string): string {
  const parsed = new URL(baseUrl);
  parsed.protocol = parsed.protocol === "https:" ? "wss:" : "ws:";
  parsed.pathname = wsPath.startsWith("/") ? wsPath : `/${wsPath}`;
  parsed.search = "";
  parsed.hash = "";
  return parsed.href;
}

const DEFAULT_LOCAL_BRIDGE_HOST = "http://localhost:8888";

export function collectNetBridgeProbeOrigins(options: {
  serverBaseUrl?: string | null;
  assetBaseUrl?: string | null;
}): string[] {
  const seen = new Set<string>();
  const origins: string[] = [];

  for (const raw of [
    options.serverBaseUrl,
    options.assetBaseUrl,
    DEFAULT_LOCAL_BRIDGE_HOST,
  ]) {
    if (typeof raw !== "string") {
      continue;
    }
    const trimmed = raw.trim();
    if (!trimmed) {
      continue;
    }
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        continue;
      }
      if (!seen.has(parsed.origin)) {
        seen.add(parsed.origin);
        origins.push(parsed.origin);
      }
    } catch {
      /* ignore invalid candidate URL */
    }
  }

  return origins;
}

async function defaultProbeNetCapabilities(
  baseUrl: string,
): Promise<UnkernelNetCapabilities | null> {
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return null;
  }

  const probeUrl = new URL("/api/vm/net-capabilities", parsed.origin).href;
  const controller =
    typeof AbortController === "function" ? new AbortController() : null;
  const timer = controller
    ? setTimeout(() => controller.abort(), NET_CAPABILITIES_TIMEOUT_MS)
    : null;

  try {
    const init: RequestInit & {
      targetAddressSpace?: "loopback" | "private";
    } = {
      method: "GET",
      ...(controller ? { signal: controller.signal } : {}),
    };
    if (isLoopbackHost(parsed.hostname)) {
      init.targetAddressSpace = "loopback";
    }

    const res = await fetch(probeUrl, init);
    if (!res.ok) {
      return null;
    }
    const json = (await res.json()) as UnkernelNetCapabilities | null;
    if (
      !json ||
      typeof json !== "object" ||
      (typeof json.wisp !== "boolean" && typeof json.gateway !== "boolean")
    ) {
      return null;
    }
    return json;
  } catch {
    return null;
  } finally {
    if (timer !== null) {
      clearTimeout(timer);
    }
  }
}

async function probeFirstAvailableCapabilities(
  origins: readonly string[],
  probe: (baseUrl: string) => Promise<UnkernelNetCapabilities | null>,
  predicate: (caps: UnkernelNetCapabilities) => boolean,
): Promise<{ origin: string; caps: UnkernelNetCapabilities } | null> {
  for (const origin of origins) {
    const caps = await probe(origin);
    if (caps && predicate(caps)) {
      return { origin, caps };
    }
  }
  return null;
}

/**
 * Probe local server/asset origins for a Wisp v1 bridge (`/ws/wisp`) and return
 * a `wisp://` or `wisps://` URL suitable for v86's `WispNetworkAdapter`, or
 * `null` when no local Wisp bridge responds.
 */
export async function probeLocalWispBridgeUrl(options: {
  serverBaseUrl?: string | null;
  assetBaseUrl?: string | null;
  probeNetCapabilities?: (
    baseUrl: string,
  ) => Promise<UnkernelNetCapabilities | null>;
}): Promise<string | null> {
  const origins = collectNetBridgeProbeOrigins({
    serverBaseUrl: options.serverBaseUrl,
    assetBaseUrl: options.assetBaseUrl,
  });
  const probe = options.probeNetCapabilities ?? defaultProbeNetCapabilities;
  const found = await probeFirstAvailableCapabilities(origins, probe, (caps) =>
    Boolean(caps.wisp),
  );
  if (!found) {
    return null;
  }

  const wsUrl = toWebSocketOriginUrl(
    found.origin,
    found.caps.wispPath || "/ws/wisp",
  );
  return wsUrl.replace(/^ws(s?):\/\//, "wisp$1://");
}

function normalizeMirrorList(mirrors: readonly string[]): string[] {
  return mirrors.map((m) => m.trim().replace(/\/+$/, "")).filter(Boolean);
}

function isRetryableMirrorStatus(status: number): boolean {
  return status === 403 || status === 408 || status === 429 || status >= 500;
}

async function fetchFromMirror(
  mirrorBase: string,
  pathname: string,
  request: Request,
  fetchImpl: typeof fetch,
): Promise<Response> {
  const options: RequestInit = {
    method: request.method,
    credentials: "omit",
    referrerPolicy: "no-referrer",
    redirect: "error",
    signal: request.signal,
  };
  const url = `${mirrorBase}${pathname}`;
  const range = request.headers.get("Range");
  if (!range || request.headers.has("If-Range")) {
    return fetchImpl(url, options);
  }

  try {
    const response = await fetchImpl(url, {
      ...options,
      headers: { Range: range },
    });
    if (response.status !== 206 || response.headers.has("Content-Range")) {
      return response;
    }
    await response.body?.cancel();
  } catch (err) {
    if (request.signal?.aborted) {
      throw err;
    }
    // Some CORS mirrors reject OPTIONS preflight for Range headers; retry as a simple GET.
  }
  return fetchImpl(url, options);
}

interface MirrorPoolState {
  mirrors: string[];
  activeIndex: number;
}

function createMirrorPoolState(
  mirrors: readonly string[],
  startIndex: number,
): MirrorPoolState {
  const normalized = normalizeMirrorList(mirrors);
  const len = normalized.length;
  const activeIndex =
    len > 0 ? ((Math.floor(startIndex) % len) + len) % len : 0;
  return { mirrors: normalized, activeIndex };
}

function createMirrorPoolRouteHandler(
  pool: MirrorPoolState,
  allowedPrefixes: readonly string[],
  fetchImpl: typeof fetch,
  alpineCacheMirror?: string,
): (request: Request) => Promise<Response> {
  let alpineCacheUnavailable = false;

  return async (request: Request): Promise<Response> => {
    const { pathname } = new URL(request.url);
    if (
      /%(?:2f|5c|25)/i.test(pathname) ||
      !allowedPrefixes.some((prefix) => pathname.startsWith(prefix))
    ) {
      return new Response(null, { status: 404 });
    }

    if (pool.mirrors.length === 0 && !alpineCacheMirror) {
      return new Response(null, { status: 503 });
    }

    let lastResponse: Response | null = null;
    let lastError: unknown;

    if (
      alpineCacheMirror &&
      !alpineCacheUnavailable &&
      /\/aarch64\//.test(pathname)
    ) {
      try {
        const response = await fetchFromMirror(
          alpineCacheMirror,
          pathname,
          request,
          fetchImpl,
        );
        if (
          !isRetryableMirrorStatus(response.status) &&
          response.status !== 404
        ) {
          return response;
        }
        if (response.status !== 404) {
          alpineCacheUnavailable = true;
        }
        lastResponse = response;
        const cancel = response.body?.cancel;
        if (typeof cancel === "function") {
          await cancel.call(response.body).catch(() => {});
        }
      } catch (err) {
        if (request.signal?.aborted) {
          throw err;
        }
        alpineCacheUnavailable = true;
        lastError = err;
      }
    }

    if (pool.mirrors.length === 0) {
      return lastResponse ?? new Response(null, { status: 503 });
    }

    const startIdx = pool.activeIndex;
    for (let offset = 0; offset < pool.mirrors.length; offset += 1) {
      const idx = (startIdx + offset) % pool.mirrors.length;
      const mirrorBase = pool.mirrors[idx]!;
      try {
        const response = await fetchFromMirror(
          mirrorBase,
          pathname,
          request,
          fetchImpl,
        );
        if (!isRetryableMirrorStatus(response.status)) {
          if (offset > 0 && (response.ok || response.status === 304)) {
            pool.activeIndex = idx;
          }
          return response;
        }
        lastResponse = response;
        if (offset + 1 < pool.mirrors.length) {
          await response.body?.cancel().catch(() => {});
        }
      } catch (err) {
        if (request.signal?.aborted) {
          throw err;
        }
        lastError = err;
      }
    }

    if (lastResponse) {
      return lastResponse;
    }
    throw lastError ?? new Error("All package mirrors failed");
  };
}

/**
 * Create a zero-server Alpine and Debian package repository backend using
 * unkernel's `fetchRoutes()` against CORS-enabled mirror pools with
 * per-session round-robin selection and automatic failover.
 */
export function createPackagesBackend(
  sdk: Pick<UnkernelWebSdk, "fetchRoutes">,
  options: PackagesBackendOptions = {},
): unknown {
  if (!sdk.fetchRoutes) {
    return undefined;
  }

  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const alpineCacheMirror = normalizeUnkernelPackageMirrorUrl(
    options.alpineCacheMirror,
    "alpine",
  );
  const alpineMirrors = normalizeMirrorList(
    options.alpineMirrors ?? DEFAULT_ALPINE_CORS_MIRRORS,
  );
  const debianMirrors = normalizeMirrorList(
    options.debianMirrors ?? getDefaultDebianCorsMirrors(options.origin),
  );

  const alpineStart =
    typeof options.alpineStartIndex === "number"
      ? options.alpineStartIndex
      : nextAlpineMirrorCursor++;
  const debianStart =
    typeof options.debianStartIndex === "number"
      ? options.debianStartIndex
      : nextDebianMirrorCursor++;

  const alpinePool = createMirrorPoolState(alpineMirrors, alpineStart);
  const debianPool = createMirrorPoolState(debianMirrors, debianStart);

  return sdk.fetchRoutes(undefined, {
    "dl-cdn.alpinelinux.org": createMirrorPoolRouteHandler(
      alpinePool,
      ["/alpine/"],
      fetchImpl,
      alpineCacheMirror || undefined,
    ),
    "deb.debian.org": createMirrorPoolRouteHandler(
      debianPool,
      ["/debian/", "/debian-security/"],
      fetchImpl,
    ),
    "security.debian.org": createMirrorPoolRouteHandler(
      debianPool,
      ["/debian-security/"],
      fetchImpl,
    ),
  });
}

/**
 * Normalize and validate an optional Alpine or Debian CORS package mirror base URL.
 * Returns `""` for empty or invalid URLs, and strips trailing `/alpine` or `/debian`
 * suffixes so pasting a repo root does not double-prefix paths.
 */
export function normalizeUnkernelPackageMirrorUrl(
  value: unknown,
  distro?: UnkernelDistro,
): string {
  if (typeof value !== "string") {
    return "";
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return "";
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return "";
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return "";
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    return "";
  }
  let normalized = parsed.href.replace(/\/+$/, "");
  if (distro === "alpine") {
    normalized = normalized.replace(/\/alpine$/i, "");
  } else if (distro === "debian") {
    normalized = normalized.replace(/\/debian(?:-security)?$/i, "");
  }
  return normalized;
}

function buildPackagesBackendOptions(options: {
  alpineMirror?: string | null;
  alpineCacheMirror?: string | null;
  debianMirror?: string | null;
}): PackagesBackendOptions {
  const pkgOptions: PackagesBackendOptions = {};
  const cacheAlpine = normalizeUnkernelPackageMirrorUrl(
    options.alpineCacheMirror,
    "alpine",
  );
  const preferredAlpine = normalizeUnkernelPackageMirrorUrl(
    options.alpineMirror,
    "alpine",
  );
  if (cacheAlpine || preferredAlpine) {
    pkgOptions.alpineMirrors = [
      ...new Set(
        [preferredAlpine, ...DEFAULT_ALPINE_CORS_MIRRORS].filter(
          (mirror): mirror is string =>
            Boolean(mirror) && mirror !== cacheAlpine,
        ),
      ),
    ];
    pkgOptions.alpineStartIndex = 0;
    if (cacheAlpine) {
      pkgOptions.alpineCacheMirror = cacheAlpine;
    }
  }
  const preferredDebian = normalizeUnkernelPackageMirrorUrl(
    options.debianMirror,
    "debian",
  );
  if (preferredDebian) {
    const defaultDebian = getDefaultDebianCorsMirrors();
    pkgOptions.debianMirrors = [
      preferredDebian,
      ...defaultDebian.filter((m) => m !== preferredDebian),
    ];
    pkgOptions.debianStartIndex = 0;
  }
  return pkgOptions;
}

/**
 * Backward-compatible wrapper for creating the zero-server Alpine/Debian
 * package repository backend via `fetchRoutes()`.
 */
export function createAlpinePackagesBackend(
  sdk: Pick<UnkernelWebSdk, "fetchRoutes">,
  fetchImpl: typeof fetch = globalThis.fetch,
): unknown {
  return createPackagesBackend(sdk, { fetchImpl });
}

/**
 * Enforce ShadowClaw's default-deny Internet Access policy for unkernel.
 * When disabled, returns undefined so the guest boots with no eth0 interface.
 */
export function resolveUnkernelNetOption(options: {
  allowFullInternetAccess: boolean;
  wispUrl?: string | null;
  allowLoopbackProxy?: boolean;
  sdk?: Pick<UnkernelWebSdk, "wispBackend">;
}): unknown {
  if (!options.allowFullInternetAccess) {
    return undefined;
  }

  const rawUrl =
    typeof options.wispUrl === "string" ? options.wispUrl.trim() : "";
  if (!rawUrl || !options.sdk?.wispBackend) {
    return undefined;
  }

  const validated = validateWsProxyUrl(
    rawUrl,
    "Wisp proxy",
    Boolean(options.allowLoopbackProxy),
  );
  return options.sdk.wispBackend(validated);
}

/**
 * Resolve the effective Unkernel network backend according to `allowFullInternetAccess`,
 * `netMode`, explicit Wisp/Gateway URLs, local server capability probing, and
 * zero-server Alpine/Debian `fetchRoutes()` fallback.
 */
export async function resolveUnkernelNetwork(options: {
  allowFullInternetAccess: boolean;
  netMode?: UnkernelNetMode;
  wispUrl?: string | null;
  gatewayUrl?: string | null;
  alpineMirror?: string | null;
  alpineCacheMirror?: string | null;
  debianMirror?: string | null;
  assetBaseUrl?: string | null;
  serverBaseUrl?: string | null;
  allowLoopbackProxy?: boolean;
  probeNetCapabilities?: (
    baseUrl: string,
  ) => Promise<UnkernelNetCapabilities | null>;
  sdk: Pick<UnkernelWebSdk, "wispBackend" | "fetchRoutes">;
}): Promise<{
  net: unknown;
  mode: UnkernelActiveNetMode;
  needsAlpineHttpRepos: boolean;
  needsPackagesHttpRepos: boolean;
}> {
  const mode = normalizeUnkernelNetMode(options.netMode);
  if (!options.allowFullInternetAccess || mode === "off") {
    return {
      net: undefined,
      mode: "offline",
      needsAlpineHttpRepos: false,
      needsPackagesHttpRepos: false,
    };
  }

  const allowLoopback = Boolean(options.allowLoopbackProxy);
  const rawWisp =
    typeof options.wispUrl === "string" ? options.wispUrl.trim() : "";
  const rawGateway =
    typeof options.gatewayUrl === "string" ? options.gatewayUrl.trim() : "";
  const probeOrigins = collectNetBridgeProbeOrigins({
    serverBaseUrl: options.serverBaseUrl,
    assetBaseUrl: options.assetBaseUrl,
  });
  const probe = options.probeNetCapabilities ?? defaultProbeNetCapabilities;
  const pkgBackendOptions = buildPackagesBackendOptions(options);

  if (mode === "packages") {
    const pkgNet = createPackagesBackend(options.sdk, pkgBackendOptions);
    if (pkgNet !== undefined) {
      return {
        net: pkgNet,
        mode: "packages",
        needsAlpineHttpRepos: true,
        needsPackagesHttpRepos: true,
      };
    }
    return {
      net: undefined,
      mode: "offline",
      needsAlpineHttpRepos: false,
      needsPackagesHttpRepos: false,
    };
  }

  if (mode === "wisp") {
    if (rawWisp) {
      if (!options.sdk.wispBackend) {
        return {
          net: undefined,
          mode: "offline",
          needsAlpineHttpRepos: false,
          needsPackagesHttpRepos: false,
        };
      }
      const validated = validateWsProxyUrl(
        rawWisp,
        "Wisp proxy",
        allowLoopback,
      );
      return {
        net: options.sdk.wispBackend(validated),
        mode: "wisp",
        needsAlpineHttpRepos: false,
        needsPackagesHttpRepos: false,
      };
    }

    const found = await probeFirstAvailableCapabilities(
      probeOrigins,
      probe,
      (caps) => Boolean(caps.wisp),
    );
    if (found && options.sdk.wispBackend) {
      const derived = toWebSocketOriginUrl(
        found.origin,
        found.caps.wispPath || "/ws/wisp",
      );
      return {
        net: options.sdk.wispBackend(derived),
        mode: "wisp",
        needsAlpineHttpRepos: false,
        needsPackagesHttpRepos: false,
      };
    }
    return {
      net: undefined,
      mode: "offline",
      needsAlpineHttpRepos: false,
      needsPackagesHttpRepos: false,
    };
  }

  if (mode === "gateway") {
    if (rawGateway) {
      const validated = validateWsProxyUrl(
        rawGateway,
        "Gateway proxy",
        allowLoopback,
      );
      return {
        net: createUnkernelGatewayBackend(validated),
        mode: "gateway",
        needsAlpineHttpRepos: false,
        needsPackagesHttpRepos: false,
      };
    }

    const found = await probeFirstAvailableCapabilities(
      probeOrigins,
      probe,
      (caps) => Boolean(caps.gateway),
    );
    if (found) {
      const derived = toWebSocketOriginUrl(
        found.origin,
        found.caps.gatewayPath || "/ws/gateway",
      );
      return {
        net: createUnkernelGatewayBackend(derived),
        mode: "gateway",
        needsAlpineHttpRepos: false,
        needsPackagesHttpRepos: false,
      };
    }
    return {
      net: undefined,
      mode: "offline",
      needsAlpineHttpRepos: false,
      needsPackagesHttpRepos: false,
    };
  }

  // mode === "auto": explicit Wisp -> explicit Gateway -> probed local Gateway -> probed local Wisp -> Alpine/Debian packages
  if (rawWisp && options.sdk.wispBackend) {
    const validated = validateWsProxyUrl(rawWisp, "Wisp proxy", allowLoopback);
    return {
      net: options.sdk.wispBackend(validated),
      mode: "wisp",
      needsAlpineHttpRepos: false,
      needsPackagesHttpRepos: false,
    };
  }

  if (rawGateway) {
    const validated = validateWsProxyUrl(
      rawGateway,
      "Gateway proxy",
      allowLoopback,
    );
    return {
      net: createUnkernelGatewayBackend(validated),
      mode: "gateway",
      needsAlpineHttpRepos: false,
      needsPackagesHttpRepos: false,
    };
  }

  const found = await probeFirstAvailableCapabilities(
    probeOrigins,
    probe,
    (caps) => Boolean(caps.gateway || caps.wisp),
  );
  if (found?.caps.gateway) {
    const derived = toWebSocketOriginUrl(
      found.origin,
      found.caps.gatewayPath || "/ws/gateway",
    );
    return {
      net: createUnkernelGatewayBackend(derived),
      mode: "gateway",
      needsAlpineHttpRepos: false,
      needsPackagesHttpRepos: false,
    };
  }

  if (found?.caps.wisp && options.sdk.wispBackend) {
    const derived = toWebSocketOriginUrl(
      found.origin,
      found.caps.wispPath || "/ws/wisp",
    );
    return {
      net: options.sdk.wispBackend(derived),
      mode: "wisp",
      needsAlpineHttpRepos: false,
      needsPackagesHttpRepos: false,
    };
  }

  const pkgNet = createPackagesBackend(options.sdk, pkgBackendOptions);
  if (pkgNet !== undefined) {
    return {
      net: pkgNet,
      mode: "packages",
      needsAlpineHttpRepos: true,
      needsPackagesHttpRepos: true,
    };
  }

  return {
    net: undefined,
    mode: "offline",
    needsAlpineHttpRepos: false,
    needsPackagesHttpRepos: false,
  };
}

/**
 * Validate and normalize a workspace-relative path, rejecting traversal,
 * absolute paths, `.git` entries, and editor swap/temp files.
 */
export function normalizeWorkspaceRelPath(relPath: string): string | null {
  if (typeof relPath !== "string") {
    return null;
  }

  const trimmed = relPath.trim();
  if (
    !trimmed ||
    trimmed.startsWith("/") ||
    trimmed.startsWith("\\") ||
    trimmed.includes("\0") ||
    trimmed.includes("\\")
  ) {
    return null;
  }

  const segments = trimmed.split("/").filter(Boolean);
  if (segments.length === 0) {
    return null;
  }

  for (const segment of segments) {
    if (segment === "." || segment === ".." || segment === ".git") {
      return null;
    }
  }

  const normalized = segments.join("/");
  if (shouldIgnoreWorkspaceSyncPath(normalized)) {
    return null;
  }

  return normalized;
}

function shouldIgnoreWorkspaceSyncPath(relPath: string): boolean {
  const leaf = relPath.split("/").pop() || relPath;

  return (
    /\.crswap$/i.test(leaf) ||
    /\.sw[pxon]$/i.test(leaf) ||
    /\.sw[pxon]\.[0-9]+$/i.test(leaf) ||
    /\.tmp$/i.test(leaf) ||
    /\.temp$/i.test(leaf) ||
    /~$/.test(leaf)
  );
}

function isMissingFileError(err: unknown): boolean {
  if (!err || typeof err !== "object") {
    return false;
  }

  const candidate = err as { name?: unknown; message?: unknown };
  const name = typeof candidate.name === "string" ? candidate.name : "";
  const message =
    typeof candidate.message === "string" ? candidate.message : "";

  return name === "NotFoundError" || /file\s+not\s+found/i.test(message);
}

function byteArraysEqual(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) {
    return false;
  }

  for (let i = 0; i < left.length; i += 1) {
    if (left[i] !== right[i]) {
      return false;
    }
  }

  return true;
}

export function fingerprintWorkspaceBytes(bytes: Uint8Array): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < bytes.length; i += 1) {
    const b = bytes[i];
    h1 ^= b;
    h1 = Math.imul(h1, 0x01000193);
    h2 = Math.imul(h2 ^ (b + 1), 0x85ebca6b);
    h2 ^= h2 >>> 13;
  }
  return `${bytes.length}:${(h1 >>> 0).toString(16)}:${(h2 >>> 0).toString(16)}`;
}

function toGuestPath(relPath: string): string {
  return `/${relPath}`;
}

/**
 * Bidirectional 9p/MemoryFs <-> OPFS group workspace bridge.
 * Enforces strict group-root containment and clears guest state when switching groups.
 */
export class UnkernelWorkspaceBridge {
  readonly memoryFs: UnkernelMemoryFs;
  readonly metadataCacheWindowMs: number;
  #activeGroupId: string | null = null;
  #observedFilesByGroup = new Map<string, Set<string>>();
  #syncedDigestsByGroup = new Map<string, Map<string, string>>();
  #hostFileStatsByGroup = new Map<
    string,
    Map<string, { lastModified: number; size: number }>
  >();
  #dirtyGuestPaths = new Set<string>();
  #removedGuestPaths = new Set<string>();
  #suppressAutoSyncDepth = 0;
  #syncChain: Promise<void> = Promise.resolve();
  #lastHostMutationAt = 0;
  #autoSyncTimer: ReturnType<typeof setTimeout> | null = null;
  #autoSyncInFlight = false;
  #autoSyncUnsubscribe: (() => void) | null = null;

  constructor(
    memoryFs: UnkernelMemoryFs,
    options: { metadataCacheWindowMs?: number } = {},
  ) {
    this.memoryFs = memoryFs;
    this.metadataCacheWindowMs = Math.max(
      0,
      options.metadataCacheWindowMs ?? 0,
    );
  }

  get activeGroupId(): string | null {
    return this.#activeGroupId;
  }

  get lastHostMutationAt(): number {
    return this.#lastHostMutationAt;
  }

  #enqueueSync<T>(task: () => Promise<T>): Promise<T> {
    const run = this.#syncChain.then(task, task);
    this.#syncChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  #withSuppressedAutoSync<T>(fn: () => T): T {
    this.#suppressAutoSyncDepth += 1;
    try {
      return fn();
    } finally {
      this.#suppressAutoSyncDepth -= 1;
    }
  }

  #getOrCreateDigests(groupId: string): Map<string, string> {
    let digests = this.#syncedDigestsByGroup.get(groupId);
    if (!digests) {
      digests = new Map();
      this.#syncedDigestsByGroup.set(groupId, digests);
    }
    return digests;
  }

  #getOrCreateHostFileStats(
    groupId: string,
  ): Map<string, { lastModified: number; size: number }> {
    let stats = this.#hostFileStatsByGroup.get(groupId);
    if (!stats) {
      stats = new Map();
      this.#hostFileStatsByGroup.set(groupId, stats);
    }
    return stats;
  }

  /**
   * Ensure the 9p mount holds only files from `context.groupId`.
   */
  resetForGroup(groupId: string): void {
    if (this.#activeGroupId !== null && this.#activeGroupId !== groupId) {
      this.#withSuppressedAutoSync(() => {
        this.#clearMemoryFs();
      });
      this.#dirtyGuestPaths.clear();
      this.#removedGuestPaths.clear();
      this.#hostFileStatsByGroup.delete(this.#activeGroupId);
    }
    this.#activeGroupId = groupId;
  }

  async syncHostToGuest(context: VMExecuteContext): Promise<void> {
    return this.#enqueueSync(async () => {
      this.resetForGroup(context.groupId);
      const workspaceDir = await getGroupDir(context.db, context.groupId);
      const digests = this.#getOrCreateDigests(context.groupId);
      const hostStats = this.#getOrCreateHostFileStats(context.groupId);

      const hostFiles: string[] = [];
      await this.#collectHostFiles(workspaceDir, "", hostFiles);
      const hostSet = new Set(hostFiles);

      const guestFiles: string[] = [];
      this.#collectGuestFiles("/", "", guestFiles);

      let mutatedExistingGuestFile = false;
      const preservedDirtyPaths: string[] = [];

      // Remove files in MemoryFs that no longer exist in OPFS, unless they are
      // pending guest mutations that have not flushed to OPFS yet.
      for (const relPath of guestFiles) {
        if (hostSet.has(relPath)) {
          continue;
        }
        if (this.#dirtyGuestPaths.has(relPath)) {
          preservedDirtyPaths.push(relPath);
          continue;
        }
        this.#withSuppressedAutoSync(() => {
          this.memoryFs.rm(toGuestPath(relPath), { force: true });
        });
        digests.delete(relPath);
        hostStats.delete(relPath);
        this.#removedGuestPaths.delete(relPath);
      }

      // Copy new or modified OPFS files into MemoryFs.
      for (const relPath of hostFiles) {
        const guestPath = toGuestPath(relPath);
        const existingStat = this.memoryFs.stat(guestPath);
        let file: {
          lastModified?: number;
          size?: number;
          arrayBuffer: () => Promise<ArrayBuffer>;
        };
        try {
          file = await this.#getHostFile(workspaceDir, relPath);
        } catch (err) {
          if (isMissingFileError(err)) {
            hostStats.delete(relPath);
            continue;
          }
          throw err;
        }

        const hasFiniteMeta =
          typeof file.lastModified === "number" &&
          Number.isFinite(file.lastModified) &&
          typeof file.size === "number" &&
          Number.isFinite(file.size);
        const prevStat = hostStats.get(relPath);
        if (
          hasFiniteMeta &&
          prevStat &&
          prevStat.lastModified === file.lastModified &&
          prevStat.size === file.size &&
          existingStat?.type === "file" &&
          (existingStat.size === undefined ||
            existingStat.size === file.size) &&
          !this.#dirtyGuestPaths.has(relPath) &&
          !this.#removedGuestPaths.has(relPath)
        ) {
          continue;
        }

        const hostBytes = new Uint8Array(await file.arrayBuffer());
        const hostDigest = fingerprintWorkspaceBytes(hostBytes);
        if (existingStat?.type === "file") {
          const existingBytes = this.memoryFs.readFile(guestPath);
          if (byteArraysEqual(existingBytes, hostBytes)) {
            digests.set(relPath, hostDigest);
            if (hasFiniteMeta) {
              hostStats.set(relPath, {
                lastModified: file.lastModified!,
                size: file.size!,
              });
            }
            this.#dirtyGuestPaths.delete(relPath);
            this.#removedGuestPaths.delete(relPath);
            continue;
          }
          mutatedExistingGuestFile = true;
        }

        this.#withSuppressedAutoSync(() => {
          this.memoryFs.writeFile(guestPath, hostBytes);
        });
        digests.set(relPath, hostDigest);
        if (hasFiniteMeta) {
          hostStats.set(relPath, {
            lastModified: file.lastModified!,
            size: file.size!,
          });
        } else {
          hostStats.delete(relPath);
        }
        this.#dirtyGuestPaths.delete(relPath);
        this.#removedGuestPaths.delete(relPath);
        this.#lastHostMutationAt = Date.now();
      }

      this.#recordObservedFiles(context.groupId, [
        ...hostFiles,
        ...preservedDirtyPaths,
      ]);

      if (mutatedExistingGuestFile && this.metadataCacheWindowMs > 0) {
        await new Promise((resolve) =>
          setTimeout(resolve, this.metadataCacheWindowMs),
        );
      }
    });
  }

  async syncGuestToHost(context: VMExecuteContext): Promise<void> {
    return this.#enqueueSync(() =>
      this.#syncGuestToHostImpl(context, false),
    ).then(() => undefined);
  }

  async #syncGuestToHostImpl(
    context: VMExecuteContext,
    dirtyOnly: boolean,
  ): Promise<boolean> {
    if (
      this.#activeGroupId !== null &&
      this.#activeGroupId !== context.groupId
    ) {
      return false;
    }
    this.#activeGroupId = context.groupId;

    const dirtySnapshot = new Set(this.#dirtyGuestPaths);
    this.#dirtyGuestPaths.clear();
    const removedSnapshot = new Set(this.#removedGuestPaths);
    this.#removedGuestPaths.clear();

    if (dirtyOnly && dirtySnapshot.size === 0 && removedSnapshot.size === 0) {
      return false;
    }

    const workspaceDir = await getGroupDir(context.db, context.groupId);
    const digests = this.#getOrCreateDigests(context.groupId);
    let observed = this.#observedFilesByGroup.get(context.groupId);
    let didMutate = false;

    if (dirtyOnly) {
      const removedFilePaths = new Set<string>();
      const dirtyFilePaths = new Set<string>();

      for (const removedRel of removedSnapshot) {
        if (observed) {
          for (const obsPath of observed) {
            if (
              obsPath === removedRel ||
              obsPath.startsWith(`${removedRel}/`)
            ) {
              if (this.memoryFs.stat(toGuestPath(obsPath))?.type !== "file") {
                removedFilePaths.add(obsPath);
              }
            }
          }
        }
      }

      for (const dirtyRel of dirtySnapshot) {
        const st = this.memoryFs.stat(toGuestPath(dirtyRel));
        if (st?.type === "dir") {
          const nested: string[] = [];
          this.#collectGuestFiles(toGuestPath(dirtyRel), dirtyRel, nested);
          for (const item of nested) {
            dirtyFilePaths.add(item);
          }
        } else if (st?.type === "file") {
          dirtyFilePaths.add(dirtyRel);
        } else if (observed) {
          for (const obsPath of observed) {
            if (obsPath === dirtyRel || obsPath.startsWith(`${dirtyRel}/`)) {
              removedFilePaths.add(obsPath);
            }
          }
        }
      }

      for (const relPath of removedFilePaths) {
        await this.#deleteHostFile(workspaceDir, relPath);
        observed?.delete(relPath);
        digests.delete(relPath);
        didMutate = true;
      }

      for (const relPath of dirtyFilePaths) {
        if (this.memoryFs.stat(toGuestPath(relPath))?.type !== "file") {
          continue;
        }
        const guestBytes = this.memoryFs.readFile(toGuestPath(relPath));
        const guestDigest = fingerprintWorkspaceBytes(guestBytes);

        let hostBytes: Uint8Array | null = null;
        try {
          hostBytes = await this.#readHostFileBytes(workspaceDir, relPath);
        } catch (err) {
          if (!isMissingFileError(err)) {
            throw err;
          }
        }

        if (hostBytes && byteArraysEqual(hostBytes, guestBytes)) {
          digests.set(relPath, guestDigest);
        } else {
          await this.#writeHostFileBytes(workspaceDir, relPath, guestBytes);
          digests.set(relPath, guestDigest);
          this.#hostFileStatsByGroup.get(context.groupId)?.delete(relPath);
          didMutate = true;
        }

        if (!observed) {
          observed = new Set();
          this.#observedFilesByGroup.set(context.groupId, observed);
        }
        observed.add(relPath);
      }

      return didMutate;
    }

    const guestFiles: string[] = [];
    this.#collectGuestFiles("/", "", guestFiles);
    const guestSet = new Set(guestFiles);

    const hostFiles: string[] = [];
    await this.#collectHostFiles(workspaceDir, "", hostFiles);

    // Mirror deletions of previously observed files back to OPFS.
    for (const relPath of hostFiles) {
      if (guestSet.has(relPath)) {
        continue;
      }
      if (!observed?.has(relPath)) {
        continue;
      }
      await this.#deleteHostFile(workspaceDir, relPath);
      digests.delete(relPath);
      this.#hostFileStatsByGroup.get(context.groupId)?.delete(relPath);
      didMutate = true;
    }

    // Write new or updated guest files to OPFS, skipping files whose guest
    // bytes still match the last synced baseline while the host moved ahead.
    for (const relPath of guestFiles) {
      const guestBytes = this.memoryFs.readFile(toGuestPath(relPath));
      const guestDigest = fingerprintWorkspaceBytes(guestBytes);
      let hostBytes: Uint8Array | null = null;
      try {
        hostBytes = await this.#readHostFileBytes(workspaceDir, relPath);
      } catch (err) {
        if (!isMissingFileError(err)) {
          throw err;
        }
      }

      if (hostBytes && byteArraysEqual(hostBytes, guestBytes)) {
        digests.set(relPath, guestDigest);
        continue;
      }

      const lastSyncedDigest = digests.get(relPath);
      if (
        hostBytes !== null &&
        lastSyncedDigest !== undefined &&
        guestDigest === lastSyncedDigest &&
        !dirtySnapshot.has(relPath)
      ) {
        continue;
      }

      await this.#writeHostFileBytes(workspaceDir, relPath, guestBytes);
      digests.set(relPath, guestDigest);
      this.#hostFileStatsByGroup.get(context.groupId)?.delete(relPath);
      didMutate = true;
    }

    this.#recordObservedFiles(context.groupId, guestFiles);
    return didMutate;
  }

  attachAutoSync(
    context: VMExecuteContext,
    onFlushed: (() => void) | null = null,
  ): () => void {
    this.detachAutoSync();
    this.resetForGroup(context.groupId);

    let disposed = false;

    const scheduleFlush = () => {
      if (disposed) {
        return;
      }
      if (this.#autoSyncTimer) {
        clearTimeout(this.#autoSyncTimer);
      }
      this.#autoSyncTimer = setTimeout(() => {
        this.#autoSyncTimer = null;
        if (disposed || this.#autoSyncInFlight) {
          return;
        }
        this.#autoSyncInFlight = true;
        this.#enqueueSync(() => this.#syncGuestToHostImpl(context, true))
          .then((didMutate) => {
            if (!disposed && didMutate) {
              try {
                onFlushed?.();
              } catch {
                /* ignore callback failures */
              }
            }
          })
          .catch(() => {
            /* ignore auto-flush errors */
          })
          .finally(() => {
            this.#autoSyncInFlight = false;
            if (
              !disposed &&
              (this.#dirtyGuestPaths.size > 0 ||
                this.#removedGuestPaths.size > 0)
            ) {
              scheduleFlush();
            }
          });
      }, WORKSPACE_AUTO_SYNC_DEBOUNCE_MS);
    };

    const unsub = this.memoryFs.onChange((change) => {
      if (disposed || this.#suppressAutoSyncDepth > 0) {
        return;
      }
      const normalized = normalizeWorkspaceRelPath(
        change.path.replace(/^\/+/, ""),
      );
      let recorded = false;
      if (change.type === "remove") {
        if (normalized) {
          this.#dirtyGuestPaths.delete(normalized);
          this.#removedGuestPaths.add(normalized);
          this.#hostFileStatsByGroup.get(context.groupId)?.delete(normalized);
          recorded = true;
        }
      } else if (change.type === "rename") {
        if (normalized) {
          this.#dirtyGuestPaths.delete(normalized);
          this.#removedGuestPaths.add(normalized);
          this.#hostFileStatsByGroup.get(context.groupId)?.delete(normalized);
          recorded = true;
        }
        if (change.to) {
          const normalizedTo = normalizeWorkspaceRelPath(
            change.to.replace(/^\/+/, ""),
          );
          if (normalizedTo) {
            this.#removedGuestPaths.delete(normalizedTo);
            this.#dirtyGuestPaths.add(normalizedTo);
            this.#hostFileStatsByGroup
              .get(context.groupId)
              ?.delete(normalizedTo);
            recorded = true;
          }
        }
      } else if (normalized) {
        this.#removedGuestPaths.delete(normalized);
        this.#dirtyGuestPaths.add(normalized);
        this.#hostFileStatsByGroup.get(context.groupId)?.delete(normalized);
        recorded = true;
      }

      if (recorded) {
        scheduleFlush();
      }
    });

    const detach = () => {
      if (disposed) {
        return;
      }
      disposed = true;
      if (this.#autoSyncTimer) {
        clearTimeout(this.#autoSyncTimer);
        this.#autoSyncTimer = null;
      }
      unsub();
      if (this.#autoSyncUnsubscribe === detach) {
        this.#autoSyncUnsubscribe = null;
      }
    };

    this.#autoSyncUnsubscribe = detach;
    return detach;
  }

  detachAutoSync(): void {
    this.#autoSyncUnsubscribe?.();
    this.#autoSyncUnsubscribe = null;
  }

  dispose(): void {
    this.detachAutoSync();
    this.#observedFilesByGroup.clear();
    this.#syncedDigestsByGroup.clear();
    this.#dirtyGuestPaths.clear();
    this.#removedGuestPaths.clear();
    this.#activeGroupId = null;
  }

  async stageFiles(
    files: VMStageFileInput[],
    options: VMStageFilesOptions = {},
    writeOutsideWorkspace?: (
      guestPath: string,
      bytes: Uint8Array,
    ) => Promise<void>,
  ): Promise<VMStagedFileResult[]> {
    validateStagingFiles(files, {
      maxFileBytes: options.maxFileBytes,
      maxTotalBytes: options.maxTotalBytes,
      maxFilesPerDrop: options.maxFilesPerDrop,
    });

    const stagingDir = normalizeStagingDir(options.stagingDir);
    const relDir = stagingDirToWorkspaceRelDir(stagingDir);
    const persist = Boolean(
      options.persistToWorkspace &&
      options.db &&
      options.groupId &&
      relDir !== null,
    );

    return this.#enqueueSync(async () => {
      if (persist && options.groupId) {
        this.resetForGroup(options.groupId);
      }

      const workspaceDir =
        persist && options.db && options.groupId
          ? await getGroupDir(options.db, options.groupId)
          : null;

      if (relDir) {
        this.#withSuppressedAutoSync(() => {
          this.memoryFs.mkdirp(`/${relDir}`);
        });
      }

      const reserved = new Set<string>();
      const results: VMStagedFileResult[] = [];
      const digests =
        workspaceDir && options.groupId
          ? this.#getOrCreateDigests(options.groupId)
          : null;
      let observed =
        workspaceDir && options.groupId
          ? this.#observedFilesByGroup.get(options.groupId)
          : undefined;
      if (workspaceDir && options.groupId && !observed) {
        observed = new Set();
        this.#observedFilesByGroup.set(options.groupId, observed);
      }

      const timestamp = Date.now();
      for (let i = 0; i < files.length; i++) {
        const file = files[i]!;
        const safeBase = sanitizeStagedFileName(
          file.name,
          `drop-${timestamp}-${i + 1}`,
        );
        const uniqueName = resolveUniqueStagedName(safeBase, (candidate) => {
          if (reserved.has(candidate)) {
            return true;
          }
          if (relDir === null) {
            return false;
          }
          const candRel = relDir ? `${relDir}/${candidate}` : candidate;
          return Boolean(this.memoryFs.stat(toGuestPath(candRel)));
        });
        reserved.add(uniqueName);

        if (relDir !== null) {
          const relPath = relDir ? `${relDir}/${uniqueName}` : uniqueName;
          const memPath = toGuestPath(relPath);
          const guestPath = `${WORKSPACE_MOUNT_PATH}/${relPath}`;

          this.#withSuppressedAutoSync(() => {
            this.memoryFs.writeFile(memPath, file.bytes);
          });

          if (workspaceDir && digests && observed) {
            await this.#writeHostFileBytes(workspaceDir, relPath, file.bytes);
            digests.set(relPath, fingerprintWorkspaceBytes(file.bytes));
            this.#hostFileStatsByGroup.get(options.groupId!)?.delete(relPath);
            observed.add(relPath);
            this.#dirtyGuestPaths.delete(relPath);
            this.#removedGuestPaths.delete(relPath);
            this.#lastHostMutationAt = Date.now();
          }

          results.push({
            originalName: file.name,
            name: uniqueName,
            guestPath,
            uri: guestPathToFileUri(guestPath),
            bytes: file.bytes.byteLength,
          });
        } else {
          if (!writeOutsideWorkspace) {
            throw new Error(
              `Cannot stage "${uniqueName}" outside ${WORKSPACE_MOUNT_PATH} without kernel writer.`,
            );
          }
          const guestPath = `${stagingDir}/${uniqueName}`;
          await writeOutsideWorkspace(guestPath, file.bytes);
          results.push({
            originalName: file.name,
            name: uniqueName,
            guestPath,
            uri: guestPathToFileUri(guestPath),
            bytes: file.bytes.byteLength,
          });
        }
      }

      return results;
    });
  }

  #clearMemoryFs(): void {
    for (const entry of this.memoryFs.list("/")) {
      this.memoryFs.rm(`/${entry}`, { recursive: true, force: true });
    }
  }

  #recordObservedFiles(groupId: string, relPaths: string[]): void {
    let set = this.#observedFilesByGroup.get(groupId);
    if (!set) {
      set = new Set();
      this.#observedFilesByGroup.set(groupId, set);
    }
    set.clear();
    for (const relPath of relPaths) {
      set.add(relPath);
    }
  }

  #collectGuestFiles(dirPath: string, prefix: string, out: string[]): void {
    const entries = this.memoryFs.list(dirPath);
    for (const name of entries) {
      const fullPath = dirPath === "/" ? `/${name}` : `${dirPath}/${name}`;
      const rel = prefix ? `${prefix}/${name}` : name;
      const st = this.memoryFs.stat(fullPath);
      if (!st) {
        continue;
      }
      if (st.type === "dir") {
        if (name === ".git") {
          continue;
        }
        this.#collectGuestFiles(fullPath, rel, out);
      } else if (st.type === "file") {
        const normalized = normalizeWorkspaceRelPath(rel);
        if (normalized) {
          out.push(normalized);
        }
      }
    }
  }

  async #collectHostFiles(
    dir: FileSystemDirectoryHandle,
    prefix: string,
    out: string[],
  ): Promise<void> {
    for await (const [name, handle] of (dir as any).entries()) {
      if (name === ".git") {
        continue;
      }
      const rel = prefix ? `${prefix}/${name}` : name;
      if (handle.kind === "directory") {
        await this.#collectHostFiles(handle, rel, out);
      } else {
        const normalized = normalizeWorkspaceRelPath(rel);
        if (normalized) {
          out.push(normalized);
        }
      }
    }
  }

  async #getHostFile(
    workspaceDir: FileSystemDirectoryHandle,
    relPath: string,
  ): Promise<{
    lastModified?: number;
    size?: number;
    arrayBuffer: () => Promise<ArrayBuffer>;
  }> {
    const normalized = normalizeWorkspaceRelPath(relPath);
    if (!normalized) {
      throw new Error(`Invalid workspace path: ${relPath}`);
    }

    const segments = normalized.split("/");
    const filename = segments.pop()!;
    let dir = workspaceDir;
    for (const segment of segments) {
      dir = await dir.getDirectoryHandle(segment);
    }

    const fileHandle = await dir.getFileHandle(filename);
    return fileHandle.getFile();
  }

  async #readHostFileBytes(
    workspaceDir: FileSystemDirectoryHandle,
    relPath: string,
  ): Promise<Uint8Array | null> {
    const file = await this.#getHostFile(workspaceDir, relPath);
    return new Uint8Array(await file.arrayBuffer());
  }

  async #writeHostFileBytes(
    workspaceDir: FileSystemDirectoryHandle,
    relPath: string,
    bytes: Uint8Array,
  ): Promise<void> {
    const normalized = normalizeWorkspaceRelPath(relPath);
    if (!normalized) {
      throw new Error(`Invalid workspace path: ${relPath}`);
    }

    const segments = normalized.split("/");
    const filename = segments.pop()!;
    let dir = workspaceDir;
    for (const segment of segments) {
      dir = await dir.getDirectoryHandle(segment, { create: true });
    }

    const fileHandle = await dir.getFileHandle(filename, { create: true });
    const writable: any = await fileHandle.createWritable();
    await writable.write(bytes);
    await writable.close();
  }

  async #deleteHostFile(
    workspaceDir: FileSystemDirectoryHandle,
    relPath: string,
  ): Promise<void> {
    const normalized = normalizeWorkspaceRelPath(relPath);
    if (!normalized) {
      return;
    }

    const segments = normalized.split("/");
    const filename = segments.pop()!;
    let dir = workspaceDir;
    for (const segment of segments) {
      try {
        dir = await dir.getDirectoryHandle(segment);
      } catch (err) {
        if (isMissingFileError(err)) {
          return;
        }
        throw err;
      }
    }

    try {
      await dir.removeEntry(filename);
    } catch (err) {
      if (!isMissingFileError(err)) {
        throw err;
      }
    }
  }
}

const F_RO = 1;

/**
 * Wrap a downloaded distro image in an in-memory read-only BlockDevice so
 * unkernel's DistroDisk can open it without cross-origin Range/Content-Range
 * header exposure (which static hosts such as GitHub Pages do not advertise
 * via Access-Control-Expose-Headers).
 */
export function createMemoryBlockDevice(
  bytes: Uint8Array,
  name: string,
): UnkernelBlockDevice {
  if (!(bytes instanceof Uint8Array) || bytes.length === 0) {
    throw new Error(`Distro image from ${name} is empty.`);
  }

  return {
    size: bytes.length,
    flags: F_RO,
    readOnly: true,
    blockSize: 512,
    read(off: number, views: Uint8Array[]) {
      let pos = off;
      for (const view of views) {
        if (pos < 0 || pos >= bytes.length) {
          view.fill(0);
        } else {
          const avail = Math.min(view.length, bytes.length - pos);
          view.set(bytes.subarray(pos, pos + avail), 0);
          if (avail < view.length) {
            view.fill(0, avail);
          }
        }
        pos += view.length;
      }
    },
    write() {
      throw new Error("the distro image is read-only");
    },
    snapshotState() {
      return {
        name,
        identity: `memory:${name}:${bytes.length}`,
        gen: 0,
      };
    },
  };
}

/**
 * Fetch a distro image with a plain GET (no Range header / no CORS preflight)
 * and wrap it as a read-only BlockDevice.
 */
export async function fetchDistroBlockDevice(
  url: string,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<UnkernelBlockDevice> {
  const useCache =
    fetchImpl === globalThis.fetch && isUnkernelAssetCacheAvailable();
  const buildDevice = async () => {
    const response = useCache
      ? await fetchCachedUnkernelResponse(url, { fetchImpl })
      : await fetchImpl(url);
    if (!response.ok) {
      throw new Error(
        `Failed to fetch distro image from ${url}: HTTP ${response.status}`,
      );
    }
    const buffer = await response.arrayBuffer();
    return createMemoryBlockDevice(new Uint8Array(buffer), url);
  };
  return useCache
    ? loadCachedDistroBlockDevice(url, buildDevice)
    : buildDevice();
}

async function defaultLoadSdk(url: string): Promise<UnkernelWebSdk> {
  return loadCachedUnkernelSdk<UnkernelWebSdk>(url);
}

const ANSI_ESCAPE_RE =
  // eslint-disable-next-line no-control-regex
  /\x1b(?:\[[0-9;?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\))/g;
const UNKERNEL_HVC0_PROMPT_RE = /^[^\r\n]*⇒\s*$/;

/**
 * Line-buffers Unkernel's `hvc0` console output during boot and suppresses the
 * background `kwbox tty login` prompt (`~ ⇒ `) before the interactive vsock PTY
 * attaches.
 */
export function createUnkernelBootOutputForwarder(
  onBootOutput: (chunk: string) => void,
): { push(chunk: Uint8Array): void; close(): void } {
  const decoder = new TextDecoder();
  let pendingLine = "";
  let closed = false;

  return {
    push(chunk: Uint8Array) {
      if (closed) {
        return;
      }

      const text = decoder.decode(chunk, { stream: true });
      if (!text) {
        return;
      }

      pendingLine += text;
      const lastNl = pendingLine.lastIndexOf("\n");
      if (lastNl !== -1) {
        onBootOutput(pendingLine.slice(0, lastNl + 1));
        pendingLine = pendingLine.slice(lastNl + 1);
      }

      if (pendingLine.length > 0) {
        const stripped = pendingLine.replace(ANSI_ESCAPE_RE, "");
        if (UNKERNEL_HVC0_PROMPT_RE.test(stripped)) {
          pendingLine = "";
          closed = true;
        }
      }
    },
    close() {
      closed = true;
      pendingLine = "";
    },
  };
}

/**
 * Boot an isolated Alpine aarch64 unkernel instance using the hosted MIT SDK
 * entry (`web.mjs`) and return a ShadowClaw `VMInstance`.
 */
export async function createUnkernelVM(
  options: UnkernelAdapterOptions = {},
): Promise<VMInstance> {
  const runtimeSupport = checkUnkernelRuntimeSupport();
  if (!runtimeSupport.supported) {
    throw new Error(runtimeSupport.reason || UNKERNEL_JSPI_UNSUPPORTED_MESSAGE);
  }

  const resolvedDistro = normalizeUnkernelDistro(options.distro);
  const urls = resolveUnkernelAssetUrls(options.assetBaseUrl || undefined, {
    releaseTag: options.releaseTag,
    distro: resolvedDistro,
  });
  const loadSdk = options.loadSdk ?? defaultLoadSdk;

  let sdk: UnkernelWebSdk;
  try {
    sdk = await loadSdk(urls.sdk);
  } catch (err) {
    throw new Error(
      `Failed to load unkernel SDK from ${urls.sdk}: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
  }

  if (
    !sdk ||
    typeof sdk.createKernel !== "function" ||
    typeof sdk.MemoryFs !== "function"
  ) {
    throw new Error(`Invalid unkernel SDK module loaded from ${urls.sdk}`);
  }

  if (typeof sdk.checkSupport === "function") {
    const report = await sdk.checkSupport();
    if (!report.ok) {
      throw new Error(
        report.problems?.join("; ") || UNKERNEL_JSPI_UNSUPPORTED_MESSAGE,
      );
    }
  }

  const resolvedNet = await resolveUnkernelNetwork({
    allowFullInternetAccess: Boolean(options.allowFullInternetAccess),
    netMode: options.netMode,
    wispUrl: options.wispUrl,
    gatewayUrl: options.gatewayUrl,
    alpineMirror: options.alpineMirror,
    alpineCacheMirror: options.alpineCacheMirror,
    debianMirror: options.debianMirror,
    assetBaseUrl: options.assetBaseUrl,
    serverBaseUrl: options.serverBaseUrl,
    allowLoopbackProxy: options.allowLoopbackProxy,
    probeNetCapabilities: options.probeNetCapabilities,
    sdk,
  });
  const net = resolvedNet.net;

  const resolvedMemoryMiB = resolveUnkernelMemoryMiB(options.memoryMiB, sdk, {
    minMemoryMiB: options.minMemoryMiB,
  });
  const resolvedDisk = await resolveUnkernelDataDiskSpec({
    mode: options.dataDiskMode,
    sizeGiB: options.dataDiskSizeGiB,
    diskNamespace: options.diskNamespace,
    acquireDiskLock: options.acquireDiskLock,
    estimateStorageQuota: options.estimateStorageQuota,
  });

  let diskLockReleased = false;
  const releaseDiskLock = () => {
    if (diskLockReleased) {
      return;
    }
    diskLockReleased = true;
    try {
      resolvedDisk.releaseLock?.();
    } catch {
      /* ignore lock release failures */
    }
  };

  let rawDistro: Uint8Array | UnkernelBlockDevice | string;
  let kernelSource: string | Response | Uint8Array | WebAssembly.Module;
  try {
    [rawDistro, kernelSource] = await Promise.all([
      options.loadDistro
        ? options.loadDistro(urls.distro)
        : fetchDistroBlockDevice(urls.distro),
      options.loadKernel
        ? options.loadKernel(urls.kernel)
        : loadCachedUnkernelKernel(urls.kernel),
    ]);
  } catch (err) {
    releaseDiskLock();
    throw err;
  }
  const distro =
    rawDistro instanceof Uint8Array
      ? createMemoryBlockDevice(rawDistro, urls.distro)
      : rawDistro;

  const memoryFs = new sdk.MemoryFs();
  const bridge = new UnkernelWorkspaceBridge(memoryFs, {
    metadataCacheWindowMs: options.metadataCacheWindowMs,
  });
  const bootOutputForwarder = options.onBootOutput
    ? createUnkernelBootOutputForwarder(options.onBootOutput)
    : null;

  const soundEnabled = options.soundEnabled !== false;
  const audioBridge: UnkernelAudioBridgeHandle | null =
    soundEnabled && options.onAudioConnection
      ? createUnkernelAudioBridge(options.onAudioConnection)
      : null;

  const usbEnabled = options.usbEnabled !== false;
  const enableUsbController = Boolean(usbEnabled && options.onUsbConnection);

  const bluetoothEnabled = options.bluetoothEnabled !== false;
  const enableBluetoothController = Boolean(
    bluetoothEnabled && options.onBluetoothConnection,
  );

  const serialEnabled = options.serialEnabled !== false;
  const enableSerialController = Boolean(
    serialEnabled && options.onSerialConnection,
  );

  let kernel: UnkernelKernelInstance;
  let x11Bridge: UnkernelX11BridgeHandle | null = null;
  let usbBridge: UnkernelUsbBridgeHandle | null = null;
  let bluetoothBridge: UnkernelBluetoothBridgeHandle | null = null;
  let serialBridge: UnkernelSerialBridgeHandle | null = null;
  try {
    kernel = await sdk.createKernel({
      kernel: kernelSource,
      distro,
      ...(resolvedDisk.disks ? { disks: resolvedDisk.disks } : {}),
      mounts: { [WORKSPACE_MOUNT_PATH]: memoryFs },
      ...(net !== undefined ? { net } : {}),
      ...(audioBridge
        ? { sound: audioBridge.soundSink, soundIn: audioBridge.soundSource }
        : {}),
      ...(enableUsbController ? { usb: true } : {}),
      ...(enableBluetoothController ? { bluetooth: true } : {}),
      ...(enableSerialController ? { serial: true } : {}),
      memoryMiB: resolvedMemoryMiB,
      onOutput: bootOutputForwarder
        ? (chunk) => bootOutputForwarder.push(chunk)
        : undefined,
    });
  } catch (err) {
    audioBridge?.dispose();
    bootOutputForwarder?.close();
    bridge.dispose();
    releaseDiskLock();
    throw err;
  }

  if (enableUsbController && options.onUsbConnection) {
    usbBridge = attachUnkernelUsbBridge(kernel, sdk, options.onUsbConnection);
  }
  if (enableBluetoothController && options.onBluetoothConnection) {
    bluetoothBridge = attachUnkernelBluetoothBridge(
      kernel,
      sdk,
      options.onBluetoothConnection,
    );
  }
  if (enableSerialController && options.onSerialConnection) {
    serialBridge = attachUnkernelSerialBridge(
      kernel,
      options.onSerialConnection,
    );
  }

  const x11Enabled = options.x11Enabled !== false;
  const x11Transport = normalizeX11Transport(options.x11Transport);
  const guestEnv: Record<string, string> = x11Enabled
    ? {
        ...GUEST_DEFAULT_ENV,
        DISPLAY: getX11DisplayForTransport(x11Transport),
        GSK_RENDERER: "cairo",
        GDK_CORE_DEVICE_EVENTS: "1",
        NO_AT_BRIDGE: "1",
      }
    : GUEST_DEFAULT_ENV;

  if (x11Enabled && options.onX11Connection) {
    x11Bridge = attachUnkernelX11Bridge(kernel, options.onX11Connection, {
      port: options.x11Port,
    });
  }

  if (options.waitForReady !== false) {
    const bootReadyTimeoutMs =
      typeof options.bootReadyTimeoutMs === "number" &&
      Number.isFinite(options.bootReadyTimeoutMs) &&
      options.bootReadyTimeoutMs > 0
        ? options.bootReadyTimeoutMs
        : DEFAULT_BOOT_READY_TIMEOUT_MS;
    const readyAbort = new AbortController();
    const readyTimer = setTimeout(() => {
      readyAbort.abort(
        new Error(
          `Timed out waiting for Unkernel guest readiness after ${bootReadyTimeoutMs}ms`,
        ),
      );
    }, bootReadyTimeoutMs);

    try {
      const probe = await kernel.exec("/bin/sh", ["-c", "true"], {
        cwd: WORKSPACE_MOUNT_PATH,
        env: GUEST_DEFAULT_ENV,
        encoding: "utf8",
        signal: readyAbort.signal,
      });

      if (probe.exitCode !== 0) {
        const detail = (probe.stderr || probe.stdout || "").trim();
        throw new Error(
          `Unkernel guest readiness check failed with exit code ${probe.exitCode}${detail ? `: ${detail}` : ""}`,
        );
      }

      const postReadyTasks: Promise<void>[] = [];

      if (x11Enabled) {
        postReadyTasks.push(
          (async () => {
            try {
              const setupCmd = buildX11GuestBootSetupCmd(
                options.x11Port ?? DEFAULT_X11_VSOCK_PORT,
                x11Transport,
              );
              await kernel.exec("/bin/sh", ["-c", setupCmd], {
                cwd: WORKSPACE_MOUNT_PATH,
                env: GUEST_DEFAULT_ENV,
                encoding: "utf8",
                signal: readyAbort.signal,
              });
            } catch (x11Err) {
              console.warn(
                "[WebVM:unkernel] Failed to set up guest X11 helper:",
                x11Err,
              );
            }
          })(),
        );
      }

      if (
        resolvedNet.needsPackagesHttpRepos ||
        resolvedNet.needsAlpineHttpRepos
      ) {
        const rewriteSpec =
          resolvedDistro === "debian"
            ? {
                cmd: DEBIAN_PACKAGES_HTTP_REWRITE_CMD,
                target: "/etc/apt/sources.list",
              }
            : resolvedDistro === "alpine"
              ? {
                  cmd: ALPINE_PACKAGES_HTTP_REWRITE_CMD,
                  target: "/etc/apk/repositories",
                }
              : null;
        if (rewriteSpec) {
          postReadyTasks.push(
            (async () => {
              try {
                const rewrite = await kernel.exec(
                  "/bin/sh",
                  ["-c", rewriteSpec.cmd],
                  {
                    cwd: WORKSPACE_MOUNT_PATH,
                    env: GUEST_DEFAULT_ENV,
                    encoding: "utf8",
                    signal: readyAbort.signal,
                  },
                );
                if (rewrite.exitCode !== 0) {
                  console.warn(
                    `[WebVM:unkernel] Failed to rewrite ${rewriteSpec.target} for fetchRoutes:`,
                    (rewrite.stderr || rewrite.stdout || "").trim(),
                  );
                } else if (
                  resolvedDisk.activeMode === "persistent" &&
                  typeof kernel.sync === "function" &&
                  /(?:^|\n)changed(?:\r?\n|$)/.test(rewrite.stdout || "")
                ) {
                  try {
                    await kernel.sync({ timeout: DATA_DISK_SYNC_TIMEOUT_MS });
                  } catch {
                    /* non-fatal if persistent disk sync fails during boot */
                  }
                }
              } catch (rewriteErr) {
                console.warn(
                  `[WebVM:unkernel] Error configuring ${rewriteSpec.target} for fetchRoutes:`,
                  rewriteErr,
                );
              }
            })(),
          );
        }
      }

      if (postReadyTasks.length > 0) {
        await Promise.all(postReadyTasks);
      }
    } catch (err) {
      await x11Bridge?.dispose().catch(() => {});
      serialBridge?.dispose();
      bluetoothBridge?.dispose();
      usbBridge?.dispose();
      audioBridge?.dispose();
      bridge.dispose();
      try {
        kernel.stop();
      } catch {
        /* ignore stop errors during failed boot cleanup */
      }
      releaseDiskLock();
      throw err instanceof Error ? err : new Error(String(err));
    } finally {
      clearTimeout(readyTimer);
      bootOutputForwarder?.close();
    }
  }

  let destroyed = false;
  let exited = false;
  const activeExecControllers = new Set<AbortController>();
  let activePtyClose: (() => void) | null = null;
  let terminalSuspended = false;
  let resumeWaiters: Array<() => void> = [];

  const setTerminalSuspended = (suspended: boolean) => {
    terminalSuspended = suspended;
    if (!suspended && resumeWaiters.length > 0) {
      const waiters = resumeWaiters;
      resumeWaiters = [];
      for (const resolve of waiters) {
        resolve();
      }
    }
  };

  const waitWhileSuspended = (): Promise<void> => {
    if (!terminalSuspended) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      resumeWaiters.push(resolve);
    });
  };

  const exitedPromise = Promise.resolve(kernel.exited).then(
    (res) => {
      exited = true;
      setTerminalSuspended(false);
      releaseDiskLock();
      options.onExit?.(res);
      return res;
    },
    (err) => {
      exited = true;
      setTerminalSuspended(false);
      releaseDiskLock();
      options.onExit?.(err);
      return err;
    },
  );

  const isReady = () => !destroyed && !exited;

  const execute = async (
    command: string,
    timeoutSec: number,
    externalSignal?: AbortSignal,
    onOutput?: (chunk: string) => void,
  ): Promise<VMResult> => {
    if (!isReady()) {
      return {
        stdout: "",
        stderr: "Unkernel VM is not ready.",
        exitCode: 1,
        timedOut: false,
      };
    }

    const controller = new AbortController();
    activeExecControllers.add(controller);

    let timedOut = false;
    let externallyAborted = false;

    const onExternalAbort = () => {
      externallyAborted = true;
      controller.abort();
    };

    if (externalSignal) {
      if (externalSignal.aborted) {
        activeExecControllers.delete(controller);
        return {
          stdout: "",
          stderr: "Command aborted.",
          exitCode: 1,
          timedOut: false,
        };
      }
      externalSignal.addEventListener("abort", onExternalAbort, { once: true });
    }

    const timeoutMs =
      Number.isFinite(timeoutSec) && timeoutSec > 0
        ? Math.floor(timeoutSec * 1000)
        : 0;
    const timer =
      timeoutMs > 0
        ? setTimeout(() => {
            timedOut = true;
            controller.abort();
          }, timeoutMs)
        : null;

    try {
      if (onOutput) {
        const process = await kernel.spawn("/bin/sh", ["-c", command], {
          cwd: WORKSPACE_MOUNT_PATH,
          env: guestEnv,
          signal: controller.signal,
          pty: false,
        });
        if (!("stdout" in process)) {
          await process.close();
          throw new Error("Unkernel did not provide command output pipes.");
        }
        const abortProcess = () => process.kill("KILL");
        controller.signal.addEventListener("abort", abortProcess);
        if (controller.signal.aborted) {
          abortProcess();
        }
        const collect = async (stream: ReadableStream<Uint8Array>) => {
          const reader = stream.getReader();
          const decoder = new TextDecoder();
          let output = "";
          try {
            for (;;) {
              const { value, done } = await reader.read();
              if (done) break;
              const chunk = decoder.decode(value, { stream: true });
              if (chunk) {
                output = (output + chunk).slice(-65_536);
                onOutput(chunk);
              }
            }
            const last = decoder.decode();
            if (last) {
              output = (output + last).slice(-65_536);
              onOutput(last);
            }
            return output.trimEnd();
          } finally {
            reader.releaseLock();
          }
        };
        try {
          const [stdout, stderr, , end] = await Promise.all([
            collect(process.stdout),
            collect(process.stderr),
            process.stdin.getWriter().close(),
            process.ended,
          ]);
          if (controller.signal.aborted) {
            throw new Error("Command aborted.");
          }
          if (end.type !== "exit" && end.type !== "signal") {
            throw new Error(`Command connection ${end.type}.`);
          }
          return {
            stdout,
            stderr,
            exitCode: end.type === "exit" ? end.code : 128 + end.signal,
            timedOut: false,
          };
        } finally {
          controller.signal.removeEventListener("abort", abortProcess);
          await process.close();
        }
      }
      const res = await kernel.exec("/bin/sh", ["-c", command], {
        cwd: WORKSPACE_MOUNT_PATH,
        env: guestEnv,
        encoding: "utf8",
        signal: controller.signal,
      });

      const exitCode =
        typeof res.exitCode === "number"
          ? res.exitCode
          : typeof res.signal === "number"
            ? 128 + res.signal
            : 1;

      return {
        stdout: (res.stdout || "").trimEnd(),
        stderr: (res.stderr || "").trimEnd(),
        exitCode,
        timedOut: false,
      };
    } catch (err) {
      if (timedOut) {
        return {
          stdout: "",
          stderr: "",
          exitCode: 1,
          timedOut: true,
        };
      }

      if (externallyAborted || controller.signal.aborted) {
        return {
          stdout: "",
          stderr: "Command aborted.",
          exitCode: 1,
          timedOut: false,
        };
      }

      return {
        stdout: "",
        stderr: err instanceof Error ? err.message : String(err),
        exitCode: 1,
        timedOut: false,
      };
    } finally {
      if (timer) {
        clearTimeout(timer);
      }
      externalSignal?.removeEventListener("abort", onExternalAbort);
      activeExecControllers.delete(controller);
    }
  };

  const createTerminalSession = (
    onOutput: (chunk: string) => void,
    onExit?: () => void,
  ): VMTerminalSession => {
    if (!isReady()) {
      throw new Error("Unkernel VM is not ready.");
    }

    let closed = false;
    let exitNotified = false;
    let pty: UnkernelPty | null = null;
    let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
    const pendingWrites: string[] = [];
    let pendingResize: { cols: number; rows: number } | null = null;
    const decoder = new TextDecoder();

    const closeSession = () => {
      if (closed) {
        return;
      }
      closed = true;
      setTerminalSuspended(false);
      if (activePtyClose === closeSession) {
        activePtyClose = null;
      }
      void reader?.cancel().catch(() => {});
      void pty?.close().catch(() => {});
    };

    const notifyProcessExit = () => {
      if (closed || destroyed || exitNotified) {
        return;
      }
      exitNotified = true;
      closeSession();
      onExit?.();
    };

    activePtyClose = closeSession;

    const pump = async (activePty: UnkernelPty) => {
      reader = activePty.output.getReader();
      try {
        while (!closed) {
          if (terminalSuspended) {
            await waitWhileSuspended();
            if (closed) {
              break;
            }
          }

          const { done, value } = await reader.read();
          if (done) {
            const trailing = decoder.decode();
            if (trailing && !closed) {
              if (terminalSuspended) {
                await waitWhileSuspended();
              }
              if (!closed) {
                onOutput(trailing);
              }
            }
            notifyProcessExit();
            break;
          }

          if (value && value.length > 0 && !closed) {
            const text = decoder.decode(value, { stream: true });
            if (text) {
              if (terminalSuspended) {
                await waitWhileSuspended();
              }
              if (!closed) {
                onOutput(text);
              }
            }
          }
        }
      } catch {
        /* ignore reader errors during close/shutdown */
      } finally {
        reader = null;
      }
    };

    const interactiveShell =
      resolvedDistro === "debian" ? "/bin/bash" : "/bin/sh";
    void kernel
      .spawn(interactiveShell, ["-l"], {
        cwd: WORKSPACE_MOUNT_PATH,
        env: { ...guestEnv, TERM: DEFAULT_TERM },
        cols: DEFAULT_PTY_COLS,
        rows: DEFAULT_PTY_ROWS,
        term: DEFAULT_TERM,
      })
      .then((spawned) => {
        if (closed || !isReady()) {
          void spawned.close().catch(() => {});
          return;
        }
        if (!("output" in spawned)) {
          void spawned.close().catch(() => {});
          throw new Error("Unkernel did not provide a terminal PTY.");
        }
        pty = spawned;
        if (pendingResize) {
          spawned.resize(pendingResize.cols, pendingResize.rows);
          pendingResize = null;
        }
        while (pendingWrites.length > 0) {
          const data = pendingWrites.shift()!;
          void spawned.write(data).catch(() => {});
        }
        const pumpPromise = pump(spawned);
        if (spawned.ended) {
          const waitForPumpThenNotify = async () => {
            let timer: ReturnType<typeof setTimeout> | null = null;
            try {
              await Promise.race([
                pumpPromise,
                new Promise<void>((resolve) => {
                  timer = setTimeout(resolve, 25);
                }),
              ]);
            } finally {
              if (timer !== null) {
                clearTimeout(timer);
              }
            }
            notifyProcessExit();
          };
          void Promise.resolve(spawned.ended).then(
            () => waitForPumpThenNotify(),
            () => waitForPumpThenNotify(),
          );
        }
      })
      .catch((err) => {
        console.error("[WebVM:unkernel] Failed to spawn terminal PTY:", err);
        closeSession();
      });

    return {
      close: closeSession,
      send(data: string) {
        if (closed || terminalSuspended || !data) {
          return;
        }
        if (pty) {
          void pty.write(data).catch(() => {});
        } else {
          pendingWrites.push(data);
        }
      },
      resize(cols: number, rows: number) {
        if (
          closed ||
          !Number.isInteger(cols) ||
          !Number.isInteger(rows) ||
          cols <= 0 ||
          rows <= 0
        ) {
          return;
        }
        if (pty) {
          pty.resize(cols, rows);
        } else {
          pendingResize = { cols, rows };
        }
      },
    };
  };

  let destroyPromise: Promise<void> | null = null;
  const destroy = async (): Promise<void> => {
    if (destroyPromise) {
      return destroyPromise;
    }

    destroyPromise = (async () => {
      destroyed = true;
      bootOutputForwarder?.close();
      setTerminalSuspended(false);

      for (const controller of activeExecControllers) {
        controller.abort();
      }
      activeExecControllers.clear();

      activePtyClose?.();
      activePtyClose = null;

      await x11Bridge?.dispose().catch(() => {});
      serialBridge?.dispose();
      bluetoothBridge?.dispose();
      usbBridge?.dispose();
      audioBridge?.dispose();
      bridge.dispose();

      if (
        resolvedDisk.activeMode === "persistent" &&
        !exited &&
        typeof kernel.sync === "function"
      ) {
        try {
          await kernel.sync({ timeout: DATA_DISK_SYNC_TIMEOUT_MS });
        } catch {
          /* ignore sync failures during shutdown */
        }
      }

      let stopError: unknown = null;
      try {
        kernel.stop();
      } catch (err) {
        stopError = err;
      }

      await Promise.race([
        exitedPromise,
        new Promise((resolve) => setTimeout(resolve, DESTROY_EXIT_TIMEOUT_MS)),
      ]);

      releaseDiskLock();

      if (stopError) {
        throw stopError;
      }
    })();

    return destroyPromise;
  };

  const syncDataDisk = async (): Promise<void> => {
    if (
      destroyed ||
      exited ||
      resolvedDisk.activeMode !== "persistent" ||
      typeof kernel.sync !== "function"
    ) {
      return;
    }
    await kernel.sync({ timeout: DATA_DISK_SYNC_TIMEOUT_MS });
  };

  const stageFiles = async (
    files: VMStageFileInput[],
    stageOptions: VMStageFilesOptions = {},
  ): Promise<VMStagedFileResult[]> => {
    if (!isReady()) {
      throw new Error("Unkernel VM is not ready.");
    }
    return bridge.stageFiles(
      files,
      stageOptions,
      async (guestPath: string, bytes: Uint8Array) => {
        const parentDir = guestPath.slice(0, guestPath.lastIndexOf("/")) || "/";
        const escapedDir = `'${parentDir.replace(/'/g, "'\\''")}'`;
        const escapedPath = `'${guestPath.replace(/'/g, "'\\''")}'`;
        const b64 = uint8ToBase64(bytes);
        const cmd = `mkdir -p ${escapedDir} && printf '%s' '${b64}' | base64 -d > ${escapedPath}`;
        const res = await kernel.exec("/bin/sh", ["-c", cmd], {
          cwd: WORKSPACE_MOUNT_PATH,
          env: guestEnv,
          encoding: "utf8",
        });
        if (res.exitCode !== 0) {
          throw new Error(res.stderr || `Failed to stage file to ${guestPath}`);
        }
      },
    );
  };

  return {
    isReady,
    execute,
    getEmulator: () => null,
    getEngine: () => "unkernel",
    getMode: () => "9p",
    getNetworkMode: () => resolvedNet.mode,
    getDiskMode: () => resolvedDisk.activeMode,
    syncDataDisk,
    createTerminalSession,
    syncWorkspaceFromHost: (context) => bridge.syncHostToGuest(context),
    flushWorkspaceToHost: (context) => bridge.syncGuestToHost(context),
    attachWorkspaceAutoSync: (context, onFlushed) =>
      bridge.attachAutoSync(context, onFlushed),
    stageFiles,
    setTerminalSuspended,
    destroy,
  };
}
