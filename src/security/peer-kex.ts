/**
 * ShadowClaw — Versioned Hybrid Post-Quantum Ready Key Exchange & E2E Envelopes
 *
 * - Symmetric invite-secret encryption (`psk-256`): 32-byte `k` -> HKDF-SHA-256
 *   -> AES-256-GCM (`pqSafe: true`, 128-bit PQ security against Grover's).
 * - Peer-to-peer asymmetric envelopes: prefers registered `HybridKemAdapter`
 *   (`mlkem768-x25519` -> HKDF-SHA-384 -> AES-256-GCM, `pqSafe: true`), falling
 *   back gracefully to WebCrypto-native `ecdh-p384` (with `classicalFallbackWarning: true`).
 *
 * Zero new npm dependencies; optional pure-TS PQ adapters plug in via
 * `registerHybridKemAdapter`.
 */

import { INVITE_SECRET_BYTES } from "../utils/peer-invite.js";
import { base64UrlToBytes, bytesToBase64Url } from "../utils/url-file-param.js";

const IV_LENGTH = 12;

export type KexAlg = "psk-256" | "ecdh-p384" | "mlkem768-x25519";

export interface EncryptedPeerEnvelope {
  v: 1;
  kex: KexAlg;
  aead: "aes-256-gcm";
  iv: string; // base64url
  ct: string; // base64url
  ephemeralPublicKey?: string; // base64url SPKI (for ecdh-p384)
  kemCiphertext?: string; // base64url (for mlkem768-x25519)
  pqSafe: boolean;
  classicalFallbackWarning?: boolean;
}

export interface KexPublicKey {
  alg: Exclude<KexAlg, "psk-256">;
  publicKey: string;
}

export interface KexKeyPair extends KexPublicKey {
  privateKey: CryptoKey | unknown;
}

export interface HybridKemAdapter {
  alg: "mlkem768-x25519";
  generateKeyPair(): Promise<{ publicKey: string; privateKey: unknown }>;
  encapsulate(
    recipientPublicKey: string,
  ): Promise<{ kemCiphertext: string; sharedSecret: Uint8Array }>;
  decapsulate(
    recipientPrivateKey: unknown,
    kemCiphertext: string,
  ): Promise<Uint8Array>;
}

let activeHybridKem: HybridKemAdapter | null = null;

export function registerHybridKemAdapter(adapter: HybridKemAdapter): void {
  activeHybridKem = adapter;
}

export function clearHybridKemAdapters(): void {
  activeHybridKem = null;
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

async function deriveAesGcmKey(
  ikm: Uint8Array,
  hash: "SHA-256" | "SHA-384",
  infoLabel: string,
): Promise<CryptoKey> {
  const subtle = getSubtle();
  const baseKey = await subtle.importKey(
    "raw",
    toArrayBuffer(ikm),
    "HKDF",
    false,
    ["deriveKey"],
  );
  return subtle.deriveKey(
    {
      name: "HKDF",
      hash,
      salt: new Uint8Array(32),
      info: new TextEncoder().encode(infoLabel),
    },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

/**
 * Encrypt plaintext using a 32-byte (256-bit PQ-safe) invite secret `k`.
 */
export async function encryptWithInviteSecret(
  plaintext: Uint8Array,
  secretK: string,
  aad?: Uint8Array,
): Promise<EncryptedPeerEnvelope> {
  const secretBytes = base64UrlToBytes(secretK);
  if (secretBytes.byteLength < INVITE_SECRET_BYTES) {
    throw new Error("Invite secret must be at least 32 bytes for PQ-safe PSK");
  }

  const subtle = getSubtle();
  const key = await deriveAesGcmKey(
    secretBytes,
    "SHA-256",
    "shadowclaw-psk-v1",
  );
  const iv = getRandomBytes(IV_LENGTH);
  const ctBuf = await subtle.encrypt(
    {
      name: "AES-GCM",
      iv: toArrayBuffer(iv),
      ...(aad ? { additionalData: toArrayBuffer(aad) } : {}),
    },
    key,
    toArrayBuffer(plaintext),
  );

  return {
    v: 1,
    kex: "psk-256",
    aead: "aes-256-gcm",
    iv: bytesToBase64Url(iv),
    ct: bytesToBase64Url(new Uint8Array(ctBuf)),
    pqSafe: true,
  };
}

/**
 * Decrypt an envelope encrypted with {@link encryptWithInviteSecret}.
 */
export async function decryptWithInviteSecret(
  envelope: EncryptedPeerEnvelope,
  secretK: string,
  aad?: Uint8Array,
): Promise<Uint8Array> {
  if (envelope.v !== 1 || envelope.kex !== "psk-256") {
    throw new Error(`Unsupported PSK envelope suite: ${envelope.kex}`);
  }
  const secretBytes = base64UrlToBytes(secretK);
  if (secretBytes.byteLength < INVITE_SECRET_BYTES) {
    throw new Error("Invite secret must be at least 32 bytes for PQ-safe PSK");
  }

  const subtle = getSubtle();
  const key = await deriveAesGcmKey(
    secretBytes,
    "SHA-256",
    "shadowclaw-psk-v1",
  );
  const ptBuf = await subtle.decrypt(
    {
      name: "AES-GCM",
      iv: toArrayBuffer(base64UrlToBytes(envelope.iv)),
      ...(aad ? { additionalData: toArrayBuffer(aad) } : {}),
    },
    key,
    toArrayBuffer(base64UrlToBytes(envelope.ct)),
  );
  return new Uint8Array(ptBuf);
}

/**
 * Generate a KEX keypair. Prefers `mlkem768-x25519` when a {@link HybridKemAdapter}
 * is registered; otherwise generates a WebCrypto-native `ecdh-p384` pair.
 */
export async function generateKexKeyPair(
  preferredAlg?: Exclude<KexAlg, "psk-256">,
): Promise<KexKeyPair> {
  const alg =
    preferredAlg ?? (activeHybridKem ? activeHybridKem.alg : "ecdh-p384");

  if (alg === "mlkem768-x25519") {
    if (!activeHybridKem) {
      throw new Error("No HybridKemAdapter registered for mlkem768-x25519");
    }
    const pair = await activeHybridKem.generateKeyPair();
    return {
      alg: "mlkem768-x25519",
      publicKey: pair.publicKey,
      privateKey: pair.privateKey,
    };
  }

  const subtle = getSubtle();
  const pair = (await subtle.generateKey(
    { name: "ECDH", namedCurve: "P-384" },
    false,
    ["deriveBits"],
  )) as CryptoKeyPair;
  const spki = await subtle.exportKey("spki", pair.publicKey);
  return {
    alg: "ecdh-p384",
    publicKey: bytesToBase64Url(new Uint8Array(spki)),
    privateKey: pair.privateKey,
  };
}

/**
 * Encrypt an envelope for a recipient's public KEX key.
 */
export async function encryptEnvelopeForPeer(
  plaintext: Uint8Array,
  recipient: KexPublicKey,
  aad?: Uint8Array,
): Promise<EncryptedPeerEnvelope> {
  const subtle = getSubtle();
  const iv = getRandomBytes(IV_LENGTH);

  if (recipient.alg === "mlkem768-x25519") {
    if (!activeHybridKem) {
      throw new Error("No HybridKemAdapter registered for mlkem768-x25519");
    }
    const { kemCiphertext, sharedSecret } = await activeHybridKem.encapsulate(
      recipient.publicKey,
    );
    const key = await deriveAesGcmKey(
      sharedSecret,
      "SHA-384",
      "shadowclaw-mlkem768-x25519-v1",
    );
    const ctBuf = await subtle.encrypt(
      {
        name: "AES-GCM",
        iv: toArrayBuffer(iv),
        ...(aad ? { additionalData: toArrayBuffer(aad) } : {}),
      },
      key,
      toArrayBuffer(plaintext),
    );
    return {
      v: 1,
      kex: "mlkem768-x25519",
      aead: "aes-256-gcm",
      iv: bytesToBase64Url(iv),
      ct: bytesToBase64Url(new Uint8Array(ctBuf)),
      kemCiphertext,
      pqSafe: true,
      classicalFallbackWarning: false,
    };
  }

  const recipientKey = await subtle.importKey(
    "spki",
    toArrayBuffer(base64UrlToBytes(recipient.publicKey)),
    { name: "ECDH", namedCurve: "P-384" },
    false,
    [],
  );
  const ephemeral = (await subtle.generateKey(
    { name: "ECDH", namedCurve: "P-384" },
    false,
    ["deriveBits"],
  )) as CryptoKeyPair;
  const sharedBits = await subtle.deriveBits(
    { name: "ECDH", public: recipientKey },
    ephemeral.privateKey,
    384,
  );
  const ephemeralSpki = await subtle.exportKey("spki", ephemeral.publicKey);
  const key = await deriveAesGcmKey(
    new Uint8Array(sharedBits),
    "SHA-384",
    "shadowclaw-ecdh-p384-v1",
  );
  const ctBuf = await subtle.encrypt(
    {
      name: "AES-GCM",
      iv: toArrayBuffer(iv),
      ...(aad ? { additionalData: toArrayBuffer(aad) } : {}),
    },
    key,
    toArrayBuffer(plaintext),
  );
  return {
    v: 1,
    kex: "ecdh-p384",
    aead: "aes-256-gcm",
    iv: bytesToBase64Url(iv),
    ct: bytesToBase64Url(new Uint8Array(ctBuf)),
    ephemeralPublicKey: bytesToBase64Url(new Uint8Array(ephemeralSpki)),
    pqSafe: false,
    classicalFallbackWarning: true,
  };
}

/**
 * Decrypt an envelope produced by {@link encryptEnvelopeForPeer}.
 */
export async function decryptEnvelopeFromPeer(
  envelope: EncryptedPeerEnvelope,
  recipientKeyPair: KexKeyPair,
  aad?: Uint8Array,
): Promise<Uint8Array> {
  const subtle = getSubtle();

  if (envelope.v !== 1 || envelope.kex !== recipientKeyPair.alg) {
    throw new Error(
      `Envelope KEX mismatch: got ${envelope.kex}, expected ${recipientKeyPair.alg}`,
    );
  }

  let key: CryptoKey;
  if (envelope.kex === "mlkem768-x25519") {
    if (!activeHybridKem || !envelope.kemCiphertext) {
      throw new Error(
        "HybridKemAdapter and kemCiphertext required for mlkem768-x25519",
      );
    }
    const sharedSecret = await activeHybridKem.decapsulate(
      recipientKeyPair.privateKey,
      envelope.kemCiphertext,
    );
    key = await deriveAesGcmKey(
      sharedSecret,
      "SHA-384",
      "shadowclaw-mlkem768-x25519-v1",
    );
  } else {
    if (!envelope.ephemeralPublicKey) {
      throw new Error("Missing ephemeralPublicKey for ecdh-p384 envelope");
    }
    const ephKey = await subtle.importKey(
      "spki",
      toArrayBuffer(base64UrlToBytes(envelope.ephemeralPublicKey)),
      { name: "ECDH", namedCurve: "P-384" },
      false,
      [],
    );
    const sharedBits = await subtle.deriveBits(
      { name: "ECDH", public: ephKey },
      recipientKeyPair.privateKey as CryptoKey,
      384,
    );
    key = await deriveAesGcmKey(
      new Uint8Array(sharedBits),
      "SHA-384",
      "shadowclaw-ecdh-p384-v1",
    );
  }

  const ptBuf = await subtle.decrypt(
    {
      name: "AES-GCM",
      iv: toArrayBuffer(base64UrlToBytes(envelope.iv)),
      ...(aad ? { additionalData: toArrayBuffer(aad) } : {}),
    },
    key,
    toArrayBuffer(base64UrlToBytes(envelope.ct)),
  );
  return new Uint8Array(ptBuf);
}
