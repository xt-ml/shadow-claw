import { CONFIG_KEYS } from "../../../config/config.js";

import { inferAttachmentMimeType } from "../../../content/message-attachments.js";
import { getConfig } from "../../../db/get-config.js";
import { setConfig } from "../../../db/set-config.js";
import {
  parsePeerTrustStore,
  serializePeerTrustStore,
} from "../../../security/peer-identity.js";
import { readGroupFileBytes } from "../../../storage/read-group-file-bytes.js";
import { loadChannelEnabled } from "./operations/channel.js";
import { parseEndpointList } from "../../../subsystems/channels/multi-rendezvous.js";
import { validateWssUrls } from "../../../subsystems/channels/webtorrent-tracker-signaling.js";
import { parseStoredStringList } from "../../../utils/parse-stored-string-list.js";

import type { ShadowClawDatabase } from "../../../db/db.js";
import type { Orchestrator } from "../orchestrator.js";

export async function loadChannelConfigurations(
  orchestrator: Orchestrator,
  db: ShadowClawDatabase,
): Promise<void> {
  orchestrator.channelEnabledByType.telegram = await loadChannelEnabled(
    "telegram",
    db,
  );

  orchestrator.channelEnabledByType.imessage = await loadChannelEnabled(
    "imessage",
    db,
  );

  const telegramToken = await orchestrator.loadSecretConfig(
    db,
    CONFIG_KEYS.TELEGRAM_BOT_TOKEN,
  );

  const telegramChatIds = parseStoredStringList(
    await getConfig(db, CONFIG_KEYS.TELEGRAM_CHAT_IDS),
  );

  const telegramUseProxy =
    (await getConfig(db, CONFIG_KEYS.TELEGRAM_USE_PROXY)) === "true";

  orchestrator.telegramBotToken = telegramToken;
  orchestrator.telegramChatIds = telegramChatIds;
  orchestrator.telegramUseProxy = telegramUseProxy;
  orchestrator.telegram.configure(
    telegramToken,
    telegramChatIds,
    telegramUseProxy,
  );

  const readWorkspaceFileAsBlob = async (
    groupId: string,
    path: string,
  ): Promise<Blob | null> => {
    try {
      const bytes = await readGroupFileBytes(db, groupId, path);
      const blobBytes = new Uint8Array(bytes.byteLength);
      blobBytes.set(bytes);

      const fileName = path.split("/").pop() || path;
      const mimeType = inferAttachmentMimeType(fileName);

      return new Blob([blobBytes], { type: mimeType });
    } catch (err) {
      console.warn(`Orchestrator: channel fileReader failed for ${path}:`, err);

      return null;
    }
  };

  orchestrator.telegram.fileReader = readWorkspaceFileAsBlob;
  orchestrator.imessage.fileReader = readWorkspaceFileAsBlob;

  const imessageServerUrl = (
    (await getConfig(db, CONFIG_KEYS.IMESSAGE_SERVER_URL)) || ""
  )
    .trim()
    .replace(/\/+$/, "");

  const imessageApiKey = await orchestrator.loadSecretConfig(
    db,
    CONFIG_KEYS.IMESSAGE_API_KEY,
  );

  const imessageChatIds = parseStoredStringList(
    await getConfig(db, CONFIG_KEYS.IMESSAGE_CHAT_IDS),
  );

  orchestrator.imessageServerUrl = imessageServerUrl;
  orchestrator.imessageApiKey = imessageApiKey;
  orchestrator.imessageChatIds = imessageChatIds;
  orchestrator.imessage.configure(
    imessageServerUrl,
    imessageApiKey,
    imessageChatIds,
  );

  // ---- PeerJS ----
  orchestrator.channelEnabledByType.peerjs = await loadChannelEnabled(
    "peerjs",
    db,
  );

  const peerjsMyPeerId = (
    (await getConfig(db, CONFIG_KEYS.PEERJS_MY_PEER_ID)) || ""
  ).trim();

  const peerjsTrustedPeerIds = parseStoredStringList(
    await getConfig(db, CONFIG_KEYS.PEERJS_TRUSTED_PEER_IDS),
  );

  const peerjsServerHost = (
    (await getConfig(db, CONFIG_KEYS.PEERJS_SERVER_HOST)) || ""
  ).trim();

  const peerjsServerPortRaw = await getConfig(
    db,
    CONFIG_KEYS.PEERJS_SERVER_PORT,
  );

  const peerjsServerPort = peerjsServerPortRaw
    ? parseInt(peerjsServerPortRaw, 10) || 0
    : 0;

  const peerjsServerPath = (
    (await getConfig(db, CONFIG_KEYS.PEERJS_SERVER_PATH)) || ""
  ).trim();

  const peerjsServerSecureRaw = await getConfig(
    db,
    CONFIG_KEYS.PEERJS_SERVER_SECURE,
  );

  const peerjsServerSecure = peerjsServerSecureRaw !== "false";

  let peerjsIceServers: RTCIceServer[] = [];
  const storedIceRaw = await getConfig(db, CONFIG_KEYS.PEERJS_ICE_SERVERS);
  if (storedIceRaw) {
    try {
      const parsed = JSON.parse(storedIceRaw);
      if (Array.isArray(parsed)) {
        peerjsIceServers = parsed;
      }
    } catch (err) {
      console.warn("Failed to parse peerjs_ice_servers", err);
    }
  }

  const peerjsMultiRendezvousEnabled =
    (await getConfig(db, CONFIG_KEYS.PEERJS_MULTI_RENDEZVOUS_ENABLED)) ===
    "true";
  let peerjsWebTorrentTrackers: string[] = [];
  try {
    const wtRaw = await getConfig(db, CONFIG_KEYS.PEERJS_WEBTORRENT_TRACKERS);
    peerjsWebTorrentTrackers = validateWssUrls(
      parseEndpointList(wtRaw || undefined),
      "WebTorrent tracker",
    );
  } catch (err) {
    console.warn("Failed to parse peerjs_webtorrent_trackers", err);
  }
  let peerjsNostrRelays: string[] = [];
  try {
    const nostrRaw = await getConfig(db, CONFIG_KEYS.PEERJS_NOSTR_RELAYS);
    peerjsNostrRelays = validateWssUrls(
      parseEndpointList(nostrRaw || undefined),
      "Nostr relay",
    );
  } catch (err) {
    console.warn("Failed to parse peerjs_nostr_relays", err);
  }

  let peerjsPeerAliases: Record<string, string> = {};

  const storedAliasesRaw = await getConfig(db, CONFIG_KEYS.PEERJS_PEER_ALIASES);

  if (storedAliasesRaw) {
    try {
      peerjsPeerAliases = JSON.parse(storedAliasesRaw);
    } catch (err) {
      console.warn("Failed to parse peerjs_peer_aliases", err);
    }
  }

  orchestrator.peerjsMyPeerId = peerjsMyPeerId;
  orchestrator.peerjsMyAlias = (
    (await getConfig(db, CONFIG_KEYS.PEERJS_MY_ALIAS)) || ""
  ).trim();

  orchestrator.peerjsTrustedPeerIds = peerjsTrustedPeerIds;
  orchestrator.peerjsPeerAliases = peerjsPeerAliases;
  orchestrator.peerjsServerHost = peerjsServerHost;
  orchestrator.peerjsServerPort = peerjsServerPort;
  orchestrator.peerjsServerPath = peerjsServerPath;
  orchestrator.peerjsServerSecure = peerjsServerSecure;
  orchestrator.peerjsIceServers = peerjsIceServers;
  orchestrator.peerjsMultiRendezvousEnabled = peerjsMultiRendezvousEnabled;
  orchestrator.peerjsWebTorrentTrackers = peerjsWebTorrentTrackers;
  orchestrator.peerjsNostrRelays = peerjsNostrRelays;

  const peerjsServerConfig = {
    ...(peerjsServerHost
      ? {
          host: peerjsServerHost,
          port: peerjsServerPort || undefined,
          path: peerjsServerPath || undefined,
          secure: peerjsServerSecure,
        }
      : {}),
    ...(peerjsIceServers.length > 0 ? { iceServers: peerjsIceServers } : {}),
    ...(peerjsMultiRendezvousEnabled
      ? {
          multiRendezvous: {
            enabled: true,
            webtorrentTrackers: peerjsWebTorrentTrackers,
            nostrRelays: peerjsNostrRelays,
          },
        }
      : {}),
  };

  orchestrator.peerjs.configure(
    peerjsMyPeerId,
    peerjsTrustedPeerIds,
    peerjsServerConfig,
  );
  const storedTrustRaw = await getConfig(db, CONFIG_KEYS.PEERJS_TRUST_STORE);
  orchestrator.peerjs.setIdentityBindingOptions?.({
    mandatory: true,
    trustStore: parsePeerTrustStore(storedTrustRaw),
    onTrustStoreUpdated: (nextStore) => {
      void setConfig(
        db,
        CONFIG_KEYS.PEERJS_TRUST_STORE,
        serializePeerTrustStore(nextStore),
      ).catch(() => {});
    },
  });
  orchestrator.peerjs.onPeerTrustedByToken = (peerId: string) => {
    const clean = (peerId || "").trim();
    if (!clean || orchestrator.peerjsTrustedPeerIds.includes(clean)) {
      return;
    }
    orchestrator.peerjsTrustedPeerIds = [
      ...orchestrator.peerjsTrustedPeerIds,
      clean,
    ];
    void setConfig(
      db,
      CONFIG_KEYS.PEERJS_TRUSTED_PEER_IDS,
      JSON.stringify(orchestrator.peerjsTrustedPeerIds),
    ).catch(() => {});
  };
  orchestrator.peerjs.setMyAlias?.(orchestrator.peerjsMyAlias);
  orchestrator.events?.emit("peerjs-aliases-changed", {
    myAlias: orchestrator.peerjsMyAlias,
    peerAliases: { ...orchestrator.peerjsPeerAliases },
  });
}
