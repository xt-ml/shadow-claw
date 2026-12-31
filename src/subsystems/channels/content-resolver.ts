/**
 * ShadowClaw — Content-Addressed P2P Resolver
 *
 * Implements per-hash `content/query` / `content/have` gossip plus a compact
 * Bloom filter so peers never dump massive full manifests, verifies SHA-256 on
 * every fetched byte payload, and delegates seamlessly to optional Node DHT
 * (`js-libp2p`) backbone resolvers when attached.
 */

import { computeSha256 } from "../../utils/crypto.js";

export interface ContentProviderInfo {
  peerId: string;
  source: "local" | "gossip" | "dht" | "http";
  size?: number;
  mime?: string;
  url?: string;
  lastSeenAt?: number;
}

export interface ContentProvideMeta {
  size?: number;
  mime?: string;
  url?: string;
}

export interface ContentResolver {
  provide(sha256: string, meta?: ContentProvideMeta): Promise<void>;
  findProviders(sha256: string): Promise<ContentProviderInfo[]>;
  fetch(
    sha256: string,
    opts?: { verify?: boolean },
  ): Promise<Uint8Array | null>;
}

/**
 * Compact FNV-based Bloom filter for advertising local content hashes without
 * sending full manifests over WebRTC DataChannels.
 */
export class SimpleBloomFilter {
  private _bits: Uint8Array;
  private _sizeBits: number;
  private _hashCount: number;

  constructor(sizeBits = 256, hashCount = 3) {
    this._sizeBits = Math.max(8, sizeBits);
    this._hashCount = Math.max(1, hashCount);
    this._bits = new Uint8Array(Math.ceil(this._sizeBits / 8));
  }

  private hashAt(value: string, seed: number): number {
    let h = (2166136261 ^ seed) >>> 0;
    for (let i = 0; i < value.length; i++) {
      h ^= value.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return h % this._sizeBits;
  }

  add(value: string): void {
    const key = value.toLowerCase();
    for (let i = 0; i < this._hashCount; i++) {
      const bit = this.hashAt(key, i + 1);
      this._bits[bit >> 3] |= 1 << (bit & 7);
    }
  }

  has(value: string): boolean {
    const key = value.toLowerCase();
    for (let i = 0; i < this._hashCount; i++) {
      const bit = this.hashAt(key, i + 1);
      if ((this._bits[bit >> 3] & (1 << (bit & 7))) === 0) {
        return false;
      }
    }
    return true;
  }

  toBytes(): Uint8Array {
    return new Uint8Array(this._bits);
  }
}

export interface GossipContentResolverOptions {
  localPeerId: string;
  sendGossip?: (
    method: "content/query" | "content/have",
    payload: Record<string, unknown>,
  ) => boolean;
  readLocalBytes?: (sha256: string) => Promise<Uint8Array | null>;
  fetchFromPeer?: (
    sha256: string,
    provider: ContentProviderInfo,
  ) => Promise<Uint8Array | null>;
  delegate?: ContentResolver;
}

export class GossipContentResolver implements ContentResolver {
  private _localPeerId: string;
  private _sendGossip?: GossipContentResolverOptions["sendGossip"];
  private _readLocalBytes?: GossipContentResolverOptions["readLocalBytes"];
  private _fetchFromPeer?: GossipContentResolverOptions["fetchFromPeer"];
  private _delegate?: ContentResolver;
  private _providers = new Map<string, Map<string, ContentProviderInfo>>();
  private _localHashes = new Set<string>();

  constructor(options: GossipContentResolverOptions) {
    this._localPeerId = options.localPeerId;
    this._sendGossip = options.sendGossip;
    this._readLocalBytes = options.readLocalBytes;
    this._fetchFromPeer = options.fetchFromPeer;
    this._delegate = options.delegate;
  }

  async provide(sha256: string, meta: ContentProvideMeta = {}): Promise<void> {
    const hash = sha256.trim().toLowerCase();
    this._localHashes.add(hash);
    this.recordProvider(hash, {
      peerId: this._localPeerId,
      source: "local",
      size: meta.size,
      mime: meta.mime,
      url: meta.url,
      lastSeenAt: Date.now(),
    });
    this._sendGossip?.("content/have", {
      sha256: hash,
      fromPeerId: this._localPeerId,
      size: meta.size,
      mime: meta.mime,
    });
    await this._delegate?.provide(hash, meta);
  }

  private recordProvider(hash: string, info: ContentProviderInfo): void {
    let byPeer = this._providers.get(hash);
    if (!byPeer) {
      byPeer = new Map();
      this._providers.set(hash, byPeer);
    }
    byPeer.set(info.peerId, { ...info, lastSeenAt: Date.now() });
  }

  buildBloomFilter(sizeBits = 256): SimpleBloomFilter {
    const filter = new SimpleBloomFilter(sizeBits, 3);
    for (const hash of this._localHashes) {
      filter.add(hash);
    }
    return filter;
  }

  handleGossipMessage(
    fromPeerId: string,
    method: string,
    params: unknown,
  ): void {
    if (!params || typeof params !== "object") {
      return;
    }
    const obj = params as Record<string, unknown>;
    const sha256 =
      typeof obj.sha256 === "string" ? obj.sha256.trim().toLowerCase() : "";
    if (!sha256) {
      return;
    }

    if (method === "content/have") {
      this.recordProvider(sha256, {
        peerId: fromPeerId,
        source: "gossip",
        size: typeof obj.size === "number" ? obj.size : undefined,
        mime: typeof obj.mime === "string" ? obj.mime : undefined,
      });
    } else if (method === "content/query" && this._localHashes.has(sha256)) {
      this._sendGossip?.("content/have", {
        sha256,
        fromPeerId: this._localPeerId,
      });
    }
  }

  async findProviders(sha256: string): Promise<ContentProviderInfo[]> {
    const hash = sha256.trim().toLowerCase();
    const known = this._providers.get(hash);
    if (known && known.size > 0) {
      return Array.from(known.values());
    }

    if (this._delegate) {
      const delegated = await this._delegate.findProviders(hash);
      for (const provider of delegated) {
        this.recordProvider(hash, provider);
      }
      if (delegated.length > 0) {
        return delegated;
      }
    }

    this._sendGossip?.("content/query", {
      sha256: hash,
      fromPeerId: this._localPeerId,
    });
    return [];
  }

  async fetch(
    sha256: string,
    opts: { verify?: boolean } = {},
  ): Promise<Uint8Array | null> {
    const hash = sha256.trim().toLowerCase();
    const shouldVerify = opts.verify !== false;

    const verifyBytes = async (bytes: Uint8Array): Promise<Uint8Array> => {
      if (!shouldVerify) {
        return bytes;
      }
      const actual = (await computeSha256(bytes)).toLowerCase();
      if (actual !== hash) {
        throw new Error(
          `SHA-256 mismatch for content ${hash.slice(0, 12)} (got ${actual.slice(0, 12)})`,
        );
      }
      return bytes;
    };

    const local = await this._readLocalBytes?.(hash);
    if (local) {
      return verifyBytes(local);
    }

    const providers = await this.findProviders(hash);
    if (this._fetchFromPeer) {
      for (const provider of providers) {
        if (provider.peerId === this._localPeerId) {
          continue;
        }
        const remote = await this._fetchFromPeer(hash, provider);
        if (remote) {
          return verifyBytes(remote);
        }
      }
    }

    if (this._delegate) {
      const delegated = await this._delegate.fetch(hash, opts);
      if (delegated) {
        return verifyBytes(delegated);
      }
    }

    return null;
  }
}
