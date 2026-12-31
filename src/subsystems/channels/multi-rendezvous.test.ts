import { jest } from "@jest/globals";
import {
  buildResilientIceServers,
  DEFAULT_NOSTR_RELAYS,
  DEFAULT_WEBTORRENT_TRACKERS,
  MeshRelayFallback,
  MultiRendezvousCoordinator,
  parseEndpointList,
  resolveEffectiveRendezvousEndpoints,
} from "./multi-rendezvous.js";
import type {
  PeerTransportAdapter,
  PeerTransportKind,
  RendezvousSignalMessage,
} from "./peer-transport-adapter.js";

function makeFakeAdapter(
  name: string,
  kind: PeerTransportKind,
): PeerTransportAdapter & {
  emitSignal: (msg: Partial<RendezvousSignalMessage>) => void;
  stopSpy: jest.Mock;
} {
  let cb: ((msg: RendezvousSignalMessage) => void) | null = null;
  const stopSpy = jest.fn(async () => {});
  return {
    name,
    kind,
    stopSpy,
    start: jest.fn(async () => {}),
    stop: stopSpy,
    connect: jest.fn(async () => {}),
    sendSignal: jest.fn(async () => true),
    onSignal: (handler) => {
      cb = handler;
      return () => {
        cb = null;
      };
    },
    getStatus: () => "connected",
    emitSignal: (msg) => {
      cb?.({
        adapter: kind,
        topicId: "topic-1",
        fromPeerId: "peer-remote",
        signalKind: "answer",
        payload: { sdp: "ok" },
        timestamp: Date.now(),
        ...msg,
      });
    },
  };
}

describe("MultiRendezvousCoordinator", () => {
  it("races adapters in parallel, picks first valid signal, and stops losing adapters", async () => {
    const peerjs = makeFakeAdapter("peerjs-primary", "peerjs");
    const webtorrent = makeFakeAdapter("wt-fallback", "webtorrent");
    const nostr = makeFakeAdapter("nostr-fallback", "nostr");

    const coordinator = new MultiRendezvousCoordinator([
      peerjs,
      webtorrent,
      nostr,
    ]);

    const racePromise = coordinator.race("topic-1", "secret-k", {
      timeoutMs: 2000,
    });
    await new Promise((r) => setTimeout(r, 10));
    webtorrent.emitSignal({ fromPeerId: "peer-home" });

    const result = await racePromise;
    expect(result.winnerName).toBe("wt-fallback");
    expect(peerjs.stopSpy).toHaveBeenCalledTimes(1);
    expect(nostr.stopSpy).toHaveBeenCalledTimes(1);
    expect(webtorrent.stopSpy).not.toHaveBeenCalled();
  });

  it("buildResilientIceServers merges multi-STUN defaults with custom ICE servers", () => {
    const servers = buildResilientIceServers([
      { urls: "turn:turn.example.com:443?transport=tcp", username: "u" },
    ]);
    expect(servers.length).toBeGreaterThanOrEqual(2);
    expect(servers.some((s) => String(s.urls).includes("stun:"))).toBe(true);
    expect(
      servers.some((s) => String(s.urls).includes("turn.example.com")),
    ).toBe(true);
  });

  it("MeshRelayFallback relays frames via a cone-NAT helper peer when direct fails", () => {
    const send = jest.fn(() => true);
    const fallback = new MeshRelayFallback(send);
    fallback.registerRelayPeer("relay-b");
    expect(fallback.getRelayPeers()).toEqual(["relay-b"]);
    expect(
      fallback.relayFrame("peer-c", { kind: "enc-frame", ct: "abc" }),
    ).toBe(true);
    expect(send).toHaveBeenCalledWith("relay-b", {
      targetPeerId: "peer-c",
      frame: { kind: "enc-frame", ct: "abc" },
    });
  });

  it("resolveEffectiveRendezvousEndpoints respects opt-in, defaults, custom lists, and wss validation", () => {
    expect(
      resolveEffectiveRendezvousEndpoints({
        enabled: false,
        webtorrentTrackers: ["wss://tracker.example.org"],
        nostrRelays: ["wss://relay.example.org"],
      }),
    ).toEqual({ trackers: [], relays: [], usingDefaults: false });

    expect(
      resolveEffectiveRendezvousEndpoints({
        enabled: true,
        webtorrentTrackers: [],
        nostrRelays: "",
      }),
    ).toEqual({
      trackers: [...DEFAULT_WEBTORRENT_TRACKERS],
      relays: [...DEFAULT_NOSTR_RELAYS],
      usingDefaults: true,
    });

    expect(
      resolveEffectiveRendezvousEndpoints({
        enabled: true,
        webtorrentTrackers: "wss://custom.tracker.example\n",
        nostrRelays: "",
      }),
    ).toEqual({
      trackers: ["wss://custom.tracker.example/"],
      relays: [],
      usingDefaults: false,
    });

    expect(() =>
      resolveEffectiveRendezvousEndpoints({
        enabled: true,
        webtorrentTrackers: ["ws://insecure.example.org"],
      }),
    ).toThrow(/wss:\/\//);

    expect(
      parseEndpointList("wss://a.example, wss://b.example\n\nwss://c.example"),
    ).toEqual(["wss://a.example", "wss://b.example", "wss://c.example"]);
  });
});
