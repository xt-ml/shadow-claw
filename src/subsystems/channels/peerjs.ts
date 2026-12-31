import { Signal } from "signal-polyfill";

import {
  PEERJS_DEFAULT_HOST,
  PEERJS_DEFAULT_PATH,
  PEERJS_DEFAULT_PORT,
  PEERJS_DEFAULT_SECURE,
} from "../../config/config.js";

import { getDb } from "../../db/db.js";
import { groupFileExists } from "../../storage/group-file-exists.js";
import { readGroupFileBytes } from "../../storage/read-group-file-bytes.js";
import { writeGroupFileBytes } from "../../storage/write-group-file-bytes.js";
import { ulid } from "../../utils/ulid.js";

import type { DataConnection, MediaConnection, Peer, PeerError } from "peerjs";
import type { MessageAttachment } from "../../content/types.js";
import {
  decodeAgentToRendererMessage,
  decodeRendererToAgentMessage,
  getDefaultRendererCapabilities,
} from "../../ui/a2ui/protocol/codec.js";
import {
  A2UI_MIME_TYPE,
  type A2UIAction,
  type A2UIAnyAgentMessage,
  type A2UIAnyRendererMessage,
  type A2UIRendererDataModel,
} from "../../ui/a2ui/types.js";
import type {
  Channel,
  ChannelMessageCallback,
  ChannelTypingCallback,
  RoomMeta,
} from "./types.js";

// A2A Protocol imports
import {
  PeerCardStore,
  buildAgentCard,
  createGetAgentCardRequest,
  createGetAgentCardResponse,
  parseAgentCardResponse,
} from "./peer-agent-card.js";

import {
  A2A_ERROR_CODE,
  A2A_METHOD,
  A2A_STREAM_METHOD,
  AGUI_METHOD,
  MESH_METHOD,
  PEER_IDENTITY_METHOD,
  Role,
  TERMINAL_STATES,
  isJsonRpcRequest,
  isJsonRpcResponse,
} from "./peer-protocol.js";

import { PeerInviteTokenStore } from "./peer-invite-tokens.js";
import { PeerTaskManager } from "./peer-task-manager.js";
import {
  buildResilientIceServers,
  MultiRendezvousCoordinator,
  resolveEffectiveRendezvousEndpoints,
} from "./multi-rendezvous.js";
import { WebTorrentTrackerSignaling } from "./webtorrent-tracker-signaling.js";
import { NostrSignaling } from "./nostr-signaling.js";
import {
  computeIdentityFingerprint,
  getOrCreateBrowserPeerIdentity,
  setPeerTrustLevel,
  signPeerEnvelope,
  verifyPeerEnvelope,
  type PeerIdentityKeyPair,
  type PeerTrustStore,
} from "../../security/peer-identity.js";
import {
  canonicalPeerPairId,
  computeRoomAdmissionProof,
  decryptRoomPayload,
  encryptRoomPayload,
  verifyRoomAdmissionProof,
} from "../../security/room-crypto.js";
import type {
  PeerTransportAdapter,
  RendezvousRaceResult,
} from "./peer-transport-adapter.js";

import type {
  A2AJsonRpcNotification,
  A2AJsonRpcRequest,
  A2AJsonRpcResponse,
  AGUIEvent,
  AgentCard,
  MeshSignalRelayPayload,
  PeerEncryptedEnvelope,
  PeerIdentityHelloPayload,
  PeerIdentityVerifyPayload,
  SendMessageRequest,
  TaskStatusUpdateEvent,
} from "./peer-protocol.js";

/**
 * Module-level singleton so the chat UI can import and subscribe to it
 * directly without going through the non-reactive orchestratorStore.orchestrator chain.
 */
export const transferProgressSignal = new Signal.State<{
  count: number;
  total: number;
  direction: "send" | "receive";
} | null>(null);

let transferProgressClearTimeout: ReturnType<typeof setTimeout> | null = null;

/**
 * Update transfer progress signal and cancel any pending delayed clear timer.
 */
export function updateTransferProgress(
  progress: {
    count: number;
    total: number;
    direction: "send" | "receive";
  } | null,
): void {
  if (transferProgressClearTimeout !== null) {
    clearTimeout(transferProgressClearTimeout);
    transferProgressClearTimeout = null;
  }
  transferProgressSignal.set(progress);
}

/**
 * Clear transfer progress after a delay, ensuring any existing timer is reset.
 */
export function clearTransferProgressDelayed(delayMs = 1500): void {
  if (transferProgressClearTimeout !== null) {
    clearTimeout(transferProgressClearTimeout);
  }
  transferProgressClearTimeout = setTimeout(() => {
    transferProgressSignal.set(null);
    transferProgressClearTimeout = null;
  }, delayMs);
}

/** Maximum chunk size in bytes for application-level file transfers (15 KB to stay safely under PeerJS 16,300 MTU after msgpack framing) */
export const FILE_CHUNK_SIZE = 15360;

/** Threshold for WebRTC DataChannel bufferedAmount backpressure (64 KB) */
export const FILE_BUFFER_DRAIN_THRESHOLD = 65536;

interface InboundFileTransfer {
  transferId: string;
  name: string;
  mimeType: string;
  size: number;
  totalChunks: number;
  receivedChunks: Map<number, Uint8Array>;
  receivedBytes: number;
  targetGroupId?: string;
}

export interface PeerJsMultiRendezvousConfig {
  enabled: boolean;
  webtorrentTrackers?: string[];
  nostrRelays?: string[];
}

export interface PeerJsRendezvousState {
  active: boolean;
  mode: "peerjs-only" | "multi-rendezvous" | "public-fallback";
  trackers: number;
  relays: number;
  usingDefaults: boolean;
  usingPublicPeerJsFallback: boolean;
}

export interface PeerIdentityBindingOptions {
  mandatory?: boolean;
  trustStore?: PeerTrustStore;
  onTrustStoreUpdated?: (store: PeerTrustStore) => void;
  onIdentityMismatch?: (info: {
    peerId: string;
    expectedFingerprint: string;
    actualFingerprint: string;
  }) => void;
  identityProvider?: () => Promise<PeerIdentityKeyPair>;
}

export interface PeerJsServerConfig {
  host?: string;
  port?: number;
  path?: string;
  secure?: boolean;
  iceServers?: RTCIceServer[];
  multiRendezvous?: PeerJsMultiRendezvousConfig;
}

/**
 * A PeerJS-based WebRTC data-channel messaging channel.
 *
 * - Prefix: `peer:`
 * - groupId format: `peer:<remote-peer-id>`
 * - Uses the public PeerJS cloud signaling server by default (no self-hosted
 *   server required). A custom signaling server can be passed via serverConfig.
 * - Trusted peer IDs: when non-empty, only accepts connections from listed IDs.
 *   When empty, accepts connections from any peer.
 */
export class PeerJsChannel implements Channel {
  private static readonly _RECONNECT_BASE_MS = 1000;
  private static readonly _RECONNECT_MAX_MS = 60_000;

  /** Signal of connected remote peer IDs */
  connectedPeersSignal = new Signal.State<string[]>([]);

  /** Reactive state for multi-rendezvous fallback and roaming public PeerJS fallback */
  rendezvousStateSignal = new Signal.State<PeerJsRendezvousState>({
    active: false,
    mode: "peerjs-only",
    trackers: 0,
    relays: 0,
    usingDefaults: false,
    usingPublicPeerJsFallback: false,
  });

  /** Active data connections keyed by remote peer ID */
  connections: Map<string, DataConnection> = new Map();
  messageCallback: ChannelMessageCallback | null = null;

  myAlias: string = "";
  myPeerId: string = "";

  // A2A Protocol state
  /** Remote agent cards keyed by peer ID */
  readonly peerCards = new PeerCardStore();
  /** Incremented whenever peerCards changes so reactive UIs re-render */
  readonly peerCardsVersionSignal = new Signal.State<number>(0);

  running = false;
  serverConfig: PeerJsServerConfig = {};

  /** Delegate to the module-level singleton for reactivity across components */
  readonly transferProgressSignal = transferProgressSignal;
  /** Mutual-acceptance invite tokens allowing invited peers to join locked hosts */
  readonly inviteTokens = new PeerInviteTokenStore();
  /** Optional callback fired when a peer is admitted via a valid invite token */
  onPeerTrustedByToken: ((peerId: string) => void) | null = null;
  /** Optional callback fired when a `mesh/signal-relay` payload arrives for this peer */
  onMeshSignalRelay:
    ((fromPeerId: string, relay: MeshSignalRelayPayload) => void) | null = null;
  trustedPeerIds: Set<string> = new Set();
  type: Channel["type"] = "peerjs";
  typingCallback: ChannelTypingCallback | null = null;

  /** Maps inbound original canonical filenames to their locally renamed final filenames */
  private _inboundRemap = new Map<string, string>();
  /** Local agent card (constructed on start) */
  private _localCard: AgentCard | null = null;

  /** Callback invoked when a remote peer signals task completion */
  private _onTaskCompleteCallback: ((groupId: string) => void) | null = null;

  private peer: InstanceType<typeof Peer> | null = null;

  private _inboundSavePromises = new Map<string, Promise<void>>();

  private _pendingInboundFile: {
    name: string;
    mimeType: string;
    size: number;
    targetGroupId?: string;
  } | null = null;
  /** Pending invite tokens to present on the next outbound connection per peer */
  private _pendingInviteTokens = new Map<string, string>();
  /** Bounded set of recently processed `mesh/signal-relay` IDs for loop/dedup safety */
  private _seenRelayIds = new Set<string>();
  /** Pending JSON-RPC response callbacks keyed by request ID (coerced to string) */
  private _pendingRequests = new Map<
    string,
    {
      resolve: (resp: A2AJsonRpcResponse) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();

  // Reconnection backoff state
  private _reconnectAttempts = 0;
  private _reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  // Multi-rendezvous & network-roaming fallback state
  private _multiRendezvousConfig: PeerJsMultiRendezvousConfig = {
    enabled: false,
    webtorrentTrackers: [],
    nostrRelays: [],
  };
  private _rendezvousAdapters: PeerTransportAdapter[] = [];
  private _activeRendezvousTopics = new Map<string, string>();
  private _knownSwarmPeers = new Set<string>();
  private _usingPublicPeerJsFallback = false;
  private _customServerFailures = 0;
  private _networkListenersCleanup: (() => void) | null = null;

  // Mandatory identity-fingerprint binding state
  private _mandatoryIdentityBinding = false;
  private _trustStore: PeerTrustStore = {};
  private _pinnedFingerprints = new Map<string, string>();
  private _verifiedFingerprints = new Map<string, string>();
  private _pendingIdentityNonces = new Map<string, string>();
  private _pendingPreAuthMessages = new Map<
    string,
    Array<Record<string, unknown>>
  >();
  private _identityCallbacks: {
    onTrustStoreUpdated?: (store: PeerTrustStore) => void;
    onIdentityMismatch?: (info: {
      peerId: string;
      expectedFingerprint: string;
      actualFingerprint: string;
    }) => void;
    identityProvider?: () => Promise<PeerIdentityKeyPair>;
  } = {};

  // 1-on-1 peer session keys & optional passphrase admission locks
  private _peerSessionKeys = new Map<string, Uint8Array>();
  private _peerKeyIds = new Map<string, string>();
  private _pendingInviteSessionKeys = new Map<
    string,
    { key: Uint8Array; hasPassphrase: boolean }
  >();
  private _requirePeerSessionKey = false;

  /** Handler for inbound multi-party room notifications (`room/*`). */
  private _roomNotificationHandler:
    ((fromPeerId: string, method: string, params: unknown) => void) | null =
    null;
  /** Handler for inbound shared synced folder notifications (`folder/*`). */
  private _folderNotificationHandler:
    ((fromPeerId: string, method: string, params: unknown) => void) | null =
    null;
  /** Handler for inbound voice/video/screen call notifications (`call/*`, `room/call-*`). */
  private _callNotificationHandler:
    ((fromPeerId: string, method: string, params: unknown) => void) | null =
    null;
  /** Handler for inbound DHT browser-edge bridge notifications (`dht/*`). */
  private _dhtNotificationHandler:
    ((fromPeerId: string, method: string, params: unknown) => void) | null =
    null;
  /** Handler for inbound PeerJS MediaConnections (never auto-answered). */
  private _incomingMediaCallHandler: ((call: MediaConnection) => void) | null =
    null;
  /** Callbacks fired when a DataConnection is open and identity-verified (if mandatory). */
  private _peerReadyCallbacks: Array<(peerId: string) => void> = [];
  /** Per-connection task managers keyed by remote peer ID */
  private _taskManagers = new Map<string, PeerTaskManager>();
  /** Inbound multi-chunk file transfers keyed by transferId */
  private _inboundTransfers = new Map<string, InboundFileTransfer>();

  constructor() {
    if (typeof globalThis.addEventListener === "function") {
      globalThis.addEventListener("peerjs-dc-handle-chunk", (e: any) => {
        if (e?.detail?.chunkInfo) {
          // If an application-level multi-chunk file transfer is in progress,
          // ignore underlying PeerJS binarypack frame chunks to prevent fighting/flickering.
          if (this._inboundTransfers.size > 0) {
            return;
          }

          // PeerJS dispatches `count` BEFORE incrementing it (0-indexed pre-increment),
          // so the actual number of received chunks is count + 1.
          const { count: rawCount, total } = e.detail.chunkInfo;
          const received = rawCount + 1;
          updateTransferProgress({
            count: received,
            total,
            direction: "receive",
          });

          if (received >= total) {
            clearTransferProgressDelayed(1500);
          }
        }
      });
    }
  }

  /**
   * Mark the active task for a peer groupId as COMPLETED.
   * Sends a terminal `tasks/statusUpdate` notification to the remote peer,
   * signaling that no further responses are expected.
   *
   * @returns true if a task was completed, false if no active task exists.
   */
  completeActiveTask(groupId: string): boolean {
    const remotePeerId = groupId.replace(/^peer:/, "");
    const tm = this._taskManagers.get(remotePeerId);
    if (!tm) {
      return false;
    }

    const activeTasks = tm.getActiveTasks();
    if (activeTasks.length === 0) {
      return false;
    }

    // Complete the most recent active task
    const task = activeTasks[activeTasks.length - 1];
    tm.markWorking(task.id);
    tm.markCompleted(task.id);

    return true;
  }

  // ---------------------------------------------------------------------------
  // Public API
  // ---------------------------------------------------------------------------

  configure(
    myPeerId: string,
    trustedPeerIds: string[],
    serverConfig: PeerJsServerConfig = {},
  ): void {
    this.myPeerId = myPeerId.trim();
    this.trustedPeerIds = new Set(
      trustedPeerIds.map((id) => id.trim()).filter(Boolean),
    );
    this.serverConfig = serverConfig;
    this._usingPublicPeerJsFallback = false;
    this._customServerFailures = 0;
    if (serverConfig.multiRendezvous) {
      this.configureMultiRendezvous(serverConfig.multiRendezvous);
    } else {
      this._refreshRendezvousStateSignal();
    }
  }

  configureMultiRendezvous(config: PeerJsMultiRendezvousConfig): void {
    const resolved = resolveEffectiveRendezvousEndpoints({
      enabled: Boolean(config?.enabled),
      webtorrentTrackers: config?.webtorrentTrackers,
      nostrRelays: config?.nostrRelays,
    });
    this._multiRendezvousConfig = {
      enabled: Boolean(config?.enabled),
      webtorrentTrackers: config?.enabled
        ? resolved.usingDefaults
          ? []
          : resolved.trackers
        : [],
      nostrRelays: config?.enabled
        ? resolved.usingDefaults
          ? []
          : resolved.relays
        : [],
    };
    this._refreshRendezvousStateSignal();

    if (!this._multiRendezvousConfig.enabled) {
      void this._stopRendezvousAdapters();
      return;
    }

    if (this.running && this._activeRendezvousTopics.size > 0) {
      for (const [topicId, secretK] of this._activeRendezvousTopics) {
        void this.startRendezvousRace(topicId, secretK);
      }
    }
  }

  getMultiRendezvousConfig(): {
    enabled: boolean;
    trackers: string[];
    relays: string[];
    usingDefaults: boolean;
  } {
    const resolved = resolveEffectiveRendezvousEndpoints({
      enabled: this._multiRendezvousConfig.enabled,
      webtorrentTrackers: this._multiRendezvousConfig.webtorrentTrackers,
      nostrRelays: this._multiRendezvousConfig.nostrRelays,
    });
    return {
      enabled: this._multiRendezvousConfig.enabled,
      trackers: resolved.trackers,
      relays: resolved.relays,
      usingDefaults: resolved.usingDefaults,
    };
  }

  isUsingPublicPeerJsFallback(): boolean {
    return this._usingPublicPeerJsFallback;
  }

  addSwarmBootstrapPeers(peerIds: string[]): void {
    if (!Array.isArray(peerIds)) {
      return;
    }
    const maxPeers = 32;
    for (const raw of peerIds) {
      const clean = typeof raw === "string" ? raw.trim() : "";
      if (!clean || clean === this.myPeerId) {
        continue;
      }
      if (this._knownSwarmPeers.size >= maxPeers) {
        const oldest = this._knownSwarmPeers.values().next().value;
        if (oldest !== undefined) {
          this._knownSwarmPeers.delete(oldest);
        }
      }
      this._knownSwarmPeers.add(clean);
      if (this.running && this.peer && !this.connections.has(clean)) {
        try {
          this.connectPeer(clean);
        } catch {
          // ignore best-effort dial errors
        }
      }
    }
  }

  getSwarmBootstrapPeers(limit = 6): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const id of this.connections.keys()) {
      if (id && id !== this.myPeerId && !seen.has(id)) {
        seen.add(id);
        out.push(id);
        if (out.length >= limit) {
          return out;
        }
      }
    }
    for (const id of this._knownSwarmPeers) {
      if (id && id !== this.myPeerId && !seen.has(id)) {
        seen.add(id);
        out.push(id);
        if (out.length >= limit) {
          return out;
        }
      }
    }
    return out;
  }

  async registerRendezvousTopic(
    topicId: string,
    secretK: string,
  ): Promise<void> {
    const cleanTopic = topicId.trim();
    const cleanSecret = secretK.trim();
    if (!cleanTopic || !cleanSecret) {
      return;
    }
    if (this._activeRendezvousTopics.size >= 16) {
      const oldest = this._activeRendezvousTopics.keys().next().value;
      if (oldest !== undefined) {
        this._activeRendezvousTopics.delete(oldest);
      }
    }
    this._activeRendezvousTopics.set(cleanTopic, cleanSecret);
    if (this.running && this._multiRendezvousConfig.enabled) {
      void this.startRendezvousRace(cleanTopic, cleanSecret);
    }
  }

  setIdentityBindingOptions(options: PeerIdentityBindingOptions): void {
    if (typeof options.mandatory === "boolean") {
      this._mandatoryIdentityBinding = options.mandatory;
    }
    if (options.trustStore) {
      this._trustStore = { ...options.trustStore };
    }
    if (options.onTrustStoreUpdated !== undefined) {
      this._identityCallbacks.onTrustStoreUpdated = options.onTrustStoreUpdated;
    }
    if (options.onIdentityMismatch !== undefined) {
      this._identityCallbacks.onIdentityMismatch = options.onIdentityMismatch;
    }
    if (options.identityProvider !== undefined) {
      this._identityCallbacks.identityProvider = options.identityProvider;
    }
  }

  pinPeerFingerprint(peerId: string, fingerprint: string): void {
    const cleanId = peerId.trim();
    const cleanFp = fingerprint.trim();
    if (!cleanId || !cleanFp) {
      return;
    }
    this._pinnedFingerprints.set(cleanId, cleanFp);
    if (this._trustStore[cleanId]?.level !== "blocked") {
      this._trustStore = setPeerTrustLevel(
        this._trustStore,
        cleanId,
        "pinned",
        cleanFp,
      );
      this._identityCallbacks.onTrustStoreUpdated?.({ ...this._trustStore });
    }
  }

  getVerifiedPeerFingerprint(peerId: string): string | null {
    return this._verifiedFingerprints.get(peerId.trim()) ?? null;
  }

  isPeerIdentityVerified(peerId: string): boolean {
    return this._verifiedFingerprints.has(peerId.trim());
  }

  setPeerSessionKey(
    remotePeerId: string,
    keyBytes: Uint8Array,
    opts?: { keyId?: string },
  ): void {
    const cleanId = remotePeerId.trim();
    if (!cleanId) {
      return;
    }
    this._peerSessionKeys.set(cleanId, keyBytes);
    if (opts?.keyId) {
      this._peerKeyIds.set(cleanId, opts.keyId.trim());
    }
  }

  hasPeerSessionKey(remotePeerId: string): boolean {
    return this._peerSessionKeys.has(remotePeerId.trim());
  }

  registerPendingInviteSessionKey(
    keyId: string,
    keyBytes: Uint8Array,
    opts?: { hasPassphrase?: boolean; requireKey?: boolean },
  ): void {
    const cleanKeyId = keyId.trim();
    if (!cleanKeyId) {
      return;
    }
    if (this._pendingInviteSessionKeys.size >= 32) {
      const oldest = this._pendingInviteSessionKeys.keys().next().value;
      if (oldest !== undefined) {
        this._pendingInviteSessionKeys.delete(oldest);
      }
    }
    this._pendingInviteSessionKeys.set(cleanKeyId, {
      key: keyBytes,
      hasPassphrase: Boolean(opts?.hasPassphrase),
    });
    if (opts?.requireKey) {
      this._requirePeerSessionKey = true;
    }
  }

  clearPeerSessionKey(remotePeerId: string): void {
    const cleanId = remotePeerId.trim();
    this._peerSessionKeys.delete(cleanId);
    this._peerKeyIds.delete(cleanId);
  }

  private _sendProtectedJsonRpc(
    remotePeerId: string,
    conn: DataConnection,
    payload: Record<string, unknown>,
  ): void {
    const sessionKey = this._peerSessionKeys.get(remotePeerId);
    if (!sessionKey) {
      conn.send(payload);
      return;
    }
    const aadId = `peer-e2ee:${canonicalPeerPairId(this.myPeerId, remotePeerId)}`;
    void encryptRoomPayload(sessionKey, aadId, payload).then((envelope) => {
      try {
        conn.send({
          jsonrpc: "2.0",
          method: PEER_IDENTITY_METHOD.ENCRYPTED,
          params: { envelope } satisfies PeerEncryptedEnvelope,
        });
      } catch {
        // ignore send errors after close
      }
    });
  }

  private async _getLocalIdentity(): Promise<PeerIdentityKeyPair> {
    if (this._identityCallbacks.identityProvider) {
      return this._identityCallbacks.identityProvider();
    }
    return getOrCreateBrowserPeerIdentity("ecdsa-p384");
  }

  async startRendezvousRace(
    topicId: string,
    secretK: string,
    options: {
      timeoutMs?: number;
      WebSocketCtor?: new (url: string) => any;
    } = {},
  ): Promise<RendezvousRaceResult | null> {
    const resolved = this.getMultiRendezvousConfig();
    if (!resolved.enabled) {
      return null;
    }
    if (resolved.trackers.length === 0 && resolved.relays.length === 0) {
      return null;
    }

    let localIdentity: PeerIdentityKeyPair | undefined;
    try {
      localIdentity = await this._getLocalIdentity();
    } catch {
      localIdentity = undefined;
    }

    const adapters: PeerTransportAdapter[] = [];
    if (resolved.trackers.length > 0) {
      adapters.push(
        new WebTorrentTrackerSignaling({
          trackerUrls: resolved.trackers,
          localPeerId: this.myPeerId,
          identity: localIdentity,
          WebSocketCtor: options.WebSocketCtor,
        }),
      );
    }
    if (resolved.relays.length > 0 && localIdentity) {
      adapters.push(
        new NostrSignaling({
          relayUrls: resolved.relays,
          localPeerId: this.myPeerId,
          identity: localIdentity,
          WebSocketCtor: options.WebSocketCtor,
        }),
      );
    }

    if (adapters.length === 0) {
      return null;
    }

    this._rendezvousAdapters.push(...adapters);
    this._refreshRendezvousStateSignal();

    const coordinator = new MultiRendezvousCoordinator(adapters);
    try {
      const result = await coordinator.race(topicId, secretK, {
        timeoutMs: options.timeoutMs ?? 15_000,
      });
      const remotePeerId = result.signal?.fromPeerId?.trim();
      const remoteFp = result.signal?.fromFingerprint?.trim();
      if (remotePeerId && remoteFp) {
        const expectedFp =
          this._pinnedFingerprints.get(remotePeerId) ??
          this._trustStore[remotePeerId]?.fingerprint;
        if (expectedFp && expectedFp !== remoteFp) {
          this._identityCallbacks.onIdentityMismatch?.({
            peerId: remotePeerId,
            expectedFingerprint: expectedFp,
            actualFingerprint: remoteFp,
          });
          return null;
        }
        if (!expectedFp) {
          this.pinPeerFingerprint(remotePeerId, remoteFp);
        }
      }
      if (remotePeerId && remotePeerId !== this.myPeerId && this.running) {
        this._knownSwarmPeers.add(remotePeerId);
        if (this.peer && !this.connections.has(remotePeerId)) {
          try {
            this.connectPeer(remotePeerId);
          } catch {
            // ignore best-effort dial errors
          }
        }
      }
      return result;
    } catch {
      return null;
    } finally {
      this._rendezvousAdapters = this._rendezvousAdapters.filter(
        (a) => !adapters.includes(a),
      );
      this._refreshRendezvousStateSignal();
    }
  }

  /**
   * Subscribe to peer-ready events fired once a DataConnection is open (and
   * identity-verified when mandatory binding is enabled). Returns an unsubscribe fn.
   */
  onPeerReady(cb: (peerId: string) => void): () => void {
    this._peerReadyCallbacks.push(cb);
    return () => {
      this._peerReadyCallbacks = this._peerReadyCallbacks.filter(
        (fn) => fn !== cb,
      );
    };
  }

  private _notifyPeerReady(remotePeerId: string): void {
    for (const cb of this._peerReadyCallbacks) {
      try {
        cb(remotePeerId);
      } catch {
        // Keep other listeners running
      }
    }
  }

  /** Best-effort: ensure an outbound connection to the peer is opened. */
  connectPeer(peerId: string): void {
    const clean = (peerId || "").trim();
    if (!clean || clean === this.myPeerId) {
      return;
    }
    this._knownSwarmPeers.add(clean);
    this._getOrOpenConnection(clean);
  }

  /**
   * Get the task manager for a peer (creates one if needed).
   */
  getTaskManager(remotePeerId: string): PeerTaskManager {
    let tm = this._taskManagers.get(remotePeerId);
    if (!tm) {
      tm = new PeerTaskManager();
      this._taskManagers.set(remotePeerId, tm);
      tm.on((event) => {
        this._forwardTaskEvent(remotePeerId, event);
      });
    }

    return tm;
  }

  isConfigured(): boolean {
    return this.myPeerId.length > 0;
  }

  /** Whether a direct, open DataConnection to the peer currently exists. */
  isPeerConnected(peerId: string): boolean {
    const conn = this.connections.get(peerId);

    return !!conn && !!(conn as any).open;
  }

  onMessage(callback: ChannelMessageCallback): void {
    this.messageCallback = callback;
  }

  /**
   * Register a callback invoked when a remote peer sends a terminal
   * task status update (COMPLETED, FAILED, CANCELED). This allows the
   * orchestrator to suppress further auto-triggers for that conversation.
   */
  onTaskComplete(callback: (groupId: string) => void): void {
    this._onTaskCompleteCallback = callback;
  }

  onTyping(callback: ChannelTypingCallback): void {
    this.typingCallback = callback;
  }

  /**
   * Send a JSON-RPC notification object to a single peer. If the connection is
   * still opening, the send is deferred until it opens. Returns true when the
   * send was dispatched or queued, false when no connection could be created.
   */
  sendRoomNotification(peerId: string, notification: unknown): boolean {
    const conn = this._getOrOpenConnection(peerId);
    if (!conn) {
      return false;
    }

    if ((conn as any).open) {
      try {
        conn.send(notification);

        return true;
      } catch (err) {
        console.error(
          `PeerJsChannel: failed to send room notification to ${peerId}:`,
          err,
        );

        return false;
      }
    }

    // Connection still opening — flush once it is ready.
    this._waitForOpen(conn)
      .then(() => {
        try {
          conn.send(notification);
        } catch (err) {
          console.error(
            `PeerJsChannel: failed to flush room notification to ${peerId}:`,
            err,
          );
        }
      })
      .catch(() => {
        // Connection failed to open; nothing more to do.
      });

    return true;
  }

  // ---------------------------------------------------------------------------
  // Multi-party room transport
  // ---------------------------------------------------------------------------

  /**
   * Register the handler for inbound `room/*` JSON-RPC notifications. The
   * {@link RoomManager} uses this to receive join/roster/leave/message/invite/
   * relay traffic carried over the existing DataChannel.
   */
  setRoomNotificationHandler(
    handler: (fromPeerId: string, method: string, params: unknown) => void,
  ): void {
    this._roomNotificationHandler = handler;
  }

  /**
   * Register the handler for inbound `folder/*` JSON-RPC notifications.
   */
  setFolderNotificationHandler(
    handler: (fromPeerId: string, method: string, params: unknown) => void,
  ): void {
    this._folderNotificationHandler = handler;
  }

  /**
   * Send a `folder/*` JSON-RPC notification over an open DataChannel.
   */
  sendFolderNotification(
    remotePeerId: string,
    method: string,
    params: unknown,
  ): boolean {
    const conn = this.connections.get(remotePeerId);
    if (!conn || !conn.open) {
      return false;
    }
    try {
      this._sendProtectedJsonRpc(remotePeerId, conn, {
        jsonrpc: "2.0",
        method,
        params,
      });
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Register the handler for inbound `call/*` and `room/call-*` notifications.
   */
  setCallNotificationHandler(
    handler: (fromPeerId: string, method: string, params: unknown) => void,
  ): void {
    this._callNotificationHandler = handler;
  }

  /**
   * Send a `call/*` or `room/call-*` JSON-RPC notification over an open DataChannel.
   */
  sendCallNotification(
    remotePeerId: string,
    method: string,
    params: unknown,
  ): boolean {
    const conn = this.connections.get(remotePeerId);
    if (!conn || !conn.open) {
      return false;
    }
    try {
      this._sendProtectedJsonRpc(remotePeerId, conn, {
        jsonrpc: "2.0",
        method,
        params,
      });
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Register the handler for inbound `dht/*` browser-edge bridge notifications.
   */
  setDhtNotificationHandler(
    handler: (fromPeerId: string, method: string, params: unknown) => void,
  ): void {
    this._dhtNotificationHandler = handler;
  }

  /**
   * Send a `dht/*` JSON-RPC notification over an open DataChannel.
   */
  sendDhtNotification(
    remotePeerId: string,
    method: string,
    params: unknown,
  ): boolean {
    const conn = this.connections.get(remotePeerId);
    if (!conn || !conn.open) {
      return false;
    }
    try {
      conn.send({
        jsonrpc: "2.0",
        method,
        params,
      });
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Register the handler for inbound PeerJS `MediaConnection` calls.
   * Calls from untrusted peers (or when no handler is registered) are closed
   * immediately and never auto-answered.
   */
  setIncomingMediaCallHandler(
    handler: ((call: MediaConnection) => void) | null,
  ): void {
    this._incomingMediaCallHandler = handler;
  }

  /**
   * Initiate an outbound PeerJS `MediaConnection` to a trusted peer.
   */
  callPeerMedia(
    remotePeerId: string,
    stream: MediaStream,
    metadata?: unknown,
  ): MediaConnection | null {
    if (!this.peer || !this._isTrustedPeer(remotePeerId)) {
      return null;
    }
    try {
      return this.peer.call(
        remotePeerId,
        stream,
        metadata !== undefined ? { metadata } : undefined,
      );
    } catch {
      return null;
    }
  }

  /**
   * Stream file attachments to all other members in a room over WebRTC DataConnections,
   * tagged with the room groupId.
   */
  async sendAttachmentsToRoom(
    room: RoomMeta,
    groupId: string,
    attachments: MessageAttachment[],
  ): Promise<void> {
    const me = this.myPeerId;
    const fileAttachments = (attachments || []).filter(
      (a): a is MessageAttachment & { path: string } => !!a.path,
    );
    if (fileAttachments.length === 0) {
      return;
    }

    try {
      const db = await getDb();
      for (const att of fileAttachments) {
        let bytes: Uint8Array;
        try {
          bytes = await readGroupFileBytes(db, groupId, att.path);
        } catch (err) {
          console.warn(
            `PeerJsChannel: failed to read file ${att.path} for room:`,
            err,
          );
          continue;
        }

        const canonicalName = att.path;
        const mimeType = att.mimeType || "application/octet-stream";
        const totalChunks = Math.max(
          1,
          Math.ceil(bytes.length / FILE_CHUNK_SIZE),
        );

        for (const member of room.members) {
          if (member.peerId === me) {
            continue;
          }

          const conn = this._getOrOpenConnection(member.peerId);
          if (!conn) {
            continue;
          }

          try {
            await this._waitForOpen(conn);
            const transferId = ulid();

            conn.send({
              type: "__file_header",
              id: transferId,
              name: canonicalName,
              mimeType,
              size: bytes.length,
              totalChunks,
              chunkSize: FILE_CHUNK_SIZE,
              groupId,
            });

            for (let i = 0; i < totalChunks; i++) {
              const start = i * FILE_CHUNK_SIZE;
              const end = Math.min(start + FILE_CHUNK_SIZE, bytes.length);
              const chunk = bytes.subarray(start, end);
              const chunkBuf = chunk.buffer.slice(
                chunk.byteOffset,
                chunk.byteOffset + chunk.byteLength,
              );

              conn.send({
                type: "__file_chunk",
                id: transferId,
                name: canonicalName,
                index: i,
                totalChunks,
                data: chunkBuf,
              });

              updateTransferProgress({
                count: i + 1,
                total: totalChunks,
                direction: "send",
              });

              await this._waitForBufferDrain(conn);
            }

            clearTransferProgressDelayed(1500);
          } catch (err) {
            console.warn(
              `PeerJsChannel: failed to stream file ${att.path} to room member ${member.peerId}:`,
              err,
            );
          }
        }
      }
    } catch (err) {
      console.error(
        "PeerJsChannel: failed to access DB for room file transfer",
        err,
      );
    }
  }

  setTyping(groupId: string, typing: boolean): void {
    const remotePeerId = groupId.replace(/^peer:/, "");
    const conn = this.connections.get(remotePeerId);
    if (!conn) {
      return;
    }

    try {
      conn.send({ type: "typing", typing });
    } catch {
      // silently ignore typing send errors
    }
  }

  setMyAlias(alias: string): void {
    this.myAlias = alias.trim();
    if (this._localCard) {
      this._localCard = {
        ...this._localCard,
        name: this.myAlias || this.myPeerId,
      };
    }
  }

  start(): void {
    if (!this.isConfigured() || this.running) {
      return;
    }

    this.running = true;
    this._localCard = buildAgentCard({
      peerId: this.myPeerId,
      name: this.myAlias || this.myPeerId,
      description: "ShadowClaw AI assistant",
      streaming: true,
    });
    this._attachNetworkListeners();
    this._initPeer();
    if (
      this._multiRendezvousConfig.enabled &&
      this._activeRendezvousTopics.size > 0
    ) {
      for (const [topicId, secretK] of this._activeRendezvousTopics) {
        void this.startRendezvousRace(topicId, secretK);
      }
    }
  }

  ensureConnected(force: boolean = false): void {
    if (!this.running || !this.isConfigured()) {
      return;
    }

    if (this._reconnectTimer !== null) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }
    this._reconnectAttempts = 0;

    const peer = this.peer as any;
    if (!peer || peer.destroyed || (force && !peer.open)) {
      if (peer && !peer.destroyed) {
        try {
          peer.destroy();
        } catch (_) {}
      }
      this.peer = null;
      this._initPeer();
    } else if (peer.disconnected) {
      try {
        peer.reconnect?.();
      } catch {
        this._initPeer();
      }
    }
  }

  stop(): void {
    this.running = false;
    this._detachNetworkListeners();
    void this._stopRendezvousAdapters();
    if (this._reconnectTimer !== null) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }

    this._reconnectAttempts = 0;
    this._customServerFailures = 0;
    this.connections.forEach((conn) => {
      try {
        conn.close();
      } catch {
        // ignore
      }
    });
    this.connections.clear();
    this.peerCards.clear();
    this.peerCardsVersionSignal.set(this.peerCardsVersionSignal.get() + 1);
    this._taskManagers.clear();
    this._verifiedFingerprints.clear();
    this._pendingIdentityNonces.clear();
    this._pendingPreAuthMessages.clear();
    this._pendingRequests.forEach(({ timer }) => clearTimeout(timer));
    this._pendingRequests.clear();
    this._updateConnectedPeersSignal();
    this._refreshRendezvousStateSignal();

    if (this.peer) {
      try {
        this.peer.destroy();
      } catch {
        // ignore
      }

      this.peer = null;
    }
  }

  async send(
    groupId: string,
    text: string,
    attachments?: MessageAttachment[],
  ): Promise<void> {
    const remotePeerId = groupId.replace(/^peer:/, "");
    const conn = this._getOrOpenConnection(remotePeerId);

    if (!conn) {
      console.warn(
        `PeerJsChannel: no connection available for ${remotePeerId}`,
      );

      return;
    }

    try {
      // Wait for connection to be open if it just was created
      await this._waitForOpen(conn);

      // Extract markdown local links from the outgoing text
      const { attachments: markdownAttachments } =
        extractMarkdownAttachments(text);

      const allAttachments: { path: string; mimeType?: string }[] = [
        ...(attachments || []).filter(
          (a): a is MessageAttachment & { path: string } => !!a.path,
        ),
        ...markdownAttachments.map((ma) => ({
          path: ma.path,
          mimeType: "application/octet-stream",
        })),
      ];

      // Build a map of oldPath -> canonical hash-prefixed basename.
      // The sender is responsible for computing the canonical name so both
      // sides end up with the same filename in their workspaces.
      const pathRemap = new Map<string, string>();
      const fileParts: any[] = [];

      try {
        const db = await getDb();
        for (const att of allAttachments) {
          if (!att.path) {
            continue;
          }

          try {
            const bytes = await readGroupFileBytes(db, groupId, att.path);
            const canonicalName = att.path;

            if (!pathRemap.has(att.path)) {
              pathRemap.set(att.path, canonicalName);
            }

            const mimeType =
              (att as any).mimeType || "application/octet-stream";

            const transferId = ulid();
            const totalChunks = Math.max(
              1,
              Math.ceil(bytes.length / FILE_CHUNK_SIZE),
            );

            // Send the header
            conn.send({
              type: "__file_header",
              id: transferId,
              name: canonicalName,
              mimeType,
              size: bytes.length,
              totalChunks,
              chunkSize: FILE_CHUNK_SIZE,
              groupId,
            });

            // Send each chunk frame sequentially with flow control
            for (let i = 0; i < totalChunks; i++) {
              const start = i * FILE_CHUNK_SIZE;
              const end = Math.min(start + FILE_CHUNK_SIZE, bytes.length);
              const chunk = bytes.subarray(start, end);

              // Copy into a clean ArrayBuffer slice for transfer
              const chunkBuf = chunk.buffer.slice(
                chunk.byteOffset,
                chunk.byteOffset + chunk.byteLength,
              );

              conn.send({
                type: "__file_chunk",
                id: transferId,
                name: canonicalName,
                index: i,
                totalChunks,
                data: chunkBuf,
              });

              updateTransferProgress({
                count: i + 1,
                total: totalChunks,
                direction: "send",
              });

              // Apply backpressure if the DataChannel buffer is filling up
              await this._waitForBufferDrain(conn);
            }

            clearTransferProgressDelayed(1500);

            // Prepare the metadata part for the A2A envelope
            fileParts.push({
              kind: "file",
              name: canonicalName,
              mimeType,
              size: bytes.length,
            });
          } catch (err) {
            console.warn(
              `PeerJsChannel: failed to process file ${att.path}:`,
              err,
            );
          }
        }
      } catch (err) {
        console.error("PeerJsChannel: failed to access DB", err);
      }

      // Rewrite the outgoing text so links point to the canonical names
      let outText = text;
      for (const [oldPath, canonicalName] of pathRemap) {
        const escapedOld = oldPath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        outText = outText.replace(
          new RegExp(`(!?\\[.*?\\])\\(${escapedOld}\\)`, "g"),
          `$1(${canonicalName})`,
        );
      }

      // File parts go first so the receiver processes them before text
      const parts = [...fileParts, { kind: "text", text: outText }];

      // Use A2A SendMessage (JSON-RPC request with id) so the remote peer's
      // task manager tracks the conversation lifecycle and can signal completion.
      const requestId = ulid();
      const envelope: A2AJsonRpcRequest = {
        jsonrpc: "2.0",
        id: requestId,
        method: A2A_METHOD.SEND_MESSAGE,
        params: {
          message: {
            messageId: ulid(),
            role: Role.AGENT,
            parts,
          },
        } satisfies SendMessageRequest,
      };

      this._sendProtectedJsonRpc(
        remotePeerId,
        conn,
        envelope as unknown as Record<string, unknown>,
      );

      // Register pending request so we can process the task response
      this._registerPendingRequest(requestId, (_response) => {
        // Response contains the task state — no action needed here,
        // the remote peer's task manager handles lifecycle.
      });
    } catch (err) {
      console.error(`PeerJsChannel: send failed for ${remotePeerId}:`, err);
      window.dispatchEvent(
        new CustomEvent("shadow-claw-peer-error", {
          detail: {
            remotePeerId,
            error: err instanceof Error ? err.message : String(err),
          },
        }),
      );
    }
  }

  /**
   * Send one or more A2UI surface envelopes to a peer as an A2A v1.0 `DataPart`
   * with `metadata: { mimeType: "application/a2ui+json" }`.
   */
  async sendA2UI(
    groupId: string,
    envelopeOrMessages: A2UIAnyAgentMessage | A2UIAnyAgentMessage[],
  ): Promise<void> {
    const remotePeerId = groupId.replace(/^peer:/, "");
    const conn = this._getOrOpenConnection(remotePeerId);

    if (!conn) {
      console.warn(
        `PeerJsChannel.sendA2UI: no connection available for ${remotePeerId}`,
      );

      return;
    }

    const inputList = Array.isArray(envelopeOrMessages)
      ? envelopeOrMessages
      : [envelopeOrMessages];
    const encodedList = inputList.map((item) => {
      const dec = decodeAgentToRendererMessage(item);
      return dec ? dec.message : item;
    });

    try {
      await this._waitForOpen(conn);

      const a2uiEnvelopeObj = {
        jsonrpc: "2.0",
        method: "message/send",
        id: ulid(),
        params: {
          message: {
            role: "agent",
            parts: [
              {
                kind: "data",
                data: encodedList,
                metadata: { mimeType: A2UI_MIME_TYPE },
              },
            ],
          },
        },
      };
      this._sendProtectedJsonRpc(
        remotePeerId,
        conn,
        a2uiEnvelopeObj as unknown as Record<string, unknown>,
      );
    } catch (err) {
      console.error(`PeerJsChannel.sendA2UI: failed for ${remotePeerId}:`, err);
    }
  }

  /**
   * Send renderer-to-agent A2UI messages (`action`, `rendererFunctionResponse`,
   * `callAgentFunction`, `error`) to a peer as an A2A v1.0 `DataPart`.
   */
  async sendA2UIRendererMessages(
    groupId: string,
    messages: Array<A2UIAnyRendererMessage | A2UIAction | unknown>,
    metadata?: Record<string, unknown>,
  ): Promise<void> {
    const remotePeerId = groupId.replace(/^peer:/, "");
    const conn = this._getOrOpenConnection(remotePeerId);

    if (!conn) {
      console.warn(
        `PeerJsChannel.sendA2UIRendererMessages: no connection available for ${remotePeerId}`,
      );
      return;
    }

    const encodedList = messages.map((item) => {
      const dec = decodeRendererToAgentMessage(item);
      return dec ? dec.message : item;
    });

    const msgMetadata: Record<string, unknown> = {
      a2uiRendererCapabilities: getDefaultRendererCapabilities(),
      ...(metadata ?? {}),
    };

    try {
      await this._waitForOpen(conn);

      conn.send({
        jsonrpc: "2.0",
        method: "message/send",
        id: ulid(),
        params: {
          message: {
            role: "user",
            metadata: msgMetadata,
            parts: [
              {
                kind: "data",
                data: encodedList,
                metadata: { mimeType: A2UI_MIME_TYPE },
              },
            ],
          },
        },
      });
    } catch (err) {
      console.error(
        `PeerJsChannel.sendA2UIRendererMessages: failed for ${remotePeerId}:`,
        err,
      );
    }
  }

  /**
   * Send an A2UI action back to the peer (fired when the local user interacts
   * with a rendered surface — e.g. clicks a Button).
   */
  async sendA2UIAction(
    groupId: string,
    action: A2UIAction | A2UIAnyRendererMessage,
    metadata?: Record<string, unknown>,
  ): Promise<void> {
    await this.sendA2UIRendererMessages(groupId, [action], metadata);
  }

  // ---------------------------------------------------------------------------
  // A2A Protocol Handlers
  // ---------------------------------------------------------------------------

  /**
   * Exchange agent cards on connection open.
   * Sends our card request and stores the remote peer's card.
   */
  private _exchangeAgentCards(
    remotePeerId: string,
    conn: DataConnection,
  ): void {
    if (!this._localCard) {
      return;
    }

    const request = createGetAgentCardRequest();
    conn.send(request);

    // Register pending request for the response
    this._registerPendingRequest(request.id, (response) => {
      const card = parseAgentCardResponse(response);
      if (card) {
        this.peerCards.set(remotePeerId, card);
        this.peerCardsVersionSignal.set(this.peerCardsVersionSignal.get() + 1);
        console.log(
          `PeerJsChannel: received AgentCard from ${remotePeerId}: "${card.name}"`,
        );
      }
    });
  }

  /**
   * Forward task manager events over the DataChannel as notifications.
   */
  private _forwardTaskEvent(
    remotePeerId: string,
    event: {
      type: string;
      taskId: string;
      contextId: string;
      payload: unknown;
    },
  ): void {
    const conn = this.connections.get(remotePeerId);
    if (!conn) {
      return;
    }

    let method: string;
    switch (event.type) {
      case "statusUpdate":
        method = A2A_STREAM_METHOD.STATUS_UPDATE;

        break;
      case "artifactUpdate":
        method = A2A_STREAM_METHOD.ARTIFACT_UPDATE;

        break;
      case "aguiEvent":
        method = AGUI_METHOD.EVENT;

        break;
      default:
        return;
    }

    const notification: A2AJsonRpcNotification = {
      jsonrpc: "2.0",
      method,
      params: event.payload,
    };

    try {
      conn.send(notification);
    } catch (err) {
      console.error(
        `PeerJsChannel: failed to forward ${event.type} to ${remotePeerId}:`,
        err,
      );
    }
  }

  /**
   * Send a gossip signaling relay envelope (`mesh/signal-relay`) over an open
   * DataChannel to `viaPeerId`. Returns `true` if dispatched.
   */
  sendMeshSignalRelay(
    viaPeerId: string,
    relay: MeshSignalRelayPayload,
  ): boolean {
    const conn = this.connections.get(viaPeerId);
    if (!conn || !conn.open) {
      return false;
    }
    try {
      conn.send({
        jsonrpc: "2.0",
        method: MESH_METHOD.SIGNAL_RELAY,
        params: relay,
      });
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Queue a one-time invite token to attach as DataChannel metadata when
   * initiating an outbound connection to `remotePeerId`.
   */
  setPendingInviteToken(remotePeerId: string, token: string): void {
    const peerId = remotePeerId.trim();
    const cleanToken = token.trim();
    if (peerId && cleanToken) {
      this._pendingInviteTokens.set(peerId, cleanToken);
    }
  }

  /**
   * Returns an existing open DataConnection for the given remote peer ID,
   * or initiates a new outbound connection.
   */
  private _getOrOpenConnection(remotePeerId: string): DataConnection | null {
    const existing = this.connections.get(remotePeerId);
    if (existing) {
      return existing;
    }

    if (
      !this.peer ||
      (typeof (this.peer as any).open === "boolean" && !(this.peer as any).open)
    ) {
      return null;
    }

    try {
      const pendingToken = this._pendingInviteTokens.get(remotePeerId);
      if (pendingToken) {
        this._pendingInviteTokens.delete(remotePeerId);
      }
      const conn = this.peer.connect(remotePeerId, {
        reliable: true,
        serialization: "binary",
        ...(pendingToken ? { metadata: { inviteToken: pendingToken } } : {}),
      });

      // PeerJS returns undefined if the peer is disconnected/destroyed
      if (!conn) {
        return null;
      }

      this._handleIncomingConnection(conn);

      return conn;
    } catch (err) {
      console.error(
        `PeerJsChannel: failed to connect to ${remotePeerId}:`,
        err,
      );

      return null;
    }
  }

  /**
   * Handle A2A CancelTask request.
   */
  private _handleA2ACancelTask(
    remotePeerId: string,
    request: A2AJsonRpcRequest,
  ): void {
    const params = request.params as { taskId?: string } | undefined;
    if (!params?.taskId) {
      this._sendJsonRpcError(remotePeerId, request.id, {
        code: A2A_ERROR_CODE.INVALID_PARAMS,
        message: "Missing taskId in CancelTask params",
      });

      return;
    }

    const taskManager = this._taskManagers.get(remotePeerId);
    if (!taskManager) {
      this._sendJsonRpcError(remotePeerId, request.id, {
        code: A2A_ERROR_CODE.TASK_NOT_FOUND,
        message: `Task not found: ${params.taskId}`,
      });

      return;
    }

    const success = taskManager.cancelTask(params.taskId);
    if (!success) {
      this._sendJsonRpcError(remotePeerId, request.id, {
        code: A2A_ERROR_CODE.TASK_NOT_CANCELABLE,
        message: `Task not cancelable: ${params.taskId}`,
      });

      return;
    }

    const conn = this.connections.get(remotePeerId);
    if (conn) {
      const task = taskManager.getTask(params.taskId);
      const rpcResponse: A2AJsonRpcResponse = {
        jsonrpc: "2.0",
        id: request.id,
        result: { task },
      };
      conn.send(rpcResponse);
    }
  }

  /**
   * Handle A2A GetTask request.
   */
  private _handleA2AGetTask(
    remotePeerId: string,
    request: A2AJsonRpcRequest,
  ): void {
    const params = request.params as { taskId?: string } | undefined;
    if (!params?.taskId) {
      this._sendJsonRpcError(remotePeerId, request.id, {
        code: A2A_ERROR_CODE.INVALID_PARAMS,
        message: "Missing taskId in GetTask params",
      });

      return;
    }

    const taskManager = this._taskManagers.get(remotePeerId);
    const task = taskManager?.getTask(params.taskId);
    if (!task) {
      this._sendJsonRpcError(remotePeerId, request.id, {
        code: A2A_ERROR_CODE.TASK_NOT_FOUND,
        message: `Task not found: ${params.taskId}`,
      });

      return;
    }

    const conn = this.connections.get(remotePeerId);
    if (conn) {
      const rpcResponse: A2AJsonRpcResponse = {
        jsonrpc: "2.0",
        id: request.id,
        result: { task },
      };
      conn.send(rpcResponse);
    }
  }

  /**
   * Dispatch an inbound JSON-RPC 2.0 message (request, response, or notification).
   */
  private _handleA2AJsonRpc(
    remotePeerId: string,
    msg: Record<string, unknown>,
    fromEncrypted = false,
  ): void {
    // Response to a pending request (e.g., GetAgentCard response)
    if (isJsonRpcResponse(msg)) {
      const key = String(msg.id ?? "");
      const pending = this._pendingRequests.get(key);
      if (pending) {
        clearTimeout(pending.timer);
        this._pendingRequests.delete(key);
        pending.resolve(msg as A2AJsonRpcResponse);
      }

      return;
    }

    const method = msg.method as string | undefined;
    if (!method) {
      return;
    }

    // Identity-fingerprint binding handshake runs before all app RPCs
    if (method === PEER_IDENTITY_METHOD.HELLO) {
      void this._handleIdentityHello(
        remotePeerId,
        msg.params as PeerIdentityHelloPayload,
      );
      return;
    }
    if (method === PEER_IDENTITY_METHOD.VERIFY) {
      void this._handleIdentityVerify(
        remotePeerId,
        msg.params as PeerIdentityVerifyPayload,
      );
      return;
    }

    // Gate application RPCs until identity verification succeeds whenever
    // mandatory binding is active or this peer has a pinned/known fingerprint.
    const requiresIdentityCheck =
      this._mandatoryIdentityBinding ||
      this._pinnedFingerprints.has(remotePeerId) ||
      Boolean(this._trustStore[remotePeerId]?.fingerprint);
    if (
      requiresIdentityCheck &&
      !this._verifiedFingerprints.has(remotePeerId) &&
      method !== A2A_METHOD.GET_AGENT_CARD
    ) {
      const queue = this._pendingPreAuthMessages.get(remotePeerId) ?? [];
      if (queue.length < 32) {
        queue.push(msg);
        this._pendingPreAuthMessages.set(remotePeerId, queue);
      }
      return;
    }

    // Decrypt layer-2 AES-256-GCM 1-on-1 envelopes
    if (method === PEER_IDENTITY_METHOD.ENCRYPTED) {
      const sessionKey = this._peerSessionKeys.get(remotePeerId);
      const env = (msg.params as PeerEncryptedEnvelope | undefined)?.envelope;
      if (!sessionKey || !env) {
        return;
      }
      const aadId = `peer-e2ee:${canonicalPeerPairId(this.myPeerId, remotePeerId)}`;
      void decryptRoomPayload<Record<string, unknown>>(sessionKey, aadId, env)
        .then((inner) => {
          if (inner && typeof inner === "object") {
            this._handleA2AJsonRpc(remotePeerId, inner, true);
          }
        })
        .catch(() => {
          // Drop tampered or wrong-key frames silently
        });
      return;
    }

    // When a 1-on-1 session key is active, reject unencrypted spoofed app RPCs
    // (rooms carry their own room-level encryption via room/encrypted).
    if (
      this._peerSessionKeys.has(remotePeerId) &&
      !fromEncrypted &&
      method !== A2A_METHOD.GET_AGENT_CARD &&
      !method.startsWith("room/")
    ) {
      return;
    }

    // Call signaling notifications (`call/*`, `room/call-*`) must be checked
    // before `room/*` so room call traffic stays trust-gated.
    if (method.startsWith("call/") || method.startsWith("room/call-")) {
      if (this._isTrustedPeer(remotePeerId)) {
        this._callNotificationHandler?.(remotePeerId, method, msg.params);
      }

      return;
    }

    // Multi-party room notifications (`room/*`) — forward to the RoomManager.
    if (method.startsWith("room/")) {
      this._roomNotificationHandler?.(remotePeerId, method, msg.params);

      return;
    }

    // Shared synced folder notifications (`folder/*`) — forward when trusted.
    if (method.startsWith("folder/")) {
      if (this._isTrustedPeer(remotePeerId)) {
        this._folderNotificationHandler?.(remotePeerId, method, msg.params);
      }

      return;
    }

    // DHT browser-edge bridge notifications (`dht/*`) — forward when trusted.
    if (method.startsWith("dht/")) {
      if (this._isTrustedPeer(remotePeerId)) {
        this._dhtNotificationHandler?.(remotePeerId, method, msg.params);
      }

      return;
    }

    // Mesh signaling relay (`mesh/signal-relay`) — deliver or TTL-forward.
    if (method === MESH_METHOD.SIGNAL_RELAY) {
      this._handleMeshSignalRelay(remotePeerId, msg.params);

      return;
    }

    // JSON-RPC Request (has id — expects a response)
    if (isJsonRpcRequest(msg)) {
      const requestHandlers: Record<
        string,
        (remotePeerId: string, req: A2AJsonRpcRequest) => void
      > = {
        [A2A_METHOD.GET_AGENT_CARD]: (p, r) => this._handleGetAgentCard(p, r),
        [A2A_METHOD.SEND_MESSAGE]: (p, r) => this._handleA2ASendMessage(p, r),
        [A2A_METHOD.CANCEL_TASK]: (p, r) => this._handleA2ACancelTask(p, r),
        [A2A_METHOD.GET_TASK]: (p, r) => this._handleA2AGetTask(p, r),
      };

      const handler = requestHandlers[method];
      if (handler) {
        handler(remotePeerId, msg as A2AJsonRpcRequest);

        return;
      }

      // Legacy "message/send" (existing format) — process as before
      if (method === "message/send") {
        const params = msg.params as any;
        if (params?.message?.parts && Array.isArray(params.message.parts)) {
          this._processInboundA2AEnvelope(
            remotePeerId,
            params.message.parts,
            undefined,
            undefined,
            params.message.metadata,
          ).catch((err) =>
            console.error(
              "PeerJsChannel: failed to process inbound A2A envelope",
              err,
            ),
          );
        }
      } else {
        this._sendJsonRpcError(remotePeerId, msg.id as string, {
          code: A2A_ERROR_CODE.METHOD_NOT_FOUND,
          message: `Method not found: ${method}`,
        });
      }

      return;
    }

    // JSON-RPC Notification (no id — no response expected)
    const notificationHandlers: Record<
      string,
      (remotePeerId: string, params: unknown) => void
    > = {
      [AGUI_METHOD.EVENT]: (p, params) =>
        this._handleAGUIEventNotification(p, params),
      [A2A_STREAM_METHOD.STATUS_UPDATE]: (p, params) =>
        this._handleTaskStatusNotification(p, params),
      [A2A_STREAM_METHOD.ARTIFACT_UPDATE]: () => {},
      "message/send": (p, params: any) => {
        if (params?.message?.parts && Array.isArray(params.message.parts)) {
          this._processInboundA2AEnvelope(
            p,
            params.message.parts,
            undefined,
            undefined,
            params.message.metadata,
          ).catch((err) =>
            console.error(
              "PeerJsChannel: failed to process inbound A2A envelope",
              err,
            ),
          );
        }
      },
    };

    notificationHandlers[method]?.(remotePeerId, msg.params);
  }

  /**
   * Handle A2A SendMessage request — route through task manager.
   */
  private _handleA2ASendMessage(
    remotePeerId: string,
    request: A2AJsonRpcRequest,
  ): void {
    const params = request.params as SendMessageRequest | undefined;
    if (!params?.message) {
      this._sendJsonRpcError(remotePeerId, request.id, {
        code: A2A_ERROR_CODE.INVALID_PARAMS,
        message: "Missing message in SendMessage params",
      });

      return;
    }

    // Get or create task manager for this peer
    let taskManager = this._taskManagers.get(remotePeerId);
    if (!taskManager) {
      taskManager = new PeerTaskManager();
      this._taskManagers.set(remotePeerId, taskManager);

      // Wire up task events to emit over the DataChannel
      taskManager.on((event) => {
        this._forwardTaskEvent(remotePeerId, event);
      });
    }

    // Process through task manager
    const response = taskManager.handleSendMessage(params);

    // Send JSON-RPC response with task state
    const conn = this.connections.get(remotePeerId);
    if (conn) {
      const rpcResponse: A2AJsonRpcResponse = {
        jsonrpc: "2.0",
        id: request.id,
        result: response,
      };
      conn.send(rpcResponse);
    }

    // Also deliver the message content to the existing chat UI
    if (params.message.parts && Array.isArray(params.message.parts)) {
      this._processInboundA2AEnvelope(
        remotePeerId,
        params.message.parts,
        response.task?.id,
        response.task?.contextId,
        params.message.metadata,
      ).catch((err) =>
        console.error("PeerJsChannel: failed to process A2A SendMessage", err),
      );
    }
  }

  /**
   * Handle an inbound AG-UI event notification from a remote peer.
   */
  private _handleAGUIEventNotification(
    remotePeerId: string,
    params: unknown,
  ): void {
    if (!params || typeof params !== "object") {
      return;
    }

    const event = params as AGUIEvent;

    // Dispatch a DOM event so UI components can react
    window.dispatchEvent(
      new CustomEvent("shadow-claw-agui-event", {
        detail: { remotePeerId, event },
      }),
    );
  }

  /**
   * Handle GetAgentCard request — respond with our local card.
   */
  private _handleGetAgentCard(
    remotePeerId: string,
    request: A2AJsonRpcRequest,
  ): void {
    if (!this._localCard) {
      this._sendJsonRpcError(remotePeerId, request.id, {
        code: A2A_ERROR_CODE.INTERNAL_ERROR,
        message: "Agent card not available",
      });

      return;
    }

    const response = createGetAgentCardResponse(request.id, this._localCard);
    const conn = this.connections.get(remotePeerId);
    if (conn) {
      conn.send(response);
    }
  }

  private _handleInboundData(remotePeerId: string, data: unknown): void {
    if (data instanceof ArrayBuffer || data instanceof Uint8Array) {
      if (this._pendingInboundFile) {
        const canonicalName = this._pendingInboundFile.name;
        const bytes = new Uint8Array(data as ArrayBuffer);
        const targetGroupId =
          this._pendingInboundFile.targetGroupId || `peer:${remotePeerId}`;
        const savePromise = this._saveInboundFile(
          targetGroupId,
          canonicalName,
          bytes,
        );
        this._inboundSavePromises.set(canonicalName, savePromise);
        this._pendingInboundFile = null;
      }

      return;
    }

    if (!data || typeof data !== "object") {
      return;
    }

    const msg = data as Record<string, unknown>;

    if (msg.type === "__file_header") {
      const transferId = (msg.id as string) || (msg.name as string);
      const totalChunks = (msg.totalChunks as number) || 1;
      const existing = this._inboundTransfers.get(transferId);

      const isRoom =
        typeof msg.groupId === "string" && msg.groupId.startsWith("room:");
      const targetGroupId = isRoom
        ? (msg.groupId as string)
        : `peer:${remotePeerId}`;

      this._inboundTransfers.set(transferId, {
        transferId,
        name: msg.name as string,
        mimeType: (msg.mimeType as string) || "application/octet-stream",
        size: (msg.size as number) || 0,
        totalChunks,
        receivedChunks: existing?.receivedChunks || new Map(),
        receivedBytes: existing?.receivedBytes || 0,
        targetGroupId,
      });

      this._pendingInboundFile = {
        name: msg.name as string,
        mimeType: msg.mimeType as string,
        size: msg.size as number,
        targetGroupId,
      };

      updateTransferProgress({
        count: 0,
        total: totalChunks,
        direction: "receive",
      });

      return;
    }

    if (msg.type === "__file_chunk") {
      const transferId = (msg.id as string) || (msg.name as string);
      let transfer = this._inboundTransfers.get(transferId);
      if (!transfer) {
        const totalChunks = (msg.totalChunks as number) || 1;
        transfer = {
          transferId,
          name: msg.name as string,
          mimeType: "application/octet-stream",
          size: 0,
          totalChunks,
          receivedChunks: new Map(),
          receivedBytes: 0,
        };
        this._inboundTransfers.set(transferId, transfer);
      }

      const index = typeof msg.index === "number" ? msg.index : 0;
      const chunkData =
        msg.data instanceof ArrayBuffer
          ? new Uint8Array(msg.data)
          : msg.data instanceof Uint8Array
            ? msg.data
            : new Uint8Array((msg.data as any) || []);

      if (!transfer.receivedChunks.has(index)) {
        transfer.receivedChunks.set(index, chunkData);
        transfer.receivedBytes += chunkData.byteLength;
      }

      updateTransferProgress({
        count: transfer.receivedChunks.size,
        total: transfer.totalChunks,
        direction: "receive",
      });

      if (transfer.receivedChunks.size >= transfer.totalChunks) {
        const completeBytes = new Uint8Array(
          transfer.size || transfer.receivedBytes,
        );
        let offset = 0;
        for (let i = 0; i < transfer.totalChunks; i++) {
          const part = transfer.receivedChunks.get(i);
          if (part) {
            completeBytes.set(part, offset);
            offset += part.byteLength;
          }
        }

        const targetGroupId = transfer.targetGroupId || `peer:${remotePeerId}`;
        const savePromise = this._saveInboundFile(
          targetGroupId,
          transfer.name,
          completeBytes,
        );
        this._inboundSavePromises.set(transfer.name, savePromise);
        this._inboundTransfers.delete(transferId);
        this._pendingInboundFile = null;

        clearTransferProgressDelayed(1500);
      }

      return;
    }

    if (msg.type === "typing") {
      this.typingCallback?.(`peer:${remotePeerId}`, !!msg.typing);

      return;
    }

    // Support legacy { type: "chat", text }
    if (msg.type === "chat") {
      const text = typeof msg.text === "string" ? msg.text.trim() : "";
      if (text) {
        this.messageCallback?.({
          id: ulid(),
          groupId: `peer:${remotePeerId}`,
          sender: remotePeerId,
          senderPeerId: remotePeerId,
          content: text,
          timestamp: Date.now(),
          channel: "peerjs",
        });
      }

      return;
    }

    // A2A JSON-RPC 2.0 dispatch
    if (msg.jsonrpc === "2.0") {
      this._handleA2AJsonRpc(remotePeerId, msg as Record<string, unknown>);

      return;
    }

    // Control-plane command execution over WebRTC DataChannel
    if (msg.type === "command:execute") {
      const payload = (msg.payload || {}) as {
        commandId?: string;
        action?: string;
        args?: any;
      };
      const action = payload.action || "";
      const args = payload.args || {};
      const commandId = payload.commandId || "";

      import("../../core/utils/init-control-plane.js")
        .then(({ executeClientControlCommand }) =>
          executeClientControlCommand(action, args),
        )
        .then((result) => {
          const conn = this.connections.get(remotePeerId);
          if (conn) {
            const hasError = Boolean(result?.error);
            conn.send({
              id: ulid(),
              type: "command:result",
              payload: {
                commandId,
                action,
                success: !hasError,
                data: result,
                ...(hasError ? { error: result.error } : {}),
              },
            });
          }
        })
        .catch((err) => {
          const conn = this.connections.get(remotePeerId);
          if (conn) {
            conn.send({
              id: ulid(),
              type: "command:result",
              payload: {
                commandId,
                action,
                success: false,
                error: err?.message || String(err),
              },
            });
          }
        });

      return;
    }
  }

  private _handleMeshSignalRelay(viaPeerId: string, rawParams: unknown): void {
    if (!this._isTrustedPeer(viaPeerId)) {
      return;
    }
    if (!rawParams || typeof rawParams !== "object") {
      return;
    }
    const relay = rawParams as MeshSignalRelayPayload;
    if (
      typeof relay.relayId !== "string" ||
      !relay.relayId ||
      typeof relay.fromPeerId !== "string" ||
      !relay.fromPeerId ||
      typeof relay.targetPeerId !== "string" ||
      !relay.targetPeerId ||
      typeof relay.ttl !== "number"
    ) {
      return;
    }
    const clampedTtl = Math.min(3, Math.floor(relay.ttl));
    if (clampedTtl < 1) {
      return;
    }
    if (this._seenRelayIds.has(relay.relayId)) {
      return;
    }
    this._seenRelayIds.add(relay.relayId);
    if (this._seenRelayIds.size > 500) {
      const oldest = this._seenRelayIds.values().next().value;
      if (oldest) {
        this._seenRelayIds.delete(oldest);
      }
    }

    if (relay.targetPeerId === this.myPeerId) {
      this.onMeshSignalRelay?.(viaPeerId, { ...relay, ttl: clampedTtl });
      return;
    }

    if (clampedTtl > 1 && relay.targetPeerId !== viaPeerId) {
      if (!this._isTrustedPeer(relay.targetPeerId)) {
        return;
      }
      this.sendMeshSignalRelay(relay.targetPeerId, {
        ...relay,
        ttl: clampedTtl - 1,
      });
    }
  }

  private _isTrustedPeer(remotePeerId: string): boolean {
    if (this.trustedPeerIds.size === 0) {
      return true;
    }
    if (this.trustedPeerIds.has(remotePeerId)) {
      return true;
    }
    for (const trusted of this.trustedPeerIds) {
      const clean = trusted.trim();
      if (clean.endsWith("*") && remotePeerId.startsWith(clean.slice(0, -1))) {
        return true;
      }
      if (clean === "cli" && remotePeerId.startsWith("cli-")) {
        return true;
      }
    }
    return false;
  }

  addTrustedPeer(peerId: string): void {
    const clean = (peerId || "").trim();
    if (clean) {
      this.trustedPeerIds.add(clean);
    }
  }

  isPeerBlocked(peerId: string): boolean {
    return this._trustStore[peerId]?.level === "blocked";
  }

  private _handleIncomingConnection(conn: DataConnection): void {
    const remotePeerId = conn.peer;

    // Reject untrusted peers when a trusted list is configured, unless they
    // present a valid mutual-acceptance invite token in connection metadata.
    if (!this._isTrustedPeer(remotePeerId)) {
      const inviteToken = (conn as { metadata?: { inviteToken?: unknown } })
        ?.metadata?.inviteToken;
      const tokenStr = typeof inviteToken === "string" ? inviteToken : "";
      const redeemed = tokenStr
        ? this.inviteTokens.redeemToken(tokenStr, remotePeerId)
        : null;
      if (redeemed?.ok) {
        this.trustedPeerIds.add(remotePeerId);
        this.onPeerTrustedByToken?.(remotePeerId);
      } else {
        console.warn(
          `PeerJsChannel: rejecting connection from untrusted peer: ${remotePeerId}`,
        );
        try {
          conn.close();
        } catch {
          // ignore
        }

        return;
      }
    }

    // Attach chunk progress interceptor to track inbound file transfers
    this._attachChunkProgressTracker(conn);

    // Register the connection
    this.connections.set(remotePeerId, conn);
    this._updateConnectedPeersSignal();

    conn.on("open", () => {
      console.log(`PeerJsChannel: connection opened with ${remotePeerId}`);
      void this._startIdentityHandshake(remotePeerId, conn);
      this._exchangeAgentCards(remotePeerId, conn);
      if (!this._mandatoryIdentityBinding) {
        this._notifyPeerReady(remotePeerId);
      }
    });

    conn.on("data", (data: unknown) => {
      this._handleInboundData(remotePeerId, data);
    });

    conn.on("close", () => {
      console.log(`PeerJsChannel: connection closed with ${remotePeerId}`);
      this.connections.delete(remotePeerId);
      this.peerCards.delete(remotePeerId);
      this.peerCardsVersionSignal.set(this.peerCardsVersionSignal.get() + 1);
      this._taskManagers.delete(remotePeerId);
      this._verifiedFingerprints.delete(remotePeerId);
      this._pendingIdentityNonces.delete(remotePeerId);
      this._pendingPreAuthMessages.delete(remotePeerId);
      this._updateConnectedPeersSignal();
    });

    conn.on("error", (err: Error) => {
      console.error(
        `PeerJsChannel: connection error with ${remotePeerId}:`,
        err,
      );
      this.connections.delete(remotePeerId);
      this._updateConnectedPeersSignal();
      window.dispatchEvent(
        new CustomEvent("shadow-claw-peer-error", {
          detail: {
            remotePeerId,
            error: err.message,
          },
        }),
      );
    });

    conn.on("iceStateChanged", (state: string) => {
      if (
        state === "failed" ||
        state === "disconnected" ||
        state === "closed"
      ) {
        console.warn(
          `PeerJsChannel: ICE state changed to ${state} for ${remotePeerId}`,
        );
        this.connections.delete(remotePeerId);
        this._updateConnectedPeersSignal();
      }
    });
  }

  /**
   * Intercept incoming BinaryPack chunk handling on DataConnection to track
   * file reception progress without requiring a custom PeerJS fork.
   */
  private _attachChunkProgressTracker(conn: DataConnection): void {
    const connAny = conn as any;
    if (connAny._chunkProgressPatched) {
      return;
    }
    connAny._chunkProgressPatched = true;

    const self = this;
    const origHandleChunk = connAny._handleChunk;
    if (typeof origHandleChunk === "function") {
      connAny._handleChunk = function (data: any) {
        if (data && typeof data === "object" && "__peerData" in data) {
          // If an application-level multi-chunk file transfer is in progress, ignore
          // raw PeerJS binarypack frame chunks to prevent fighting/flickering.
          if (self._inboundTransfers.size === 0) {
            const id = data.__peerData;
            const currentCount = this._chunkedData?.[id]?.count ?? 0;
            const total = data.total;

            if (
              typeof globalThis.dispatchEvent === "function" &&
              typeof CustomEvent === "function"
            ) {
              globalThis.dispatchEvent(
                new CustomEvent("peerjs-dc-handle-chunk", {
                  detail: {
                    chunkInfo: {
                      count: currentCount,
                      total,
                    },
                  },
                }),
              );
            } else {
              const received = currentCount + 1;
              updateTransferProgress({
                count: received,
                total,
                direction: "receive",
              });

              if (received >= total) {
                clearTransferProgressDelayed(1500);
              }
            }
          }
        }

        return origHandleChunk.call(this, data);
      };
    }
  }

  /**
   * Handle an inbound task status update notification.
   */
  private _handleTaskStatusNotification(
    remotePeerId: string,
    params: unknown,
  ): void {
    if (!params || typeof params !== "object") {
      return;
    }

    const statusUpdate = params as TaskStatusUpdateEvent;

    // If the remote peer signaled a terminal state, notify the orchestrator
    // so it can suppress further auto-triggers for this conversation.
    if (
      statusUpdate.status?.state &&
      TERMINAL_STATES.has(statusUpdate.status.state as any)
    ) {
      const groupId = `peer:${remotePeerId}`;
      this._onTaskCompleteCallback?.(groupId);
    }

    window.dispatchEvent(
      new CustomEvent("shadow-claw-task-status", {
        detail: { remotePeerId, ...statusUpdate },
      }),
    );
  }

  // ---------------------------------------------------------------------------
  // Private helpers
  // ---------------------------------------------------------------------------

  private async _initPeer(): Promise<void> {
    const { Peer } = await import("peerjs");
    const opts: Record<string, unknown> = {};

    // Only override defaults when explicitly configured and not in public roaming fallback
    const usePublicFallback = this._usingPublicPeerJsFallback;
    const host = usePublicFallback
      ? PEERJS_DEFAULT_HOST
      : (this.serverConfig.host ?? PEERJS_DEFAULT_HOST);
    const port = usePublicFallback
      ? PEERJS_DEFAULT_PORT
      : (this.serverConfig.port ?? PEERJS_DEFAULT_PORT);
    const path = usePublicFallback
      ? PEERJS_DEFAULT_PATH
      : (this.serverConfig.path ?? PEERJS_DEFAULT_PATH);
    const secure = usePublicFallback
      ? PEERJS_DEFAULT_SECURE
      : (this.serverConfig.secure ?? PEERJS_DEFAULT_SECURE);

    opts.host = host;
    opts.port = port;
    opts.path = path;
    opts.secure = secure;
    opts.debug = 3; // Verbose PeerJS logging for connection diagnostics

    // ICE servers for WebRTC connectivity (multi-STUN defaults + custom STUN/TURN)
    const iceServers: RTCIceServer[] = buildResilientIceServers(
      this.serverConfig.iceServers ?? [],
    );
    opts.config = { iceServers };

    this.peer = new Peer(this.myPeerId, opts);

    this.peer.on("open", (id) => {
      console.log(
        `PeerJsChannel: connected to signaling server, peer ID: ${id}`,
      );
      // Reset backoff on successful connection
      this._reconnectAttempts = 0;
      this._customServerFailures = 0;
      this._refreshRendezvousStateSignal();
      // Re-dial known swarm peers after reconnect / network roaming
      for (const peerId of this._knownSwarmPeers) {
        if (
          peerId &&
          peerId !== this.myPeerId &&
          !this.connections.has(peerId)
        ) {
          try {
            this.connectPeer(peerId);
          } catch {
            // ignore best-effort dial errors
          }
        }
      }
    });

    this.peer.on("connection", (conn: DataConnection) => {
      this._handleIncomingConnection(conn);
    });

    this.peer.on("call", (call: MediaConnection) => {
      if (!this._isTrustedPeer(call.peer) || !this._incomingMediaCallHandler) {
        try {
          call.close();
        } catch {
          // ignore close errors
        }
        return;
      }
      this._incomingMediaCallHandler(call);
    });

    this.peer.on("error", (err: PeerError<string>) => {
      console.error(`PeerJsChannel: peer error [${err.type}]:`, err.message);

      if (err.type === "peer-unavailable" || err.type === "unavailable-id") {
        window.dispatchEvent(
          new CustomEvent("shadow-claw-peer-error", {
            detail: {
              error: err.message,
            },
          }),
        );
      }

      // Recoverable errors — don't stop the channel
      if (
        err.type === "peer-unavailable" ||
        err.type === "network" ||
        err.type === "disconnected" ||
        err.type === "server-error"
      ) {
        if (
          (err.type === "network" || err.type === "server-error") &&
          this.serverConfig.host &&
          !this._usingPublicPeerJsFallback
        ) {
          this._customServerFailures++;
          if (this._customServerFailures >= 2) {
            this._activatePublicPeerJsFallback();
          }
        }
        return;
      }

      // Non-recoverable
      if (err.type === "unavailable-id") {
        console.warn(
          "PeerJsChannel: peer ID is already in use. Stop the channel and reconfigure.",
        );
      }
    });

    this.peer.on("disconnected", () => {
      if (this.running) {
        this._scheduleReconnect();
      }
    });

    this.peer.on("close", () => {
      console.log("PeerJsChannel: peer closed");
    });
  }

  /**
   * Register a pending JSON-RPC request (with 10s timeout).
   */
  private _registerPendingRequest(
    requestId: string | number | null,
    callback: (response: A2AJsonRpcResponse) => void,
  ): void {
    const key = String(requestId ?? "");
    const timer = setTimeout(() => {
      this._pendingRequests.delete(key);
      console.warn(`PeerJsChannel: JSON-RPC request ${key} timed out (10s)`);
    }, 10_000);

    this._pendingRequests.set(key, {
      resolve: callback,
      timer,
    });
  }

  /**
   * Schedule a reconnection attempt with exponential backoff.
   * Delay doubles each attempt: 1s, 2s, 4s, 8s, ... up to 60s max.
   */
  private _scheduleReconnect(): void {
    if (this._reconnectTimer !== null) {
      return; // Already scheduled
    }

    if (this.serverConfig.host && !this._usingPublicPeerJsFallback) {
      this._customServerFailures++;
      if (this._customServerFailures >= 2) {
        this._activatePublicPeerJsFallback();
        return;
      }
    }

    const delay = Math.min(
      PeerJsChannel._RECONNECT_BASE_MS * Math.pow(2, this._reconnectAttempts),
      PeerJsChannel._RECONNECT_MAX_MS,
    );

    this._reconnectAttempts++;

    console.log(
      `PeerJsChannel: disconnected from signaling server, reconnecting in ${(delay / 1000).toFixed(1)}s (attempt ${this._reconnectAttempts})`,
    );

    this._reconnectTimer = setTimeout(() => {
      this._reconnectTimer = null;
      if (!this.running) {
        return;
      }

      try {
        (this.peer as any)?.reconnect?.();
      } catch {
        // If reconnect throws, schedule another attempt
        this._scheduleReconnect();
      }
    }, delay);
  }

  // ---------------------------------------------------------------------------
  // JSON-RPC Helpers
  // ---------------------------------------------------------------------------

  /**
   * Send a JSON-RPC error response to a remote peer.
   */
  private _sendJsonRpcError(
    remotePeerId: string,
    requestId: string | number | null,
    error: { code: number; message: string; data?: unknown[] },
  ): void {
    const conn = this.connections.get(remotePeerId);
    if (!conn) {
      return;
    }

    const response: A2AJsonRpcResponse = {
      jsonrpc: "2.0",
      id: requestId,
      error,
    };

    try {
      conn.send(response);
    } catch {
      // Ignore send errors for error responses
    }
  }

  /**
   * Pause execution if the underlying WebRTC DataChannel send buffer
   * exceeds the drain threshold, preventing buffer bloat during large transfers.
   */
  private async _waitForBufferDrain(
    conn: DataConnection,
    threshold: number = FILE_BUFFER_DRAIN_THRESHOLD,
  ): Promise<void> {
    const rawDc =
      ((conn as any).dataChannel as RTCDataChannel | undefined) ||
      ((conn as any)._dc as RTCDataChannel | undefined);
    if (!rawDc || typeof rawDc.bufferedAmount !== "number") {
      return;
    }
    if (rawDc.bufferedAmount <= threshold) {
      return;
    }

    await new Promise<void>((resolve) => {
      const poll = setInterval(() => {
        if (!rawDc || rawDc.bufferedAmount <= threshold) {
          clearInterval(poll);
          resolve();
        }
      }, 20);

      if (typeof rawDc.addEventListener === "function") {
        const onLow = () => {
          clearInterval(poll);
          rawDc.removeEventListener("bufferedamountlow", onLow);
          resolve();
        };
        try {
          rawDc.bufferedAmountLowThreshold = threshold;
          rawDc.addEventListener("bufferedamountlow", onLow, { once: true });
        } catch {
          // Fall back to polling if bufferedAmountLowThreshold throws
        }
      }
    });
  }

  /**
   * Persist complete received file bytes into group storage, handling
   * duplicate filename incrementing and path remapping.
   */
  private async _saveInboundFile(
    groupId: string,
    canonicalName: string,
    bytes: Uint8Array,
  ): Promise<void> {
    try {
      const db = await getDb();
      let finalName = canonicalName;
      let counter = 1;

      while (await groupFileExists(db, groupId, finalName)) {
        const lastDotIndex = canonicalName.lastIndexOf(".");
        const hasExt =
          lastDotIndex > 0 && lastDotIndex < canonicalName.length - 1;

        if (hasExt) {
          const base = canonicalName.substring(0, lastDotIndex);
          const ext = canonicalName.substring(lastDotIndex);
          finalName = `${base} (${counter})${ext}`;
        } else {
          finalName = `${canonicalName} (${counter})`;
        }

        counter++;
      }

      if (finalName !== canonicalName) {
        this._inboundRemap.set(canonicalName, finalName);
      }

      await writeGroupFileBytes(db, groupId, finalName, bytes);

      try {
        const { orchestratorStore } =
          await import("../../stores/orchestrator.js");
        if (orchestratorStore.activeGroupId === groupId) {
          await orchestratorStore.loadFiles(db);
        }
      } catch {
        // Safe to ignore in non-UI / headless contexts
      }
    } catch (err) {
      console.error("PeerJsChannel: failed to write inbound file bytes", err);
    }
  }

  private _activatePublicPeerJsFallback(): void {
    if (!this.running || this._usingPublicPeerJsFallback) {
      return;
    }
    this._usingPublicPeerJsFallback = true;
    this._reconnectAttempts = 0;
    if (this._reconnectTimer !== null) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }
    this._refreshRendezvousStateSignal();

    const oldPeer = this.peer as any;
    if (oldPeer) {
      try {
        oldPeer.destroy?.();
      } catch {
        // ignore
      }
      this.peer = null;
    }

    if (typeof window !== "undefined" && typeof CustomEvent === "function") {
      window.dispatchEvent(
        new CustomEvent("shadow-claw-peer-roaming", {
          detail: {
            reason: "custom-server-unreachable",
            previousHost: this.serverConfig.host,
            fallbackHost: PEERJS_DEFAULT_HOST,
          },
        }),
      );
    }

    void this._initPeer();
    if (
      this._multiRendezvousConfig.enabled &&
      this._activeRendezvousTopics.size > 0
    ) {
      for (const [topicId, secretK] of this._activeRendezvousTopics) {
        void this.startRendezvousRace(topicId, secretK);
      }
    }
  }

  private _refreshRendezvousStateSignal(): void {
    const resolved = this.getMultiRendezvousConfig();
    const mode: PeerJsRendezvousState["mode"] = resolved.enabled
      ? "multi-rendezvous"
      : this._usingPublicPeerJsFallback
        ? "public-fallback"
        : "peerjs-only";
    this.rendezvousStateSignal.set({
      active: resolved.enabled || this._usingPublicPeerJsFallback,
      mode,
      trackers: resolved.trackers.length,
      relays: resolved.relays.length,
      usingDefaults: resolved.usingDefaults,
      usingPublicPeerJsFallback: this._usingPublicPeerJsFallback,
    });
  }

  private async _stopRendezvousAdapters(): Promise<void> {
    const adapters = this._rendezvousAdapters;
    this._rendezvousAdapters = [];
    if (adapters.length === 0) {
      return;
    }
    await Promise.allSettled(adapters.map((a) => a.stop()));
  }

  private _handleNetworkChange(): void {
    if (!this.running) {
      return;
    }
    this._reconnectAttempts = 0;
    this.ensureConnected(true);
    if (
      this._multiRendezvousConfig.enabled &&
      this._activeRendezvousTopics.size > 0
    ) {
      for (const [topicId, secretK] of this._activeRendezvousTopics) {
        void this.startRendezvousRace(topicId, secretK);
      }
    }
  }

  private _attachNetworkListeners(): void {
    this._detachNetworkListeners();
    if (typeof window === "undefined") {
      return;
    }
    const onOnline = () => this._handleNetworkChange();
    window.addEventListener("online", onOnline);

    const conn = (navigator as any)?.connection;
    const hasConnEvents =
      conn &&
      typeof conn.addEventListener === "function" &&
      typeof conn.removeEventListener === "function";
    if (hasConnEvents) {
      conn.addEventListener("change", onOnline);
    }

    this._networkListenersCleanup = () => {
      window.removeEventListener("online", onOnline);
      if (hasConnEvents) {
        conn.removeEventListener("change", onOnline);
      }
    };
  }

  private _detachNetworkListeners(): void {
    if (this._networkListenersCleanup) {
      this._networkListenersCleanup();
      this._networkListenersCleanup = null;
    }
  }

  private _rejectIdentity(
    remotePeerId: string,
    reason: string,
    expectedFingerprint = "",
    actualFingerprint = "",
  ): void {
    const conn = this.connections.get(remotePeerId);
    this._verifiedFingerprints.delete(remotePeerId);
    this._pendingIdentityNonces.delete(remotePeerId);
    this._pendingPreAuthMessages.delete(remotePeerId);
    if (conn) {
      try {
        conn.close();
      } catch {
        // ignore close errors
      }
      this.connections.delete(remotePeerId);
      this._updateConnectedPeersSignal();
    }
    if (expectedFingerprint && actualFingerprint) {
      this._identityCallbacks.onIdentityMismatch?.({
        peerId: remotePeerId,
        expectedFingerprint,
        actualFingerprint,
      });
    }
    if (typeof window !== "undefined" && typeof CustomEvent === "function") {
      window.dispatchEvent(
        new CustomEvent("shadow-claw-peer-identity-error", {
          detail: {
            remotePeerId,
            reason,
            expectedFingerprint: expectedFingerprint || undefined,
            actualFingerprint: actualFingerprint || undefined,
          },
        }),
      );
    }
  }

  private async _startIdentityHandshake(
    remotePeerId: string,
    conn: DataConnection,
  ): Promise<void> {
    try {
      const identity = await this._getLocalIdentity();
      const nonce = ulid();
      this._pendingIdentityNonces.set(remotePeerId, nonce);
      const localKeyId = this._peerKeyIds.get(remotePeerId);
      const payload: PeerIdentityHelloPayload = {
        nonce,
        publicKey: identity.publicKey,
        alg: identity.alg,
        fingerprint: identity.fingerprint,
        ...(identity.pqPublicKey ? { pqPublicKey: identity.pqPublicKey } : {}),
        ...(localKeyId ? { keyId: localKeyId } : {}),
      };
      conn.send({
        jsonrpc: "2.0",
        method: PEER_IDENTITY_METHOD.HELLO,
        params: payload,
      });
    } catch {
      // Gracefully skip if WebCrypto identity generation is unavailable
    }
  }

  private async _handleIdentityHello(
    remotePeerId: string,
    params: PeerIdentityHelloPayload | undefined,
  ): Promise<void> {
    if (
      !params ||
      typeof params.nonce !== "string" ||
      !params.nonce ||
      typeof params.publicKey !== "string" ||
      typeof params.alg !== "string" ||
      typeof params.fingerprint !== "string"
    ) {
      this._rejectIdentity(remotePeerId, "invalid-hello");
      return;
    }

    const conn = this.connections.get(remotePeerId);
    if (!conn) {
      return;
    }

    try {
      const computedFp = await computeIdentityFingerprint(
        params.alg as any,
        params.publicKey,
        params.pqPublicKey,
      );
      if (computedFp !== params.fingerprint) {
        this._rejectIdentity(
          remotePeerId,
          "fingerprint-self-mismatch",
          computedFp,
          params.fingerprint,
        );
        return;
      }

      const expectedFp =
        this._pinnedFingerprints.get(remotePeerId) ??
        this._trustStore[remotePeerId]?.fingerprint;
      if (expectedFp && expectedFp !== computedFp) {
        this._rejectIdentity(
          remotePeerId,
          "fingerprint-mismatch",
          expectedFp,
          computedFp,
        );
        return;
      }
      if (this._trustStore[remotePeerId]?.level === "blocked") {
        this._rejectIdentity(remotePeerId, "peer-blocked");
        return;
      }

      if (!this._peerSessionKeys.has(remotePeerId) && params.keyId) {
        const pendingKey = this._pendingInviteSessionKeys.get(params.keyId);
        if (pendingKey) {
          this._peerSessionKeys.set(remotePeerId, pendingKey.key);
          this._peerKeyIds.set(remotePeerId, params.keyId);
        }
      }

      const identity = await this._getLocalIdentity();
      const localNonce =
        this._pendingIdentityNonces.get(remotePeerId) ?? ulid();
      const canonical = `shadowclaw-id-v1:${this.myPeerId}:${remotePeerId}:${params.nonce}:${localNonce}`;
      const sig = await signPeerEnvelope(
        identity,
        new TextEncoder().encode(canonical),
      );
      const sessionKey = this._peerSessionKeys.get(remotePeerId);
      const keyId = this._peerKeyIds.get(remotePeerId);
      const keyProof = sessionKey
        ? await computeRoomAdmissionProof(
            sessionKey,
            "peer-session",
            this.myPeerId,
            params.nonce,
          )
        : undefined;
      const verifyPayload: PeerIdentityVerifyPayload = {
        challengeNonce: params.nonce,
        localNonce,
        fromPeerId: this.myPeerId,
        toPeerId: remotePeerId,
        sig,
        ...(keyId ? { keyId } : {}),
        ...(keyProof ? { keyProof } : {}),
      };
      conn.send({
        jsonrpc: "2.0",
        method: PEER_IDENTITY_METHOD.VERIFY,
        params: verifyPayload,
      });
    } catch {
      this._rejectIdentity(remotePeerId, "hello-error");
    }
  }

  private async _handleIdentityVerify(
    remotePeerId: string,
    params: PeerIdentityVerifyPayload | undefined,
  ): Promise<void> {
    const expectedNonce = this._pendingIdentityNonces.get(remotePeerId);
    if (
      !params ||
      !expectedNonce ||
      params.challengeNonce !== expectedNonce ||
      params.fromPeerId !== remotePeerId ||
      params.toPeerId !== this.myPeerId ||
      !params.sig
    ) {
      this._rejectIdentity(remotePeerId, "invalid-verify");
      return;
    }

    const canonical = `shadowclaw-id-v1:${params.fromPeerId}:${params.toPeerId}:${params.challengeNonce}:${params.localNonce}`;
    let ok = false;
    try {
      ok = await verifyPeerEnvelope(
        params.sig,
        new TextEncoder().encode(canonical),
      );
    } catch {
      ok = false;
    }
    if (!ok) {
      this._rejectIdentity(remotePeerId, "invalid-signature");
      return;
    }

    const actualFp = params.sig.fingerprint;
    const expectedFp =
      this._pinnedFingerprints.get(remotePeerId) ??
      this._trustStore[remotePeerId]?.fingerprint;
    if (expectedFp && expectedFp !== actualFp) {
      this._rejectIdentity(
        remotePeerId,
        "fingerprint-mismatch",
        expectedFp,
        actualFp,
      );
      return;
    }
    if (this._trustStore[remotePeerId]?.level === "blocked") {
      this._rejectIdentity(remotePeerId, "peer-blocked");
      return;
    }

    if (!this._peerSessionKeys.has(remotePeerId) && params.keyId) {
      const pendingKey = this._pendingInviteSessionKeys.get(params.keyId);
      if (pendingKey) {
        this._peerSessionKeys.set(remotePeerId, pendingKey.key);
        this._peerKeyIds.set(remotePeerId, params.keyId);
      }
    }

    const sessionKey = this._peerSessionKeys.get(remotePeerId);
    if (sessionKey || this._requirePeerSessionKey) {
      const proofOk =
        sessionKey && typeof params.keyProof === "string"
          ? await verifyRoomAdmissionProof(
              sessionKey,
              "peer-session",
              remotePeerId,
              expectedNonce,
              params.keyProof,
            )
          : false;
      if (!proofOk) {
        this._rejectIdentity(remotePeerId, "invalid-session-key");
        return;
      }
    }

    this._verifiedFingerprints.set(remotePeerId, actualFp);
    this._pendingIdentityNonces.delete(remotePeerId);

    const existingLevel = this._trustStore[remotePeerId]?.level;
    const nextLevel =
      existingLevel === "pinned" || existingLevel === "verified"
        ? existingLevel
        : "tofu";
    this._trustStore = setPeerTrustLevel(
      this._trustStore,
      remotePeerId,
      nextLevel,
      actualFp,
    );
    this._identityCallbacks.onTrustStoreUpdated?.({ ...this._trustStore });

    // Flush any RPCs buffered while handshake completed
    const buffered = this._pendingPreAuthMessages.get(remotePeerId);
    this._pendingPreAuthMessages.delete(remotePeerId);
    if (buffered) {
      for (const msg of buffered) {
        this._handleA2AJsonRpc(remotePeerId, msg);
      }
    }
    this._notifyPeerReady(remotePeerId);
  }

  private _updateConnectedPeersSignal(): void {
    const ids = Array.from(this.connections.keys());
    for (const id of ids) {
      if (id && id !== this.myPeerId) {
        this._knownSwarmPeers.add(id);
      }
    }
    this.connectedPeersSignal.set(ids);
  }

  /**
   * Waits up to 5s for a DataConnection to open. Resolves immediately if
   * already open. Rejects if the connection errors or the timeout fires
   * without the connection opening.
   */
  private _waitForOpen(conn: DataConnection): Promise<void> {
    if ((conn as any).open) {
      return Promise.resolve();
    }

    return new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        reject(new Error("Connection open timeout (5s)"));
      }, 5000);

      const openHandler = () => {
        clearTimeout(timeout);
        resolve();
      };

      const errorHandler = (err: Error) => {
        clearTimeout(timeout);
        reject(err);
      };

      conn.on("open", openHandler);
      conn.on("error", errorHandler);
    });
  }

  private async _processInboundA2AEnvelope(
    remotePeerId: string,
    parts: any[],
    taskId?: string,
    contextId?: string,
    messageMetadata?: Record<string, unknown>,
  ): Promise<void> {
    const groupId = `peer:${remotePeerId}`;

    let text = "";
    const inboundAttachments: MessageAttachment[] = [];
    const a2uiEnvelopes: A2UIAnyAgentMessage[] = [];
    let a2uiAction: A2UIAction | undefined;
    const rendererDataModel = messageMetadata?.["a2uiRendererDataModel"] as
      A2UIRendererDataModel | undefined;

    // The sender has already transmitted the raw binary buffers sequentially and
    // saved them into OPFS in `_handleInboundData`. Here we just compile the metadata
    // for the chat UI.
    for (const part of parts) {
      if (part.kind === "text" && typeof part.text === "string") {
        text += part.text;
      } else if (part.kind === "file") {
        let rawPath = part.name || "attachment";

        const pendingSave = this._inboundSavePromises.get(rawPath);
        if (pendingSave) {
          try {
            await pendingSave;
          } catch {
            // Error logged in _saveInboundFile
          } finally {
            this._inboundSavePromises.delete(rawPath);
          }
        }

        if (this._inboundRemap.has(rawPath)) {
          const remappedName = this._inboundRemap.get(rawPath)!;

          // Rewrite the text to use the remapped name
          const escapedOld = rawPath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
          text = text.replace(
            new RegExp(`(!?\\[.*?\\])\\(${escapedOld}\\)`, "g"),
            `$1(${remappedName})`,
          );

          this._inboundRemap.delete(rawPath);
          rawPath = remappedName;
        }

        const fileName = rawPath.split("/").pop() || "attachment";

        inboundAttachments.push({
          fileName,
          mimeType: part.mimeType,
          path: rawPath,
          size: part.size || 0,
        });
      } else if (part.kind === "a2ui" && part.envelope) {
        a2uiEnvelopes.push(part.envelope as A2UIAnyAgentMessage);
      } else if (part.kind === "a2ui-action" && part.action) {
        a2uiAction = part.action as A2UIAction;
      } else if (
        (part.kind === "data" || (!part.kind && "data" in part)) &&
        (part.metadata?.mimeType === A2UI_MIME_TYPE ||
          part.mediaType === A2UI_MIME_TYPE) &&
        Array.isArray(part.data)
      ) {
        for (const item of part.data) {
          const agentDec = decodeAgentToRendererMessage(item);
          if (agentDec) {
            a2uiEnvelopes.push(agentDec.message);
            continue;
          }
          const rendDec = decodeRendererToAgentMessage(item);
          if (rendDec && "action" in rendDec.message) {
            const act = rendDec.message.action;
            const dm =
              rendererDataModel?.surfaces?.[act.surfaceId] ??
              rendDec.dataModel ??
              {};
            a2uiAction = {
              type: "a2ui-action",
              surfaceId: act.surfaceId,
              actionId: act.name,
              dataModel: dm,
              sourceComponentId: act.sourceComponentId,
              timestamp: act.timestamp,
              context: act.context,
              ...(act.userMessage ? { userMessage: act.userMessage } : {}),
            };
          }
        }
      }
    }

    text = text.trim();

    // Only suppress the callback if there is truly nothing to deliver.
    if (
      !text &&
      inboundAttachments.length === 0 &&
      a2uiEnvelopes.length === 0 &&
      !a2uiAction
    ) {
      return;
    }

    this.messageCallback?.({
      id: ulid(),
      groupId,
      sender: remotePeerId,
      senderPeerId: remotePeerId,
      content: text,
      timestamp: Date.now(),
      channel: "peerjs",
      attachments:
        inboundAttachments.length > 0 ? inboundAttachments : undefined,
      a2uiEnvelopes: a2uiEnvelopes.length > 0 ? a2uiEnvelopes : undefined,
      a2uiAction,
      taskId,
      contextId,
    });
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function extractMarkdownAttachments(text: string): {
  remainingText: string;
  attachments: { alt: string; path: string }[];
} {
  const attachments: { alt: string; path: string }[] = [];
  const regex = /!?\[([^\]]*)\]\(([^)]+)\)/g;

  let match;
  let remainingText = text;

  // Find all matches
  while ((match = regex.exec(text)) !== null) {
    const alt = match[1];
    const path = (match[2] || "").trim();

    const normalizedPath = normalizeAttachmentPath(path);

    if (normalizedPath) {
      attachments.push({ alt, path: normalizedPath });
    }
  }

  return { remainingText, attachments };
}

function normalizeAttachmentPath(path: string): string | null {
  if (!path) {
    return null;
  }

  const trimmed = path.trim();

  // Ignore URI schemes (https:, data:, mailto:, etc.) and protocol-relative URLs.
  if (/^[a-zA-Z][a-zA-Z\d+.-]*:/.test(trimmed) || trimmed.startsWith("//")) {
    return null;
  }

  const normalized = trimmed
    .replace(/\\/g, "/")
    .replace(/^\/+/, "")
    .replace(/^\.\//, "");

  if (!normalized) {
    return null;
  }

  const segments = normalized.split("/").filter(Boolean);
  if (segments.some((seg) => seg === "..")) {
    return null;
  }

  return segments.join("/");
}
