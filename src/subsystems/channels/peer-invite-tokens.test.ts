import { PeerInviteTokenStore } from "./peer-invite-tokens.js";

describe("PeerInviteTokenStore", () => {
  it("issues high-entropy tokens and enforces default single-use redemption", () => {
    const store = new PeerInviteTokenStore();
    const record = store.issueToken({ scope: "peer", targetId: "host-1" });
    expect(record.token).toMatch(/^[A-Za-z0-9_-]{22,}$/);
    expect(record.maxUses).toBe(1);

    const first = store.redeemToken(record.token, "peer-a", "peer", "host-1");
    expect(first.ok).toBe(true);

    const second = store.redeemToken(record.token, "peer-b", "peer", "host-1");
    expect(second).toEqual({ ok: false, reason: "exhausted" });
  });

  it("supports multi-use tokens, scope checks, TTL expiry, and unknown tokens", () => {
    let now = 1_000_000;
    const store = new PeerInviteTokenStore(() => now);
    const record = store.issueToken({
      scope: "room",
      targetId: "room-42",
      maxUses: 2,
      ttlMs: 5_000,
    });

    expect(store.redeemToken("missing", "p1", "room", "room-42")).toEqual({
      ok: false,
      reason: "not_found",
    });
    expect(store.redeemToken(record.token, "p1", "peer", "room-42")).toEqual({
      ok: false,
      reason: "scope_mismatch",
    });
    expect(store.redeemToken(record.token, "p1", "room", "other-room")).toEqual(
      {
        ok: false,
        reason: "scope_mismatch",
      },
    );

    expect(store.redeemToken(record.token, "p1", "room", "room-42").ok).toBe(
      true,
    );
    now += 6_000;
    expect(store.redeemToken(record.token, "p2", "room", "room-42")).toEqual({
      ok: false,
      reason: "expired",
    });
  });

  it("revokes tokens, lists active tokens, and serializes/hydrates state", () => {
    const now = 5_000;
    const store = new PeerInviteTokenStore(() => now);
    const t1 = store.issueToken({
      scope: "peer",
      targetId: "h1",
      ttlMs: 10_000,
    });
    const t2 = store.issueToken({
      scope: "folder",
      targetId: "f1",
      ttlMs: 10_000,
    });

    expect(store.listActiveTokens()).toHaveLength(2);
    expect(store.revokeToken(t1.token)).toBe(true);
    expect(store.revokeToken("unknown")).toBe(false);
    expect(store.listActiveTokens()).toHaveLength(1);

    const restored = new PeerInviteTokenStore(() => now);
    restored.hydrate(store.serialize());
    expect(restored.listActiveTokens()).toHaveLength(1);
    expect(restored.redeemToken(t2.token, "peer-z", "folder", "f1").ok).toBe(
      true,
    );
  });
});
