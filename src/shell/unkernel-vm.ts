// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 ShadowClaw contributors

import { getGroupDir } from "../storage/get-group-dir.js";
import { resolveUnkernelAssetUrls } from "./unkernel-assets.js";
import type {
  VMExecuteContext,
  VMInstance,
  VMResult,
  VMTerminalSession,
} from "./vm.js";

const DEFAULT_MEMORY_MIB = 128;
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

export interface UnkernelKernelInstance {
  readonly exited: Promise<unknown>;
  readonly distro?: { name?: string };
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
    },
  ): Promise<UnkernelPty>;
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
  MemoryFs: new () => UnkernelMemoryFs;
  wispBackend?: (url: string) => unknown;
  createKernel(opts: {
    kernel: string;
    distro: string | UnkernelBlockDevice;
    mounts?: Record<string, UnkernelMemoryFs>;
    net?: unknown;
    memoryMiB?: number;
    onOutput?: (chunk: Uint8Array) => void;
  }): Promise<UnkernelKernelInstance>;
}

export interface UnkernelAdapterOptions {
  assetBaseUrl?: string | null;
  allowFullInternetAccess?: boolean;
  wispUrl?: string | null;
  memoryMiB?: number;
  metadataCacheWindowMs?: number;
  waitForReady?: boolean;
  bootReadyTimeoutMs?: number;
  onBootOutput?: (chunk: string) => void;
  onExit?: (result: unknown) => void;
  loadSdk?: (url: string) => Promise<UnkernelWebSdk>;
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

/**
 * Enforce ShadowClaw's default-deny Internet Access policy for unkernel.
 * When disabled, returns undefined so the guest boots with no eth0 interface.
 */
export function resolveUnkernelNetOption(options: {
  allowFullInternetAccess: boolean;
  wispUrl?: string | null;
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

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(
      "Unkernel Wisp proxy URL must be a valid ws:// or wss:// URL",
    );
  }

  if (parsed.protocol !== "ws:" && parsed.protocol !== "wss:") {
    throw new Error("Unkernel Wisp proxy URL must use ws:// or wss://");
  }

  if (isPrivateOrLoopbackHost(parsed.hostname)) {
    throw new Error(
      `Unkernel Wisp proxy host "${parsed.hostname}" is blocked (private/loopback address).`,
    );
  }

  return options.sdk.wispBackend(parsed.href);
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

  /**
   * Ensure the 9p mount holds only files from `context.groupId`.
   */
  resetForGroup(groupId: string): void {
    if (this.#activeGroupId !== null && this.#activeGroupId !== groupId) {
      this.#clearMemoryFs();
    }
    this.#activeGroupId = groupId;
  }

  async syncHostToGuest(context: VMExecuteContext): Promise<void> {
    this.resetForGroup(context.groupId);
    const workspaceDir = await getGroupDir(context.db, context.groupId);

    const hostFiles: string[] = [];
    await this.#collectHostFiles(workspaceDir, "", hostFiles);
    const hostSet = new Set(hostFiles);

    const guestFiles: string[] = [];
    this.#collectGuestFiles("/", "", guestFiles);

    let mutatedExistingGuestFile = false;

    // Remove files in MemoryFs that no longer exist in OPFS.
    for (const relPath of guestFiles) {
      if (hostSet.has(relPath)) {
        continue;
      }
      this.memoryFs.rm(toGuestPath(relPath), { force: true });
    }

    // Copy new or modified OPFS files into MemoryFs.
    for (const relPath of hostFiles) {
      let hostBytes: Uint8Array | null = null;
      try {
        hostBytes = await this.#readHostFileBytes(workspaceDir, relPath);
      } catch (err) {
        if (isMissingFileError(err)) {
          continue;
        }
        throw err;
      }
      if (!hostBytes) {
        continue;
      }

      const guestPath = toGuestPath(relPath);
      const existingStat = this.memoryFs.stat(guestPath);
      if (existingStat?.type === "file") {
        const existingBytes = this.memoryFs.readFile(guestPath);
        if (byteArraysEqual(existingBytes, hostBytes)) {
          continue;
        }
        mutatedExistingGuestFile = true;
      }

      this.memoryFs.writeFile(guestPath, hostBytes);
      this.#lastHostMutationAt = Date.now();
    }

    this.#recordObservedFiles(context.groupId, hostFiles);

    if (mutatedExistingGuestFile && this.metadataCacheWindowMs > 0) {
      await new Promise((resolve) =>
        setTimeout(resolve, this.metadataCacheWindowMs),
      );
    }
  }

  async syncGuestToHost(context: VMExecuteContext): Promise<void> {
    if (
      this.#activeGroupId !== null &&
      this.#activeGroupId !== context.groupId
    ) {
      return;
    }
    this.#activeGroupId = context.groupId;

    const workspaceDir = await getGroupDir(context.db, context.groupId);
    const guestFiles: string[] = [];
    this.#collectGuestFiles("/", "", guestFiles);
    const guestSet = new Set(guestFiles);

    const hostFiles: string[] = [];
    await this.#collectHostFiles(workspaceDir, "", hostFiles);

    const observed = this.#observedFilesByGroup.get(context.groupId);

    // Mirror deletions of previously observed files back to OPFS.
    for (const relPath of hostFiles) {
      if (guestSet.has(relPath)) {
        continue;
      }
      if (!observed?.has(relPath)) {
        continue;
      }
      await this.#deleteHostFile(workspaceDir, relPath);
    }

    // Write new or updated guest files to OPFS.
    for (const relPath of guestFiles) {
      const guestBytes = this.memoryFs.readFile(toGuestPath(relPath));
      let hostBytes: Uint8Array | null = null;
      try {
        hostBytes = await this.#readHostFileBytes(workspaceDir, relPath);
      } catch (err) {
        if (!isMissingFileError(err)) {
          throw err;
        }
      }

      if (hostBytes && byteArraysEqual(hostBytes, guestBytes)) {
        continue;
      }

      await this.#writeHostFileBytes(workspaceDir, relPath, guestBytes);
    }

    this.#recordObservedFiles(context.groupId, guestFiles);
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
        this.syncGuestToHost(context)
          .then(() => {
            if (!disposed) {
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
          });
      }, WORKSPACE_AUTO_SYNC_DEBOUNCE_MS);
    };

    const unsub = this.memoryFs.onChange((change) => {
      if (disposed) {
        return;
      }
      const normalized = normalizeWorkspaceRelPath(
        change.path.replace(/^\/+/, ""),
      );
      if (!normalized) {
        return;
      }
      scheduleFlush();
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
    this.#activeGroupId = null;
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

  async #readHostFileBytes(
    workspaceDir: FileSystemDirectoryHandle,
    relPath: string,
  ): Promise<Uint8Array | null> {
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
    const file = await fileHandle.getFile();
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
  const response = await fetchImpl(url);
  if (!response.ok) {
    throw new Error(
      `Failed to fetch distro image from ${url}: HTTP ${response.status}`,
    );
  }

  const buffer = await response.arrayBuffer();
  return createMemoryBlockDevice(new Uint8Array(buffer), url);
}

async function defaultLoadSdk(url: string): Promise<UnkernelWebSdk> {
  return (await import(/* @vite-ignore */ url)) as UnkernelWebSdk;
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

  const urls = resolveUnkernelAssetUrls(options.assetBaseUrl || undefined);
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

  const net = resolveUnkernelNetOption({
    allowFullInternetAccess: Boolean(options.allowFullInternetAccess),
    wispUrl: options.wispUrl,
    sdk,
  });

  const rawDistro = options.loadDistro
    ? await options.loadDistro(urls.distro)
    : await fetchDistroBlockDevice(urls.distro);
  const distro =
    rawDistro instanceof Uint8Array
      ? createMemoryBlockDevice(rawDistro, urls.distro)
      : rawDistro;

  const memoryFs = new sdk.MemoryFs();
  const bridge = new UnkernelWorkspaceBridge(memoryFs, {
    metadataCacheWindowMs: options.metadataCacheWindowMs,
  });
  const bootDecoder = new TextDecoder();

  let kernel: UnkernelKernelInstance;
  try {
    kernel = await sdk.createKernel({
      kernel: urls.kernel,
      distro,
      mounts: { [WORKSPACE_MOUNT_PATH]: memoryFs },
      ...(net !== undefined ? { net } : {}),
      memoryMiB: options.memoryMiB ?? DEFAULT_MEMORY_MIB,
      onOutput: options.onBootOutput
        ? (chunk) => {
            const text = bootDecoder.decode(chunk, { stream: true });
            if (text) {
              options.onBootOutput?.(text);
            }
          }
        : undefined,
    });
  } catch (err) {
    bridge.dispose();
    throw err;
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
    } catch (err) {
      bridge.dispose();
      try {
        kernel.stop();
      } catch {
        /* ignore stop errors during failed boot cleanup */
      }
      throw err instanceof Error ? err : new Error(String(err));
    } finally {
      clearTimeout(readyTimer);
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
      options.onExit?.(res);
      return res;
    },
    (err) => {
      exited = true;
      setTerminalSuspended(false);
      options.onExit?.(err);
      return err;
    },
  );

  const isReady = () => !destroyed && !exited;

  const execute = async (
    command: string,
    timeoutSec: number,
    externalSignal?: AbortSignal,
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
      const res = await kernel.exec("/bin/sh", ["-c", command], {
        cwd: WORKSPACE_MOUNT_PATH,
        env: GUEST_DEFAULT_ENV,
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
  ): VMTerminalSession => {
    if (!isReady()) {
      throw new Error("Unkernel VM is not ready.");
    }

    let closed = false;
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

    void kernel
      .spawn("/bin/sh", ["-l"], {
        cwd: WORKSPACE_MOUNT_PATH,
        env: { ...GUEST_DEFAULT_ENV, TERM: DEFAULT_TERM },
        cols: DEFAULT_PTY_COLS,
        rows: DEFAULT_PTY_ROWS,
        term: DEFAULT_TERM,
      })
      .then((spawned) => {
        if (closed || !isReady()) {
          void spawned.close().catch(() => {});
          return;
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
        void pump(spawned);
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
      setTerminalSuspended(false);

      for (const controller of activeExecControllers) {
        controller.abort();
      }
      activeExecControllers.clear();

      activePtyClose?.();
      activePtyClose = null;

      bridge.dispose();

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

      if (stopError) {
        throw stopError;
      }
    })();

    return destroyPromise;
  };

  return {
    isReady,
    execute,
    getEmulator: () => null,
    getEngine: () => "unkernel",
    getMode: () => "9p",
    createTerminalSession,
    syncWorkspaceFromHost: (context) => bridge.syncHostToGuest(context),
    flushWorkspaceToHost: (context) => bridge.syncGuestToHost(context),
    attachWorkspaceAutoSync: (context, onFlushed) =>
      bridge.attachAutoSync(context, onFlushed),
    setTerminalSuspended,
    destroy,
  };
}
