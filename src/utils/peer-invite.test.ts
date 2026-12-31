import {
  MAX_INVITE_DECOMPRESSED_BYTES,
  MAX_INVITE_ENCODED_LENGTH,
  buildPeerInviteUrl,
  decodePeerInvite,
  deriveRendezvousInfoHash,
  encodePeerInvite,
  formatIceServersInput,
  generateInviteSecret,
  isPrivateOrLocalHost,
  parseIceServersInput,
  parseJoinUrl,
  resolveShareBaseUrl,
  type PeerInviteBundle,
} from "./peer-invite.js";

describe("peer-invite", () => {
  describe("generateInviteSecret", () => {
    it("produces a unique 32-byte unpadded base64url secret (43 chars)", () => {
      const a = generateInviteSecret();
      const b = generateInviteSecret();
      expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(b).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(a).not.toBe(b);
    });
  });

  describe("encodePeerInvite / decodePeerInvite", () => {
    it("round-trips peer, room, folder, call, and sdp bundles with optional fields", async () => {
      const secret = generateInviteSecret();
      const cases: PeerInviteBundle[] = [
        {
          v: 1,
          type: "peer",
          id: "peer-abc-123",
          name: "Alice",
          pubkey: "abcdef0123456789",
          alg: "ecdsa-p384",
          k: secret,
          suite: "mlkem768-x25519",
          server: {
            host: "signal.example.com",
            port: 8443,
            path: "/peerjs",
            secure: true,
          },
          token: "tok-123",
        },
        {
          v: 1,
          type: "room",
          id: "room-42",
          host: "host-peer-1",
          name: "Design Review",
          k: secret,
          token: "tok-room",
        },
        {
          v: 1,
          type: "folder",
          id: "folder-9",
          host: "host-peer-2",
          name: "Shared Notes",
          k: secret,
        },
        {
          v: 1,
          type: "call",
          id: "call-7",
          host: "host-peer-3",
          name: "Standup",
        },
        {
          v: 1,
          type: "sdp",
          id: "sdp-1",
          sdp: "v=0\r\no=- 123 2 IN IP4 127.0.0.1\r\ns=-\r\n",
        },
      ];

      for (const bundle of cases) {
        const encoded = await encodePeerInvite(bundle);
        expect(encoded.startsWith("gz.") || encoded.startsWith("raw.")).toBe(
          true,
        );
        const decoded = await decodePeerInvite(encoded);
        expect(decoded).toEqual(bundle);
      }
    });

    it("decodes raw. fallback format cleanly", async () => {
      const bundle: PeerInviteBundle = {
        v: 1,
        type: "peer",
        id: "peer-raw-1",
        name: "Raw Peer",
      };
      const encoded = await encodePeerInvite(bundle, { forceRaw: true });
      expect(encoded.startsWith("raw.")).toBe(true);
      await expect(decodePeerInvite(encoded)).resolves.toEqual(bundle);
    });

    it("uses gz. prefix when compression is available", async () => {
      const bundle: PeerInviteBundle = {
        v: 1,
        type: "room",
        id: "room-gz-1",
        host: "host-gz-1",
        name: "A room with repeated repeated repeated repeated text",
      };
      const encoded = await encodePeerInvite(bundle);
      expect(encoded.startsWith("gz.")).toBe(true);
      await expect(decodePeerInvite(encoded)).resolves.toEqual(bundle);
    });

    it("rejects invalid version, unknown type, and empty id", async () => {
      const encRaw = (obj: unknown) =>
        `raw.${Buffer.from(JSON.stringify(obj), "utf8").toString("base64url")}`;

      await expect(
        decodePeerInvite(encRaw({ v: 2, type: "peer", id: "x" })),
      ).rejects.toThrow(/version/i);
      await expect(
        decodePeerInvite(encRaw({ v: 1, type: "unknown", id: "x" })),
      ).rejects.toThrow(/type/i);
      await expect(
        decodePeerInvite(encRaw({ v: 1, type: "peer", id: "   " })),
      ).rejects.toThrow(/id/i);
    });

    it("rejects invalid server host and port values", async () => {
      await expect(
        encodePeerInvite({
          v: 1,
          type: "peer",
          id: "p1",
          server: { host: "https://bad.example.com" },
        }),
      ).rejects.toThrow(/server host/i);

      await expect(
        encodePeerInvite({
          v: 1,
          type: "peer",
          id: "p1",
          server: { host: "bad host.com" },
        }),
      ).rejects.toThrow(/server host/i);

      await expect(
        encodePeerInvite({
          v: 1,
          type: "peer",
          id: "p1",
          server: { host: "good.example.com", port: 70000 },
        }),
      ).rejects.toThrow(/server port/i);
    });

    it("rejects malformed base64url, invalid JSON, and oversized payloads", async () => {
      await expect(decodePeerInvite("bad-prefix")).rejects.toThrow(/format/i);
      await expect(decodePeerInvite("raw.%%%invalid%%%")).rejects.toThrow();
      await expect(
        decodePeerInvite(
          `raw.${Buffer.from("{not json", "utf8").toString("base64url")}`,
        ),
      ).rejects.toThrow();
      await expect(
        decodePeerInvite("raw." + "a".repeat(MAX_INVITE_ENCODED_LENGTH + 1)),
      ).rejects.toThrow(/length|size/i);

      // Zip-bomb / oversized decompressed payload cap
      const huge = JSON.stringify({
        v: 1,
        type: "sdp",
        id: "huge",
        sdp: "A".repeat(MAX_INVITE_DECOMPRESSED_BYTES + 1024),
      });
      const zlib = await import("node:zlib");
      const gz = zlib.gzipSync(Buffer.from(huge, "utf8")).toString("base64url");
      await expect(decodePeerInvite(`gz.${gz}`)).rejects.toThrow(/size|limit/i);
    });
  });

  describe("buildPeerInviteUrl / parseJoinUrl", () => {
    it("preserves origin and pathname when building ?join= URLs", async () => {
      const bundle: PeerInviteBundle = {
        v: 1,
        type: "peer",
        id: "peer-1",
        k: generateInviteSecret(),
      };
      const url = await buildPeerInviteUrl(
        "https://xt-ml.github.io/shadow-claw/?foo=bar",
        bundle,
      );
      const parsed = new URL(url);
      expect(parsed.origin).toBe("https://xt-ml.github.io");
      expect(parsed.pathname).toBe("/shadow-claw/");
      expect(parsed.searchParams.has("join")).toBe(true);

      const extracted = await parseJoinUrl(url);
      expect(extracted).toEqual(bundle);
    });

    it("parses legacy ?peer= and ?room=&host=&name= links identically", async () => {
      await expect(
        parseJoinUrl("https://xt-ml.github.io/shadow-claw/?peer=legacy-peer-1"),
      ).resolves.toEqual({ v: 1, type: "peer", id: "legacy-peer-1" });

      await expect(
        parseJoinUrl(
          "https://xt-ml.github.io/shadow-claw/?room=r-1&host=h-1&name=Team+Room",
        ),
      ).resolves.toEqual({
        v: 1,
        type: "room",
        id: "r-1",
        host: "h-1",
        name: "Team Room",
      });

      await expect(
        parseJoinUrl("https://xt-ml.github.io/shadow-claw/"),
      ).resolves.toBeNull();
    });
  });

  describe("deriveRendezvousInfoHash", () => {
    it("returns deterministic 40-char lowercase hex (20 bytes) sensitive to topic and secret", async () => {
      const k1 = generateInviteSecret();
      const k2 = generateInviteSecret();
      const h1a = await deriveRendezvousInfoHash("room-1", k1);
      const h1b = await deriveRendezvousInfoHash("room-1", k1);
      const h2 = await deriveRendezvousInfoHash("room-1", k2);
      const h3 = await deriveRendezvousInfoHash("room-2", k1);

      expect(h1a).toMatch(/^[0-9a-f]{40}$/);
      expect(h1a).toBe(h1b);
      expect(h1a).not.toBe(h2);
      expect(h1a).not.toBe(h3);
    });
  });

  describe("parseIceServersInput / formatIceServersInput", () => {
    it("parses newline/comma STUN/TURN URLs and JSON arrays while rejecting bad schemes", () => {
      const parsed = parseIceServersInput(
        "stun:stun.l.google.com:19302\nstuns:stun.example.com:5349, turn:turn.example.com:3478?transport=udp",
      );
      expect(parsed).toEqual([
        { urls: "stun:stun.l.google.com:19302" },
        { urls: "stuns:stun.example.com:5349" },
        { urls: "turn:turn.example.com:3478?transport=udp" },
      ]);
      expect(formatIceServersInput(parsed)).toContain(
        "stun:stun.l.google.com:19302",
      );

      const jsonInput = JSON.stringify([
        {
          urls: ["turns:turn.example.com:5349"],
          username: "u",
          credential: "p",
        },
      ]);
      const parsedJson = parseIceServersInput(jsonInput);
      expect(parsedJson).toEqual([
        {
          urls: ["turns:turn.example.com:5349"],
          username: "u",
          credential: "p",
        },
      ]);
      expect(formatIceServersInput(parsedJson)).toContain('"username": "u"');

      expect(() => parseIceServersInput("https://not-ice.example.com")).toThrow(
        /ice server/i,
      );
      expect(() => parseIceServersInput("ws://bad.example.com")).toThrow(
        /ice server/i,
      );
      expect(parseIceServersInput("   ")).toEqual([]);
    });
  });

  describe("multi-rendezvous and swarm bootstrap fields", () => {
    it("round-trips wt, nostr, and peers arrays and deduplicates", async () => {
      const bundle: PeerInviteBundle = {
        v: 1,
        type: "peer",
        id: "peer-home-1",
        k: generateInviteSecret(),
        wt: [
          "wss://tracker.openwebtorrent.com/",
          "wss://tracker.openwebtorrent.com",
          "wss://tracker.webtorrent.dev/",
        ],
        nostr: ["wss://relay.damus.io/", "wss://nos.lol/"],
        peers: ["peer-a", "peer-b", "peer-a", "  "],
      };
      const encoded = await encodePeerInvite(bundle);
      const decoded = await decodePeerInvite(encoded);
      expect(decoded.wt).toEqual([
        "wss://tracker.openwebtorrent.com/",
        "wss://tracker.webtorrent.dev/",
      ]);
      expect(decoded.nostr).toEqual([
        "wss://relay.damus.io/",
        "wss://nos.lol/",
      ]);
      expect(decoded.peers).toEqual(["peer-a", "peer-b"]);
    });

    it("rejects non-wss URLs and non-arrays in wt, nostr, and peers", async () => {
      await expect(
        encodePeerInvite({
          v: 1,
          type: "peer",
          id: "p1",
          wt: ["ws://insecure.example.org"],
        }),
      ).rejects.toThrow(/wss:\/\//);

      await expect(
        encodePeerInvite({
          v: 1,
          type: "peer",
          id: "p1",
          nostr: ["https://not-ws.example.org"],
        }),
      ).rejects.toThrow(/wss:\/\//);

      await expect(
        encodePeerInvite({
          v: 1,
          type: "peer",
          id: "p1",
          wt: "wss://tracker.openwebtorrent.com" as any,
        }),
      ).rejects.toThrow(/array/i);

      await expect(
        encodePeerInvite({
          v: 1,
          type: "peer",
          id: "p1",
          peers: "peer-a" as any,
        }),
      ).rejects.toThrow(/array/i);

      const pwBundle = await decodePeerInvite(
        await encodePeerInvite({
          v: 1,
          type: "room",
          id: "room-pw-1",
          host: "host-1",
          pw: true,
        }),
      );
      expect(pwBundle.pw).toBe(true);

      await expect(
        encodePeerInvite({
          v: 1,
          type: "room",
          id: "room-pw-bad",
          pw: "yes" as any,
        }),
      ).rejects.toThrow(/boolean/i);

      const iceBundle = await decodePeerInvite(
        await encodePeerInvite({
          v: 1,
          type: "peer",
          id: "peer-ice-1",
          ice: [
            { urls: "stun:stun.cloudflare.com:3478" },
            {
              urls: ["turns:turn.example.com:443?transport=tcp"],
              username: "guest-user",
              credential: "short-lived-token",
            },
          ],
        }),
      );
      expect(iceBundle.ice).toEqual([
        { urls: "stun:stun.cloudflare.com:3478" },
        {
          urls: ["turns:turn.example.com:443?transport=tcp"],
          username: "guest-user",
          credential: "short-lived-token",
        },
      ]);

      await expect(
        encodePeerInvite({
          v: 1,
          type: "peer",
          id: "peer-ice-bad",
          ice: [{ urls: "https://not-ice.example.com" }],
        }),
      ).rejects.toThrow(/ice server/i);

      await expect(
        encodePeerInvite({
          v: 1,
          type: "peer",
          id: "peer-ice-nonarray",
          ice: "stun:stun.example.com:3478" as any,
        }),
      ).rejects.toThrow(/array/i);
    });
  });

  describe("isPrivateOrLocalHost / resolveShareBaseUrl", () => {
    it("identifies loopback, private LAN, and mDNS hostnames", () => {
      expect(isPrivateOrLocalHost("localhost")).toBe(true);
      expect(isPrivateOrLocalHost("127.0.0.1")).toBe(true);
      expect(isPrivateOrLocalHost("[::1]")).toBe(true);
      expect(isPrivateOrLocalHost("192.168.1.50")).toBe(true);
      expect(isPrivateOrLocalHost("10.0.0.12")).toBe(true);
      expect(isPrivateOrLocalHost("172.20.1.5")).toBe(true);
      expect(isPrivateOrLocalHost("local-server.local")).toBe(true);

      expect(isPrivateOrLocalHost("xt-ml.github.io")).toBe(false);
      expect(isPrivateOrLocalHost("example.com")).toBe(false);
      expect(isPrivateOrLocalHost("172.32.0.1")).toBe(false);
    });

    it("prefers public GitHub Pages siteUrl when sharing from local/LAN origins", () => {
      expect(
        resolveShareBaseUrl(
          "http://192.168.1.50:8888/",
          "https://xt-ml.github.io/shadow-claw/",
        ),
      ).toBe("https://xt-ml.github.io/shadow-claw/");

      expect(
        resolveShareBaseUrl(
          "https://custom.example.org/app/",
          "https://xt-ml.github.io/shadow-claw/",
        ),
      ).toBe("https://custom.example.org/app/");

      expect(resolveShareBaseUrl("http://localhost:8888/", null)).toBe(
        "http://localhost:8888/",
      );
    });
  });
});
