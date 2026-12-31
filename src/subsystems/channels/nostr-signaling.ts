/**
 * ShadowClaw — Pure-TS Nostr `wss://` Relay Signaling & Offline Mailbox
 *
 * Outbound-only WebSocket adapter (zero external deps) for browsers and CGNAT
 * local servers. Signs envelopes with `peer-identity.ts` and encrypts payloads
 * via `peer-kex.ts` (`psk-256` invite secret when provided, or hybrid PQ
 * `mlkem768-x25519` / `ecdh-p384` fallback).
 */

import {
  signPeerEnvelope,
  verifyPeerEnvelope,
  type PeerIdentityKeyPair,
  type SignedPeerEnvelope,
} from "../../security/peer-identity.js";
import {
  decryptEnvelopeFromPeer,
  decryptWithInviteSecret,
  encryptEnvelopeForPeer,
  encryptWithInviteSecret,
  type EncryptedPeerEnvelope,
  type KexKeyPair,
  type KexPublicKey,
} from "../../security/peer-kex.js";
import { deriveRendezvousInfoHash } from "../../utils/peer-invite.js";
import { ulid } from "../../utils/ulid.js";
import type {
  PeerTransportAdapter,
  PeerTransportStatus,
  RendezvousSignalMessage,
} from "./peer-transport-adapter.js";
import {
  validateWssUrls,
  type WebSocketLike,
} from "./webtorrent-tracker-signaling.js";

const NOSTR_SIGNAL_KIND = 25050;

export interface NostrSignalingOptions {
  relayUrls: string[];
  localPeerId: string;
  identity: PeerIdentityKeyPair;
  recipientKexPublicKey?: KexPublicKey;
  localKexKeyPair?: KexKeyPair;
  WebSocketCtor?: new (url: string) => WebSocketLike;
}

interface NostrEnvelopeWire {
  fromPeerId: string;
  sig: SignedPeerEnvelope;
  enc: EncryptedPeerEnvelope;
}

export class NostrSignaling implements PeerTransportAdapter {
  readonly name = "nostr-relay";
  readonly kind = "nostr" as const;

  private _relayUrls: string[];
  private _localPeerId: string;
  private _identity: PeerIdentityKeyPair;
  private _recipientKex?: KexPublicKey;
  private _localKex?: KexKeyPair;
  private _WebSocketCtor: new (url: string) => WebSocketLike;
  private _sockets = new Map<string, WebSocketLike>();
  private _seenEventIds = new Set<string>();
  private _handlers = new Set<(msg: RendezvousSignalMessage) => void>();
  private _status: PeerTransportStatus = "idle";
  private _topicId = "";
  private _topicTag = "";
  private _secretK = "";
  private _subId = "";

  constructor(options: NostrSignalingOptions) {
    this._relayUrls = validateWssUrls(options.relayUrls, "Nostr relay");
    this._localPeerId = options.localPeerId;
    this._identity = options.identity;
    this._recipientKex = options.recipientKexPublicKey;
    this._localKex = options.localKexKeyPair;
    this._WebSocketCtor =
      options.WebSocketCtor ??
      ((globalThis as any).WebSocket as new (url: string) => WebSocketLike);
  }

  getStatus(): PeerTransportStatus {
    return this._status;
  }

  async start(): Promise<void> {
    this._status = "connecting";
  }

  async connect(topicId: string, secretK?: string): Promise<void> {
    if (!this._WebSocketCtor) {
      throw new Error("WebSocket is not available in this environment");
    }
    this._topicId = topicId;
    this._secretK = secretK ?? "";
    this._topicTag = await deriveRendezvousInfoHash(
      topicId,
      secretK ?? "shadowclaw-nostr-mailbox",
    );
    this._subId = `sc-${ulid().slice(0, 12)}`;
    this._status = "connecting";

    for (const url of this._relayUrls) {
      await this.openRelay(url);
    }
    if (this._sockets.size > 0) {
      this._status = "connected";
    }
  }

  private openRelay(url: string): Promise<void> {
    return new Promise((resolve) => {
      const ws = new this._WebSocketCtor(url);
      this._sockets.set(url, ws);

      ws.addEventListener("open", () => {
        ws.send(
          JSON.stringify([
            "REQ",
            this._subId,
            {
              kinds: [NOSTR_SIGNAL_KIND],
              "#t": [this._topicTag],
              limit: 25,
            },
          ]),
        );
        resolve();
      });
      ws.addEventListener("message", (ev: any) => {
        void this.handleFrame(String(ev?.data ?? ""));
      });
      ws.addEventListener("error", () => {
        this._status = "error";
        resolve();
      });
      ws.addEventListener("close", () => {
        this._sockets.delete(url);
      });
    });
  }

  private async handleFrame(raw: string): Promise<void> {
    let frame: unknown;
    try {
      frame = JSON.parse(raw);
    } catch {
      return;
    }
    if (!Array.isArray(frame) || frame[0] !== "EVENT" || !frame[2]) {
      return;
    }

    const evt = frame[2] as Record<string, any>;
    const eventId = typeof evt.id === "string" ? evt.id : "";
    if (eventId) {
      if (this._seenEventIds.has(eventId)) {
        return;
      }
      this._seenEventIds.add(eventId);
    }

    let wire: NostrEnvelopeWire;
    try {
      wire = JSON.parse(String(evt.content ?? ""));
    } catch {
      return;
    }
    if (!wire?.sig || !wire?.enc) {
      return;
    }

    const encBytes = new TextEncoder().encode(JSON.stringify(wire.enc));
    const verified = await verifyPeerEnvelope(wire.sig, encBytes);
    if (!verified) {
      return;
    }

    try {
      let plaintextBytes: Uint8Array;
      if (wire.enc.kex === "psk-256" && this._secretK) {
        plaintextBytes = await decryptWithInviteSecret(wire.enc, this._secretK);
      } else if (this._localKex) {
        plaintextBytes = await decryptEnvelopeFromPeer(
          wire.enc,
          this._localKex,
        );
      } else {
        return;
      }

      const payload = JSON.parse(new TextDecoder().decode(plaintextBytes));
      const signal: RendezvousSignalMessage = {
        adapter: "nostr",
        topicId: this._topicId,
        fromPeerId: wire.fromPeerId || "unknown",
        ...(wire.sig.fingerprint
          ? { fromFingerprint: wire.sig.fingerprint }
          : {}),
        ...(wire.sig.fingerprint
          ? { fromFingerprint: wire.sig.fingerprint }
          : {}),
        signalKind:
          payload?.type === "offer" || payload?.type === "answer"
            ? payload.type
            : "mailbox",
        payload,
        envelopeId: eventId || undefined,
        timestamp: Date.now(),
      };
      for (const cb of this._handlers) {
        cb(signal);
      }
    } catch {
      // Ignore undecryptable envelopes
    }
  }

  async sendSignal(_targetId: string, payload: unknown): Promise<boolean> {
    if (!this._topicTag || this._sockets.size === 0) {
      return false;
    }
    const plaintextBytes = new TextEncoder().encode(JSON.stringify(payload));
    let enc: EncryptedPeerEnvelope;
    if (this._secretK) {
      enc = await encryptWithInviteSecret(plaintextBytes, this._secretK);
    } else if (this._recipientKex) {
      enc = await encryptEnvelopeForPeer(plaintextBytes, this._recipientKex);
    } else {
      throw new Error(
        "Nostr signaling requires either secretK or recipientKexPublicKey",
      );
    }

    const sig = await signPeerEnvelope(
      this._identity,
      new TextEncoder().encode(JSON.stringify(enc)),
    );
    const wire: NostrEnvelopeWire = {
      fromPeerId: this._localPeerId,
      sig,
      enc,
    };

    const event = {
      id: ulid(),
      pubkey: this._identity.fingerprint,
      created_at: Math.floor(Date.now() / 1000),
      kind: NOSTR_SIGNAL_KIND,
      tags: [["t", this._topicTag]],
      content: JSON.stringify(wire),
      sig: sig.signature,
    };

    const frame = JSON.stringify(["EVENT", event]);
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
    for (const ws of this._sockets.values()) {
      try {
        if (ws.readyState === 1 && this._subId) {
          ws.send(JSON.stringify(["CLOSE", this._subId]));
        }
        ws.close();
      } catch {
        // ignore close errors
      }
    }
    this._sockets.clear();
    this._status = "disconnected";
  }
}
