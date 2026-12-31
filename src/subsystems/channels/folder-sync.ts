/**
 * ShadowClaw — Shared Synced Folder Engine
 *
 * Transport-agnostic & storage-agnostic 3-way manifest sync engine with:
 * - SHA-256 content fingerprinting + `(mtime, size)` fast-path metadata cache
 * - Strict relative path containment (rejects `..`, leading `/`, `.shadowclaw-sync/**`)
 * - Ignore pattern glob filtering (`.git/**`, `.shadowclaw-sync/**`, `*.tmp`)
 * - Lamport-clock tombstones so offline deletes do not resurrect
 * - Connect / Disconnect lifecycle preserving all local files when paused
 * - Chunked blob transfers with SHA-256 verification before atomic commit
 * - Per-file / total quota guards
 * - Conflict resolution (`keep-both`, `lww`, `manual`)
 * - Reactive TC39 `Signal.State<SharedFolderMeta[]>` snapshot for UIs
 */

import { Signal } from "signal-polyfill";
import { base64ToBytes, bytesToBase64 } from "../../utils/base64.js";
import { computeSha256 } from "../../utils/crypto.js";
import { hasPathTraversal } from "../../utils/has-path-traversal.js";
import {
  computeUnifiedLineDiff,
  isLikelyUtf8Text,
  threeWayMergeText,
  type UnifiedDiffResult,
} from "../../utils/text-diff.js";
import type {
  SharedFolderConflict,
  SharedFolderConflictPolicy,
  SharedFolderMeta,
  SharedFolderMode,
} from "../../db/shared-folders.js";
import {
  FOLDER_METHOD,
  type FolderBlobChunkPayload,
  type FolderBlobRequestPayload,
  type FolderDeletePayload,
  type FolderManifestEntry,
  type FolderManifestPayload,
} from "./peer-protocol.js";

export const DEFAULT_FOLDER_CHUNK_SIZE = 15_360;
export const MAX_FOLDER_FILE_BYTES = 100 * 1024 * 1024; // 100 MB
export const MAX_FOLDER_TOTAL_BYTES = 512 * 1024 * 1024; // 512 MB

export interface FolderListedFile {
  path: string;
  size: number;
  mtime: number;
}

export interface FolderStorageAdapter {
  listFiles(
    localPath: string,
    storageGroupId?: string,
  ): Promise<FolderListedFile[]>;
  readFile(
    localPath: string,
    relativePath: string,
    storageGroupId?: string,
  ): Promise<Uint8Array>;
  writeFile(
    localPath: string,
    relativePath: string,
    bytes: Uint8Array,
    storageGroupId?: string,
  ): Promise<void>;
  deleteFile(
    localPath: string,
    relativePath: string,
    storageGroupId?: string,
  ): Promise<void>;
}

export interface FolderSyncTransport {
  readonly myPeerId: string;
  sendFolderMessage(peerId: string, method: string, params: unknown): boolean;
  broadcastToScope(scope: string, method: string, params: unknown): boolean;
}

export interface FolderSyncManagerOptions {
  transport: FolderSyncTransport;
  storage: FolderStorageAdapter;
  initialFolders?: SharedFolderMeta[];
  persistFolder?: (folder: SharedFolderMeta) => Promise<void> | void;
  deleteFolder?: (folderId: string) => Promise<void> | void;
  onFilesChanged?: (folder: SharedFolderMeta) => void;
  chunkSize?: number;
  maxFileBytes?: number;
  maxTotalBytes?: number;
}

export interface ThreeWayDiffResult {
  toPull: FolderManifestEntry[];
  toPush: FolderManifestEntry[];
  toDeleteLocal: string[];
  conflicts: Array<{
    path: string;
    local: FolderManifestEntry;
    remote: FolderManifestEntry;
  }>;
}

export interface ConflictDiffSnapshot {
  path: string;
  conflictCopyPath?: string;
  localSha256: string;
  remoteSha256: string;
  localBytes?: number;
  remoteBytes?: number;
  status: "ready" | "binary" | "unavailable";
  diff?: UnifiedDiffResult;
}

const utf8TextDecoder = new TextDecoder("utf-8", { fatal: true });
const utf8TextEncoder = new TextEncoder();

interface InboundChunkBuffer {
  folderId: string;
  path: string;
  sha256: string;
  size: number;
  totalChunks: number;
  rev: number;
  mtime: number;
  chunks: Map<number, Uint8Array>;
  fromPeerId: string;
}

export function isSafeSharedRelativePath(relPath: string): boolean {
  if (!relPath || typeof relPath !== "string") {
    return false;
  }
  if (
    relPath.startsWith("/") ||
    relPath.startsWith("\\") ||
    relPath.includes("\0") ||
    relPath.includes("\\")
  ) {
    return false;
  }
  if (hasPathTraversal(relPath)) {
    return false;
  }
  const segments = relPath.split("/");
  if (segments.some((s) => !s || s === "." || s === "..")) {
    return false;
  }
  if (segments[0] === ".shadowclaw-sync") {
    return false;
  }
  return true;
}

function globToRegExp(pattern: string): RegExp {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*/g, "\0DOUBLE_STAR\0")
    .replace(/\*/g, "[^/]*")
    .replace(/\0DOUBLE_STAR\0/g, ".*")
    .replace(/\?/g, "[^/]");
  return new RegExp(`^${escaped}$`);
}

export function shouldIgnorePath(
  relPath: string,
  ignorePatterns: readonly string[],
): boolean {
  const basename = relPath.split("/").pop() || relPath;
  for (const pattern of ignorePatterns) {
    const clean = (pattern || "").trim();
    if (!clean) {
      continue;
    }
    const re = globToRegExp(clean);
    if (re.test(relPath) || (!clean.includes("/") && re.test(basename))) {
      return true;
    }
  }
  return false;
}

function buildConflictCopyPath(
  relPath: string,
  peerId: string,
  ts = Date.now(),
): string {
  const peerShort = peerId.replace(/[^A-Za-z0-9]/g, "").slice(0, 6) || "peer";
  const lastSlash = relPath.lastIndexOf("/");
  const dir = lastSlash >= 0 ? relPath.slice(0, lastSlash + 1) : "";
  const fileName = lastSlash >= 0 ? relPath.slice(lastSlash + 1) : relPath;
  const dot = fileName.lastIndexOf(".");
  if (dot > 0) {
    const stem = fileName.slice(0, dot);
    const ext = fileName.slice(dot);
    return `${dir}${stem}.conflict-${peerShort}-${ts}${ext}`;
  }
  return `${dir}${fileName}.conflict-${peerShort}-${ts}`;
}

export function computeThreeWayDiff(
  base: Record<string, FolderManifestEntry>,
  local: Record<string, FolderManifestEntry>,
  remote: Record<string, FolderManifestEntry>,
): ThreeWayDiffResult {
  const allPaths = new Set([
    ...Object.keys(base),
    ...Object.keys(local),
    ...Object.keys(remote),
  ]);

  const toPull: FolderManifestEntry[] = [];
  const toPush: FolderManifestEntry[] = [];
  const toDeleteLocal: string[] = [];
  const conflicts: ThreeWayDiffResult["conflicts"] = [];

  for (const p of Array.from(allPaths).sort()) {
    const b = base[p];
    const l = local[p];
    const r = remote[p];

    const localChanged =
      (b?.sha256 ?? null) !== (l?.sha256 ?? null) ||
      Boolean(b?.deleted) !== Boolean(l?.deleted);
    const remoteChanged =
      (b?.sha256 ?? null) !== (r?.sha256 ?? null) ||
      Boolean(b?.deleted) !== Boolean(r?.deleted);

    if (l && r && !l.deleted && !r.deleted && l.sha256 === r.sha256) {
      continue;
    }

    if (r?.deleted && !localChanged && l && !l.deleted) {
      toDeleteLocal.push(p);
      continue;
    }

    if (l?.deleted && !remoteChanged && r && !r.deleted) {
      toPush.push(l);
      continue;
    }

    if (remoteChanged && !localChanged) {
      if (r && !r.deleted) {
        toPull.push(r);
      } else if (r?.deleted && l && !l.deleted) {
        toDeleteLocal.push(p);
      }
      continue;
    }

    if (localChanged && !remoteChanged) {
      if (l) {
        toPush.push(l);
      }
      continue;
    }

    if (localChanged && remoteChanged) {
      if (l && r) {
        conflicts.push({ path: p, local: l, remote: r });
      } else if (r && !r.deleted) {
        toPull.push(r);
      } else if (l) {
        toPush.push(l);
      }
    }
  }

  return { toPull, toPush, toDeleteLocal, conflicts };
}

async function resolveDir(
  root: FileSystemDirectoryHandle,
  segments: string[],
  create: boolean,
): Promise<FileSystemDirectoryHandle> {
  let current = root;
  for (const seg of segments) {
    current = await current.getDirectoryHandle(seg, { create });
  }
  return current;
}

/**
 * Storage adapter layered over the standard Web File System Access API
 * (`OPFS`, `showDirectoryPicker`, `MemoryDirectoryHandle`, and `NodeFsDirectoryHandle`).
 */
export function createDirectoryHandleStorageAdapter(
  rootHandle: FileSystemDirectoryHandle,
): FolderStorageAdapter {
  return {
    async listFiles(localPath: string): Promise<FolderListedFile[]> {
      const segments = localPath.split("/").filter(Boolean);
      let baseDir: FileSystemDirectoryHandle;
      try {
        baseDir = await resolveDir(rootHandle, segments, false);
      } catch {
        return [];
      }

      const out: FolderListedFile[] = [];
      const walk = async (dir: FileSystemDirectoryHandle, prefix: string) => {
        for await (const [name, handle] of (dir as any).entries()) {
          const rel = prefix ? `${prefix}/${name}` : name;
          if (handle.kind === "directory") {
            await walk(handle as FileSystemDirectoryHandle, rel);
          } else {
            const file = await (handle as FileSystemFileHandle).getFile();
            out.push({
              path: rel,
              size: file.size,
              mtime: file.lastModified || 0,
            });
          }
        }
      };

      await walk(baseDir, "");
      return out;
    },

    async readFile(
      localPath: string,
      relativePath: string,
    ): Promise<Uint8Array> {
      const parts = [
        ...localPath.split("/").filter(Boolean),
        ...relativePath.split("/").filter(Boolean),
      ];
      const fileName = parts.pop()!;
      const dir = await resolveDir(rootHandle, parts, false);
      const fh = await dir.getFileHandle(fileName, { create: false });
      const file = await fh.getFile();
      return new Uint8Array(await file.arrayBuffer());
    },

    async writeFile(
      localPath: string,
      relativePath: string,
      bytes: Uint8Array,
    ): Promise<void> {
      const parts = [
        ...localPath.split("/").filter(Boolean),
        ...relativePath.split("/").filter(Boolean),
      ];
      const fileName = parts.pop()!;
      const dir = await resolveDir(rootHandle, parts, true);
      const fh = await dir.getFileHandle(fileName, { create: true });
      const writable = await fh.createWritable();
      await writable.write(bytes as unknown as BufferSource);
      await writable.close();
    },

    async deleteFile(localPath: string, relativePath: string): Promise<void> {
      const parts = [
        ...localPath.split("/").filter(Boolean),
        ...relativePath.split("/").filter(Boolean),
      ];
      const fileName = parts.pop()!;
      const dir = await resolveDir(rootHandle, parts, false);
      await dir.removeEntry(fileName);
    },
  };
}

export class FolderSyncManager {
  readonly foldersSignal = new Signal.State<SharedFolderMeta[]>([]);

  private readonly _transport: FolderSyncTransport;
  private readonly _storage: FolderStorageAdapter;
  private readonly _persistFolder?: (
    folder: SharedFolderMeta,
  ) => Promise<void> | void;
  private readonly _deleteFolder?: (folderId: string) => Promise<void> | void;
  private readonly _onFilesChanged?: (folder: SharedFolderMeta) => void;
  private readonly _chunkSize: number;
  private _maxFileBytes: number;
  private _maxTotalBytes: number;

  private readonly _folders = new Map<string, SharedFolderMeta>();
  /** Base snapshot from last completed sync keyed by folderId -> path -> entry */
  private readonly _baseSnapshots = new Map<
    string,
    Record<string, FolderManifestEntry>
  >();
  /** `(mtime, size)` fast-path hash cache keyed by folderId -> path -> entry */
  private readonly _hashCache = new Map<
    string,
    Record<string, FolderManifestEntry>
  >();
  /** Pending remote entries awaiting conflict resolution or blob write */
  private readonly _pendingRemoteMeta = new Map<string, FolderManifestEntry>();
  /** Inbound chunked blob assemblies keyed by `${folderId}:${sha256}:${path}` */
  private readonly _inboundChunks = new Map<string, InboundChunkBuffer>();
  /** Debounced local change sync timers keyed by folderId */
  private readonly _localSyncTimers = new Map<
    string,
    ReturnType<typeof setTimeout>
  >();
  /** Last cleanly-synced UTF-8 text per folderId/path for 3-way auto-merge */
  private readonly _baseTextCache = new Map<string, Map<string, string>>();

  constructor(options: FolderSyncManagerOptions) {
    this._transport = options.transport;
    this._storage = options.storage;
    this._persistFolder = options.persistFolder;
    this._deleteFolder = options.deleteFolder;
    this._onFilesChanged = options.onFilesChanged;
    this._chunkSize = Math.max(
      1_024,
      Math.min(65_536, options.chunkSize ?? DEFAULT_FOLDER_CHUNK_SIZE),
    );
    this._maxFileBytes = options.maxFileBytes ?? MAX_FOLDER_FILE_BYTES;
    this._maxTotalBytes = options.maxTotalBytes ?? MAX_FOLDER_TOTAL_BYTES;

    for (const folder of options.initialFolders ?? []) {
      this._folders.set(folder.folderId, {
        ...folder,
        conflicts: [...(folder.conflicts ?? [])],
        peers: [...(folder.peers ?? [])],
      });
      this._hydrateBaseSnapshot(folder);
    }
    this._emitFolders();
  }

  private _hydrateBaseSnapshot(folder: SharedFolderMeta): void {
    if (folder.baseSnapshot && typeof folder.baseSnapshot === "object") {
      this._baseSnapshots.set(folder.folderId, { ...folder.baseSnapshot });
    }
  }

  private _cacheBaseText(
    folderId: string,
    relPath: string,
    bytes: Uint8Array,
  ): void {
    if (!isLikelyUtf8Text(bytes)) {
      return;
    }
    try {
      const text = utf8TextDecoder.decode(bytes);
      let folderCache = this._baseTextCache.get(folderId);
      if (!folderCache) {
        folderCache = new Map();
        this._baseTextCache.set(folderId, folderCache);
      }
      folderCache.set(relPath, text);
    } catch {
      // ignore non-UTF8 content
    }
  }

  async setConflictPolicy(
    folderId: string,
    policy: SharedFolderConflictPolicy,
  ): Promise<SharedFolderMeta | null> {
    const folder = this._folders.get(folderId);
    if (!folder) {
      return null;
    }
    folder.conflictPolicy = policy;
    await this._saveFolder(folder);
    return folder;
  }

  async getConflictDiff(
    folderId: string,
    relPath: string,
  ): Promise<ConflictDiffSnapshot | null> {
    const folder = this._folders.get(folderId);
    if (!folder) {
      return null;
    }
    const conflict = folder.conflicts.find((c) => c.path === relPath);
    if (!conflict) {
      return null;
    }

    let localBytes: Uint8Array | null = null;
    let remoteBytes: Uint8Array | null = null;

    try {
      localBytes = await this._storage.readFile(
        folder.localPath,
        relPath,
        folder.storageGroupId,
      );
    } catch {
      localBytes = null;
    }

    if (conflict.conflictCopyPath) {
      try {
        remoteBytes = await this._storage.readFile(
          folder.localPath,
          conflict.conflictCopyPath,
          folder.storageGroupId,
        );
      } catch {
        remoteBytes = null;
      }
    }

    const baseSnapshot: ConflictDiffSnapshot = {
      path: relPath,
      conflictCopyPath: conflict.conflictCopyPath,
      localSha256: conflict.localSha256,
      remoteSha256: conflict.remoteSha256,
      ...(localBytes ? { localBytes: localBytes.byteLength } : {}),
      ...(remoteBytes ? { remoteBytes: remoteBytes.byteLength } : {}),
      status: "unavailable",
    };

    if (!localBytes || !remoteBytes) {
      return baseSnapshot;
    }
    if (!isLikelyUtf8Text(localBytes) || !isLikelyUtf8Text(remoteBytes)) {
      return { ...baseSnapshot, status: "binary" };
    }

    const localText = utf8TextDecoder.decode(localBytes);
    const remoteText = utf8TextDecoder.decode(remoteBytes);
    return {
      ...baseSnapshot,
      status: "ready",
      diff: computeUnifiedLineDiff(localText, remoteText),
    };
  }

  private _emitFolders(): void {
    this.foldersSignal.set(
      Array.from(this._folders.values()).map((f) => ({
        ...f,
        conflicts: [...f.conflicts],
        peers: [...f.peers],
      })),
    );
  }

  private async _saveFolder(folder: SharedFolderMeta): Promise<void> {
    folder.updatedAt = Date.now();
    this._folders.set(folder.folderId, folder);
    this._emitFolders();
    await this._persistFolder?.(folder);
  }

  getFolder(folderId: string): SharedFolderMeta | null {
    return this._folders.get(folderId) ?? null;
  }

  registerFolder(folder: SharedFolderMeta): void {
    this._folders.set(folder.folderId, {
      ...folder,
      conflicts: [...(folder.conflicts ?? [])],
      peers: [...(folder.peers ?? [])],
    });
    if (folder.baseSnapshot && typeof folder.baseSnapshot === "object") {
      this._hydrateBaseSnapshot(folder);
    }
    this._emitFolders();
  }

  loadFolders(folders: SharedFolderMeta[]): void {
    this._folders.clear();
    for (const folder of folders) {
      this._folders.set(folder.folderId, {
        ...folder,
        conflicts: [...(folder.conflicts ?? [])],
        peers: [...(folder.peers ?? [])],
      });
      this._hydrateBaseSnapshot(folder);
    }
    this._emitFolders();
  }

  notifyLocalChange(
    storageGroupId: string,
    filePath?: string,
    debounceMs = 250,
  ): void {
    const cleanPath = (filePath || "").replace(/^\/+|\/+$/g, "");
    for (const folder of this._folders.values()) {
      if (!folder.connected) {
        continue;
      }
      if ((folder.storageGroupId || "default") !== storageGroupId) {
        continue;
      }
      if (
        cleanPath &&
        cleanPath !== folder.localPath &&
        !cleanPath.startsWith(`${folder.localPath}/`)
      ) {
        continue;
      }
      const existing = this._localSyncTimers.get(folder.folderId);
      if (existing) {
        clearTimeout(existing);
      }
      const timer = setTimeout(() => {
        this._localSyncTimers.delete(folder.folderId);
        void this.syncFolder(folder.folderId);
      }, debounceMs);
      this._localSyncTimers.set(folder.folderId, timer);
    }
  }

  private _upsertPeer(
    folder: SharedFolderMeta,
    peerId: string,
    mode?: SharedFolderMode,
    lastManifestHash?: string,
  ): void {
    if (!peerId || peerId === this._transport.myPeerId) {
      return;
    }
    const now = Date.now();
    const existing = folder.peers.find((p) => p.peerId === peerId);
    if (existing) {
      existing.lastSeenAt = now;
      if (mode) {
        existing.mode = mode;
      }
      if (lastManifestHash) {
        existing.lastManifestHash = lastManifestHash;
      }
    } else {
      folder.peers.push({
        peerId,
        mode: mode ?? folder.mode,
        lastSeenAt: now,
        ...(lastManifestHash ? { lastManifestHash } : {}),
      });
    }
  }

  async handlePeerConnected(peerId: string): Promise<void> {
    if (!peerId || peerId === this._transport.myPeerId) {
      return;
    }
    for (const folder of this._folders.values()) {
      if (!folder.connected) {
        continue;
      }
      const matchesPeer =
        folder.scope === `peer:${peerId}` ||
        folder.peers.some((p) => p.peerId === peerId);
      if (!matchesPeer) {
        continue;
      }

      this._transport.sendFolderMessage(peerId, FOLDER_METHOD.CONNECT, {
        folderId: folder.folderId,
        peerId: this._transport.myPeerId,
        mode: folder.mode,
      });

      try {
        const { manifestHash, entries } = await this.buildManifest(
          folder.folderId,
        );
        folder.lastManifestHash = manifestHash;
        const payload: FolderManifestPayload = {
          folderId: folder.folderId,
          manifestHash,
          entries: Object.values(entries),
        };
        this._transport.sendFolderMessage(
          peerId,
          FOLDER_METHOD.MANIFEST,
          payload,
        );
      } catch {
        // Keep connection alive even if manifest read fails
      }
    }
  }

  async connect(folderId: string): Promise<SharedFolderMeta | null> {
    const folder = this._folders.get(folderId);
    if (!folder) {
      return null;
    }
    folder.connected = true;
    folder.syncState = folder.conflicts.length > 0 ? "conflict" : "idle";
    await this._saveFolder(folder);
    this._transport.broadcastToScope(folder.scope, FOLDER_METHOD.CONNECT, {
      folderId: folder.folderId,
      peerId: this._transport.myPeerId,
      mode: folder.mode,
    });
    return folder;
  }

  async disconnect(folderId: string): Promise<SharedFolderMeta | null> {
    const folder = this._folders.get(folderId);
    if (!folder) {
      return null;
    }
    const timer = this._localSyncTimers.get(folderId);
    if (timer) {
      clearTimeout(timer);
      this._localSyncTimers.delete(folderId);
    }
    folder.connected = false;
    folder.syncState = "disconnected";
    await this._saveFolder(folder);
    this._transport.broadcastToScope(folder.scope, FOLDER_METHOD.DISCONNECT, {
      folderId: folder.folderId,
      peerId: this._transport.myPeerId,
    });
    return folder;
  }

  async unshare(folderId: string): Promise<boolean> {
    const folder = this._folders.get(folderId);
    if (!folder) {
      return false;
    }
    const timer = this._localSyncTimers.get(folderId);
    if (timer) {
      clearTimeout(timer);
      this._localSyncTimers.delete(folderId);
    }
    if (folder.connected) {
      this._transport.broadcastToScope(folder.scope, FOLDER_METHOD.DISCONNECT, {
        folderId: folder.folderId,
        peerId: this._transport.myPeerId,
      });
    }
    this._folders.delete(folderId);
    this._baseSnapshots.delete(folderId);
    this._hashCache.delete(folderId);
    this._baseTextCache.delete(folderId);
    const prefix = `${folderId}:`;
    for (const key of this._pendingRemoteMeta.keys()) {
      if (key.startsWith(prefix)) {
        this._pendingRemoteMeta.delete(key);
      }
    }
    for (const key of this._inboundChunks.keys()) {
      if (key.startsWith(prefix)) {
        this._inboundChunks.delete(key);
      }
    }
    this._emitFolders();
    await this._deleteFolder?.(folderId);
    return true;
  }

  async buildManifest(folderId: string): Promise<{
    manifestHash: string;
    entries: Record<string, FolderManifestEntry>;
  }> {
    const folder = this._folders.get(folderId);
    if (!folder) {
      throw new Error(`Unknown shared folder: ${folderId}`);
    }

    const listed = await this._storage.listFiles(
      folder.localPath,
      folder.storageGroupId,
    );
    const cache = this._hashCache.get(folderId) ?? {};
    const prevBase = this._baseSnapshots.get(folderId) ?? {};
    const entries: Record<string, FolderManifestEntry> = {};

    let totalFiles = 0;
    let totalBytes = 0;

    for (const item of listed) {
      if (
        !isSafeSharedRelativePath(item.path) ||
        shouldIgnorePath(item.path, folder.ignorePatterns)
      ) {
        continue;
      }
      totalFiles += 1;
      totalBytes += item.size;

      const cached = cache[item.path];
      if (cached && cached.mtime === item.mtime && cached.size === item.size) {
        entries[item.path] = cached;
        continue;
      }

      const bytes = await this._storage.readFile(
        folder.localPath,
        item.path,
        folder.storageGroupId,
      );
      const sha256 = await computeSha256(bytes);
      const prevRev = prevBase[item.path]?.rev ?? 0;
      const entry: FolderManifestEntry = {
        path: item.path,
        sha256,
        size: bytes.byteLength,
        mtime: item.mtime,
        rev:
          prevBase[item.path]?.sha256 === sha256
            ? prevRev
            : Math.max(prevRev + 1, (cached?.rev ?? 0) + 1),
      };
      cache[item.path] = entry;
      entries[item.path] = entry;
    }

    // Preserve tombstones from base snapshot for deleted files
    for (const [p, baseEntry] of Object.entries(prevBase)) {
      if (!entries[p] && !baseEntry.deleted) {
        entries[p] = {
          path: p,
          sha256: "",
          size: 0,
          mtime: Date.now(),
          rev: baseEntry.rev + 1,
          deleted: true,
        };
      } else if (!entries[p] && baseEntry.deleted) {
        entries[p] = baseEntry;
      }
    }

    this._hashCache.set(folderId, cache);
    folder.totalFiles = totalFiles;
    folder.totalBytes = totalBytes;

    const sortedSummary = Object.keys(entries)
      .sort()
      .map((p) => {
        const e = entries[p];
        return `${e.path}:${e.sha256}:${e.rev}:${e.deleted ? "D" : "F"}`;
      })
      .join("|");
    const manifestHash = await computeSha256(sortedSummary);
    return { manifestHash, entries };
  }

  async syncFolder(folderId: string): Promise<boolean> {
    const folder = this._folders.get(folderId);
    if (!folder || !folder.connected) {
      return false;
    }

    folder.syncState = "syncing";
    await this._saveFolder(folder);

    const { manifestHash, entries } = await this.buildManifest(folderId);
    folder.lastManifestHash = manifestHash;
    const payload: FolderManifestPayload = {
      folderId,
      manifestHash,
      entries: Object.values(entries),
    };
    let sent = this._transport.broadcastToScope(
      folder.scope,
      FOLDER_METHOD.MANIFEST,
      payload,
    );
    if (!sent && folder.peers.length > 0) {
      for (const peer of folder.peers) {
        if (
          this._transport.sendFolderMessage(
            peer.peerId,
            FOLDER_METHOD.MANIFEST,
            payload,
          )
        ) {
          sent = true;
        }
      }
    }
    if (!sent) {
      folder.syncState = folder.conflicts.length > 0 ? "conflict" : "idle";
      await this._saveFolder(folder);
    }
    return true;
  }

  async resolveConflict(
    folderId: string,
    relPath: string,
    resolution: "keep-local" | "keep-remote" | "keep-both",
  ): Promise<boolean> {
    const folder = this._folders.get(folderId);
    if (!folder) {
      return false;
    }
    const idx = folder.conflicts.findIndex((c) => c.path === relPath);
    if (idx >= 0) {
      const conflict = folder.conflicts[idx];
      folder.conflicts.splice(idx, 1);

      if (resolution === "keep-local") {
        if (conflict.conflictCopyPath) {
          await this._storage
            .deleteFile(
              folder.localPath,
              conflict.conflictCopyPath,
              folder.storageGroupId,
            )
            .catch(() => undefined);
          const cache = this._hashCache.get(folderId);
          if (cache) {
            delete cache[conflict.conflictCopyPath];
          }
        }
        const { entries } = await this.buildManifest(folderId);
        const localEntry = entries[relPath];
        if (localEntry && !localEntry.deleted) {
          const nextEntry: FolderManifestEntry = {
            ...localEntry,
            rev: localEntry.rev + 1,
            mtime: Date.now(),
          };
          const base = this._baseSnapshots.get(folderId) ?? {};
          base[relPath] = nextEntry;
          this._baseSnapshots.set(folderId, base);
          folder.baseSnapshot = { ...base };
          const cache = this._hashCache.get(folderId) ?? {};
          cache[relPath] = nextEntry;
          this._hashCache.set(folderId, cache);
          try {
            const localBytes = await this._storage.readFile(
              folder.localPath,
              relPath,
              folder.storageGroupId,
            );
            this._cacheBaseText(folderId, relPath, localBytes);
          } catch {
            // ignore read errors
          }
          await this._sendFileChunks(
            folder,
            conflict.remotePeerId,
            relPath,
            nextEntry,
          );
        }
        this._onFilesChanged?.(folder);
      } else if (resolution === "keep-remote") {
        let appliedFromCopy = false;
        if (conflict.conflictCopyPath) {
          try {
            const remoteBytes = await this._storage.readFile(
              folder.localPath,
              conflict.conflictCopyPath,
              folder.storageGroupId,
            );
            await this._storage.writeFile(
              folder.localPath,
              relPath,
              remoteBytes,
              folder.storageGroupId,
            );
            await this._storage
              .deleteFile(
                folder.localPath,
                conflict.conflictCopyPath,
                folder.storageGroupId,
              )
              .catch(() => undefined);
            const remoteSha = await computeSha256(remoteBytes);
            const prevRev =
              this._baseSnapshots.get(folderId)?.[relPath]?.rev ?? 0;
            const nextEntry: FolderManifestEntry = {
              path: relPath,
              sha256: remoteSha,
              size: remoteBytes.byteLength,
              mtime: Date.now(),
              rev: prevRev + 1,
            };
            const cache = this._hashCache.get(folderId) ?? {};
            delete cache[conflict.conflictCopyPath];
            cache[relPath] = nextEntry;
            this._hashCache.set(folderId, cache);
            const base = this._baseSnapshots.get(folderId) ?? {};
            base[relPath] = nextEntry;
            this._baseSnapshots.set(folderId, base);
            folder.baseSnapshot = { ...base };
            this._cacheBaseText(folderId, relPath, remoteBytes);
            try {
              await this.buildManifest(folderId);
            } catch {
              // ignore walk failure
            }
            this._onFilesChanged?.(folder);
            appliedFromCopy = true;
          } catch {
            appliedFromCopy = false;
          }
        }
        if (!appliedFromCopy) {
          this._transport.sendFolderMessage(
            conflict.remotePeerId,
            FOLDER_METHOD.BLOB_REQUEST,
            {
              folderId,
              path: relPath,
              sha256: conflict.remoteSha256,
              chunkSize: this._chunkSize,
            } satisfies FolderBlobRequestPayload,
          );
        }
      }
    }
    folder.syncState = folder.conflicts.length > 0 ? "conflict" : "idle";
    await this._saveFolder(folder);
    return true;
  }

  async handleNotification(
    fromPeerId: string,
    method: string,
    rawParams: unknown,
  ): Promise<void> {
    if (!rawParams || typeof rawParams !== "object") {
      return;
    }
    const params = rawParams as Record<string, any>;
    const folderId = typeof params.folderId === "string" ? params.folderId : "";
    const folder = this._folders.get(folderId);
    if (!folder || !folder.connected) {
      return;
    }

    switch (method) {
      case FOLDER_METHOD.CONNECT: {
        const mode: SharedFolderMode =
          params.mode === "read-only" ? "read-only" : "read-write";
        const prevHash = folder.peers.find(
          (p) => p.peerId === fromPeerId,
        )?.lastManifestHash;
        this._upsertPeer(folder, fromPeerId, mode);
        await this._saveFolder(folder);
        if (!prevHash) {
          const { manifestHash, entries } = await this.buildManifest(
            folder.folderId,
          );
          folder.lastManifestHash = manifestHash;
          this._transport.sendFolderMessage(
            fromPeerId,
            FOLDER_METHOD.MANIFEST,
            {
              folderId: folder.folderId,
              manifestHash,
              entries: Object.values(entries),
            } satisfies FolderManifestPayload,
          );
        }
        break;
      }
      case FOLDER_METHOD.DISCONNECT:
        this._upsertPeer(folder, fromPeerId);
        await this._saveFolder(folder);
        break;
      case FOLDER_METHOD.MANIFEST:
        await this._handleManifest(
          folder,
          fromPeerId,
          params as FolderManifestPayload,
        );
        break;
      case FOLDER_METHOD.BLOB_REQUEST:
        await this._handleBlobRequest(
          folder,
          fromPeerId,
          params as FolderBlobRequestPayload,
        );
        break;
      case FOLDER_METHOD.BLOB_CHUNK:
        await this._handleBlobChunk(
          folder,
          fromPeerId,
          params as FolderBlobChunkPayload,
        );
        break;
      case FOLDER_METHOD.DELETE:
        await this._handleDelete(
          folder,
          fromPeerId,
          params as FolderDeletePayload,
        );
        break;
      case FOLDER_METHOD.ACK: {
        if (
          params.ok === true &&
          typeof params.path === "string" &&
          typeof params.sha256 === "string" &&
          isSafeSharedRelativePath(params.path)
        ) {
          const cache = this._hashCache.get(folder.folderId);
          const cached = cache?.[params.path];
          if (cached && cached.sha256 === params.sha256) {
            const base = this._baseSnapshots.get(folder.folderId) ?? {};
            base[params.path] = cached;
            this._baseSnapshots.set(folder.folderId, base);
            folder.baseSnapshot = { ...base };
            try {
              const localBytes = await this._storage.readFile(
                folder.localPath,
                params.path,
                folder.storageGroupId,
              );
              this._cacheBaseText(folder.folderId, params.path, localBytes);
            } catch {
              // ignore read errors
            }
            folder.lastSyncAt = Date.now();
            folder.syncState =
              folder.conflicts.length > 0 ? "conflict" : "idle";
            await this._saveFolder(folder);
          }
        }
        break;
      }
      default:
        break;
    }
  }

  private async _handleManifest(
    folder: SharedFolderMeta,
    fromPeerId: string,
    remotePayload: FolderManifestPayload,
  ): Promise<void> {
    this._upsertPeer(folder, fromPeerId, undefined, remotePayload.manifestHash);
    const remoteMap: Record<string, FolderManifestEntry> = {};
    for (const entry of remotePayload.entries ?? []) {
      if (
        !isSafeSharedRelativePath(entry.path) ||
        shouldIgnorePath(entry.path, folder.ignorePatterns)
      ) {
        continue;
      }
      remoteMap[entry.path] = entry;
    }

    const base = this._baseSnapshots.get(folder.folderId) ?? {};
    const { entries: localMap } = await this.buildManifest(folder.folderId);
    const diff = computeThreeWayDiff(base, localMap, remoteMap);

    // Pull missing/updated remote blobs
    for (const entry of diff.toPull) {
      if (entry.size > this._maxFileBytes) {
        folder.lastError = `Skipped ${entry.path}: exceeds max file size`;
        continue;
      }
      this._pendingRemoteMeta.set(`${folder.folderId}:${entry.path}`, entry);
      this._transport.sendFolderMessage(
        fromPeerId,
        FOLDER_METHOD.BLOB_REQUEST,
        {
          folderId: folder.folderId,
          path: entry.path,
          sha256: entry.sha256,
          chunkSize: this._chunkSize,
        } satisfies FolderBlobRequestPayload,
      );
    }

    // Apply remote deletions for unchanged local files
    for (const delPath of diff.toDeleteLocal) {
      if (!isSafeSharedRelativePath(delPath)) {
        continue;
      }
      try {
        await this._storage.deleteFile(
          folder.localPath,
          delPath,
          folder.storageGroupId,
        );
      } catch {
        // file may already be gone
      }
      if (remoteMap[delPath]) {
        base[delPath] = remoteMap[delPath];
      }
    }

    // Push local updates
    for (const entry of diff.toPush) {
      if (entry.deleted) {
        this._transport.sendFolderMessage(fromPeerId, FOLDER_METHOD.DELETE, {
          folderId: folder.folderId,
          path: entry.path,
          rev: entry.rev,
          mtime: entry.mtime,
        } satisfies FolderDeletePayload);
      } else {
        await this._sendFileChunks(folder, fromPeerId, entry.path, entry);
      }
    }

    // Handle concurrent conflicts
    for (const c of diff.conflicts) {
      if (folder.conflictPolicy === "lww") {
        const remoteWins =
          c.remote.rev > c.local.rev ||
          (c.remote.rev === c.local.rev && c.remote.mtime > c.local.mtime);
        if (remoteWins && !c.remote.deleted) {
          this._pendingRemoteMeta.set(`${folder.folderId}:${c.path}`, c.remote);
          this._transport.sendFolderMessage(
            fromPeerId,
            FOLDER_METHOD.BLOB_REQUEST,
            {
              folderId: folder.folderId,
              path: c.path,
              sha256: c.remote.sha256,
              chunkSize: this._chunkSize,
            } satisfies FolderBlobRequestPayload,
          );
        } else if (!remoteWins && !c.local.deleted) {
          await this._sendFileChunks(folder, fromPeerId, c.path, c.local);
        }
        continue;
      }

      const conflictEntry: SharedFolderConflict = {
        path: c.path,
        localSha256: c.local.sha256,
        remoteSha256: c.remote.sha256,
        remotePeerId: fromPeerId,
        detectedAt: Date.now(),
      };

      if (
        (folder.conflictPolicy === "keep-both" ||
          folder.conflictPolicy === "auto-merge") &&
        !c.remote.deleted
      ) {
        const copyPath = buildConflictCopyPath(c.path, fromPeerId);
        conflictEntry.conflictCopyPath = copyPath;
        this._pendingRemoteMeta.set(`${folder.folderId}:${copyPath}`, {
          ...c.remote,
          path: copyPath,
        });
        this._transport.sendFolderMessage(
          fromPeerId,
          FOLDER_METHOD.BLOB_REQUEST,
          {
            folderId: folder.folderId,
            path: c.path,
            sha256: c.remote.sha256,
            chunkSize: this._chunkSize,
          } satisfies FolderBlobRequestPayload,
        );
      }

      const existingIdx = folder.conflicts.findIndex((x) => x.path === c.path);
      if (existingIdx >= 0) {
        folder.conflicts[existingIdx] = conflictEntry;
      } else {
        folder.conflicts.push(conflictEntry);
      }
    }

    // Record base snapshot for matched entries
    for (const [p, l] of Object.entries(localMap)) {
      const r = remoteMap[p];
      if (
        r &&
        l.sha256 === r.sha256 &&
        Boolean(l.deleted) === Boolean(r.deleted)
      ) {
        base[p] = l;
        if (!l.deleted && !this._baseTextCache.get(folder.folderId)?.has(p)) {
          try {
            const localBytes = await this._storage.readFile(
              folder.localPath,
              p,
              folder.storageGroupId,
            );
            this._cacheBaseText(folder.folderId, p, localBytes);
          } catch {
            // ignore read errors
          }
        }
      }
    }
    this._baseSnapshots.set(folder.folderId, base);
    folder.baseSnapshot = { ...base };

    folder.lastSyncAt = Date.now();
    folder.syncState = folder.conflicts.length > 0 ? "conflict" : "idle";
    await this._saveFolder(folder);
  }

  private async _handleBlobRequest(
    folder: SharedFolderMeta,
    fromPeerId: string,
    req: FolderBlobRequestPayload,
  ): Promise<void> {
    if (!isSafeSharedRelativePath(req.path)) {
      return;
    }
    const { entries } = await this.buildManifest(folder.folderId);
    const meta = entries[req.path];
    if (!meta || meta.deleted) {
      return;
    }
    await this._sendFileChunks(
      folder,
      fromPeerId,
      req.path,
      meta,
      req.chunkSize,
    );
  }

  private async _sendFileChunks(
    folder: SharedFolderMeta,
    targetPeerId: string,
    relPath: string,
    meta: FolderManifestEntry,
    requestedChunkSize?: number,
  ): Promise<void> {
    const bytes = await this._storage.readFile(
      folder.localPath,
      relPath,
      folder.storageGroupId,
    );
    if (bytes.byteLength > this._maxFileBytes) {
      return;
    }
    const chunkSize = Math.max(
      1_024,
      Math.min(this._chunkSize, requestedChunkSize ?? this._chunkSize),
    );
    const totalChunks = Math.max(1, Math.ceil(bytes.byteLength / chunkSize));

    for (let i = 0; i < totalChunks; i++) {
      const start = i * chunkSize;
      const slice = bytes.subarray(
        start,
        Math.min(start + chunkSize, bytes.byteLength),
      );
      this._transport.sendFolderMessage(
        targetPeerId,
        FOLDER_METHOD.BLOB_CHUNK,
        {
          folderId: folder.folderId,
          path: relPath,
          sha256: meta.sha256,
          size: bytes.byteLength,
          index: i,
          totalChunks,
          data: bytesToBase64(slice),
          rev: meta.rev,
          mtime: meta.mtime,
        } satisfies FolderBlobChunkPayload,
      );
    }
  }

  private async _handleBlobChunk(
    folder: SharedFolderMeta,
    fromPeerId: string,
    chunk: FolderBlobChunkPayload,
  ): Promise<void> {
    if (!isSafeSharedRelativePath(chunk.path)) {
      return;
    }
    if (chunk.size > this._maxFileBytes) {
      return;
    }
    if ((folder.totalBytes ?? 0) + chunk.size > this._maxTotalBytes) {
      folder.lastError = `Rejected ${chunk.path}: folder total quota exceeded`;
      await this._saveFolder(folder);
      return;
    }

    const key = `${folder.folderId}:${chunk.sha256}:${chunk.path}`;
    let buf = this._inboundChunks.get(key);
    if (!buf) {
      buf = {
        folderId: folder.folderId,
        path: chunk.path,
        sha256: chunk.sha256,
        size: chunk.size,
        totalChunks: chunk.totalChunks,
        rev: chunk.rev ?? 1,
        mtime: chunk.mtime ?? Date.now(),
        chunks: new Map(),
        fromPeerId,
      };
      this._inboundChunks.set(key, buf);
    }

    buf.chunks.set(chunk.index, base64ToBytes(chunk.data));
    if (buf.chunks.size < buf.totalChunks) {
      return;
    }

    this._inboundChunks.delete(key);

    const assembled = new Uint8Array(buf.size);
    let offset = 0;
    for (let i = 0; i < buf.totalChunks; i++) {
      const part = buf.chunks.get(i);
      if (!part) {
        return;
      }
      if (offset + part.byteLength > assembled.byteLength) {
        return;
      }
      assembled.set(part, offset);
      offset += part.byteLength;
    }

    const actualSha = await computeSha256(assembled);
    if (actualSha !== buf.sha256) {
      this._transport.sendFolderMessage(fromPeerId, FOLDER_METHOD.ACK, {
        folderId: folder.folderId,
        path: buf.path,
        sha256: buf.sha256,
        ok: false,
        error: "SHA-256 checksum mismatch",
      });
      return;
    }

    // Check if this blob belongs to a keep-both / auto-merge conflict copy
    const conflictIdx = folder.conflicts.findIndex(
      (c) =>
        c.path === buf.path &&
        c.remoteSha256 === buf.sha256 &&
        c.conflictCopyPath,
    );
    const conflict = conflictIdx >= 0 ? folder.conflicts[conflictIdx] : null;

    if (conflict && folder.conflictPolicy === "auto-merge") {
      const baseText = this._baseTextCache
        .get(folder.folderId)
        ?.get(conflict.path);
      if (baseText !== undefined && isLikelyUtf8Text(assembled)) {
        try {
          const localBytes = await this._storage.readFile(
            folder.localPath,
            conflict.path,
            folder.storageGroupId,
          );
          if (isLikelyUtf8Text(localBytes)) {
            const merge = threeWayMergeText(
              baseText,
              utf8TextDecoder.decode(localBytes),
              utf8TextDecoder.decode(assembled),
            );
            if (merge.ok && merge.merged !== null) {
              const mergedBytes = utf8TextEncoder.encode(merge.merged);
              const mergedSha = await computeSha256(mergedBytes);
              const prevRev = Math.max(
                buf.rev,
                this._baseSnapshots.get(folder.folderId)?.[conflict.path]
                  ?.rev ?? 0,
              );
              const mergedEntry: FolderManifestEntry = {
                path: conflict.path,
                sha256: mergedSha,
                size: mergedBytes.byteLength,
                mtime: Date.now(),
                rev: prevRev + 1,
              };
              await this._storage.writeFile(
                folder.localPath,
                conflict.path,
                mergedBytes,
                folder.storageGroupId,
              );
              folder.conflicts.splice(conflictIdx, 1);
              const cache = this._hashCache.get(folder.folderId) ?? {};
              cache[conflict.path] = mergedEntry;
              this._hashCache.set(folder.folderId, cache);
              const base = this._baseSnapshots.get(folder.folderId) ?? {};
              base[conflict.path] = mergedEntry;
              this._baseSnapshots.set(folder.folderId, base);
              folder.baseSnapshot = { ...base };
              this._cacheBaseText(folder.folderId, conflict.path, mergedBytes);
              this._pendingRemoteMeta.delete(
                `${folder.folderId}:${conflict.conflictCopyPath}`,
              );
              await this._sendFileChunks(
                folder,
                fromPeerId,
                conflict.path,
                mergedEntry,
              );
              try {
                await this.buildManifest(folder.folderId);
              } catch {
                // Keep existing totals if directory walk fails
              }
              folder.lastSyncAt = Date.now();
              folder.syncState =
                folder.conflicts.length > 0 ? "conflict" : "idle";
              await this._saveFolder(folder);
              this._onFilesChanged?.(folder);
              return;
            }
          }
        } catch {
          // Fall through cleanly to keep-both conflict copy
        }
      }
    }

    const writePath = conflict?.conflictCopyPath || buf.path;

    await this._storage.writeFile(
      folder.localPath,
      writePath,
      assembled,
      folder.storageGroupId,
    );

    const cache = this._hashCache.get(folder.folderId) ?? {};
    cache[writePath] = {
      path: writePath,
      sha256: actualSha,
      size: assembled.byteLength,
      mtime: buf.mtime,
      rev: buf.rev,
    };
    this._hashCache.set(folder.folderId, cache);

    if (!conflict) {
      const base = this._baseSnapshots.get(folder.folderId) ?? {};
      base[writePath] = cache[writePath];
      this._baseSnapshots.set(folder.folderId, base);
      folder.baseSnapshot = { ...base };
      this._cacheBaseText(folder.folderId, writePath, assembled);
      this._pendingRemoteMeta.delete(`${folder.folderId}:${writePath}`);
    }

    try {
      await this.buildManifest(folder.folderId);
    } catch {
      // Keep existing totals if directory walk fails
    }

    folder.lastSyncAt = Date.now();
    folder.syncState = folder.conflicts.length > 0 ? "conflict" : "idle";
    await this._saveFolder(folder);
    this._onFilesChanged?.(folder);

    this._transport.sendFolderMessage(fromPeerId, FOLDER_METHOD.ACK, {
      folderId: folder.folderId,
      path: writePath,
      sha256: actualSha,
      ok: true,
    });
  }

  private async _handleDelete(
    folder: SharedFolderMeta,
    _fromPeerId: string,
    payload: FolderDeletePayload,
  ): Promise<void> {
    if (!isSafeSharedRelativePath(payload.path)) {
      return;
    }
    try {
      await this._storage.deleteFile(
        folder.localPath,
        payload.path,
        folder.storageGroupId,
      );
    } catch {
      // ignore if already deleted
    }
    const cache = this._hashCache.get(folder.folderId);
    if (cache) {
      delete cache[payload.path];
    }
    const base = this._baseSnapshots.get(folder.folderId) ?? {};
    base[payload.path] = {
      path: payload.path,
      sha256: "",
      size: 0,
      mtime: payload.mtime,
      rev: payload.rev,
      deleted: true,
    };
    this._baseSnapshots.set(folder.folderId, base);
    folder.baseSnapshot = { ...base };
    try {
      await this.buildManifest(folder.folderId);
    } catch {
      // Keep existing totals if directory walk fails
    }
    folder.lastSyncAt = Date.now();
    folder.syncState = folder.conflicts.length > 0 ? "conflict" : "idle";
    await this._saveFolder(folder);
    this._onFilesChanged?.(folder);
  }
}
