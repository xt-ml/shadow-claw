# ShadowClaw E2E & Integration Test Architecture

Comprehensive testing guide for ShadowClaw covering the **browser-native E2E test suite** (Playwright Page Object Model) and the **server-side headless agent integration tests** (Jest).

## Architecture Overview

ShadowClaw features a **dual test architecture** tailored to its two runtime modes:

1. **Browser E2E Test Suite (`e2e/`)**: Powered by Playwright using the Page Object Model (POM). Validates frontend user interfaces, Web Components, reactive signals, Web Worker orchestrator loops, sandboxed OPFS/IndexedDB storage, WebVM/just-bash shell emulation, and PWA/Electron workflows.
2. **Server-Side Headless Agent & CLI Integration Tests (`src/cli/` & `src/`)**: Powered by Jest. Validates the host-native CLI agent participant (`shadow-claw agent run`), WebRTC agent listener and peer orchestration (`shadow-claw agent listen`, `shadow-claw webrtc listen`), peer-to-peer prompting and file transfers (`shadow-claw send-file`, `shadow-claw send --file`), shared synced folders persistence, 3-way delta sync, and agent tools (`src/db/shared-folders.test.ts`, `src/subsystems/channels/folder-sync.test.ts`, `src/worker/tools/workspace/shared-folder-tools.test.ts`), P2P invites, identity/KEX, serverless SDP, media calls, multi-rendezvous, content resolution, optional Node-only DHT/Holepunch plugins, package cache mirror, and CLI diagnostics (`peer-invite`, `peer-identity`, `peer-kex`, `serverless-sdp`, `peer-media`, `multi-rendezvous`, `content-resolver`, `libp2p-backbone`, `holepunch-bridge`, `pkg-cache`, `join`, `doctor`), direct tool inspection and execution (`shadow-claw agent tools`, `shadow-claw agent tool`), remote skill and tool discovery and importing (`shadow-claw agent import`), OKF knowledge bundle CLI and subsystem tests (`shadow-claw okf`, `src/cli/commands/okf.test.ts`, `src/subsystems/okf/*.test.ts`), `okf://` MCP resource tests (`src/server/mcp/okf-resources.test.ts`), SQLite database storage (`src/db/sqlite/`), Node filesystem handle abstraction (`src/storage/node-fs-handle.ts`), and headless tool capability execution (`src/worker/utils/execute-tool.headless.test.ts`).

### Browser E2E Directory Structure

e2e/
├── components/ # Reusable component objects for UI regions
│ ├── nav.component.ts # Navigation between pages + settings, auth, and back to chat
│ ├── message-input.component.ts # Message input field + send button
│ ├── chat-actions.component.ts # Chat actions (stop, clear, new conversation)
│ ├── file-browser.component.ts # File browser component
│ └── conversations.component.ts # Conversations list and conversation-selection logic
├── pages/ # Page objects representing app views
│ ├── app.page.ts # Root app + navigation
│ ├── chat.page.ts # Chat interface
│ ├── files.page.ts # Files browser
│ ├── tasks.page.ts # Task scheduler
│ └── settings.page.ts # Settings panel
├── shared/ # Low-level utilities and helpers
│ ├── index.ts # DB helpers, constants, wait functions
│ └── mock-llm.ts # Mock LLM router with multi-turn tool call and streaming support
├── fixtures.ts # Shared test fixtures (app, chat, files, tasks, settings, conversations)
├── \*.test.ts # Test suites
│ └── agent-tools.test.ts # Multi-turn agent tool execution loop (write_file) and error handling
│ └── call-stage.test.ts # Voice, video chat & screenshare call controls, incoming banner, and minimized PiP persistence
│ └── chat.test.ts # Chat interface verification, local AI onboarding dialog on direct routes, and slash commands
│ └── cls-ssr-hydration.test.ts # SSR-to-CSR hydration layout shift (CLS < 0.02) verification
│ └── conversations.test.ts # Conversation CRUD + delete-dialog keyboard accessibility
│ └── files.test.ts # File browser upload + file/folder creation operations
│ └── navigation.test.ts # App-level navigation, shared floating terminal persistence in host shadowRoot, and WebVM toggle visibility across views including Settings
│ └── settings.test.ts # Settings persistence (max iterations, streaming, assistant name)
│ └── streaming-chat.test.ts # Chat flow with mock SSE streaming + non-streaming
│ └── task-crud.test.ts # Task CRUD (create, edit, toggle, delete)
│ └── tasks.test.ts # Task interface and toggle verification
│ └── file-viewer.test.ts # File viewer component integration coverage
│ └── file-viewer-monaco.test.ts # Opt-in lazy Monaco editor, mobile layout, theme parity, and fallback coverage
│ └── share-target.test.ts # Web Share Target import flow
│ └── shared-folders.test.ts # Shared synced folders create, share, connect/disconnect persistence, and Peers & Conflicts dialog
│ └── orchestrator.test.ts # System integration coverage
│ └── storage.test.ts # System integration coverage
│ └── webvm-kiosk.test.ts # Kiosk boot overlay, ?kiosk=0 bypass, error escape hatch, and X11 window lock coverage
└── README.md # This file

## Security and Test Bridge

ShadowClaw production builds are hardened against unauthorized access and environment manipulation. To maintain testability without compromising security, the system uses a dedicated **E2E Test Bridge**.

### Global Hardening

Browser APIs like `fetch` and `crypto.subtle` are locked (`non-configurable`, `non-writable`) to prevent monkey-patching.

### The E2E Bridge (`__SHADOWCLAW_E2E__`)

During testing, Playwright enables the bridge by setting `window.__SHADOWCLAW_E2E_ENABLE__ = true` with `page.addInitScript(...)` before app bootstrap. When enabled, the app installs a secure bridge on `window.__SHADOWCLAW_E2E__`. This bridge is the **exclusive** way for tests to interact with internal state.

Example setup:

```js
await page.addInitScript(() => {
  window.__SHADOWCLAW_E2E_ENABLE__ = true;
});
```

**Available Bridge Methods:**

- `isReady()`: Returns `store.ready` status.
- `getDb()`: Returns the live IndexedDB handle.
- `getActiveGroupId()`: Returns the current conversation ID.
- `configureProvider(id, key, model, streaming)`: Rapidly configures the orchestrator for testing.
- `createConversation(name)` / `switchConversation(id)` / `loadTasks()`: High-level store wrappers.

### Testing and Environment Locking

Environment locking is **automatically disabled** during E2E runs to allow Playwright's network interception and mocking. However, tests should still verify that the production security guards are in place where applicable.

## Core Principles

### 1. **Page Object Model (POM)**

- **Page Objects** (`pages/*`) represent full application views and orchestrate component objects
- **Component Objects** (`components/*`) represent reusable UI regions (nav bar, chat actions, file browser)
- Tests interact with **intent-based methods** (e.g., `chat.sendMessage()`) rather than raw selectors

### 2. **Fixtures Over Setup Boilerplate**

All tests use shared fixtures from `fixtures.ts`:

```js
import { test, expect } from "./fixtures.js";

test("example", async ({ app, chat }) => {
  // app is already initialized and ready
  await chat.open();
  await chat.sendMessage("Hello!");
});
```

**Available Fixtures:**

- `app` — Root `AppPage`, auto-navigated to `/` and ready
- `chat` — `ChatPage` instance (requires `.open()` to navigate)
- `files` — `FilesPage` instance
- `tasks` — `TasksPage` instance
- `settings` — `SettingsPage` instance (requires `.open()` to navigate)
- `conversations` — `ConversationsComponent` instance (sidebar conversation list)
- `page` — Raw Playwright `Page` (for low-level browser API checks)

**Offline Isolation:**

`e2e/fixtures.ts` registers a default `context.route("**/*", ...)` handler that aborts unmocked non-localhost HTTP(S) requests with `internetdisconnected` so tests stay 100% offline-capable. Tests that need to mock an external endpoint should register a `page.route(...)` handler and fall through with `route.fallback()` (rather than `route.continue()`) so the context-level offline guard still applies to unhandled requests.

### 3. **Component Composition**

Page objects compose smaller component objects for reusability:

```js
// chat.page.ts
import { MessageInputComponent } from "../components/message-input.component.ts";

export class ChatPage {
  constructor(app) {
    this.messageInput = new MessageInputComponent(this.host);
  }

  async sendMessage(text) {
    await this.messageInput.fillAndSend(text);
  }
}
```

### 4. **No Raw `page.evaluate` in Tests**

Avoid `page.evaluate()` for normal DOM interaction and assertions. Instead:

- ✅ Use page object methods: `chat.messageCount()`
- ✅ Use component locators: `chat.messages()`
- ❌ Avoid: `page.evaluate(() => document.querySelector(...))`

Use `page.evaluate()` only when you need browser-only APIs or app-internal bridge/state access that page objects cannot represent cleanly (for example IndexedDB/OPFS checks, share-target setup, or orchestrator bridge checks).

## Writing Tests

### Test Structure

```js
import { test, expect } from "./fixtures.js";

test.describe("Feature Name", () => {
  test("should do something", async ({ chat }) => {
    await chat.open();
    await chat.sendMessage("Test message");

    expect(await chat.messageCount()).toBe(1);
  });
});
```

### Using Components

For granular control, access component objects directly:

```js
test("should validate input", async ({ chat }) => {
  await chat.open();

  // Use component directly
  await chat.messageInput.fill("Draft message");
  await chat.messageInput.expectSendEnabled();

  // Or use convenience methods
  await chat.fillMessage("Another message");
});
```

### Navigation Patterns

```js
// Navigate via app fixture
test("multi-page flow", async ({ app, chat, files }) => {
  await app.navigateTo("chat");
  // interact with chat

  await app.navigateTo("files");
  // interact with files
});

// Or use page.open()
test("direct navigation", async ({ chat }) => {
  await chat.open(); // navigates to chat and waits for ready
});
```

## Component Object Guide

### `NavComponent`

Handles app-level navigation and page switching.

**Methods:**

- `navigateTo(pageId)` — Click nav item and wait for page activation
- `currentPageId()` — Get active page ID
- `navItemCount()` — Count navigation items
- `isPageActive(pageId)` — Check if a page is currently active

### `MessageInputComponent`

Manages chat message input, attachment button, and send button.

**Methods:**

- `fill(text)` — Type into textarea
- `send()` — Click send button
- `attach()` — Click file attachment button
- `fillAndSend(text)` — Combined fill + send
- `placeholder()` — Get placeholder text
- `expectVisible()` — Assert textarea and buttons are visible
- `expectSendEnabled()` / `expectSendDisabled()` — Assert button state

### `ChatActionsComponent`

Provides backup/restore/compact/clear operations.

**Methods:**

- `downloadButton()`, `restoreButton()`, `compactButton()`, `clearButton()` — Locators
- `expectAllActionsPresent()` — Assert all action buttons exist
- `downloadChat()`, `clearChat()`, `compactChat()` — Action methods

### `ConversationsComponent`

Manages sidebar conversation CRUD operations.

**Methods:**

- `host()` — Locator for `<shadow-claw-conversations>`
- `items()` — All conversation items in the list
- `item(groupId)` — Specific conversation item by group ID
- `activeItem()` — The currently active (selected) conversation
- `itemName(locator)` — Get name text of a conversation item
- `createButton()` — The "+" create conversation button
- `createDialog()` — Create conversation dialog
- `createInput()` — Create dialog input field
- `createOkButton()` — Create dialog confirm button
- `renameButton(itemLocator)` — Rename button (visible on hover)
- `renameDialog()` — Rename dialog
- `renameInput()` — Rename dialog input field
- `renameOkButton()` — Rename dialog confirm button
- `deleteButton(itemLocator)` — Delete button (visible on hover)
- `deleteDialog()` — Delete confirm dialog
- `deleteOkButton()` — Delete confirm button
- `deleteCancelButton()` — Delete cancel button
- `count()` — Count of conversations
- `activeConversationName()` — Name of the active conversation
- `expectCount(count)` — Assert a specific number of conversations
- `createConversation(name)` — Create a conversation via the create dialog
- `renameConversation(itemLocator, name)` — Rename an existing conversation
- `deleteConversation(itemLocator, confirmDelete)` — Delete or cancel delete

### `FileBrowserComponent`

Handles file list, breadcrumbs, and upload UI.

**Methods:**

- `fileList()`, `breadcrumbs()`, `uploadButton()`, `backupButton()` — Locators
- `fileItem(name)` — Locate specific file by name
- `expectCoreUi()` — Assert file list and upload controls are present
- `navigateToBreadcrumb(index)` — Click breadcrumb link

Behavior notes:

- Files view supports drag-and-drop uploads and shows an in-panel upload progress bar.
- New-item dialog supports creating either a file or a folder via the `Create as folder` toggle.
- `Host -> VM` and `VM -> Host` sync buttons are mode-gated; they render only when VM mode is `9p`. File edits, creations, renames, moves, deletes, uploads, and zip restores in `<shadow-claw-files>` and `<shadow-claw-file-viewer>` also trigger automatic digest-tracked `Host -> VM` sync via `orchestratorStore.syncHostWorkspaceToVM`.

### Tools Configuration Elements

The `<shadow-claw-tools>` component includes interactive controls for managing tool configuration:

- **Internet Access Control (moved to Settings → Networking)**: The shared **Allow full internet access** toggle (`vm_bash_full_internet_access`) moved from `<shadow-claw-tools>` to `<shadow-claw-networking>` (`[data-setting="internet-access-toggle"]` / `#internet-access-toggle`) and governs WebVM (Unkernel and v86), `just-bash`, `bash`, and `javascript`.
- **Web Search Proxy Toggle & Settings**: Checkbox (`.tools__web-search-proxy-toggle`), custom CORS proxy endpoint input (`.tools__web-search-proxy-input`), and custom search URL template input (`.tools__web-search-template-input`) to configure search routing for `web_search`.
- **Declarative Tool Toggles & Badges**: Checkboxes (`.tools__declarative-tool-toggle`) and `"declarative"` badges allowing independent enablement/disablement of declarative tools discovered in `.agents/tools/` (and backward-compatible `.agents/tools/main/`).
- **Remote Tool & Skill Importer (`.tools__import-btn` / `#toolsImportBtn`)**:
  - Launches the Remote Tool Import modal (`.tools-import-modal`).
  - Source URL input (`.tools-import-input`) and quick-pick presets selector (`.tools-import-preset-select`) targeting RFC v0.2.0 manifests (`/.well-known/agent-skills/index.json`).
  - Discovery catalog inspection with category tabs (tools, skills, scripts), item cards, checkbox selections, and expandable schema/code preview drawers (`.tools-import-detail-dialog`).
  - Options for automatic enablement of imported tools (`#toolsImportAutoEnable`) and destination overwrite toggle (`#toolsImportOverwrite`).
  - Executes batch downloading, SHA-256 integrity verification, and OPFS persistence to `.agents/tools/`, `.agents/skills/`, and `.agents/scripts/` (with backward-compatible `main/` reads).
  - Testing considerations: mock remote manifest endpoints via Playwright route interception (`page.route('**/.well-known/agent-skills/index.json', ...)`) and verify OPFS persistence via the `__SHADOWCLAW_E2E__` bridge.
- **WebMCP Toggle** (`.tools__webmcp-toggle`): Toggles integration with browser's Model Context Protocol (supporting normalized input and output schemas, output schema result validation, and multimodal result normalization via `normalizeWebMcpToolResult`).
- **WebMCP Mode selector** (`.tools__webmcp-mode`): Selects the WebMCP execution mode.

## Page Object Guide

### `AppPage`

Root application controller. Automatically initialized by `app` fixture.

**Properties:**

- `page` — Playwright Page
- `root` — `shadow-claw` root locator
- `nav` — `NavComponent` instance

**Methods:**

- `open()` — Navigate to `/` and wait for app ready
- `waitForReady()` — Wait for custom element definition + active page
- `navigateTo(pageId)` — Delegate to `nav.navigateTo()`
- `navigateToWithOpenDialog(pageId)` — Navigate via app API when a dialog is open (including wrapped native `<dialog>` usage)
- `currentPageId()` — Get active page ID
- `chatComponent()`, `filesComponent()`, `tasksComponent()`, `toolsComponent()`, `toastComponent()` — Component locators

### `ChatPage`

Chat interface controller.

**Properties:**

- `messageInput` — `MessageInputComponent`
- `actions` — `ChatActionsComponent`

**Methods:**

- `open()` — Navigate to chat page
- `fillMessage(text)` — Fill message input
- `sendMessage(text)` — Fill and send message
- `messageCount()` — Count rendered messages
- `expectCoreUi()` — Assert input, send button, and message container exist

Behavior notes:

- Chat can show a transient model download progress panel when using Prompt API or Transformers.js Browser providers.
- Assertions around that panel should be state-based (present/hidden) and not rely on fixed timing.
- **Transformers.js Testing**: ShadowClaw defaults out-of-the-box in the browser to Transformers.js (`transformers_js_browser` with `onnx-community/Qwen3-0.6B-ONNX`). Verify onboarding dialog interactions (including when first browsing directly to static deployment routes such as `/chat`), chunked model download progress estimation (via Hugging Face tree API), local inference (defaulting to `q4f16`), and dynamic Jinja chat-template parsing when using local models.
- **Prompt API Testing**: When testing the optional native browser Prompt API (`prompt_api`), verify that requests route through `invokeWithPromptApi()`, ensure native hardware API detection functions when available, and verify graceful degradation to local Transformers.js polyfills when native Prompt API is unavailable. Note that the onboarding dialog routes users to Transformers.js by default and does not assert Prompt API as default. Settings > AI also provides a "Download Local AI Model" button (`prepare-builtin-ai-model`) to trigger user-activation and model preparation with real-time download progress.
- **Provider Help Dialogs**: When a provider request fails, the application may display a contextual help dialog. Use `app.navigateToWithOpenDialog()` to test flows that interrupt navigation with dialogs, or verify dialog content via standard locators on the `.app-dialog` component.
- **Attachment Capabilities**: When testing file attachments, keep in mind that the application dynamically selects native vs. fallback delivery based on model capabilities (`src/content/attachment-capabilities.ts`).
- **Confirmation Flows**: Destructive chat actions (for example message delete and compact) use app-level dialogs, so tests should assert dialog behavior rather than native `window.confirm()`.
- **Subagent Testing**: Subagent invocations run in a parallel, isolated worker context. Verify concurrency limits (`SUBAGENT_MAX_PARALLEL`) and correct execution routing without polluting the parent agent's message history.
- **Subagent Workspace/Model Policy Testing**: Verify `SUBAGENT_WORKSPACE_MODE` behavior (`automatic`, `parent`, `isolated`) and conversation-level subagent selection policy (`automatic` vs `manual` pinned provider/model) route to the expected workspace and model.
- **Provider Runtime Override Testing**: For conversation-level overrides, verify Bedrock proxy (`authMode`, `profile`, `region`) and Llamafile / Agentfile (`host`, `mode`, `offline`, `port`) values propagate to runtime headers and provider calls.
- **Shared State Testing**: For Multi-Agent flows, verify that `STATE_SNAPSHOT` and `STATE_DELTA` events correctly synchronize state across participants and properly render in the UI.
- **`ask_user` Testing**: When the agent calls `ask_user`, the worker blocks on a pending promise until the UI sends back an `ask-user-response` message containing the user's answer. E2E tests that trigger this flow must simulate that postMessage dispatch to unblock the agent; otherwise the invocation will hang.
- **Skill Slash Commands & Declarative Tool Chains**: Slash commands like `/toast-random-number` or `/skill-creator` trigger skill workflows directly. For declarative skills with `execution: { type: "tools", tools: [...] }`, execution dispatches to `executeToolChain` on the worker thread without calling LLM providers. E2E tests can trigger slash commands via `chat.sendMessage("/skill-name")` and verify target side-effects (e.g. toasts, chat text) while respecting `suppressToast` and `suppressOutput` settings.

### `FilesPage`

File browser controller.

**Properties:**

- `browser` — `FileBrowserComponent`

**Methods:**

- `open()` — Navigate to files page
- `fileList()`, `uploadButton()`, `fileInput()`, `breadcrumbs()` — Delegate to browser component
- `allButtons()` — Return all file-page buttons

### `TasksPage`

Task scheduler controller.

**Methods:**

- `open()` — Navigate to tasks page
- `allButtons()`, `textInputs()`, `toggles()` — Locator helpers
- `taskLikeElements()` — Query task-related DOM nodes
- `createTask(schedule, prompt, options)` — Create a task via the add-task dialog (supports `freshContext` and `subagent` options)

### `SettingsPage`

Settings panel controller.

**Methods:**

- `open()` — Navigate to settings page
- `expandAiSettings()` — Expand AI section when collapsed
- `expandModelProviderSettings()` — Expand Model Provider section when collapsed
- `llm()` — LLM settings sub-component locator
- `maxIterationsInput()` — Max iterations number input
- `saveMaxIterationsButton()` — Save max iterations button
- `streamingToggle()` — Streaming toggle checkbox
- `providerSelect()` — Provider select dropdown
- `modelSelect()` — Model select dropdown
- `apiKeyInput()` — API key input
- `saveApiKeyButton()` — Save provider / API key button
- `assistantNameInput()` — Assistant name input
- `saveAssistantNameButton()` — Save assistant name button
- `overridePrerenderSkeletonToggle()` — Override pre-rendered skeleton toggle checkbox (`OVERRIDE_PRERENDER_SKELETON`)
- `sidebarPagesHiddenToggle()` — Toggle visibility for Pages navigation item in sidebar
- `sidebarChatHiddenToggle()` — Toggle visibility for Chat navigation item in sidebar
- `sidebarTasksHiddenToggle()` — Toggle visibility for Tasks navigation item in sidebar
- `sidebarFilesHiddenToggle()` — Toggle visibility for Files navigation item in sidebar
- `taskServerConfig()` — Task server configuration component (`<shadow-claw-task-server>`)
- `controlPlaneConfig()` — Control plane configuration component (`<shadow-claw-control-plane>`)

## Shared Utilities (`shared/index.ts`)

### Constants

```js
export const appUrl = "http://localhost:8888";
export const TIME_SECONDS_ONE = 1000;
export const TIME_SECONDS_FIVE = 5000;
export const TIME_MINUTES_ONE = 60000;
```

### Helpers

- `getRunId()` — Generate unique run IDs for test artifacts
- `getAllGroupIds(page)` — Fetch IndexedDB session group IDs
- `waitForShadowClaw(page)` — Legacy helper (prefer `app.waitForReady()`)
- `navigateToPage(page, pageId)` — Legacy helper (prefer `app.navigateTo()`)

## Best Practices

### ✅ DO

- Use fixtures (`app`, `chat`, `files`, `tasks`) instead of manual setup
- Use page object methods for all interactions
- Compose page objects from component objects
- Write intent-driven assertions: `expect(await chat.messageCount()).toBe(2)`
- Use `toHaveCount()` instead of `toBeVisible()` for custom element hosts (they use `display: contents`)
- For mode-gated controls (for example VM sync buttons), assert hidden/visible state based on runtime VM mode
- Feature-gate tests that rely on browser-specific APIs (OPFS, IndexedDB)
- Feature-gate Prompt API flows when `LanguageModel` is unavailable in the browser build
- Isolate the application's runtime environment from the Service Worker in tests to prevent intermittent failures caused by background reloads or "controlling" state changes.
- For Prompt API UI checks, assert API-key input disablement and provider helper text in Settings
- For Provider Help dialogs, mock provider errors to trigger the dialogs and verify the contextual instructions and links.
- **Remote MCP Testing**: Verify tool discovery, execution, and automatic OAuth reconnection flows by mocking streamable HTTP responses and OAuth failure modes.
- **Proxy Security Testing**: Verify that the `/proxy` endpoint rejects non-HTTP/S schemes (`file:`, `ftp:`, etc.) with `400` and blocks private/loopback IP targets (`localhost`, `127.*`, `10.*`, `192.168.*`, `169.254.*`) with `403`. Use the unit tests in `src/server/utils/proxy-helpers.test.ts` for scheme and SSRF guard coverage; E2E tests should verify that the authenticated service-worker format (body-based JSON with `Content-Type: application/json`) is still allowed to reach local tool servers.
- **Page Navigation Testing**: When testing pages or file viewer navigation, ensure keyboard events (`ArrowLeft`/`ArrowRight`) are properly guarded and do not trigger when the active element is an input or content-editable. Swipe gestures can be simulated using mouse events (`mousedown`, `mousemove`, `mouseup`) or touch events; ensure drag/text-selection does not trigger a false swipe. Assert that same-origin links are validated via `isPossibleAppRoute` so non-app routes (e.g. standalone demo subpaths) bypass SPA navigation and trigger native browser navigation (`window.open`). Verify root pretty path resolution (mapping `/` and `/index.html` to `{ page: "pages", groupId: "br:main", path: "index.html" }` and resolving `{ page: "pages" }` back to `/`), and assert that in-feed scroll / scroll-spy `replaceState` navigations with `inFeedScroll: true`, `scrollSpy: true`, or `suppressRouter: true` do not trigger router route changes or re-renders. Verify `#postsFeed` detection across all nesting depths — direct DOM, `shadow-claw-pages` shadow root, and `shadow-claw`'s shadow root (including nested `shadow-claw-pages` shadow root) — so feeds in deeply nested DSD containers correctly suppress routing. Assert that `OrchestratorStore.init()` pins `activePinnedPage` to `defaultPinnedPage` (not the last-visited page) when any feed-scroll history flag is present, even when the pathname is a non-root URL. Assert that syndication feed routes (`/feed/`, `/feed/atom/`, `/feed/rdf/`, `/feed/rss.xml`, `/atom.xml`, etc.) are recognized by `isFeedRoute` and bypassed by SPA routing in both `isPossibleAppRoute` and `resolvePrettyPathToRoute`, triggering direct native browser navigation (`window.location.assign`). Verify that initial app hydration captures `initialLocationUrl` and guards against in-feed scroll state (`inFeedScroll`, `scrollSpy`, `suppressRouter`) when `#postsFeed` is active to prevent unwanted page route transitions during feed hydration. Assert that anchor navigation (`#id` or `a[name="id"]`) smoothly scrolls target elements into view in rendered shadow DOM containers and sandboxed preview iframes via `handleAnchorNavigation` and `shadow-claw-scroll-to-anchor` postMessage events, waiting for pending images to settle before re-checking scroll position, listening for `hashchange` events alongside `popstate`, and asserting `scroll: "manual"` during navigation interception. Assert that preview iframes carry `allow="fullscreen; clipboard-write"` and that embedded content calling `navigator.clipboard.writeText()` succeeds without a SecurityError. Verify that configurable `.pages__viewer` layout tokens (`--shadow-claw-pages-viewer-margin`, `--shadow-claw-pages-viewer-max-width`, `--shadow-claw-pages-viewer-width`) are present in `ShadowClawPages.styles` and correctly constrain and centre the page content area when applied from a host stylesheet.
- **SSR-to-CSR Hydration & Layout Shift Testing (`cls-ssr-hydration.test.ts`)**: Verify that pre-rendered Declarative Shadow DOM (DSD) HTML shells hydrate into client-side custom elements (`shadow-claw`, `shadow-claw-pages`) without visual jumping or Cumulative Layout Shift, enforcing a strict `CLS < 0.02` threshold. Assert that hidden preview iframes remain suppressed (`[hidden] { display: none !important; }`), container heights are preserved across navigations, and `hasExistingRendered` waits for the iframe `load` event before swapping containers, eliminating jarring wide-SSR to narrow-CSR FOUC transitions. Assert that build-time image optimizations (`optimizeImgTags`) inject explicit `width` and `height` attributes alongside `loading="eager" fetchpriority="high"` on hero images and `loading="lazy"` on subsequent images.
- **Configurable Page Rendering Mode Testing**: Verify that `shouldPageRenderInIframe` defaults to sandboxed `<iframe>` rendering for HTML pages (`index.html`, etc.), and renders directly into the shadow DOM container when frontmatter (`iframe: false`, `render: "shadow"` | `"direct"`, `shadowDom: true`) or site configuration (`pages.iframe: false`, `pages.render: "shadow"` | `"direct"`, `pages.shadowDom: true`, `pages.directPages`, `pages.shadowDomPages`) opts out of iframes. Assert that `pages.iframePages` re-enables iframe isolation for specific pages when `pages.iframe: false` is configured globally.
- **Sidebar Visibility & Fallback Testing**: When verifying sidebar toggle controls, assert that hiding the currently active view triggers automatic navigation to the next available visible view (`getDefaultSidebarPage`). For custom slotted sidebar links (`[slot="sidebar"]`, `[slot="sidebar-nav"]`, etc.), assert that link elements accurately reflect `.active` classes and `aria-current="page"` across route navigations, and clicking slotted links on mobile viewports (<896px) auto-closes the sidebar drawer. During in-feed scrolling, assert that slotted links synchronize synchronously to the target article URL without off-by-one highlighting lags.
- **Theming & Stylesheet Testing**: When testing custom themed deployments or template sites (`theme.stylesheet`), assert that `<link rel="stylesheet">` tags are placed before `</head>` in the document head without corrupting inlined scripts. Verify that layout tokens (e.g. `--shadow-claw-sidebar-footer-display: none;`, `--shadow-claw-header-main-toggle-display: none;`) correctly apply to shadow DOM elements, slotted `.sidebar-custom-sections` elements scroll independently within `max-height: calc(100dvh - 4rem)`, and preview iframes correctly load the custom stylesheet and inherit computed `--*` CSS custom properties. Assert that `.light-mode` and `.dark-mode` classes are synchronized onto `document.body` as well as `document.documentElement` during bootstrap (`theme-init.ts`) and store updates (`themeStore`), and that preview iframe bridges (`file-viewer-preview-bridge.js`, `build-html-page-srcdoc.ts`) synchronize classes and `style.colorScheme` across both elements.
- **Custom Element Guard & Script Initialization Testing**: When testing custom elements in E2E or unit suites, verify that registering unapproved custom element tags throws a security error and DOM injection of unapproved custom element tags results in immediate removal by the DOM mutation guard. For custom element script descriptors (`customElements.scripts`), verify that object entries (`{ id?, name?, src, global?, autoload?, hasInit?, type?, async?, defer? }`) are correctly parsed alongside legacy URLs, and `init()` is executed exclusively when `hasInit: true`. Pre-rendering (`buildCustomElementScriptTags`) must emit companion inline modules executing `init()` for `hasInit: true` scripts, and SSR DSD hydration must load and execute `init(rendered)` for autoloaded scripts. Assert that local script paths are normalized to root-relative URLs (`normalizeCustomElementScriptSrc`) to prevent 404s on subroutes. Verify that page-level dependencies declared via frontmatter (`dependencies:` or `scripts:`) and automatic content scanning (detecting `<tag-name>` elements or inline script tags in markdown) resolve approved script descriptors for both SSR pre-rendering and client-side page rendering, falling back gracefully for legacy configs lacking an `id`.
- **Sandboxed Iframe & Storage Proxy Testing**: Verify preview iframe navigation and storage bridges in `file-viewer-preview-bridge.js` and `iframe-storage-bridge.js`. Assert that link clicks and programmatic navigation (`location.href`, `location.assign()`, `location.replace()`) relay navigation messages to the parent frame via `postMessage`, rebuilding the iframe `srcdoc` with injected `location.search` parameters before custom element scripts execute. Assert that `IndexedDB` and `localStorage` CRUD operations are proxied via `shadow-claw-storage-proxy` to parent storage, `showOpenFilePicker` and `showSaveFilePicker` degrade gracefully to input/download triggers, ServiceWorker/caches getters are trapped without `SecurityError` rejections, and `IframeBroadcastProxy` relays BroadcastChannel messages while suppressing command echo feedback loops via `isRelayingCommandFromParent`.
- **Peer & Room File Sharing Testing**: When verifying file actions in `<shadow-claw-files>` and `<shadow-claw-file-viewer>`, ensure tests assert that peer transfer options (`.files__send-peer`, `.modal-share-dropdown`) appear strictly when the conversation is a peer (`peer:...`) or room (`room:...`), and remain hidden in non-peer conversations. Verify that clicking peer transfer options correctly calls the underlying channel/store methods, shows typing indicators during transfer, and renders the sent attachment in the local chat stream.

### ❌ DON'T

- Hard-code selectors in test files
- Use `page.evaluate()` for DOM queries (use page objects instead)
- Call `page.goto()` directly (use `app.open()` or `chat.open()`)
- Skip tests without a clear, documented reason
- Use `toBeVisible()` on `<shadow-claw>` or other custom element hosts

## Running Tests

```bash
# Run all E2E tests
npm run e2e

# Run specific test file
npm run e2e -- chat.test.ts

# Run with UI mode (interactive debugging)
npm run e2e -- --ui

# Run with specific browser
npm run e2e -- --project=chromium

# Generate HTML report
npm run e2e -- --reporter=html
```

### Build, CLI & Headless Agent Regression Tests

The build, CLI, prerender, and headless agent test suites live under `src/cli/` and `src/` and run through the project Jest configuration. Coverage includes:

- **CLI Commands & Utilities**: `build`, `dev`, `run`, `serve`, `server`, `init` (`src/cli/commands/init.test.ts` covering standard workspaces and kiosk/recipe flags), `recipe` (`src/cli/commands/recipe.test.ts` covering `validate`, `import`, and `export` across Dockerfile/cloud-init/Dev Container/POSIX shell targets), `clients`, `send` (`src/cli/commands/send.test.ts` covering prompts, file attachments, and remote replies), `send-file` (`src/cli/commands/send-file.test.ts` covering direct P2P transfers and prompt execution), `backup`, `tasks`, `mcp`, `icons` (`src/cli/site-config/generate-icons.test.ts` covering multi-size raster icon suite generation, ICO encoding, monogram fallback, SHA-256 fingerprinting, and template build isolation), `skills` / `agent skills` (`src/cli/utils/migrate-skills.test.ts` and `src/cli/commands/agent.test.ts` covering Open Agent Skills `npx skills` delegation, `skills.sh` registry searching, `skills-lock.json` provenance, local skill imports, `sync`, `init`, `remove`, and graceful native fallback), `skills:index` (`src/cli/commands/skills-index.test.ts` covering RFC v0.2.0 manifest generation, symlinked skill traversal, dual-layout deduplication, and companion `files` arrays), `webrtc` / `webrtc listen` (`src/cli/commands/webrtc-listen.test.ts` covering orchestration loop dispatch, transfer handling, and ping), `join` (`src/cli/commands/join.test.ts` covering compact `?join=`, legacy `?peer=`/`?room=` URLs, `--accept-server` consent, and `--dry-run`), `doctor` (`src/cli/commands/doctor.test.ts` covering WebRTC, STUN/NAT, mDNS, and post-quantum crypto diagnostics), `peer-id`, `--version`, `agent` (`src/cli/commands/agent.test.ts` covering init, models, tools, skills, tool execution, system prompt overrides and disabling (`--no-system-prompt`, `--system-prompt none`), uncached model download confirmation guards, remote RFC v0.2.0 / GitHub shorthand / local directory imports, SIGINT signal handling, and `agent listen`), `agent model` (`src/cli/commands/agent-models.test.ts`), and native AI tasks (`src/cli/commands/native-ai-task-handler.test.ts`), plus build-time recipe resolution (`src/cli/site-config/webvm/resolve-webvm-recipes.test.ts`).
- **Agent File Attachments (`agent run -f`)**: Repeatable `-f, --file` loading and MIME inference (`src/cli/utils/load-cli-attachments.test.ts`), missing-file errors (`src/cli/commands/agent.test.ts`), and attachment persistence on the saved user message (`src/cli/commands/agent-file-attachments.test.ts`). Additional coverage in `src/cli/commands/agent.test.ts`: single image encoded as base64 content block, two images both delivered as inline blocks (multi-file `-f` flag), oversized image (>3 MB default) triggering a `stderr` warning and falling back to a text reference, `--max-image-size` raising the per-image byte limit so larger images are sent inline, and `streaming-error` events from the provider surfaced as `{ success: false }` instead of being silently swallowed.
- **Model Download, Browsing & Progress Bar Utilities**: Hugging Face ONNX and Llamafile model querying, interactive paginated and searchable model browsing with in-memory session caching, downloading, write stream lifecycle cleanup, and recursive local caching inspection with partial download detection (`src/cli/utils/local-models.test.ts`), terminal progress bar (`src/cli/utils/progress-bar.test.ts`), and cache directory resolution (`src/cli/utils/resolve-cache-dir.test.ts`).
- **Headless Agent Subsystems**: SQLite database implementation (`src/db/sqlite/*.test.ts`), Node.js filesystem directory handle polyfill (`src/storage/node-fs-handle.test.ts`), custom element security guards (`src/security/custom-element-guard.test.ts`), headless tool execution, guards, and capability matrix (`src/worker/utils/execute-tool.headless.test.ts`, `src/worker/utils/declarative-tool-executor.test.ts`, `src/worker/utils/guards.test.ts`, `src/worker/tools/builtin-ai/builtin-ai.headless.test.ts`), peer collaboration tools (`src/worker/tools/peer/prompt-peer.test.ts`, `src/worker/tools/workspace/send-file.test.ts`), Phase 0 P2P foundation suites (`src/utils/peer-invite.test.ts`, `src/security/peer-identity.test.ts`, `src/security/peer-kex.test.ts`, `src/subsystems/channels/peer-invite-tokens.test.ts`, `src/components/shadow-claw/utils/process-join-query-param.test.ts`), Phase 1 P2P discovery & QR suites (`src/subsystems/channels/serverless-sdp.test.ts`, `src/components/common/shadow-claw-qr-scanner/shadow-claw-qr-scanner.test.ts`, `src/server/mdns-discovery.test.ts`), shared cross-cutting utilities (`src/utils/*.test.ts` including `src/utils/seo.test.ts` and `src/utils/extract-tool-brief.test.ts`), dialog base-path link resolution (`src/components/shadow-claw/utils/request-dialog.test.ts`), and default provider/model configuration (`src/config/headless.test.ts`).
- **Static Publishing & Prerendering**: Attribute-order-agnostic DSD shell container replacement and non-JavaScript SSR page visibility (`src/cli/prerender/dsd-shell/prerender-dsd-shell.test.ts`), pretty path generation (`src/cli/prerender/pretty-paths/prerender-pretty-paths.test.ts`), image optimization (`src/cli/prerender/utils/optimize-img-tags.test.ts`), site configuration head metadata patching (`src/cli/site-config/apply.test.ts`), and template icon set generation (`src/cli/site-config/generate-icons.test.ts`).
- **Host-Native Offline Model Executors & Local Binary Drivers**: In-process Node.js Transformers.js execution (`src/worker/tools/node-transformers-executor.test.ts`, `src/server/services/transformers-runtime.test.ts`), Llamafile and Agentfile manager & executor with LocalBinaryDriver architecture and built-in tool schema catalogs (`src/worker/tools/node-llamafile-executor.test.ts`, `src/server/services/llamafile-manager.test.ts`, `src/server/routes/llamafile.test.ts`), and agent invocation loop with system prompt forwarding in headless mode (`src/worker/utils/handle-invoke.test.ts`).
- **WebVM Networking Bridges, Unkernel Storage, Kiosk Mode & Portable Recipes, X11 Forwarding, Agent Tools & Floating `@xterm/xterm` Terminal**: Built-in Wisp v1 / Gateway server bridges and SSRF security (`src/server/vm-net-bridge.test.ts`, `src/server/vm-wisp.test.ts`, `src/server/vm-gateway.test.ts`, `src/server/utils/vm-net-security.test.ts`, `src/utils/stream-mux.test.ts`), default `disabled` boot mode, Unkernel guest memory, `kwdata` disk, atomic Alpine `packages` repo rewrite (including tagged `dl-cdn` URLs), zero-server Alpine package backend, declarative `/etc/apk/repositories` reconciliation and pre-`apk` `/etc/apk/keys/*` staging (`src/utils/webvm-config.test.ts`, `src/shell/vm-recipe-runner.test.ts`), engine-aware guest file staging (`src/shell/vm-stage-files.test.ts`), declarative WebVM kiosk lifecycle (`src/stores/utils/apply-webvm-site-config.test.ts`, `src/core/theme-init.test.ts`, `src/components/shadow-claw/utils/kiosk-controller.test.ts`), offline-first Unkernel `CacheStorage` runtime caching and cache-aware availability probes (`src/shell/unkernel-asset-cache.test.ts`), digest-tracked host↔VM workspace auto-sync (`src/components/shadow-claw-files/shadow-claw-files.test.ts`, `src/components/shadow-claw-file-viewer/shadow-claw-file-viewer.test.ts`, `src/stores/orchestrator.test.ts`), duplicate boot prompt suppression and shell exit teardown (`vm-terminal-closed` with `exited: true, bootMode: "disabled"` across `src/shell/unkernel-vm.test.ts`, `src/shell/vm.test.ts`, `src/worker/utils/handle-message.test.ts`, `src/core/orchestrator/utils/handle-worker-message.test.ts`, and `src/components/settings/shadow-claw-webvm/shadow-claw-webvm.test.ts`), and v86 Wisp auto-fallback (`src/shell/unkernel-vm.test.ts`, `src/shell/unkernel-gateway-backend.test.ts`, `src/shell/vm.test.ts`), worker post-hydration reboot and `pendingVMReboot` handling (`src/worker/worker.test.ts`, `src/worker/utils/handle-message.test.ts`), cross-origin `blob:` worker deployment namespace resolution (`src/core/app-routes.test.ts`, `src/utils/runtime-assets.test.ts`), Unkernel `vsock` X11 display forwarding (`VM_X11_TRANSPORT` `"tcp"` loopback default / `"unix"` socket mode, `VM_X11_BACKDROP`), guest helper script (`x11-up`), `RootlessX11Presenter` resize/raise/`ForgetGravity` repaint patch, dynamic Unicode scratch keymap (`200..250`), stuck-key release, and `<shadow-claw-x11-window>` floating dialog rendering with shared `floating-window-controls.ts`, Pointer Events, viewport clamping, ARIA live status, keysym mapping, XDND v5 drag-and-drop & drop isolation/fallback (`src/components/shadow-claw-x11-window/utils/x11-xdnd-bridge.test.ts`), hidden `16px` IME proxy (`src/components/shadow-claw-x11-window/utils/x11-input-proxy.test.ts`), sticky-modifier accessory bar & 5-layer locale-extensible built-in OSK (`src/components/shadow-claw-x11-window/utils/x11-osk.test.ts`, `src/components/shadow-claw-x11-window/utils/x11-osk-layouts.test.ts`), runtime X11 keyboard overrides & toggle (`VM_X11_KEYBOARD_*`, `setVMX11KeyboardConfig`, `toggleVMX11Keyboard`), and primary-window kiosk locking (`src/shell/unkernel-x11-bridge.test.ts`, `src/shell/x11-guest-helper.test.ts`, `src/components/shadow-claw-x11-window/utils/rootless-x11-presenter.test.ts`, `src/components/shadow-claw-x11-window/utils/x11-fast-path-patch.test.ts`, `src/components/shadow-claw-x11-window/utils/x11-key-spec.test.ts`, `src/components/shadow-claw-x11-window/shadow-claw-x11-window.test.ts`, `src/components/shadow-claw/utils/handle-orchestrator-x11-connection.test.ts`), WebUSB / Web Bluetooth / Web Serial passthrough and v86/unsupported-browser degradation (`src/shell/unkernel-usb-bridge.test.ts`, `src/shell/unkernel-bluetooth-bridge.test.ts`, `src/shell/unkernel-serial-bridge.test.ts`, `src/utils/vm-usb-host.test.ts`, `src/utils/vm-bluetooth-host.test.ts`, `src/utils/vm-serial-host.test.ts`, `src/components/common/vm-usb-popover.test.ts`, `src/components/common/vm-bluetooth-popover.test.ts`, `src/components/common/vm-serial-popover.test.ts`, `src/components/shadow-claw/utils/handle-orchestrator-usb-connection.test.ts`, `src/components/shadow-claw/utils/handle-orchestrator-bluetooth-connection.test.ts`, `src/components/shadow-claw/utils/handle-orchestrator-serial-connection.test.ts`), worker ↔ UI X11 RPC (`src/worker/tools/vm/x11-rpc.test.ts`, `src/components/shadow-claw/utils/handle-orchestrator-x11-request.test.ts`, `src/core/orchestrator/utils/operations/vm.test.ts`), agent/WebMCP VM, X11, terminal, and preview tools (`src/worker/tools/vm/vm-status.test.ts`, `src/worker/tools/vm/x11-tools.test.ts`, `src/worker/tools/vm/terminal-tools.test.ts`, `src/worker/tools/vm/vm-preview-port.test.ts`), and floating `<shadow-claw-terminal>` `<dialog popover="manual">` with minimize tray, maximize, fullscreen, 8-edge resize, light/dark theme sync, PTY sizing, query-response sanitization, special keys, route navigation window-state preservation (`src/components/shadow-claw/utils/sync-terminal-placement.test.ts`), persistent host-shadowRoot mounting across routes including Settings, and Settings UI (`src/components/shadow-claw-terminal/*.test.ts`, `src/components/shadow-claw/shadow-claw.test.ts`, `src/components/settings/shadow-claw-networking/shadow-claw-networking.test.ts`, `src/components/settings/shadow-claw-webvm/shadow-claw-webvm.test.ts`).
- **Bluesky (AT Protocol) Regression Tests**: Shared config, DID/handle validation, and AT URI conversion (`src/utils/bluesky-config.test.ts`), catalog, cross-plugin connection preservation, and pure-`fetch` XRPC client with secret redaction (`src/subsystems/bluesky/*.test.ts`, `src/subsystems/email/connections.test.ts`), build-time `/.well-known/atproto-did` emission and existing-file fallback (`src/cli/site-config/bluesky/emit-bluesky-artifacts.test.ts`, `src/cli/site-config/apply.test.ts`, `src/cli/prerender/pretty-paths/prerender-pretty-paths.test.ts`), opt-in CSP and srcdoc lazy import (`src/security/custom-element-security.test.ts`, `src/components/shadow-claw-pages/utils/build-html-page-srcdoc.test.ts`), `<shadow-claw-bluesky-thread>` inert guard & safe DOM rendering (`src/components/shadow-claw-bluesky-thread/shadow-claw-bluesky-thread.test.ts`), Settings UI (`src/components/settings/shadow-claw-bluesky/shadow-claw-bluesky.test.ts`, `src/components/shadow-claw-settings/shadow-claw-settings.test.ts`), and opt-in agent tools + auth resolution (`src/worker/tools/bluesky/*.test.ts`, `src/worker/tools/bluesky/utils/resolve-bluesky-auth.test.ts`).

```bash
NODE_OPTIONS="--no-warnings --experimental-vm-modules" \
  npx jest --runInBand src/cli/cli.test.ts \
  src/cli/commands/agent.test.ts \
  src/cli/commands/agent-models.test.ts \
  src/cli/commands/agent-file-attachments.test.ts \
  src/cli/utils/load-cli-attachments.test.ts \
  src/cli/utils/migrate-skills.test.ts \
  src/cli/commands/native-ai-task-handler.test.ts \
  src/cli/commands/send.test.ts \
  src/cli/commands/send-file.test.ts \
  src/cli/commands/webrtc-listen.test.ts \
  src/cli/utils/local-models.test.ts \
  src/cli/utils/progress-bar.test.ts \
  src/cli/commands/peer-id.test.ts \
  src/cli/commands/mcp.test.ts \
  src/server/mcp/tools/built-in-tool-definitions.test.ts \
  src/server/mcp/tools/client-tool-names.test.ts \
  src/cli/commands/skills-index.test.ts \
  src/subsystems/skills/discover-skills.test.ts \
  src/subsystems/tools/remote/discovery.test.ts \
  src/subsystems/tools/remote/import-artifacts.test.ts \
  src/cli/utils/control-client.test.ts \
  src/cli/utils/webrtc-control-client.test.ts \
  src/cli/build/build.test.ts \
  src/cli/site-config/apply.test.ts \
  src/cli/site-config/generate-icons.test.ts \
  src/cli/site-config/feed/generate-feed.test.ts \
  src/cli/prerender/dsd-shell/prerender-dsd-shell.test.ts \
  src/cli/prerender/pretty-paths/prerender-pretty-paths.test.ts \
  src/cli/prerender/utils/optimize-img-tags.test.ts \
  src/cli/tools/precompress-assets.test.ts \
  src/service-worker/fetch-proxy.test.ts \
  src/server/middleware/static-files.test.ts \
  src/stores/theme.test.ts \
  src/security/custom-element-guard.test.ts \
  src/db/sqlite/open-sqlite-database.test.ts \
  src/storage/node-fs-handle.test.ts \
  src/utils/index.test.ts \
  src/utils/image-dimensions.test.ts \
  src/utils/seo.test.ts \
  src/worker/utils/guards.test.ts \
  src/worker/utils/declarative-tool-executor.test.ts \
  src/worker/utils/execute-tool.headless.test.ts \
  src/worker/tools/peer/prompt-peer.test.ts \
  src/worker/tools/workspace/send-file.test.ts \
  src/worker/tools/node-transformers-executor.test.ts \
  src/worker/tools/node-llamafile-executor.test.ts \
  src/worker/utils/handle-invoke.test.ts \
  src/components/shadow-claw-pages/utils/handle-anchor-navigation.test.ts \
  src/components/shadow-claw-pages/utils/build-html-page-srcdoc.test.ts \
  src/components/shadow-claw/utils/request-dialog.test.ts \
  src/config/headless.test.ts
```

## Debugging Tips

### Visual Debugging

```bash
# Interactive mode with time travel debugging
npm run e2e -- --ui

# Headed mode (see browser)
npm run e2e -- --headed

# Slow motion
npm run e2e -- --headed --slow-mo=500
```

### Locator Debugging

Use Playwright's inspector:

```js
await page.pause(); // breakpoint
```

Or use the `locator.highlight()` method:

```js
await chat.sendButton().highlight();
```

### Screenshot on Failure

Screenshots are automatically captured on failure and saved to `e2e-results/`.

## Prompt API and Browser Capability Gates

Some runtime paths are browser-capability dependent and should be handled similarly
to storage feature gates.

- Prompt API provider depends on `globalThis.LanguageModel` support.
- WebMCP integration depends on `document.modelContext` support (with `navigator.modelContext` fallback for Chrome < 152, where `navigator.modelContext` was deprecated in Chrome 150 and removed in Chrome 152.0.7943.0). Chrome 160+ (PR #348) returns `Tool` interface instances (`source` instead of `window`, `null` for omitted schemas/annotations, and non-enumerable prototype attributes); input schemas support native JavaScript objects (Chrome 154+), `null` (Chrome 160+), and DOMString JSON (Chrome < 154) via `parseWebMcpInputSchema`, and `getWebMcpTools()` degrades gracefully to `[]` when `getTools()` is unavailable.
- In unsupported browsers, tests should verify graceful fallback/error messaging,
  not hard-fail on unavailable platform features.

## Storage Tests (Feature-Gated)

Storage integration tests (`storage.test.ts`) and migration tests (`migrate-legacy-database.test.ts` and `migrate-legacy-opfs.test.ts`) verify per-deployment storage namespacing (`namespacedStorage`, `shadowclaw_<namespace>`, `shadow-claw-opfs-<namespace>`) and are **feature-gated** at runtime:

- Tests skip if `indexedDB` or `navigator.storage` are unavailable
- This is intentional — not all browsers/contexts support OPFS
- Do not remove these skips or force the tests to fail

**Why they skip:**

- WebKit/Safari may not support OPFS `getDirectory()`
- Security contexts (non-HTTPS, iframes) may block IndexedDB
- The suite gracefully degrades instead of failing noisily

## Contributing

### Adding a New Page

1. Create page object in `pages/<name>.page.ts`
2. Add fixture to `fixtures.ts`
3. Create test suite `<name>.test.ts`
4. Document selectors and methods in this README

### Adding a New Component

1. Create component in `src/components/shadow-claw-<name>/shadow-claw-<name>.ts` (declare `static observedAttributes` if reacting to attribute changes)
2. Export component from `src/components/index.ts`
3. Add co-located Storybook story in `src/components/shadow-claw-<name>/shadow-claw-<name>.stories.ts` for visual testing and interactive documentation (`npm run storybook`)
4. Import and instantiate in relevant page object
5. Expose component methods via page object (optional)
6. Document in this README

### Visual Verification with Storybook

In addition to Playwright end-to-end integration tests, ShadowClaw uses Storybook (`npm run storybook`, `npm run build:storybook`) with `@storybook/web-components-vite` to test and document UI components in isolation (e.g., toasts, dialogs, cards, empty states, page headers, provider settings, all 18 A2UI basic catalog components plus the 4 ShadowClaw extension components `CodeBlock`, `FileLink`, `DataTable`, and `Badge` with v1.0 `@path`/`@checks`/`@catalogId` stories in `shadow-claw-a2ui.stories.ts`, paired with deterministic conformance evals in `src/ui/a2ui/evals/a2ui-conformance.test.ts`). Component stories (`*.stories.ts`) verify reactive attribute reflection, custom events, inline rendering, and light/dark themes.

### Extending Fixtures

Edit `fixtures.ts`:

```js
export const test = base.extend({
  myFixture: async ({ page }, use) => {
    const instance = new MyPage(page);
    await instance.setup();
    await use(instance);
  },
});
```

### Control Plane & Stateless MCP Server Integration

ShadowClaw's Control Plane and Stateless MCP Server bridges (`POST /mcp` and `shadow-claw mcp`) connect browser tabs to external tooling and agent hosts:

- **Browser Integration:** When testing browser-side control plane handlers, `createDefaultControlPlaneClient` registers handlers for `list-tools`, `invoke-tool`, `send-message`, `read-state`, `list-tasks`, `trigger-backup`, and `render-a2ui` (with `GET /api/control/a2ui/events` streaming inbound `a2ui:event` payloads from browser surfaces back to CLI callers).
- **E2E Tool Execution:** The MCP server dynamic relay (`src/server/mcp/tools/client-tool-relay.ts`) invokes tools via the Control Plane, which dispatches into the browser's Web Worker (`executeTool`), accessing live OPFS workspaces and returning structured JSON-RPC responses.
- **Tool Naming Convention:** Built-in server and CLI tools are prefixed with `shadowclaw_server_` (`MCP_SERVER_TOOL_PREFIX`), while live tools relayed from connected browser clients are prefixed with `shadowclaw_client_` (`MCP_CLIENT_TOOL_PREFIX`, e.g. `shadowclaw_client_read_file`, `shadowclaw_client_list_files`), with legacy aliases supported for backward compatibility.
- **Multi-Client Targeting & Execution Guards:** Relayed tools expose a `clientId` enum parameter limited to connected clients supporting each tool. Calls route to explicit clients or the active client (`shadowclaw_server_set_active_client`), with server-side client capability validation and client-side execution guards (`allowedTools` / conversation tool tags). Interactive tools like `ask_user` support human-in-the-loop responses with extended timeouts.
- **Control Token Auto-Discovery & Retry:** CLI control clients automatically discover tokens from flags, `SHADOWCLAW_CONTROL_TOKEN`, system temporary directory (`tmpdir()`), parent directories, and SQLite, and automatically retry across remaining candidate tokens on HTTP 401 Unauthorized responses.
- **Automated Integration Tests:** End-to-end server-to-client integration tests reside in `src/server/mcp/mcp-integration.test.ts`, OKF resource provider tests in `src/server/mcp/okf-resources.test.ts`, tool relay tests in `src/server/mcp/tools/mcp-tools.test.ts` and `src/server/mcp/tools/client-tool-names.test.ts`, built-in tool definitions in `src/server/mcp/tools/built-in-tool-definitions.test.ts`, CLI process tests in `src/cli/cli.test.ts` and `src/cli/commands/mcp.test.ts`, and Web Share Target flow verification in `e2e/share-target.test.ts`.

## Architecture Decisions

### Why Component Objects?

- **Reusability:** `MessageInputComponent` can be used in chat, modals, etc.
- **Single Responsibility:** Each component handles one UI region
- **Testability:** Components can be tested in isolation

### Why Not Cucumber/Gherkin?

- ShadowClaw is a developer-first tool; code-based tests match the workflow
- Page objects already provide human-readable intent (e.g., `chat.sendMessage()`)
- No need for additional abstraction layer

### Why Feature-Gate Storage Tests?

- Browser APIs vary across engines (Chromium, WebKit, Firefox)
- Tests document expected behavior but gracefully skip when unsupported
- Prevents false positives in CI pipelines
