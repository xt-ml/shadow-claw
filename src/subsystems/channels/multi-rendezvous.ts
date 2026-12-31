/**
 * ShadowClaw — Multi-Rendezvous Race Coordinator & Peer-Assisted Mesh Relay
 *
 * Races PeerJS (primary) alongside opt-in WebTorrent `wss://` trackers and
 * Nostr `wss://` relays in parallel. The first valid authenticated signal wins
 * and idle losing adapters are closed cleanly. Also supplies resilient
 * multi-STUN ICE server defaults and cone-NAT peer relay fallback helpers.
 */

import type {
  PeerTransportAdapter,
  RendezvousRaceResult,
  RendezvousSignalMessage,
} from "./peer-transport-adapter.js";
import { validateWssUrls } from "./webtorrent-tracker-signaling.js";

export const DEFAULT_WEBTORRENT_TRACKERS: readonly string[] = [
  "wss://tracker.openwebtorrent.com",
  "wss://tracker.webtorrent.dev",
  "wss://tracker.btorrent.xyz",
];

export const DEFAULT_NOSTR_RELAYS: readonly string[] = [
  "wss://relay.damus.io",
  "wss://nos.lol",
  "wss://relay.nostr.band",
];

export function parseEndpointList(raw?: string | string[]): string[] {
  if (!raw) {
    return [];
  }
  const items = Array.isArray(raw) ? raw : raw.split(/[\r\n,]+/);
  return items.map((s) => s.trim()).filter(Boolean);
}

export function resolveEffectiveRendezvousEndpoints(opts: {
  enabled: boolean;
  webtorrentTrackers?: string | string[];
  nostrRelays?: string | string[];
}): { trackers: string[]; relays: string[]; usingDefaults: boolean } {
  if (!opts.enabled) {
    return { trackers: [], relays: [], usingDefaults: false };
  }

  const trackers = validateWssUrls(
    parseEndpointList(opts.webtorrentTrackers),
    "WebTorrent tracker",
  );
  const relays = validateWssUrls(
    parseEndpointList(opts.nostrRelays),
    "Nostr relay",
  );

  if (trackers.length === 0 && relays.length === 0) {
    return {
      trackers: [...DEFAULT_WEBTORRENT_TRACKERS],
      relays: [...DEFAULT_NOSTR_RELAYS],
      usingDefaults: true,
    };
  }

  return { trackers, relays, usingDefaults: false };
}

export const DEFAULT_RESILIENT_STUN_SERVERS: readonly RTCIceServer[] = [
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun1.l.google.com:19302" },
  { urls: "stun:stun.cloudflare.com:3478" },
];

/**
 * Merge multi-STUN defaults with any user-configured STUN/TURN/ICE-TCP entries,
 * deduplicating identical URL strings.
 */
export function buildResilientIceServers(
  customServers: RTCIceServer[] = [],
): RTCIceServer[] {
  const seen = new Set<string>();
  const out: RTCIceServer[] = [];

  for (const server of [...DEFAULT_RESILIENT_STUN_SERVERS, ...customServers]) {
    const key = Array.isArray(server.urls)
      ? server.urls.join(",")
      : String(server.urls);
    if (!key || seen.has(key)) {
      continue;
    }
    seen.add(key);
    out.push(server);
  }
  return out;
}

export class MultiRendezvousCoordinator {
  private _adapters: PeerTransportAdapter[];

  constructor(adapters: PeerTransportAdapter[]) {
    this._adapters = [...adapters];
  }

  async race(
    topicId: string,
    secretK?: string,
    options: { timeoutMs?: number } = {},
  ): Promise<RendezvousRaceResult> {
    if (this._adapters.length === 0) {
      throw new Error("No rendezvous adapters configured");
    }

    const timeoutMs = options.timeoutMs ?? 15_000;
    const startedAt = Date.now();
    const unsubs: Array<() => void> = [];

    return new Promise<RendezvousRaceResult>((resolve, reject) => {
      let settled = false;

      const timer = setTimeout(async () => {
        if (settled) return;
        settled = true;
        for (const unsub of unsubs) unsub();
        await Promise.allSettled(this._adapters.map((a) => a.stop()));
        reject(
          new Error(`Multi-rendezvous race timed out after ${timeoutMs}ms`),
        );
      }, timeoutMs);

      const finish = async (
        winner: PeerTransportAdapter,
        signal: RendezvousSignalMessage,
      ) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        for (const unsub of unsubs) unsub();

        const losers = this._adapters.filter((a) => a !== winner);
        await Promise.allSettled(losers.map((a) => a.stop()));

        resolve({
          winner,
          winnerName: winner.name,
          elapsedMs: Date.now() - startedAt,
          signal,
          closedAdapters: losers.map((a) => a.name),
        });
      };

      for (const adapter of this._adapters) {
        const unsub = adapter.onSignal((signal) => {
          void finish(adapter, signal);
        });
        unsubs.push(unsub);
        void adapter
          .start()
          .then(() => adapter.connect(topicId, secretK))
          .catch(() => {
            // Individual adapter failures must not abort the race
          });
      }
    });
  }
}

/**
 * Peer-Assisted Mesh Relay helper for double symmetric NAT / CGNAT scenarios:
 * routes opaque encrypted frames through any connected reachable helper peer.
 */
export class MeshRelayFallback {
  private _relayPeers = new Set<string>();
  private _sendToRelay: (
    relayPeerId: string,
    envelope: { targetPeerId: string; frame: unknown },
  ) => boolean;

  constructor(
    sendToRelay: (
      relayPeerId: string,
      envelope: { targetPeerId: string; frame: unknown },
    ) => boolean,
  ) {
    this._sendToRelay = sendToRelay;
  }

  registerRelayPeer(peerId: string): void {
    const clean = peerId.trim();
    if (clean) {
      this._relayPeers.add(clean);
    }
  }

  unregisterRelayPeer(peerId: string): void {
    this._relayPeers.delete(peerId.trim());
  }

  getRelayPeers(): string[] {
    return Array.from(this._relayPeers);
  }

  relayFrame(targetPeerId: string, frame: unknown): boolean {
    for (const relayPeerId of this._relayPeers) {
      if (relayPeerId === targetPeerId) {
        continue;
      }
      if (this._sendToRelay(relayPeerId, { targetPeerId, frame })) {
        return true;
      }
    }
    return false;
  }
}
