/**
 * ShadowClaw — `?join=` Compact Invite Bundle Boot Handler
 *
 * Handles versioned `?join=<gz|raw>.<base64url>` invite links while keeping
 * legacy `?peer=` and `?room=&host=&name=` handlers 100% backwards compatible.
 *
 * Security invariants:
 * - Prompts for explicit user consent before switching to a custom signaling
 *   server specified in the invite bundle (mitigates metadata redirection).
 * - Attaches optional one-time invite tokens for mutual host admission.
 * - Surfaces an actionable warning toast if the target peer stays offline.
 */

import { DEFAULT_GROUP_ID } from "../../../config/config.js";
import {
  configurePeerJs,
  configurePeerJsMultiRendezvous,
} from "../../../core/orchestrator/utils/configure-peer-js.js";
import {
  getPeerJsConfig,
  setChannelEnabled,
} from "../../../core/orchestrator/utils/operations/channel.js";
import { joinRoomViaLink } from "../../../core/orchestrator/utils/operations/room.js";
import {
  createSharedFolderRecord,
  getSharedFolder,
  upsertSharedFolder,
} from "../../../db/shared-folders.js";
import { createGroupDirectory } from "../../../storage/create-group-directory.js";
import { computeIdentityFingerprint } from "../../../security/peer-identity.js";
import {
  computePeerInviteKeyId,
  derivePeerSessionKey,
  deriveRoomKeyBytes,
  roomKeyToSecretString,
} from "../../../security/room-crypto.js";
import { showError, showSuccess } from "../../../ui/toast.js";
import {
  decodePeerInvite,
  isPrivateOrLocalHost,
  type PeerInviteServerConfig,
} from "../../../utils/peer-invite.js";
import { ulid } from "../../../utils/ulid.js";
import { requestDialog } from "./request-dialog.js";
import { requestPassphraseDialog } from "./request-passphrase-dialog.js";
import { showPage } from "./show-page.js";

import type { Orchestrator } from "../../../core/orchestrator/orchestrator.js";
import type { ShadowClawDatabase } from "../../../db/types.js";
import type { OrchestratorStore } from "../../../stores/orchestrator.js";
import type { ShadowClaw } from "../shadow-claw.js";

export interface ProcessJoinQueryParamOptions {
  /** Timeout (ms) before warning that the target peer is not yet connected. 0 disables. */
  ackTimeoutMs?: number;
  /** Optional override for prompting connection or room passphrases (used in tests). */
  promptPassphrase?: (opts: {
    title: string;
    message: string;
    label?: string;
    placeholder?: string;
  }) => Promise<string | null>;
}

function isDifferentServer(
  incoming: PeerInviteServerConfig,
  current: {
    serverHost: string;
    serverPort: number;
    serverPath: string;
    serverSecure: boolean;
  },
): boolean {
  const inHost = incoming.host.trim().toLowerCase();
  const curHost = (current.serverHost || "").trim().toLowerCase();
  if (inHost !== curHost) {
    return true;
  }
  const inPort = incoming.port ?? 0;
  if (inPort !== (current.serverPort || 0)) {
    return true;
  }
  const inPath = (incoming.path || "").trim();
  if (inPath !== (current.serverPath || "").trim()) {
    return true;
  }
  const inSecure = incoming.secure ?? true;
  if (inSecure !== current.serverSecure) {
    return true;
  }
  return false;
}

function deriveSharedFolderLocalPath(name?: string, id?: string): string {
  const trimmed = (name || "").trim();
  if (
    trimmed &&
    !trimmed.includes("/") &&
    !trimmed.includes("\\") &&
    !trimmed.includes("\0") &&
    !trimmed.includes("..") &&
    trimmed !== "." &&
    trimmed !== ".shadowclaw-sync"
  ) {
    return trimmed;
  }
  const slug = (trimmed || id || "folder")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `shared/${slug || "folder"}`;
}

function cleanJoinParam(win: Window, currentUrl: URL): void {
  currentUrl.searchParams.delete("join");
  const cleaned = `${currentUrl.pathname}${currentUrl.search}${currentUrl.hash}`;
  win.history?.replaceState?.({}, "", cleaned || "/");
}

function waitForPeerConnection(
  orchestrator: Orchestrator,
  targetPeerId: string,
  timeoutMs: number,
): Promise<boolean> {
  const getPeers = () =>
    orchestrator.peerjs?.connectedPeersSignal?.get?.() ?? [];
  if (getPeers().includes(targetPeerId)) {
    return Promise.resolve(true);
  }
  if (timeoutMs <= 0) {
    return Promise.resolve(true);
  }

  return new Promise<boolean>((resolve) => {
    const start = Date.now();
    const poll = setInterval(() => {
      if (getPeers().includes(targetPeerId)) {
        clearInterval(poll);
        resolve(true);
        return;
      }
      if (Date.now() - start >= timeoutMs) {
        clearInterval(poll);
        resolve(false);
      }
    }, 100);
  });
}

export async function processJoinQueryParam(
  win: Window,
  shadow: ShadowRoot | null,
  shadowClaw: ShadowClaw,
  db: ShadowClawDatabase | null,
  orchestrator: Orchestrator,
  oStore: OrchestratorStore,
  options: ProcessJoinQueryParamOptions = {},
): Promise<void> {
  if (!db) {
    return;
  }

  const rawHref =
    win.location?.href ||
    (typeof window !== "undefined" ? window.location?.href : "") ||
    "http://localhost/";
  const currentUrl = new URL(rawHref);
  const joinParam = currentUrl.searchParams.get("join")?.trim();
  if (!joinParam) {
    return;
  }

  try {
    const bundle = await decodePeerInvite(joinParam);
    const cfg = getPeerJsConfig(orchestrator);
    const myPeerId = cfg.myPeerId || ulid().toLowerCase();

    let serverHost = cfg.serverHost;
    let serverPort = cfg.serverPort;
    let serverPath = cfg.serverPath;
    let serverSecure = cfg.serverSecure;
    let acceptedIceServers: RTCIceServer[] | undefined;

    if (bundle.server && isDifferentServer(bundle.server, cfg)) {
      const serverLabel = `${bundle.server.secure === false ? "ws" : "wss"}://${bundle.server.host}${bundle.server.port ? `:${bundle.server.port}` : ""}${bundle.server.path || "/"}`;
      const isPrivateHint =
        isPrivateOrLocalHost(bundle.server.host) &&
        !isPrivateOrLocalHost(currentUrl.hostname)
          ? " Note: this looks like a private/LAN local server; keeping your current public server works across networks."
          : "";
      const accepted = await requestDialog(win.document || document, shadow, {
        title: "Use custom signaling server?",
        message: `This invite link wants to use a different PeerJS signaling server: ${serverLabel}. Switching servers lets that server see peer IDs and connection metadata.${isPrivateHint}`,
        confirmLabel: "Use custom server",
        cancelLabel: "Keep my current server",
        mode: "confirm",
      });
      if (accepted) {
        serverHost = bundle.server.host;
        serverPort = bundle.server.port ?? 0;
        serverPath = bundle.server.path ?? "";
        serverSecure = bundle.server.secure ?? true;
      }
    }

    if (bundle.ice && bundle.ice.length > 0) {
      const currentJson = JSON.stringify(cfg.iceServers ?? []);
      const incomingJson = JSON.stringify(bundle.ice);
      if (incomingJson !== currentJson) {
        const labels = bundle.ice.map((entry) => {
          const urls = Array.isArray(entry.urls)
            ? entry.urls.join(", ")
            : String(entry.urls);
          const hasAuth = Boolean(entry.username || entry.credential);
          return hasAuth ? `${urls} (authenticated)` : urls;
        });
        const accepted = await requestDialog(win.document || document, shadow, {
          title: "Use custom ICE / TURN servers?",
          message: `This invite link includes custom ICE/TURN servers (${labels.join(" | ")}). TURN relays forward encrypted WebRTC traffic across strict NATs (seeing IPs/timing, never decrypted content).`,
          confirmLabel: "Use invite ICE servers",
          cancelLabel: "Keep my current ICE servers",
          mode: "confirm",
        });
        if (accepted) {
          acceptedIceServers = bundle.ice;
        }
      }
    }

    const incomingWt = bundle.wt ?? [];
    const incomingNostr = bundle.nostr ?? [];
    const currentMr = orchestrator.peerjs?.getMultiRendezvousConfig?.() ?? {
      enabled: false,
      trackers: [],
      relays: [],
      usingDefaults: false,
    };
    let multiRendezvousActive = currentMr.enabled;
    if (incomingWt.length > 0 || incomingNostr.length > 0) {
      const wtSet = new Set(currentMr.trackers);
      const nostrSet = new Set(currentMr.relays);
      const needsApproval =
        !currentMr.enabled ||
        incomingWt.some((u) => !wtSet.has(u)) ||
        incomingNostr.some((u) => !nostrSet.has(u));

      if (needsApproval) {
        const endpointsList = [
          ...(incomingWt.length > 0
            ? [`WebTorrent: ${incomingWt.join(", ")}`]
            : []),
          ...(incomingNostr.length > 0
            ? [`Nostr: ${incomingNostr.join(", ")}`]
            : []),
        ].join(" | ");
        const approved = await requestDialog(win.document || document, shadow, {
          title: "Enable Multi-Rendezvous Fallback?",
          message: `This invite link includes opt-in WebTorrent/Nostr fallback signaling (${endpointsList}). Topics use opaque SHA-256 hashes and E2E-encrypted envelopes.`,
          confirmLabel: "Enable fallback",
          cancelLabel: "PeerJS only",
          mode: "confirm",
        });
        if (approved) {
          await configurePeerJsMultiRendezvous(orchestrator, db, {
            enabled: true,
            webtorrentTrackers: incomingWt,
            nostrRelays: incomingNostr,
          });
          multiRendezvousActive = true;
        }
      }
    }

    const targetPeerId =
      bundle.type === "room" ||
      bundle.type === "folder" ||
      bundle.type === "call"
        ? (bundle.host || "").trim()
        : bundle.type === "peer"
          ? bundle.id.trim()
          : "";

    if (bundle.pubkey && bundle.alg && targetPeerId) {
      try {
        const expectedFingerprint = await computeIdentityFingerprint(
          bundle.alg as any,
          bundle.pubkey,
        );
        orchestrator.peerjs?.pinPeerFingerprint?.(
          targetPeerId,
          expectedFingerprint,
        );
      } catch {
        // Leave pinning unset if pubkey format is unsupported
      }
    }

    let derivedRoomKey: Uint8Array | null = null;
    let derivedPeerSessionKey: Uint8Array | null = null;
    if (bundle.type === "room" && (bundle.pw || bundle.k)) {
      let passphrase: string | undefined;
      if (bundle.pw) {
        const promptFn =
          options.promptPassphrase ??
          ((opts: {
            title: string;
            message: string;
            label?: string;
            placeholder?: string;
          }) =>
            requestPassphraseDialog(win.document || document, shadow, opts));
        const entered = await promptFn({
          title: `Enter room password for "${bundle.name || bundle.id}"`,
          message:
            "This room requires a pre-shared password in addition to the invite link. The password is never sent in the URL.",
          label: "Room password",
          placeholder: "Enter room password",
        });
        if (!entered) {
          showError("Room password required to join.", 5_000);
          cleanJoinParam(win, currentUrl);
          return;
        }
        passphrase = entered;
      }
      derivedRoomKey = await deriveRoomKeyBytes({
        roomId: bundle.id,
        inviteKey: bundle.k,
        passphrase,
      });
      orchestrator.roomManager?.setRoomKey?.(bundle.id, derivedRoomKey, {
        hasPassphrase: Boolean(bundle.pw),
      });
      (orchestrator as any).peerMedia?.setMediaEncryptionKey?.(derivedRoomKey);
    } else if (
      (bundle.type === "peer" ||
        bundle.type === "folder" ||
        bundle.type === "call") &&
      (bundle.pw || bundle.k) &&
      targetPeerId
    ) {
      let passphrase: string | undefined;
      if (bundle.pw) {
        const promptFn =
          options.promptPassphrase ??
          ((opts: {
            title: string;
            message: string;
            label?: string;
            placeholder?: string;
          }) =>
            requestPassphraseDialog(win.document || document, shadow, opts));
        const entered = await promptFn({
          title: `Enter connection password for "${bundle.name || targetPeerId}"`,
          message:
            "This connection requires a pre-shared password in addition to the invite link. The password is never sent in the URL.",
          label: "Connection password",
          placeholder: "Enter connection password",
        });
        if (!entered) {
          showError("Connection password required to join.", 5_000);
          cleanJoinParam(win, currentUrl);
          return;
        }
        passphrase = entered;
      }
      derivedPeerSessionKey = await derivePeerSessionKey({
        hostPeerId: targetPeerId,
        inviteKey: bundle.k,
        passphrase,
      });
      const keyId = bundle.k
        ? await computePeerInviteKeyId(bundle.k)
        : undefined;
      orchestrator.peerjs?.setPeerSessionKey?.(
        targetPeerId,
        derivedPeerSessionKey,
        { keyId },
      );
      (orchestrator as any).peerMedia?.setMediaEncryptionKey?.(
        derivedPeerSessionKey,
      );
    }

    const trusted = new Set(cfg.trustedPeerIds);
    const hadAllowlist = trusted.size > 0;
    if (targetPeerId) {
      trusted.add(targetPeerId);
    }
    if (hadAllowlist && bundle.peers?.length) {
      for (const peerId of bundle.peers) {
        if (peerId && peerId !== myPeerId) {
          trusted.add(peerId);
        }
      }
    }

    if (bundle.token && targetPeerId) {
      orchestrator.peerjs?.setPendingInviteToken?.(targetPeerId, bundle.token);
    }

    if (acceptedIceServers !== undefined) {
      await configurePeerJs(
        orchestrator,
        db,
        myPeerId,
        Array.from(trusted),
        serverHost,
        serverPort,
        serverPath,
        serverSecure,
        acceptedIceServers,
      );
    } else {
      await configurePeerJs(
        orchestrator,
        db,
        myPeerId,
        Array.from(trusted),
        serverHost,
        serverPort,
        serverPath,
        serverSecure,
      );
    }

    if (!cfg.enabled) {
      await setChannelEnabled(orchestrator, db, "peerjs", true);
    }

    if (bundle.peers && bundle.peers.length > 0) {
      orchestrator.peerjs?.addSwarmBootstrapPeers?.(bundle.peers);
    }

    if (multiRendezvousActive && targetPeerId) {
      if (derivedRoomKey) {
        void orchestrator.peerjs?.registerRendezvousTopic?.(
          bundle.id,
          roomKeyToSecretString(derivedRoomKey),
        );
      } else if (derivedPeerSessionKey) {
        void orchestrator.peerjs?.registerRendezvousTopic?.(
          targetPeerId,
          roomKeyToSecretString(derivedPeerSessionKey),
        );
      } else if (bundle.k) {
        void orchestrator.peerjs?.registerRendezvousTopic?.(
          targetPeerId,
          bundle.k,
        );
      }
    }

    if (bundle.type === "room" && bundle.host) {
      const roomName = bundle.name || "Room";
      joinRoomViaLink(orchestrator, bundle.id, bundle.host, roomName);
      await oStore.switchConversation(db, `room:${bundle.id}`);
      showPage(shadow, shadowClaw, db, oStore, "chat");
      showSuccess(`Joined room "${roomName}"`);
    } else if (bundle.type === "peer") {
      const groupId = await oStore.ensurePeerConversation(db, bundle.id);
      await oStore.switchConversation(db, groupId);
      showPage(shadow, shadowClaw, db, oStore, "chat");
      showSuccess(
        `Connected invite for ${bundle.name || bundle.id.substring(0, 8)}`,
      );
    } else if (bundle.type === "folder") {
      const storageGroupId = oStore.activeGroupId || DEFAULT_GROUP_ID;
      const localPath = deriveSharedFolderLocalPath(bundle.name, bundle.id);
      const existing = await getSharedFolder(db, bundle.id);
      const now = Date.now();
      let record;
      if (existing) {
        const nextPeers = [...(existing.peers ?? [])];
        if (bundle.host && !nextPeers.some((p) => p.peerId === bundle.host)) {
          nextPeers.push({
            peerId: bundle.host,
            mode: "read-write",
            lastSeenAt: now,
          });
        }
        record = await upsertSharedFolder(db, {
          ...existing,
          connected: true,
          syncState: existing.conflicts?.length ? "conflict" : "idle",
          storageGroupId: existing.storageGroupId || storageGroupId,
          peers: nextPeers,
        });
      } else {
        record = await createSharedFolderRecord(db, {
          folderId: bundle.id,
          name: bundle.name || bundle.id,
          scope: bundle.host ? `peer:${bundle.host}` : `shared:${bundle.id}`,
          storageGroupId,
          localPath,
          connected: true,
          peers: bundle.host
            ? [
                {
                  peerId: bundle.host,
                  mode: "read-write",
                  lastSeenAt: now,
                },
              ]
            : [],
        });
      }

      await createGroupDirectory(
        db,
        record.storageGroupId || storageGroupId,
        record.localPath,
      ).catch(() => undefined);

      orchestrator.folderSync?.registerFolder?.(record);

      if (bundle.host) {
        orchestrator.peerjs?.connectPeer?.(bundle.host);
        if (orchestrator.peerjs?.isPeerConnected?.(bundle.host)) {
          void orchestrator.folderSync?.handlePeerConnected?.(bundle.host);
        }
      }

      await oStore.loadFiles?.(db);
      const doc = win.document || document;
      doc?.dispatchEvent?.(
        new CustomEvent("shadow-claw-shared-folders-changed", {
          detail: { folderId: record.folderId },
          bubbles: true,
          composed: true,
        }),
      );
      showPage(shadow, shadowClaw, db, oStore, "files");
      showSuccess(
        bundle.host
          ? `Connected shared folder "${record.name}" — syncing with peer`
          : `Added shared folder "${record.name}"`,
      );
    } else if (bundle.type === "call") {
      const groupId = await oStore.ensurePeerConversation(db, targetPeerId);
      await oStore.switchConversation(db, groupId);
      showPage(shadow, shadowClaw, db, oStore, "chat");
      showSuccess(`Ready to join call "${bundle.name || bundle.id}"`);
    } else if (bundle.type === "sdp") {
      showPage(shadow, shadowClaw, db, oStore, "settings");
      showSuccess("Loaded serverless SDP invite bundle");
    }

    cleanJoinParam(win, currentUrl);

    const ackTimeoutMs = options.ackTimeoutMs ?? 4_000;
    if (
      ackTimeoutMs > 0 &&
      targetPeerId &&
      (bundle.type === "peer" ||
        bundle.type === "room" ||
        (bundle.type === "folder" && Boolean(bundle.host)))
    ) {
      const connected = await waitForPeerConnection(
        orchestrator,
        targetPeerId,
        ackTimeoutMs,
      );
      if (!connected) {
        showError(
          `Peer ${targetPeerId.substring(0, 8)} is not yet connected (may be offline or behind a strict NAT).`,
          6_000,
        );
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    showError(`Failed to process join invite: ${message}`, 6_000);
    cleanJoinParam(win, currentUrl);
  }
}
