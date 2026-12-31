/**
 * ShadowClaw — Crypto-Agile & Post-Quantum Ready Peer Identity & Trust
 *
 * Supports:
 * - Classical WebCrypto-native `ecdsa-p384` (default, 192-bit classical margin)
 * - Compact `ed25519` (interoperable with PeerClaw / Nostr)
 * - Composite hybrid post-quantum schemes (`mldsa44-ed25519`, `mldsa65-p384`)
 *   via pluggable `HybridIdentityProvider` (requires BOTH signatures to verify)
 * - Cross-signed `identity/rotate` migration proofs
 * - Progressive trust store (`tofu` | `verified` | `pinned` | `blocked`) layered
 *   backwards-compatibly over `trustedPeerIds`
 *
 * Reuses the existing `shadowclaw-keystore` IndexedDB database at version 1
 * (`keys` object store, key `"peer-identity-v1"`) so existing API-key
 * encryption (`src/security/crypto.ts`) is completely untouched.
 */

import { base64UrlToBytes, bytesToBase64Url } from "../utils/url-file-param.js";
import { computeSha256 } from "../utils/crypto.js";

const KEYSTORE_DB = "shadowclaw-keystore";
const KEYSTORE_STORE = "keys";
const PEER_IDENTITY_KEY = "peer-identity-v1";

export type ClassicalIdentityAlg = "ecdsa-p384" | "ed25519";
export type HybridIdentityAlg = "mldsa44-ed25519" | "mldsa65-p384";
export type PeerIdentityAlg = ClassicalIdentityAlg | HybridIdentityAlg;
export type PeerTrustLevel = "tofu" | "verified" | "pinned" | "blocked";

export interface PostQuantumCapabilities {
  nodeVersion?: string;
  opensslVersion?: string;
  nativeMlKem768: boolean;
  nativeMlDsa44: boolean;
  nativeMlDsa65: boolean;
  webCryptoEcdsaP384: boolean;
  webCryptoEd25519: boolean;
  registeredHybridIdentities: HybridIdentityAlg[];
}

export interface PeerIdentityPublic {
  v: 1;
  alg: PeerIdentityAlg;
  publicKey: string; // base64url SPKI
  pqPublicKey?: string;
  fingerprint: string; // 64-char lowercase SHA-256 hex
}

export interface PeerIdentityKeyPair extends PeerIdentityPublic {
  privateKey: CryptoKey;
  pqPrivateKey?: unknown;
  persisted?: boolean;
}

export interface SignedPeerEnvelope {
  v: 1;
  alg: PeerIdentityAlg;
  publicKey: string;
  pqPublicKey?: string;
  fingerprint: string;
  signature: string; // base64url
  pqSignature?: string;
}

export interface IdentityRotationProof {
  v: 1;
  issuedAt: number;
  prev: PeerIdentityPublic;
  next: PeerIdentityPublic;
  prevSignature: string;
  prevPqSignature?: string;
  nextSignature: string;
  nextPqSignature?: string;
}

export interface HybridIdentityProvider {
  alg: HybridIdentityAlg;
  pqAlg: "ml-dsa-44" | "ml-dsa-65";
  classicalAlg: ClassicalIdentityAlg;
  generatePqKeyPair(): Promise<{ pqPublicKey: string; pqPrivateKey: unknown }>;
  signPq(pqPrivateKey: unknown, data: Uint8Array): Promise<string>;
  verifyPq(
    pqPublicKey: string,
    data: Uint8Array,
    pqSignature: string,
  ): Promise<boolean>;
}

export interface PeerTrustEntry {
  level: PeerTrustLevel;
  fingerprint?: string;
  updatedAt: number;
}

export type PeerTrustStore = Record<string, PeerTrustEntry>;

const hybridProviders = new Map<HybridIdentityAlg, HybridIdentityProvider>();

export function registerHybridIdentityProvider(
  provider: HybridIdentityProvider,
): void {
  hybridProviders.set(provider.alg, provider);
}

export function clearHybridIdentityProviders(): void {
  hybridProviders.clear();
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

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  ) as ArrayBuffer;
}

function classicalAlgFor(alg: PeerIdentityAlg): ClassicalIdentityAlg {
  if (alg === "mldsa44-ed25519") {
    return "ed25519";
  }
  if (alg === "mldsa65-p384") {
    return "ecdsa-p384";
  }
  return alg;
}

function keyGenParams(
  alg: ClassicalIdentityAlg,
): AlgorithmIdentifier | EcKeyGenParams {
  if (alg === "ecdsa-p384") {
    return { name: "ECDSA", namedCurve: "P-384" };
  }
  return { name: "Ed25519" };
}

function signParams(
  alg: ClassicalIdentityAlg,
): AlgorithmIdentifier | EcdsaParams {
  if (alg === "ecdsa-p384") {
    return { name: "ECDSA", hash: "SHA-384" };
  }
  return { name: "Ed25519" };
}

function importParams(
  alg: ClassicalIdentityAlg,
): AlgorithmIdentifier | EcKeyImportParams {
  if (alg === "ecdsa-p384") {
    return { name: "ECDSA", namedCurve: "P-384" };
  }
  return { name: "Ed25519" };
}

export async function computeIdentityFingerprint(
  alg: PeerIdentityAlg,
  publicKey: string,
  pqPublicKey?: string,
): Promise<string> {
  const canonical = JSON.stringify([1, alg, publicKey, pqPublicKey ?? ""]);
  return computeSha256(canonical);
}

export function formatShortFingerprint(fingerprint: string): string {
  const hex = (fingerprint || "").replace(/[^0-9a-fA-F]/g, "").toUpperCase();
  const slice = hex.slice(0, 16);
  return slice.match(/.{1,4}/g)?.join("-") || "";
}

/**
 * Runtime capability probe for WebCrypto and Node/OpenSSL post-quantum support.
 */
export async function probePostQuantumSupport(): Promise<PostQuantumCapabilities> {
  const nodeCrypto = getNodeBuiltin("node:crypto");
  const nodeVersion =
    typeof process !== "undefined" ? process.version : undefined;
  const opensslVersion =
    typeof process !== "undefined" ? process.versions?.openssl : undefined;

  const probeNodeKeyGen = (alg: string): boolean => {
    if (!nodeCrypto || typeof nodeCrypto.generateKeyPairSync !== "function") {
      return false;
    }
    try {
      nodeCrypto.generateKeyPairSync(alg);
      return true;
    } catch {
      return false;
    }
  };

  let webCryptoEcdsaP384 = false;
  let webCryptoEd25519 = false;
  try {
    const subtle = getSubtle();
    try {
      await subtle.generateKey({ name: "ECDSA", namedCurve: "P-384" }, false, [
        "sign",
        "verify",
      ]);
      webCryptoEcdsaP384 = true;
    } catch {
      webCryptoEcdsaP384 = false;
    }
    try {
      await subtle.generateKey({ name: "Ed25519" }, false, ["sign", "verify"]);
      webCryptoEd25519 = true;
    } catch {
      webCryptoEd25519 = false;
    }
  } catch {
    // subtle unavailable
  }

  return {
    nodeVersion,
    opensslVersion,
    nativeMlKem768: probeNodeKeyGen("ml-kem-768"),
    nativeMlDsa44: probeNodeKeyGen("ml-dsa-44"),
    nativeMlDsa65: probeNodeKeyGen("ml-dsa-65"),
    webCryptoEcdsaP384,
    webCryptoEd25519,
    registeredHybridIdentities: Array.from(hybridProviders.keys()),
  };
}

export async function generatePeerIdentityKeyPair(
  alg: PeerIdentityAlg = "ecdsa-p384",
  extractable = false,
): Promise<PeerIdentityKeyPair> {
  const subtle = getSubtle();
  const classicalAlg = classicalAlgFor(alg);
  let pqPublicKey: string | undefined;
  let pqPrivateKey: unknown;

  if (alg === "mldsa44-ed25519" || alg === "mldsa65-p384") {
    const provider = hybridProviders.get(alg);
    if (!provider) {
      throw new Error(`No HybridIdentityProvider registered for ${alg}`);
    }
    const pq = await provider.generatePqKeyPair();
    pqPublicKey = pq.pqPublicKey;
    pqPrivateKey = pq.pqPrivateKey;
  }

  const pair = (await subtle.generateKey(
    keyGenParams(classicalAlg),
    extractable,
    ["sign", "verify"],
  )) as CryptoKeyPair;

  const spki = await subtle.exportKey("spki", pair.publicKey);
  const publicKey = bytesToBase64Url(new Uint8Array(spki));
  const fingerprint = await computeIdentityFingerprint(
    alg,
    publicKey,
    pqPublicKey,
  );

  return {
    v: 1,
    alg,
    publicKey,
    ...(pqPublicKey ? { pqPublicKey } : {}),
    fingerprint,
    privateKey: pair.privateKey,
    ...(pqPrivateKey !== undefined ? { pqPrivateKey } : {}),
  };
}

export async function signPeerEnvelope(
  identity: PeerIdentityKeyPair,
  payload: Uint8Array,
): Promise<SignedPeerEnvelope> {
  const subtle = getSubtle();
  const classicalAlg = classicalAlgFor(identity.alg);
  const sigBuf = await subtle.sign(
    signParams(classicalAlg),
    identity.privateKey,
    toArrayBuffer(payload),
  );
  const signature = bytesToBase64Url(new Uint8Array(sigBuf));

  let pqSignature: string | undefined;
  if (identity.alg === "mldsa44-ed25519" || identity.alg === "mldsa65-p384") {
    const provider = hybridProviders.get(identity.alg);
    if (!provider) {
      throw new Error(
        `No HybridIdentityProvider registered for ${identity.alg}`,
      );
    }
    pqSignature = await provider.signPq(identity.pqPrivateKey, payload);
  }

  return {
    v: 1,
    alg: identity.alg,
    publicKey: identity.publicKey,
    ...(identity.pqPublicKey ? { pqPublicKey: identity.pqPublicKey } : {}),
    fingerprint: identity.fingerprint,
    signature,
    ...(pqSignature ? { pqSignature } : {}),
  };
}

export async function verifyPeerEnvelope(
  envelope: SignedPeerEnvelope,
  payload: Uint8Array,
): Promise<boolean> {
  if (!envelope || envelope.v !== 1) {
    return false;
  }

  const expectedFp = await computeIdentityFingerprint(
    envelope.alg,
    envelope.publicKey,
    envelope.pqPublicKey,
  );
  if (expectedFp !== envelope.fingerprint) {
    return false;
  }

  const subtle = getSubtle();
  const classicalAlg = classicalAlgFor(envelope.alg);

  let classicalOk = false;
  try {
    const pubKey = await subtle.importKey(
      "spki",
      toArrayBuffer(base64UrlToBytes(envelope.publicKey)),
      importParams(classicalAlg),
      false,
      ["verify"],
    );
    classicalOk = await subtle.verify(
      signParams(classicalAlg),
      pubKey,
      toArrayBuffer(base64UrlToBytes(envelope.signature)),
      toArrayBuffer(payload),
    );
  } catch {
    return false;
  }

  if (!classicalOk) {
    return false;
  }

  if (envelope.alg === "mldsa44-ed25519" || envelope.alg === "mldsa65-p384") {
    const provider = hybridProviders.get(envelope.alg);
    if (!provider || !envelope.pqPublicKey || !envelope.pqSignature) {
      return false;
    }
    try {
      return await provider.verifyPq(
        envelope.pqPublicKey,
        payload,
        envelope.pqSignature,
      );
    } catch {
      return false;
    }
  }

  return true;
}

function buildRotationPayload(
  prev: PeerIdentityPublic,
  next: PeerIdentityPublic,
  issuedAt: number,
): Uint8Array {
  return new TextEncoder().encode(
    JSON.stringify([
      "shadowclaw-identity-rotate-v1",
      issuedAt,
      prev.alg,
      prev.fingerprint,
      next.alg,
      next.fingerprint,
    ]),
  );
}

function toPublicIdentity(id: PeerIdentityPublic): PeerIdentityPublic {
  return {
    v: 1,
    alg: id.alg,
    publicKey: id.publicKey,
    ...(id.pqPublicKey ? { pqPublicKey: id.pqPublicKey } : {}),
    fingerprint: id.fingerprint,
  };
}

export async function createIdentityRotationProof(
  prev: PeerIdentityKeyPair,
  next: PeerIdentityKeyPair,
  issuedAt = Date.now(),
): Promise<IdentityRotationProof> {
  const prevPub = toPublicIdentity(prev);
  const nextPub = toPublicIdentity(next);
  const data = buildRotationPayload(prevPub, nextPub, issuedAt);

  const prevSigned = await signPeerEnvelope(prev, data);
  const nextSigned = await signPeerEnvelope(next, data);

  return {
    v: 1,
    issuedAt,
    prev: prevPub,
    next: nextPub,
    prevSignature: prevSigned.signature,
    ...(prevSigned.pqSignature
      ? { prevPqSignature: prevSigned.pqSignature }
      : {}),
    nextSignature: nextSigned.signature,
    ...(nextSigned.pqSignature
      ? { nextPqSignature: nextSigned.pqSignature }
      : {}),
  };
}

export async function verifyIdentityRotationProof(
  proof: IdentityRotationProof,
): Promise<boolean> {
  if (!proof || proof.v !== 1 || typeof proof.issuedAt !== "number") {
    return false;
  }
  const data = buildRotationPayload(proof.prev, proof.next, proof.issuedAt);

  const prevOk = await verifyPeerEnvelope(
    {
      ...proof.prev,
      signature: proof.prevSignature,
      pqSignature: proof.prevPqSignature,
    },
    data,
  );
  if (!prevOk) {
    return false;
  }

  return verifyPeerEnvelope(
    {
      ...proof.next,
      signature: proof.nextSignature,
      pqSignature: proof.nextPqSignature,
    },
    data,
  );
}

export function parsePeerTrustStore(
  raw: string | undefined | null,
): PeerTrustStore {
  if (!raw) {
    return {};
  }
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    const out: PeerTrustStore = {};
    for (const [peerId, entry] of Object.entries(parsed)) {
      if (!entry || typeof entry !== "object") {
        continue;
      }
      const e = entry as Record<string, unknown>;
      if (
        e.level === "tofu" ||
        e.level === "verified" ||
        e.level === "pinned" ||
        e.level === "blocked"
      ) {
        out[peerId] = {
          level: e.level,
          ...(typeof e.fingerprint === "string"
            ? { fingerprint: e.fingerprint }
            : {}),
          updatedAt: typeof e.updatedAt === "number" ? e.updatedAt : Date.now(),
        };
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function serializePeerTrustStore(store: PeerTrustStore): string {
  return JSON.stringify(store);
}

export function setPeerTrustLevel(
  store: PeerTrustStore,
  peerId: string,
  level: PeerTrustLevel,
  fingerprint?: string,
): PeerTrustStore {
  const next: PeerTrustStore = { ...store };
  const prev = store[peerId];
  next[peerId] = {
    level,
    ...(fingerprint !== undefined
      ? { fingerprint }
      : prev?.fingerprint
        ? { fingerprint: prev.fingerprint }
        : {}),
    updatedAt: Date.now(),
  };
  return next;
}

/**
 * Evaluate whether `remotePeerId` is permitted given the progressive trust store
 * and legacy `trustedPeerIds` allowlist.
 *
 * `"blocked"` always denies access, even when present in `trustedPeerIds` or
 * when the legacy allowlist is empty.
 */
export function isPeerAllowedByTrust(
  remotePeerId: string,
  trustedPeerIds: string[],
  trustStore: PeerTrustStore = {},
): boolean {
  const entry = trustStore[remotePeerId];
  if (entry?.level === "blocked") {
    return false;
  }
  if (entry?.level === "verified" || entry?.level === "pinned") {
    return true;
  }
  if (trustedPeerIds.length === 0) {
    return true;
  }
  if (trustedPeerIds.includes(remotePeerId)) {
    return true;
  }
  for (const trusted of trustedPeerIds) {
    const clean = trusted.trim();
    if (clean.endsWith("*") && remotePeerId.startsWith(clean.slice(0, -1))) {
      return true;
    }
    if (clean === "cli" && remotePeerId.startsWith("cli-")) {
      return true;
    }
  }
  return false;
}

function openKeyStore(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(KEYSTORE_DB, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(KEYSTORE_STORE)) {
        req.result.createObjectStore(KEYSTORE_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

let inMemoryIdentityCache: PeerIdentityKeyPair | null = null;

/**
 * Load or create the browser's persistent non-extractable peer identity keypair
 * inside `shadowclaw-keystore` (version 1, store `"keys"`, key `"peer-identity-v1"`).
 * Falls back cleanly to an in-memory identity when IndexedDB is unavailable.
 */
export async function getOrCreateBrowserPeerIdentity(
  preferredAlg: PeerIdentityAlg = "ecdsa-p384",
): Promise<PeerIdentityKeyPair> {
  if (typeof indexedDB === "undefined" || !indexedDB) {
    if (!inMemoryIdentityCache || inMemoryIdentityCache.alg !== preferredAlg) {
      const generated = await generatePeerIdentityKeyPair(preferredAlg, false);
      inMemoryIdentityCache = { ...generated, persisted: false };
    }
    return inMemoryIdentityCache;
  }

  try {
    const db = await openKeyStore();
    try {
      const existing = await new Promise<PeerIdentityKeyPair | undefined>(
        (resolve, reject) => {
          const tx = db.transaction(KEYSTORE_STORE, "readonly");
          const req = tx.objectStore(KEYSTORE_STORE).get(PEER_IDENTITY_KEY);
          req.onsuccess = () =>
            resolve(req.result as PeerIdentityKeyPair | undefined);
          req.onerror = () => reject(req.error);
        },
      );

      if (
        existing?.privateKey &&
        existing?.publicKey &&
        existing?.fingerprint
      ) {
        return { ...existing, persisted: true };
      }

      const generated = await generatePeerIdentityKeyPair(preferredAlg, false);
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(KEYSTORE_STORE, "readwrite");
        tx.objectStore(KEYSTORE_STORE).put(generated, PEER_IDENTITY_KEY);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      return { ...generated, persisted: true };
    } finally {
      db.close();
    }
  } catch {
    if (!inMemoryIdentityCache) {
      const generated = await generatePeerIdentityKeyPair(preferredAlg, false);
      inMemoryIdentityCache = { ...generated, persisted: false };
    }
    return inMemoryIdentityCache;
  }
}
