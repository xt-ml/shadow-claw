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

import type { DataConnection, Peer, PeerError } from "peerjs";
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
  Role,
  TERMINAL_STATES,
  isJsonRpcRequest,
  isJsonRpcResponse,
} from "./peer-protocol.js";

import { PeerTaskManager } from "./peer-task-manager.js";

import type {
  A2AJsonRpcNotification,
  A2AJsonRpcRequest,
  A2AJsonRpcResponse,
  AGUIEvent,
  AgentCard,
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

export interface PeerJsServerConfig {
  host?: string;
  port?: number;
  path?: string;
  secure?: boolean;
  iceServers?: RTCIceServer[];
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

  /** Handler for inbound multi-party room notifications (`room/*`). */
  private _roomNotificationHandler:
    ((fromPeerId: string, method: string, params: unknown) => void) | null =
    null;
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
  }

  /** Best-effort: ensure an outbound connection to the peer is opened. */
  connectPeer(peerId: string): void {
    this._getOrOpenConnection(peerId);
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
    this._initPeer();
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
    if (this._reconnectTimer !== null) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }

    this._reconnectAttempts = 0;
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
    this._pendingRequests.forEach(({ timer }) => clearTimeout(timer));
    this._pendingRequests.clear();
    this._updateConnectedPeersSignal();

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

      conn.send(envelope);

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
      conn.send(a2uiEnvelopeObj);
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
   * Returns an existing open DataConnection for the given remote peer ID,
   * or initiates a new outbound connection.
   */
  private _getOrOpenConnection(remotePeerId: string): DataConnection | null {
    const existing = this.connections.get(remotePeerId);
    if (existing) {
      return existing;
    }

    if (!this.peer) {
      return null;
    }

    try {
      const conn = this.peer.connect(remotePeerId, {
        reliable: true,
        serialization: "binary",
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

    // Multi-party room notifications (`room/*`) — forward to the RoomManager.
    if (method.startsWith("room/")) {
      this._roomNotificationHandler?.(remotePeerId, method, msg.params);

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

  private _handleIncomingConnection(conn: DataConnection): void {
    const remotePeerId = conn.peer;

    // Reject untrusted peers when a trusted list is configured
    if (!this._isTrustedPeer(remotePeerId)) {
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

    // Attach chunk progress interceptor to track inbound file transfers
    this._attachChunkProgressTracker(conn);

    // Register the connection
    this.connections.set(remotePeerId, conn);
    this._updateConnectedPeersSignal();

    conn.on("open", () => {
      console.log(`PeerJsChannel: connection opened with ${remotePeerId}`);
      this._exchangeAgentCards(remotePeerId, conn);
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

    // Only override defaults when explicitly configured
    const host = this.serverConfig.host ?? PEERJS_DEFAULT_HOST;
    const port = this.serverConfig.port ?? PEERJS_DEFAULT_PORT;
    const path = this.serverConfig.path ?? PEERJS_DEFAULT_PATH;
    const secure = this.serverConfig.secure ?? PEERJS_DEFAULT_SECURE;

    opts.host = host;
    opts.port = port;
    opts.path = path;
    opts.secure = secure;
    opts.debug = 3; // Verbose PeerJS logging for connection diagnostics

    // ICE servers for WebRTC connectivity (STUN for NAT traversal)
    const iceServers: RTCIceServer[] = this.serverConfig.iceServers ?? [
      { urls: "stun:stun.l.google.com:19302" },
      { urls: "stun:stun1.l.google.com:19302" },
    ];
    opts.config = { iceServers };

    this.peer = new Peer(this.myPeerId, opts);

    this.peer.on("open", (id) => {
      console.log(
        `PeerJsChannel: connected to signaling server, peer ID: ${id}`,
      );
      // Reset backoff on successful connection
      this._reconnectAttempts = 0;
    });

    this.peer.on("connection", (conn: DataConnection) => {
      this._handleIncomingConnection(conn);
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
        err.type === "disconnected"
      ) {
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

  private _updateConnectedPeersSignal(): void {
    this.connectedPeersSignal.set(Array.from(this.connections.keys()));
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
