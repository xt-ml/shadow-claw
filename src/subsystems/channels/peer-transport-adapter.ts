/**
 * ShadowClaw — Opt-In Peer Transport Adapter Boundary
 *
 * Keeps `PeerJsChannel` as the default primary P2P transport while allowing
 * opt-in rendezvous adapters (WebTorrent WSS trackers, Nostr WSS relays,
 * peer-assisted mesh relays) to plug in behind a minimal, browser-safe contract.
 */

export type PeerTransportKind =
  "peerjs" | "webtorrent" | "nostr" | "mesh-relay";

export type PeerTransportStatus =
  "idle" | "connecting" | "connected" | "disconnected" | "error";

export interface RendezvousSignalMessage {
  adapter: PeerTransportKind;
  topicId: string;
  fromPeerId: string;
  fromFingerprint?: string;
  signalKind: "offer" | "answer" | "candidate" | "mailbox";
  payload: unknown;
  envelopeId?: string;
  timestamp: number;
}

export interface PeerTransportAdapter {
  readonly name: string;
  readonly kind: PeerTransportKind;
  start(): Promise<void>;
  stop(): Promise<void>;
  connect(topicId: string, secretK?: string): Promise<void>;
  sendSignal(targetId: string, payload: unknown): Promise<boolean>;
  onSignal(cb: (msg: RendezvousSignalMessage) => void): () => void;
  getStatus(): PeerTransportStatus;
}

export interface RendezvousCandidate {
  adapter: PeerTransportAdapter;
  topicId: string;
  secretK?: string;
  priority?: number;
}

export interface RendezvousRaceResult {
  winner: PeerTransportAdapter;
  winnerName: string;
  elapsedMs: number;
  signal: RendezvousSignalMessage;
  closedAdapters: string[];
}
