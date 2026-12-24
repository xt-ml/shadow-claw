import {
  DEFAULT_BLUESKY_APPVIEW_URL,
  DEFAULT_BLUESKY_PDS_URL,
  normalizeBlueskyPostUri,
  normalizeBlueskyServiceUrl,
  parseAtUri,
} from "../../utils/bluesky-config.js";

export type BlueskyFetchImpl = typeof fetch;

export interface BlueskyLinkFacet {
  index: {
    byteStart: number;
    byteEnd: number;
  };
  features: Array<{
    $type: "app.bsky.richtext.facet#link";
    uri: string;
  }>;
}

export interface BlueskySession {
  did: string;
  handle: string;
  accessJwt: string;
  refreshJwt?: string;
}

export interface BlueskyAuthor {
  did: string;
  handle: string;
  displayName?: string;
  avatar?: string;
}

export interface BlueskyPostView {
  uri: string;
  cid: string;
  author: BlueskyAuthor;
  record: {
    text?: string;
    createdAt?: string;
    [key: string]: unknown;
  };
  replyCount?: number;
  repostCount?: number;
  likeCount?: number;
  quoteCount?: number;
  indexedAt?: string;
}

export interface BlueskyThreadNode {
  $type?: string;
  post?: BlueskyPostView;
  replies?: BlueskyThreadNode[];
  blocked?: boolean;
  notFound?: boolean;
}

export interface BlueskyPostRecordResult {
  uri: string;
  cid: string;
}

const LINK_URL_RE = /https?:\/\/[^\s<>"'()]+/g;
const TRAILING_PUNCT_RE = /[.,;:!?]+$/;
const textEncoder = new TextEncoder();

function resolveFetch(fetchImpl?: BlueskyFetchImpl): BlueskyFetchImpl {
  const impl = fetchImpl || globalThis.fetch;
  if (typeof impl !== "function") {
    throw new Error("Fetch API is not available in this runtime.");
  }
  return impl.bind(globalThis);
}

function redactSecret(
  text: string,
  secrets: Array<string | undefined>,
): string {
  let result = text;
  for (const secret of secrets) {
    if (secret && secret.length > 0) {
      result = result.split(secret).join("[REDACTED]");
    }
  }
  return result;
}

async function parseXrpcError(
  res: Response,
  secrets: Array<string | undefined>,
): Promise<Error> {
  let detail = "";
  try {
    const rawText = await res.text();
    if (rawText) {
      try {
        const parsed = JSON.parse(rawText);
        if (parsed && typeof parsed === "object") {
          const code = typeof parsed.error === "string" ? parsed.error : "";
          const msg = typeof parsed.message === "string" ? parsed.message : "";
          detail = [code, msg].filter(Boolean).join(": ");
        }
      } catch {
        detail = rawText.slice(0, 300);
      }
    }
  } catch {
    // Ignore body read failures
  }

  const safeDetail = redactSecret(
    detail || res.statusText || "Request failed",
    secrets,
  );
  return new Error(`AT Protocol XRPC error (${res.status}): ${safeDetail}`);
}

/**
 * Detects `http(s)` links in post text and returns AT Protocol richtext facets
 * using UTF-8 byte offsets (NOT UTF-16 code unit indices).
 */
export function detectLinkFacets(text: string): BlueskyLinkFacet[] {
  if (!text || typeof text !== "string") {
    return [];
  }

  const facets: BlueskyLinkFacet[] = [];
  LINK_URL_RE.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = LINK_URL_RE.exec(text)) !== null) {
    const rawUrl = match[0];
    const cleanedUrl = rawUrl.replace(TRAILING_PUNCT_RE, "");
    if (!cleanedUrl) {
      continue;
    }

    try {
      const parsed = new URL(cleanedUrl);
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
        continue;
      }
    } catch {
      continue;
    }

    const startCharIdx = match.index;
    const endCharIdx = startCharIdx + cleanedUrl.length;
    const byteStart = textEncoder.encode(
      text.slice(0, startCharIdx),
    ).byteLength;
    const byteEnd = textEncoder.encode(text.slice(0, endCharIdx)).byteLength;

    facets.push({
      index: { byteStart, byteEnd },
      features: [
        {
          $type: "app.bsky.richtext.facet#link",
          uri: cleanedUrl,
        },
      ],
    });
  }

  return facets;
}

export async function createBlueskySession(options: {
  pdsUrl?: string;
  identifier: string;
  password: string;
  fetchImpl?: BlueskyFetchImpl;
}): Promise<BlueskySession> {
  const pdsUrl = normalizeBlueskyServiceUrl(
    options.pdsUrl,
    DEFAULT_BLUESKY_PDS_URL,
  );
  const identifier = (options.identifier || "").trim().replace(/^@+/, "");
  const password = options.password || "";

  if (!identifier || !password) {
    throw new Error("Bluesky identifier and app password are required.");
  }

  const fetchFn = resolveFetch(options.fetchImpl);
  let res: Response;
  try {
    res = await fetchFn(`${pdsUrl}/xrpc/com.atproto.server.createSession`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ identifier, password }),
    });
  } catch (err: any) {
    throw new Error(
      `Bluesky authentication request failed: ${redactSecret(err?.message || String(err), [password])}`,
    );
  }

  if (!res.ok) {
    throw await parseXrpcError(res, [password]);
  }

  const data = (await res.json()) as any;
  if (!data?.did || !data?.accessJwt) {
    throw new Error(
      "AT Protocol createSession response was missing did or accessJwt.",
    );
  }

  return {
    did: String(data.did),
    handle: String(data.handle || identifier),
    accessJwt: String(data.accessJwt),
    refreshJwt: data.refreshJwt ? String(data.refreshJwt) : undefined,
  };
}

export async function resolveBlueskyHandle(options: {
  serviceUrl?: string;
  handle: string;
  fetchImpl?: BlueskyFetchImpl;
}): Promise<string> {
  const serviceUrl = normalizeBlueskyServiceUrl(
    options.serviceUrl,
    DEFAULT_BLUESKY_APPVIEW_URL,
  );
  const handle = (options.handle || "").trim().replace(/^@+/, "").toLowerCase();
  if (!handle) {
    throw new Error("Bluesky handle is required.");
  }

  const fetchFn = resolveFetch(options.fetchImpl);
  const url = `${serviceUrl}/xrpc/com.atproto.identity.resolveHandle?handle=${encodeURIComponent(handle)}`;
  const res = await fetchFn(url, { method: "GET" });
  if (!res.ok) {
    throw await parseXrpcError(res, []);
  }

  const data = (await res.json()) as any;
  if (!data?.did) {
    throw new Error(`Could not resolve DID for handle: ${handle}`);
  }
  return String(data.did);
}

export async function getBlueskyProfile(options: {
  serviceUrl?: string;
  actor: string;
  accessJwt?: string;
  fetchImpl?: BlueskyFetchImpl;
}): Promise<Record<string, any>> {
  const serviceUrl = normalizeBlueskyServiceUrl(
    options.serviceUrl,
    DEFAULT_BLUESKY_APPVIEW_URL,
  );
  const actor = (options.actor || "").trim().replace(/^@+/, "");
  if (!actor) {
    throw new Error("Bluesky actor (handle or DID) is required.");
  }

  const headers: Record<string, string> = {};
  if (options.accessJwt) {
    headers.Authorization = `Bearer ${options.accessJwt}`;
  }

  const fetchFn = resolveFetch(options.fetchImpl);
  const url = `${serviceUrl}/xrpc/app.bsky.actor.getProfile?actor=${encodeURIComponent(actor)}`;
  const res = await fetchFn(url, { method: "GET", headers });
  if (!res.ok) {
    throw await parseXrpcError(res, [options.accessJwt]);
  }
  return (await res.json()) as Record<string, any>;
}

export async function getBlueskyPostThread(options: {
  appViewUrl?: string;
  uri: string;
  depth?: number;
  parentHeight?: number;
  fetchImpl?: BlueskyFetchImpl;
}): Promise<{ thread: BlueskyThreadNode }> {
  const appViewUrl = normalizeBlueskyServiceUrl(
    options.appViewUrl,
    DEFAULT_BLUESKY_APPVIEW_URL,
  );
  const normalized = normalizeBlueskyPostUri(options.uri);
  if (!normalized) {
    throw new Error(
      "A valid AT URI (at://...) or Bluesky post URL (https://bsky.app/profile/.../post/...) is required.",
    );
  }

  let effectiveUri = normalized;
  const parsed = parseAtUri(normalized);
  if (parsed && !parsed.repo.startsWith("did:")) {
    const resolvedDid = await resolveBlueskyHandle({
      serviceUrl: appViewUrl,
      handle: parsed.repo,
      fetchImpl: options.fetchImpl,
    });
    effectiveUri = `at://${resolvedDid}/${parsed.collection}/${parsed.rkey}`;
  }

  const params = new URLSearchParams({ uri: effectiveUri });
  if (typeof options.depth === "number" && Number.isFinite(options.depth)) {
    params.set(
      "depth",
      String(Math.max(0, Math.min(1000, Math.floor(options.depth)))),
    );
  }
  if (
    typeof options.parentHeight === "number" &&
    Number.isFinite(options.parentHeight)
  ) {
    params.set(
      "parentHeight",
      String(Math.max(0, Math.min(1000, Math.floor(options.parentHeight)))),
    );
  }

  const fetchFn = resolveFetch(options.fetchImpl);
  const res = await fetchFn(
    `${appViewUrl}/xrpc/app.bsky.feed.getPostThread?${params.toString()}`,
    { method: "GET" },
  );
  if (!res.ok) {
    throw await parseXrpcError(res, []);
  }
  return (await res.json()) as { thread: BlueskyThreadNode };
}

export async function getBlueskyAuthorFeed(options: {
  appViewUrl?: string;
  actor: string;
  limit?: number;
  cursor?: string;
  fetchImpl?: BlueskyFetchImpl;
}): Promise<{ feed: Array<Record<string, any>>; cursor?: string }> {
  const appViewUrl = normalizeBlueskyServiceUrl(
    options.appViewUrl,
    DEFAULT_BLUESKY_APPVIEW_URL,
  );
  const actor = (options.actor || "").trim().replace(/^@+/, "");
  if (!actor) {
    throw new Error("Bluesky actor (handle or DID) is required.");
  }

  const params = new URLSearchParams({ actor });
  if (typeof options.limit === "number" && Number.isFinite(options.limit)) {
    params.set(
      "limit",
      String(Math.max(1, Math.min(100, Math.floor(options.limit)))),
    );
  }
  if (options.cursor && options.cursor.trim()) {
    params.set("cursor", options.cursor.trim());
  }

  const fetchFn = resolveFetch(options.fetchImpl);
  const res = await fetchFn(
    `${appViewUrl}/xrpc/app.bsky.feed.getAuthorFeed?${params.toString()}`,
    { method: "GET" },
  );
  if (!res.ok) {
    throw await parseXrpcError(res, []);
  }
  return (await res.json()) as {
    feed: Array<Record<string, any>>;
    cursor?: string;
  };
}

export async function createBlueskyPost(options: {
  pdsUrl?: string;
  accessJwt: string;
  repo: string;
  text: string;
  langs?: string[];
  reply?: {
    root: { uri: string; cid: string };
    parent: { uri: string; cid: string };
  };
  embed?: Record<string, unknown>;
  createdAt?: string;
  fetchImpl?: BlueskyFetchImpl;
}): Promise<BlueskyPostRecordResult> {
  const pdsUrl = normalizeBlueskyServiceUrl(
    options.pdsUrl,
    DEFAULT_BLUESKY_PDS_URL,
  );
  const text = typeof options.text === "string" ? options.text : "";
  if (!text.trim()) {
    throw new Error("Post text is required.");
  }
  if (!options.accessJwt) {
    throw new Error("Bluesky accessJwt is required.");
  }
  if (!options.repo) {
    throw new Error("Bluesky repository (DID or handle) is required.");
  }

  const facets = detectLinkFacets(text);
  const record: Record<string, unknown> = {
    $type: "app.bsky.feed.post",
    text,
    createdAt: options.createdAt || new Date().toISOString(),
  };
  if (facets.length > 0) {
    record.facets = facets;
  }
  if (Array.isArray(options.langs) && options.langs.length > 0) {
    record.langs = options.langs;
  }
  if (options.reply) {
    record.reply = options.reply;
  }
  if (options.embed) {
    record.embed = options.embed;
  }

  const fetchFn = resolveFetch(options.fetchImpl);
  let res: Response;
  try {
    res = await fetchFn(`${pdsUrl}/xrpc/com.atproto.repo.createRecord`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${options.accessJwt}`,
      },
      body: JSON.stringify({
        repo: options.repo,
        collection: "app.bsky.feed.post",
        record,
      }),
    });
  } catch (err: any) {
    throw new Error(
      `Bluesky createPost failed: ${redactSecret(err?.message || String(err), [options.accessJwt])}`,
    );
  }

  if (!res.ok) {
    throw await parseXrpcError(res, [options.accessJwt]);
  }
  const data = (await res.json()) as any;
  return {
    uri: String(data.uri || ""),
    cid: String(data.cid || ""),
  };
}

export async function createSiteStandardDocument(options: {
  pdsUrl?: string;
  accessJwt: string;
  repo: string;
  site: string;
  path: string;
  title: string;
  description?: string;
  publishedAt?: string;
  updatedAt?: string;
  bskyPostRef?: { uri: string; cid: string };
  rkey?: string;
  fetchImpl?: BlueskyFetchImpl;
}): Promise<BlueskyPostRecordResult> {
  const pdsUrl = normalizeBlueskyServiceUrl(
    options.pdsUrl,
    DEFAULT_BLUESKY_PDS_URL,
  );
  if (!options.accessJwt) {
    throw new Error("Bluesky accessJwt is required.");
  }
  if (!options.repo) {
    throw new Error("Bluesky repository (DID or handle) is required.");
  }
  if (!options.site || !options.path || !options.title) {
    throw new Error(
      "site, path, and title are required for site.standard.document.",
    );
  }

  const endpoint = options.rkey
    ? "com.atproto.repo.putRecord"
    : "com.atproto.repo.createRecord";

  const record: Record<string, unknown> = {
    $type: "site.standard.document",
    site: options.site,
    path: options.path,
    title: options.title,
    publishedAt: options.publishedAt || new Date().toISOString(),
  };
  if (options.description) {
    record.description = options.description;
  }
  if (options.updatedAt) {
    record.updatedAt = options.updatedAt;
  }
  if (options.bskyPostRef) {
    record.bskyPostRef = options.bskyPostRef;
  }

  const payload: Record<string, unknown> = {
    repo: options.repo,
    collection: "site.standard.document",
    record,
  };
  if (options.rkey) {
    payload.rkey = options.rkey;
  }

  const fetchFn = resolveFetch(options.fetchImpl);
  let res: Response;
  try {
    res = await fetchFn(`${pdsUrl}/xrpc/${endpoint}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${options.accessJwt}`,
      },
      body: JSON.stringify(payload),
    });
  } catch (err: any) {
    throw new Error(
      `Bluesky publish document failed: ${redactSecret(err?.message || String(err), [options.accessJwt])}`,
    );
  }

  if (!res.ok) {
    throw await parseXrpcError(res, [options.accessJwt]);
  }
  const data = (await res.json()) as any;
  return {
    uri: String(data.uri || ""),
    cid: String(data.cid || ""),
  };
}

export async function deleteBlueskyRecord(options: {
  pdsUrl?: string;
  accessJwt: string;
  repo: string;
  collection: string;
  rkey: string;
  fetchImpl?: BlueskyFetchImpl;
}): Promise<void> {
  const pdsUrl = normalizeBlueskyServiceUrl(
    options.pdsUrl,
    DEFAULT_BLUESKY_PDS_URL,
  );
  if (!options.accessJwt) {
    throw new Error("Bluesky accessJwt is required.");
  }
  if (!options.repo || !options.collection || !options.rkey) {
    throw new Error(
      "repo, collection, and rkey are required to delete a record.",
    );
  }

  const fetchFn = resolveFetch(options.fetchImpl);
  let res: Response;
  try {
    res = await fetchFn(`${pdsUrl}/xrpc/com.atproto.repo.deleteRecord`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${options.accessJwt}`,
      },
      body: JSON.stringify({
        repo: options.repo,
        collection: options.collection,
        rkey: options.rkey,
      }),
    });
  } catch (err: any) {
    throw new Error(
      `Bluesky deleteRecord failed: ${redactSecret(err?.message || String(err), [options.accessJwt])}`,
    );
  }

  if (!res.ok) {
    throw await parseXrpcError(res, [options.accessJwt]);
  }
}

export async function listBlueskyNotifications(options: {
  pdsUrl?: string;
  accessJwt: string;
  limit?: number;
  cursor?: string;
  fetchImpl?: BlueskyFetchImpl;
}): Promise<{ notifications: Array<Record<string, any>>; cursor?: string }> {
  const pdsUrl = normalizeBlueskyServiceUrl(
    options.pdsUrl,
    DEFAULT_BLUESKY_PDS_URL,
  );
  if (!options.accessJwt) {
    throw new Error("Bluesky accessJwt is required.");
  }

  const params = new URLSearchParams();
  if (typeof options.limit === "number" && Number.isFinite(options.limit)) {
    params.set(
      "limit",
      String(Math.max(1, Math.min(100, Math.floor(options.limit)))),
    );
  }
  if (options.cursor && options.cursor.trim()) {
    params.set("cursor", options.cursor.trim());
  }

  const query = params.toString();
  const url = `${pdsUrl}/xrpc/app.bsky.notification.listNotifications${query ? `?${query}` : ""}`;
  const fetchFn = resolveFetch(options.fetchImpl);
  let res: Response;
  try {
    res = await fetchFn(url, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${options.accessJwt}`,
      },
    });
  } catch (err: any) {
    throw new Error(
      `Bluesky listNotifications failed: ${redactSecret(err?.message || String(err), [options.accessJwt])}`,
    );
  }

  if (!res.ok) {
    throw await parseXrpcError(res, [options.accessJwt]);
  }
  return (await res.json()) as {
    notifications: Array<Record<string, any>>;
    cursor?: string;
  };
}
