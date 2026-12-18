# WebMCP Integration

> Browser's Model Context Protocol integration and tool execution.

**Source:** `src/subsystems/mcp/webmcp.ts`

## Overview

WebMCP allows the agent to execute tools registered through the browser's Model Context
Protocol. It bridges the gap between the isolated worker environment and the main thread
`document.modelContext`.

ShadowClaw registers its full built-in tool surface with the browser's ModelContext API,
making every tool — `bash`, `fetch_file`, `read_file`, `write_file`, git tools, and more —
callable by any external AI model that has access to the page's model context.

For details on remote MCP servers (the inverse direction: agent calling external MCP
servers), see [Remote MCP](remote-mcp.md).

---

## Runtime Polyfill & Native Detection

ShadowClaw uses [`@w3c/webmcp-polyfill`](https://www.npmjs.com/package/@w3c/webmcp-polyfill) to expose `document.modelContext`.

- If `document.modelContext` (or `navigator.modelContext`) is natively present in the browser (e.g. experimental Chrome with `chrome://flags/#enable-webmcp-testing`), the polyfill bails out and native browser capabilities are used directly.
- In browsers without native support, `@w3c/webmcp-polyfill` seamlessly installs the spec-aligned WebMCP API onto `document.modelContext`.

> **`navigator.modelContext` deprecation:** Chrome deprecated `navigator.modelContext` in Chrome 150 and removed it in Chrome 152.0.7943.0. Feature detection follows Chrome's recommended compat pattern: `document.modelContext || navigator.modelContext`. The fallback is retained in ShadowClaw for clients on older Canary builds.

---

## Architecture

```mermaid
sequenceDiagram
  participant Browser as "External AI / Browser"
  participant MC as "document.modelContext"
  participant Main as "Main Thread (webmcp.ts)"
  participant Worker as "Agent Worker"
  participant Exec as "execute-tool.ts"

  Browser->>MC: "call tool: fetch_file({url, path})"
  MC->>Main: "execute() callback"
  Main->>Worker: "postMessage execute-tool {callId, name, input}"
  Worker->>Exec: "executeTool(db, name, input, groupId)"
  Exec-->>Worker: "result string"
  Worker-->>Main: "postMessage execute-tool-result {callId, result}"
  Main-->>MC: "resolve(result)"
  MC-->>Browser: "tool result"
```

When `registerWebMcpTools()` is called, each tool in `TOOL_DEFINITIONS` is registered with
the ModelContext API. The `execute` handler for each tool:

1. Generates a unique `callId` (timestamp + random suffix)
2. Posts an `execute-tool` message to the agent worker
3. Awaits an `execute-tool-result` message matching that `callId`
4. Resolves or rejects the promise accordingly

The timeout per tool call is **10 minutes** (600,000 ms).

---

## API

### `isWebMcpSupported(): boolean`

Feature-detects whether the ModelContext API is available. Use this before attempting
registration.

```ts
import { isWebMcpSupported } from "./webmcp.js";

if (isWebMcpSupported()) {
  await registerWebMcpTools(agentWorker, emit, groupId);
}
```

To test WebMCP tool registration in Chrome, use the
[Model Context Tool Inspector](https://chromewebstore.google.com/detail/model-context-tool-inspec/gbpdfapgefenggkahomfgkhfehlcenpd)
extension.

### `registerWebMcpTools(agentWorker, emit, groupId?, tools?): Promise<boolean>`

Registers ShadowClaw tools with the ModelContext API.

| Parameter     | Type                | Description                                                                    |
| ------------- | ------------------- | ------------------------------------------------------------------------------ |
| `agentWorker` | `Worker \| null`    | The agent worker instance. Required for tool execution.                        |
| `emit`        | `(message) => void` | Message emitter (currently unused, reserved).                                  |
| `groupId`     | `string`            | Conversation group context for tool execution. Defaults to `DEFAULT_GROUP_ID`. |
| `tools`       | `ToolDefinition[]`  | Optional subset of tools to register. Defaults to all `TOOL_DEFINITIONS`.      |

Returns `true` on success, `false` if the ModelContext API is unavailable.

Registration is **idempotent** — tools already in `registeredToolNames` are skipped on
subsequent calls. The event loop is yielded between each registration to avoid blocking.

If a tool definition declares `output_schema`, registration also supplies it as
`outputSchema`. ShadowClaw validates that tool's worker result before returning it;
JSON-serialized results are decoded for structured output. Tools without an output
schema retain their existing return values. Native Chrome 159+ exposes the schema
to consumers; older browsers and the current polyfill may ignore it.

Each tool is registered with annotations resolved by `resolveWebMcpToolAnnotations(toolName)`:

- `consequentialHint`: `true` for high-stakes, irreversible, or real-world actions requiring user confirmation (Chrome 154.0.8017.0+ / Issue #176). E.g. `bash`, `delete_file`, `delete_task`, `git_delete_repo`, `git_delete_branch`, `git_reset`, `git_push`, `email_send_message`, `clear_chat`, `x11_interact`, `terminal_send`, `vm_launch_app`.
- `readOnlyHint`: `true` for query/inspection tools that do not mutate state (e.g. `read_file`, `list_files`, `git_status`, `list_tasks`, `vm_status`, `vm_list_apps`, `x11_list_windows`, `x11_screenshot`, `x11_wait_for_window`, `terminal_read`). `false` for mutating or consequential tools.
- `untrustedContentHint`: `true` (tool outputs may contain untrusted user or external web data).
- `debugging`: optional boolean hint indicating a diagnostic or debugging tool.

```ts
annotations: {
  readOnlyHint: isReadOnly,          // true for read-only query tools
  consequentialHint: isConsequential, // true for destructive / irreversible actions
  untrustedContentHint: true,        // outputs may contain untrusted content
  debugging: false,                  // optional diagnostic hint
}
```

### `parseWebMcpInputSchema(inputSchema: unknown): Record<string, unknown>`

Safely parses and normalizes WebMCP tool input schemas with backwards compatibility for Chrome spec evolution.

- **Chrome 154.0.8014.0+ (PR #241):** `RegisteredTool#inputSchema` is returned as a JavaScript object (a deep copy of the registration schema).
- **Chrome < 154.0.8014.0:** `RegisteredTool#inputSchema` was returned as a stringified JSON schema (`DOMString`).

`parseWebMcpInputSchema` handles both representations gracefully:

- If passed a string, attempts `JSON.parse`.
- If passed an object, returns the object directly.
- On invalid JSON or non-object input, gracefully falls back to `{ type: "object", properties: {} }`.

### `getWebMcpTools(options?: { fromOrigins?: string[] }): Promise<NormalizedWebMcpRegisteredTool[]>`

Queries tools registered on `document.modelContext.getTools()` while practicing graceful degradation:

1. Feature-detects `getTools()` on `modelContext`.
2. If `getTools()` is absent (older browser builds or basic polyfills), returns an empty array `[]` without throwing.
3. Supports optional `fromOrigins` filtering to discover cross-frame/cross-origin tools (Chrome 155+).
4. Explicitly extracts properties from Chrome 160+ `Tool` interface instances (PR #348) as well as legacy `RegisteredTool` dictionaries without using `JSON.stringify(tool)`, `{ ...tool }`, or `structuredClone(tool)`.
5. Normalizes `inputSchema` (handling `null`, objects, or legacy DOMString JSON), omits `null` optional fields (`outputSchema`, `annotations`), preserves `origin`, and records the genuine `Tool` instance in a `WeakMap` so `executeWebMcpTool()` and `getWebMcpToolSource()` retain `Tool` identity.

### `getWebMcpToolSource(tool): WindowProxy | null`

Resolves the registering `WindowProxy` for a `Tool` interface instance (Chrome 160+) or legacy `RegisteredTool` dictionary (Chrome < 160) using `tool.source !== undefined ? tool.source : (tool.window ?? null)`. Also unwraps normalized tools returned by `getWebMcpTools()`.

### `serializeWebMcpTool(tool): SerializableWebMcpTool`

Explicitly extracts JSON- and `structuredClone`-safe metadata (`name`, `title`, `description`, `origin`, `inputSchema`, `outputSchema`, `annotations`) from a `Tool` interface instance or legacy `RegisteredTool` dictionary, normalizing omitted schemas and annotations to `null` and omitting non-serializable members (`source`, `window`, `execute`).

### `normalizeWebMcpToolResult(result: unknown): unknown`

Normalizes multimodal `ToolResultContentBlock[]` results (for example `x11_screenshot` or image `read_file` results) into the MCP-compatible `{ content: [{ type: "image", data, mimeType }, { type: "text", text }] }` shape for external WebMCP callers whenever `output_schema` is omitted, while leaving strings and plain objects intact.

### `executeWebMcpTool(modelContext, tool, input?, options?): Promise<unknown>`

Executes a tool on a WebMCP `ModelContext` instance with backwards compatibility for Chrome 155+ (PR #246 & #251) and Chrome 160+ `Tool` interface identity (PR #348):

1. Unwraps normalized tools from `getWebMcpTools()` back to the genuine `Tool` instance so `executeTool()` receives the exact branded `Tool` object with its internal ID.
2. Accepts an optional JavaScript object directly or a JSON string.
3. Calls `modelContext.executeTool(targetTool, inputObject, options)` first.
4. If the host environment rejects with an error starting with `"Failed to parse input"` (Chrome < 155 / early polyfills) or a non-parameter-1 WebIDL `TypeError`, it retries with `JSON.stringify(inputObject)`. Parameter-1 `Tool` interface `TypeError`s are propagated immediately without retrying.
5. When a tool exposes `outputSchema`, validates the result with a CSP-compatible JSON Schema validator. JSON-serialized results are decoded for validation. A mismatch or unusable schema raises a descriptive error, without retrying the tool; successful results are returned unchanged. With no available schema, results pass through unchanged.

### `getWebMcpEventTarget(type?): WebMcpEventTarget | null`

Resolves the appropriate `EventTarget` for WebMCP lifecycle events (`toolactivated` and `toolcancel`) with backwards compatibility across Chrome versions:

- **Chrome 156.0.8076.0+ (PR #245):** Returns `document.modelContext` when `ontoolactivated` or `ontoolcancel` exists on `document.modelContext`.
- **Chrome < 156:** Falls back to `window` where legacy event handlers resided.
- **Older Canary (< 152):** Checks `navigator.modelContext` if `document.modelContext` is not defined.
- **Node.js / Headless / Workers:** Safely returns `null` without throwing `ReferenceError`.

### `addWebMcpEventListener(type, listener, options?): () => void`

Safely registers a listener for WebMCP lifecycle events (`toolactivated`, `toolcancel`) with graceful degradation, event payload normalization, and automatic unsubscription:

- Automatically extracts and normalizes `toolName` whether passed on `event.toolName` (`ToolActivatedEvent` / `ToolCancelEvent`) or legacy `event.detail.toolName`.
- Returns an idempotent unsubscribe cleanup function `() => void`.
- Supports standard `AddEventListenerOptions` including `{ signal }` for `AbortSignal`-driven unsubscription.
- Supports `{ listenBoth: true }` to listen across both `document.modelContext` and `window` with tick-level deduplication during migration periods.

### `onWebMcpToolActivated(listener, options?): () => void`

Convenience helper to subscribe to tool execution start events (`toolactivated`). Returns an unsubscribe cleanup function.

### `onWebMcpToolCancel(listener, options?): () => void`

Convenience helper to subscribe to tool execution cancel events (`toolcancel`). Returns an unsubscribe cleanup function.

### `onWebMcpToolChange(listener, options?): () => void`

Convenience helper to subscribe to tool registration and lifecycle change events (`toolchange`). Dispatched on `document.modelContext` when tools are added, removed, or refreshed. Returns an unsubscribe cleanup function.

### `unregisterWebMcpTools(): void`

Unregisters all previously registered tools.

- **Polyfill mode**: calls `modelContext.unregisterTool(name)` for each tool.
- **Native mode**: aborts the `AbortController` signal for each tool.

Clears both `registeredToolControllers` and `registeredToolNames`.

---

## Tool Surface

All tools in `TOOL_DEFINITIONS` (`src/subsystems/tools/index.ts`) are exposed via WebMCP. This
includes the full built-in set:

| Category      | Tools                                                                                                                                                                          |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Files         | `read_file`, `write_file`, `patch_file`, `list_files`, `open_file`, `attach_file_to_chat`                                                                                      |
| Shell         | `bash`, `javascript`                                                                                                                                                           |
| WebVM & X11   | `vm_status`, `vm_list_apps`, `vm_launch_app`, `x11_list_windows`, `x11_screenshot`, `x11_interact`, `x11_wait_for_window`, `terminal_read`, `terminal_send`, `vm_preview_port` |
| Web           | `fetch_url`, `fetch_file`                                                                                                                                                      |
| Git           | `git_clone`, `git_status`, `git_commit`, `git_push`, `git_pull`, and more                                                                                                      |
| Tasks         | `create_task`, `list_tasks`, `update_task`, `delete_task`, `enable_task`, `disable_task`                                                                                       |
| Memory        | `update_memory`                                                                                                                                                                |
| Notifications | `show_toast`, `send_notification`                                                                                                                                              |
| Remote MCP    | `remote_mcp_list_tools`, `remote_mcp_call_tool`                                                                                                                                |
| Email         | `manage_email`, `email_read_messages`, `email_send_message`                                                                                                                    |

---

## Declarative Form Tools

In addition to programmatic API tools, WebMCP supports declarative form tools rendered in HTML. Forms annotated with `toolname` and `tooldescription` are automatically discovered across the DOM and open Shadow DOM trees and registered with `document.modelContext`:

```html
<form
  method="dialog"
  toolname="conversations_create"
  tooldescription="Create a new conversation session"
>
  <label for="name">Conversation name</label>
  <input
    id="name"
    name="conversations-create-name"
    type="text"
    required
    toolparamdescription="Display name of the new conversation"
  />
  <button type="submit">Create</button>
</form>
```

- **Attribute Annotations**: Forms declare `toolname` and `tooldescription`. Input fields declare parameter schemas and documentation via `name`, `type`, `required`, and `toolparamdescription`.
- **Agent Invocation & `respondWith`**: When an external model or agent invokes a declarative form tool, the polyfill dispatches a `submit` event with `event.agentInvoked = true` and `event.respondWith(promise)`. Form submit listeners pass their asynchronous execution promise to `event.respondWith()` to return execution results to the caller.
- **Active Visual Styling Pseudo-Classes**: Polyfilled and native form tools apply `:tool-form-active` to the active form and `:tool-submit-active` to the active submission button, presenting clear dashed visual indicators during agent interaction.

---

## Composable Tool Chains

Because WebMCP tools and ShadowClaw's internal `TaskToolCall` surface are identical — both
dispatch through `executeTool(db, name, input, groupId)` — any sequence of tool calls can
be composed into a scheduled `Task` of `type: "tools"`.

### Dynamic LLM Composition vs. Static Task Chains

It's important to differentiate how tool composition happens depending on the context:

1. **Dynamic Real-Time Composition (Agent Loop):** An agent (via the standard `prompt` execution path) can evaluate the situation, call `fetch_file`, read the result into context, decide what to do next, and then call `bash`. The agent uses its temporary context window and the OPFS filesystem to bridge the steps dynamically.
2. **Static Task Chains (Task Scheduler):** A `Task` of `type: "tools"` defines a fixed, pre-determined sequence of tool calls that bypass the LLM entirely. Historically, the OPFS-backed workspace filesystem acted as the shared medium between steps: one tool wrote a file, the next read or transformed it blindly.

Agents can bridge these two paradigms: an agent can dynamically decide to automate a workflow by calling `create_task` with a `type: "tools"` payload, effectively writing a static WebMCP tool-chain program for the system to execute on a schedule.

### Piping Tool Outputs

Rather than using the filesystem (OPFS) as a "middleman" to pass data between sequential steps in a static tool chain, you can chain inputs and outputs directly using **pipe references**.

If a tool's `input` configuration contains a special `{ "$pipe": ... }` object, the task runner resolves this placeholder at runtime using the output of a previous step:

- `{ "$pipe": "prev" }` — Resolves to the raw output of the immediately preceding step.
- `{ "$pipe": <number> }` — Resolves to the raw output of a specific index (0-indexed).
- `{ "$pipe": "<toolName>" }` — Resolves to the raw output of the most recent step that ran a tool with name `<toolName>`.

#### Example — Piping URL contents to a command without using the filesystem

```json
{
  "type": "tools",
  "tools": [
    {
      "name": "fetch_url",
      "input": {
        "url": "https://example.com"
      }
    },
    {
      "name": "show_toast",
      "input": {
        "message": { "$pipe": "prev" }
      }
    }
  ]
}
```

If a tool returns structured content (such as `ToolResultContentBlock[]`), the resolver automatically extracts the text fields and flattens them into a clean string, ensuring seamless Unix-like stdout-to-stdin compatibility.

#### Example — Piping to a JavaScript sandbox

```json
{
  "type": "tools",
  "tools": [
    {
      "name": "fetch_url",
      "input": {
        "url": "https://api.github.com/repos/xt-ml/shadow-claw/issues"
      }
    },
    {
      "name": "javascript",
      "input": {
        "code": "const match = $PIPE_DATA.match(/--- BEGIN EXTERNAL CONTENT[\\s\\S]*?---\\n([\\s\\S]*?)\\n--- END EXTERNAL CONTENT ---/); const jsonStr = match ? match[1] : $PIPE_DATA; const issues = JSON.parse(jsonStr); return issues.map(i => `#${i.number}: ${i.title}`).join('\\n');",
        "data": { "$pipe": "prev" }
      }
    }
  ]
}
```

Any input passed to the `data` parameter of the `javascript` tool is injected and made available globally within the sandbox via the `$PIPE_DATA` constant.

**Example — Static tool chain to fetch a page and convert it to Markdown:**

```json
{
  "type": "tools",
  "schedule": "0 9 * * *",
  "tools": [
    {
      "name": "fetch_file",
      "input": {
        "url": "https://example.com",
        "path": "example.com.html",
        "method": "GET"
      }
    },
    {
      "name": "bash",
      "input": {
        "command": "/usr/bin/html-to-markdown /home/user/example.com.html > /home/user/example.com.md",
        "timeout": 0
      },
      "suppressOutput": true
    },
    {
      "name": "bash",
      "input": {
        "command": "/usr/bin/rm /home/user/example.com.html",
        "timeout": 0
      },
      "suppressOutput": true
    }
  ]
}
```

Steps execute **sequentially** in the agent worker. Each step's output is collected and
posted back as a single `response` message (unless `suppressOutput: true`). Errors in
individual steps are caught and reported without aborting the remaining steps.

The agent can create tool-chain tasks directly via `create_task` with `type: "tools"`.

### Recursion guard

Conceptually, since the task runner executes WebMCP tools, and there are WebMCP tools to create and manage tasks, one might imagine a scenario: a task composed of WebMCP tool calls that dynamically generates _other_ tasks, leading to cascading automation.

To ensure safety and prevent infinite execution loops (e.g., task → notification → task), the system enforces a strict recursion guard. When a task runs (`isScheduledTask: true`), the following tools are explicitly **blocked**:

- `create_task`, `update_task`, `delete_task`, `enable_task`, `disable_task`
- `send_notification`

Additionally, the `run_task` tool is explicitly blocked from within **any** task execution context (whether scheduled or triggered manually) to prevent runaway self-triggering loops.

This means while an _agent_ can create a task of composed WebMCP tools, a _task_ itself cannot spawn further tasks.

---

## Polyfill vs Native

|                    | Polyfill                  | Native                                                       |
| ------------------ | ------------------------- | ------------------------------------------------------------ |
| **Stability**      | Stable                    | Experimental (may crash Canary)                              |
| **Unregistration** | `AbortController.abort()` | `AbortController.abort()`                                    |
| **API location**   | `document.modelContext`   | `document.modelContext` (fallback: `navigator.modelContext`) |
| **Requirement**    | None                      | `chrome://flags/#enable-webmcp-testing`                      |

---

## Origin Trial Features (Tool Consumption)

With the introduction of the Chrome WebMCP Origin Trial (Chrome 149+), the API expanded to include new features:

- **Listing tools:** `document.modelContext.getTools()`
- **Executing tools:** `document.modelContext.executeTool(tool, input)`
- **Permissions Policy / Cross-origin iframes:** Support for WebMCP inside iframes via `allow="webmcp *"`.

### Schema Format Compatibility (PR #241 / Chrome 154+)

Starting in Chrome 154.0.8014.0 (PR #241), `RegisteredTool#inputSchema` returned from `getTools()` is a JavaScript object rather than a stringified JSON string (`DOMString`). ShadowClaw helper `parseWebMcpInputSchema` handles both schema formats seamlessly:

```ts
import { parseWebMcpInputSchema, getWebMcpTools } from "./webmcp.js";

// Normalize schema whether object (Chrome 154+) or JSON DOMString (Chrome < 154)
const schema = parseWebMcpInputSchema(tool.inputSchema);
```

### Execution Cancellation & AbortSignal (PR #247 / Chrome 153+)

Starting in Chrome 153.0.8009.0 (PR #247 / Issue 48), registered tool `execute` callbacks receive an execution context object containing an `AbortSignal` as their second argument: `execute(input, { signal })`.

ShadowClaw handles this gracefully with `extractAbortSignal(context)`:

- **Chrome 153+ (`{ signal }`):** Automatically registers an `abort` listener on `signal`. If the user or browser cancels tool execution mid-flight, ShadowClaw immediately cleans up worker message listeners and rejects the execution promise with an `AbortError`.
- **Pre-aborted signals:** Rejects immediately without posting to the agent worker.
- **Chrome < 153 & Legacy Callers (`execute(input)`):** Gracefully falls back to standard execution without signal context when no second argument is provided.

### Input Argument Format Compatibility (PR #246, #251 / Chrome 155+)

Starting in Chrome 155.0.8052.0 (PRs #246 and #251), `document.modelContext.executeTool()` accepts an optional JavaScript object directly (`executeTool(tool, inputObject)`) instead of requiring stringified JSON (`DOMString`). Note that the returned promise rejects if the input object is neither a valid JavaScript object nor serializable to a JSON string.

In Chrome < 155 and early polyfills (including `@mcp-b/webmcp-polyfill` up to 5.1.0), `executeTool()` strictly expects a stringified JSON string (`DOMString`) and rejects with `"Failed to parse input arguments"` or a WebIDL `TypeError` when passed an object.

ShadowClaw provides `executeWebMcpTool()` to execute tools with seamless backwards compatibility across Chrome versions and polyfill environments:

```ts
import { executeWebMcpTool } from "./webmcp.js";

const result = await executeWebMcpTool(document.modelContext, toastTool, {
  message: "Hello from 🦞 Shadow Claw!",
});
```

Internally, `executeWebMcpTool()`:

1. Passes the JavaScript object to `executeTool(tool, inputObject, options)` first.
2. If `executeTool` rejects with an error starting with `"Failed to parse input"` or a `TypeError`, it transparently retries with `JSON.stringify(inputObject)`.
3. Propagates all other application or execution errors without retrying.

### Tool Lifecycle Events & Backward Compatibility (PR #245 / Chrome 156+)

Starting in Chrome 156.0.8076.0 (PR #245, superseding PR #146), the `ontoolactivated` and `ontoolcancel` event handler properties and lifecycle events moved from `window` to `document.modelContext`.

The WebMCP specification introduces dedicated event interfaces:

- `ToolActivatedEvent`: Dispatched when tool execution starts, exposing `readonly attribute DOMString toolName`.
- `ToolCancelEvent`: Dispatched when tool execution is cancelled, exposing `readonly attribute DOMString toolName`.

#### Backward Compatibility & Degradation Strategy

Because Chrome updates unevenly across user environments, enterprise installs, channels (Stable vs Dev vs Canary), and runtime shells (Electron, PWA, headless agents), ShadowClaw implements a robust target detection and subscription layer:

```ts
import {
  getWebMcpEventTarget,
  addWebMcpEventListener,
  onWebMcpToolActivated,
  onWebMcpToolCancel,
} from "./webmcp.js";

// 1. Subscribe to tool execution start
const unsubscribeActivated = onWebMcpToolActivated(({ toolName }) => {
  console.log(`Tool "${toolName}" started execution.`);
});

// 2. Subscribe to tool execution cancellation
const unsubscribeCancel = onWebMcpToolCancel(({ toolName }) => {
  console.log(`Tool "${toolName}" execution is cancelled.`);
});

// Clean up listeners when needed
unsubscribeActivated();
unsubscribeCancel();
```

#### Why ShadowClaw's Implementation is More Robust

While the canonical Chrome preview compat snippet checks:

```js
const targetFor = (type, listener, options) =>
  (`on${type}` in (document.modelContext ?? {})
    ? document.modelContext
    : window
  ).addEventListener(type, listener, options);
```

ShadowClaw's `getWebMcpEventTarget()` and `addWebMcpEventListener()` add essential production safeguards:

1. **Environment Safety:** Safely guards against `ReferenceError` when `document` or `window` are undefined (such as in Node.js headless CLI agents, background tasks, or Web Workers).
2. **Capability Verification:** Verifies that the resolved target actually implements `addEventListener` (guarding against partial mocks, older polyfills, or non-EventTarget objects).
3. **Multi-tier Fallback Chain:**
   - Checks `document.modelContext` (Chrome 156+).
   - Falls back to `navigator.modelContext` (retained for older Canary builds < 152).
   - Falls back to `window` (Chrome < 156 legacy event location).
   - Returns `null` cleanly in non-browser environments without throwing.
4. **Idempotent Cleanup:** Returns an unsubscription callback `() => void` to prevent memory leaks and dangling listeners.
5. **AbortSignal Support:** Accepts standard `AddEventListenerOptions` including `{ signal }` to automatically unsubscribe when an `AbortController` triggers.
6. **Payload Normalization:** Safely resolves `toolName` whether delivered directly via `ToolActivatedEvent` / `ToolCancelEvent` (`event.toolName`) or through legacy/custom event payloads (`event.detail.toolName`).
7. **Optional Dual-Coverage with Deduplication:** Allows `{ listenBoth: true }` to listen across both `modelContext` and `window` during migration/testing phases while deduplicating duplicate firings within the same tick.
8. **Orchestrator Event Bus Integration:** `syncWebMcpRegistration()` automatically binds WebMCP lifecycle events to `orchestrator.events`, emitting `"webmcp-tool-activated"` and `"webmcp-tool-cancel"` and cleaning up listeners during unregistration.

### Tool Querying & Graceful Degradation (`getWebMcpTools`)

ShadowClaw provides `getWebMcpTools()` to safely query registered WebMCP tools across different browser environments:

1. Feature-detects `getTools()` on `document.modelContext` / `navigator.modelContext`.
2. If `getTools()` is absent (older browser builds or polyfills lacking `getTools`), returns an empty array `[]` without throwing.
3. Normalizes `inputSchema` on every returned tool so callers receive a JavaScript object regardless of Chrome version or polyfill implementation.

### Tool Interface Compatibility (PR #348 / Chrome 160+)

Starting in Chrome 160.0.8173.0 (PR #348) and `@w3c/webmcp-polyfill@^0.2.0` / `webmcp-types@^0.2.0`, `getTools()` returns instances of the `Tool` WebIDL interface instead of `RegisteredTool` dictionaries:

- **`source` replaces `window`:** `Tool#source` exposes the `WindowProxy` of the registering document (or `null` if no longer active). Use `getWebMcpToolSource(tool)` (or `tool.source ?? tool.window` until Chrome 160 reaches Stable on January 5, 2027) for backwards compatibility.
- **`null` for omitted fields:** `inputSchema`, `outputSchema`, and `annotations` are `null` instead of `undefined` when not provided at registration. `getWebMcpTools()` omits `null` `outputSchema` and `annotations` fields, while `serializeWebMcpTool()` explicitly normalizes omitted fields to `null`.
- **Prototype attributes & non-serializability:** Because `Tool` is a WebIDL interface object, `JSON.stringify(tool)` returns `"{}"`, `{ ...tool }` copies no properties, and `structuredClone(tool)` throws. Read attributes explicitly or use `getWebMcpTools()` / `serializeWebMcpTool()`.
- **Genuine `Tool` identity for `executeTool()`:** Each `Tool` instance carries a unique internal ID/brand that `executeTool()` validates so executions target the exact registration returned by `getTools()`. ShadowClaw preserves raw `Tool` instances in a `WeakMap` so `executeWebMcpTool()` can unwrap normalized tools seamlessly.
- **Permissions Policy rejections:** Registration failures due to a disallowed `"tools"` permissions policy throw `DOMException("NotAllowedError")` (or `"SecurityError"` in earlier polyfills); `registerWebMcpTools()` bails out cleanly on both.

### Native Execution Dispatch & Execution Guards

When dispatching tool calls from external hosts via the Control Plane (`invoke-tool`):

1. **Client-Side Gating:** Verifies whether the tool is active in the conversation group (`group.toolTags`) or enabled globally (`toolsStore.enabledToolNames`). Disabled tools are rejected before execution.
2. **Native Tool Resolution:** Queries `ctx.getTools()` to find the genuine `Tool` interface instance (or legacy `ModelContextTool` dictionary) and passes it directly to `executeWebMcpTool(ctx, matchedTool, input)` (required by native Chromium and `@w3c/webmcp-polyfill@0.2.0`).
3. **Compatibility Fallbacks:** If the native call fails or `getTools()` does not yield a tool object, falls back through `{ name: toolName }`, string tool names, `navigator.modelContextTesting.executeTool`, extension `callTool`, or direct Web Worker execution via `executeTool(db, name, input, groupId, { allowedTools })`.
4. **Interactive Timeout:** Extends timeout up to 300 seconds for interactive tools (`ask_user`) to support user review.

**ShadowClaw's Role:**
ShadowClaw acts primarily as a **Tool Provider** via `registerTool()`, exposing built-in tools (Bash, Git, etc.) to the browser context for consumption by external AI agents. With `getWebMcpTools()`, `getWebMcpToolSource()`, `serializeWebMcpTool()`, and `executeWebMcpTool()`, ShadowClaw also acts as a robust tool consumer supporting tool discovery and execution with backwards-compatible schema and argument parsing and graceful degradation when running on older browsers or polyfill targets.

---

## Testing WebMCP Integration

When `document.modelContext` is available (with `navigator.modelContext` fallback for Chrome < 152), tools are registered through the browser's Model Context Protocol (via `@w3c/webmcp-polyfill` or native browser support). ShadowClaw provides `parseWebMcpInputSchema` to normalize input schemas across Chrome 154+ (native object) and Chrome < 154 (DOMString JSON) versions, `getWebMcpTools()` to safely query registered tools with graceful degradation, `getWebMcpToolSource()` / `serializeWebMcpTool()` for Chrome 160+ `Tool` interface compatibility, and `executeWebMcpTool()` to execute tools with backwards-compatible argument handling across Chrome 155+/160+ and legacy environments.

To test registered tools directly from the browser DevTools console:

```ts
// get available tools (returns Chrome 160+ Tool interface instances or legacy dictionaries)
var tools = await document.modelContext.getTools();

// format the tool list (explicitly read attributes; JSON.stringify(tool) returns "{}")
var formattedToolsJSON = JSON.stringify(
  tools.map((tool) => ({
    name: tool.name,
    title: tool.title,
    description: tool.description,
    origin: tool.origin,
    inputSchema: tool.inputSchema ?? null,
    outputSchema: tool.outputSchema ?? null,
    annotations: tool.annotations ?? null,
    // TODO: Remove `tool.window` fallback when Chrome 160 reaches Stable (January 5, 2027).
    hasSource: Boolean(tool.source ?? tool.window),
  })),
  null,
  2,
);

// list available tools
console.log(formattedToolsJSON);

// get the toast tool (keep the genuine Tool object for executeTool)
var [toastTool] = tools.filter((v) => v.description.includes("Show a toast"));

// run the toast tool (Chrome 155+ object syntax with backwards-compatible fallback)
const inputObject = { message: "Hello from 🦞 Shadow Claw!" };
try {
  await document.modelContext.executeTool(toastTool, inputObject);
} catch (e) {
  if (e.message?.startsWith("Failed to parse input")) {
    await document.modelContext.executeTool(
      toastTool,
      JSON.stringify(inputObject),
    );
  } else {
    throw e;
  }
}
```

You can also use the [Model Context Tool Inspector](https://chromewebstore.google.com/detail/model-context-tool-inspec/gbpdfapgefenggkahomfgkhfehlcenpd) Chrome extension for interactive visual debugging.
