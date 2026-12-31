import {
  createSharedFolderRecord,
  deleteSharedFolder,
  getSharedFolder,
  getSharedFolders,
  listSharedFoldersByScope,
  setSharedFolderConnected,
  upsertSharedFolder,
} from "../../../db/shared-folders.js";
import type { ShadowClawDatabase } from "../../../db/types.js";
import {
  buildPeerInviteUrl,
  generateInviteSecret,
  parseJoinUrl,
} from "../../../utils/peer-invite.js";
import { post } from "../../utils/post.js";

export async function executeCreateSharedFolder(
  db: ShadowClawDatabase,
  input: Record<string, any>,
  groupId: string,
): Promise<string> {
  if (!input.path || typeof input.path !== "string") {
    return "Error: create_shared_folder requires a valid path string.";
  }

  try {
    const folder = await createSharedFolderRecord(db, {
      name: typeof input.name === "string" ? input.name : "",
      scope:
        typeof input.scope === "string" && input.scope.trim()
          ? input.scope.trim()
          : groupId,
      localPath: input.path,
      mode: input.mode === "read-only" ? "read-only" : "read-write",
      conflictPolicy:
        input.conflict_policy === "auto-merge" ||
        input.conflict_policy === "lww" ||
        input.conflict_policy === "manual"
          ? input.conflict_policy
          : "keep-both",
      ...(Array.isArray(input.ignore_patterns)
        ? { ignorePatterns: input.ignore_patterns }
        : {}),
    });

    post({
      type: "shared-folder-action",
      payload: { action: "register", folder },
    });

    return `Created shared folder "${folder.name}" (id: ${folder.folderId}, path: ${folder.localPath}, scope: ${folder.scope}).`;
  } catch (err) {
    return `Error: ${err instanceof Error ? err.message : String(err)}`;
  }
}

export async function executeShareFolderLink(
  db: ShadowClawDatabase,
  input: Record<string, any>,
  groupId: string,
): Promise<string> {
  const folderId =
    typeof input.folder_id === "string" ? input.folder_id.trim() : "";
  if (!folderId) {
    return "Error: share_folder_link requires folder_id.";
  }
  const folder = await getSharedFolder(db, folderId);
  if (!folder) {
    return `Error: shared folder "${folderId}" not found.`;
  }

  const baseUrl =
    typeof input.base_url === "string" && input.base_url.trim()
      ? input.base_url.trim()
      : "https://xt-ml.github.io/shadow-claw/";
  const url = await buildPeerInviteUrl(baseUrl, {
    v: 1,
    type: "folder",
    id: folder.folderId,
    name: folder.name,
    k: generateInviteSecret(),
  });

  post({
    type: "shared-folder-action",
    payload: {
      action: "share",
      folderId: folder.folderId,
      scope: folder.scope || groupId,
      url,
      postToChat: Boolean(input.post_to_chat),
      includeToken: Boolean(input.include_token),
    },
  });

  return `Shared folder link for "${folder.name}": ${url}`;
}

export async function executeConnectSharedFolder(
  db: ShadowClawDatabase,
  input: Record<string, any>,
  groupId: string,
): Promise<string> {
  if (typeof input.invite_url === "string" && input.invite_url.trim()) {
    try {
      const bundle = await parseJoinUrl(input.invite_url.trim());
      if (!bundle || bundle.type !== "folder") {
        return "Error: invite_url is not a valid shared folder invite link.";
      }
      const localPath =
        typeof input.local_path === "string" && input.local_path.trim()
          ? input.local_path.trim()
          : `shared/${bundle.name?.toLowerCase().replace(/[^a-z0-9_-]+/g, "-") || bundle.id}`;
      const folder = await createSharedFolderRecord(db, {
        folderId: bundle.id,
        name: bundle.name || bundle.id,
        scope: bundle.host ? `peer:${bundle.host}` : groupId,
        localPath,
        connected: true,
      });
      post({
        type: "shared-folder-action",
        payload: { action: "connect", folderId: folder.folderId, folder },
      });
      return `Connected shared folder "${folder.name}" (id: ${folder.folderId}) at ${folder.localPath}.`;
    } catch (err) {
      return `Error: ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  const folderId =
    typeof input.folder_id === "string" ? input.folder_id.trim() : "";
  if (!folderId) {
    return "Error: connect_shared_folder requires folder_id or invite_url.";
  }
  const updated = await setSharedFolderConnected(db, folderId, true);
  if (!updated) {
    return `Error: shared folder "${folderId}" not found.`;
  }
  post({
    type: "shared-folder-action",
    payload: { action: "connect", folderId: updated.folderId, folder: updated },
  });
  return `Connected shared folder "${updated.name}" (${updated.folderId}).`;
}

export async function executeDisconnectSharedFolder(
  db: ShadowClawDatabase,
  input: Record<string, any>,
): Promise<string> {
  const folderId =
    typeof input.folder_id === "string" ? input.folder_id.trim() : "";
  if (!folderId) {
    return "Error: disconnect_shared_folder requires folder_id.";
  }
  const updated = await setSharedFolderConnected(db, folderId, false);
  if (!updated) {
    return `Error: shared folder "${folderId}" not found.`;
  }
  post({
    type: "shared-folder-action",
    payload: { action: "disconnect", folderId: updated.folderId },
  });
  return `Disconnected shared folder "${updated.name}" (${updated.folderId}). Local files remain preserved.`;
}

export async function executeListSharedFolders(
  db: ShadowClawDatabase,
  input: Record<string, any>,
): Promise<string> {
  const scope = typeof input.scope === "string" ? input.scope.trim() : "";
  const folders = scope
    ? await listSharedFoldersByScope(db, scope)
    : await getSharedFolders(db);
  return JSON.stringify(folders, null, 2);
}

export async function executeSyncSharedFolder(
  db: ShadowClawDatabase,
  input: Record<string, any>,
): Promise<string> {
  const folderId =
    typeof input.folder_id === "string" ? input.folder_id.trim() : "";
  if (!folderId) {
    return "Error: sync_shared_folder requires folder_id.";
  }
  const folder = await getSharedFolder(db, folderId);
  if (!folder) {
    return `Error: shared folder "${folderId}" not found.`;
  }
  if (!folder.connected) {
    return `Error: shared folder "${folder.name}" is disconnected. Connect it first.`;
  }
  post({
    type: "shared-folder-action",
    payload: { action: "sync", folderId: folder.folderId },
  });
  return `Triggered sync for shared folder "${folder.name}" (${folder.folderId}).`;
}

export async function executeResolveSharedFolderConflict(
  db: ShadowClawDatabase,
  input: Record<string, any>,
): Promise<string> {
  const folderId =
    typeof input.folder_id === "string" ? input.folder_id.trim() : "";
  const relPath = typeof input.path === "string" ? input.path.trim() : "";
  const resolution = input.resolution;
  if (
    !folderId ||
    !relPath ||
    (resolution !== "keep-local" &&
      resolution !== "keep-remote" &&
      resolution !== "keep-both")
  ) {
    return "Error: resolve_shared_folder_conflict requires folder_id, path, and resolution (keep-local | keep-remote | keep-both).";
  }

  const folder = await getSharedFolder(db, folderId);
  if (!folder) {
    return `Error: shared folder "${folderId}" not found.`;
  }

  const nextConflicts = folder.conflicts.filter((c) => c.path !== relPath);
  await upsertSharedFolder(db, {
    ...folder,
    conflicts: nextConflicts,
    syncState:
      nextConflicts.length > 0
        ? "conflict"
        : folder.connected
          ? "idle"
          : "disconnected",
  });

  post({
    type: "shared-folder-action",
    payload: {
      action: "resolve-conflict",
      folderId,
      path: relPath,
      resolution,
    },
  });

  return `Resolved conflict for "${relPath}" in shared folder "${folder.name}" with strategy "${resolution}".`;
}

export async function executeUnshareSharedFolder(
  db: ShadowClawDatabase,
  input: Record<string, any>,
): Promise<string> {
  const folderId =
    typeof input.folder_id === "string" ? input.folder_id.trim() : "";
  if (!folderId) {
    return "Error: unshare_shared_folder requires folder_id.";
  }
  const folder = await getSharedFolder(db, folderId);
  if (!folder) {
    return `Error: shared folder "${folderId}" not found.`;
  }
  await deleteSharedFolder(db, folderId);
  post({
    type: "shared-folder-action",
    payload: { action: "unshare", folderId: folder.folderId },
  });
  return `Unshared folder "${folder.name}" (${folder.folderId}). Local files remain preserved.`;
}
