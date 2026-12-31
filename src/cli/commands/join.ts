/**
 * ShadowClaw CLI — `join` command
 *
 * Parses `?join=` compact invite bundles as well as legacy `?peer=` and
 * `?room=&host=&name=` URLs using the same cross-platform decoder as the
 * browser client. Custom signaling servers are refused unless `--accept-server`
 * is explicitly passed (matching the browser consent dialog).
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  parseJoinUrl,
  type PeerInviteBundle,
  type PeerInviteServerConfig,
} from "../../utils/peer-invite.js";
import { getOrCreateCliPeerId } from "../utils/webrtc-control-client.js";

export interface RunJoinCommandOptions {
  cacheDir?: string;
  acceptServer?: boolean;
  dryRun?: boolean;
  json?: boolean;
  quiet?: boolean;
  [key: string]: unknown;
}

export interface PersistedPeerJoinConfig {
  myPeerId: string;
  trustedPeerIds: string[];
  pendingInviteTokens: Record<string, string>;
  rooms: Record<
    string,
    { roomId: string; hostPeerId: string; name: string; joinedAt: number }
  >;
  server?: PeerInviteServerConfig;
  lastInvite?: {
    type: PeerInviteBundle["type"];
    id: string;
    host?: string;
    name?: string;
    k?: string;
    pubkey?: string;
    alg?: string;
    receivedAt: number;
  };
}

export interface RunJoinCommandResult {
  bundle: PeerInviteBundle;
  myPeerId: string;
  serverAccepted: boolean;
  serverIgnored: boolean;
  configPath?: string;
}

function readExistingJoinConfig(
  filePath: string,
  myPeerId: string,
): PersistedPeerJoinConfig {
  if (existsSync(filePath)) {
    try {
      const parsed = JSON.parse(readFileSync(filePath, "utf8"));
      if (parsed && typeof parsed === "object") {
        return {
          myPeerId: parsed.myPeerId || myPeerId,
          trustedPeerIds: Array.isArray(parsed.trustedPeerIds)
            ? parsed.trustedPeerIds
            : [],
          pendingInviteTokens:
            parsed.pendingInviteTokens &&
            typeof parsed.pendingInviteTokens === "object"
              ? parsed.pendingInviteTokens
              : {},
          rooms:
            parsed.rooms && typeof parsed.rooms === "object"
              ? parsed.rooms
              : {},
          ...(parsed.server ? { server: parsed.server } : {}),
        };
      }
    } catch {
      // fall through to clean defaults
    }
  }
  return {
    myPeerId,
    trustedPeerIds: [],
    pendingInviteTokens: {},
    rooms: {},
  };
}

export async function runJoinCommand(
  rawUrl: string,
  options: RunJoinCommandOptions = {},
): Promise<RunJoinCommandResult> {
  if (!rawUrl || typeof rawUrl !== "string") {
    throw new Error("Invalid join URL: URL string is required");
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(rawUrl.trim());
  } catch {
    throw new Error(`Invalid join URL: ${rawUrl}`);
  }

  const bundle = await parseJoinUrl(parsedUrl.toString());
  if (!bundle) {
    throw new Error(
      "Invalid join URL: no join, peer, or room query parameters found",
    );
  }

  const cacheDir = options.cacheDir || path.resolve(process.cwd(), ".cache");
  const myPeerId = getOrCreateCliPeerId(undefined, cacheDir);

  const hasCustomServer = Boolean(bundle.server);
  const serverAccepted = hasCustomServer && Boolean(options.acceptServer);
  const serverIgnored = hasCustomServer && !options.acceptServer;

  let configPath: string | undefined;
  if (!options.dryRun) {
    mkdirSync(cacheDir, { recursive: true });
    configPath = path.join(cacheDir, "peer-join-config.json");
    const cfg = readExistingJoinConfig(configPath, myPeerId);

    const targetPeerId =
      bundle.type === "room" ||
      bundle.type === "folder" ||
      bundle.type === "call"
        ? (bundle.host || bundle.id).trim()
        : bundle.id.trim();

    if (targetPeerId && !cfg.trustedPeerIds.includes(targetPeerId)) {
      cfg.trustedPeerIds.push(targetPeerId);
    }

    if (bundle.token && targetPeerId) {
      cfg.pendingInviteTokens[targetPeerId] = bundle.token;
    }

    if (bundle.type === "room" && bundle.host) {
      cfg.rooms[bundle.id] = {
        roomId: bundle.id,
        hostPeerId: bundle.host,
        name: bundle.name || "Room",
        joinedAt: Date.now(),
      };
    }

    if (serverAccepted && bundle.server) {
      cfg.server = { ...bundle.server };
    }

    cfg.lastInvite = {
      type: bundle.type,
      id: bundle.id,
      ...(bundle.host ? { host: bundle.host } : {}),
      ...(bundle.name ? { name: bundle.name } : {}),
      ...(bundle.k ? { k: bundle.k } : {}),
      ...(bundle.pubkey ? { pubkey: bundle.pubkey } : {}),
      ...(bundle.alg ? { alg: bundle.alg } : {}),
      receivedAt: Date.now(),
    };

    writeFileSync(configPath, JSON.stringify(cfg, null, 2), "utf8");
  }

  const result: RunJoinCommandResult = {
    bundle,
    myPeerId,
    serverAccepted,
    serverIgnored,
    ...(configPath ? { configPath } : {}),
  };

  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
  } else if (!options.quiet) {
    console.log(
      `Parsed ${bundle.type} invite: ${bundle.name ? `${bundle.name} ` : ""}(${bundle.id})`,
    );
    console.log(`CLI Peer ID: ${myPeerId}`);
    if (serverIgnored && bundle.server) {
      console.log(
        `Ignored custom signaling server ${bundle.server.host} (pass --accept-server to trust it).`,
      );
    } else if (serverAccepted && bundle.server) {
      console.log(`Accepted custom signaling server: ${bundle.server.host}`);
    }
    if (configPath) {
      console.log(`Saved join config to: ${configPath}`);
    }
  }

  return result;
}
