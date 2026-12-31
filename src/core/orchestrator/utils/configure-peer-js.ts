import { CONFIG_KEYS } from "../../../config/config.js";
import { setConfig } from "../../../db/set-config.js";
import { parseEndpointList } from "../../../subsystems/channels/multi-rendezvous.js";
import { validateWssUrls } from "../../../subsystems/channels/webtorrent-tracker-signaling.js";
import { normalizeStringList } from "../../../utils/normalize-string-list.js";
import { getChannelEnabled } from "./operations/channel.js";

import type { ShadowClawDatabase } from "../../../db/db.js";
import type { Orchestrator } from "../orchestrator.js";

export interface ConfigureMultiRendezvousOptions {
  enabled: boolean;
  webtorrentTrackers?: string | string[];
  nostrRelays?: string | string[];
}

export async function configurePeerJsMultiRendezvous(
  orchestrator: Orchestrator,
  db: ShadowClawDatabase,
  options: ConfigureMultiRendezvousOptions,
): Promise<{
  enabled: boolean;
  webtorrentTrackers: string[];
  nostrRelays: string[];
}> {
  const enabled = Boolean(options.enabled);
  const webtorrentTrackers = validateWssUrls(
    parseEndpointList(options.webtorrentTrackers),
    "WebTorrent tracker",
  );
  const nostrRelays = validateWssUrls(
    parseEndpointList(options.nostrRelays),
    "Nostr relay",
  );

  orchestrator.peerjsMultiRendezvousEnabled = enabled;
  orchestrator.peerjsWebTorrentTrackers = webtorrentTrackers;
  orchestrator.peerjsNostrRelays = nostrRelays;

  await setConfig(
    db,
    CONFIG_KEYS.PEERJS_MULTI_RENDEZVOUS_ENABLED,
    String(enabled),
  );
  await setConfig(
    db,
    CONFIG_KEYS.PEERJS_WEBTORRENT_TRACKERS,
    webtorrentTrackers.join("\n"),
  );
  await setConfig(db, CONFIG_KEYS.PEERJS_NOSTR_RELAYS, nostrRelays.join("\n"));

  orchestrator.peerjs.configureMultiRendezvous?.({
    enabled,
    webtorrentTrackers,
    nostrRelays,
  });

  return { enabled, webtorrentTrackers, nostrRelays };
}

export async function configurePeerJs(
  orchestrator: Orchestrator,
  db: ShadowClawDatabase,
  myPeerId: string,
  trustedPeerIds: string[],
  serverHost = "",
  serverPort = 0,
  serverPath = "",
  serverSecure = true,
  iceServers?: RTCIceServer[],
): Promise<void> {
  const normalizedMyPeerId = myPeerId.trim();
  const normalizedTrustedPeerIds = normalizeStringList(trustedPeerIds);
  const normalizedServerHost = serverHost.trim();
  const normalizedServerPort = Number.isFinite(serverPort)
    ? Math.max(0, Math.floor(serverPort))
    : 0;

  const normalizedServerPath = serverPath.trim();
  const normalizedServerSecure = !!serverSecure;

  orchestrator.peerjsMyPeerId = normalizedMyPeerId;
  orchestrator.peerjsTrustedPeerIds = normalizedTrustedPeerIds;
  orchestrator.peerjsServerHost = normalizedServerHost;
  orchestrator.peerjsServerPort = normalizedServerPort;
  orchestrator.peerjsServerPath = normalizedServerPath;
  orchestrator.peerjsServerSecure = normalizedServerSecure;

  await setConfig(db, CONFIG_KEYS.PEERJS_MY_PEER_ID, normalizedMyPeerId);
  await setConfig(
    db,
    CONFIG_KEYS.PEERJS_TRUSTED_PEER_IDS,
    JSON.stringify(normalizedTrustedPeerIds),
  );

  await setConfig(db, CONFIG_KEYS.PEERJS_SERVER_HOST, normalizedServerHost);
  await setConfig(
    db,
    CONFIG_KEYS.PEERJS_SERVER_PORT,
    normalizedServerPort ? String(normalizedServerPort) : "",
  );

  await setConfig(db, CONFIG_KEYS.PEERJS_SERVER_PATH, normalizedServerPath);
  await setConfig(
    db,
    CONFIG_KEYS.PEERJS_SERVER_SECURE,
    normalizedServerSecure ? "true" : "false",
  );

  if (iceServers !== undefined) {
    const normalizedIceServers = Array.isArray(iceServers) ? iceServers : [];
    orchestrator.peerjsIceServers = normalizedIceServers;
    await setConfig(
      db,
      CONFIG_KEYS.PEERJS_ICE_SERVERS,
      normalizedIceServers.length > 0
        ? JSON.stringify(normalizedIceServers)
        : "",
    );
  }

  const effectiveIceServers =
    iceServers !== undefined
      ? orchestrator.peerjsIceServers
      : Array.isArray(orchestrator.peerjsIceServers)
        ? orchestrator.peerjsIceServers
        : [];

  const serverConfig = {
    ...(normalizedServerHost
      ? {
          host: normalizedServerHost,
          path: normalizedServerPath || undefined,
          port: normalizedServerPort || undefined,
          secure: normalizedServerSecure,
        }
      : {}),
    ...(effectiveIceServers.length > 0
      ? { iceServers: effectiveIceServers }
      : {}),
  };

  orchestrator.peerjs.stop();
  orchestrator.peerjs.configure(
    normalizedMyPeerId,
    normalizedTrustedPeerIds,
    serverConfig,
  );
  orchestrator.peerjs.setMyAlias?.(orchestrator.peerjsMyAlias || "");

  if (normalizedMyPeerId && getChannelEnabled(orchestrator, "peerjs")) {
    orchestrator.peerjs.start();
  }
}
