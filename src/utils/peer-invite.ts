/**
 * ShadowClaw — Compact P2P Invite Bundles & ICE Server Parsing
 *
 * Encodes/decodes versioned `?join=` invite bundles using gzip + base64url
 * (via CompressionStream when available, Node zlib fallback in Node, or raw
 * base64url fallback) with strict validation and zip-bomb size caps.
 *
 * Zero static Node imports — safe for browser, worker, and Node bundles.
 */

import { computeSha256 } from "./crypto.js";
import { base64UrlToBytes, bytesToBase64Url } from "./url-file-param.js";

export const INVITE_BUNDLE_VERSION = 1;
export const MAX_INVITE_ENCODED_LENGTH = 24_576;
export const MAX_INVITE_DECOMPRESSED_BYTES = 32_768;
export const INVITE_SECRET_BYTES = 32; // 256-bit entropy -> 128-bit PQ security (Grover)

export type PeerInviteType = "peer" | "room" | "folder" | "call" | "sdp";

const VALID_INVITE_TYPES: ReadonlySet<PeerInviteType> = new Set([
  "peer",
  "room",
  "folder",
  "call",
  "sdp",
]);

const VALID_ICE_SCHEMES = /^(stun|stuns|turn|turns):/i;

export interface PeerInviteServerConfig {
  host: string;
  port?: number;
  path?: string;
  secure?: boolean;
}

export interface PeerInviteBundle {
  v: 1;
  type: PeerInviteType;
  id: string;
  host?: string;
  name?: string;
  pubkey?: string;
  alg?: string;
  k?: string;
  pw?: boolean;
  suite?: string;
  server?: PeerInviteServerConfig;
  ice?: RTCIceServer[];
  token?: string;
  sdp?: string;
  wt?: string[];
  nostr?: string[];
  peers?: string[];
}

function getNodeBuiltin(name: string): any {
  try {
    if (
      typeof process !== "undefined" &&
      typeof (process as any).getBuiltinModule === "function"
    ) {
      return (process as any).getBuiltinModule(name);
    }
  } catch {
    // ignore
  }
  return undefined;
}

function getRandomBytes(length: number): Uint8Array {
  const out = new Uint8Array(length);
  const webCrypto = globalThis.crypto;
  if (webCrypto && typeof webCrypto.getRandomValues === "function") {
    webCrypto.getRandomValues(out);
    return out;
  }
  const nodeCrypto = getNodeBuiltin("node:crypto");
  if (nodeCrypto && typeof nodeCrypto.randomBytes === "function") {
    const buf = nodeCrypto.randomBytes(length);
    out.set(buf);
    return out;
  }
  throw new Error(
    "Secure random generator is not available in this environment",
  );
}

function decodeStrictBase64Url(input: string): Uint8Array {
  if (!input || !/^[A-Za-z0-9_-]+$/.test(input)) {
    throw new Error("Invalid base64url encoding");
  }
  return base64UrlToBytes(input);
}

/**
 * Generate a 32-byte (256-bit, PQ-safe against Grover's algorithm) random
 * invite secret encoded as unpadded base64url (43 chars).
 */
export function generateInviteSecret(): string {
  return bytesToBase64Url(getRandomBytes(INVITE_SECRET_BYTES));
}

function validateServerConfig(raw: unknown): PeerInviteServerConfig {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Invalid server config");
  }
  const obj = raw as Record<string, unknown>;
  const host = typeof obj.host === "string" ? obj.host.trim() : "";
  if (
    !host ||
    host.includes("://") ||
    /\s/.test(host) ||
    host.includes("/") ||
    host.includes("?") ||
    host.includes("#")
  ) {
    throw new Error("Invalid server host");
  }

  const out: PeerInviteServerConfig = { host };
  if (obj.port !== undefined) {
    if (
      typeof obj.port !== "number" ||
      !Number.isInteger(obj.port) ||
      obj.port < 1 ||
      obj.port > 65_535
    ) {
      throw new Error("Invalid server port");
    }
    out.port = obj.port;
  }
  if (obj.path !== undefined) {
    if (typeof obj.path !== "string") {
      throw new Error("Invalid server path");
    }
    const p = obj.path.trim();
    if (p) {
      out.path = p;
    }
  }
  if (obj.secure !== undefined) {
    if (typeof obj.secure !== "boolean") {
      throw new Error("Invalid server secure flag");
    }
    out.secure = obj.secure;
  }
  return out;
}

function validateWssEndpointArray(
  raw: unknown,
  field: string,
  maxItems = 6,
): string[] {
  if (!Array.isArray(raw)) {
    throw new Error(`Invalid invite bundle field: ${field} must be an array`);
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") {
      throw new Error(`Invalid invite bundle ${field} entry`);
    }
    const clean = item.trim();
    if (!clean) {
      throw new Error(`Invalid empty invite bundle ${field} entry`);
    }
    let parsed: URL;
    try {
      parsed = new URL(clean);
    } catch {
      throw new Error(`Invalid invite bundle ${field} URL: ${clean}`);
    }
    if (parsed.protocol !== "wss:") {
      throw new Error(
        `Invalid invite bundle ${field} URL (must use wss://): ${clean}`,
      );
    }
    const normalized = parsed.toString();
    if (!seen.has(normalized)) {
      seen.add(normalized);
      out.push(normalized);
      if (out.length >= maxItems) {
        break;
      }
    }
  }
  return out;
}

function validatePeerIdArray(raw: unknown, maxItems = 8): string[] {
  if (!Array.isArray(raw)) {
    throw new Error("Invalid invite bundle field: peers must be an array");
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") {
      throw new Error("Invalid invite bundle peers entry");
    }
    const clean = item.trim();
    if (!clean) {
      continue;
    }
    if (!seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
      if (out.length >= maxItems) {
        break;
      }
    }
  }
  return out;
}

export function isPrivateOrLocalHost(hostname: string): boolean {
  const host = (hostname || "")
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
  if (!host) {
    return true;
  }
  if (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "::1" ||
    host === "0.0.0.0" ||
    host.endsWith(".local") ||
    host.endsWith(".localhost")
  ) {
    return true;
  }
  if (
    host.startsWith("fc") ||
    host.startsWith("fd") ||
    host.startsWith("fe80:")
  ) {
    return true;
  }
  const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const a = Number(ipv4[1]);
    const b = Number(ipv4[2]);
    if (a === 10 || a === 127) {
      return true;
    }
    if (a === 192 && b === 168) {
      return true;
    }
    if (a === 169 && b === 254) {
      return true;
    }
    if (a === 172 && b >= 16 && b <= 31) {
      return true;
    }
  }
  return false;
}

/**
 * Prefer a configured public HTTPS deployment (e.g. GitHub Pages `branding.siteUrl`)
 * when sharing invite links from a local/LAN origin, keeping public origins as-is
 * and falling back to the current origin when no public site URL is configured.
 */
export function resolveShareBaseUrl(
  currentHref: string,
  configuredSiteUrl?: string | null,
): string {
  let current: URL;
  try {
    current = new URL(currentHref);
  } catch {
    return "";
  }

  if (!isPrivateOrLocalHost(current.hostname)) {
    return `${current.origin}${current.pathname}`;
  }

  if (configuredSiteUrl && typeof configuredSiteUrl === "string") {
    try {
      const site = new URL(configuredSiteUrl.trim());
      if (site.protocol === "https:" && !isPrivateOrLocalHost(site.hostname)) {
        return `${site.origin}${site.pathname}`;
      }
    } catch {
      // ignore invalid configured siteUrl and fall back to current origin
    }
  }

  return `${current.origin}${current.pathname}`;
}

function validateIceServerArray(raw: unknown, maxItems = 8): RTCIceServer[] {
  if (!Array.isArray(raw)) {
    throw new Error("Invalid invite bundle field: ice must be an array");
  }
  const out: RTCIceServer[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new Error("Invalid invite bundle ice entry");
    }
    const obj = entry as Record<string, unknown>;
    const urls = Array.isArray(obj.urls)
      ? obj.urls.map((u) => {
          if (typeof u !== "string") {
            throw new Error("Invalid invite bundle ice URL entry");
          }
          return validateIceUrl(u);
        })
      : typeof obj.urls === "string"
        ? validateIceUrl(obj.urls)
        : (() => {
            throw new Error("Invite bundle ice entry requires urls");
          })();

    const clean: RTCIceServer = { urls };
    if (obj.username !== undefined) {
      if (typeof obj.username !== "string") {
        throw new Error("Invalid invite bundle ice username");
      }
      if (obj.username) {
        clean.username = obj.username;
      }
    }
    if (obj.credential !== undefined) {
      if (typeof obj.credential !== "string") {
        throw new Error("Invalid invite bundle ice credential");
      }
      if (obj.credential) {
        clean.credential = obj.credential;
      }
    }
    out.push(clean);
    if (out.length >= maxItems) {
      break;
    }
  }
  return out;
}

export function validatePeerInviteBundle(raw: unknown): PeerInviteBundle {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Invalid invite bundle");
  }
  const obj = raw as Record<string, unknown>;
  if (obj.v !== INVITE_BUNDLE_VERSION) {
    throw new Error(`Unsupported invite bundle version: ${String(obj.v)}`);
  }
  if (
    typeof obj.type !== "string" ||
    !VALID_INVITE_TYPES.has(obj.type as PeerInviteType)
  ) {
    throw new Error(`Unknown invite bundle type: ${String(obj.type)}`);
  }
  const id = typeof obj.id === "string" ? obj.id.trim() : "";
  if (!id) {
    throw new Error("Invite bundle requires a non-empty id");
  }

  const bundle: PeerInviteBundle = {
    v: 1,
    type: obj.type as PeerInviteType,
    id,
  };

  for (const key of [
    "host",
    "name",
    "pubkey",
    "alg",
    "k",
    "suite",
    "token",
    "sdp",
  ] as const) {
    const val = obj[key];
    if (val !== undefined) {
      if (typeof val !== "string") {
        throw new Error(`Invalid invite bundle field: ${key}`);
      }
      bundle[key] = val;
    }
  }

  if (obj.pw !== undefined) {
    if (typeof obj.pw !== "boolean") {
      throw new Error("Invalid invite bundle field: pw must be a boolean");
    }
    bundle.pw = obj.pw;
  }

  if (obj.server !== undefined) {
    bundle.server = validateServerConfig(obj.server);
  }

  if (obj.ice !== undefined) {
    const ice = validateIceServerArray(obj.ice);
    if (ice.length > 0) {
      bundle.ice = ice;
    }
  }

  if (obj.wt !== undefined) {
    const wt = validateWssEndpointArray(obj.wt, "wt");
    if (wt.length > 0) {
      bundle.wt = wt;
    }
  }

  if (obj.nostr !== undefined) {
    const nostr = validateWssEndpointArray(obj.nostr, "nostr");
    if (nostr.length > 0) {
      bundle.nostr = nostr;
    }
  }

  if (obj.peers !== undefined) {
    const peers = validatePeerIdArray(obj.peers);
    if (peers.length > 0) {
      bundle.peers = peers;
    }
  }

  return bundle;
}

async function gzipBytes(bytes: Uint8Array): Promise<Uint8Array | null> {
  if (typeof CompressionStream === "function") {
    try {
      const stream = new Blob([bytes as BlobPart])
        .stream()
        .pipeThrough(new CompressionStream("gzip"));
      const buf = await new Response(stream).arrayBuffer();
      return new Uint8Array(buf);
    } catch {
      // fall through to Node zlib fallback
    }
  }

  const zlib = getNodeBuiltin("node:zlib");
  if (zlib && typeof zlib.gzipSync === "function") {
    const compressed = zlib.gzipSync(bytes);
    return new Uint8Array(
      compressed.buffer,
      compressed.byteOffset,
      compressed.byteLength,
    );
  }

  return null;
}

async function gunzipBytesBounded(
  bytes: Uint8Array,
  maxBytes: number,
): Promise<Uint8Array> {
  if (typeof DecompressionStream === "function") {
    const stream = new Blob([bytes as BlobPart])
      .stream()
      .pipeThrough(new DecompressionStream("gzip"));
    const reader = stream.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;

    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        break;
      }
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error("Invite bundle exceeds decompressed size limit");
      }
      chunks.push(value);
    }

    const out = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      out.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return out;
  }

  const zlib = getNodeBuiltin("node:zlib");
  if (zlib && typeof zlib.gunzipSync === "function") {
    try {
      const outBuf = zlib.gunzipSync(bytes, { maxOutputLength: maxBytes });
      return new Uint8Array(
        outBuf.buffer,
        outBuf.byteOffset,
        outBuf.byteLength,
      );
    } catch (err: any) {
      if (
        err?.code === "ERR_BUFFER_TOO_LARGE" ||
        /larger than|maxOutputLength/i.test(String(err?.message || ""))
      ) {
        throw new Error("Invite bundle exceeds decompressed size limit");
      }
      throw err;
    }
  }

  throw new Error("Gzip decompression is not available in this environment");
}

export async function encodePeerInvite(
  bundle: PeerInviteBundle,
  options: { forceRaw?: boolean } = {},
): Promise<string> {
  const validated = validatePeerInviteBundle(bundle);
  const rawBytes = new TextEncoder().encode(JSON.stringify(validated));

  if (rawBytes.byteLength > MAX_INVITE_DECOMPRESSED_BYTES) {
    throw new Error("Invite bundle exceeds maximum payload size");
  }

  let encoded: string;
  if (options.forceRaw) {
    encoded = `raw.${bytesToBase64Url(rawBytes)}`;
  } else {
    const gz = await gzipBytes(rawBytes);
    encoded = gz
      ? `gz.${bytesToBase64Url(gz)}`
      : `raw.${bytesToBase64Url(rawBytes)}`;
  }

  if (encoded.length > MAX_INVITE_ENCODED_LENGTH) {
    throw new Error("Encoded invite bundle exceeds maximum length");
  }
  return encoded;
}

export async function decodePeerInvite(
  encoded: string,
): Promise<PeerInviteBundle> {
  if (typeof encoded !== "string" || !encoded) {
    throw new Error("Invalid invite bundle format");
  }
  const trimmed = encoded.trim();
  if (trimmed.length > MAX_INVITE_ENCODED_LENGTH) {
    throw new Error("Encoded invite bundle exceeds maximum length");
  }

  let jsonBytes: Uint8Array;
  if (trimmed.startsWith("gz.")) {
    const compressed = decodeStrictBase64Url(trimmed.slice(3));
    jsonBytes = await gunzipBytesBounded(
      compressed,
      MAX_INVITE_DECOMPRESSED_BYTES,
    );
  } else if (trimmed.startsWith("raw.")) {
    jsonBytes = decodeStrictBase64Url(trimmed.slice(4));
    if (jsonBytes.byteLength > MAX_INVITE_DECOMPRESSED_BYTES) {
      throw new Error("Invite bundle exceeds decompressed size limit");
    }
  } else {
    throw new Error(
      "Invalid invite bundle format: expected gz. or raw. prefix",
    );
  }

  const parsed = JSON.parse(new TextDecoder().decode(jsonBytes));
  return validatePeerInviteBundle(parsed);
}

/**
 * Build a shareable `?join=<bundle>` URL preserving the base URL's origin and pathname.
 */
export async function buildPeerInviteUrl(
  baseUrl: string,
  bundle: PeerInviteBundle,
): Promise<string> {
  const url = new URL(baseUrl);
  const encoded = await encodePeerInvite(bundle);
  url.search = "";
  url.searchParams.set("join", encoded);
  return url.toString();
}

/**
 * Parse a `?join=`, legacy `?peer=`, or legacy `?room=&host=&name=` URL into a
 * normalized {@link PeerInviteBundle}. Returns `null` when no join params exist.
 */
export async function parseJoinUrl(
  rawUrl: string,
): Promise<PeerInviteBundle | null> {
  const url = new URL(rawUrl);
  const joinParam = url.searchParams.get("join");
  if (joinParam) {
    return decodePeerInvite(joinParam);
  }

  const peerParam = url.searchParams.get("peer")?.trim();
  if (peerParam) {
    return {
      v: 1,
      type: "peer",
      id: peerParam,
    };
  }

  const roomParam = url.searchParams.get("room")?.trim();
  const hostParam = url.searchParams.get("host")?.trim();
  if (roomParam && hostParam) {
    const nameParam = url.searchParams.get("name")?.trim();
    const bundle: PeerInviteBundle = {
      v: 1,
      type: "room",
      id: roomParam,
      host: hostParam,
    };
    if (nameParam) {
      bundle.name = nameParam;
    }
    return bundle;
  }

  return null;
}

/**
 * Derive an opaque 20-byte (40 lowercase hex chars) WebTorrent-compatible
 * `info_hash` from a topic ID and secret key so trackers cannot enumerate swarms.
 */
export async function deriveRendezvousInfoHash(
  topicId: string,
  secretK: string,
): Promise<string> {
  const digestHex = await computeSha256(
    `shadowclaw-rv-v1:${topicId}:${secretK}`,
  );
  return digestHex.slice(0, 40).toLowerCase();
}

function validateIceUrl(url: string): string {
  const clean = url.trim();
  if (!clean || !VALID_ICE_SCHEMES.test(clean)) {
    throw new Error(`Invalid ICE server URL: ${clean || "(empty)"}`);
  }
  return clean;
}

/**
 * Parse user-supplied ICE server configuration from either a JSON
 * `RTCIceServer[]` array or comma/newline-separated `stun:`/`turn:` URLs.
 */
export function parseIceServersInput(raw: string): RTCIceServer[] {
  const trimmed = (raw || "").trim();
  if (!trimmed) {
    return [];
  }

  if (trimmed.startsWith("[")) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      throw new Error("Invalid ICE server JSON array");
    }
    if (!Array.isArray(parsed)) {
      throw new Error("Invalid ICE server configuration: expected an array");
    }
    return parsed.map((entry) => {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
        throw new Error("Invalid ICE server entry");
      }
      const obj = entry as Record<string, unknown>;
      const urls = Array.isArray(obj.urls)
        ? obj.urls.map((u) => {
            if (typeof u !== "string") {
              throw new Error("Invalid ICE server URL entry");
            }
            return validateIceUrl(u);
          })
        : typeof obj.urls === "string"
          ? validateIceUrl(obj.urls)
          : (() => {
              throw new Error("ICE server entry requires urls");
            })();

      const out: RTCIceServer = { urls };
      if (typeof obj.username === "string" && obj.username) {
        out.username = obj.username;
      }
      if (typeof obj.credential === "string" && obj.credential) {
        out.credential = obj.credential;
      }
      return out;
    });
  }

  return trimmed
    .split(/[\r\n,]+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((url) => ({ urls: validateIceUrl(url) }));
}

/**
 * Format `RTCIceServer[]` for display inside a Settings `<textarea>`.
 * Uses compact line-per-URL format when no credentials are present, or pretty
 * JSON when usernames/credentials/array URLs are configured.
 */
export function formatIceServersInput(servers: RTCIceServer[]): string {
  if (!Array.isArray(servers) || servers.length === 0) {
    return "";
  }
  const hasRichConfig = servers.some(
    (s) =>
      Array.isArray(s.urls) || Boolean(s.username) || Boolean(s.credential),
  );
  if (hasRichConfig) {
    return JSON.stringify(servers, null, 2);
  }
  return servers.map((s) => String(s.urls)).join("\n");
}
