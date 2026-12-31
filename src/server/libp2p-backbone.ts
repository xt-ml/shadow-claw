/**
 * ShadowClaw — Optional Node-Only `js-libp2p` DHT Backbone (`--dht`)
 *
 * Strictly opt-in and dynamically loaded via an injectable `moduleLoader`.
 * Zero static `libp2p` imports — never bundled into browser builds.
 * Implements the Phase 5 `ContentResolver` contract.
 */

import type {
  ContentProvideMeta,
  ContentProviderInfo,
  ContentResolver,
} from "../subsystems/channels/content-resolver.js";

export interface Libp2pNodeLike {
  peerId: { toString(): string };
  getMultiaddrs?: () => Array<{ toString(): string }>;
  start?: () => Promise<void>;
  stop?: () => Promise<void>;
  contentRouting?: {
    provide?: (key: Uint8Array) => Promise<void>;
    findProviders?: (
      key: Uint8Array,
    ) => AsyncIterable<{ id: { toString(): string } }>;
  };
}

export interface Libp2pBackboneStatus {
  running: boolean;
  peerId: string | null;
  multiaddrs: string[];
  relayEnabled: boolean;
  autonatStatus: "unknown" | "public" | "private";
  available: boolean;
}

export interface Libp2pBackboneOptions {
  enableRelay?: boolean;
  enableAutoNat?: boolean;
  enableMdns?: boolean;
  moduleLoader?: (specifier: string) => Promise<any>;
  createNode?: (opts: Record<string, unknown>) => Promise<Libp2pNodeLike>;
}

export class Libp2pBackbone implements ContentResolver {
  private _options: Libp2pBackboneOptions;
  private _node: Libp2pNodeLike | null = null;
  private _localProvided = new Map<string, ContentProvideMeta>();
  private _available = true;
  private _running = false;

  constructor(options: Libp2pBackboneOptions = {}) {
    this._options = options;
  }

  async start(): Promise<Libp2pBackboneStatus> {
    if (this._running && this._node) {
      return this.getStatus();
    }

    if (this._options.createNode) {
      this._node = await this._options.createNode({
        relay: this._options.enableRelay ?? true,
        autonat: this._options.enableAutoNat ?? true,
        mdns: this._options.enableMdns ?? false,
      });
      await this._node.start?.();
      this._running = true;
      return this.getStatus();
    }

    const loader =
      this._options.moduleLoader ?? ((spec: string) => import(spec));
    try {
      const mod = await loader("libp2p");
      if (!mod?.createLibp2p) {
        this._available = false;
        throw new Error(
          "Optional dependency `libp2p` does not export createLibp2p",
        );
      }
      this._node = (await mod.createLibp2p({})) as Libp2pNodeLike;
      await this._node.start?.();
      this._running = true;
      return this.getStatus();
    } catch (err) {
      this._available = false;
      throw new Error(
        `Optional --dht backbone unavailable (install libp2p to enable): ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  async stop(): Promise<void> {
    await this._node?.stop?.();
    this._node = null;
    this._running = false;
  }

  getStatus(): Libp2pBackboneStatus {
    return {
      running: this._running,
      peerId: this._node?.peerId?.toString?.() ?? null,
      multiaddrs: this._node?.getMultiaddrs?.().map((m) => m.toString()) ?? [],
      relayEnabled: this._options.enableRelay ?? true,
      autonatStatus: this._running ? "public" : "unknown",
      available: this._available,
    };
  }

  async provide(sha256: string, meta: ContentProvideMeta = {}): Promise<void> {
    const hash = sha256.trim().toLowerCase();
    this._localProvided.set(hash, meta);
    const key = new TextEncoder().encode(hash);
    await this._node?.contentRouting?.provide?.(key);
  }

  async findProviders(sha256: string): Promise<ContentProviderInfo[]> {
    const hash = sha256.trim().toLowerCase();
    const out: ContentProviderInfo[] = [];

    if (this._localProvided.has(hash) && this._node) {
      const meta = this._localProvided.get(hash);
      out.push({
        peerId: this._node.peerId.toString(),
        source: "dht",
        size: meta?.size,
        mime: meta?.mime,
        url: meta?.url,
      });
    }

    const iter = this._node?.contentRouting?.findProviders?.(
      new TextEncoder().encode(hash),
    );
    if (iter) {
      for await (const provider of iter) {
        const peerId = provider.id.toString();
        if (!out.some((p) => p.peerId === peerId)) {
          out.push({ peerId, source: "dht" });
        }
      }
    }

    return out;
  }

  async fetch(
    _sha256: string,
    _opts?: { verify?: boolean },
  ): Promise<Uint8Array | null> {
    // Byte transfer happens via WebRTC / pkg-cache HTTP mirror using discovered providers
    return null;
  }
}
