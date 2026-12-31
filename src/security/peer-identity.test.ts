import { jest } from "@jest/globals";
import {
  clearHybridIdentityProviders,
  createIdentityRotationProof,
  formatShortFingerprint,
  generatePeerIdentityKeyPair,
  getOrCreateBrowserPeerIdentity,
  isPeerAllowedByTrust,
  parsePeerTrustStore,
  probePostQuantumSupport,
  registerHybridIdentityProvider,
  serializePeerTrustStore,
  setPeerTrustLevel,
  signPeerEnvelope,
  verifyIdentityRotationProof,
  verifyPeerEnvelope,
  type HybridIdentityProvider,
} from "./peer-identity.js";

describe("peer-identity", () => {
  afterEach(() => {
    clearHybridIdentityProviders();
    jest.restoreAllMocks();
  });

  it("probes post-quantum support without throwing", async () => {
    const caps = await probePostQuantumSupport();
    expect(typeof caps.webCryptoEcdsaP384).toBe("boolean");
    expect(typeof caps.webCryptoEd25519).toBe("boolean");
    expect(typeof caps.nativeMlKem768).toBe("boolean");
    expect(typeof caps.nativeMlDsa44).toBe("boolean");
    expect(typeof caps.nativeMlDsa65).toBe("boolean");
    expect(caps.webCryptoEcdsaP384).toBe(true);
    expect(caps.nodeVersion).toBeTruthy();
    expect(caps.opensslVersion).toBeTruthy();
  });

  it("generates deterministic canonical SHA-256 fingerprints for ecdsa-p384 and ed25519", async () => {
    const p384 = await generatePeerIdentityKeyPair("ecdsa-p384");
    expect(p384.alg).toBe("ecdsa-p384");
    expect(p384.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(formatShortFingerprint(p384.fingerprint)).toMatch(
      /^[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/,
    );

    const ed = await generatePeerIdentityKeyPair("ed25519");
    expect(ed.alg).toBe("ed25519");
    expect(ed.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(ed.fingerprint).not.toBe(p384.fingerprint);
  });

  it("signs and verifies envelopes for ecdsa-p384 and ed25519, rejecting tampering", async () => {
    for (const alg of ["ecdsa-p384", "ed25519"] as const) {
      const id = await generatePeerIdentityKeyPair(alg);
      const other = await generatePeerIdentityKeyPair(alg);
      const payload = new TextEncoder().encode("hello shadowclaw p2p");

      const env = await signPeerEnvelope(id, payload);
      expect(await verifyPeerEnvelope(env, payload)).toBe(true);

      const tampered = new TextEncoder().encode("hello shadowclaw TAMPERED");
      expect(await verifyPeerEnvelope(env, tampered)).toBe(false);
      expect(
        await verifyPeerEnvelope(
          { ...env, fingerprint: other.fingerprint },
          payload,
        ),
      ).toBe(false);
      expect(
        await verifyPeerEnvelope(
          { ...env, publicKey: other.publicKey },
          payload,
        ),
      ).toBe(false);
    }
  });

  it("verifies composite hybrid PQ identities only when BOTH classical and PQ signatures verify", async () => {
    let pqValid = true;
    const mockProvider: HybridIdentityProvider = {
      alg: "mldsa65-p384",
      pqAlg: "ml-dsa-65",
      classicalAlg: "ecdsa-p384",
      generatePqKeyPair: async () => ({
        pqPublicKey: "pq-pub-demo",
        pqPrivateKey: "pq-priv-demo",
      }),
      signPq: async (_priv, data) =>
        `pq-sig:${Buffer.from(data).subarray(0, 4).toString("hex")}`,
      verifyPq: async () => pqValid,
    };
    registerHybridIdentityProvider(mockProvider);

    const hybrid = await generatePeerIdentityKeyPair("mldsa65-p384");
    expect(hybrid.pqPublicKey).toBe("pq-pub-demo");
    const payload = new TextEncoder().encode("hybrid message");
    const env = await signPeerEnvelope(hybrid, payload);
    expect(env.pqSignature).toBeTruthy();

    expect(await verifyPeerEnvelope(env, payload)).toBe(true);

    // Fail PQ check -> composite verification must fail even though classical passes
    pqValid = false;
    expect(await verifyPeerEnvelope(env, payload)).toBe(false);

    // Restore PQ check, tamper payload -> classical check must fail
    pqValid = true;
    expect(
      await verifyPeerEnvelope(env, new TextEncoder().encode("other")),
    ).toBe(false);
  });

  it("creates and verifies cross-signed identity rotation proofs and rejects tampered ones", async () => {
    const prev = await generatePeerIdentityKeyPair("ecdsa-p384");
    const next = await generatePeerIdentityKeyPair("ed25519");

    const proof = await createIdentityRotationProof(prev, next, 1700000000000);
    expect(await verifyIdentityRotationProof(proof)).toBe(true);

    expect(
      await verifyIdentityRotationProof({
        ...proof,
        issuedAt: 1700000000001,
      }),
    ).toBe(false);

    expect(
      await verifyIdentityRotationProof({
        ...proof,
        prevSignature: proof.nextSignature,
      }),
    ).toBe(false);
  });

  it("manages progressive trust store backwards-compatibly with trustedPeerIds", () => {
    const empty = parsePeerTrustStore(undefined);
    expect(isPeerAllowedByTrust("peer-any", [], empty)).toBe(true);
    expect(isPeerAllowedByTrust("peer-a", ["peer-a"], empty)).toBe(true);
    expect(isPeerAllowedByTrust("peer-b", ["peer-a"], empty)).toBe(false);

    let store = setPeerTrustLevel(empty, "peer-a", "verified", "fp-1");
    store = setPeerTrustLevel(store, "peer-blocked", "blocked");
    const roundTripped = parsePeerTrustStore(serializePeerTrustStore(store));

    expect(roundTripped["peer-a"]?.level).toBe("verified");
    expect(roundTripped["peer-a"]?.fingerprint).toBe("fp-1");
    // Blocked overrides legacy trustedPeerIds allowlist
    expect(
      isPeerAllowedByTrust("peer-blocked", ["peer-blocked"], roundTripped),
    ).toBe(false);
    expect(isPeerAllowedByTrust("peer-blocked", [], roundTripped)).toBe(false);
    expect(isPeerAllowedByTrust("peer-a", ["peer-a"], roundTripped)).toBe(true);
  });

  it("falls back to in-memory peer identity when indexedDB is unavailable", async () => {
    const originalIdb = (globalThis as any).indexedDB;
    Object.defineProperty(globalThis, "indexedDB", {
      value: undefined,
      configurable: true,
      writable: true,
    });
    try {
      const id1 = await getOrCreateBrowserPeerIdentity("ecdsa-p384");
      expect(id1.alg).toBe("ecdsa-p384");
      expect(id1.persisted).toBe(false);
      expect(id1.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    } finally {
      Object.defineProperty(globalThis, "indexedDB", {
        value: originalIdb,
        configurable: true,
        writable: true,
      });
    }
  });
});
