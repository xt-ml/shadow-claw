import {
  ROOM_PBKDF2_ITERATIONS,
  attachMediaFrameEncryption,
  canonicalPeerPairId,
  computePeerInviteKeyId,
  computeRoomAdmissionProof,
  decryptMediaFrame,
  decryptRoomPayload,
  derivePeerSessionKey,
  deriveRoomKeyBytes,
  encryptMediaFrame,
  encryptRoomPayload,
  importMediaFrameKey,
  roomKeyToSecretString,
  secretStringToRoomKey,
  verifyRoomAdmissionProof,
} from "./room-crypto.js";

describe("room-crypto", () => {
  it("uses 600,000 PBKDF2 iterations by default", () => {
    expect(ROOM_PBKDF2_ITERATIONS).toBe(600_000);
  });

  it("derives deterministic domain-separated 256-bit keys from inviteKey, passphrase, or both", async () => {
    const kOnly = await deriveRoomKeyBytes({
      roomId: "room-1",
      inviteKey: "secret-k-123",
    });
    expect(kOnly.byteLength).toBe(32);

    const kOtherRoom = await deriveRoomKeyBytes({
      roomId: "room-2",
      inviteKey: "secret-k-123",
    });
    expect(kOtherRoom).not.toEqual(kOnly);

    const pwOnly = await deriveRoomKeyBytes({
      roomId: "room-1",
      passphrase: "correct horse battery staple",
      pbkdf2Iterations: 1_000,
    });
    expect(pwOnly.byteLength).toBe(32);

    const combined = await deriveRoomKeyBytes({
      roomId: "room-1",
      inviteKey: "secret-k-123",
      passphrase: "correct horse battery staple",
      pbkdf2Iterations: 1_000,
    });
    expect(combined).not.toEqual(kOnly);
    expect(combined).not.toEqual(pwOnly);

    const secretStr = roomKeyToSecretString(combined);
    expect(secretStr).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(secretStringToRoomKey(secretStr)).toEqual(combined);

    await expect(deriveRoomKeyBytes({ roomId: "room-1" })).rejects.toThrow();
    await expect(
      deriveRoomKeyBytes({ roomId: "", inviteKey: "x" }),
    ).rejects.toThrow();
  });

  it("computes and verifies HMAC-SHA-256 room admission proofs", async () => {
    const key = await deriveRoomKeyBytes({
      roomId: "room-auth",
      inviteKey: "invite-k",
    });
    const wrongKey = await deriveRoomKeyBytes({
      roomId: "room-auth",
      inviteKey: "wrong-k",
    });

    const proof = await computeRoomAdmissionProof(
      key,
      "room-auth",
      "peer-alice",
      "nonce-123",
    );
    expect(
      await verifyRoomAdmissionProof(
        key,
        "room-auth",
        "peer-alice",
        "nonce-123",
        proof,
      ),
    ).toBe(true);
    expect(
      await verifyRoomAdmissionProof(
        wrongKey,
        "room-auth",
        "peer-alice",
        "nonce-123",
        proof,
      ),
    ).toBe(false);
    expect(
      await verifyRoomAdmissionProof(
        key,
        "room-auth",
        "peer-mallory",
        "nonce-123",
        proof,
      ),
    ).toBe(false);
    expect(
      await verifyRoomAdmissionProof(
        key,
        "room-auth",
        "peer-alice",
        "other-nonce",
        proof,
      ),
    ).toBe(false);
    expect(
      await verifyRoomAdmissionProof(
        key,
        "room-auth",
        "peer-alice",
        "nonce-123",
        "not!valid",
      ),
    ).toBe(false);
  });

  it("round-trips AES-256-GCM room payloads and rejects wrong key, wrong roomId, or tampering", async () => {
    const key = await deriveRoomKeyBytes({
      roomId: "room-enc",
      inviteKey: "k-enc",
    });
    const otherKey = await deriveRoomKeyBytes({
      roomId: "room-enc",
      inviteKey: "k-other",
    });

    const env = await encryptRoomPayload(key, "room-enc", {
      method: "room/message",
      params: { text: "top secret room message" },
    });
    expect(env.alg).toBe("aes-256-gcm");

    const decoded = await decryptRoomPayload<{
      method: string;
      params: { text: string };
    }>(key, "room-enc", env);
    expect(decoded.params.text).toBe("top secret room message");

    await expect(
      decryptRoomPayload(otherKey, "room-enc", env),
    ).rejects.toThrow();
    await expect(
      decryptRoomPayload(key, "different-room", env),
    ).rejects.toThrow();
    await expect(
      decryptRoomPayload(key, "room-enc", {
        ...env,
        ct: env.ct.slice(0, -2) + (env.ct.endsWith("AA") ? "BB" : "AA"),
      }),
    ).rejects.toThrow();
  });

  it("encrypts/decrypts encoded media frames preserving headers and degrades gracefully", async () => {
    const roomKey = await deriveRoomKeyBytes({
      roomId: "room-media",
      inviteKey: "k-media",
    });
    const frameKey = await importMediaFrameKey(roomKey);
    const frame = new Uint8Array([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 42, 43, 44, 45, 46,
    ]);

    const enc = await encryptMediaFrame(frameKey, frame, 10);
    expect(Array.from(enc.subarray(0, 10))).toEqual(
      Array.from(frame.subarray(0, 10)),
    );
    expect(enc.byteLength).toBeGreaterThan(frame.byteLength);

    const dec = await decryptMediaFrame(frameKey, enc, 10);
    expect(dec).toEqual(frame);

    await expect(
      attachMediaFrameEncryption(undefined, roomKey),
    ).resolves.toEqual({ active: false, transformedStreams: 0 });
  });

  it("derives 1-on-1 peer session keys, non-secret key IDs, and canonical pair IDs", async () => {
    const kOnly = await derivePeerSessionKey({
      hostPeerId: "host-1",
      inviteKey: "inv-k-1",
    });
    const roomSame = await deriveRoomKeyBytes({
      roomId: "host-1",
      inviteKey: "inv-k-1",
    });
    expect(kOnly.byteLength).toBe(32);
    expect(kOnly).not.toEqual(roomSame);

    const withPw = await derivePeerSessionKey({
      hostPeerId: "host-1",
      inviteKey: "inv-k-1",
      passphrase: "optional-password",
      pbkdf2Iterations: 1_000,
    });
    expect(withPw).not.toEqual(kOnly);

    const pwOnly = await derivePeerSessionKey({
      hostPeerId: "host-1",
      passphrase: "optional-password",
      pbkdf2Iterations: 1_000,
    });
    expect(pwOnly).not.toEqual(withPw);

    const keyId1 = await computePeerInviteKeyId("inv-k-1");
    const keyId2 = await computePeerInviteKeyId("inv-k-1");
    const keyId3 = await computePeerInviteKeyId("inv-k-2");
    expect(keyId1).toMatch(/^[0-9a-f]{16}$/);
    expect(keyId1).toBe(keyId2);
    expect(keyId1).not.toBe(keyId3);

    expect(canonicalPeerPairId("bob", "alice")).toBe("alice:bob");
    expect(canonicalPeerPairId("alice", "bob")).toBe("alice:bob");
  });
});
