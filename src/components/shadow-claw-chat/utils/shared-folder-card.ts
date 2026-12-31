/**
 * ShadowClaw — Shared Synced Folder Chat Share Card Helper
 *
 * Extracts and parses `?join=` folder invite URLs from chat messages, builds
 * A2UI v1.0 share card envelopes, and renders safe DOM fallback cards using
 * `createElement`/`textContent` (zero `innerHTML`, safe under Trusted Types).
 */

import {
  parseJoinUrl,
  type PeerInviteBundle,
} from "../../../utils/peer-invite.js";

export interface ParsedFolderShareLink {
  url: string;
  bundle: PeerInviteBundle;
}

export interface SharedFolderCardMeta {
  mode?: "read-write" | "read-only";
  totalFiles?: number;
  totalBytes?: number;
}

export interface RenderSharedFolderCardOptions extends SharedFolderCardMeta {
  bundle: PeerInviteBundle;
  url: string;
  onConnect?: (bundle: PeerInviteBundle, url: string) => Promise<void> | void;
  onOpen?: (bundle: PeerInviteBundle, url: string) => void;
}

const JOIN_URL_REGEX = /https?:\/\/[^\s<>"'`]+/gi;
const TRAILING_PUNCT_REGEX = /[),.;:!?\]}>"'`]+$/;

/**
 * Extract deduplicated `http:`/`https:` URLs containing a `join=` query param.
 */
export function extractFolderJoinLinks(text: string): string[] {
  if (!text || !text.includes("join=")) {
    return [];
  }
  const seen = new Set<string>();
  const matches = text.match(JOIN_URL_REGEX) ?? [];
  for (const raw of matches) {
    const cleaned = raw.replace(TRAILING_PUNCT_REGEX, "");
    if (!cleaned.includes("join=")) {
      continue;
    }
    try {
      const parsed = new URL(cleaned);
      if (
        (parsed.protocol === "http:" || parsed.protocol === "https:") &&
        parsed.searchParams.has("join")
      ) {
        seen.add(parsed.toString());
      }
    } catch {
      // Ignore malformed URLs
    }
  }
  return Array.from(seen);
}

/**
 * Extract and decode valid shared-folder `?join=` links from chat text.
 * Non-folder invites and malformed tokens are skipped silently.
 */
export async function parseFolderShareLinks(
  text: string,
): Promise<ParsedFolderShareLink[]> {
  const urls = extractFolderJoinLinks(text);
  const results: ParsedFolderShareLink[] = [];
  for (const url of urls) {
    try {
      const bundle = await parseJoinUrl(url);
      if (bundle && bundle.type === "folder") {
        results.push({ url, bundle });
      }
    } catch {
      // Ignore invalid or corrupt invite bundles
    }
  }
  return results;
}

/**
 * Format a byte count into a compact human-readable label.
 */
export function formatBytesCompact(bytes?: number): string {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes < 0) {
    return "";
  }
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function isSafeHttpUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function buildMetaSummary(meta: SharedFolderCardMeta): string {
  const parts: string[] = [];
  if (typeof meta.totalFiles === "number") {
    parts.push(
      `${meta.totalFiles} ${meta.totalFiles === 1 ? "file" : "files"}`,
    );
  }
  const size = formatBytesCompact(meta.totalBytes);
  if (size) {
    parts.push(size);
  }
  return parts.join(" · ");
}

/**
 * Build an A2UI v1.0 share card envelope describing a shared synced folder.
 */
export function buildSharedFolderA2UICard(
  bundle: PeerInviteBundle,
  url: string,
  meta: SharedFolderCardMeta = {},
): Record<string, unknown> {
  const title = bundle.name?.trim() || bundle.id;
  const modeLabel = meta.mode === "read-only" ? "Read-only" : "Read-write";
  const summary = buildMetaSummary(meta);
  const surfaceId = `shared-folder-${bundle.id}`;

  return {
    version: "1.0",
    surfaceId,
    components: [
      {
        id: `${surfaceId}-card`,
        component: "Card",
        "@accessibility": {
          role: "region",
          label: `Shared folder: ${title}`,
        },
        children: [
          {
            id: `${surfaceId}-title`,
            component: "Text",
            text: title,
            variant: "heading",
          },
          {
            id: `${surfaceId}-mode`,
            component: "Badge",
            text: modeLabel,
          },
          ...(summary
            ? [
                {
                  id: `${surfaceId}-summary`,
                  component: "Text",
                  text: summary,
                  variant: "caption",
                },
              ]
            : []),
          {
            id: `${surfaceId}-connect`,
            component: "Button",
            label: "Connect & Sync",
            "@call": {
              action: "connect_shared_folder",
              args: {
                folder_id: bundle.id,
                name: title,
                invite_url: url,
                mode: meta.mode ?? "read-write",
              },
            },
          },
          {
            id: `${surfaceId}-open`,
            component: "Button",
            label: "Open in Files",
            "@call": {
              action: "open_shared_folder",
              args: {
                folder_id: bundle.id,
              },
            },
          },
        ],
      },
    ],
  };
}

/**
 * Render an accessible, XSS-safe DOM share card for a shared synced folder.
 */
export function renderSharedFolderShareCard(
  doc: Document,
  opts: RenderSharedFolderCardOptions,
): HTMLElement {
  const title = opts.bundle.name?.trim() || opts.bundle.id;
  const modeLabel = opts.mode === "read-only" ? "Read-only" : "Read-write";
  const summary = buildMetaSummary(opts);

  const card = doc.createElement("section");
  card.className = "shared-folder-card";
  card.setAttribute("role", "region");
  card.setAttribute("aria-label", `Shared folder: ${title}`);
  card.dataset.folderId = opts.bundle.id;

  const header = doc.createElement("div");
  header.className = "shared-folder-card__header";

  const titleEl = doc.createElement("span");
  titleEl.className = "shared-folder-card__title";
  titleEl.textContent = `Shared Folder: ${title}`;

  const badge = doc.createElement("span");
  badge.className = "shared-folder-card__badge";
  if (opts.mode === "read-only") {
    badge.classList.add("shared-folder-card__badge--readonly");
  }
  badge.textContent = modeLabel;

  header.append(titleEl, badge);
  card.appendChild(header);

  if (opts.bundle.host || summary) {
    const metaEl = doc.createElement("p");
    metaEl.className = "shared-folder-card__meta";
    const metaParts: string[] = [];
    if (opts.bundle.host) {
      metaParts.push(`Host: ${opts.bundle.host}`);
    }
    if (summary) {
      metaParts.push(summary);
    }
    metaEl.textContent = metaParts.join(" · ");
    card.appendChild(metaEl);
  }

  const actions = doc.createElement("div");
  actions.className = "shared-folder-card__actions";

  const statusEl = doc.createElement("span");
  statusEl.className = "shared-folder-card__status";
  statusEl.setAttribute("role", "status");
  statusEl.setAttribute("aria-live", "polite");

  const connectBtn = doc.createElement("button");
  connectBtn.type = "button";
  connectBtn.className =
    "shared-folder-card__btn shared-folder-card__btn--primary";
  connectBtn.dataset.action = "connect";
  connectBtn.textContent = "Connect & Sync";
  connectBtn.addEventListener("click", async () => {
    connectBtn.disabled = true;
    statusEl.textContent = `Connecting ${title}...`;
    try {
      await opts.onConnect?.(opts.bundle, opts.url);
      statusEl.textContent = `Connected ${title}.`;
      connectBtn.textContent = "Connected";
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      statusEl.textContent = `Failed to connect: ${msg}`;
      connectBtn.disabled = false;
    }
  });

  const openBtn = doc.createElement("button");
  openBtn.type = "button";
  openBtn.className = "shared-folder-card__btn";
  openBtn.dataset.action = "open";
  openBtn.textContent = "Open in Files";
  openBtn.addEventListener("click", () => {
    opts.onOpen?.(opts.bundle, opts.url);
  });

  actions.append(connectBtn, openBtn);

  if (isSafeHttpUrl(opts.url)) {
    const link = doc.createElement("a");
    link.className = "shared-folder-card__link";
    link.href = opts.url;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = "Invite link";
    actions.appendChild(link);
  }

  card.append(actions, statusEl);
  return card;
}
