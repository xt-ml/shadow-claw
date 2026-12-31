/**
 * ShadowClaw — Shared Synced Folders Persistence Schema
 *
 * Persists `SharedFolderMeta[]` under `CONFIG_KEYS.SHARED_FOLDERS`, keeping
 * `DB_VERSION = 2` completely unchanged and 100% backwards compatible across
 * IndexedDB (browser) and SQLite (headless CLI).
 */

import { CONFIG_KEYS } from "../config/config.js";
import { getConfig as defaultGetConfig } from "./get-config.js";
import { setConfig as defaultSetConfig } from "./set-config.js";
import { hasPathTraversal } from "../utils/has-path-traversal.js";
import { normalizeWorkspacePath } from "../utils/normalize-workspace-path.js";
import { ulid } from "../utils/ulid.js";
import type { FolderManifestEntry } from "../subsystems/channels/peer-protocol.js";
import type { ShadowClawDatabase } from "./types.js";

export type SharedFolderSyncState =
  "idle" | "syncing" | "disconnected" | "conflict" | "error";

export type SharedFolderMode = "read-write" | "read-only";

export type SharedFolderConflictPolicy =
  "keep-both" | "auto-merge" | "lww" | "manual";

export interface SharedFolderPeerState {
  peerId: string;
  alias?: string;
  mode: SharedFolderMode;
  lastSeenAt: number;
  lastManifestHash?: string;
}

export interface SharedFolderConflict {
  path: string;
  localSha256: string;
  remoteSha256: string;
  remotePeerId: string;
  conflictCopyPath?: string;
  detectedAt: number;
}

export interface SharedFolderMeta {
  folderId: string;
  name: string;
  scope: string; // "peer:<id>" | "room:<id>" | "shared:<folderId>"
  localPath: string;
  storageGroupId?: string;
  externalHandleId?: string;
  connected: boolean;
  mode: SharedFolderMode;
  conflictPolicy: SharedFolderConflictPolicy;
  ignorePatterns: string[];
  peers: SharedFolderPeerState[];
  lastSyncAt?: number;
  lastManifestHash?: string;
  baseSnapshot?: Record<string, FolderManifestEntry>;
  syncState: SharedFolderSyncState;
  lastError?: string;
  totalFiles?: number;
  totalBytes?: number;
  conflicts: SharedFolderConflict[];
  createdAt: number;
  updatedAt: number;
}

export const DEFAULT_SHARED_FOLDER_IGNORE_PATTERNS: readonly string[] = [
  ".git/**",
  ".shadowclaw-sync/**",
  "*.tmp",
];

export interface SharedFolderDbDeps {
  getConfigFn?: (
    db: ShadowClawDatabase,
    key: string,
  ) => Promise<string | undefined>;
  setConfigFn?: (
    db: ShadowClawDatabase,
    key: string,
    value: string,
  ) => Promise<void>;
}

export interface CreateSharedFolderInput {
  folderId?: string;
  name: string;
  scope: string;
  localPath: string;
  storageGroupId?: string;
  mode?: SharedFolderMode;
  conflictPolicy?: SharedFolderConflictPolicy;
  ignorePatterns?: string[];
  connected?: boolean;
  peers?: SharedFolderPeerState[];
  externalHandleId?: string;
}

function normalizeAndValidateLocalPath(rawPath: string): string {
  const trimmed = (rawPath || "").trim();
  if (!trimmed) {
    throw new Error("Shared folder requires a non-empty localPath");
  }
  if (hasPathTraversal(trimmed)) {
    throw new Error("Shared folder localPath cannot contain '..' traversal");
  }
  const normalized = normalizeWorkspacePath(trimmed)
    .replace(/^workspace\//, "")
    .replace(/\/+$/, "");
  if (!normalized) {
    throw new Error("Shared folder requires a valid relative localPath");
  }
  if (hasPathTraversal(normalized)) {
    throw new Error("Shared folder localPath cannot contain '..' traversal");
  }
  return normalized;
}

export async function getSharedFolders(
  db: ShadowClawDatabase,
  deps: SharedFolderDbDeps = {},
): Promise<SharedFolderMeta[]> {
  const getCfg = deps.getConfigFn ?? defaultGetConfig;
  const raw = await getCfg(db, CONFIG_KEYS.SHARED_FOLDERS);
  if (!raw) {
    return [];
  }
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as SharedFolderMeta[]) : [];
  } catch {
    return [];
  }
}

export async function saveSharedFolders(
  db: ShadowClawDatabase,
  folders: SharedFolderMeta[],
  deps: SharedFolderDbDeps = {},
): Promise<void> {
  const setCfg = deps.setConfigFn ?? defaultSetConfig;
  await setCfg(db, CONFIG_KEYS.SHARED_FOLDERS, JSON.stringify(folders));
}

export async function getSharedFolder(
  db: ShadowClawDatabase,
  folderId: string,
  deps: SharedFolderDbDeps = {},
): Promise<SharedFolderMeta | null> {
  const folders = await getSharedFolders(db, deps);
  return folders.find((f) => f.folderId === folderId) ?? null;
}

export async function listSharedFoldersByScope(
  db: ShadowClawDatabase,
  scope: string,
  deps: SharedFolderDbDeps = {},
): Promise<SharedFolderMeta[]> {
  const folders = await getSharedFolders(db, deps);
  return folders.filter((f) => f.scope === scope);
}

export async function upsertSharedFolder(
  db: ShadowClawDatabase,
  folder: SharedFolderMeta,
  deps: SharedFolderDbDeps = {},
): Promise<SharedFolderMeta> {
  const folders = await getSharedFolders(db, deps);
  const updated: SharedFolderMeta = { ...folder, updatedAt: Date.now() };
  const idx = folders.findIndex((f) => f.folderId === updated.folderId);
  if (idx >= 0) {
    folders[idx] = updated;
  } else {
    folders.push(updated);
  }
  await saveSharedFolders(db, folders, deps);
  return updated;
}

export async function createSharedFolderRecord(
  db: ShadowClawDatabase,
  input: CreateSharedFolderInput,
  deps: SharedFolderDbDeps = {},
): Promise<SharedFolderMeta> {
  const localPath = normalizeAndValidateLocalPath(input.localPath);
  const name =
    (input.name || "").trim() || localPath.split("/").pop() || "Shared Folder";
  const folderId = (input.folderId || "").trim() || ulid();
  const connected = input.connected !== false;
  const now = Date.now();

  const record: SharedFolderMeta = {
    folderId,
    name,
    scope: (input.scope || "").trim() || `shared:${folderId}`,
    localPath,
    ...(input.storageGroupId ? { storageGroupId: input.storageGroupId } : {}),
    ...(input.externalHandleId
      ? { externalHandleId: input.externalHandleId }
      : {}),
    connected,
    mode: input.mode ?? "read-write",
    conflictPolicy: input.conflictPolicy ?? "keep-both",
    ignorePatterns: Array.isArray(input.ignorePatterns)
      ? [...input.ignorePatterns]
      : [...DEFAULT_SHARED_FOLDER_IGNORE_PATTERNS],
    peers: Array.isArray(input.peers) ? [...input.peers] : [],
    syncState: connected ? "idle" : "disconnected",
    conflicts: [],
    createdAt: now,
    updatedAt: now,
  };

  const folders = await getSharedFolders(db, deps);
  const idx = folders.findIndex((f) => f.folderId === record.folderId);
  if (idx >= 0) {
    folders[idx] = record;
  } else {
    folders.push(record);
  }
  await saveSharedFolders(db, folders, deps);
  return record;
}

export async function setSharedFolderConnected(
  db: ShadowClawDatabase,
  folderId: string,
  connected: boolean,
  deps: SharedFolderDbDeps = {},
): Promise<SharedFolderMeta | null> {
  const folders = await getSharedFolders(db, deps);
  const idx = folders.findIndex((f) => f.folderId === folderId);
  if (idx < 0) {
    return null;
  }
  const current = folders[idx];
  const updated: SharedFolderMeta = {
    ...current,
    connected,
    syncState: connected
      ? current.conflicts.length > 0
        ? "conflict"
        : "idle"
      : "disconnected",
    updatedAt: Date.now(),
  };
  folders[idx] = updated;
  await saveSharedFolders(db, folders, deps);
  return updated;
}

export async function deleteSharedFolder(
  db: ShadowClawDatabase,
  folderId: string,
  deps: SharedFolderDbDeps = {},
): Promise<boolean> {
  const folders = await getSharedFolders(db, deps);
  const next = folders.filter((f) => f.folderId !== folderId);
  if (next.length === folders.length) {
    return false;
  }
  await saveSharedFolders(db, next, deps);
  return true;
}
