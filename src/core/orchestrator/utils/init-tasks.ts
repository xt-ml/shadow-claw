import {
  ASSISTANT_NAME,
  CONFIG_KEYS,
  DEFAULT_GROUP_ID,
  DEFAULT_MAX_ITERATIONS,
  DEFAULT_PROMPT_API_FALLBACK_MODEL,
  DEFAULT_VM_BOOT_MODE,
  buildTriggerPattern,
  getModelMaxTokens,
  getProvider,
} from "../../../config/config.js";

import { getConfig } from "../../../db/get-config.js";
import {
  deleteRoom,
  getRoomMetadata,
  roomIdFromGroupId,
  upsertRoom,
} from "../../../db/rooms.js";
import {
  deleteSharedFolder,
  getSharedFolders,
  upsertSharedFolder,
} from "../../../db/shared-folders.js";
import { setConfig } from "../../../db/set-config.js";

import { createModuleWorker } from "../../../utils/runtime-assets.js";
import { orchestratorStore } from "../../../stores/orchestrator.js";
import { getGroupDir } from "../../../storage/get-group-dir.js";
import {
  FolderSyncManager,
  createDirectoryHandleStorageAdapter,
  type FolderStorageAdapter,
  type FolderSyncTransport,
} from "../../../subsystems/channels/folder-sync.js";
import { RoomManager } from "../../../subsystems/channels/room-manager.js";
import { modelRegistry } from "../../../subsystems/providers/model-registry.js";
import { isPromptApiSupported } from "../../../subsystems/providers/utils/is-prompt-api-supported.js";
import { fetchTokenizerConfig } from "../../../subsystems/providers/utils/chat-template.js";
import { TaskScheduler } from "../../../subsystems/tools/task-scheduler.js";
import { STATIC_ROUTING_SCRIPT_ID } from "../../../storage/static-routing.js";
import { loadChannelConfigurations } from "./load-channel-configurations.js";
import { applyAllChannelRunningStates } from "./operations/channel.js";

import {
  applyLlamafileHeaders,
  applyMeshLlmHeaders,
  getApiKeyForHeaders,
  getProviderRuntimeHeaders,
} from "./operations/provider.js";

import { handleRoomInvite } from "./operations/room.js";

import {
  runTaskAsScheduled,
  shouldDeferTaskToServer,
} from "./operations/task.js";

import { parseDirectToolCommandPolicy } from "./parse-direct-tool-command-policy.js";
import { setupPushTaskListener } from "./setup-push-task-listener.js";
import { syncProxyConfigToServiceWorker } from "./sync-proxy-config-to-service-worker.js";

import type { ShadowClawDatabase } from "../../../db/db.js";
import type { RoomTransport } from "../../../subsystems/channels/room-manager.js";

import type {
  InboundMessage,
  RoomMember,
} from "../../../subsystems/channels/types.js";

import type { Orchestrator } from "../orchestrator.js";

export function createRoomManager(orchestrator: Orchestrator): RoomManager {
  const transport: RoomTransport = {
    get myPeerId() {
      return orchestrator.peerjs.myPeerId || orchestrator.peerjsMyPeerId;
    },
    sendToPeer: (peerId, note) =>
      orchestrator.peerjs.sendRoomNotification(peerId, note),
    isConnected: (peerId) => orchestrator.peerjs.isPeerConnected(peerId),
    connectToPeer: (peerId) => orchestrator.peerjs.connectPeer(peerId),
  };

  return new RoomManager({
    transport,
    getLocalMember: (): RoomMember => ({
      peerId: orchestrator.peerjs.myPeerId || orchestrator.peerjsMyPeerId,
      alias:
        orchestrator.peerjsMyAlias ||
        orchestrator.peerjs.myPeerId ||
        orchestrator.peerjsMyPeerId ||
        orchestrator.assistantName,
      kind: "agent",
      agentName: orchestrator.assistantName,
    }),
    onMessage: (msg) => orchestrator.roomChannel.deliverInbound(msg),
    onInvite: (invite) => handleRoomInvite(orchestrator, invite),
    persistRoom: (room) => {
      if (orchestrator.db) {
        upsertRoom(orchestrator.db, room).catch((err) =>
          console.error("Failed to persist room:", err),
        );
      }
    },
    removeRoom: (roomId) => {
      if (orchestrator.db) {
        deleteRoom(orchestrator.db, roomId).catch((err) =>
          console.error("Failed to delete room:", err),
        );
      }
    },
  });
}

function dispatchSharedFoldersChanged(detail: Record<string, unknown>): void {
  if (typeof document !== "undefined") {
    document.dispatchEvent(
      new CustomEvent("shadow-claw-shared-folders-changed", {
        detail,
        bubbles: true,
        composed: true,
      }),
    );
  }
}

export function createFolderSyncManager(
  orchestrator: Orchestrator,
): FolderSyncManager {
  let manager!: FolderSyncManager;

  const transport: FolderSyncTransport = {
    get myPeerId() {
      return orchestrator.peerjs.myPeerId || orchestrator.peerjsMyPeerId;
    },
    sendFolderMessage: (peerId, method, params) => {
      const sent =
        orchestrator.peerjs.sendFolderNotification?.(peerId, method, params) ??
        false;
      if (!sent && peerId) {
        orchestrator.peerjs.connectPeer?.(peerId);
      }
      return sent;
    },
    broadcastToScope: (scope, method, params) => {
      if (scope.startsWith("peer:")) {
        return transport.sendFolderMessage(scope.slice(5), method, params);
      }
      if (scope.startsWith("room:")) {
        return Boolean(
          orchestrator.roomManager.broadcastFolder(
            roomIdFromGroupId(scope),
            method,
            params,
          ),
        );
      }
      const folderId =
        params && typeof params === "object"
          ? (params as { folderId?: string }).folderId
          : undefined;
      const folder = folderId ? manager?.getFolder(folderId) : null;
      if (!folder || folder.peers.length === 0) {
        return false;
      }
      let anySent = false;
      for (const peer of folder.peers) {
        if (transport.sendFolderMessage(peer.peerId, method, params)) {
          anySent = true;
        }
      }
      return anySent;
    },
  };

  const getAdapter = async (
    storageGroupId?: string,
  ): Promise<FolderStorageAdapter> => {
    if (!orchestrator.db) {
      throw new Error("Database not initialized");
    }
    const groupDir = await getGroupDir(
      orchestrator.db,
      storageGroupId || DEFAULT_GROUP_ID,
    );
    return createDirectoryHandleStorageAdapter(groupDir);
  };

  const storage: FolderStorageAdapter = {
    listFiles: async (localPath, storageGroupId) => {
      const adapter = await getAdapter(storageGroupId);
      return adapter.listFiles(localPath, storageGroupId);
    },
    readFile: async (localPath, relativePath, storageGroupId) => {
      const adapter = await getAdapter(storageGroupId);
      return adapter.readFile(localPath, relativePath, storageGroupId);
    },
    writeFile: async (localPath, relativePath, bytes, storageGroupId) => {
      const adapter = await getAdapter(storageGroupId);
      await adapter.writeFile(localPath, relativePath, bytes, storageGroupId);
    },
    deleteFile: async (localPath, relativePath, storageGroupId) => {
      const adapter = await getAdapter(storageGroupId);
      await adapter.deleteFile(localPath, relativePath, storageGroupId);
    },
  };

  manager = new FolderSyncManager({
    transport,
    storage,
    persistFolder: (folder) => {
      if (orchestrator.db) {
        void upsertSharedFolder(orchestrator.db, folder)
          .then(() =>
            dispatchSharedFoldersChanged({ folderId: folder.folderId }),
          )
          .catch((err) =>
            console.error("Failed to persist shared folder:", err),
          );
      }
    },
    deleteFolder: (folderId) => {
      if (orchestrator.db) {
        void deleteSharedFolder(orchestrator.db, folderId)
          .then(() => dispatchSharedFoldersChanged({ folderId, removed: true }))
          .catch((err) =>
            console.error("Failed to delete shared folder:", err),
          );
      }
    },
    onFilesChanged: (folder) => {
      if (orchestrator.db) {
        void orchestratorStore.loadFiles?.(orchestrator.db);
      }
      dispatchSharedFoldersChanged({ folderId: folder.folderId });
    },
  });

  return manager;
}

export async function initChannelsAndRooms(
  orchestrator: Orchestrator,
  db: ShadowClawDatabase,
): Promise<void> {
  const { enqueue } = await import("./enqueue.js");

  orchestrator.initializeChannelRegistry();

  orchestrator.channelRegistry.onMessage((msg: InboundMessage) => {
    enqueue(orchestrator, db, msg).catch((error) => {
      console.error("Failed to enqueue inbound message:", error);
    });
  });

  orchestrator.channelRegistry.onTyping((groupId: string, typing: boolean) => {
    orchestrator.events.emit("typing", { groupId, typing });
    // Update remote agent typing status for peer channels
    if (groupId.startsWith("peer:")) {
      orchestratorStore.setRemoteAgentTyping(groupId, typing);
    }
  });

  // A2A task completion: when a remote peer sends a terminal status update,
  // suppress further auto-triggers for that conversation.
  orchestrator.peerjs.onTaskComplete((groupId: string) => {
    orchestrator.peerCompletedContexts.add(groupId);
  });

  await loadChannelConfigurations(orchestrator, db);
  applyAllChannelRunningStates(orchestrator);

  // Restore persisted multi-party rooms
  try {
    const rooms = await getRoomMetadata(db);
    orchestrator.roomManager.loadRooms(rooms);
  } catch (err) {
    console.error("Failed to load rooms:", err);
  }

  // Restore persisted shared synced folders
  try {
    const folders = await getSharedFolders(db);
    orchestrator.folderSync?.loadFolders?.(folders);

    const hasAllowlist =
      Array.isArray(orchestrator.peerjsTrustedPeerIds) &&
      orchestrator.peerjsTrustedPeerIds.length > 0;
    const trustedSet = new Set(orchestrator.peerjsTrustedPeerIds ?? []);
    let trustedAdded = false;
    const peersToConnect = new Set<string>();

    for (const folder of folders) {
      const folderPeerIds = new Set<string>();
      for (const peer of folder.peers ?? []) {
        const id = (peer?.peerId || "").trim();
        if (id) {
          folderPeerIds.add(id);
        }
      }
      if (folder.scope?.startsWith("peer:")) {
        const scopePeer = folder.scope.slice(5).trim();
        if (scopePeer) {
          folderPeerIds.add(scopePeer);
        }
      }

      for (const peerId of folderPeerIds) {
        if (!peerId || peerId === orchestrator.peerjsMyPeerId) {
          continue;
        }
        if (orchestrator.peerjs.isPeerBlocked?.(peerId)) {
          continue;
        }
        if (hasAllowlist && !trustedSet.has(peerId)) {
          trustedSet.add(peerId);
          orchestrator.peerjsTrustedPeerIds = [
            ...orchestrator.peerjsTrustedPeerIds,
            peerId,
          ];
          orchestrator.peerjs.addTrustedPeer?.(peerId);
          trustedAdded = true;
        }
        if (folder.connected) {
          peersToConnect.add(peerId);
        }
      }
    }

    if (trustedAdded) {
      void setConfig(
        db,
        CONFIG_KEYS.PEERJS_TRUSTED_PEER_IDS,
        JSON.stringify(orchestrator.peerjsTrustedPeerIds),
      ).catch(() => {});
    }
    for (const peerId of peersToConnect) {
      orchestrator.peerjs.connectPeer?.(peerId);
    }
  } catch (err) {
    console.error("Failed to load shared folders:", err);
  }
}

export async function initCoreConfig(
  orchestrator: Orchestrator,
  db: ShadowClawDatabase,
): Promise<void> {
  orchestrator.assistantName =
    (await getConfig(db, CONFIG_KEYS.ASSISTANT_NAME)) || ASSISTANT_NAME;

  orchestrator.triggerPattern = buildTriggerPattern(orchestrator.assistantName);
}

export async function initFeatureFlagsAndLimits(
  orchestrator: Orchestrator,
  db: ShadowClawDatabase,
): Promise<void> {
  const storedVMBootMode = await getConfig(db, CONFIG_KEYS.VM_BOOT_MODE);
  orchestrator.vmBootMode =
    storedVMBootMode === "disabled" ||
    storedVMBootMode === "auto" ||
    storedVMBootMode === "9p" ||
    storedVMBootMode === "ext2"
      ? (storedVMBootMode as any)
      : DEFAULT_VM_BOOT_MODE;

  const storedVMEngine = await getConfig(db, CONFIG_KEYS.VM_ENGINE);
  orchestrator.vmEngine = storedVMEngine === "v86" ? "v86" : "unkernel";

  const storedStreaming = await getConfig(db, CONFIG_KEYS.STREAMING_ENABLED);
  orchestrator.streamingEnabled = storedStreaming !== "false";

  const storedBashFullInternetAccess = await getConfig(
    db,
    CONFIG_KEYS.VM_BASH_FULL_INTERNET_ACCESS,
  );

  orchestrator.vmBashFullInternetAccess =
    storedBashFullInternetAccess === "true";

  const storedCompression = await getConfig(
    db,
    CONFIG_KEYS.CONTEXT_COMPRESSION_ENABLED,
  );

  orchestrator.contextCompressionEnabled = storedCompression === "true";

  const storedReasoningEffort = await getConfig(
    db,
    CONFIG_KEYS.REASONING_EFFORT,
  );
  orchestrator.reasoningEffort = storedReasoningEffort
    ? storedReasoningEffort.trim().toLowerCase()
    : "none";

  const storedDirectToolPolicy = await getConfig(
    db,
    CONFIG_KEYS.DIRECT_TOOL_COMMAND_POLICY,
  );

  orchestrator.directToolCommandPolicy = parseDirectToolCommandPolicy(
    storedDirectToolPolicy,
  );

  const storedUseProxy = await getConfig(db, CONFIG_KEYS.USE_PROXY);
  orchestrator.useProxy = storedUseProxy === "true";

  orchestrator.proxyUrl =
    (await getConfig(db, CONFIG_KEYS.PROXY_URL)) || "/proxy";
  orchestrator.gitProxyUrl =
    (await getConfig(db, CONFIG_KEYS.GIT_PROXY_URL)) || "/git-proxy";
  const storedTaskServerEnabled = await getConfig(
    db,
    CONFIG_KEYS.TASK_SERVER_ENABLED,
  );
  orchestrator.taskServerEnabled = storedTaskServerEnabled === "true";

  orchestrator.taskServerUrl =
    (await getConfig(db, CONFIG_KEYS.TASK_SERVER_URL)) ||
    (await import("../../../config/config.js")).DEFAULT_TASK_SERVER_URL;
}

export async function initLlamafileAndMesh(
  orchestrator: Orchestrator,
  db: ShadowClawDatabase,
): Promise<void> {
  const storedLlamafileMode = await getConfig(db, CONFIG_KEYS.LLAMAFILE_MODE);
  if (storedLlamafileMode === "cli" || storedLlamafileMode === "server") {
    orchestrator.llamafileMode = storedLlamafileMode;
  } else {
    await setConfig(db, CONFIG_KEYS.LLAMAFILE_MODE, orchestrator.llamafileMode);
  }

  const storedLlamafileHost = await getConfig(db, CONFIG_KEYS.LLAMAFILE_HOST);
  if (storedLlamafileHost) {
    orchestrator.llamafileHost = storedLlamafileHost;
  }

  const storedLlamafilePort = await getConfig(db, CONFIG_KEYS.LLAMAFILE_PORT);
  if (storedLlamafilePort) {
    const parsedPort = parseInt(storedLlamafilePort, 10);
    if (Number.isFinite(parsedPort) && parsedPort >= 1 && parsedPort <= 65535) {
      orchestrator.llamafilePort = parsedPort;
    }
  }

  const storedLlamafileOffline = await getConfig(
    db,
    CONFIG_KEYS.LLAMAFILE_OFFLINE,
  );

  if (storedLlamafileOffline === "false") {
    orchestrator.llamafileOffline = false;
  }

  applyLlamafileHeaders(orchestrator);

  const storedmeshLlmHost = await getConfig(db, CONFIG_KEYS.MESH_LLM_HOST);
  if (storedmeshLlmHost) {
    orchestrator.meshLlmHost = storedmeshLlmHost;
  }

  applyMeshLlmHeaders(orchestrator);
}

export async function initProviderAndModel(
  orchestrator: Orchestrator,
  db: ShadowClawDatabase,
): Promise<void> {
  // Parallelize all independent IDB reads in this function.
  const [
    storedProvider,
    bedrockRegion,
    bedrockProfile,
    bedrockAuthMode,
    storedModel,
    storedMaxTokens,
    storedMaxIterations,
    storedRateLimitCallsPerMinute,
    storedRateLimitAutoAdapt,
  ] = await Promise.all([
    getConfig(db, CONFIG_KEYS.PROVIDER),
    getConfig(db, CONFIG_KEYS.BEDROCK_REGION_FALLBACK),
    getConfig(db, CONFIG_KEYS.BEDROCK_PROFILE_FALLBACK),
    getConfig(db, CONFIG_KEYS.BEDROCK_AUTH_MODE),
    getConfig(db, CONFIG_KEYS.MODEL),
    getConfig(db, CONFIG_KEYS.MAX_TOKENS),
    getConfig(db, CONFIG_KEYS.MAX_ITERATIONS),
    getConfig(db, CONFIG_KEYS.RATE_LIMIT_CALLS_PER_MINUTE),
    getConfig(db, CONFIG_KEYS.RATE_LIMIT_AUTO_ADAPT),
  ]);

  const effectiveProvider = storedProvider || orchestrator.provider;
  const matchedProvider = effectiveProvider
    ? getProvider(effectiveProvider)
    : undefined;
  if (matchedProvider) {
    orchestrator.provider = effectiveProvider;
    orchestrator.providerConfig = matchedProvider;
  }

  // Load API key — must happen after provider is set.
  await orchestrator.loadApiKeyForProvider(db, orchestrator.provider);

  orchestrator.bedrockRegionFallback = (bedrockRegion || "").trim();
  orchestrator.bedrockProfileFallback = (bedrockProfile || "").trim();
  orchestrator.bedrockAuthMode = (bedrockAuthMode || "provider_chain").trim();

  // Fetch model info in the background. While primarily used to populate
  // the model picker in Settings, it is also required to dynamically resolve
  // optimal max_tokens limits for scheduled jobs and background tasks.
  // We defer it until the browser is idle to ensure it doesn't block first paint.
  // In static site publication mode or for local in-browser models (transformers_js),
  // model catalogs are static and background network fetches are skipped entirely.
  const isStaticSite =
    typeof document !== "undefined" &&
    Boolean(document.getElementById(STATIC_ROUTING_SCRIPT_ID));
  const isTransformersJs =
    orchestrator.providerConfig?.format === "transformers_js";
  const hasModelsUrl = Boolean(orchestrator.providerConfig?.modelsUrl);

  const scheduleFetch = () => {
    if (isStaticSite || isTransformersJs || !hasModelsUrl) {
      return;
    }

    const doFetch = () => {
      void getApiKeyForHeaders(orchestrator).then((apiKey) =>
        modelRegistry.fetchModelInfo(
          orchestrator.providerConfig,
          apiKey || undefined,
          getProviderRuntimeHeaders(orchestrator, orchestrator.provider),
        ),
      );
    };

    if (typeof (globalThis as any).requestIdleCallback === "function") {
      (globalThis as any).requestIdleCallback(doFetch, { timeout: 5000 });
    } else {
      setTimeout(doFetch, 2000);
    }
  };

  if (!isStaticSite && !isTransformersJs && hasModelsUrl) {
    if (typeof window !== "undefined" && typeof document !== "undefined") {
      if (document.readyState === "complete") {
        scheduleFetch();
      } else {
        window.addEventListener("load", scheduleFetch, { once: true });
      }
    } else {
      scheduleFetch();
    }
  }

  if (storedModel) {
    orchestrator.model = storedModel;
  } else {
    orchestrator.model = orchestrator.providerConfig.defaultModel;
  }

  let effectiveMaxTokensModel = orchestrator.model;
  if (
    orchestrator.provider === "prompt_api" &&
    !isPromptApiSupported() &&
    (orchestrator.model === "browser-built-in" || !orchestrator.model)
  ) {
    const configuredFallback = await getConfig(
      db,
      CONFIG_KEYS.PROMPT_API_FALLBACK_MODEL,
    );
    effectiveMaxTokensModel =
      configuredFallback || DEFAULT_PROMPT_API_FALLBACK_MODEL;
    fetchTokenizerConfig(effectiveMaxTokensModel).catch(() => {});
  }

  const dynamicMaxTokens = getModelMaxTokens(effectiveMaxTokensModel);

  // If the stored value is exactly 8192 (our legacy fallback) or 4096 (legacy prompt_api default),
  // prioritize the dynamic value from our registry and updated limits definitions.
  if (
    storedMaxTokens === "8192" ||
    (orchestrator.provider === "prompt_api" &&
      !isPromptApiSupported() &&
      storedMaxTokens === "4096")
  ) {
    orchestrator.maxTokens = dynamicMaxTokens;
  } else {
    const parsedStored = parseInt(
      storedMaxTokens || String(dynamicMaxTokens),
      10,
    );

    orchestrator.maxTokens = Math.max(1, parsedStored);
  }

  if (storedMaxIterations) {
    orchestrator.maxIterations =
      parseInt(storedMaxIterations, 10) || DEFAULT_MAX_ITERATIONS;
  }

  if (storedRateLimitCallsPerMinute) {
    const parsed = parseInt(storedRateLimitCallsPerMinute, 10);
    orchestrator.rateLimitCallsPerMinute = Number.isFinite(parsed)
      ? Math.max(0, parsed)
      : 0;
  }

  orchestrator.rateLimitAutoAdapt = storedRateLimitAutoAdapt !== "false";
}

export async function initWorkerAndScheduler(
  orchestrator: Orchestrator,
  db: ShadowClawDatabase,
): Promise<void> {
  const { handleWorkerMessage } = await import("./handle-worker-message.js");

  orchestrator.agentWorker = createModuleWorker(
    new URL("./agent.worker.js", import.meta.url).href,
  );

  orchestrator.agentWorker.onmessage = (event) =>
    handleWorkerMessage(orchestrator, db, event.data);

  orchestrator.agentWorker.onerror = (err) => {
    console.error("Agent worker error:", err);
  };

  const storageHandle = await getConfig(db, CONFIG_KEYS.STORAGE_HANDLE);
  if (storageHandle) {
    orchestrator.agentWorker.postMessage({
      payload: { storageHandle },
      type: "set-storage",
    });
  }

  // Sync proxy config to Service Worker
  syncProxyConfigToServiceWorker(orchestrator);

  // Set up task scheduler.
  // The local scheduler runs for tasks that have not opted into push notifications,
  // or when push scheduling is unavailable. Tasks opted into push with an active subscription
  // defer to the server scheduler.
  orchestrator.scheduler = new TaskScheduler(
    async (task) => {
      await runTaskAsScheduled(orchestrator, task);
    },
    () => {
      orchestrator.events.emit("task-change", { type: "executed" });
    },
    (task) => shouldDeferTaskToServer(task, orchestrator),
  );

  orchestrator.scheduler.start();

  setupPushTaskListener(orchestrator, db);
}
