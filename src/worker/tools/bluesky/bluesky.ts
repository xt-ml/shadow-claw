import type { ShadowClawDatabase } from "../../../db/types.js";
import { encryptValue } from "../../../security/crypto.js";
import {
  getBlueskyPluginManifest,
  listBlueskyPluginManifests,
} from "../../../subsystems/bluesky/catalog.js";
import {
  bindBlueskyCredentialRef,
  deleteBlueskyConnection,
  getBlueskyConnection,
  listBlueskyConnections,
  upsertBlueskyConnection,
} from "../../../subsystems/bluesky/connections.js";
import {
  createBlueskyPost,
  createBlueskySession,
  createSiteStandardDocument,
  deleteBlueskyRecord,
  getBlueskyAuthorFeed,
  getBlueskyPostThread,
  getBlueskyProfile,
  listBlueskyNotifications,
  type BlueskyFetchImpl,
  type BlueskyThreadNode,
} from "../../../subsystems/bluesky/client.js";
import {
  atUriToBskyWebUrl,
  DEFAULT_BLUESKY_APPVIEW_URL,
  DEFAULT_BLUESKY_PDS_URL,
  normalizeBlueskyHandle,
  normalizeBlueskyPostUri,
  normalizeBlueskyServiceUrl,
  parseAtUri,
} from "../../../utils/bluesky-config.js";
import { wrapUntrustedContent } from "../../utils/wrap-untrusted-content.js";
import {
  resolveBlueskyAuth,
  type ResolveBlueskyAuthDeps,
} from "./utils/resolve-bluesky-auth.js";

export interface ManageBlueskyDeps {
  fetchImpl?: BlueskyFetchImpl;
  encryptValueImpl?: (value: string) => Promise<string | null>;
  authDeps?: ResolveBlueskyAuthDeps;
}

function str(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function formatThreadNode(node: BlueskyThreadNode, depth = 0): string[] {
  const indent = "  ".repeat(depth);
  if (!node) return [];
  if (node.notFound) return [`${indent}- [Post not found]`];
  if (node.blocked) return [`${indent}- [Blocked post]`];
  const post = node.post;
  if (!post) return [];

  const handle = post.author?.handle || post.author?.did || "unknown";
  const text = String(post.record?.text || "")
    .replace(/\s+/g, " ")
    .trim();
  const counts = `likes:${post.likeCount ?? 0} reposts:${post.repostCount ?? 0} replies:${post.replyCount ?? 0}`;
  const webUrl = atUriToBskyWebUrl(post.uri, post.author?.handle) || post.uri;
  const lines = [
    `${indent}- @${handle} (${counts})`,
    `${indent}  ${text}`,
    `${indent}  URI: ${post.uri}`,
    `${indent}  URL: ${webUrl}`,
  ];
  if (Array.isArray(node.replies)) {
    for (const reply of node.replies) {
      lines.push(...formatThreadNode(reply, depth + 1));
    }
  }
  return lines;
}

export async function executeManageBlueskyTool(
  db: ShadowClawDatabase,
  input: Record<string, unknown>,
  _groupId: string,
  deps?: ManageBlueskyDeps,
): Promise<string> {
  const action = str(input.action);
  if (!action) {
    return "Error: manage_bluesky requires action.";
  }

  const encryptFn = deps?.encryptValueImpl || encryptValue;
  const fetchImpl = deps?.fetchImpl;

  if (action === "list_plugins") {
    const manifests = listBlueskyPluginManifests();
    return manifests
      .map(
        (m) =>
          `- ${m.id} (${m.protocol})\n` +
          `  Name: ${m.name}\n` +
          `  Actions: ${m.actions.join(", ")}\n` +
          `  Auth: ${m.authTypes.join(", ")}\n` +
          `  Fields: ${m.configurableFields.join(", ")}`,
      )
      .join("\n\n");
  }

  if (action === "list_connections") {
    const connections = await listBlueskyConnections(db);
    if (!connections.length) {
      return "No Bluesky connections configured.";
    }
    return connections
      .map((c) => {
        const handle = str(c.config.handle) || c.credentialRef?.username || "";
        const did = str(c.config.did);
        return (
          `- ${c.id} (${c.label})\n` +
          `  Handle: ${handle || "(unset)"}\n` +
          `  DID: ${did || "(unset)"}\n` +
          `  PDS: ${str(c.config.pdsUrl) || DEFAULT_BLUESKY_PDS_URL}\n` +
          `  Enabled: ${c.enabled}`
        );
      })
      .join("\n\n");
  }

  if (action === "status") {
    const manifests = listBlueskyPluginManifests();
    const connections = await listBlueskyConnections(db);
    const enabledCount = connections.filter((c) => c.enabled).length;
    return [
      "Bluesky (AT Protocol) status:",
      `- Plugins: ${manifests.map((m) => m.id).join(", ")}`,
      `- Connections: ${connections.length} total (${enabledCount} enabled)`,
    ].join("\n");
  }

  if (action === "connect" || action === "configure") {
    const existingId = str(input.connection_id);
    const existing = existingId
      ? await getBlueskyConnection(db, existingId)
      : null;

    if (action === "configure" && !existing) {
      return `Error: Bluesky connection "${existingId}" not found.`;
    }

    const inputCfg =
      input.config && typeof input.config === "object"
        ? (input.config as Record<string, unknown>)
        : {};
    const handle = normalizeBlueskyHandle(
      str(input.handle) ||
        str(input.identifier) ||
        str(inputCfg.handle) ||
        str(existing?.config.handle),
    );
    const pdsUrl = normalizeBlueskyServiceUrl(
      str(input.pds_url) ||
        str(inputCfg.pdsUrl) ||
        str(existing?.config.pdsUrl),
      DEFAULT_BLUESKY_PDS_URL,
    );
    const appViewUrl = normalizeBlueskyServiceUrl(
      str(input.app_view_url) ||
        str(inputCfg.appViewUrl) ||
        str(existing?.config.appViewUrl),
      DEFAULT_BLUESKY_APPVIEW_URL,
    );
    const did =
      str(input.did) || str(inputCfg.did) || str(existing?.config.did);
    const label =
      str(input.label) || existing?.label || handle || "Bluesky Account";

    const mergedConfig: Record<string, unknown> = {
      ...(existing?.config || {}),
      ...inputCfg,
      pdsUrl,
      appViewUrl,
      ...(handle ? { handle } : {}),
      ...(did ? { did } : {}),
    };

    const record = await upsertBlueskyConnection(db, {
      id: existing?.id,
      label,
      pluginId: "atproto",
      enabled:
        typeof input.enabled === "boolean" ? input.enabled : existing?.enabled,
      config: mergedConfig,
    });

    const appPassword = str(input.app_password) || str(input.password);
    if (appPassword) {
      const encryptedSecret = await encryptFn(appPassword);
      if (!encryptedSecret) {
        return "Error: Failed to encrypt Bluesky app password.";
      }
      await bindBlueskyCredentialRef(db, record.id, {
        serviceType: "http_api",
        authType: "basic_userpass",
        username: handle || existing?.credentialRef?.username || undefined,
        encryptedSecret,
      });
    } else if (handle && record.credentialRef) {
      await bindBlueskyCredentialRef(db, record.id, {
        ...record.credentialRef,
        username: handle,
      });
    }

    const manifest = getBlueskyPluginManifest(record.pluginId);
    return (
      `${action === "connect" ? "Connected" : "Updated"} Bluesky connection "${record.label}" ` +
      `(id: ${record.id}, plugin: ${manifest?.id || record.pluginId}, handle: ${handle || "(unset)"}).`
    );
  }

  if (action === "enable" || action === "disable") {
    const id = str(input.connection_id);
    if (!id) {
      return `Error: manage_bluesky ${action} requires connection_id.`;
    }
    const existing = await getBlueskyConnection(db, id);
    if (!existing) {
      return `Error: Bluesky connection "${id}" not found.`;
    }
    await upsertBlueskyConnection(db, {
      id: existing.id,
      label: existing.label,
      pluginId: existing.pluginId,
      enabled: action === "enable",
    });
    return `${action === "enable" ? "Enabled" : "Disabled"} Bluesky connection "${existing.label}".`;
  }

  if (action === "delete") {
    const id = str(input.connection_id);
    if (!id) {
      return "Error: manage_bluesky delete requires connection_id.";
    }
    const existing = await getBlueskyConnection(db, id);
    if (!existing) {
      return `Error: Bluesky connection "${id}" not found.`;
    }
    await deleteBlueskyConnection(db, existing.id);
    return `Deleted Bluesky connection "${existing.label}".`;
  }

  // Public AppView reads (no authentication required)
  if (action === "get_thread") {
    const uri = str(input.uri);
    if (!uri) {
      return "Error: manage_bluesky get_thread requires uri.";
    }
    const appViewUrl = normalizeBlueskyServiceUrl(
      str(input.app_view_url) || str(input.appViewUrl),
      DEFAULT_BLUESKY_APPVIEW_URL,
    );
    const depth =
      typeof input.depth === "number" && Number.isFinite(input.depth)
        ? Math.max(0, Math.min(10, Math.floor(input.depth)))
        : 4;
    try {
      const { thread } = await getBlueskyPostThread({
        appViewUrl,
        uri,
        depth,
        fetchImpl,
      });
      const lines = formatThreadNode(thread, 0);
      return wrapUntrustedContent(
        lines.join("\n") || "Thread is empty.",
        "bluesky_get_thread",
      );
    } catch (err: any) {
      return `Error: ${err?.message || String(err)}`;
    }
  }

  if (action === "get_feed") {
    const actor = str(input.actor) || str(input.handle) || str(input.did);
    if (!actor) {
      return "Error: manage_bluesky get_feed requires actor (handle or DID).";
    }
    const appViewUrl = normalizeBlueskyServiceUrl(
      str(input.app_view_url) || str(input.appViewUrl),
      DEFAULT_BLUESKY_APPVIEW_URL,
    );
    const limit =
      typeof input.limit === "number" && Number.isFinite(input.limit)
        ? Math.max(1, Math.min(50, Math.floor(input.limit)))
        : 20;
    try {
      const res = await getBlueskyAuthorFeed({
        appViewUrl,
        actor,
        limit,
        cursor: str(input.cursor) || undefined,
        fetchImpl,
      });
      const lines = (res.feed || []).map((item) => {
        const post = item.post;
        const text = String(post?.record?.text || "")
          .replace(/\s+/g, " ")
          .trim();
        const url =
          atUriToBskyWebUrl(post?.uri || "", post?.author?.handle) ||
          post?.uri ||
          "";
        return `- @${post?.author?.handle || actor}: ${text}\n  ${url}`;
      });
      if (res.cursor) {
        lines.push(`Cursor: ${res.cursor}`);
      }
      return wrapUntrustedContent(
        lines.join("\n") || "No posts found.",
        "manage_bluesky",
      );
    } catch (err: any) {
      return `Error: ${err?.message || String(err)}`;
    }
  }

  if (action === "get_profile") {
    const actor = str(input.actor) || str(input.handle) || str(input.did);
    if (!actor) {
      return "Error: manage_bluesky get_profile requires actor (handle or DID).";
    }
    const appViewUrl = normalizeBlueskyServiceUrl(
      str(input.app_view_url) || str(input.appViewUrl),
      DEFAULT_BLUESKY_APPVIEW_URL,
    );
    try {
      const profile = await getBlueskyProfile({
        serviceUrl: appViewUrl,
        actor,
        fetchImpl,
      });
      const lines = [
        `Handle: @${profile.handle || actor}`,
        `DID: ${profile.did || ""}`,
        `Display name: ${profile.displayName || ""}`,
        `Followers: ${profile.followersCount ?? 0} · Following: ${profile.followsCount ?? 0} · Posts: ${profile.postsCount ?? 0}`,
        profile.description ? `Bio: ${String(profile.description).trim()}` : "",
      ].filter(Boolean);
      return wrapUntrustedContent(lines.join("\n"), "manage_bluesky");
    } catch (err: any) {
      return `Error: ${err?.message || String(err)}`;
    }
  }

  // Authenticated actions
  const auth = await resolveBlueskyAuth(db, input, deps?.authDeps);
  if (typeof auth === "string") {
    return auth;
  }

  try {
    const session = await createBlueskySession({
      pdsUrl: auth.pdsUrl,
      identifier: auth.identifier,
      password: auth.password,
      fetchImpl,
    });

    if (action === "test") {
      return `Bluesky connection verified: @${session.handle} (${session.did}) on ${auth.pdsUrl}.`;
    }

    if (action === "create_post") {
      const text = typeof input.text === "string" ? input.text : "";
      if (!text.trim()) {
        return "Error: manage_bluesky create_post requires text.";
      }
      const created = await createBlueskyPost({
        pdsUrl: auth.pdsUrl,
        accessJwt: session.accessJwt,
        repo: session.did,
        text,
        langs: Array.isArray(input.langs)
          ? input.langs.filter((l): l is string => typeof l === "string")
          : undefined,
        reply:
          input.reply && typeof input.reply === "object"
            ? (input.reply as any)
            : undefined,
        fetchImpl,
      });
      const webUrl = atUriToBskyWebUrl(created.uri, session.handle) || "";
      return [
        "Created Bluesky post.",
        `URI: ${created.uri}`,
        `CID: ${created.cid}`,
        webUrl ? `URL: ${webUrl}` : "",
      ]
        .filter(Boolean)
        .join("\n");
    }

    if (action === "delete_post") {
      const rawUri = str(input.uri);
      let rkey = str(input.rkey);
      let collection = "app.bsky.feed.post";
      if (rawUri) {
        const normalized = normalizeBlueskyPostUri(rawUri);
        const parsed = normalized ? parseAtUri(normalized) : null;
        if (!parsed) {
          return "Error: Invalid Bluesky post URI or URL.";
        }
        rkey = parsed.rkey;
        collection = parsed.collection;
      }
      if (!rkey) {
        return "Error: manage_bluesky delete_post requires uri or rkey.";
      }
      await deleteBlueskyRecord({
        pdsUrl: auth.pdsUrl,
        accessJwt: session.accessJwt,
        repo: session.did,
        collection,
        rkey,
        fetchImpl,
      });
      return `Deleted Bluesky record (${collection}/${rkey}).`;
    }

    if (action === "publish_document") {
      const site = str(input.site);
      const docPath = str(input.path);
      const title = str(input.title);
      if (!site || !docPath || !title) {
        return "Error: manage_bluesky publish_document requires site, path, and title.";
      }
      const res = await createSiteStandardDocument({
        pdsUrl: auth.pdsUrl,
        accessJwt: session.accessJwt,
        repo: session.did,
        site,
        path: docPath,
        title,
        description: str(input.description) || undefined,
        rkey: str(input.rkey) || undefined,
        fetchImpl,
      });
      return [
        "Published site.standard.document record.",
        `URI: ${res.uri}`,
        `CID: ${res.cid}`,
      ].join("\n");
    }

    if (action === "list_notifications") {
      const limit =
        typeof input.limit === "number" && Number.isFinite(input.limit)
          ? Math.max(1, Math.min(50, Math.floor(input.limit)))
          : 20;
      const res = await listBlueskyNotifications({
        pdsUrl: auth.pdsUrl,
        accessJwt: session.accessJwt,
        limit,
        cursor: str(input.cursor) || undefined,
        fetchImpl,
      });
      const lines = (res.notifications || []).map((n) => {
        const reason = String(n.reason || "notification");
        const author = n.author?.handle || n.author?.did || "unknown";
        const text = String(n.record?.text || "")
          .replace(/\s+/g, " ")
          .trim();
        return `- [${reason}] @${author}${text ? `: ${text}` : ""}`;
      });
      if (res.cursor) {
        lines.push(`Cursor: ${res.cursor}`);
      }
      return wrapUntrustedContent(
        lines.join("\n") || "No notifications.",
        "manage_bluesky",
      );
    }
  } catch (err: any) {
    return `Error: ${err?.message || String(err)}`;
  }

  return `Error: Unsupported manage_bluesky action: ${action}`;
}
