import { jest } from "@jest/globals";
import { computeSha256 } from "../../utils/crypto.js";
import {
  GossipContentResolver,
  SimpleBloomFilter,
  type ContentResolver,
} from "./content-resolver.js";

describe("SimpleBloomFilter", () => {
  it("reports inserted hashes as maybePresent and stays compact", () => {
    const filter = new SimpleBloomFilter(256, 3);
    filter.add("abc123");
    filter.add("def456");

    expect(filter.has("abc123")).toBe(true);
    expect(filter.has("def456")).toBe(true);
    expect(filter.toBytes().byteLength).toBe(32);
  });
});

describe("GossipContentResolver", () => {
  it("tracks provided hashes, emits gossip queries, and verifies SHA-256 on fetch", async () => {
    const gossipSend = jest.fn(() => true);
    const bytes = new TextEncoder().encode("hello shadowclaw p2p");
    const sha256 = await computeSha256(bytes);

    const resolver = new GossipContentResolver({
      localPeerId: "node-a",
      sendGossip: gossipSend,
      readLocalBytes: async (hash) => (hash === sha256 ? bytes : null),
    });

    await resolver.provide(sha256, {
      size: bytes.byteLength,
      mime: "text/plain",
    });
    expect(resolver.buildBloomFilter().has(sha256)).toBe(true);

    const providers = await resolver.findProviders(sha256);
    expect(providers.map((p) => p.peerId)).toContain("node-a");

    const fetched = await resolver.fetch(sha256);
    expect(fetched).not.toBeNull();
    expect(new TextDecoder().decode(fetched!)).toBe("hello shadowclaw p2p");

    // Simulate remote peer announcing a hash
    resolver.handleGossipMessage("node-b", "content/have", {
      sha256: "b".repeat(64),
      size: 128,
    });
    const remoteProviders = await resolver.findProviders("b".repeat(64));
    expect(remoteProviders).toEqual([
      expect.objectContaining({ peerId: "node-b", size: 128 }),
    ]);

    // Trigger per-hash query for unknown hash
    await resolver.findProviders("c".repeat(64));
    expect(gossipSend).toHaveBeenCalledWith(
      "content/query",
      expect.objectContaining({ sha256: "c".repeat(64), fromPeerId: "node-a" }),
    );
  });

  it("rejects corrupted bytes when SHA-256 does not match", async () => {
    const expected = await computeSha256(new TextEncoder().encode("good"));
    const badBytes = new TextEncoder().encode("tampered!");

    const resolver = new GossipContentResolver({
      localPeerId: "node-a",
      readLocalBytes: async () => badBytes,
    });

    await expect(resolver.fetch(expected)).rejects.toThrow(
      /sha-?256|mismatch/i,
    );
  });

  it("delegates to optional backbone ContentResolver when available", async () => {
    const hash = "a".repeat(64);
    const delegate: ContentResolver = {
      provide: jest.fn(async () => {}),
      findProviders: jest.fn(async () => [
        { peerId: "dht-peer-1", source: "dht", size: 42 },
      ]),
      fetch: jest.fn(async () => null),
    };
    const resolver = new GossipContentResolver({
      localPeerId: "node-a",
      delegate,
    });

    const providers = await resolver.findProviders(hash);
    expect(delegate.findProviders).toHaveBeenCalledWith(hash);
    expect(providers).toEqual([
      expect.objectContaining({ peerId: "dht-peer-1", source: "dht" }),
    ]);
  });
});
