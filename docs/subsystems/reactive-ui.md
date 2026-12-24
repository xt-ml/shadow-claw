# Reactive UI System

> TC39 Signals, `effect()`, stores, `ShadowClawElement`, and Web Components — no framework, no virtual DOM.

**Source:** `src/core/effect.ts` · `src/stores/` · `src/components/` · `src/components/shadow-claw-element.ts`

## Architecture

```mermaid
graph TD
  subgraph Signals ["TC39 Signals (signal-polyfill)"]
    SS["Signal.State(T)<br>Mutable state cell"]
    SC["Signal.Computed(T)<br>Derived value"]
    SW["Signal.subtle.Watcher<br>Change notification"]
  end

  subgraph Effect ["effect.ts"]
    EF["effect(callback)<br>Reactive side-effect"]
    QM["queueMicrotask<br>Batched scheduling"]
  end

  subgraph Stores ["stores/"]
    OS["orchestratorStore"]
    FVS["fileViewerStore"]
    TS["themeStore"]
    TLS["toolsStore"]
    TOS["toastStore"]
  end

  subgraph Components ["Web Components (ShadowClawElement)"]
    RC["shadow-claw-chat"]
    RF["shadow-claw-files"]
    RS["shadow-claw-settings"]
    RT["shadow-claw-tasks"]
  end

  SS --> SC
  SC --> SW
  SW --> QM
  QM --> EF
  EF --> Components
  Stores --> SS
  Stores --> SC
  Components -->|setupEffects| EF
```

## The `effect()` Primitive

The entire UI reactivity is built on one function:

```ts
import { effect } from "./effect.js";

const dispose = effect(() => {
  // Re-runs whenever any Signal read inside it changes
  console.log(orchestratorStore.state);

  // Optional: return a cleanup function
  return () => console.log("cleaning up");
});

// Later: dispose() to stop observing
```

### How it works

1. `effect(callback)` wraps the callback in a `Signal.Computed`
2. First `.get()` call executes the callback — all `Signal.State` reads during execution are automatically tracked as dependencies
3. A `Signal.subtle.Watcher` observes the `Computed` for invalidation
4. When any dependency changes, the watcher fires `queueMicrotask(processPending)`
5. `processPending()` re-executes `.get()` on all dirty `Computed` signals
6. If the callback returned a cleanup function, it's called before re-execution

**Batching:** Multiple signal changes in the same microtask only trigger one re-execution.

**Cleanup:** `effect()` returns a `dispose` function. Calling it removes the watcher and calls any pending cleanup.

## `ShadowClawElement` Base Class

**File:** `src/components/shadow-claw-element.ts`

All Web Components extend `ShadowClawElement`, which handles fetching and attaching co-located templates and stylesheets:

```ts
export default class ShadowClawElement extends BaseElement {
  static component: string; // e.g., "shadow-claw-chat"
  static styles: URL | string; // path to .css file
  static template: URL | string; // path to .html file

  onStylesReady: Promise<void>;
  onTemplateReady: Promise<void>;
  // addCleanup() registers teardown callbacks disposed on disconnect
  // ...
}
```

In `constructor()`, `ShadowClawElement`:

1. Calls `attachShadow({ mode: "open" })`
2. Fetches the `.html` template via `fetch()` and appends content to the shadow root
3. Fetches the `.css` via `fetch()` and applies via `adoptedStyleSheets`

Both operations are async and exposed as `onStylesReady` / `onTemplateReady` promises. Components `await` both in `connectedCallback()` before calling `render()`.

### Cleanup lifecycle helpers

`ShadowClawElement` provides a built-in cleanup registry:

- `addCleanup(fn)` registers teardown callbacks
- `disconnectedCallback()` automatically disposes all registered callbacks

This is the preferred pattern for `effect()` disposers, `ResizeObserver` disconnects,
and event listener teardown.

### Node-Safe Custom Elements & Lifted Library Entrypoints (`/lib/`)

`ShadowClawElement` is Node-safe (`BaseElement` falls back to an empty class when `HTMLElement` is undefined, and `defineElement(tagName, ctor)` guards `customElements`), supports declarative static `styles` (constructable `CSSStyleSheet` or cached string fallback), static `template`, `shadowRootOptions`, and `static disablePageSwipe = true` (which automatically installs and cleans up `installPageSwipeGuard(this)`).

Both `shadow-claw build` and `shadow-claw dev` copy the compiled runtime modules into `<basePath>lib/` and inject a local `<script type="importmap" data-shadow-claw-importmap="local">` (plus nonce-gated fallback mappings in preview iframe `srcdoc` HTML) so downstream template pages and Node `node --test` suites can import canonical primitives with zero build step. The `package.json` ESM export map exposes `.`, `./audio`, `./cli`, `./cli/*`, `./components`, `./components/*`, `./signals`, `./utils`, and `./utils/*`:

- `shadow-claw/signals` — TC39 `Signal`, `State`, `Computed`, `effect`, `batch`
- `shadow-claw/components/shadow-claw-element` — `ShadowClawElement`, `BaseElement`, `defineElement`
- `shadow-claw/components/base-styles` — canonical `--shadow-claw-*` tokens & shared stylesheet
- `shadow-claw/components/shadow-claw-resize-handle` — accessible `<shadow-claw-resize-handle>` split-pane separator
- `shadow-claw/components/shadow-claw-status-bar` — container-responsive `<shadow-claw-status-bar>` with polite status and dismissible error alert
- `shadow-claw/utils/*` — cross-cutting utilities: `base64`, `bluesky-config`, `coerce`, `dedent`, `delay`, `filename`, `is-binary`, `mime`, `normalize-string-list`, `normalize-workspace-path`, `page-swipe-guard` (`installPageSwipeGuard`, `SWIPE_GUARD_ATTRS`), `parse-boolean-config`, `parse-stored-string-list`, `seo`, `signals`, `tool-adapter-bridge` (`createToolAdapterBridge`, `registerNativeWebMcp`), `ulid`, `vm-bluetooth-host`, `vm-serial-host`, `vm-usb-host`, `workbench-fullscreen` (`resolveWorkbenchFullscreenState`, `setupWorkbenchFullscreen`), and `workspace-fs` (namespaced OPFS/IndexedDB conversation storage client: `listConversations`, `listWorkspaceFiles`, `readWorkspaceFile`, `saveWorkspaceFile`, `deleteWorkspaceFile`, mock storage hooks, `getAppBasePath`, `getDeploymentNamespace`)

### Component file structure & stories

Every component lives in its own subdirectory with co-located template, styles, and Storybook stories:

```text
src/components/shadow-claw-chat/
├── shadow-claw-chat.ts         # Component class
├── shadow-claw-chat.stories.ts # Co-located Storybook story
├── utils/                      # Extracted helper utilities
├── shadow-claw-chat.html       # Shadow DOM template (fetched at runtime)
└── shadow-claw-chat.css        # Shadow DOM styles (adopted at runtime)
```

Shared common primitives and stylesheets reside in `src/components/common/` (e.g., `base-styles.css`, `floating-window-controls.ts` for shared non-modal popover dialog chrome, 8-edge resize, minimize tray, and z-index management, `shadow-claw-actions`, `shadow-claw-card`, `shadow-claw-empty-state`, `shadow-claw-page-header-action-button`, `shadow-claw-provider-model-picker`, `shadow-claw-provider-module-settings`, `shadow-claw-resize-handle`, `shadow-claw-status-bar`), while settings sections reside in `src/components/settings/`.

Rolldown's `copy` plugin mirrors `.css` and `.html` files to `dist/public/` preserving the `src/`-relative path, so `fetch("components/shadow-claw-chat/shadow-claw-chat.css")` resolves correctly at runtime.

### Observed Attributes & Attribute Reflection

Components that re-render upon external attribute changes must declare `static observedAttributes`:

```ts
export class ShadowClawEmptyState extends ShadowClawElement {
  static styles = shadowClawEmptyStateStyles;
  static template = shadowClawEmptyStateTemplate;
  static observedAttributes = ["message", "hint", "compact", "warning"];

  attributeChangedCallback() {
    this.render();
  }
}
```

## Store Pattern

Each store wraps `Signal.State` and `Signal.Computed` fields:

```ts
class ExampleStore {
  private _count = new Signal.State(0);
  private _doubled = new Signal.Computed(() => this._count.get() * 2);

  get count() {
    return this._count.get();
  }
  get doubled() {
    return this._doubled.get();
  }

  increment() {
    this._count.set(this._count.get() + 1);
  }
}
```

### Store inventory

| Store               | File                     | Key State                                                          | Singleton?                |
| ------------------- | ------------------------ | ------------------------------------------------------------------ | ------------------------- |
| `OrchestratorStore` | `stores/orchestrator.ts` | messages, state, groups, contextUsage, streamingText, toolActivity | No                        |
| `FileViewerStore`   | `stores/file-viewer.ts`  | current file info (name, content, kind, mimeType)                  | No (created in component) |
| `ThemeStore`        | `stores/theme.ts`        | theme preference, resolved theme                                   | Yes (`themeStore`)        |
| `ToolsStore`        | `stores/tools.ts`        | enabled tools, profiles, custom tools, system prompt override      | No                        |
| `ToastStore`        | `stores/toast.ts`        | toast queue, timers, pause state                                   | Yes (`toastStore`)        |

### OrchestratorStore — central state

The largest store, aggregating:

- **Conversation state:** `messages`, `state` (idle/thinking/responding/error), `activeGroupId`
- **UI state:** `streamingText`, `isTyping`, `toolActivity`, `activityLog`, `tokenUsage`
- **Context:** `contextUsage` (token budget stats)
- **Groups:** CRUD operations, unread indicators, drag-and-drop reorder
- **Files:** `files` list, `currentPath` for file browser
- **Worker:** owns the Worker instance, routes all messages

**Conversation isolation:** All per-conversation UI state is scoped to `activeGroupId`. Event handlers compare `groupId` against `_activeGroupId` and discard mismatches. `setActiveGroup()` resets all transient state when switching conversations.

### ThemeStore — synchronous load

Theme is applied **synchronously at module load** (before DOM ready) to prevent flash of wrong theme:

1. Read from `localStorage` (`shadow-claw-theme`)
2. Resolve system preference via `matchMedia('(prefers-color-scheme: dark)')`
3. Apply CSS classes to `document.documentElement` + `<shadow-claw>` element
4. `init()` listens for OS theme changes and cross-tab sync via `storage` event

### ToastStore — timer management

Toast notifications with max 5 visible, auto-dismiss, and pause/resume on hover.

### ToolsStore — computed derivations

Three `Signal.Computed` fields derived from `Signal.State`:

```text
_enabledToolNames (State) ──┐
                             ├──→ _enabledTools (Computed)
_customTools (State) ───────→ _allTools (Computed) ──┘
_activeProfileId (State) ──→ _activeProfile (Computed)
_profiles (State) ──────────┘
```

## Web Components

### Component inventory

| Component                | Element                        | Purpose                                                                                                                                                                                                                                                                            |
| ------------------------ | ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Main app                 | `<shadow-claw>`                | Shell, navigation, page routing                                                                                                                                                                                                                                                    |
| Chat                     | `<shadow-claw-chat>`           | Message display, smart auto-scroll, streaming bubble, copy/delete actions                                                                                                                                                                                                          |
| Files                    | `<shadow-claw-files>`          | File browser for group workspace                                                                                                                                                                                                                                                   |
| Tasks                    | `<shadow-claw-tasks>`          | Task list with cron scheduling                                                                                                                                                                                                                                                     |
| Settings                 | `<shadow-claw-settings>`       | Main settings navigation and layout                                                                                                                                                                                                                                                |
| Conversations            | `<shadow-claw-conversations>`  | Sidebar list with CRUD, drag-and-drop                                                                                                                                                                                                                                              |
| File Viewer              | `<shadow-claw-file-viewer>`    | Code editor + MIME-aware preview                                                                                                                                                                                                                                                   |
| PDF Viewer               | `<shadow-claw-pdf-viewer>`     | PDF preview (pdf.js)                                                                                                                                                                                                                                                               |
| Terminal                 | `<shadow-claw-terminal>`       | Floating WebVM terminal (`<dialog popover="manual">`, `@xterm/xterm`, light/dark theme sync, PTY resize, minimize/maximize/fullscreen, 8-edge resize, special-key toolbar)                                                                                                         |
| X11 Window               | `<shadow-claw-x11-window>`     | Lazy-loaded rootless X11 presenter (`node-x11`) rendering guest GUI apps in floating resizable `<dialog>` canvases with optional backdrop, touch Pointer Events, viewport clamping, ARIA live status, and RPC methods (`listWindows`, `captureWindowScreenshot`, `interactWindow`) |
| Toast                    | `<shadow-claw-toast>`          | Notification overlay                                                                                                                                                                                                                                                               |
| Dialog Wrapper           | `<shadow-claw-dialog>`         | Shared wrapper around native `<dialog>` semantics                                                                                                                                                                                                                                  |
| Page Header              | `<shadow-claw-page-header>`    | Reusable mobile-first header                                                                                                                                                                                                                                                       |
| Settings — Accounts      | `<shadow-claw-accounts>`       | General account connection and OAuth flows                                                                                                                                                                                                                                         |
| Settings — Channels      | `<shadow-claw-channel-config>` | Third-party messaging channels configuration                                                                                                                                                                                                                                       |
| Settings — Control Plane | `<shadow-claw-control-plane>`  | CLI and remote control plane client configuration                                                                                                                                                                                                                                  |
| Settings — Git           | `<shadow-claw-git>`            | Git token and proxy settings                                                                                                                                                                                                                                                       |
| Settings — Integrations  | `<shadow-claw-integrations>`   | Special API integrations and Web Search                                                                                                                                                                                                                                            |
| Settings — LLM           | `<shadow-claw-llm>`            | Provider and model settings                                                                                                                                                                                                                                                        |
| Settings — MCP           | `<shadow-claw-mcp-remote>`     | Remote Model Context Protocol server configuration                                                                                                                                                                                                                                 |
| Settings — Networking    | `<shadow-claw-networking>`     | Global Internet Access toggle (WebVM, `just-bash`, tools) and CORS proxy                                                                                                                                                                                                           |
| Settings — Notifications | `<shadow-claw-notifications>`  | Push notification management                                                                                                                                                                                                                                                       |
| Settings — Storage       | `<shadow-claw-storage>`        | Storage backend, quota, and opt-in Shared Model Cache                                                                                                                                                                                                                              |
| Settings — Task Server   | `<shadow-claw-task-server>`    | Server-side scheduling configuration                                                                                                                                                                                                                                               |
| Settings — WebVM         | `<shadow-claw-webvm>`          | WebVM backend (Unkernel / v86), default `disabled` boot mode, asset host, guest memory, data disk, net mode, X11 forwarding, backdrop & transport                                                                                                                                  |
| Tools                    | `<shadow-claw-tools>`          | Tool management and profiles UI                                                                                                                                                                                                                                                    |
| Empty State (common)     | `<shadow-claw-empty-state>`    | Reusable empty/placeholder messaging block                                                                                                                                                                                                                                         |
| Card (common)            | `<shadow-claw-card>`           | Reusable settings item card layout                                                                                                                                                                                                                                                 |
| Actions (common)         | `<shadow-claw-actions>`        | Reusable settings action button group                                                                                                                                                                                                                                              |
| Resize Handle (common)   | `<shadow-claw-resize-handle>`  | Accessible split-pane resize separator with keyboard & coarse-pointer support                                                                                                                                                                                                      |
| Status Bar (common)      | `<shadow-claw-status-bar>`     | Container-responsive telemetry status bar with polite status & error alert                                                                                                                                                                                                         |

### Rendering strategy

- **Shadow DOM** for style isolation (each component has its own adopted stylesheet)
- **Co-located HTML templates** fetched via `ShadowClawElement.getTemplate()` at connect time
- **`effect()` callbacks** in `setupEffects()` drive reactive re-renders on signal changes
- **`addCleanup()` + base disconnect disposal** prevent memory leaks

### Settings component organization

Use this convention for settings UI moving forward:

- Shared settings primitives stay in `src/components/common/`
- Settings feature components should be grouped under `src/components/settings/`
- Existing components can migrate gradually when files are already being modified

### Smart auto-scroll (chat)

The chat component tracks scroll position relative to the bottom:

- Only auto-scrolls when user is near the bottom (within `AUTO_SCROLL_THRESHOLD` px)
- When user scrolls up to read, DOM rebuilds restore scroll position
- Sending a new message resets auto-scroll
- `ResizeObserver` re-scrolls when sibling elements appear/resize

### Chat interaction controls

The chat UI includes additional message and activity controls:

- Per-message copy button for assistant/user text payloads
- Per-message delete button that removes a message from IndexedDB and reloads history
- Activity log panel header with one-click clipboard copy of rendered log entries
- ChatGPT-style inline action buttons for file attachments (+) and message sending (arrow)
- Responsive input wrapper that maintains inline layout across all viewport sizes

Destructive actions (for example message delete, compact, file/task clear, and unsaved editor close)
use app-level confirm dialogs via the root app shell (`shadow-claw.requestDialog`) rather than
native `window.confirm()`. This keeps confirmation UX and keyboard behavior consistent across pages.
Dialogs support optional `autoCloseSeconds` (used for provider errors and fatal dialogs), which renders
a 1-second countdown on the confirm button and an ARIA live region (`role="status"`, `aria-live="polite"`, `aria-atomic="true"`)
to auto-close the dialog and resolve the promise without blocking unattended agent loops.
Action links supplied to `requestDialog` (`links: [{ href, label }]`) automatically resolve relative and internal paths
under the active application base path via `applyBasePath(rawHref)`, ensuring links to documentation, troubleshooting, or
internal guides route correctly on subpath deployments while external protocols (`http://`, `https://`, `mailto:`, `tel:`)
and anchor fragments (`#`) remain untouched.

When activity-log disk logging is enabled from Settings, server-side log entries
are persisted under `<cacheDir>/logs` (defaults to `.cache/logs`) in the app or server directory.

### Markdown rendering

`src/content/markdown.ts` renders markdown with `marked`, DOMPurify sanitization, and optional visible YAML frontmatter blocks:

- Single newlines can be preserved as `<br>` tags when the `breaks` option is enabled
- Double newlines remain separate `<p>` paragraphs
- YAML frontmatter is parsed from the top of the file and can be rendered as a visible `<details>` block before the document body when enabled for the target surface
- DOMPurify sanitizes all HTML output, including markdown-generated embeds

### Toast Component & Notifications

The `<shadow-claw-toast>` component renders non-intrusive notifications dispatched via `toastStore` or `showToast()`:

- **Positioning**: Fixed to the bottom-right viewport by default with automatic stacking and timer dismissal.
- **Inline Mode**: Supports an `inline` attribute (`:host([inline])`) for non-fixed rendering inside documentation, preview pages, or Storybook.
- **Instance API**: Exposes `toastEl.show(message, options)` as a direct instance method, alongside exported utilities `showSuccess`, `showError`, `showWarning`, `showInfo`, and `dismissToast`.

### File Viewer & Sandboxed Previews

The file viewer component (`<shadow-claw-file-viewer>`) provides dual-mode code editing and secure, media-rich previews.

#### Sandbox Safety & Trusted Types

- **Sanitized Iframe Previews:** Previews render HTML and SVG within a sandboxed `<iframe>` using a per-render nonce CSP header. Custom DOMPurify options (`previewSanitizeOptions`) are applied to configure the `ALLOWED_URI_REGEXP` to specifically allow local `blob:` URLs, while the iframe sanitizer hook strips embeds that do not match the Settings-backed host allowlist.
- **Identity Transform Policy:** In `src/security/trusted-types.ts`, the Trusted Types policy `createHTML` callback acts as an identity transform `(input) => input`. Because the input is pre-sanitized by `sanitizeToTrustedHtml` _before_ hitting the policy, keeping the callback as an identity transform ensures that customized DOMPurify options (such as allowing local blob URLs) are not stripped.
- **Trusted Script URLs:** The shared Trusted Types helper also exposes a `TrustedScriptURL` path for worker and PDF.js bootstrap URLs so report-only TT policies do not spam the console while still keeping the policy in place.
- **Blob Media Previews:** Audio and video previews use local blob URLs, so the report-only CSP allows `media-src 'self' data: blob:` in addition to image blob URLs.

#### Workspace Asset Resolution

- **Relative Image Loading:** Relative `<img>` tags in Markdown and HTML preview templates are parsed, resolved relative to the file's workspace directory, and loaded asynchronously from OPFS storage (via `readGroupFileBytes`).
- **Object URL Tracking:** Loaded assets are converted to local blob object URLs. To completely prevent memory leaks, these object URLs are tracked in `currentImageObjectUrls` and synchronously revoked on component unmount (`disconnectedCallback()`) or view resets.

#### Adaptive Fullscreen Mode

- **Native Fullscreen & Fallback:** The modal supports a fullscreen mode that utilizes the native browser Fullscreen API (handling prefixes like `webkit`). If native fullscreen is blocked by security context, lacks permission, or is not initiated by a user gesture, the component falls back to a CSS-based modal class (`modal-content--fullscreen`) that expands to fill the entire viewport.
- **Responsive Layout:** On compact screens (viewport width under 640px), the Cancel and Save button labels automatically hide, displaying only the action icon to prevent modal header button overflow while editing.

#### Peer & Room File Sharing & Web Share Dropdown

- **Contextual Share Dropdown (`.modal-share-dropdown`):** In peer (`peer:...`) and peer room (`room:...`) conversations, the File Viewer replaces the single device share button with a dropdown `<details>` menu containing:
  - **Send to peer(s) (`.modal-share-peer-btn`):** Dispatches the file directly across the active WebRTC connection via `orchestratorStore.sendFileToPeer()`, showing typing indicators during transmission and rendering the sent file card into the conversation stream.
  - **Share via device... (`.modal-share-device-btn`):** Triggers the OS native Web Share sheet (`navigator.share`) if supported on the host platform.
- **Context Isolation:** In standard non-peer conversations (such as `main` or `tg:...`), peer sharing options are strictly hidden, falling back to a single device share button (or hiding the button entirely if `navigator.share` is unavailable). Outside clicks automatically close the share dropdown.

### Files Component (`<shadow-claw-files>`)

The `<shadow-claw-files>` component provides full workspace file and directory management:

- **Directory Navigation & Breadcrumbs:** Seamless navigation through subdirectories within the active group workspace with breadcrumb path hierarchy.
- **Safe Clipboard Operations:** Cut, copy, and paste with recursive ancestor validation to strictly prevent circular nesting (pasting a directory into itself or its descendants).
- **Inter-Group Transfers & Conflict Resolution:** Copy and move items between different conversation group workspaces with non-destructive rename and overwrite prompts.
- **Contextual Peer Sharing Action (`.files__send-peer`):** In peer (`peer:...`) or room (`room:...`) conversations, file items render a dedicated "Send to peer" or "Send to room peers" action button (`📡`). Clicking this button invokes `orchestratorStore.sendFileToPeer(filePath)`, transferring the file via WebRTC DataChannels and logging the attachment into chat history. This action is omitted for directories and strictly hidden in standard non-peer conversations.

### Pages Component

The pages component (`<shadow-claw-pages>`) renders markdown and HTML files as navigable workspace pages.

#### Page Architecture

- **Page references** stored in `SavedPageRef` (groupId + path)
- **Markdown rendering** via `renderMarkdown` with DOMPurify sanitization
- **HTML rendering** in sandboxed `<iframe>` with per-render nonce CSP
- **Link resolution** parses relative links and resolves them within workspace
- **Sidebar navigation** lists saved pages with visual indicators

#### Rendering & Sandbox

- **Markdown pages**: Converted to HTML via `renderMarkdown`, sanitized with custom DOMPurify options to allow `blob:` URLs for local asset references, and optionally prefixed with visible frontmatter metadata/details blocks
- **HTML pages**: Wrapped in a complete HTML document with CSP `script-src 'none'`, rendered inside a sandboxed iframe, and filtered through the iframe allowlist hook before display
- **Workspace asset resolution**: Images and media in pages are resolved relative to the file's workspace directory, loaded from OPFS, and converted to blob object URLs
- **Link handling**: Non-modifier clicks on links navigate within the pages sidebar (unless the link is external or uses explicit target attributes). This is powered by the unified routing event (`shadow-claw-navigate`).

### Unified Navigation & Routing

ShadowClaw uses a centralized frontend routing system based on the `shadow-claw-navigate` CustomEvent. This system handles cross-component navigation, group switching, and special links without requiring a traditional framework router.

- **Special Links**: Links starting with `/#` (e.g., `/#Chat`, `/#Files?groupId=xyz&path=doc.md`) are intercepted by the `handleSpecialLinkNavigation` utility and dispatched as navigation events.
- **Cross-Conversation Linking**: Query parameters (`groupId`, `path`, `anchor`) allow linking directly to a specific file or page within a different conversation group.
- **Anchor Scrolling & Highlighting**: When navigating to a file with an anchor (e.g., `#L10-L20` or `#heading-id`), the File Viewer and Pages components automatically scroll the target into view and highlight the relevant lines.
- **Link Interception & Storage Proxying**: `ShadowClawFileViewer` and `ShadowClawPages` inject two specialized bridge scripts inside sandboxed preview iframes: `file-viewer-preview-bridge.js` (intercepts all non-hash link clicks to prevent sandboxed iframe self-navigation away from `srcdoc`, relays application state parameters like `?gameSave=` for generic Web Component re-initialization, and handles touch gestures and iframe resize events) and `iframe-storage-bridge.js` (detects opaque-origin storage security errors and transparently proxies `IndexedDB` and `localStorage` operations over `postMessage`).

#### Configuration

- **Sidebar visibility**: Configurable via `SIDEBAR_PAGES_HIDDEN` setting; when hidden, Pages sidebar is excluded from navigation
- **Default page**: Configurable starting page via `SIDEBAR_DEFAULT_PAGE`; persists across reloads
- **Page list**: All saved pages stored in `PAGES_LIST` config key
- **Horizontal Chat Split View**: Configurable via `CHAT_SPLIT_VIEW_ENABLED` and `CHAT_SPLIT_VIEW_HEIGHT`. When enabled, pins the Chat component at the bottom of the main view alongside other active pages (Pages, Tasks, Files). It is suppressed on mobile viewports (< 56rem) or when navigating directly to the primary Chat page.

## Component Library Packaging & Modular Exports

ShadowClaw exports its reusable Web Components and foundational utilities as a modern ESM library:

```ts
// Import individual components
import {
  ShadowClawToast,
  showToast,
} from "shadow-claw/components/shadow-claw-toast";
import { ShadowClawCard } from "shadow-claw/components/shadow-claw-card";
import { ShadowClawDialog } from "shadow-claw/components/shadow-claw-dialog";

// Or import from barrels
import {
  ShadowClawEmptyState,
  ShadowClawPageHeader,
} from "shadow-claw/components";
import { namespacedStorage, ulid } from "shadow-claw/utils";
```

### Library Build Pipeline

1. **Type Definitions**: `npm run tsc:lib` runs `tsc -p configs/tsconfig/lib.json` to emit `.d.ts` declaration maps under `dist/lib/`.
2. **ESM Bundling**: `npm run build:lib` invokes `npm run rolldown:lib` (`rolldown -c configs/rolldown/rolldown.lib.config.mjs`) to produce tree-shakeable ESM bundles in `dist/lib/` corresponding to package export paths (`.`, `./cli`, `./cli/*`, `./components`, `./components/*`, `./signals`, `./utils`, `./utils/*`). Entry points across `src/components/` and `src/utils/` are dynamically discovered via `getLibraryEntries()`.

## Storybook Component Workbench

ShadowClaw includes a dedicated component development workbench powered by Storybook 10:

- **Framework**: `@storybook/web-components-vite` with Vite 6.
- **Documentation**: `@storybook/addon-docs` with autodocs enabled across component stories.
- **Import Attributes Plugin**: `.storybook/main.ts` includes an import attribute transform plugin to seamlessly import `.css` as `CSSStyleSheet` instances and `.html` templates into Storybook preview sandboxes.
- **Theme Support**: `.storybook/preview.ts` defaults to dark mode (`#0f172a`), matching ShadowClaw's dark theme, with support for toggling to light mode and injecting root styling variables.
- **Stories Organization**: Stories live co-located with components as `*.stories.ts` (e.g. `shadow-claw-toast.stories.ts`, `shadow-claw-dialog.stories.ts`, `shadow-claw-x11-window.stories.ts`, `shadow-claw-card.stories.ts`, `shadow-claw-empty-state.stories.ts`, `shadow-claw-page-header.stories.ts`, and settings stories).
- **Run Locally**:

  ```bash
  npm run storybook          # Start dev workbench on http://localhost:6006
  npm run build:storybook    # Build static Storybook site to dist/storybook
  ```
