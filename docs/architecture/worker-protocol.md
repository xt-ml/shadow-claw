# Worker Protocol

> The agent worker runs in a dedicated Web Worker thread, owning the LLM tool-use loop,
> tool execution, streaming, and the WebVM. All communication is message-based.

**Source:** `src/worker/worker.ts` · `src/worker/utils/handle-message.ts` · `src/worker/utils/handle-invoke.ts` · `src/worker/utils/execute-tool.ts` · `src/worker/utils/guards.ts` · `src/worker/utils/declarative-tool-executor.ts`

## Message Protocol

All communication uses `postMessage()` with typed payloads defined in `src/subsystems/worker/types.ts`.

### Main → Worker

| Type                          | Payload                                                                                                                                                                                                                                                                                                                                                                                                                                 | Purpose                                                                                                   |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `invoke`                      | `InvokePayload`                                                                                                                                                                                                                                                                                                                                                                                                                         | Start agent invocation (LLM + tool loop)                                                                  |
| `compact`                     | `CompactPayload`                                                                                                                                                                                                                                                                                                                                                                                                                        | Summarize conversation context                                                                            |
| `cancel`                      | `{ groupId }`                                                                                                                                                                                                                                                                                                                                                                                                                           | Abort in-flight task                                                                                      |
| `set-storage`                 | `{ storageHandle }`                                                                                                                                                                                                                                                                                                                                                                                                                     | Set OPFS root directory handle                                                                            |
| `set-vm-mode`                 | `{ mode?, engine?, unkernelAssetBaseUrl?, unkernelReleaseTag?, unkernelDistro?, bootHost?, networkRelayUrl?, allowFullInternetAccess?, unkernelNetMode?, unkernelWispUrl?, unkernelGatewayUrl?, unkernelAlpineMirror?, unkernelDebianMirror?, unkernelMemoryMiB?, unkernelDataDiskMode?, unkernelDataDiskSizeGiB?, unkernelDiskNamespace?, soundEnabled?, usbEnabled?, bluetoothEnabled?, serialEnabled?, x11Enabled?, x11Transport? }` | Change VM configuration                                                                                   |
| `vm-unkernel-reset-data-disk` | `(none)`                                                                                                                                                                                                                                                                                                                                                                                                                                | Destroy running Unkernel VM, wipe persisted `kwdata` disk, clear `vm_recipe_state`, and reboot if enabled |
| `vm-kiosk-start`              | `{ webvmConfig, forceReprovision?, groupId? }`                                                                                                                                                                                                                                                                                                                                                                                          | Run Check → Provision → `syncVMDataDisk()` → Lockdown → Launch kiosk recipe pipeline                      |
| `vm-kiosk-relaunch`           | `{ webvmConfig, groupId? }`                                                                                                                                                                                                                                                                                                                                                                                                             | Relaunch kiosk `entrypoint` command inside the running VM                                                 |
| `update-tools`                | `{ groupId, enabledTools, systemPromptOverride }`                                                                                                                                                                                                                                                                                                                                                                                       | Refresh worker-side tool state for a conversation                                                         |
| `vm-terminal-open`            | `{ groupId?: string }`                                                                                                                                                                                                                                                                                                                                                                                                                  | Open interactive terminal session                                                                         |
| `vm-terminal-input`           | `{ data: string }`                                                                                                                                                                                                                                                                                                                                                                                                                      | Send stdin bytes to terminal                                                                              |
| `vm-terminal-resize`          | `{ cols: number, rows: number }`                                                                                                                                                                                                                                                                                                                                                                                                        | Resize active terminal PTY                                                                                |
| `vm-terminal-close`           | `{ groupId?: string }`                                                                                                                                                                                                                                                                                                                                                                                                                  | Close terminal session                                                                                    |
| `vm-workspace-sync`           | `{ groupId?: string }`                                                                                                                                                                                                                                                                                                                                                                                                                  | Push host workspace into VM                                                                               |
| `vm-workspace-flush`          | `{ groupId?: string }`                                                                                                                                                                                                                                                                                                                                                                                                                  | Pull VM workspace back to host                                                                            |
| `vm-stage-files`              | `{ id, files, stagingDir?, persistToWorkspace?, groupId?, maxFileBytes?, maxTotalBytes?, maxFilesPerDrop? }`                                                                                                                                                                                                                                                                                                                            | Stage host files into guest for X11 drops / imports                                                       |
| `vm-apps-request`             | `{ requestId, action, id?, icon? }`                                                                                                                                                                                                                                                                                                                                                                                                     | Enumerate, launch, or read an icon for a WebVM desktop application                                        |
| `vm-x11-response`             | `{ id: string, result?: unknown, error?: string }`                                                                                                                                                                                                                                                                                                                                                                                      | Return main-thread X11 RPC response to worker                                                             |

### Invoke and compact payload fields

`InvokePayload` and `CompactPayload` both include the rendered `systemPrompt`, plus conversation-scoped `assistantName` and `memory` values so the worker can rebuild prompts consistently during invoke and compaction flows.

`InvokePayload` also carries:

- `enabledTools` — the current tool definitions exposed to the model
- `rateLimitCallsPerMinute` — persisted local per-minute request cap
- `rateLimitAutoAdapt` — whether provider rate-limit headers should override local pacing

`CompactPayload` carries the same rate-limit fields so auto-compaction respects the same throttling policy as normal invocation.

### Worker → Main

| Type                      | Payload                                                   | Purpose                                                                                                                        |
| ------------------------- | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `response`                | `{ groupId, text }`                                       | Final text response                                                                                                            |
| `intermediate-response`   | `{ groupId, text }`                                       | Text emitted before tool calls                                                                                                 |
| `streaming-start`         | `{ groupId }`                                             | SSE stream beginning                                                                                                           |
| `streaming-chunk`         | `{ groupId, text }`                                       | Incremental text (throttled 50ms)                                                                                              |
| `streaming-end`           | `{ groupId }`                                             | Stream paused for tool calls                                                                                                   |
| `streaming-done`          | `{ groupId, text }`                                       | Final streamed text                                                                                                            |
| `streaming-error`         | `{ groupId, error }`                                      | Stream failed                                                                                                                  |
| `error`                   | `{ groupId, error }`                                      | Error payload                                                                                                                  |
| `typing`                  | `{ groupId, typing }`                                     | Typing indicator                                                                                                               |
| `tool-activity`           | `{ groupId, tool, status }`                               | Tool execution status                                                                                                          |
| `request-native-ai-task`  | `{ id, groupId?, taskType, input }`                       | Execute a built-in AI task on the main thread                                                                                  |
| `cancel-native-ai-task`   | `{ id, groupId? }`                                        | Abort a pending main-thread built-in AI task                                                                                   |
| `token-usage`             | per payload                                               | Token consumption stats                                                                                                        |
| `thinking-log`            | `ThinkingLogEntry`                                        | Debug/reasoning log                                                                                                            |
| `compact-done`            | `{ groupId, summary }`                                    | Compaction complete                                                                                                            |
| `model-download-progress` | `ModelDownloadProgressPayload`                            | In-browser model download (Transformers.js / Prompt API)                                                                       |
| `vm-status`               | `VMStatus`                                                | VM ready/booting/error                                                                                                         |
| `vm-terminal-opened`      | `{ ok: true }`                                            | Terminal session ready                                                                                                         |
| `vm-terminal-output`      | `{ chunk: string }`                                       | Terminal stdout bytes                                                                                                          |
| `vm-terminal-closed`      | `{ ok: true, exited?: boolean, bootMode?: VMBootMode }`   | Terminal session closed (includes `exited: true` and `bootMode: "disabled"` when the shell process exits and shuts down WebVM) |
| `vm-terminal-error`       | `{ error: string }`                                       | Terminal error                                                                                                                 |
| `vm-workspace-synced`     | `{ groupId }`                                             | Workspace sync complete                                                                                                        |
| `vm-stage-files-result`   | `{ id, ok, staged, error? }`                              | Return staged guest file paths and `file://` URIs for X11 drag-and-drop / import                                               |
| `vm-apps-result`          | `{ requestId, ok, result?, error? }`                      | Return a `vm-apps-request` result to the launcher UI                                                                           |
| `vm-audio-connection`     | `{ connectionId, engine, sampleRate, channels, port }`    | Transferred `MessagePort` for guest Web Audio stream (`kwsnd` / `snd-sb16`)                                                    |
| `vm-usb-connection`       | `{ connectionId, engine, ports, port }`                   | Transferred `MessagePort` for Unkernel `kwusb` WebUSB passthrough (dropped when unsupported)                                   |
| `vm-bluetooth-connection` | `{ connectionId, engine, address?, port }`                | Transferred `MessagePort` for Unkernel `kwbt` Web Bluetooth `hci0` passthrough (dropped when unsupported)                      |
| `vm-serial-connection`    | `{ connectionId, engine, ports, port }`                   | Transferred `MessagePort` for Unkernel `kwserial` Web Serial passthrough (dropped when unsupported)                            |
| `vm-x11-connection`       | `{ connectionId, display, vsockPort, port }`              | Transferred `MessagePort` for guest X11 stream                                                                                 |
| `vm-x11-request`          | `{ id, action, params? }`                                 | Request X11 window listing, screenshot, interaction, or wait from `<shadow-claw-x11-window>`                                   |
| `vm-kiosk-stage`          | `{ stage, message, recipeId?, detail?, activeDiskMode? }` | Emit kiosk boot/provisioning lifecycle stage and progress updates                                                              |
| `vm-kiosk-process-exit`   | `{ ok, exitCode?, recipeId? }`                            | Report detached kiosk process exit to main thread                                                                              |
| `show-toast`              | `{ message, type?, duration? }`                           | UI toast notification                                                                                                          |
| `send-notification`       | `{ title, body, groupId }`                                | OS-level push notification                                                                                                     |
| `open-file`               | `{ groupId, path }`                                       | Open file in UI viewer                                                                                                         |
| `manage-tools`            | `ManageToolsPayload`                                      | Agent-driven tool reconfiguration                                                                                              |
| `task-created`            | `{ task }`                                                | New task created by agent                                                                                                      |
| `update-task`             | `{ task }`                                                | Task updated by agent                                                                                                          |
| `delete-task`             | `{ id, groupId }`                                         | Task deleted by agent                                                                                                          |

## Worker Startup

When the worker initializes (`src/worker/worker.ts`):

1. Import message handler from `src/worker/agent.ts`
2. Subscribe to VM status changes → buffer `latestVMStatus` and defer `vm-status` emission until `vmConfigReady` resolves (or `set-vm-mode` sets `vmStatusHydrated = true`)
3. **Hydrate VM preferences (`vmConfigReady`)** — load persisted `VM_BOOT_MODE`, `VM_ENGINE`, `VM_UNKERNEL_ASSET_BASE_URL`, `VM_UNKERNEL_RELEASE_TAG`, `VM_UNKERNEL_DISTRO`, `VM_BOOT_HOST`, `VM_NETWORK_RELAY_URL`, `VM_BASH_FULL_INTERNET_ACCESS`, `VM_UNKERNEL_NET_MODE`, `VM_UNKERNEL_WISP_URL`, `VM_UNKERNEL_GATEWAY_URL`, `VM_UNKERNEL_ALPINE_MIRROR`, `VM_UNKERNEL_DEBIAN_MIRROR`, `VM_UNKERNEL_MEMORY_MIB`, `VM_UNKERNEL_DATA_DISK_MODE`, `VM_UNKERNEL_DATA_DISK_SIZE_GIB`, `VM_UNKERNEL_DISK_NAMESPACE`, `VM_SOUND_ENABLED`, `VM_USB_ENABLED`, `VM_BLUETOOTH_ENABLED`, `VM_SERIAL_ENABLED`, `VM_X11_ENABLED`, and `VM_X11_TRANSPORT` from IndexedDB (using `explicitSetVmModeKeys` and `getVMBootModeRevision()` so early `set-vm-mode` calls do not clobber hydrated settings, and triggering a post-hydration VM reboot when hydrated network, disk, or asset settings require it while already booting or ready), then flush `latestVMStatus`
4. **Eager VM boot** — if persisted mode is `ext2` or `9p`, start boot (non-blocking); in `auto` mode, boot on demand on the first `vm-terminal-open` or `bash` invocation
5. Expose toast helpers on `globalThis` (for `javascript` tool sandbox):
   - `showToast(message, type?, duration?)`
   - `showSuccess()`, `showError()`, `showWarning()`, `showInfo()`
6. Attach `self.onmessage` — marks `vmStatusHydrated = true` immediately on `set-vm-mode` when `payload.mode` is explicitly provided, and awaits `vmConfigReady` before calling `handleMessage` for `set-vm-mode` calls without `mode` and for all other messages

**Cross-origin `blob:` worker bootstrap (`createModuleWorker` in `src/utils/runtime-assets.ts`):** When spawning a cross-origin module worker (for example, in single-file or CDN deployments), `createModuleWorker()` injects `globalThis.__SHADOWCLAW_BASE_PATH__` (and `__SHADOWCLAW_DEPLOY_ID__` when configured) into the generated wrapper before `await import(...)` and buffers early `self.onmessage` events for FIFO replay once the target worker finishes loading, ensuring `getDeploymentNamespace()` resolves the exact same IndexedDB and OPFS namespace as the main thread.

## Tool-Use Loop

The core agent loop in `src/worker/utils/handle-invoke.ts`:

```mermaid
flowchart TD
  A[Receive invoke payload] --> B[Create AbortController]
  B --> C["iteration = 0, toolCallHistory = {}"]
  C --> D{"iteration < maxIterations?"}
  D -->|yes| DA[waitForRateLimitSlot]
  DA --> E[Format request for provider]
  E --> F{Streaming enabled?}
  F -->|yes| G[callWithStreaming]
  F -->|no| H[callWithoutStreaming]
  G --> I[Parse result]
  H --> I
  I --> IA[updateRateLimitFromHeaders]
  IA --> J{"stop_reason === tool_use?"}
  J -->|yes| K[Extract intermediate text]
  K --> L[Post intermediate-response if text]
  L --> M[Post streaming-end if streaming]
  M --> N[Execute each tool call]
  N --> O{"Same tool+input 3+ times?"}
  O -->|yes| P[Return loop detection error]
  O -->|no| Q[executeTool]
  P --> R[Append tool results]
  Q --> R
  R --> S[iteration++]
  S --> D
  J -->|no| T[Extract final text]
  T --> U[Post streaming-done / response]
  U --> V[Done]
  D -->|no| W[Post max iterations warning]
```

### Loop detection

The worker tracks tool call signatures (name + JSON input). If the same signature appears 3+ times, the call is blocked with:

```
SYSTEM ERROR: Tool called 3+ times with same input. Rigid loop detected.
```

### Iteration limit

- Default: `DEFAULT_MAX_ITERATIONS` (50)
- User-configurable via **Settings → Max Iterations** (1–200)
- Orchestrator passes the value in every invoke payload

## Non-Streaming Calls

Non-streaming requests in `src/worker/utils/handle-invoke.ts` (using `withRetry()` from `src/utils/retry.ts`):

1. `fetch()` with abort signal
2. **Retry logic** via `withRetry()`: up to 3 attempts, exponential backoff (base 2s, cap 30s, jitter)
   - Retries on: HTTP 5xx, 429 (rate limit), network errors
   - Does NOT retry on: 4xx client errors
3. Parse response via `parseResponse(provider, rawResult)`
4. Return normalized result: `{ content: ContentBlock[], stop_reason, usage? }`

## Streaming Calls

`callWithStreaming()` in `src/worker/utils/handle-invoke.ts`:

1. Add `stream: true` to request body
2. Add `stream_options: { include_usage: true }` for OpenAI format
3. `fetch()` — **no retry** (SSE streams cannot be replayed)
4. Create `StreamAccumulator` with callbacks
5. Pipe response through `parseSSEStream()` async generator
6. Accumulator processes each SSE event:
   - `onText(text)` — throttled to 50ms, posts `streaming-chunk`
   - `onToolStart(name)` — posts `tool-activity`
   - `onUsage(usage)` — posts `token-usage`
7. Flush remaining buffered text after stream ends
8. Return `accumulator.finalize()` — normalized result

## Cancellation

Cancellation flows through `AbortController`:

1. Main thread sends `cancel` message (or a new `invoke` for the same `groupId`)
2. Worker calls `controller.abort()` on the in-flight task's controller
3. `fetch()` throws `AbortError`
4. Worker catches, cleans up state, becomes ready for next task
5. Orchestrator tracks via `orchestratorStore.stopCurrentRequest()`

Built-in AI tool requests carry their own request ID. When their invocation is aborted, the worker sends `cancel-native-ai-task`, removes its pending resolver, and the orchestrator aborts the matching task controller. The controller's signal reaches writing sessions and active-provider HTTP requests; completed tasks remove their controller and abort listener.

Each `groupId` has its own `AbortController` in `inFlightControllers` Map. Starting a new invocation for the same group automatically aborts the previous one.

### Provider-level cancellation (llamafile)

For local `llamafile` requests, cancellation also propagates to the proxy/runtime layer:

1. Orchestrator creates a per-request ID and injects `x-shadowclaw-request-id` into provider headers.
2. On stop, the orchestrator still sends the worker `cancel` message.
3. It also POSTs `/llamafile-proxy/cancel` with the same request ID.
4. The proxy resolves the active request by ID and aborts the matching CLI process or upstream server fetch.

This keeps UI and worker cancellation behavior consistent while preventing orphaned local inference processes.

## Tool Execution Dispatch

`executeTool(db, name, input, groupId, options)` in `src/worker/utils/execute-tool.ts` is the single dispatcher for all tools.

Before dispatch, `executeTool` runs centralized execution guards via `runToolGuards` (`src/worker/utils/guards.ts`), enforcing allowlists (`allowedTools`), recursion limits during scheduled tasks, and headless capability gates. Declarative tools are delegated to `executeDeclarativeTool` (`src/worker/utils/declarative-tool-executor.ts`).

### File tools

- `read_file` — Supports single `path` or `paths` array for batch reads (parallel `Promise.all`)
- `write_file` — Creates intermediate directories automatically
- `patch_file` — In-place string replacement (safer than sed for targeted edits)
- `list_files` — Returns directory listing with `/` suffix for directories
- `open_file` — Posts `open-file` message to main thread for UI viewer

### Execution tools

- `bash` — Uses `just-bash` by default; when WebVM is enabled, prefers it and falls back to `just-bash` if unavailable (see [WebVM](../subsystems/vm.md) and [Shell](../subsystems/shell.md))
- `javascript` — Sandboxed strict-mode via `sandboxedEval()`. Single expressions evaluate automatically without an explicit `return` (multi-statement blocks use `return`). No DOM, `eval`, or `Function`; `fetch` is gated by **Settings → Networking → Allow full internet access**.

### Web tools

- `fetch_url` — HTTP requests with git auth injection, 3-attempt retry, HTML stripping, 100KB truncation, git host login page detection

### Git tools

All git tools use lazy `import()` to load `src/subsystems/git/git.ts` only when needed.

### Recursion guard

When `isScheduledTask === true`, these tools are blocked:

- `create_task`, `update_task`, `delete_task`, `enable_task`, `disable_task`
- `send_notification`
- `create_room`, `invite_to_room`, `leave_room`

Additionally, `run_task` is blocked in any task execution context (`isScheduledTask` or `isTaskExecution`) to prevent self-triggering loops.

### Bash tool selection

```mermaid
flowchart TD
  A[bash tool called] --> B{VM mode disabled?}
  B -->|yes| C[JS shell emulator]
  B -->|no| D{VM ready?}
  D -->|yes| E[Execute in WebVM]
  D -->|no| F{VM booting?}
  F -->|yes| G[Wait up to 30s]
  G --> H{VM ready now?}
  H -->|yes| E
  H -->|no| I[JS shell fallback + warning toast]
  F -->|no| I
```
