/**
 * ShadowClaw — Optional Node-Only Holepunch Bridge (`--holepunch`)
 *
 * Strictly opt-in, lazy-loaded Node-only transport adapter wrapping optional
 * `hyperswarm` / `hyperdht` packages for UDP hole-punching and Noise-encrypted
 * blind relays among local servers. Zero static imports — never bundled into
 * browser builds.
 */

export interface HolepunchSwarmLike {
  join(
    topic: Uint8Array,
    opts?: { client?: boolean; server?: boolean },
  ): unknown;
  leave?(topic: Uint8Array): Promise<void> | void;
  on(event: string, listener: (...args: any[]) => void): void;
  destroy(): Promise<void> | void;
}

export interface HolepunchBridgeStatus {
  running: boolean;
  available: boolean;
  joinedTopics: string[];
  connectedSockets: number;
}

export interface HolepunchBridgeOptions {
  moduleLoader?: (specifier: string) => Promise<any>;
  createSwarm?: () => Promise<HolepunchSwarmLike>;
}

export class HolepunchBridge {
  private _options: HolepunchBridgeOptions;
  private _swarm: HolepunchSwarmLike | null = null;
  private _joinedTopics = new Set<string>();
  private _sockets = new Set<any>();
  private _running = false;
  private _available = true;
  private _onConnection?: (socket: any, info: unknown) => void;

  constructor(options: HolepunchBridgeOptions = {}) {
    this._options = options;
  }

  setConnectionHandler(handler: (socket: any, info: unknown) => void): void {
    this._onConnection = handler;
  }

  async start(): Promise<HolepunchBridgeStatus> {
    if (this._running && this._swarm) {
      return this.getStatus();
    }

    let swarm: HolepunchSwarmLike;
    if (this._options.createSwarm) {
      swarm = await this._options.createSwarm();
    } else {
      const loader =
        this._options.moduleLoader ?? ((spec: string) => import(spec));
      try {
        const mod = await loader("hyperswarm");
        const SwarmCtor = mod?.default ?? mod;
        if (typeof SwarmCtor !== "function") {
          this._available = false;
          throw new Error(
            "Optional dependency `hyperswarm` is not a constructor",
          );
        }
        swarm = new SwarmCtor() as HolepunchSwarmLike;
      } catch (err) {
        this._available = false;
        throw new Error(
          `Optional --holepunch bridge unavailable (install hyperswarm to enable): ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    swarm.on("connection", (socket: any, info: unknown) => {
      this._sockets.add(socket);
      socket?.once?.("close", () => this._sockets.delete(socket));
      this._onConnection?.(socket, info);
    });

    this._swarm = swarm;
    this._running = true;
    return this.getStatus();
  }

  joinTopic(topicHex: string): void {
    if (!this._swarm) {
      throw new Error("HolepunchBridge must be started before joining topics");
    }
    const clean = topicHex.trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(clean)) {
      throw new Error(
        "Holepunch topic must be a 64-character lowercase hex string",
      );
    }
    const topicBytes = new Uint8Array(
      clean.match(/.{2}/g)!.map((b) => parseInt(b, 16)),
    );
    this._swarm.join(topicBytes, { client: true, server: true });
    this._joinedTopics.add(clean);
  }

  getStatus(): HolepunchBridgeStatus {
    return {
      running: this._running,
      available: this._available,
      joinedTopics: Array.from(this._joinedTopics),
      connectedSockets: this._sockets.size,
    };
  }

  async stop(): Promise<void> {
    await this._swarm?.destroy?.();
    this._swarm = null;
    this._sockets.clear();
    this._joinedTopics.clear();
    this._running = false;
  }
}
