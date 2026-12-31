/**
 * ShadowClaw — Opt-In LAN mDNS / UDP Multicast Peer Discovery
 *
 * Node-only module (lazy-loaded behind `--mdns` in `src/server/server.ts`).
 * Broadcasts lightweight `_shadowclaw._tcp.local` JSON beacons over multicast
 * UDP `224.0.0.251:5353` so ShadowClaw CLI agents and local servers on the same
 * LAN discover each other without internet access or a central PeerServer.
 *
 * Zero external npm dependencies (uses `node:dgram` and `node:events`).
 */

import dgram from "node:dgram";
import { EventEmitter } from "node:events";

export const MDNS_MULTICAST_ADDR = "224.0.0.251";
export const MDNS_PORT = 5353;
export const MDNS_SERVICE_TYPE = "_shadowclaw._tcp.local";
const BEACON_PREFIX = "SCMDNS1:";

export interface MdnsPeerRecord {
  peerId: string;
  alias?: string;
  port: number;
  path: string;
  secure: boolean;
  fingerprint?: string;
  address?: string;
  lastSeenAt?: number;
}

export interface UdpSocketLike extends EventEmitter {
  bind(port: number, callback?: () => void): void;
  addMembership(multicastAddress: string): void;
  setMulticastTTL(ttl: number): void;
  send(
    msg: Buffer,
    port: number,
    address: string,
    callback?: (err: Error | null) => void,
  ): void;
  close(): void;
}

export interface MdnsDiscoveryOptions {
  peerId: string;
  alias?: string;
  port: number;
  path?: string;
  secure?: boolean;
  fingerprint?: string;
  announceIntervalMs?: number;
  peerTtlMs?: number;
  socketFactory?: () => UdpSocketLike;
}

export function encodeMdnsBeacon(record: MdnsPeerRecord): Buffer {
  const payload = {
    s: MDNS_SERVICE_TYPE,
    id: record.peerId,
    ...(record.alias ? { a: record.alias } : {}),
    p: record.port,
    pt: record.path || "/peerjs",
    sec: Boolean(record.secure),
    ...(record.fingerprint ? { fp: record.fingerprint } : {}),
  };
  return Buffer.from(`${BEACON_PREFIX}${JSON.stringify(payload)}`, "utf8");
}

export function decodeMdnsBeacon(
  msg: Buffer,
  remoteAddress?: string,
): MdnsPeerRecord | null {
  try {
    const text = msg.toString("utf8");
    if (!text.startsWith(BEACON_PREFIX)) {
      return null;
    }
    const parsed = JSON.parse(text.slice(BEACON_PREFIX.length));
    if (
      !parsed ||
      typeof parsed !== "object" ||
      parsed.s !== MDNS_SERVICE_TYPE ||
      typeof parsed.id !== "string" ||
      !parsed.id.trim() ||
      typeof parsed.p !== "number"
    ) {
      return null;
    }
    return {
      peerId: parsed.id.trim(),
      ...(typeof parsed.a === "string" ? { alias: parsed.a } : {}),
      port: parsed.p,
      path: typeof parsed.pt === "string" ? parsed.pt : "/peerjs",
      secure: Boolean(parsed.sec),
      ...(typeof parsed.fp === "string" ? { fingerprint: parsed.fp } : {}),
      ...(remoteAddress ? { address: remoteAddress } : {}),
      lastSeenAt: Date.now(),
    };
  } catch {
    return null;
  }
}

export class MdnsDiscoveryService extends EventEmitter {
  private readonly _opts: Required<
    Pick<
      MdnsDiscoveryOptions,
      "peerId" | "port" | "path" | "secure" | "announceIntervalMs" | "peerTtlMs"
    >
  > &
    MdnsDiscoveryOptions;
  private readonly _peers = new Map<string, MdnsPeerRecord>();
  private _socket: UdpSocketLike | null = null;
  private _interval: NodeJS.Timeout | null = null;
  private _running = false;

  constructor(options: MdnsDiscoveryOptions) {
    super();
    this._opts = {
      ...options,
      path: options.path || "/peerjs",
      secure: Boolean(options.secure),
      announceIntervalMs: options.announceIntervalMs ?? 15_000,
      peerTtlMs: options.peerTtlMs ?? 60_000,
    };
  }

  get running(): boolean {
    return this._running;
  }

  async start(): Promise<boolean> {
    if (this._running) {
      return true;
    }

    const socket = this._opts.socketFactory
      ? this._opts.socketFactory()
      : (dgram.createSocket({
          type: "udp4",
          reuseAddr: true,
        }) as unknown as UdpSocketLike);

    this._socket = socket;

    return new Promise<boolean>((resolve) => {
      let settled = false;
      const done = (ok: boolean) => {
        if (settled) {
          return;
        }
        settled = true;
        resolve(ok);
      };

      socket.on("error", (err: Error) => {
        console.warn(`[mdns] Discovery unavailable: ${err.message}`);
        if (!settled) {
          this.stop();
          done(false);
        }
      });

      socket.on("message", (msg: Buffer, rinfo: { address?: string }) => {
        const record = decodeMdnsBeacon(msg, rinfo?.address);
        if (!record || record.peerId === this._opts.peerId) {
          return;
        }
        this._peers.set(record.peerId, record);
        this.emit("peer-discovered", record);
      });

      try {
        socket.bind(MDNS_PORT, () => {
          try {
            socket.addMembership(MDNS_MULTICAST_ADDR);
            socket.setMulticastTTL(1);
          } catch (err) {
            console.warn(
              `[mdns] Multicast membership failed: ${err instanceof Error ? err.message : String(err)}`,
            );
            this.stop();
            done(false);
            return;
          }

          this._running = true;
          this.announce();
          this._interval = setInterval(
            () => this.announce(),
            this._opts.announceIntervalMs,
          );
          if (typeof (this._interval as any).unref === "function") {
            (this._interval as any).unref();
          }
          done(true);
        });
      } catch (err) {
        console.warn(
          `[mdns] Failed to bind multicast socket: ${err instanceof Error ? err.message : String(err)}`,
        );
        this.stop();
        done(false);
      }
    });
  }

  announce(): void {
    if (!this._socket || !this._running) {
      return;
    }
    const beacon = encodeMdnsBeacon({
      peerId: this._opts.peerId,
      alias: this._opts.alias,
      port: this._opts.port,
      path: this._opts.path,
      secure: this._opts.secure,
      fingerprint: this._opts.fingerprint,
    });
    try {
      this._socket.send(beacon, MDNS_PORT, MDNS_MULTICAST_ADDR);
    } catch {
      // ignore transient multicast send errors
    }
  }

  listPeers(): MdnsPeerRecord[] {
    const cutoff = Date.now() - this._opts.peerTtlMs;
    const out: MdnsPeerRecord[] = [];
    for (const [id, record] of this._peers.entries()) {
      if ((record.lastSeenAt ?? 0) < cutoff) {
        this._peers.delete(id);
        continue;
      }
      out.push(record);
    }
    return out;
  }

  stop(): void {
    this._running = false;
    if (this._interval) {
      clearInterval(this._interval);
      this._interval = null;
    }
    if (this._socket) {
      try {
        this._socket.close();
      } catch {
        // ignore
      }
      this._socket = null;
    }
  }
}
