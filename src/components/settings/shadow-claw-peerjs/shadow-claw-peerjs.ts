import QRCode from "qrcode";

import { effect } from "../../../core/effect.js";
import {
  configurePeerJs,
  configurePeerJsMultiRendezvous,
} from "../../../core/orchestrator/utils/configure-peer-js.js";

import {
  getPeerJsConfig,
  setChannelEnabled,
} from "../../../core/orchestrator/utils/operations/channel.js";

import {
  setPeerjsMyAlias,
  setPeerjsPeerAliases,
} from "../../../core/orchestrator/utils/operations/provider.js";

import {
  createRoom,
  inviteToRoom,
  leaveRoom,
  listRooms,
} from "../../../core/orchestrator/utils/operations/room.js";

import { getDb } from "../../../db/db.js";
import { getConfig } from "../../../db/get-config.js";
import { setConfig } from "../../../db/set-config.js";
import { roomGroupId } from "../../../db/rooms.js";
import { CONFIG_KEYS } from "../../../config/config.js";
import {
  DEFAULT_NOSTR_RELAYS,
  DEFAULT_WEBTORRENT_TRACKERS,
  parseEndpointList,
  resolveEffectiveRendezvousEndpoints,
} from "../../../subsystems/channels/multi-rendezvous.js";
import { validateWssUrls } from "../../../subsystems/channels/webtorrent-tracker-signaling.js";
import {
  formatShortFingerprint,
  getOrCreateBrowserPeerIdentity,
  parsePeerTrustStore,
  type PeerIdentityPublic,
  type PeerTrustStore,
} from "../../../security/peer-identity.js";
import {
  computePeerInviteKeyId,
  derivePeerSessionKey,
  deriveRoomKeyBytes,
  roomKeyToSecretString,
} from "../../../security/room-crypto.js";
import { orchestratorStore } from "../../../stores/orchestrator.js";
import { showError, showSuccess } from "../../../ui/toast.js";
import {
  findPeerAlias,
  resolvePeerDisplayName,
} from "../../../utils/peer-alias.js";
import {
  buildPeerInviteUrl,
  formatIceServersInput,
  generateInviteSecret,
  isPrivateOrLocalHost,
  parseIceServersInput,
  resolveShareBaseUrl,
  type PeerInviteBundle,
} from "../../../utils/peer-invite.js";
import { getSiteConfig } from "../../../utils/site-config.js";
import { ulid } from "../../../utils/ulid.js";

import type { Orchestrator } from "../../../core/orchestrator/orchestrator.js";
import type { ShadowClawDatabase } from "../../../db/types.js";
import type { RoomMeta } from "../../../subsystems/channels/types.js";

import ShadowClawElement, { defineElement } from "../../shadow-claw-element.js";
import "../shadow-claw-swarm-topology/shadow-claw-swarm-topology.js";
import type { ShadowClawSwarmTopology } from "../shadow-claw-swarm-topology/shadow-claw-swarm-topology.js";
import shadowClawPeerjsStyles from "./shadow-claw-peerjs.css" with { type: "css" };
import shadowClawPeerjsTemplate from "./shadow-claw-peerjs.html" with { type: "html" };

const elementName = "shadow-claw-peerjs";

/**
 * Settings component for the PeerJS channel.
 *
 * - Generates / displays the local Peer ID
 * - Renders a QR code of a shareable connection URL
 * - Manages trusted peer IDs and optional custom signaling server settings
 */
export class ShadowClawPeerJs extends ShadowClawElement {
  static styles = shadowClawPeerjsStyles;
  static template = shadowClawPeerjsTemplate;

  db: ShadowClawDatabase | null = null;
  orchestrator: Orchestrator | null = null;

  /** Most recently rendered peer URL, kept in sync for "copy URL" action */
  private _currentPeerUrl: string = "";

  /** Most recently rendered room share URL, kept in sync for "copy room link" */
  private _currentRoomUrl: string = "";

  /** Cached local crypto-agile peer identity (public fields only) */
  private _identityPublic: PeerIdentityPublic | null = null;

  /** Cached progressive trust store */
  private _trustStore: PeerTrustStore = {};

  /** Ephemeral per-room invite secrets (never stores plaintext passphrases) */
  private _roomInviteSecrets = new Map<string, string>();

  /** True once disconnectedCallback has run (reset on connectedCallback) */
  private _isDisconnected: boolean = false;

  /** Monotonic token to abort stale async renders after disconnect or re-render */
  private _renderVersion: number = 0;

  constructor() {
    super();
  }

  private _getDoc(): Document | null {
    if (typeof document === "undefined" || !document) {
      return null;
    }

    const doc = this.shadowRoot?.ownerDocument ?? document;
    return doc && typeof doc.createElement === "function" ? doc : null;
  }

  private _isRenderStale(version: number): boolean {
    return (
      this._isDisconnected ||
      version !== this._renderVersion ||
      !this.shadowRoot ||
      !this._getDoc()
    );
  }

  async connectedCallback() {
    const root = this.shadowRoot;
    if (!root) {
      throw new Error("shadowRoot not found");
    }

    this._isDisconnected = false;

    this.db = await getDb();
    if (this._isDisconnected || !this._getDoc()) {
      return;
    }

    this.orchestrator = orchestratorStore.orchestrator;

    this.bindEventListeners();
    this.setupEffects();
    await this.render();
  }

  disconnectedCallback() {
    this._isDisconnected = true;
    this._renderVersion++;
    super.disconnectedCallback();
  }

  bindEventListeners() {
    const root = this.shadowRoot;
    if (!root) {
      return;
    }

    root
      .querySelector('[data-action="save-peerjs-config"]')
      ?.addEventListener("click", () => this.savePeerJsConfig());

    root
      .querySelector('[data-action="generate-peer-id"]')
      ?.addEventListener("click", () => this.generatePeerId());

    root
      .querySelector('[data-action="copy-peer-id"]')
      ?.addEventListener("click", () => this.copyPeerId());

    root
      .querySelector('[data-action="copy-peer-url"]')
      ?.addEventListener("click", () => this.copyPeerUrl());

    root
      .querySelector('[data-action="copy-peer-join-url"]')
      ?.addEventListener("click", () => void this.copyPeerJoinUrl());

    root
      .querySelector('[data-action="copy-identity-fingerprint"]')
      ?.addEventListener("click", () => void this.copyIdentityFingerprint());

    root
      .querySelector('[data-action="fill-rendezvous-defaults"]')
      ?.addEventListener("click", () => this.fillCommunityRendezvousDefaults());

    root
      .querySelector('[data-action="add-trusted-peer"]')
      ?.addEventListener("click", () => {
        const idInput = root.querySelector(
          '[data-setting="peerjs-new-trusted-id-input"]',
        ) as HTMLInputElement | null;
        const aliasInput = root.querySelector(
          '[data-setting="peerjs-new-trusted-alias-input"]',
        ) as HTMLInputElement | null;

        const id = idInput?.value?.trim();
        const alias = aliasInput?.value?.trim();

        if (id) {
          this._appendTrustedPeerRow(id, alias || "");
          if (idInput) {
            idInput.value = "";
          }

          if (aliasInput) {
            aliasInput.value = "";
          }
        }
      });

    // Live-update QR when peer ID or optional connection password is typed
    root
      .querySelector('[data-setting="peerjs-my-peer-id-input"]')
      ?.addEventListener("input", () => this.updateQrCode());

    root
      .querySelector('[data-setting="peerjs-connection-passphrase-input"]')
      ?.addEventListener("input", () => void this.updateQrCode());

    root
      .querySelector('[data-action="create-room"]')
      ?.addEventListener("click", () => this.createRoom());

    root
      .querySelector('[data-action="copy-room-url"]')
      ?.addEventListener("click", () => this.copyRoomUrl());
  }

  createRoom() {
    const root = this.shadowRoot;
    const orchestrator = this.getOrchestrator();
    if (!root || !orchestrator) {
      return;
    }

    const input = root.querySelector(
      '[data-setting="room-new-name-input"]',
    ) as HTMLInputElement | null;
    const pwInput = root.querySelector(
      '[data-setting="room-new-passphrase-input"]',
    ) as HTMLInputElement | null;
    const name = (input?.value || "").trim();
    const passphrase = pwInput?.value ?? "";
    if (!name) {
      showError("Enter a room name.", 3000);

      return;
    }

    try {
      const room = createRoom(orchestrator!, name);
      if (input) {
        input.value = "";
      }
      if (pwInput) {
        pwInput.value = "";
      }

      const inviteKey = generateInviteSecret();
      this._roomInviteSecrets.set(room.roomId, inviteKey);
      const hasPassphrase = passphrase.length > 0;
      const roomWithFlags: RoomMeta = {
        ...room,
        encrypted: true,
        hasPassphrase,
      };

      void deriveRoomKeyBytes({
        roomId: room.roomId,
        inviteKey,
        ...(hasPassphrase ? { passphrase } : {}),
      })
        .then((roomKey) => {
          orchestrator.roomManager?.setRoomKey?.(room.roomId, roomKey, {
            hasPassphrase,
          });
          if (orchestrator.peerjs?.getMultiRendezvousConfig?.()?.enabled) {
            void orchestrator.peerjs?.registerRendezvousTopic?.(
              room.roomId,
              roomKeyToSecretString(roomKey),
            );
          }
          void this.showRoomQr(roomWithFlags);
        })
        .catch(() => {
          void this.showRoomQr(room);
        });

      showSuccess(`Room "${room.name}" created.`, 2500);
      void this.showRoomQr(roomWithFlags);
    } catch (error) {
      showError(
        `Failed to create room: ${error instanceof Error ? error.message : String(error)}`,
        5000,
      );
    }
  }

  generatePeerId() {
    const root = this.shadowRoot;
    if (!root) {
      return;
    }

    // Generate a URL-friendly random ID (lowercase ulid)
    const newId = ulid().toLowerCase();

    const myPeerIdInput = root.querySelector(
      '[data-setting="peerjs-my-peer-id-input"]',
    ) as HTMLInputElement | null;

    if (myPeerIdInput) {
      myPeerIdInput.value = newId;
    }

    void this.updateQrCode();
  }

  getOrchestrator(): Orchestrator | null {
    const current = orchestratorStore.orchestrator;
    if (current) {
      this.orchestrator = current;
    }

    return this.orchestrator;
  }

  invitePeerToRoom(room: RoomMeta, peerId: string) {
    const orchestrator = this.getOrchestrator();
    if (!orchestrator) {
      return;
    }

    const ok = inviteToRoom(orchestrator, room.roomId, peerId);
    if (ok) {
      showSuccess(`Invited ${peerId.substring(0, 8)} to "${room.name}".`, 2500);
    } else {
      showError("Failed to invite peer (are you the host?).", 4000);
    }
  }

  renderRooms() {
    const root = this.shadowRoot;
    const doc = this._getDoc();
    if (!root || !doc) {
      return;
    }

    const orchestrator = this.getOrchestrator();
    const listEl = root.querySelector('[data-info="rooms-list"]');
    if (!listEl) {
      return;
    }

    const rooms: RoomMeta[] = listRooms(orchestrator!) ?? [];
    const connectedPeers = new Set(
      orchestrator?.peerjs?.connectedPeersSignal?.get() ?? [],
    );
    const cfg = orchestrator ? getPeerJsConfig(orchestrator) : null;
    const myPeerId = cfg?.myPeerId ?? "";

    listEl.textContent = "";

    if (!rooms.length) {
      const empty = doc.createElement("div");
      empty.className = "form-status";
      empty.textContent = "No rooms yet.";
      listEl.appendChild(empty);

      return;
    }

    const trusted = this._trustedPeerOptions();

    rooms.forEach((room) => {
      const isHost = room.hostPeerId === myPeerId;

      const card = doc.createElement("div");
      card.className = "peerjs-room-card";

      const header = doc.createElement("div");
      header.className = "peerjs-room-header";

      const title = doc.createElement("strong");
      title.textContent = room.name;
      header.appendChild(title);

      if (isHost) {
        const badge = doc.createElement("span");
        badge.className = "peerjs-room-badge";
        badge.textContent = "Host";
        header.appendChild(badge);
      }

      if (room.encrypted || room.hasPassphrase) {
        const encBadge = doc.createElement("span");
        encBadge.className = "peerjs-room-badge";
        encBadge.textContent = room.hasPassphrase ? "🔒 Password" : "🔒 E2EE";
        header.appendChild(encBadge);
      }

      card.appendChild(header);

      // Member roster
      const roster = doc.createElement("div");
      roster.className = "peerjs-room-roster";
      room.members.forEach((m) => {
        const chip = doc.createElement("span");
        chip.className = "peerjs-room-member";
        const online = m.peerId === myPeerId || connectedPeers.has(m.peerId);
        const icon = m.kind === "agent" ? "🤖" : "🧑";
        const dot = online ? "🟢" : "⚪️";
        const memberLabel = resolvePeerDisplayName(m.peerId, {
          peerAliases: cfg?.peerAliases,
          fallbackAlias: m.alias,
        });
        chip.textContent = `${dot} ${icon} ${memberLabel}`;
        chip.title = m.peerId;
        roster.appendChild(chip);
      });
      card.appendChild(roster);

      // Actions
      const actions = doc.createElement("div");
      actions.className = "peerjs-room-actions";

      const openBtn = doc.createElement("button");
      openBtn.type = "button";
      openBtn.className = "save-btn save-btn--secondary";
      openBtn.textContent = "Open";
      openBtn.addEventListener("click", () => {
        this._getDoc()?.dispatchEvent(
          new CustomEvent("shadow-claw-navigate", {
            detail: { page: "chat", groupId: roomGroupId(room.roomId) },
            bubbles: true,
            composed: true,
          }),
        );
      });
      actions.appendChild(openBtn);

      if (isHost) {
        const select = doc.createElement("select");
        select.className = "form-input peerjs-room-invite-select";
        const placeholder = doc.createElement("option");
        placeholder.value = "";
        placeholder.textContent = trusted.length
          ? "Invite trusted peer…"
          : "No trusted peers";
        select.appendChild(placeholder);
        trusted
          .filter((t) => !room.members.some((m) => m.peerId === t.id))
          .forEach((t) => {
            const opt = doc.createElement("option");
            opt.value = t.id;
            opt.textContent = t.label;
            select.appendChild(opt);
          });
        actions.appendChild(select);

        const inviteBtn = doc.createElement("button");
        inviteBtn.type = "button";
        inviteBtn.className = "save-btn save-btn--secondary";
        inviteBtn.textContent = "Invite";
        inviteBtn.addEventListener("click", () => {
          const peerId = select.value.trim();
          if (!peerId) {
            showError("Select a trusted peer to invite.", 3000);

            return;
          }

          this.invitePeerToRoom(room, peerId);
          select.value = "";
        });
        actions.appendChild(inviteBtn);

        const linkBtn = doc.createElement("button");
        linkBtn.type = "button";
        linkBtn.className = "save-btn save-btn--secondary";
        linkBtn.textContent = "🔗 Link / QR";
        linkBtn.addEventListener("click", () => {
          void this.showRoomQr(room);
        });
        actions.appendChild(linkBtn);
      }

      const leaveBtn = doc.createElement("button");
      leaveBtn.type = "button";
      leaveBtn.className = "save-btn save-btn--danger";
      leaveBtn.textContent = isHost ? "Disband" : "Leave";
      leaveBtn.addEventListener("click", () => {
        leaveRoom(orchestrator!, room.roomId);
        showSuccess(isHost ? "Room disbanded." : "Left room.", 2500);
      });
      actions.appendChild(leaveBtn);

      card.appendChild(actions);
      listEl.appendChild(card);
    });
  }

  setupEffects() {
    this.addCleanup(
      effect(() => {
        const ready = orchestratorStore.ready;
        if (!ready) {
          return;
        }

        const orchestrator = this.getOrchestrator();
        if (orchestrator) {
          // Track connected peers so that this effect re-runs when connections change
          orchestrator.peerjs?.connectedPeersSignal?.get();
          // Track remote AgentCard updates so peer names update reactively
          orchestrator.peerjs?.peerCardsVersionSignal?.get?.();
          // Track rendezvous / roaming fallback state
          orchestrator.peerjs?.rendezvousStateSignal?.get();
          // Track rooms so the rooms list re-renders on membership changes
          orchestrator.roomManager?.roomsSignal?.get();
        }

        void this.render();
      }),
    );
  }

  async copyPeerId() {
    const root = this.shadowRoot;
    if (!root) {
      return;
    }

    const myPeerIdInput = root.querySelector(
      '[data-setting="peerjs-my-peer-id-input"]',
    ) as HTMLInputElement | null;

    const peerId = myPeerIdInput?.value?.trim() || "";
    if (!peerId) {
      showError("No Peer ID to copy.", 3000);

      return;
    }

    try {
      await navigator.clipboard.writeText(peerId);
      showSuccess("Peer ID copied to clipboard", 2500);
    } catch {
      showError("Failed to copy Peer ID.", 3000);
    }
  }

  async copyPeerUrl() {
    if (!this._currentPeerUrl) {
      showError("No connection URL available. Enter a Peer ID first.", 3000);

      return;
    }

    try {
      await navigator.clipboard.writeText(this._currentPeerUrl);
      showSuccess("Connection URL copied to clipboard", 2500);
    } catch {
      showError("Failed to copy connection URL.", 3000);
    }
  }

  async copyIdentityFingerprint() {
    const fp = this._identityPublic?.fingerprint;
    if (!fp) {
      showError("Identity fingerprint not ready yet.", 3000);
      return;
    }
    try {
      await navigator.clipboard.writeText(fp);
      showSuccess("Identity fingerprint copied to clipboard", 2500);
    } catch {
      showError("Failed to copy identity fingerprint.", 3000);
    }
  }

  fillCommunityRendezvousDefaults() {
    const root = this.shadowRoot;
    if (!root) {
      return;
    }

    const wtInput = root.querySelector(
      '[data-setting="peerjs-webtorrent-trackers-input"]',
    ) as HTMLTextAreaElement | null;
    const nostrInput = root.querySelector(
      '[data-setting="peerjs-nostr-relays-input"]',
    ) as HTMLTextAreaElement | null;
    const mrToggle = root.querySelector(
      '[data-setting="peerjs-multi-rendezvous-toggle"]',
    ) as HTMLInputElement | null;
    const mrStatus = root.querySelector(
      '[data-info="peerjs-rendezvous-status"]',
    );

    if (wtInput) {
      wtInput.value = DEFAULT_WEBTORRENT_TRACKERS.join("\n");
    }
    if (nostrInput) {
      nostrInput.value = DEFAULT_NOSTR_RELAYS.join("\n");
    }
    if (mrStatus) {
      mrStatus.textContent = mrToggle?.checked
        ? `Loaded community defaults (${DEFAULT_WEBTORRENT_TRACKERS.length} trackers, ${DEFAULT_NOSTR_RELAYS.length} relays). Save to apply.`
        : "Loaded community defaults. Check Enable and save to activate.";
    }
    showSuccess(
      "Loaded community WebTorrent & Nostr defaults. Click Save to apply.",
      3000,
    );
  }

  private async _shouldShareIceInJoin(): Promise<boolean> {
    const shareIceToggle = this.shadowRoot?.querySelector(
      '[data-setting="peerjs-share-ice-in-join-toggle"]',
    ) as HTMLInputElement | null;
    if (shareIceToggle) {
      return Boolean(shareIceToggle.checked);
    }
    if (!this.db) {
      return false;
    }
    const raw = await getConfig(
      this.db,
      CONFIG_KEYS.PEERJS_SHARE_ICE_IN_JOIN,
    ).catch(() => undefined);
    return raw === "true";
  }

  private _getShareBaseUrl(): string {
    const currentHref =
      typeof window !== "undefined" && window.location
        ? window.location.href
        : "";
    const configuredSiteUrl = getSiteConfig(this)?.branding?.siteUrl ?? null;
    return resolveShareBaseUrl(currentHref, configuredSiteUrl);
  }

  private async _buildPortableJoinBundle(
    peerId: string,
  ): Promise<PeerInviteBundle> {
    const orchestrator = this.getOrchestrator();
    const cfg = orchestrator ? getPeerJsConfig(orchestrator) : null;
    const baseUrl = this._getShareBaseUrl();
    let shareHostIsPublic = false;
    try {
      const parsed = new URL(baseUrl);
      shareHostIsPublic =
        parsed.protocol === "https:" && !isPrivateOrLocalHost(parsed.hostname);
    } catch {
      shareHostIsPublic = false;
    }

    const usingPublicFallback = Boolean(
      orchestrator?.peerjs?.isUsingPublicPeerJsFallback?.(),
    );
    const includeServer =
      Boolean(cfg?.serverHost) &&
      !usingPublicFallback &&
      !(shareHostIsPublic && isPrivateOrLocalHost(cfg!.serverHost));

    const mrState = orchestrator?.peerjs?.getMultiRendezvousConfig?.();
    let wt: string[] = [];
    let nostr: string[] = [];
    if (mrState?.enabled) {
      wt = mrState.trackers.slice(0, 6);
      nostr = mrState.relays.slice(0, 6);
    } else if (this.db) {
      const mrEnabledRaw = await getConfig(
        this.db,
        CONFIG_KEYS.PEERJS_MULTI_RENDEZVOUS_ENABLED,
      ).catch(() => undefined);
      if (mrEnabledRaw === "true") {
        const [wtRaw, nostrRaw] = await Promise.all([
          getConfig(this.db, CONFIG_KEYS.PEERJS_WEBTORRENT_TRACKERS).catch(
            () => undefined,
          ),
          getConfig(this.db, CONFIG_KEYS.PEERJS_NOSTR_RELAYS).catch(
            () => undefined,
          ),
        ]);
        try {
          const resolved = resolveEffectiveRendezvousEndpoints({
            enabled: true,
            webtorrentTrackers: wtRaw,
            nostrRelays: nostrRaw,
          });
          wt = resolved.trackers.slice(0, 6);
          nostr = resolved.relays.slice(0, 6);
        } catch {
          // ignore invalid stored URLs when assembling bundle
        }
      }
    }

    const swarmPeers = (
      orchestrator?.peerjs?.getSwarmBootstrapPeers?.(6) ?? []
    ).filter((id) => id && id !== peerId);

    const shareIce =
      (cfg?.iceServers?.length ?? 0) > 0 &&
      (await this._shouldShareIceInJoin());

    const pwInput = this.shadowRoot?.querySelector(
      '[data-setting="peerjs-connection-passphrase-input"]',
    ) as HTMLInputElement | null;
    const passphrase = pwInput?.value ?? "";
    const hasPassphrase = passphrase.length > 0;

    const secretK = generateInviteSecret();
    let derivedSessionKey: Uint8Array | null = null;
    try {
      derivedSessionKey = await derivePeerSessionKey({
        hostPeerId: peerId,
        inviteKey: secretK,
        ...(hasPassphrase ? { passphrase } : {}),
      });
      const keyId = await computePeerInviteKeyId(secretK);
      orchestrator?.peerjs?.registerPendingInviteSessionKey?.(
        keyId,
        derivedSessionKey,
        { hasPassphrase, requireKey: hasPassphrase },
      );
      (orchestrator as any)?.peerMedia?.setMediaEncryptionKey?.(
        derivedSessionKey,
      );
    } catch {
      // Gracefully continue if WebCrypto is unavailable in this environment
    }

    const bundle: PeerInviteBundle = {
      v: 1,
      type: "peer",
      id: peerId,
      k: secretK,
      ...(hasPassphrase ? { pw: true } : {}),
      ...(cfg?.myAlias ? { name: cfg.myAlias } : {}),
      ...(this._identityPublic
        ? {
            pubkey: this._identityPublic.publicKey,
            alg: this._identityPublic.alg,
          }
        : {}),
      ...(includeServer && cfg?.serverHost
        ? {
            server: {
              host: cfg.serverHost,
              ...(cfg.serverPort ? { port: cfg.serverPort } : {}),
              ...(cfg.serverPath ? { path: cfg.serverPath } : {}),
              secure: cfg.serverSecure,
            },
          }
        : {}),
      ...(shareIce && cfg?.iceServers
        ? { ice: cfg.iceServers.slice(0, 8) }
        : {}),
      ...(wt.length > 0 ? { wt } : {}),
      ...(nostr.length > 0 ? { nostr } : {}),
      ...(swarmPeers.length > 0 ? { peers: swarmPeers } : {}),
    };

    if (
      cfg &&
      cfg.trustedPeerIds.length > 0 &&
      orchestrator?.peerjs?.inviteTokens
    ) {
      const issued = orchestrator.peerjs.inviteTokens.issueToken({
        scope: "peer",
        targetId: peerId,
      });
      bundle.token = issued.token;
    }

    if (wt.length > 0 || nostr.length > 0) {
      const rvSecret = derivedSessionKey
        ? roomKeyToSecretString(derivedSessionKey)
        : secretK;
      void orchestrator?.peerjs?.registerRendezvousTopic?.(peerId, rvSecret);
    }

    return bundle;
  }

  async copyPeerJoinUrl() {
    const orchestrator = this.getOrchestrator();
    const cfg = orchestrator ? getPeerJsConfig(orchestrator) : null;
    const root = this.shadowRoot;
    const myPeerIdInput = root?.querySelector(
      '[data-setting="peerjs-my-peer-id-input"]',
    ) as HTMLInputElement | null;
    const peerId = (myPeerIdInput?.value || cfg?.myPeerId || "").trim();
    if (!peerId) {
      showError(
        "No Peer ID available. Enter or generate a Peer ID first.",
        3000,
      );
      return;
    }

    const bundle = await this._buildPortableJoinBundle(peerId);

    try {
      const baseUrl = this._getShareBaseUrl();
      const url = await buildPeerInviteUrl(baseUrl, bundle);
      await navigator.clipboard.writeText(url);
      showSuccess("Compact ?join= link copied to clipboard", 2500);
    } catch (err) {
      showError(
        `Failed to build ?join= link: ${err instanceof Error ? err.message : String(err)}`,
        4000,
      );
    }
  }

  async copyRoomUrl() {
    if (!this._currentRoomUrl) {
      showError("Create or select a room first.", 3000);

      return;
    }

    try {
      await navigator.clipboard.writeText(this._currentRoomUrl);
      showSuccess("Room link copied to clipboard", 2500);
    } catch {
      showError("Failed to copy room link.", 3000);
    }
  }

  async render() {
    const renderVersion = ++this._renderVersion;
    const orchestrator = this.getOrchestrator();
    const root = this.shadowRoot;
    if (!root) {
      return;
    }

    if (!orchestrator) {
      return;
    }

    if (this._isRenderStale(renderVersion)) {
      return;
    }

    const cfg = getPeerJsConfig(orchestrator);

    if (this.db) {
      try {
        const rawTrust = await getConfig(
          this.db,
          CONFIG_KEYS.PEERJS_TRUST_STORE,
        );
        this._trustStore = parsePeerTrustStore(rawTrust);
      } catch {
        // leave existing trust store cache
      }
      if (this._isRenderStale(renderVersion)) {
        return;
      }
    }

    const fpEl = root.querySelector(
      '[data-info="peerjs-identity-fingerprint"]',
    );
    if (fpEl) {
      if (!this._identityPublic) {
        try {
          const identity = await getOrCreateBrowserPeerIdentity("ecdsa-p384");
          this._identityPublic = {
            v: 1,
            alg: identity.alg,
            publicKey: identity.publicKey,
            ...(identity.pqPublicKey
              ? { pqPublicKey: identity.pqPublicKey }
              : {}),
            fingerprint: identity.fingerprint,
          };
        } catch {
          this._identityPublic = null;
        }
        if (this._isRenderStale(renderVersion)) {
          return;
        }
      }
      fpEl.textContent = this._identityPublic
        ? `${this._identityPublic.alg} · ${formatShortFingerprint(this._identityPublic.fingerprint)}`
        : "Unavailable in this environment";
      if (this._identityPublic) {
        fpEl.setAttribute("title", this._identityPublic.fingerprint);
      }
    }

    // Enabled toggle
    const enabledToggle = root.querySelector(
      '[data-setting="peerjs-enabled-toggle"]',
    ) as HTMLInputElement | null;
    if (enabledToggle) {
      enabledToggle.checked = cfg.enabled;
    }

    // Channel status
    const channelStatus = root.querySelector(
      '[data-info="peerjs-channel-status"]',
    );
    if (channelStatus) {
      channelStatus.textContent = cfg.enabled
        ? "PeerJS channel is enabled."
        : "PeerJS channel is disabled. Saved settings are retained.";
    }

    // Peer ID
    const myPeerIdInput = root.querySelector(
      '[data-setting="peerjs-my-peer-id-input"]',
    ) as HTMLInputElement | null;
    if (myPeerIdInput) {
      myPeerIdInput.value = cfg.myPeerId;
    }

    // My Alias
    const myAliasInput = root.querySelector(
      '[data-setting="peerjs-my-alias-input"]',
    ) as HTMLInputElement | null;
    if (myAliasInput) {
      myAliasInput.value = cfg.myAlias;
    }

    const doc = this._getDoc();
    if (!doc) {
      return;
    }

    // Trusted Peer IDs & Aliases List
    const trustedListEl = root.querySelector(
      '[data-info="peerjs-trusted-peers-list"]',
    );
    if (
      trustedListEl &&
      trustedListEl.children.length === 0 &&
      cfg.trustedPeerIds.length > 0
    ) {
      cfg.trustedPeerIds.forEach((id) => {
        const alias = findPeerAlias(id, cfg.peerAliases);

        this._appendTrustedPeerRow(id, alias);
      });
    }

    const trustedStatus = root.querySelector(
      '[data-info="peerjs-trusted-ids-status"]',
    );
    if (trustedStatus) {
      trustedStatus.innerHTML = "";
      if (cfg.trustedPeerIds.length) {
        trustedStatus.appendChild(
          doc.createTextNode("Connect to Trusted Peers: "),
        );
        cfg.trustedPeerIds.forEach((id) => {
          const btnText = findPeerAlias(id, cfg.peerAliases) || id;

          const btn = doc.createElement("button");
          btn.className = "save-btn save-btn--secondary";
          btn.style.padding = "0.25rem 0.5rem";
          btn.style.fontSize = "0.75rem";
          btn.style.margin = "0.25rem 0.25rem 0.25rem 0";
          btn.textContent = btnText;
          btn.addEventListener("click", () => {
            try {
              this.getOrchestrator()?.peerjs?.connectPeer?.(id);
            } catch {
              // ignore best-effort proactive dial errors
            }
            this._getDoc()?.dispatchEvent(
              new CustomEvent("shadow-claw-navigate", {
                detail: {
                  page: "chat",
                  groupId: `peer:${id}`,
                },
                bubbles: true,
                composed: true,
              }),
            );
          });
          trustedStatus.appendChild(btn);
        });
      } else {
        trustedStatus.textContent = "Accepting connections from any peer.";
      }
    }

    // Custom signaling server
    const serverHostInput = root.querySelector(
      '[data-setting="peerjs-server-host-input"]',
    ) as HTMLInputElement | null;
    if (serverHostInput) {
      serverHostInput.value = cfg.serverHost;
    }

    const serverPortInput = root.querySelector(
      '[data-setting="peerjs-server-port-input"]',
    ) as HTMLInputElement | null;
    if (serverPortInput) {
      serverPortInput.value = cfg.serverPort ? String(cfg.serverPort) : "";
    }

    const serverPathInput = root.querySelector(
      '[data-setting="peerjs-server-path-input"]',
    ) as HTMLInputElement | null;
    if (serverPathInput) {
      serverPathInput.value = cfg.serverPath;
    }

    const serverSecureToggle = root.querySelector(
      '[data-setting="peerjs-server-secure-toggle"]',
    ) as HTMLInputElement | null;
    if (serverSecureToggle) {
      serverSecureToggle.checked = cfg.serverSecure;
    }

    const iceServersInput = root.querySelector(
      '[data-setting="peerjs-ice-servers-input"]',
    ) as HTMLTextAreaElement | null;
    if (iceServersInput) {
      iceServersInput.value = formatIceServersInput(cfg.iceServers ?? []);
    }

    // Opt-in multi-rendezvous settings
    const mrToggle = root.querySelector(
      '[data-setting="peerjs-multi-rendezvous-toggle"]',
    ) as HTMLInputElement | null;
    const wtInput = root.querySelector(
      '[data-setting="peerjs-webtorrent-trackers-input"]',
    ) as HTMLTextAreaElement | null;
    const nostrInput = root.querySelector(
      '[data-setting="peerjs-nostr-relays-input"]',
    ) as HTMLTextAreaElement | null;
    const mrStatus = root.querySelector(
      '[data-info="peerjs-rendezvous-status"]',
    );
    const shareIceToggle = root.querySelector(
      '[data-setting="peerjs-share-ice-in-join-toggle"]',
    ) as HTMLInputElement | null;
    if (this.db) {
      const [mrEnabledRaw, wtRaw, nostrRaw, shareIceRaw] = await Promise.all([
        getConfig(this.db, CONFIG_KEYS.PEERJS_MULTI_RENDEZVOUS_ENABLED).catch(
          () => undefined,
        ),
        getConfig(this.db, CONFIG_KEYS.PEERJS_WEBTORRENT_TRACKERS).catch(
          () => undefined,
        ),
        getConfig(this.db, CONFIG_KEYS.PEERJS_NOSTR_RELAYS).catch(
          () => undefined,
        ),
        getConfig(this.db, CONFIG_KEYS.PEERJS_SHARE_ICE_IN_JOIN).catch(
          () => undefined,
        ),
      ]);
      if (this._isRenderStale(renderVersion)) {
        return;
      }
      if (shareIceToggle) shareIceToggle.checked = shareIceRaw === "true";
      const mrEnabled = mrEnabledRaw === "true";
      if (mrToggle) mrToggle.checked = mrEnabled;
      if (wtInput) wtInput.value = wtRaw ?? "";
      if (nostrInput) nostrInput.value = nostrRaw ?? "";
      if (mrStatus) {
        const usingPublicFallback = Boolean(
          orchestrator?.peerjs?.isUsingPublicPeerJsFallback?.(),
        );
        if (mrEnabled) {
          try {
            const resolved = resolveEffectiveRendezvousEndpoints({
              enabled: true,
              webtorrentTrackers: wtRaw,
              nostrRelays: nostrRaw,
            });
            const defaultNote = resolved.usingDefaults
              ? " (community defaults)"
              : "";
            const roamNote = usingPublicFallback
              ? " · Roaming on public PeerJS"
              : "";
            mrStatus.textContent = `Multi-rendezvous active${defaultNote} (${resolved.trackers.length} tracker${resolved.trackers.length === 1 ? "" : "s"}, ${resolved.relays.length} relay${resolved.relays.length === 1 ? "" : "s"})${roamNote}.`;
          } catch {
            mrStatus.textContent =
              "Multi-rendezvous enabled, but one or more URLs are invalid.";
          }
        } else if (usingPublicFallback) {
          mrStatus.textContent =
            "Roaming on public PeerJS fallback (multi-rendezvous disabled).";
        } else {
          mrStatus.textContent =
            "PeerJS primary only (multi-rendezvous disabled).";
        }
      }
    }

    // Connection status
    await this.updateConnectionStatus();
    if (this._isRenderStale(renderVersion)) {
      return;
    }

    // QR code
    await this.updateQrCode();
    if (this._isRenderStale(renderVersion)) {
      return;
    }

    // Rooms list
    this.renderRooms();
  }

  async savePeerJsConfig() {
    const orchestrator = this.getOrchestrator();
    if (!orchestrator || !this.db) {
      return;
    }

    const root = this.shadowRoot;
    if (!root) {
      return;
    }

    // ── Snapshot all form values before any awaits ──────────────────────────
    // Reactive effects triggered by configurePeerJs() → peerjs.start() can
    // re-render the component while we are mid-save, replacing DOM nodes and
    // causing later queries to return stale/empty values. Read everything now.

    const myPeerIdInput = root.querySelector(
      '[data-setting="peerjs-my-peer-id-input"]',
    ) as HTMLInputElement | null;

    const myAliasInput = root.querySelector(
      '[data-setting="peerjs-my-alias-input"]',
    ) as HTMLInputElement | null;

    const serverHostInput = root.querySelector(
      '[data-setting="peerjs-server-host-input"]',
    ) as HTMLInputElement | null;

    const serverPortInput = root.querySelector(
      '[data-setting="peerjs-server-port-input"]',
    ) as HTMLInputElement | null;

    const serverPathInput = root.querySelector(
      '[data-setting="peerjs-server-path-input"]',
    ) as HTMLInputElement | null;

    const serverSecureToggle = root.querySelector(
      '[data-setting="peerjs-server-secure-toggle"]',
    ) as HTMLInputElement | null;

    const enabledToggle = root.querySelector(
      '[data-setting="peerjs-enabled-toggle"]',
    ) as HTMLInputElement | null;

    const iceServersInput = root.querySelector(
      '[data-setting="peerjs-ice-servers-input"]',
    ) as HTMLTextAreaElement | null;
    const rawIceServers = iceServersInput?.value ?? "";

    const shareIceToggle = root.querySelector(
      '[data-setting="peerjs-share-ice-in-join-toggle"]',
    ) as HTMLInputElement | null;
    const shareIceInJoin = Boolean(shareIceToggle?.checked);

    const mrToggle = root.querySelector(
      '[data-setting="peerjs-multi-rendezvous-toggle"]',
    ) as HTMLInputElement | null;
    const wtInput = root.querySelector(
      '[data-setting="peerjs-webtorrent-trackers-input"]',
    ) as HTMLTextAreaElement | null;
    const nostrInput = root.querySelector(
      '[data-setting="peerjs-nostr-relays-input"]',
    ) as HTMLTextAreaElement | null;
    const mrEnabled = Boolean(mrToggle?.checked);
    const rawWtTrackers = wtInput?.value ?? "";
    const rawNostrRelays = nostrInput?.value ?? "";

    let myPeerId = (myPeerIdInput?.value || "").trim();

    // Auto-generate a Peer ID if the field is empty
    if (!myPeerId) {
      myPeerId = ulid().toLowerCase();
      if (myPeerIdInput) {
        myPeerIdInput.value = myPeerId;
      }
    }

    const myAlias = (myAliasInput?.value || "").trim();

    const trustedPeerIds: string[] = [];
    const peerAliases: Record<string, string> = {};

    const rows = root.querySelectorAll(".peerjs-trusted-peer-row");
    rows.forEach((row) => {
      const idInput = row.querySelector("input[data-id]") as HTMLInputElement;
      const aliasInput = row.querySelector(".alias-input") as HTMLInputElement;
      if (idInput && idInput.value) {
        const id = idInput.value.trim();
        trustedPeerIds.push(id);
        if (aliasInput && aliasInput.value.trim()) {
          peerAliases[aliasInput.value.trim()] = id;
        }
      }
    });

    const serverHost = (serverHostInput?.value || "").trim();
    const serverPort = parseInt(serverPortInput?.value || "0", 10) || 0;
    const serverPath = (serverPathInput?.value || "").trim();
    const serverSecure = !!serverSecureToggle?.checked;
    const enabled = !!enabledToggle?.checked;

    let iceServers: RTCIceServer[] | undefined;
    if (iceServersInput) {
      const existingIce = getPeerJsConfig(orchestrator).iceServers ?? [];
      if (rawIceServers.trim() !== "" || existingIce.length > 0) {
        try {
          iceServers = parseIceServersInput(rawIceServers);
        } catch (err) {
          showError(
            err instanceof Error
              ? err.message
              : "Invalid ICE server configuration",
            5000,
          );
          return;
        }
      }
    }

    // ── Persist ─────────────────────────────────────────────────────────────
    try {
      if (iceServers !== undefined) {
        await configurePeerJs(
          orchestrator,
          this.db,
          myPeerId,
          trustedPeerIds,
          serverHost,
          serverPort,
          serverPath,
          serverSecure,
          iceServers,
        );
      } else {
        await configurePeerJs(
          orchestrator,
          this.db,
          myPeerId,
          trustedPeerIds,
          serverHost,
          serverPort,
          serverPath,
          serverSecure,
        );
      }

      await setPeerjsMyAlias(orchestrator, this.db, myAlias);
      await setPeerjsPeerAliases(orchestrator, this.db, peerAliases);
      await setChannelEnabled(orchestrator, this.db, "peerjs", enabled);

      if (shareIceToggle) {
        await setConfig(
          this.db,
          CONFIG_KEYS.PEERJS_SHARE_ICE_IN_JOIN,
          String(shareIceInJoin),
        ).catch(() => {});
      }

      if (wtInput || nostrInput || mrToggle) {
        let wtUrls: string[] = [];
        let nostrUrls: string[] = [];
        try {
          wtUrls = validateWssUrls(
            parseEndpointList(rawWtTrackers),
            "WebTorrent tracker",
          );
          nostrUrls = validateWssUrls(
            parseEndpointList(rawNostrRelays),
            "Nostr relay",
          );
        } catch (err) {
          showError(
            err instanceof Error
              ? err.message
              : "Invalid multi-rendezvous wss:// URL",
            5000,
          );
          return;
        }
        await configurePeerJsMultiRendezvous(orchestrator, this.db, {
          enabled: mrEnabled,
          webtorrentTrackers: wtUrls,
          nostrRelays: nostrUrls,
        });
      }

      await this.render();
      showSuccess("PeerJS settings saved", 3000);
    } catch (error) {
      showError(
        `Error saving PeerJS settings: ${error instanceof Error ? error.message : String(error)}`,
        6000,
      );
    }
  }

  async showRoomQr(room: RoomMeta) {
    const root = this.shadowRoot;
    if (!root) {
      return;
    }

    let url = this._buildRoomUrl(room);
    const baseUrl = this._getShareBaseUrl();
    const orchestrator = this.getOrchestrator();
    const inviteKey = this._roomInviteSecrets.get(room.roomId);
    const mrState = orchestrator?.peerjs?.getMultiRendezvousConfig?.();
    if (baseUrl && (inviteKey || room.hasPassphrase || mrState?.enabled)) {
      try {
        const swarmPeers = (
          orchestrator?.peerjs?.getSwarmBootstrapPeers?.(6) ?? []
        ).filter((id) => id && id !== room.hostPeerId);
        const cfg = orchestrator ? getPeerJsConfig(orchestrator) : null;
        const shareIce =
          (cfg?.iceServers?.length ?? 0) > 0 &&
          (await this._shouldShareIceInJoin());
        const bundle: PeerInviteBundle = {
          v: 1,
          type: "room",
          id: room.roomId,
          host: room.hostPeerId,
          name: room.name,
          ...(inviteKey ? { k: inviteKey } : {}),
          ...(room.hasPassphrase ? { pw: true } : {}),
          ...(this._identityPublic
            ? {
                pubkey: this._identityPublic.publicKey,
                alg: this._identityPublic.alg,
              }
            : {}),
          ...(shareIce && cfg?.iceServers
            ? { ice: cfg.iceServers.slice(0, 8) }
            : {}),
          ...(mrState?.enabled && mrState.trackers.length > 0
            ? { wt: mrState.trackers.slice(0, 6) }
            : {}),
          ...(mrState?.enabled && mrState.relays.length > 0
            ? { nostr: mrState.relays.slice(0, 6) }
            : {}),
          ...(swarmPeers.length > 0 ? { peers: swarmPeers } : {}),
        };
        url = await buildPeerInviteUrl(baseUrl, bundle);
      } catch {
        // Gracefully degrade to legacy room URL
      }
    }
    this._currentRoomUrl = url;

    const group = root.querySelector(
      '[data-info="room-qr-group"]',
    ) as HTMLElement | null;
    const label = root.querySelector('[data-info="room-qr-label"]');
    const urlEl = root.querySelector('[data-info="room-qr-url"]');
    const canvas = root.querySelector(
      '[data-info="room-qr-canvas"]',
    ) as HTMLCanvasElement | null;

    if (group) {
      group.hidden = false;
    }

    if (label) {
      label.textContent = `QR Code — Share to Join "${room.name}"`;
    }

    if (urlEl) {
      urlEl.textContent = url;
    }

    if (canvas) {
      if (this._isDisconnected || !this._getDoc()) {
        return;
      }
      try {
        await QRCode.toCanvas(canvas, url, {
          width: 180,
          margin: 1,
          color: { dark: "#000000", light: "#ffffff" },
        });
      } catch (err) {
        console.error("Room QR code render error:", err);
      }
    }
  }

  async updateConnectionStatus() {
    const root = this.shadowRoot;
    if (!root) {
      return;
    }

    const orchestrator = this.getOrchestrator();
    const statusEl = root.querySelector(
      '[data-info="peerjs-connection-status"]',
    );
    if (!statusEl) {
      return;
    }

    if (!orchestrator) {
      statusEl.textContent = "Not connected.";

      return;
    }

    const connectedPeers =
      orchestrator.peerjs?.connectedPeersSignal?.get() || [];
    const cfg = getPeerJsConfig(orchestrator);
    const roomMembers = (listRooms(orchestrator) ?? []).flatMap(
      (r) => r.members ?? [],
    );
    const peerCards = orchestrator.peerjs?.peerCards;

    const resolvedPeers = connectedPeers.map((id) => {
      const cardName =
        typeof peerCards?.get === "function"
          ? peerCards.get(id)?.name
          : undefined;
      const displayName = resolvePeerDisplayName(id, {
        peerAliases: cfg?.peerAliases,
        roomMembers,
        peerCardName: cardName,
      });
      const hasAlias = Boolean(displayName && displayName !== id);
      return {
        id,
        displayName,
        nodeLabel: hasAlias ? displayName : id.slice(0, 10),
        nodeTitle: hasAlias ? `${displayName} (${id})` : id,
      };
    });

    if (resolvedPeers.length === 0) {
      statusEl.textContent = "Not connected.";
    } else {
      const peers = resolvedPeers.map((p) => p.displayName).join(", ");
      statusEl.textContent = `Connected to: ${peers}`;
    }

    const topoEl = root.querySelector(
      '[data-info="peerjs-swarm-topology"]',
    ) as ShadowClawSwarmTopology | null;
    if (topoEl) {
      const myPeerId = orchestrator.peerjs?.myPeerId || "local";
      topoEl.data = {
        nodes: [
          { id: myPeerId, label: "You", role: "self" },
          ...resolvedPeers.map((p) => ({
            id: p.id,
            label: p.nodeLabel,
            title: p.nodeTitle,
            role: "peer" as const,
          })),
        ],
        edges: resolvedPeers.map((p) => ({
          from: myPeerId,
          to: p.id,
          kind: "direct" as const,
        })),
      };
    }
  }

  async updateQrCode() {
    const root = this.shadowRoot;
    if (
      !root ||
      this._isDisconnected ||
      !this._getDoc() ||
      typeof window === "undefined" ||
      !window.location
    ) {
      return;
    }

    const myPeerIdInput = root.querySelector(
      '[data-setting="peerjs-my-peer-id-input"]',
    ) as HTMLInputElement | null;

    const peerId = myPeerIdInput?.value?.trim() || "";

    const qrGroup = root.querySelector(
      '[data-info="peerjs-qr-group"]',
    ) as HTMLElement | null;

    const canvas = root.querySelector(
      '[data-info="peerjs-qr-canvas"]',
    ) as HTMLCanvasElement | null;

    const qrUrlEl = root.querySelector('[data-info="peerjs-qr-url"]');

    if (!peerId) {
      if (qrGroup) {
        qrGroup.hidden = true;
      }

      this._currentPeerUrl = "";

      return;
    }

    // Build shareable URL: prefer portable ?join= URL when multi-rendezvous is enabled,
    // otherwise keep legacy ?peer=<id> for 100% backwards compatibility.
    const baseUrl = this._getShareBaseUrl();
    let peerUrl = `${baseUrl}?peer=${encodeURIComponent(peerId)}`;
    const orchestrator = this.getOrchestrator();
    const mrEnabled = Boolean(
      orchestrator?.peerjs?.getMultiRendezvousConfig?.()?.enabled,
    );
    if (mrEnabled && baseUrl) {
      try {
        const bundle = await this._buildPortableJoinBundle(peerId);
        peerUrl = await buildPeerInviteUrl(baseUrl, bundle);
      } catch {
        // Gracefully degrade to legacy ?peer=<id>
      }
    }
    this._currentPeerUrl = peerUrl;

    if (qrGroup) {
      qrGroup.hidden = false;
    }

    if (qrUrlEl) {
      qrUrlEl.textContent = peerUrl;
    }

    if (canvas) {
      if (this._isDisconnected || !this._getDoc()) {
        return;
      }
      try {
        await QRCode.toCanvas(canvas, peerUrl, {
          width: 180,
          margin: 1,
          color: { dark: "#000000", light: "#ffffff" },
        });
      } catch (err) {
        console.error("PeerJS QR code render error:", err);
      }
    }
  }

  private _appendTrustedPeerRow(id: string, alias: string) {
    const root = this.shadowRoot;
    const doc = this._getDoc();
    if (!root || !doc) {
      return;
    }

    const list = root.querySelector('[data-info="peerjs-trusted-peers-list"]');
    if (!list) {
      return;
    }

    // Check if ID already exists
    const existing = list.querySelector(`input[data-id="${id}"]`);
    if (existing) {
      return;
    }

    const row = doc.createElement("div");
    row.style.display = "flex";
    row.style.gap = "0.5rem";
    row.style.alignItems = "center";
    row.className = "peerjs-trusted-peer-row";

    const idInput = doc.createElement("input");
    idInput.type = "text";
    idInput.className = "form-input";
    idInput.style.marginBottom = "0";
    idInput.value = id;
    idInput.setAttribute("data-id", id);
    idInput.disabled = true;

    const aliasInput = doc.createElement("input");
    aliasInput.type = "text";
    aliasInput.className = "form-input alias-input";
    aliasInput.style.marginBottom = "0";
    aliasInput.value = alias;
    aliasInput.placeholder = "Alias (optional)";

    const trustEntry = this._trustStore[id];
    const trustLevel = trustEntry?.level ?? "tofu";
    const hasFingerprint = Boolean(trustEntry?.fingerprint);
    let trustLabel = "Unpinned";
    let trustTitle =
      "Unpinned — identity key will be locked on first connection";
    if (trustLevel === "pinned") {
      trustLabel = "Pinned";
      trustTitle = "Pinned — cryptographic identity locked from invite link";
    } else if (trustLevel === "verified") {
      trustLabel = "Verified";
      trustTitle = "Verified — cryptographic identity verified out-of-band";
    } else if (trustLevel === "blocked") {
      trustLabel = "Blocked";
      trustTitle = "Blocked — connections from this peer are rejected";
    } else if (hasFingerprint) {
      trustLabel = "First Use";
      trustTitle =
        "Trust on first use — identity locked from first connection (not pre-pinned via invite link)";
    }

    const badge = doc.createElement("span");
    badge.className = "peerjs-trust-badge";
    badge.setAttribute("data-trust-level", trustLevel);
    badge.textContent = trustLabel;
    badge.title = trustTitle;
    badge.setAttribute("aria-label", trustTitle);

    const removeBtn = doc.createElement("button");
    removeBtn.type = "button";
    removeBtn.className = "save-btn save-btn--danger";
    removeBtn.style.padding = "0.25rem 0.5rem";
    removeBtn.style.fontSize = "0.75rem";
    removeBtn.style.whiteSpace = "nowrap";
    removeBtn.style.height = "38px";
    removeBtn.textContent = "Remove";
    removeBtn.addEventListener("click", () => {
      row.remove();
    });

    row.appendChild(idInput);
    row.appendChild(aliasInput);
    row.appendChild(badge);
    row.appendChild(removeBtn);

    list.appendChild(row);
  }

  private _buildRoomUrl(room: RoomMeta): string {
    const params = new URLSearchParams({
      room: room.roomId,
      host: room.hostPeerId,
      name: room.name,
    });

    const baseUrl =
      typeof window !== "undefined" && window.location
        ? `${window.location.origin}${window.location.pathname}`
        : "";

    return `${baseUrl}?${params.toString()}`;
  }

  private _trustedPeerOptions(): Array<{ id: string; label: string }> {
    const orchestrator = this.getOrchestrator();
    const cfg = orchestrator ? getPeerJsConfig(orchestrator) : null;
    if (!cfg) {
      return [];
    }

    return cfg.trustedPeerIds.map((id) => {
      const alias = findPeerAlias(id, cfg.peerAliases);
      const label = alias ? `${alias} (${id.substring(0, 8)})` : id;

      return { id, label };
    });
  }
}

defineElement(elementName, ShadowClawPeerJs);
