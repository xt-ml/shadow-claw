/**
 * ShadowClaw — Pure-TS WebTorrent `wss://` Tracker Signaling Adapter
 *
 * Zero external deps. Derives an opaque 20-byte `info_hash` from
 * `SHA-256("shadowclaw-rv-v1:<topicId>:<secretK>")` and encrypts SDP payloads
 * end-to-end with AES-256-GCM via `peer-kex.ts` (`psk-256`) so trackers never
 * observe plaintext SDPs or swarm identities.
 */

import {
  signPeerEnvelope,
  verifyPeerEnvelope,
  type PeerIdentityKeyPair,
  type SignedPeerEnvelope,
} from "../../security/peer-identity.js";
import {
  decryptWithInviteSecret,
  encryptWithInviteSecret,
  type EncryptedPeerEnvelope,
} from "../../security/peer-kex.js";
import { deriveRendezvousInfoHash } from "../../utils/peer-invite.js";
import { ulid } from "../../utils/ulid.js";
import type {
  PeerTransportAdapter,
  PeerTransportStatus,
  RendezvousSignalMessage,
} from "./peer-transport-adapter.js";

export interface WebSocketLike {
  readyState: number;
  send(data: string): void;
  close(): void;
  addEventListener(event: string, listener: (ev: any) => void): void;
}

export interface WebTorrentTrackerSignalingOptions {
  trackerUrls: string[];
  localPeerId: string;
  identity?: PeerIdentityKeyPair;
  WebSocketCtor?: new (url: string) => WebSocketLike;
  maxReconnectAttempts?: number;
}

export function validateWssUrls(urls: string[], label: string): string[] {
  const out: string[] = [];
  for (const raw of urls) {
    const clean = raw.trim();
    if (!clean) {
      continue;
    }
    let parsed: URL;
    try {
      parsed = new URL(clean);
    } catch {
      throw new Error(`Invalid ${label} URL: ${clean}`);
    }
    if (parsed.protocol !== "wss:") {
      throw new Error(`${label} URL must use wss:// (${clean})`);
    }
    out.push(parsed.toString());
  }
  return out;
}

export class WebTorrentTrackerSignaling implements PeerTransportAdapter {
  readonly name = "webtorrent-tracker";
  readonly kind = "webtorrent" as const;

  private _trackerUrls: string[];
  private _localPeerId: string;
  private _identity?: PeerIdentityKeyPair;
  private _WebSocketCtor: new (url: string) => WebSocketLike;
  private _sockets = new Map<string, WebSocketLike>();
  private _seenOfferIds = new Set<string>();
  private _handlers = new Set<(msg: RendezvousSignalMessage) => void>();
  private _status: PeerTransportStatus = "idle";
  private _topicId = "";
  private _secretK = "";
  private _infoHash = "";
  private _stopped = false;
  private _reconnectAttempts = 0;
  private _maxReconnectAttempts: number;
  private _reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: WebTorrentTrackerSignalingOptions) {
    this._trackerUrls = validateWssUrls(
      options.trackerUrls,
      "WebTorrent tracker",
    );
    this._localPeerId = options.localPeerId;
    this._identity = options.identity;
    this._WebSocketCtor =
      options.WebSocketCtor ??
      ((globalThis as any).WebSocket as new (url: string) => WebSocketLike);
    this._maxReconnectAttempts = options.maxReconnectAttempts ?? 5;
  }

  getStatus(): PeerTransportStatus {
    return this._status;
  }

  async start(): Promise<void> {
    this._stopped = false;
    this._status = "connecting";
  }

  async connect(topicId: string, secretK?: string): Promise<void> {
    if (!secretK) {
      throw new Error(
        "WebTorrent tracker signaling requires a 256-bit invite secret k",
      );
    }
    if (!this._WebSocketCtor) {
      throw new Error("WebSocket is not available in this environment");
    }

    this._stopped = false;
    this._topicId = topicId;
    this._secretK = secretK;
    this._infoHash = await deriveRendezvousInfoHash(topicId, secretK);
    this._status = "connecting";

    for (const url of this._trackerUrls) {
      await this.openSocket(url);
    }
    if (this._sockets.size > 0) {
      this._status = "connected";
      this._reconnectAttempts = 0;
    }
  }

  private openSocket(url: string): Promise<void> {
    return new Promise((resolve) => {
      const ws = new this._WebSocketCtor(url);
      this._sockets.set(url, ws);

      const sendAnnounce = () => {
        ws.send(
          JSON.stringify({
            action: "announce",
            info_hash: this._infoHash,
            peer_id: this._localPeerId,
            numwant: 10,
            offers: [],
          }),
        );
        resolve();
      };

      ws.addEventListener("open", sendAnnounce);
      ws.addEventListener("message", (ev: any) => {
        void this.handleMessage(String(ev?.data ?? ""));
      });
      ws.addEventListener("error", () => {
        this._status = "error";
        resolve();
      });
      ws.addEventListener("close", () => {
        this._sockets.delete(url);
        if (!this._stopped && this._infoHash) {
          this.scheduleReconnect(url);
        }
      });
    });
  }

  private scheduleReconnect(url: string): void {
    if (this._reconnectAttempts >= this._maxReconnectAttempts) {
      return;
    }
    const delayMs = Math.min(30_000, 500 * 2 ** this._reconnectAttempts);
    this._reconnectAttempts += 1;
    this._reconnectTimer = setTimeout(() => {
      if (!this._stopped) {
        void this.openSocket(url);
      }
    }, delayMs);
  }

  private async handleMessage(raw: string): Promise<void> {
    let msg: Record<string, any>;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (msg.info_hash && msg.info_hash !== this._infoHash) {
      return;
    }

    const offerId = typeof msg.offer_id === "string" ? msg.offer_id : "";
    if (offerId) {
      if (this._seenOfferIds.has(offerId)) {
        return;
      }
      this._seenOfferIds.add(offerId);
    }

    const rawOffer = msg.offer ?? msg.answer;
    const envelope = rawOffer?.scEnvelope as EncryptedPeerEnvelope | undefined;
    const scSig = rawOffer?.scSig as SignedPeerEnvelope | undefined;
    if (!envelope || !this._secretK) {
      return;
    }

    if (scSig) {
      const sigOk = await verifyPeerEnvelope(
        scSig,
        new TextEncoder().encode(JSON.stringify(envelope)),
      );
      if (!sigOk) {
        return;
      }
    }

    try {
      const plaintextBytes = await decryptWithInviteSecret(
        envelope,
        this._secretK,
      );
      const decoded = JSON.parse(new TextDecoder().decode(plaintextBytes));
      const signal: RendezvousSignalMessage = {
        adapter: "webtorrent",
        topicId: this._topicId,
        fromPeerId: String(msg.peer_id ?? "unknown"),
        ...(scSig?.fingerprint ? { fromFingerprint: scSig.fingerprint } : {}),
        signalKind: decoded?.type === "answer" ? "answer" : "offer",
        payload: decoded,
        envelopeId: offerId || undefined,
        timestamp: Date.now(),
      };
      for (const cb of this._handlers) {
        cb(signal);
      }
    } catch {
      // Ignore frames encrypted with a different secret
    }
  }

  async sendSignal(_targetId: string, payload: unknown): Promise<boolean> {
    if (!this._secretK || !this._infoHash || this._sockets.size === 0) {
      return false;
    }
    const envelope = await encryptWithInviteSecret(
      new TextEncoder().encode(JSON.stringify(payload)),
      this._secretK,
    );
    const scSig = this._identity
      ? await signPeerEnvelope(
          this._identity,
          new TextEncoder().encode(JSON.stringify(envelope)),
        )
      : undefined;
    const offerId = ulid();
    const frame = JSON.stringify({
      action: "announce",
      info_hash: this._infoHash,
      peer_id: this._localPeerId,
      offers: [
        {
          offer_id: offerId,
          offer: {
            type: "offer",
            scEnvelope: envelope,
            ...(scSig ? { scSig } : {}),
          },
        },
      ],
    });

    let sent = false;
    for (const ws of this._sockets.values()) {
      if (ws.readyState === 1) {
        ws.send(frame);
        sent = true;
      }
    }
    return sent;
  }

  onSignal(cb: (msg: RendezvousSignalMessage) => void): () => void {
    this._handlers.add(cb);
    return () => {
      this._handlers.delete(cb);
    };
  }

  async stop(): Promise<void> {
    this._stopped = true;
    if (this._reconnectTimer) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }
    for (const ws of this._sockets.values()) {
      try {
        ws.close();
      } catch {
        // ignore close errors
      }
    }
    this._sockets.clear();
    this._status = "disconnected";
  }
}
