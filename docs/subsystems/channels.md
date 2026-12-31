# Channel System

> A pluggable registry pattern that maps conversation group IDs to channel
> implementations, enabling multi-channel support.

**Source:** `src/subsystems/channels/channel-registry.ts` · `src/subsystems/channels/browser-chat.ts` · `src/subsystems/channels/telegram.ts` · `src/subsystems/channels/imessage.ts` · `src/subsystems/channels/peerjs.ts` · `src/core/router.ts`

## Built-in Channels

| Channel  | Type       | Prefix  | Source                                    | Purpose                               |
| -------- | ---------- | ------- | ----------------------------------------- | ------------------------------------- |
| Browser  | `browser`  | `br:`   | `src/subsystems/channels/browser-chat.ts` | In-browser chat UI                    |
| PeerJS   | `peerjs`   | `peer:` | `src/subsystems/channels/peerjs.ts`       | WebRTC P2P via PeerJS data channels   |
| Room     | `room`     | `room:` | `src/subsystems/channels/room.ts`         | Multi-peer WebRTC group collaboration |
| Telegram | `telegram` | `tg:`   | `src/subsystems/channels/telegram.ts`     | Telegram Bot API integration          |
| iMessage | `imessage` | `im:`   | `src/subsystems/channels/imessage.ts`     | iMessage bridge via HTTP service      |

## Architecture

```mermaid
graph LR
  UI["Browser Chat UI"] --> BC["BrowserChatChannel<br>prefix: 'br:'"]
  BC --> Registry["ChannelRegistry<br>prefix → Channel map"]
  Registry --> Router["Router<br>route by groupId prefix"]
  Router --> BC
  Future["Future Channel<br>prefix: 'ext:'"] -.-> Registry
```

## Channel Registry

**File:** `src/subsystems/channels/channel-registry.ts`

The `ChannelRegistry` maps groupId prefixes to `Channel` implementations.

**API:**

| Method                             | Purpose                                                           |
| ---------------------------------- | ----------------------------------------------------------------- |
| `register(prefix, channel, badge)` | Register a channel with a unique prefix and UI badge label        |
| `find(groupId)`                    | Find the channel owning a groupId (longest-prefix-first matching) |
| `get(prefix)`                      | Get a channel by exact prefix                                     |
| `getBadge(groupId)`                | Get the UI badge label for a groupId                              |
| `prefixes()`                       | List all registered prefixes                                      |
| `startAll()` / `stopAll()`         | Lifecycle control for all channels                                |
| `onMessage(handler)`               | Register inbound message handler on all channels                  |

**Prefix matching:** Entries are sorted by prefix length (longest-first) so that more specific prefixes match before less specific ones.

## Channel Interface

```ts
// From src/subsystems/channels/types.ts
interface Channel {
  type: string; // Fixed channel type identifier
  submit(text: string, groupId: string): void; // Called when user sends a message
  send(groupId: string, text: string): void; // Send a response to the channel's UI
  setTyping(groupId: string, typing: boolean): void;
  setActiveGroup(groupId: string): void;
  getActiveGroup(): string;
  onMessage(cb: (msg: InboundMessage) => void): void;
  onDisplay(cb: (groupId: string, text: string) => void): void;
  onTyping(cb: (groupId: string, typing: boolean) => void): void;
}
```

## Browser Chat Channel

**File:** `src/subsystems/channels/browser-chat.ts` (prefix: `br:`)

The primary channel that bridges the in-browser chat UI with the orchestrator.

| Property/Method              | Purpose                                                                                  |
| ---------------------------- | ---------------------------------------------------------------------------------------- |
| `type: "browser"`            | Fixed channel type identifier                                                            |
| `submit(text, groupId)`      | Constructs `InboundMessage` with ULID, timestamp, channel type, invokes message callback |
| `send(groupId, text)`        | Sends response to UI for display                                                         |
| `setTyping(groupId, typing)` | Shows/hides typing indicator                                                             |
| `setActiveGroup(groupId)`    | Tracks which conversation is displayed                                                   |
| `getActiveGroup()`           | Returns active conversation ID                                                           |
| `onMessage(cb)`              | Register handler for user-submitted messages                                             |
| `onDisplay(cb)`              | Register handler for response display                                                    |
| `onTyping(cb)`               | Register handler for typing indicator                                                    |

## PeerJS & Room Channels

**Files:** `src/subsystems/channels/peerjs.ts` (prefix: `peer:`) and `src/subsystems/channels/room.ts` (prefix: `room:`)

Enable peer-to-peer and multi-peer group chat over WebRTC DataChannels using PeerJS.

- **Chunked File Transfers:** Files and attachments are streamed across WebRTC DataChannels in 15 KB binary chunks (`FILE_CHUNK_SIZE = 15360`, keeping msgpack frames safely under PeerJS's 16,300 MTU) using `__file_header` and `__file_chunk` protocol frames with backpressure (`FILE_BUFFER_DRAIN_THRESHOLD = 65536`). Received chunks are assembled in OPFS/memory and persisted to the target group workspace directory.
- **Compact `?join=` Invite Bundles & Legacy Compatibility:** `src/utils/peer-invite.ts` encodes/decodes versioned `?join=<gz|raw>.<base64url>` bundles (with optional 32-byte / 256-bit PQ-safe rendezvous secret `k`, identity public key, mutual-acceptance `token`, custom signaling `server`, opt-in `ice` STUN/TURN servers, opt-in `wt` WebTorrent trackers, `nostr` relays, and up to 8 living swarm bootstrap `peers`). `resolveShareBaseUrl` prefers a configured public `https://` `branding.siteUrl` (e.g. GitHub Pages) when sharing from loopback/LAN hosts, falling back to the current origin otherwise. `src/components/shadow-claw/utils/process-join-query-param.ts` handles `?join=` on boot with explicit consent dialogs before switching signaling servers, applying shared ICE/TURN servers (never displaying raw credentials), or enabling multi-rendezvous fallback, bootstraps living swarm peers, and surfaces offline-peer timeout warnings, while legacy `?peer=` and `?room=&host=&name=` handlers remain 100% supported.
- **Mutual-Acceptance Invite Tokens:** `PeerInviteTokenStore` (`src/subsystems/channels/peer-invite-tokens.ts`) issues scoped, expiring, single- or multi-use tokens carried in DataChannel connection metadata so locked hosts (non-empty `trustedPeerIds`) can admit invited peers symmetrically.
- **Custom ICE / STUN / TURN Servers:** Configured in **Settings → PeerJS**, persisted under `CONFIG_KEYS.PEERJS_ICE_SERVERS`, and forwarded to `PeerJsChannel` even when using the default PeerJS cloud signaling host.
- **Serverless QR SDP & Channel Pairing:** `src/subsystems/channels/serverless-sdp.ts` minifies SDP, bounds ICE gathering, packs `type: "sdp"` `?join=` bundles (with optional PQ-safe `psk-256` encryption), splits large payloads into multi-frame `SCQR1:` QR codes, and formats/extracts `SC-SDP-INVITE:` markers for `tg:`, `im:`, Bluesky, or clipboard exchange. `<shadow-claw-qr-scanner>` (`src/components/common/shadow-claw-qr-scanner/`) supports native `BarcodeDetector` camera scanning, pluggable lazy fallback decoders, image upload, manual paste, ARIA `role="status"` frame progress, and `Escape` cleanup.
- **Gossip Signaling Relay & LAN mDNS Discovery:** `PeerJsChannel` handles trust-gated, TTL-bounded (`1..3`), deduplicated `mesh/signal-relay` notifications (`src/subsystems/channels/peer-protocol.ts`) so connected peers A↔B and B↔C can broker direct A↔C WebRTC handshakes. For local networks, `shadow-claw server --mdns` lazily loads `src/server/mdns-discovery.ts` (`_shadowclaw._tcp.local`, UDP multicast, zero browser bundle leakage).
- **Direct UI File Sharing:** The user interface exposes direct peer file transmission from both the Files browser (`<shadow-claw-files>` via `.files__send-peer`) and File Viewer modal (`<shadow-claw-file-viewer>` via `.modal-share-peer-btn`). Calling `orchestratorStore.sendFileToPeer(filePath)` controls typing indicators during transfer, dispatches through `router.send(groupId, "", [attachment])`, and writes the attachment card to the sender's local conversation history.
- **Agent Peer Discovery & Autonomous Transfer:** CLI agents and browser peers can query connected peers via `list_peers`, exchange messages via `prompt_peer`, and transmit files programmatically via `send_file` (or CLI `shadow-claw send-file <file> --client <peerId>`). For an end-to-end CLI workflow, see [CLI Peer-to-Peer File Transfer](cli.md#step-by-step-transferring-files-between-cli-peers).
- **A2UI v1.0 Surface Exchange:** PeerJS exchanges A2UI v1.0 surfaces, actions, RPC messages, and errors as `application/a2ui+json` A2A `DataPart` payloads while decoding legacy `{ kind: "a2ui" }` / `"a2ui-action"` parts indefinitely, and advertises `https://a2ui.org/a2a-extension/a2ui/v1.0` in its `AgentCard` (`src/subsystems/channels/peer-agent-card.ts`).

### Shared Synced Folders (`folder/*`)

**Files:** `src/db/shared-folders.ts` · `src/subsystems/channels/folder-sync.ts` · `src/subsystems/channels/peer-protocol.ts` · `src/subsystems/channels/room-manager.ts`

- **Zero-Migration Persistence:** `SharedFolderMeta[]` records are stored under `CONFIG_KEYS.SHARED_FOLDERS` (`"shared_folders"`) in both IndexedDB (browser) and SQLite (headless CLI), leaving `DB_VERSION` unchanged. Local paths are validated against `..` traversal and default ignore patterns exclude `.git/**`, `.shadowclaw-sync/**`, and `*.tmp`.
- **Dual-Runtime Sync Engine (`FolderSyncManager`):** Computes 3-way SHA-256 manifest diffs (`computeThreeWayDiff`) against a persisted snapshot, enforces `isSafeSharedRelativePath` and `shouldIgnorePath`, transfers deltas in chunked base64 frames over `folder/*` notifications (`FOLDER_METHOD`: `INVITE`, `CONNECT`, `DISCONNECT`, `MANIFEST`, `DIFF_REQUEST`, `BLOB_REQUEST`, `BLOB_CHUNK`, `DELETE`, `ACK`), and resolves conflicts via `keep-both`, `auto-merge` (3-way text merge falling back to conflict copies), `lww`, or `manual` policies. Works identically against OPFS directory handles and Node `NodeFsDirectoryHandle`.
- **Trust-Gated Transport & Room Broadcast:** `PeerJsChannel` exposes `setFolderNotificationHandler` / `sendFolderNotification` for trusted `folder/*` dispatch, and `RoomManager.broadcastFolder()` fans out folder notifications across active room members.
- **Connect/Disconnect Lifecycle & Agent Tools:** Disconnecting pauses sync immediately while preserving local files and the last-synced snapshot. Unsharing (`FolderSyncManager.unshare()`) broadcasts `folder/disconnect`, removes the folder registration and sync state, and keeps all local files intact. Agents manage shared folders via 8 built-in tools (`create_shared_folder`, `share_folder_link`, `connect_shared_folder`, `disconnect_shared_folder`, `unshare_shared_folder`, `list_shared_folders`, `sync_shared_folder`, `resolve_shared_folder_conflict`), with mutating lifecycle tools guarded during scheduled tasks (`SCHEDULED_TASK_BLOCKED_TOOLS`).
- **`Chat` Share Cards & `Files` Management UI:** `?join=` folder links in `Chat` render as accessible, XSS-safe share cards (`src/components/shadow-claw-chat/utils/shared-folder-card.ts`, with an A2UI v1.0 card builder and **Connect & Sync** / **Open in Files** actions). In `Files`, `<shadow-claw-shared-folders-panel>` displays connected/disconnected badges, **Connect / Disconnect** (`aria-pressed`), **Sync Now**, **Share Link**, a **Peers & Conflicts** `<dialog>` with focus restoration, a per-folder **Conflict Policy** selector (`keep-both`, `auto-merge`, `lww`, `manual`), an inline unified diff viewer (`src/utils/text-diff.ts`), and **Unshare** (with confirmation dialog that stops sharing without deleting local files), while directory rows expose `.files__share-folder` (keeping `.files__send-peer` strictly on non-directory files).

### Voice, Video Chat & Screenshare (`call/*`, `room/call-*`)

**Files:** `src/subsystems/channels/peer-media.ts` · `src/subsystems/channels/peer-agent-card.ts` · `src/components/shadow-claw-call-stage/`

- **Consent-Before-Answer Signaling:** `CALL_METHOD` (`call/invite`, `call/accept`, `call/decline`, `call/hangup`, `call/media-state`, `call/renegotiate`, `room/call-join`, `room/call-leave`, `room/call-roster`) layers over trust-gated PeerJS DataChannels (dispatched before `room/*`). `PeerJsChannel` never auto-answers `peer.on("call")` and immediately closes untrusted `MediaConnection`s.
- **Media Engine & Shared Audio Bus:** `PeerMediaManager` manages `idle` → `outgoing`/`incoming` → `active` → `ended` state, applies `echoCancellation`/`noiseSuppression`/`autoGainControl` defaults, degrades gracefully to listen-only if capture is denied, switches screenshare tracks via `RTCRtpSender.replaceTrack` with `ended` cleanup, enforces `DEFAULT_ROOM_VIDEO_CAP = 6` with audio-only fallback, and routes remote audio through `AudioHost`'s `"call"` bus (`CallAudioBusBridge`) with graceful native `<audio>`/`<video>` fallback.
- **Floating / PiP / Fullscreen Stage:** `<shadow-claw-call-stage>` uses `floating-window-controls.ts` (`<dialog popover="manual">`), is draggable via its titlebar chrome (including drag-to-restore from maximized and double-click maximize toggle) and 8-directionally resizable (`280×220` minimum, expanded coarse-pointer hit targets), renders screenshares with `object-fit: contain` so text isn't cropped, minimizes to a persistent bottom-left PiP tray while navigating between `Chat` and `Files`, exposes `role="alert"` incoming call banners, `aria-pressed` toggles, 44×44 px coarse-pointer touch targets, and a persistent **"Agent in call"** badge whenever `agentInCall` is enabled.
- **Audible Ringing & Local Browser Notifications:** `CallAlertController` (`src/subsystems/notifications/call-alerts.ts`) loops the bundled, offline-precached `assets/audio/ringtone.wav` (or a custom URL / uploaded audio file up to 2 MB) on incoming calls with autoplay `NotAllowedError` gesture retry and Web Audio dual-tone synthesis fallback, synthesizes a softer outgoing ringback tone while calling, and fires local Browser Notifications API alerts once per `callId` when permission is granted (no Push server or VAPID required). Configured in **Settings → Notifications**.
- **AgentCard Capabilities & Privacy Tools:** `buildAgentCard()` advertises `CALL_MEDIA_EXTENSION_URI` (defaulting to `media: false` in headless CLI mode, keeping `A2UI_A2A_EXTENSION_URI` first). Agents interact strictly via consent-guarded tools (`get_call_status`, `propose_call`, `share_call_invite`, `end_call`).

### Opt-In Multi-Rendezvous & Content-Addressed Resolver

**Files:** `src/subsystems/channels/peer-transport-adapter.ts` · `src/subsystems/channels/content-resolver.ts` · `src/subsystems/channels/webtorrent-tracker-signaling.ts` · `src/subsystems/channels/nostr-signaling.ts` · `src/subsystems/channels/multi-rendezvous.ts`

- **PeerJS-First Adapter Boundary:** `PeerTransportAdapter` lets opt-in signaling adapters plug in cleanly without replacing `PeerJsChannel`. Multi-rendezvous is **disabled by default** in **Settings → PeerJS** so zero third-party signaling traffic occurs on boot.
- **WebTorrent & Nostr `wss://` Adapters:** Pure TypeScript ESM clients (zero external deps) derive opaque 20-byte `SHA-256` topics (`deriveRendezvousInfoHash`), reject non-`wss://` endpoints, encrypt payloads end-to-end via `peer-kex.ts` (`psk-256` or hybrid PQ `mlkem768-x25519` / `ecdh-p384` fallback), and sign Nostr envelopes via `peer-identity.ts`.
- **Multi-Rendezvous Race, Community Defaults & Network Roaming:** `MultiRendezvousCoordinator` races primary PeerJS alongside opt-in adapters and closes losing sockets cleanly; `resolveEffectiveRendezvousEndpoints` supplies built-in community defaults (`DEFAULT_WEBTORRENT_TRACKERS` / `DEFAULT_NOSTR_RELAYS`) when enabled with blank lists (also loadable via **Load Community Defaults** in Settings → PeerJS); `buildResilientIceServers` merges multi-STUN defaults; and `PeerJsChannel` automatically falls back in-memory to public PeerJS (`0.peerjs.com`) after repeated failures on an unreachable custom/local signaling server, re-dialing known swarm peers and recovering on `online` / connection changes. `MeshRelayFallback` routes encrypted frames through cone-NAT helper peers.
- **Mandatory Identity Binding, 1-on-1 & Room Encryption:** On boot, `loadChannelConfigurations()` enables mandatory `peer/identity-hello` / `peer/identity-verify` challenge–response binding backed by `PeerTrustStore` (unified with signed WebTorrent `scSig` and Nostr `sig` `fromFingerprint` verification). Both 1-on-1 `peer:` invites (optional **Connection Password**) and multi-party rooms (optional **Room Password**) auto-generate a 256-bit PQ-safe key and accept an optional PBKDF2 passphrase (`pw: true` flag in `?join=`, never in the URL) for HMAC admission proofs, layer-2 `AES-256-GCM` encryption (`peer/encrypted` and `room/encrypted`), derived WebTorrent/Nostr rendezvous topics, and optional WebRTC Encoded Transform call frame encryption.
- **Content-Addressed Resolver:** `GossipContentResolver` uses compact Bloom filters (`SimpleBloomFilter`) and per-hash `content/query`/`content/have` gossip, verifies SHA-256 on fetched payloads, and delegates to optional DHT backbones when attached. See [Local & Public-IP-Free P2P Guide](../guides/local-p2p.md).

### Optional Node-Only Backbone (`--dht`, `--holepunch`), Package Cache & Swarm Topology

**Files:** `src/server/libp2p-backbone.ts` · `src/server/holepunch-bridge.ts` · `src/server/routes/pkg-cache.ts` · `src/components/settings/shadow-claw-swarm-topology/`

- **Browser Edge Bridge (`dht/*`):** `DHT_METHOD` (`dht/find-providers`, `dht/provide`, `dht/providers-result`) routes over trust-gated PeerJS DataChannels so browser peers can leverage connected CLI/local super-peers.
- **Optional Node Plugins:** `--dht` lazily imports `src/server/libp2p-backbone.ts` (`js-libp2p` implementing `ContentResolver`), and `--holepunch` lazily imports `src/server/holepunch-bridge.ts` (`hyperswarm`/`hyperdht`). Zero static imports ensure zero browser bundle leakage.
- **Package Cache Mirror & Seeding:** `GET /pkg-cache/:distro/:sha256` (`alpine` / `debian`) verifies SHA-256 digests with three-tier fallback (local disk → `ContentResolver` peers → allowlisted upstream mirror) alongside `seedArtifactsWithContentResolver()` for model/recipe seeding. These are server/foundational building blocks: local/LAN HTTP model sharing is live via `/model-cache/*` and **Settings → Storage → Shared Model Cache**, whereas automatic browser-to-browser WebRTC P2P streaming for WebVM packages (`apk`/`apt`) and downloaded model weights is not yet wired into the WebVM/model download loops.
- **Swarm Topology Inspector & Proactive Dialing:** `<shadow-claw-swarm-topology>` renders a lightweight, pure-SVG, ARIA-accessible graph in **Settings → PeerJS** showing self, direct peers, relays, folder sync links, active calls, and DHT/seeder roles. Both **Connection Status** and **Swarm Topology** resolve full peer aliases (trusted alias → room member alias → `AgentCard` name → truncated fallback when no alias exists) with SVG `<title>` hover tooltips. Clicking a **Connect to Trusted Peers** chip or switching into a `peer:` / `room:` conversation proactively calls `PeerJsChannel.connectPeer()` so DataChannels and the topology graph connect immediately.

## Telegram Channel

**File:** `src/subsystems/channels/telegram.ts` (prefix: `tg:`)

Bridge to Telegram bots via the Bot API. Conversations are mapped to Telegram chat IDs.

- **Auto-trigger:** Agent invokes on inbound messages (unless restricted by settings).
- **Settings:** Bot token and allowed chat ID list configured in UI.
- **Built-in commands:** `/chatid` and `/ping` always available for authorization flow.

## iMessage Channel

**File:** `src/subsystems/channels/imessage.ts` (prefix: `im:`)

Bridge to iMessage conversations via an HTTP relay service.

- **Bridge contract:** REST endpoints for `/messages`, `/messages/send`, `/messages/typing`.
- **Auth:** Bearer token and optional API key headers.
- **Auto-trigger:** Agent invokes on inbound messages from authorized conversations.
- **Message format:** Expects `chatId`, sender info, `text` content, and optional `guid`.

## Router

**File:** `src/core/router.ts`

Routes outbound messages and typing indicators to the correct channel:

```ts
send(groupId: string, text: string): void     // Route response to owning channel
setTyping(groupId: string, typing: boolean): void // Route typing status to owning channel
```

**Formatting helpers** (static methods):

- `formatOutbound(rawText)` — Strip `<internal>...</internal>` XML tags from agent output
- `formatMessagesXml(messages)` — Convert messages to XML format for agent context

## Data Flow

```mermaid
sequenceDiagram
  participant User
  participant UI as Chat UI
  participant Ch as BrowserChatChannel
  participant Reg as ChannelRegistry
  participant O as Orchestrator
  participant R as Router

  User->>UI: Types message
  UI->>Ch: submit(text, groupId)
  Ch->>O: messageCallback(InboundMessage)
  O->>O: enqueue → processQueue → invokeAgent
  O->>R: send(groupId, text)
  R->>Reg: find(groupId)
  Reg-->>R: BrowserChatChannel
  R->>Ch: send(groupId, text)
  Ch->>UI: displayCallback(text)
```

## Registration

Channels are registered during orchestrator initialization:

```ts
const registry = new ChannelRegistry();
registry.register("br:", browserChatChannel, "Browser");
// Future: registry.register("ext:", externalChannel, "External");
```

## Adding a New Channel

See the [Adding a Channel](../guides/adding-a-channel.md) guide.
