export const DEFAULT_BLUESKY_PDS_URL = "https://bsky.social";
export const DEFAULT_BLUESKY_APPVIEW_URL = "https://public.api.bsky.app";
export const DEFAULT_BLUESKY_WEB_URL = "https://bsky.app";

export type BlueskyCommentSort = "oldest" | "newest" | "likes";

export interface SiteConfigBlueskyComments {
  enabled?: boolean;
  autoAppend?: boolean;
  appViewUrl?: string;
  maxDepth?: number;
  maxReplies?: number;
  heading?: string;
  sort?: BlueskyCommentSort;
}

export interface SiteConfigBluesky {
  enabled?: boolean;
  handle?: string;
  did?: string;
  pdsUrl?: string;
  appViewUrl?: string;
  profileUrl?: string;
  emitAtprotoDid?: boolean;
  emitProfileLink?: boolean;
  comments?: boolean | SiteConfigBlueskyComments;
}

export interface NormalizedSiteConfigBlueskyComments {
  enabled: boolean;
  autoAppend: boolean;
  appViewUrl: string;
  maxDepth: number;
  maxReplies: number;
  heading: string;
  sort: BlueskyCommentSort;
}

export interface NormalizedSiteConfigBluesky {
  enabled: boolean;
  handle: string;
  did: string;
  pdsUrl: string;
  appViewUrl: string;
  profileUrl: string;
  emitAtprotoDid: boolean;
  emitProfileLink: boolean;
  comments: NormalizedSiteConfigBlueskyComments;
}

export interface NormalizeBlueskySiteConfigOptions {
  envDid?: string;
  envHandle?: string;
  envPdsUrl?: string;
  envAppViewUrl?: string;
}

export interface ParsedAtUri {
  repo: string;
  collection: string;
  rkey: string;
}

export interface BlueskyFrontmatterPostRef {
  uri?: string;
  url?: string;
  disabled?: boolean;
}

const ATPROTO_DID_RE = /^did:(?:plc:[a-z2-7]{24}|web:[a-zA-Z0-9._:%-]+)$/;
const BLUESKY_HANDLE_RE =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

/**
 * Validates an AT Protocol DID (`did:plc:...` or `did:web:...`).
 */
export function isValidAtprotoDid(value: unknown): value is string {
  if (typeof value !== "string") {
    return false;
  }
  const trimmed = value.trim();
  return ATPROTO_DID_RE.test(trimmed);
}

/**
 * Normalizes a Bluesky handle by trimming, stripping leading `@`, and lowercasing.
 * Returns `""` when empty or invalid.
 */
export function normalizeBlueskyHandle(value: unknown): string {
  if (typeof value !== "string") {
    return "";
  }
  const cleaned = value.trim().replace(/^@+/, "").toLowerCase();
  if (!cleaned || cleaned.length > 253 || /\s/.test(cleaned)) {
    return "";
  }
  return BLUESKY_HANDLE_RE.test(cleaned) ? cleaned : "";
}

/**
 * Normalizes a Bluesky PDS / AppView service URL, permitting `https:` origins
 * and `http:` for `localhost` / `127.0.0.1`.
 */
export function normalizeBlueskyServiceUrl(
  value: unknown,
  fallback: string,
): string {
  if (typeof value !== "string" || !value.trim()) {
    return fallback.replace(/\/+$/, "");
  }
  try {
    const parsed = new URL(value.trim());
    const isHttps = parsed.protocol === "https:";
    const isLocalHttp =
      parsed.protocol === "http:" &&
      (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1");
    if (!isHttps && !isLocalHttp) {
      return fallback.replace(/\/+$/, "");
    }
    return parsed.origin + parsed.pathname.replace(/\/+$/, "");
  } catch {
    return fallback.replace(/\/+$/, "");
  }
}

function normalizeSort(value: unknown): BlueskyCommentSort {
  if (value === "newest" || value === "likes" || value === "oldest") {
    return value;
  }
  return "oldest";
}

function clampPositiveInt(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
): number {
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(num)) {
    return fallback;
  }
  return Math.max(min, Math.min(max, Math.floor(num)));
}

/**
 * Normalizes the opt-in `bluesky` section of `shadow-claw.config.json`.
 * `enabled` is true ONLY when explicitly set to `true` or `{ enabled: true }`.
 */
export function normalizeBlueskySiteConfig(
  raw: boolean | SiteConfigBluesky | undefined | null,
  options: NormalizeBlueskySiteConfigOptions = {},
): NormalizedSiteConfigBluesky {
  const isEnabled =
    raw === true ||
    (typeof raw === "object" && raw !== null && raw.enabled === true);

  const obj: SiteConfigBluesky =
    typeof raw === "object" && raw !== null ? raw : {};

  const appViewUrl = normalizeBlueskyServiceUrl(
    options.envAppViewUrl?.trim() || obj.appViewUrl,
    DEFAULT_BLUESKY_APPVIEW_URL,
  );
  const pdsUrl = normalizeBlueskyServiceUrl(
    options.envPdsUrl?.trim() || obj.pdsUrl,
    DEFAULT_BLUESKY_PDS_URL,
  );
  const handle = normalizeBlueskyHandle(
    options.envHandle?.trim() || obj.handle || "",
  );
  const did = (options.envDid?.trim() || obj.did?.trim() || "").trim();

  let profileUrl = "";
  if (typeof obj.profileUrl === "string" && obj.profileUrl.trim()) {
    profileUrl = normalizeBlueskyServiceUrl(obj.profileUrl, "");
  } else if (handle || did) {
    profileUrl = `${DEFAULT_BLUESKY_WEB_URL}/profile/${encodeURIComponent(handle || did)}`;
  }

  const rawComments = obj.comments;
  const commentsObj: SiteConfigBlueskyComments =
    typeof rawComments === "object" && rawComments !== null ? rawComments : {};
  const commentsEnabled =
    rawComments === true ||
    (typeof rawComments === "object" &&
      rawComments !== null &&
      rawComments.enabled === true);

  return {
    enabled: isEnabled,
    handle,
    did,
    pdsUrl,
    appViewUrl,
    profileUrl,
    emitAtprotoDid: obj.emitAtprotoDid !== false,
    emitProfileLink: obj.emitProfileLink !== false,
    comments: {
      enabled: commentsEnabled,
      autoAppend: commentsEnabled && commentsObj.autoAppend === true,
      appViewUrl: normalizeBlueskyServiceUrl(
        commentsObj.appViewUrl,
        appViewUrl,
      ),
      maxDepth: clampPositiveInt(commentsObj.maxDepth, 4, 1, 10),
      maxReplies: clampPositiveInt(commentsObj.maxReplies, 50, 1, 200),
      heading:
        typeof commentsObj.heading === "string" && commentsObj.heading.trim()
          ? commentsObj.heading.trim()
          : "Discussion on Bluesky",
      sort: normalizeSort(commentsObj.sort),
    },
  };
}

/**
 * Returns `true` only when a site config explicitly opts into Bluesky.
 */
export function isBlueskySiteEnabled(config: any): boolean {
  if (!config || typeof config !== "object") {
    return false;
  }
  const raw = config.bluesky;
  return (
    raw === true ||
    (typeof raw === "object" && raw !== null && raw.enabled === true)
  );
}

/**
 * Parses an AT URI (`at://<repo>/<collection>/<rkey>`) into its components.
 */
export function parseAtUri(uri: string): ParsedAtUri | null {
  if (typeof uri !== "string") {
    return null;
  }
  const trimmed = uri.trim();
  const match = /^at:\/\/([^/\s]+)\/([^/\s]+)\/([^/\s]+)$/.exec(trimmed);
  if (!match) {
    return null;
  }
  return {
    repo: match[1],
    collection: match[2],
    rkey: match[3],
  };
}

/**
 * Converts a Bluesky web post URL (`https://bsky.app/profile/<actor>/post/<rkey>`)
 * into an AT URI (`at://<actor>/app.bsky.feed.post/<rkey>`).
 */
export function bskyWebUrlToAtUri(url: string): string | null {
  if (typeof url !== "string") {
    return null;
  }
  const trimmed = url.trim();
  if (!trimmed) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    if (host !== "bsky.app" && host !== "www.bsky.app") {
      return null;
    }
    const match = /^\/profile\/([^/]+)\/post\/([^/]+)\/?$/.exec(
      parsed.pathname,
    );
    if (!match) {
      return null;
    }
    const actor = decodeURIComponent(match[1]);
    const rkey = decodeURIComponent(match[2]);
    if (!actor || !rkey) {
      return null;
    }
    return `at://${actor}/app.bsky.feed.post/${rkey}`;
  } catch {
    return null;
  }
}

/**
 * Accepts either an `at://` post URI or a `https://bsky.app/profile/.../post/...` URL
 * and returns a normalized `at://` URI (or `null` if invalid).
 */
export function normalizeBlueskyPostUri(input: string): string | null {
  if (typeof input !== "string") {
    return null;
  }
  const trimmed = input.trim();
  if (!trimmed) {
    return null;
  }
  if (trimmed.startsWith("at://")) {
    return parseAtUri(trimmed) ? trimmed : null;
  }
  return bskyWebUrlToAtUri(trimmed);
}

/**
 * Converts an AT post URI into its canonical `https://bsky.app` web URL.
 */
export function atUriToBskyWebUrl(
  uri: string,
  handleOrDid?: string,
): string | null {
  const parsed = parseAtUri(uri);
  if (!parsed || parsed.collection !== "app.bsky.feed.post") {
    return null;
  }
  const actor =
    (typeof handleOrDid === "string" && handleOrDid.trim()) || parsed.repo;
  return `${DEFAULT_BLUESKY_WEB_URL}/profile/${encodeURIComponent(actor)}/post/${encodeURIComponent(parsed.rkey)}`;
}

function classifyPostRefString(
  raw: string,
): { uri?: string; url?: string } | null {
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  if (trimmed.startsWith("at://") && parseAtUri(trimmed)) {
    return { uri: trimmed, url: atUriToBskyWebUrl(trimmed) || undefined };
  }
  const converted = bskyWebUrlToAtUri(trimmed);
  if (converted) {
    return { uri: converted, url: trimmed };
  }
  return null;
}

/**
 * Extracts a Bluesky post reference (or explicit opt-out) from page frontmatter.
 */
export function extractBlueskyPostRefFromFrontmatter(
  frontmatter?: Record<string, any> | null,
): BlueskyFrontmatterPostRef {
  if (!frontmatter || typeof frontmatter !== "object") {
    return {};
  }

  if (frontmatter.bluesky === false || frontmatter.comments === false) {
    return { disabled: true };
  }

  const bskyField = frontmatter.bluesky;
  if (bskyField && typeof bskyField === "object") {
    if (bskyField.comments === false || bskyField.enabled === false) {
      return { disabled: true };
    }
    const rawUri =
      typeof bskyField.uri === "string" ? bskyField.uri : undefined;
    const rawUrl =
      typeof bskyField.url === "string" ? bskyField.url : undefined;
    if (rawUri) {
      const ref = classifyPostRefString(rawUri);
      if (ref) {
        return {
          uri: ref.uri,
          url: rawUrl?.trim() || ref.url,
        };
      }
    }
    if (rawUrl) {
      const ref = classifyPostRefString(rawUrl);
      if (ref) {
        return ref;
      }
    }
  }

  const candidates = [
    typeof bskyField === "string" ? bskyField : undefined,
    frontmatter.blueskyUri,
    frontmatter.bluesky_uri,
    frontmatter.blueskyPost,
    frontmatter.bskyUri,
    frontmatter.bsky_uri,
  ];

  for (const candidate of candidates) {
    if (typeof candidate === "string") {
      const ref = classifyPostRefString(candidate);
      if (ref) {
        return ref;
      }
    }
  }

  return {};
}

/**
 * Extracts an optional `site.standard.document` AT URI from page frontmatter.
 */
export function extractSiteStandardDocumentUri(
  frontmatter?: Record<string, any> | null,
): string | null {
  if (!frontmatter || typeof frontmatter !== "object") {
    return null;
  }
  const candidates = [
    frontmatter.siteStandardDocument,
    frontmatter.site_standard_document,
    frontmatter.bluesky && typeof frontmatter.bluesky === "object"
      ? frontmatter.bluesky.documentUri
      : undefined,
  ];

  for (const candidate of candidates) {
    if (typeof candidate === "string") {
      const trimmed = candidate.trim();
      if (trimmed.startsWith("at://") && parseAtUri(trimmed)) {
        return trimmed;
      }
    }
  }

  return null;
}
