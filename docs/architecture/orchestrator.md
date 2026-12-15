# Orchestrator & State Machine

> The orchestrator is the brain of ShadowClaw's main thread — a state machine
> that coordinates conversations, the agent worker, task scheduling, and UI updates.

**Source:** `src/core/orchestrator/orchestrator.ts` · `src/core/orchestrator/` · `src/stores/orchestrator.ts`

## State Machine

The orchestrator maintains three states:

```mermaid
stateDiagram-v2
  [*] --> idle
  idle --> thinking : invokeAgent() / compactContext()
  thinking --> responding : streaming-start (SSE text begins)
  responding --> thinking : streaming-end (tool calls incoming)
  thinking --> idle : response (final text delivered)
  responding --> idle : streaming-done (final streamed text)
  thinking --> idle : error / cancel
  responding --> idle : error / cancel
```

| State        | Meaning                                                 |
| ------------ | ------------------------------------------------------- |
| `idle`       | No invocation in progress; ready for new requests       |
| `thinking`   | Agent is processing (LLM calls or tool execution)       |
| `responding` | Streaming LLM response in flight (text chunks arriving) |

## Message Queue

The orchestrator maintains a **FIFO queue** for inbound messages:

```mermaid
flowchart LR
  A[Channel sends message] --> B{Has trigger pattern?}
  B -->|yes| C[Save to IndexedDB]
  C --> D[Push to messageQueue]
  D --> E{processing === false?}
  E -->|yes| F[Pop first message]
  F --> G[processing = true]
  G --> H[invokeAgent]
  H --> I[processing = false]
  I --> E
  E -->|no| J[Wait for current to finish]
```

## Invoke Flow

`invokeAgent(db, groupId, triggerContent)` is the main entry point for agent invocation:

1. **Set state to `thinking`**, emit typing event
2. **Load group memory** — read `MEMORY.md` from the group's OPFS workspace
3. **Resolve effective model/provider and output token budget** — apply conversation pinning (`pinnedProvider`, `pinnedModel`) and optional conversation `pinnedMaxTokens` override, then clamp by model max output limit
4. **Build system prompt** via `buildSystemPrompt(assistantName, memory, activeTools)`
5. **Build dynamic context** — fetch last 200 messages, call `buildDynamicContext()` with:
   ```text
   availableBudget = contextLimit − systemPromptTokens − maxOutputTokens
   ```
6. **Emit `context-usage` event** for UI progress bar
7. **Auto-compact check** — if `usagePercent > 80%` AND messages were truncated AND >10 messages total: queue compaction via `queueMicrotask()`
8. **Route to provider:**
   - **Prompt API:** Route through `invokeWithPromptApi()` (main thread, no worker)
   - **All others:** Send `invoke` message to worker

When an invocation path needs to run a subagent from the main-thread provider flows, `dispatchSubagentInvoke()` centralizes provider routing (`prompt_api`, `litert_lm_browser`, `transformers_js_browser`, or worker-backed providers) and validates browser-provider availability before execution.

### Worker invoke payload

```ts
{
  type: "invoke",
  payload: {
    groupId,         // Conversation ID (e.g., "br:main")
    messages,        // Dynamically windowed message array
    systemPrompt,    // Full system instructions + memory
    apiKey,          // Provider API key (decrypted)
    model,           // Selected model ID
    maxTokens,       // Effective output token limit after conversation override + model clamp
    maxIterations,   // Tool-use loop limit (user-configurable, 1–200)
    provider,        // Effective provider ID
    providerHeaders, // Runtime request headers (provider-aware)
    providerRuntimeOverrides, // Conversation-level runtime overrides
    subagentModelSelectionMode, // "automatic" | "manual"
    subagentPinnedProvider, // Optional when mode is manual
    subagentPinnedModel, // Optional when mode is manual
    storageHandle,   // Optional OPFS directory handle
    enabledTools,    // Array of ToolDefinition objects
    streaming,       // Boolean: enable SSE streaming?
    isScheduledTask, // Boolean: recursion guard flag
  }
}
```

## Compact Flow

Context compaction summarizes the conversation to free token budget:

1. Check API key availability
2. Check state is `idle` (no concurrent invocations)
3. Load memory and active tools
4. Build context (same as invoke)
5. Route to Prompt API or worker `compact` message
6. Worker generates summary → sends `compact-done`
7. `handleCompactDone()`: clear all messages, save summary as new message, set state `idle`

## System Prompt Assembly

`buildSystemPrompt(assistantName, memory, tools)` concatenates:

1. **Identity** — "You are [assistantName], a personal AI assistant..."
2. **Tool list** — Tool names + concise first-sentence briefs (extracted via `extractToolBrief()` in `src/utils/extract-tool-brief.ts` so parenthesized abbreviations such as `e.g.` do not truncate descriptions)
3. **Guidelines** — Conciseness, proactive tool use, memory updates, task scheduling
4. **Tool usage strategy:**
   - Prefer `read_file` over bash for reading (supports `paths` array for batch reads)
   - Use `patch_file` for targeted edits (safer than sed)
   - Use `javascript` for computations (single expressions evaluate automatically; multi-statement blocks use `return`)
   - Git merge instructions (read_file + write_file, never bash/sed)
   - `fetch_url` with `use_git_auth: true` for Git hosts
5. **Shell fallback tips** — grep -r, sed -i, find (no -exec), jq
6. **Memory section** — Contents of `MEMORY.md` (if it exists)
7. **System prompt override** — From active tool profile (if set)

## Worker Message Handling

The orchestrator dispatches all worker messages through `handleWorkerMessage(db, msg)`:

| Message Type              | Action                                                                                                                                                                      |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `response`                | Persist to DB, emit to router, set state `idle`                                                                                                                             |
| `streaming-start`         | Set state `responding`, emit event                                                                                                                                          |
| `streaming-chunk`         | Forward to UI (store accumulates chunks)                                                                                                                                    |
| `intermediate-response`   | Persist text as permanent bubble (before tool calls)                                                                                                                        |
| `streaming-end`           | Set state `thinking` (tool calls coming)                                                                                                                                    |
| `streaming-done`          | Emit event, set state `idle`                                                                                                                                                |
| `streaming-error`         | Emit error event                                                                                                                                                            |
| `error`                   | Deliver error response prefixed with "⚠️ Error:"; may emit `provider-help` for provider-specific remediation                                                                |
| `typing`                  | Emit typing event to router                                                                                                                                                 |
| `tool-activity`           | Emit event; trigger `file-change` on write_file/bash completion                                                                                                             |
| `task-created`            | Check recursion guard → sync to server → save to DB                                                                                                                         |
| `update-task`             | Check recursion guard → sync to server → update DB                                                                                                                          |
| `delete-task`             | Check recursion guard → delete from server → delete from DB                                                                                                                 |
| `token-usage`             | Emit for UI stats                                                                                                                                                           |
| `thinking-log`            | Emit for debug sidebar                                                                                                                                                      |
| `compact-done`            | Clear messages, save summary, set state `idle`                                                                                                                              |
| `model-download-progress` | Emit for Transformers.js / Prompt API model download UI                                                                                                                     |
| `vm-status`               | Update `vmStatus`, emit event                                                                                                                                               |
| `vm-terminal-*`           | Forward to terminal component via events (and update `orchestrator.vmBootMode` on `vm-terminal-closed` when `payload.bootMode` is present, e.g. `"disabled"` on shell exit) |
| `vm-x11-connection`       | Emit `vm-x11-connection` with transferred `MessagePort` for lazy `<shadow-claw-x11-window>` mounting                                                                        |
| `vm-x11-request`          | Emit `vm-x11-request` for `handleOrchestratorX11Request` (`<shadow-claw-x11-window>`), replying via `respondX11Request`                                                     |
| `vm-stage-files-result`   | Resolve pending `stageFilesToVM()` promise with staged guest file paths and `file://` URIs                                                                                  |
| `vm-workspace-synced`     | Emit `file-change` event                                                                                                                                                    |
| `open-file`               | Emit for file viewer                                                                                                                                                        |
| `show-toast`              | Call `showToast()` helper                                                                                                                                                   |
| `send-notification`       | Check recursion guard → POST `/push/broadcast`                                                                                                                              |

## EventBus

Simple event emitter for orchestrator-to-UI communication:

| Event                                    | When emitted                                                         |
| ---------------------------------------- | -------------------------------------------------------------------- |
| `ready`                                  | Orchestrator initialized                                             |
| `state-change`                           | State transitioned                                                   |
| `message`                                | New message received/created                                         |
| `typing`                                 | Typing indicator toggled                                             |
| `tool-activity`                          | Tool execution started/finished                                      |
| `context-usage`                          | Token budget stats updated                                           |
| `streaming-start/chunk/end/done`         | SSE lifecycle events                                                 |
| `vm-status`                              | VM status changed                                                    |
| `vm-terminal-opened/closed/output/error` | Terminal session events                                              |
| `vm-x11-connection`                      | Guest X11 `MessagePort` stream ready for `<shadow-claw-x11-window>`  |
| `vm-x11-request`                         | Worker X11 RPC request (`list`, `screenshot`, `interact`, `wait`)    |
| `vm-x11-backdrop-change`                 | X11 desktop backdrop toggle updated in Settings → WebVM              |
| `vm-x11-keyboard-change`                 | Persisted X11 keyboard runtime overrides updated in Settings → WebVM |
| `vm-x11-keyboard-toggle`                 | Direct X11 on-screen keyboard toggle requested from Settings → WebVM |
| `file-change`                            | Workspace file system changed                                        |
| `context-compacted`                      | Context summarized                                                   |
| `task-change`                            | Task created/updated/deleted                                         |
| `model-download-progress`                | In-browser model downloading (Transformers.js / Prompt API)          |
| `provider-help`                          | Provider-specific setup/help dialog hint (e.g., local runtimes)      |

## Conversation Isolation

All per-conversation state is scoped to `groupId`:

- Messages, streaming text, typing indicator, tool activity, activity log
- Unread indicators via `_unreadGroupIds` Set
- Context usage stats

**Switching conversations** (`setActiveGroup(groupId)`):

- Resets all transient state (streaming, typing, activity)
- Loads message history for new group asynchronously
- Guards against stale async results — if active group changes mid-query, returned messages are discarded

## Scheduler Integration

The orchestrator creates a `TaskScheduler` instance at `init()`:

```mermaid
flowchart TD
  A[Cron tick every 60s] --> B{Task due?}
  B -->|yes| C[Add groupId to schedulerTriggeredGroups]
  C --> D[Invoke agent with SCHEDULED TASK prefix]
  D --> E{Task creates/modifies tasks?}
  E -->|yes| F[BLOCKED — warning toast]
  E -->|no| G[Normal execution]
  G --> H[Remove groupId from guard set]
  F --> H
```

**Recursion guard:** When a scheduled task runs, the orchestrator blocks:

- `task-created`, `update-task`, `delete-task` — prevents task cascade
- `send-notification` — prevents infinite push → task → push loops

Both client-side scheduler and server-side push triggers use the same guard set.

## Terminal Bridge

The orchestrator provides wrapper methods for VM terminal communication:

| Method                              | Worker Message       |
| ----------------------------------- | -------------------- |
| `openTerminalSession(groupId)`      | `vm-terminal-open`   |
| `sendTerminalInput(data)`           | `vm-terminal-input`  |
| `resizeTerminalSession(cols, rows)` | `vm-terminal-resize` |
| `closeTerminalSession(groupId)`     | `vm-terminal-close`  |
| `syncTerminalWorkspace(groupId)`    | `vm-workspace-sync`  |
| `flushTerminalWorkspace(groupId)`   | `vm-workspace-flush` |

## Public API

The orchestrator follows a modular, functional utility architecture. The `Orchestrator` instance acts primarily as a state container and is passed as a dependency to independent operational functions.

Key operations include:

- **Invocation & Context:** `invokeAgent`, `compactContext`, `stopCurrentRequest` (`src/core/orchestrator/utils/`)
- **Providers:** `setProvider`, `setModel`, `setBedrockSettings`, etc. (`src/core/orchestrator/utils/operations/provider.ts`)
- **Channels & Rooms:** `submitMessage`, `setChannelEnabled`, `createRoom`, `inviteToRoom` (`src/core/orchestrator/utils/operations/channel.ts`, `room.ts`)
- **Settings:** `setMaxIterations`, `setStreamingEnabled`, `setProxyUrl`, `setVMBashFullInternetAccess` (`src/core/orchestrator/utils/settings.ts`)
- **Pages & Static Site:** `reorderPages`, `setDefaultPinnedPage`, `effectiveDefaultPage`, `seedStaticMainSite`, `suppressPage`/`unsuppressPage` (`src/stores/orchestrator.ts`, `src/storage/static-main-site.ts`, `src/storage/suppressed-pages.ts`)
- **VM/Terminal:** `setVMBootMode`, `setVMEngine`, `setVMUnkernelAssetBaseUrl`, `setVMUnkernelNetMode`, `setVMUnkernelWispUrl`, `setVMUnkernelGatewayUrl`, `setVMUnkernelMemoryMiB`, `setVMUnkernelDataDiskMode`, `setVMUnkernelDataDiskSizeGiB`, `setVMX11Enabled`, `setVMX11Backdrop`, `setVMX11Transport`, `setVMX11KeyboardConfig`, `toggleVMX11Keyboard`, `resetVMUnkernelDataDisk`, `respondX11Request`, `stageFilesToVM`, `openTerminalSession`, `sendTerminalInput`, `resizeTerminalSession` (`src/core/orchestrator/utils/operations/vm.ts`)
- **Tasks:** `syncTaskToServer`, `deleteTaskFromServer`, `shouldStartLocalScheduler` (`src/core/orchestrator/utils/operations/task.ts`)

Initialization is handled by modular setup functions (`initCoreConfig`, `initChannelsAndRooms`, `initWorkerAndScheduler`) coordinated during app startup. Non-critical tasks (such as background model registry fetching and full static site manifest syncing) are deferred via `requestIdleCallback` during `initTasks` (`src/core/orchestrator/utils/init-tasks.ts`) to maintain immediate UI responsiveness.

## Sidebar-Aware Conditional Loading

To avoid spinning up the agent worker, channel registry, and secondary data stores (chat history, tasks, files) when the user interface only displays the Pages sidebar — a common static-site publishing scenario — both `Orchestrator.init()` and `OrchestratorStore.init()` read sidebar visibility from IndexedDB (`CONFIG_KEYS.SIDEBAR_CHAT_HIDDEN`, `CONFIG_KEYS.SIDEBAR_TASKS_HIDDEN`, `CONFIG_KEYS.SIDEBAR_FILES_HIDDEN`) and `shadow-claw.config.json` (`sidebar.chatHidden`, `sidebar.tasksHidden`, `sidebar.filesHidden`) before initiating any deferred setup:

- **Worker initialization** (`initWorkerAndScheduler`): Skipped entirely on static sites or deferred 15 s when both chat and tasks sidebars are hidden. `ensureWorkerReady()` deduplicates concurrent initialization via `workerReadyPromise` and is invoked on-demand by `openTerminalSession()` and WebVM configuration updates (`setVMBootMode`, `setVMEngine`, `setVMUnkernelAssetBaseUrl`, `setVMUnkernelNetMode`, `setVMUnkernelWispUrl`, `setVMUnkernelGatewayUrl`, `setVMUnkernelMemoryMiB`, `setVMUnkernelDataDiskMode`, `setVMUnkernelDataDiskSizeGiB`, `setVMX11Enabled`, `setVMX11Transport`, `resetVMUnkernelDataDisk`, `setVMBootHost`, `setVMNetworkRelayURL`).
- **Channel setup** (`initChannelsAndRooms` + `browserChat.onDisplay`): Skipped when both chat and tasks are hidden; a `channelsInitialized` flag on the `Orchestrator` instance prevents double-init if `ensureWorkerReady()` is later called on-demand.
- **Tools & WebMCP sync** (`toolsStore.load`, `syncWebMcpRegistration`): Also gated on the same `areChatAndTasksHidden` flag, preventing unnecessary IndexedDB reads and MCP registration on pages-only deployments.
- **Secondary store loads** in `OrchestratorStore` (`loadHistory`, `loadTasks`, `loadFiles`): Each data-load is individually gated — `loadHistory` is skipped when chat is hidden (unless `activePage === "chat"`), `loadTasks` when tasks are hidden, and `loadFiles` when files are hidden — covering both the deferred background path and the immediate await path.

## Lazy Module Imports

Several heavyweight modules are now imported lazily on first use rather than at module parse time:

- **`invokeAgent`** (`src/core/orchestrator/utils/invoke-agent.ts`): Dynamic-imported inside `Orchestrator.invoke()` to avoid loading the full invocation pipeline until the first actual agent call.
- **`compactContext`** (`src/core/orchestrator/utils/compact-context.ts`): Dynamic-imported inside `OrchestratorStore.compactContext()` for the same reason.
- **`processPeerQueryParam`**, **`processRoomQueryParam`**, **`processPendingSharedPayloads`** in `shadow-claw.ts`: Now gated on query-parameter presence (`?peer=`, `?room=`/`?host=`, `?share-target=`) and loaded dynamically, reducing initial parse cost on page loads without those parameters. Shared-payload processing is additionally deferred via `requestIdleCallback` (or a 1 s `setTimeout` fallback) when not triggered by an explicit `?share-target=` parameter.
