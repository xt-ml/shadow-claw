/**
 * ShadowClaw — Room Pre-Shared Keys, PBKDF2 Passphrases & Media Frame E2EE
 *
 * Zero external dependencies — uses native WebCrypto (browser + Node fallback)
 * for:
 * - Room master key derivation (256-bit PQ-safe `k`, optional human passphrase
 *   stretched with PBKDF2-SHA-256 @ 600k iterations, or both combined via HKDF)
 * - Challenge-response room admission proofs (HMAC-SHA-256, constant-time verify)
 * - Layer-2 room message / A2UI / synced-folder AES-256-GCM encryption (AAD-bound)
 * - Optional WebRTC Encoded Transform frame encryption for voice/video/screenshare
 *   with graceful degradation when `createEncodedStreams` is unavailable.
 */

import { base64UrlToBytes, bytesToBase64Url } from "../utils/url-file-param.js";

export const ROOM_PBKDF2_ITERATIONS = 600_000;
export const ROOM_KEY_BYTES = 32; // 256-bit -> 128-bit PQ security (Grover)
const ROOM_IV_BYTES = 12;

export interface EncryptedRoomEnvelope {
  v: 1;
  alg: "aes-256-gcm";
  iv: string; // base64url
  ct: string; // base64url
}

export interface DeriveRoomKeyOptions {
  roomId: string;
  inviteKey?: string;
  passphrase?: string;
  pbkdf2Iterations?: number;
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

function getSubtle(): SubtleCrypto {
  const subtle =
    globalThis.crypto?.subtle ??
    (globalThis as any).window?.crypto?.subtle ??
    getNodeBuiltin("node:crypto")?.webcrypto?.subtle;
  if (!subtle) {
    throw new Error("crypto.subtle is not available in this environment");
  }
  return subtle;
}

function getRandomBytes(length: number): Uint8Array {
  const out = new Uint8Array(length);
  if (globalThis.crypto?.getRandomValues) {
    globalThis.crypto.getRandomValues(out);
    return out;
  }
  const nodeCrypto = getNodeBuiltin("node:crypto");
  if (nodeCrypto?.randomBytes) {
    out.set(nodeCrypto.randomBytes(length));
    return out;
  }
  throw new Error("Secure random generator is not available");
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  ) as ArrayBuffer;
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.byteLength; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

export function roomKeyToSecretString(keyBytes: Uint8Array): string {
  if (
    !(keyBytes instanceof Uint8Array) ||
    keyBytes.byteLength !== ROOM_KEY_BYTES
  ) {
    throw new Error(`Room key must be ${ROOM_KEY_BYTES} bytes`);
  }
  return bytesToBase64Url(keyBytes);
}

export function secretStringToRoomKey(secret: string): Uint8Array {
  if (typeof secret !== "string" || !/^[A-Za-z0-9_-]+$/.test(secret.trim())) {
    throw new Error("Invalid room key encoding");
  }
  const bytes = base64UrlToBytes(secret.trim());
  if (bytes.byteLength !== ROOM_KEY_BYTES) {
    throw new Error(`Room key must be ${ROOM_KEY_BYTES} bytes`);
  }
  return bytes;
}

/**
 * Derive a 32-byte (256-bit) room master key from a high-entropy invite key,
 * a human passphrase stretched with PBKDF2-SHA-256, or both combined via HKDF.
 */
export async function deriveRoomKeyBytes(
  opts: DeriveRoomKeyOptions,
): Promise<Uint8Array> {
  const roomId = (opts.roomId || "").trim();
  if (!roomId) {
    throw new Error("roomId is required to derive a room key");
  }

  const inviteKey = (opts.inviteKey || "").trim();
  const passphrase = typeof opts.passphrase === "string" ? opts.passphrase : "";
  if (!inviteKey && !passphrase) {
    throw new Error("Either inviteKey or passphrase is required");
  }

  const subtle = getSubtle();
  const encoder = new TextEncoder();
  const parts: Uint8Array[] = [];

  if (inviteKey) {
    parts.push(encoder.encode(inviteKey));
  }

  if (passphrase) {
    const iterations = opts.pbkdf2Iterations ?? ROOM_PBKDF2_ITERATIONS;
    const pwKey = await subtle.importKey(
      "raw",
      toArrayBuffer(encoder.encode(passphrase)),
      "PBKDF2",
      false,
      ["deriveBits"],
    );
    const derivedBits = await subtle.deriveBits(
      {
        name: "PBKDF2",
        hash: "SHA-256",
        salt: toArrayBuffer(encoder.encode(`shadowclaw-room-pw-v1:${roomId}`)),
        iterations,
      },
      pwKey,
      ROOM_KEY_BYTES * 8,
    );
    parts.push(new Uint8Array(derivedBits));
  }

  const totalLen = parts.reduce((sum, p) => sum + p.byteLength, 0);
  const ikm = new Uint8Array(totalLen);
  let offset = 0;
  for (const part of parts) {
    ikm.set(part, offset);
    offset += part.byteLength;
  }

  const hkdfBase = await subtle.importKey(
    "raw",
    toArrayBuffer(ikm),
    "HKDF",
    false,
    ["deriveBits"],
  );
  const masterBits = await subtle.deriveBits(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: toArrayBuffer(encoder.encode(`shadowclaw-room-key-v1:${roomId}`)),
      info: toArrayBuffer(encoder.encode("shadowclaw-room-master-v1")),
    },
    hkdfBase,
    ROOM_KEY_BYTES * 8,
  );
  return new Uint8Array(masterBits);
}

/**
 * Derive a 32-byte (256-bit) 1-on-1 peer session key domain-separated from rooms.
 */
export async function derivePeerSessionKey(opts: {
  hostPeerId: string;
  inviteKey?: string;
  passphrase?: string;
  pbkdf2Iterations?: number;
}): Promise<Uint8Array> {
  const hostId = (opts.hostPeerId || "").trim();
  if (!hostId) {
    throw new Error("hostPeerId is required to derive a peer session key");
  }
  return deriveRoomKeyBytes({
    roomId: `peer-invite:${hostId}`,
    inviteKey: opts.inviteKey,
    passphrase: opts.passphrase,
    pbkdf2Iterations: opts.pbkdf2Iterations,
  });
}

/**
 * Compute a non-secret 16-char hex identifier for an invite key so joining peers
 * can tell a host which pending session key they are proving without transmitting it.
 */
export async function computePeerInviteKeyId(
  inviteKey: string,
): Promise<string> {
  const clean = (inviteKey || "").trim();
  if (!clean) {
    throw new Error("inviteKey is required to compute a key id");
  }
  const subtle = getSubtle();
  const digest = await subtle.digest(
    "SHA-256",
    toArrayBuffer(
      new TextEncoder().encode(`shadowclaw-peer-key-id-v1:${clean}`),
    ),
  );
  const bytes = new Uint8Array(digest);
  let hex = "";
  for (let i = 0; i < 8; i++) {
    hex += bytes[i].toString(16).padStart(2, "0");
  }
  return hex;
}

/**
 * Canonical order-independent pair ID used as AES-256-GCM AAD on 1-on-1 links.
 */
export function canonicalPeerPairId(peerA: string, peerB: string): string {
  return [peerA.trim(), peerB.trim()].sort().join(":");
}

/**
 * Compute an HMAC-SHA-256 room admission proof without exposing the room key or passphrase.
 */
export async function computeRoomAdmissionProof(
  roomKey: Uint8Array,
  roomId: string,
  peerId: string,
  nonce: string,
): Promise<string> {
  const subtle = getSubtle();
  const key = await subtle.importKey(
    "raw",
    toArrayBuffer(roomKey),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const data = new TextEncoder().encode(
    `shadowclaw-room-auth-v1:${roomId}:${peerId}:${nonce}`,
  );
  const mac = await subtle.sign("HMAC", key, toArrayBuffer(data));
  return bytesToBase64Url(new Uint8Array(mac));
}

export async function verifyRoomAdmissionProof(
  roomKey: Uint8Array,
  roomId: string,
  peerId: string,
  nonce: string,
  proof: string,
): Promise<boolean> {
  if (typeof proof !== "string" || !/^[A-Za-z0-9_-]+$/.test(proof.trim())) {
    return false;
  }
  try {
    const expectedB64 = await computeRoomAdmissionProof(
      roomKey,
      roomId,
      peerId,
      nonce,
    );
    const actual = base64UrlToBytes(proof.trim());
    const expected = base64UrlToBytes(expectedB64);
    return constantTimeEqual(actual, expected);
  } catch {
    return false;
  }
}

async function importRoomAesKey(roomKey: Uint8Array): Promise<CryptoKey> {
  const subtle = getSubtle();
  return subtle.importKey(
    "raw",
    toArrayBuffer(roomKey),
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

export async function encryptRoomPayload(
  roomKey: Uint8Array,
  roomId: string,
  payload: unknown,
): Promise<EncryptedRoomEnvelope> {
  const subtle = getSubtle();
  const key = await importRoomAesKey(roomKey);
  const iv = getRandomBytes(ROOM_IV_BYTES);
  const plaintext = new TextEncoder().encode(JSON.stringify(payload));
  const aad = new TextEncoder().encode(`shadowclaw-room-v1:${roomId}`);

  const ct = await subtle.encrypt(
    {
      name: "AES-GCM",
      iv: toArrayBuffer(iv),
      additionalData: toArrayBuffer(aad),
    },
    key,
    toArrayBuffer(plaintext),
  );

  return {
    v: 1,
    alg: "aes-256-gcm",
    iv: bytesToBase64Url(iv),
    ct: bytesToBase64Url(new Uint8Array(ct)),
  };
}

export async function decryptRoomPayload<T = unknown>(
  roomKey: Uint8Array,
  roomId: string,
  envelope: EncryptedRoomEnvelope,
): Promise<T> {
  if (
    !envelope ||
    envelope.v !== 1 ||
    envelope.alg !== "aes-256-gcm" ||
    typeof envelope.iv !== "string" ||
    typeof envelope.ct !== "string"
  ) {
    throw new Error("Invalid encrypted room envelope");
  }
  const subtle = getSubtle();
  const key = await importRoomAesKey(roomKey);
  const iv = base64UrlToBytes(envelope.iv);
  const ct = base64UrlToBytes(envelope.ct);
  const aad = new TextEncoder().encode(`shadowclaw-room-v1:${roomId}`);

  const pt = await subtle.decrypt(
    {
      name: "AES-GCM",
      iv: toArrayBuffer(iv),
      additionalData: toArrayBuffer(aad),
    },
    key,
    toArrayBuffer(ct),
  );
  return JSON.parse(new TextDecoder().decode(new Uint8Array(pt))) as T;
}

// =============================================================================
// Optional WebRTC Encoded Transform Media Frame Encryption
// =============================================================================

export function supportsEncodedMediaTransform(): boolean {
  if (typeof TransformStream === "undefined") {
    return false;
  }
  const proto =
    typeof RTCRtpSender !== "undefined" ? RTCRtpSender.prototype : null;
  return Boolean(
    proto && typeof (proto as any).createEncodedStreams === "function",
  );
}

export async function importMediaFrameKey(
  roomKey: Uint8Array,
): Promise<CryptoKey> {
  const subtle = getSubtle();
  const base = await subtle.importKey(
    "raw",
    toArrayBuffer(roomKey),
    "HKDF",
    false,
    ["deriveKey"],
  );
  return subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: toArrayBuffer(new TextEncoder().encode("shadowclaw-media-e2ee-v1")),
      info: toArrayBuffer(new TextEncoder().encode("aes-256-gcm-frame")),
    },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

/**
 * Encrypt an encoded WebRTC media frame while keeping an optional unencrypted
 * codec header prefix intact so browser packetizers continue to function.
 */
export async function encryptMediaFrame(
  key: CryptoKey,
  frameData: Uint8Array,
  unencryptedHeaderBytes = 0,
): Promise<Uint8Array> {
  const subtle = getSubtle();
  const headerLen = Math.min(
    Math.max(0, unencryptedHeaderBytes),
    frameData.byteLength,
  );
  const header = frameData.subarray(0, headerLen);
  const body = frameData.subarray(headerLen);
  const iv = getRandomBytes(ROOM_IV_BYTES);

  const encrypted = new Uint8Array(
    await subtle.encrypt(
      {
        name: "AES-GCM",
        iv: toArrayBuffer(iv),
        ...(headerLen > 0 ? { additionalData: toArrayBuffer(header) } : {}),
      },
      key,
      toArrayBuffer(body),
    ),
  );

  const out = new Uint8Array(headerLen + ROOM_IV_BYTES + encrypted.byteLength);
  out.set(header, 0);
  out.set(iv, headerLen);
  out.set(encrypted, headerLen + ROOM_IV_BYTES);
  return out;
}

export async function decryptMediaFrame(
  key: CryptoKey,
  encryptedFrame: Uint8Array,
  unencryptedHeaderBytes = 0,
): Promise<Uint8Array> {
  const subtle = getSubtle();
  const headerLen = Math.max(0, unencryptedHeaderBytes);
  if (encryptedFrame.byteLength < headerLen + ROOM_IV_BYTES + 16) {
    throw new Error("Encrypted media frame is too short");
  }
  const header = encryptedFrame.subarray(0, headerLen);
  const iv = encryptedFrame.subarray(headerLen, headerLen + ROOM_IV_BYTES);
  const ct = encryptedFrame.subarray(headerLen + ROOM_IV_BYTES);

  const decrypted = new Uint8Array(
    await subtle.decrypt(
      {
        name: "AES-GCM",
        iv: toArrayBuffer(iv),
        ...(headerLen > 0 ? { additionalData: toArrayBuffer(header) } : {}),
      },
      key,
      toArrayBuffer(ct),
    ),
  );

  const out = new Uint8Array(headerLen + decrypted.byteLength);
  out.set(header, 0);
  out.set(decrypted, headerLen);
  return out;
}

/**
 * Attach AES-256-GCM frame encryption transforms to all senders/receivers of an
 * `RTCPeerConnection` when supported. Gracefully degrades (no-op) otherwise.
 */
export async function attachMediaFrameEncryption(
  pc: RTCPeerConnection | undefined,
  roomKey: Uint8Array,
): Promise<{ active: boolean; transformedStreams: number }> {
  if (!pc || !supportsEncodedMediaTransform()) {
    return { active: false, transformedStreams: 0 };
  }

  let transformedStreams = 0;
  try {
    const frameKey = await importMediaFrameKey(roomKey);

    for (const sender of pc.getSenders?.() ?? []) {
      const s = sender as any;
      if (s._scE2eeAttached || typeof s.createEncodedStreams !== "function") {
        continue;
      }
      const { readable, writable } = s.createEncodedStreams();
      const transform = new TransformStream({
        async transform(encodedFrame: any, controller: any) {
          try {
            const bytes = new Uint8Array(encodedFrame.data);
            const enc = await encryptMediaFrame(frameKey, bytes, 10);
            encodedFrame.data = toArrayBuffer(enc);
            controller.enqueue(encodedFrame);
          } catch {
            // drop frame on encryption error
          }
        },
      });
      readable
        .pipeThrough(transform)
        .pipeTo(writable)
        .catch(() => {});
      s._scE2eeAttached = true;
      transformedStreams++;
    }

    for (const receiver of pc.getReceivers?.() ?? []) {
      const r = receiver as any;
      if (r._scE2eeAttached || typeof r.createEncodedStreams !== "function") {
        continue;
      }
      const { readable, writable } = r.createEncodedStreams();
      const transform = new TransformStream({
        async transform(encodedFrame: any, controller: any) {
          try {
            const bytes = new Uint8Array(encodedFrame.data);
            const dec = await decryptMediaFrame(frameKey, bytes, 10);
            encodedFrame.data = toArrayBuffer(dec);
            controller.enqueue(encodedFrame);
          } catch {
            // drop undecryptable frame
          }
        },
      });
      readable
        .pipeThrough(transform)
        .pipeTo(writable)
        .catch(() => {});
      r._scE2eeAttached = true;
      transformedStreams++;
    }

    return { active: transformedStreams > 0, transformedStreams };
  } catch {
    return { active: false, transformedStreams: 0 };
  }
}
