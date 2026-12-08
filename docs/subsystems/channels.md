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

- **Chunked File Transfers:** Files and attachments are streamed across WebRTC DataChannels in 64 KB binary chunks (`FILE_CHUNK_SIZE = 65536`) using `__file_header` and `__file_chunk` protocol frames. Received chunks are assembled in OPFS/memory and persisted to the target group workspace directory.
- **Direct UI File Sharing:** The user interface exposes direct peer file transmission from both the Files browser (`<shadow-claw-files>` via `.files__send-peer`) and File Viewer modal (`<shadow-claw-file-viewer>` via `.modal-share-peer-btn`). Calling `orchestratorStore.sendFileToPeer(filePath)` controls typing indicators during transfer, dispatches through `router.send(groupId, "", [attachment])`, and writes the attachment card to the sender's local conversation history.
- **Agent Peer Discovery & Autonomous Transfer:** CLI agents and browser peers can query connected peers via `list_peers`, exchange messages via `prompt_peer`, and transmit files programmatically via `send_file` (or CLI `shadow-claw send-file <file> --client <peerId>`). For an end-to-end CLI workflow, see [CLI Peer-to-Peer File Transfer](cli.md#step-by-step-transferring-files-between-cli-peers).
- **A2UI v1.0 Surface Exchange:** PeerJS exchanges A2UI v1.0 surfaces, actions, RPC messages, and errors as `application/a2ui+json` A2A `DataPart` payloads while decoding legacy `{ kind: "a2ui" }` / `"a2ui-action"` parts indefinitely, and advertises `https://a2ui.org/a2a-extension/a2ui/v1.0` in its `AgentCard` (`src/subsystems/channels/peer-agent-card.ts`).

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
