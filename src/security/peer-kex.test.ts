import { generateInviteSecret } from "../utils/peer-invite.js";
import {
  clearHybridKemAdapters,
  decryptEnvelopeFromPeer,
  decryptWithInviteSecret,
  encryptEnvelopeForPeer,
  encryptWithInviteSecret,
  generateKexKeyPair,
  registerHybridKemAdapter,
  type HybridKemAdapter,
} from "./peer-kex.js";

describe("peer-kex", () => {
  afterEach(() => {
    clearHybridKemAdapters();
  });

  describe("encryptWithInviteSecret / decryptWithInviteSecret", () => {
    it("round-trips using a 32-byte PQ-safe secret k with HKDF-SHA-256 and AES-256-GCM", async () => {
      const secret = generateInviteSecret();
      const plaintext = new TextEncoder().encode("sdp-offer-payload");
      const aad = new TextEncoder().encode("shadowclaw-rv-v1");

      const env = await encryptWithInviteSecret(plaintext, secret, aad);
      expect(env.v).toBe(1);
      expect(env.kex).toBe("psk-256");
      expect(env.aead).toBe("aes-256-gcm");
      expect(env.pqSafe).toBe(true);

      const decrypted = await decryptWithInviteSecret(env, secret, aad);
      expect(new TextDecoder().decode(decrypted)).toBe("sdp-offer-payload");

      // Wrong secret
      await expect(
        decryptWithInviteSecret(env, generateInviteSecret(), aad),
      ).rejects.toThrow();

      // Wrong AAD
      await expect(
        decryptWithInviteSecret(env, secret, new TextEncoder().encode("wrong")),
      ).rejects.toThrow();

      // Tampered ciphertext
      const badCt = env.ct.slice(0, -2) + (env.ct.endsWith("AA") ? "AB" : "AA");
      await expect(
        decryptWithInviteSecret({ ...env, ct: badCt }, secret, aad),
      ).rejects.toThrow();
    });

    it("rejects invite secrets shorter than 32 bytes", async () => {
      const shortSecret = Buffer.alloc(16, 7).toString("base64url");
      await expect(
        encryptWithInviteSecret(new TextEncoder().encode("hi"), shortSecret),
      ).rejects.toThrow(/32 bytes/i);
    });
  });

  describe("encryptEnvelopeForPeer / decryptEnvelopeFromPeer", () => {
    it("uses WebCrypto ecdh-p384 by default and flags classicalFallbackWarning", async () => {
      const recipient = await generateKexKeyPair("ecdh-p384");
      const plaintext = new TextEncoder().encode("secret mailbox message");

      const env = await encryptEnvelopeForPeer(plaintext, {
        alg: recipient.alg,
        publicKey: recipient.publicKey,
      });
      expect(env.kex).toBe("ecdh-p384");
      expect(env.pqSafe).toBe(false);
      expect(env.classicalFallbackWarning).toBe(true);

      const decrypted = await decryptEnvelopeFromPeer(env, recipient);
      expect(new TextDecoder().decode(decrypted)).toBe(
        "secret mailbox message",
      );
    });

    it("upgrades to mlkem768-x25519 with pqSafe=true when a HybridKemAdapter is registered", async () => {
      const mockSecret = new Uint8Array(32).fill(0x42);
      const mockAdapter: HybridKemAdapter = {
        alg: "mlkem768-x25519",
        generateKeyPair: async () => ({
          publicKey: Buffer.from("mock-mlkem768-pub").toString("base64url"),
          privateKey: "mock-mlkem768-priv",
        }),
        encapsulate: async () => ({
          kemCiphertext: Buffer.from("mock-kem-ct").toString("base64url"),
          sharedSecret: mockSecret,
        }),
        decapsulate: async () => mockSecret,
      };
      registerHybridKemAdapter(mockAdapter);

      const recipient = await generateKexKeyPair();
      expect(recipient.alg).toBe("mlkem768-x25519");

      const plaintext = new TextEncoder().encode("pq-protected payload");
      const env = await encryptEnvelopeForPeer(plaintext, {
        alg: recipient.alg,
        publicKey: recipient.publicKey,
      });
      expect(env.kex).toBe("mlkem768-x25519");
      expect(env.pqSafe).toBe(true);
      expect(env.classicalFallbackWarning).toBe(false);
      expect(env.kemCiphertext).toBeTruthy();

      const decrypted = await decryptEnvelopeFromPeer(env, recipient);
      expect(new TextDecoder().decode(decrypted)).toBe("pq-protected payload");

      // Tampered ciphertext rejected
      const badCt = env.ct.slice(0, -2) + (env.ct.endsWith("AA") ? "AB" : "AA");
      await expect(
        decryptEnvelopeFromPeer({ ...env, ct: badCt }, recipient),
      ).rejects.toThrow();
    });
  });
});
