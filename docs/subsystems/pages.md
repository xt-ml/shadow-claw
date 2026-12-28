# Pages System

> Workspace-relative pages rendering and sidebar navigation.

**Source:** `src/components/shadow-claw-pages/shadow-claw-pages.ts` · `src/stores/orchestrator.ts` · `src/storage/static-main-site.ts` · `src/storage/suppressed-pages.ts`

## Overview

ShadowClaw includes a Pages sidebar for organizing and viewing workspace content. It allows users to render markdown and HTML files as structured previews.

Links and images in pages resolve relative to the workspace. The page state persists across sessions, and the top item in the page list serves as the default page when selecting root Pages.

Markdown pages can optionally surface YAML frontmatter as a visible metadata block before the rendered content. Pages carrying OKF v0.3 frontmatter (`type` or `okf_version`) also display compact trust and freshness badges (`.okf-badges`: version, type, status, verification/source counts, and staleness indicators) rendered via DOM APIs (`src/components/shadow-claw-pages/utils/render-okf-badges.ts`). HTML previews use a configurable iframe host allowlist so embedded content stays constrained to trusted hosts.

---

## Architecture Overview

```mermaid
graph TD
  User["User / UI"] --> Pages["shadow-claw-pages"]
  Pages --> Orchestrator["orchestratorStore"]
  Orchestrator --> PagesList["CONFIG_KEYS.PAGES_LIST (DB)"]
  Orchestrator --> Seed["seedStaticMainSite()"]
  Seed --> SuppressedPages["suppressedPages (DB)"]

  Pages -->|Markdown| RenderMarkdown["renderMarkdown()"]
  RenderMarkdown --> Sanitization["DOMPurify + Image Data URL Conversion"]

  Pages -->|HTML| Iframe["Iframe srcdoc"]
  Iframe --> SanitizeSrcdoc["sanitizeSrcdocHtml()"]
  Iframe --> PreviewBridge["file-viewer-preview-bridge.js"]
  PreviewBridge -->|postMessage| Pages
  Pages -->|shadow-claw-navigate| History["Browser History API"]
```

---

## State Management & Storage (`src/stores/orchestrator.ts`)

The list of saved pages, default pinned page, and active page are managed centrally by the orchestrator:

- `_pages`: A `Signal.State` holding the array of `SavedPageRef` objects.
- `_activePinnedPage`: The currently active page reference.
- `_defaultPinnedPage`: The default pinned page reference set by the user or top item.
- `effectiveDefaultPage`: Computed property returning the top item in the pages list or `null`.

### Static Main Site Seeding (`src/storage/static-main-site.ts`)

During store initialization, `seedStaticMainSite()` seeds default pages from the special `pages/main/` directory. When that directory is absent, the build and runtime use the built-in `index.html` and `MEMORY.md` pages instead:

1. **Embedded Manifest Prioritization**: Manifest discovery checks embedded `#shadow-claw-static-manifest` JSON script elements first (`preferEmbedded: true`), avoiding network waterfalls on boot.
2. **Background Full Sync**: Full manifest synchronization (`static-main-manifest.json`) is scheduled asynchronously via `scheduleBackgroundStaticMainSiteSeeding()` (`requestIdleCallback` with `{ timeout: 3000 }`) to download any remaining static assets in the background without blocking the main UI thread. On read-only static sites (all 4 sidebar panes hidden, no `enabledTools`, non-kiosk, and `#shadow-claw-static-manifest` or `#shadow-claw-static-routing` present), background seeding is deferred until the first user interaction (`pointerdown`, `keydown`, or `touchstart`), while interactive hubs, templates, single-file apps, and WebVM kiosks retain idle callback scheduling.
3. **Workspace Seeding**: On first boot, seeds static markdown files (including subdirectories like `posts/`) into the `br:main` workspace file storage and records seeding state in IndexedDB under `CONFIG_KEYS.STATIC_MAIN_SITE_SEEDED`.
4. **Suppression & Deletion Respect**: Ensures `index.html`, `MEMORY.md`, and default static workspace pages exist unless marked as suppressed. Subsequent reloads skip redundant re-seeding unless storage is cleared or a deployment purge is triggered via `purgeId`. Note that pages containing the `--purge-pages` flag are excluded from DSD pre-rendering and production static site manifests.
5. **Allow & Deny List Filtering**: Pages and directories configured in `pages.allowList` or `pages.denyList` (or their root counterparts in `shadow-claw.config.json`) are filtered during build-time DSD pre-rendering and runtime static main site seeding. Files placed on `denyList` (such as `pages/main/sidebar.html`) continue to exist on disk and serve other roles (like custom slotted sidebars) while being excluded from the pages viewer, list, and swipe cycling.

### Standalone & Single-File Pages Tiers

To support zero-shim single-file applications and static hosting without directory-listing capabilities, ShadowClaw supports three authoring and publishing tiers:

1. **Tier 1: Inline Markdown Scripts (True Single-File)**
   - Markdown documents can be embedded directly in the HTML document using `<script type="text/markdown" data-shadow-claw-page="path/to/page.md">` tags.
   - `getStaticMainManifest()` automatically discovers these script elements on initial load and inserts them into the runtime pages manifest without requiring separate files or JSON escaping.
   - Example:

     ```html
     <script type="text/markdown" data-shadow-claw-page="guide.md">
       # User Guide

       Welcome to the standalone guide.
     </script>
     ```

2. **Tier 2: Sidecar `pages/` Directory via Configuration**
   - Static file hosts and object stores cannot list directory contents via HTTP. To deploy static sidecar markdown files alongside a single HTML file without pre-compiling an embedded manifest, declare the files in `shadow-claw-site-config`:

     ```json
     {
       "pages": {
         "baseUrl": "pages/",
         "files": ["about.md", "guide/intro.md"]
       }
     }
     ```

   - `getStaticMainManifest()` seeds page references from `pages.files`, and `resolveStaticMainFileUrl()` lazy-fetches content using the configurable `pages.baseUrl`.

3. **Tier 3: Folder Authoring with Single-File Compilation (`shadow-claw build --single-file`)**
   - Author site content using standard folder structures (`pages/main/*.md`, `theme.css`, `shadow-claw.config.json`).
   - Run `shadow-claw build --single-file` to compile all pages, theme stylesheets, and configuration into a single standalone `index.html`.
   - The compiler automatically inlines markdown pages as `<script type="text/markdown" data-shadow-claw-page="...">` elements and theme stylesheets as `<style id="shadow-claw-theme">`.
   - Use `--cdn <url>` to target a custom CDN base (defaults to `https://cdn.jsdelivr.net/npm/shadow-claw@<version>`).
   - Pass `--service-worker` to generate a companion `service-worker.js` with offline caching (network-first for `index.html` and stale-while-revalidate for CDN runtime assets) and an interactive update dialog flow.

### Page Suppression (`src/storage/suppressed-pages.ts`)

To prevent deleted static pages from re-appearing on reload:

- Deleted pages are recorded in IndexedDB under `CONFIG_KEYS.SUPPRESSED_PAGES_LIST`.
- `isPageSuppressed()`, `suppressPage()`, and `unsuppressPage()` manage page suppression status.
- Re-adding a page unsuppresses it, allowing it to be persisted normally.

---

## Component Logic (`src/components/shadow-claw-pages/shadow-claw-pages.ts`)

The `shadow-claw-pages` web component handles rendering the UI and displaying file previews. Complex tasks (iframe srcdoc construction, swipe gesture detection, storage proxy dispatch, page reordering, anchor navigation, auto-refresh interval parsing, and frontmatter toggles) are extracted into testable, standalone utility modules under `src/components/shadow-claw-pages/utils/`:

### Render Race Condition Prevention

All async render paths in `shadow-claw-pages` are guarded by a monotonically incrementing `renderToken`. Before committing rendered output or mutating `renderedKey` / `renderedContent` / `renderedFrontmatterToggle` state, each render branch checks `token !== this.renderToken` and returns early if the token has advanced (i.e., a newer navigation cancelled the in-flight render). This prevents stale srcdoc, markdown output, or plain-text content from clobbering freshly navigated-to page state. The scroll-reset-to-top is also gated: when navigating to a page with a hash anchor, the viewer scroll position is left untouched so the anchor target remains visible.

### Navigation & URL State Synchronization

- **URL Sync & App Route Validation**: Selecting or reordering pages dispatches navigation events (`shadow-claw-navigate`) and updates browser URL history via `history.pushState()`, preserving active page state across refreshes. Same-origin link navigation uses `isPossibleAppRoute(pathname)` to validate internal routes against top-level valid pages (`VALID_PAGES`) and static route manifests; same-origin links pointing to non-app paths (such as external demo applications or static deployments) or syndication feeds (`/feed/`, `/feed/atom/`, `/feed/rdf/`, `/feed/rss.xml`, `/atom.xml`, etc. identified via `isFeedRoute`) bypass SPA router interception. Feed links navigate directly (`window.location.assign`) to full-page XML views, while non-app demo routes fall back to native browser navigation (`window.open`).
- **Root Pretty Path Resolution**: `src/storage/static-routing.ts` supports mapping root paths (`/` and `/index.html`) directly to page definitions (e.g. `/pages/main/index.html`) via `"prettyPath": "/"`, and reverse-resolves root page routes back to `"/"`.
- **In-Feed Scroll, Sidebar Sync & Hydration Race Guard**: `replaceState` navigations with state flags (`inFeedScroll: true`, `scrollSpy: true`, or `suppressRouter: true` in history, Navigation API destination state, or `navigateEvent.info`) are bypassed by the router in `getRoute` and `popstateListener`, preventing unnecessary page resets and view thrashing during scroll-driven URL synchronization. `setupSlottedSidebarActiveLinks` listens to `shadow-claw-feed-scroll`, `shadow-claw-url-change`, Navigation API `navigate`, and wraps `history.replaceState` / `pushState`. During in-feed scrolling, it inspects `ev.destination.url` (or target URL) synchronously so slotted sidebar links highlight the active article without off-by-one lags. During bootstrap hydration, capturing `initialLocationUrl` and verifying `#postsFeed` presence alongside history state flags in `applyRouteFromCurrentLocation` prevents in-feed scroll state from prematurely triggering unwanted page route transitions. `#postsFeed` detection traverses multiple nesting depths: direct DOM (`document.getElementById`, `shadow?.querySelector`), inside the `shadow-claw-pages` shadow root, and inside `shadow-claw`'s shadow root (including `shadow-claw-pages` nested shadow root), so feeds hosted inside deeply nested Declarative Shadow DOM containers are correctly recognized. When `inFeedScroll`, `scrollSpy`, or `suppressRouter` flags are detected, `OrchestratorStore.init()` treats the current location as root and pins `activePinnedPage` to `defaultPinnedPage` rather than restoring the last-visited page, ensuring the home view is shown correctly after a feed scroll reload on a non-root URL.
- **Ebook-Style Pagination**: Includes Previous (`[data-pages-prev]`) and Next (`[data-pages-next]`) page controls. Navigation buttons are dynamically enabled/disabled and set to `hidden` (`display: none !important`) based on current page index to avoid layout shifts.
- **Keyboard & Gesture Navigation**: Supports `ArrowLeft` and `ArrowRight` keyboard navigation for page turning with built-in throttling (`KEY_NAVIGATION_THROTTLE_MS = 300ms`) to prevent rapid page flipping when holding down keys, and strict focus guards to prevent interference when typing in inputs or content-editable regions. Swipe gestures are fully supported via touch and mouse drag interactions, including swipe passthrough from sandboxed iframe previews via `postMessage`.
- **Accessibility Announcements**: Uses an `aria-live` announcer to provide immediate screen reader feedback (`Navigated to page: [Title]`) when the active page changes.
- **Routing Ready Gating**: Renders are gated (`_routingReady`) until `orchestratorStore.whenReady` resolves URL routing, preventing a one-frame flash of the default pre-rendered page.
- **Pinned Home Page & Reordering**: Users can reorder pages via drag-and-drop or star indicators. The top page acts as the pinned home page (`effectiveDefaultPage`).
- **Responsive Viewport**: On mobile viewports, the sidebar supports toggle collapse (`pages__content--sidebar-collapsed`).
- **Confirmation Modals**: Destructive page removals render standardized confirmation dialogs consistent with workspace UI dialogs.

### Automatic Refresh & Visibility Synchronization

- **Immediate Activation Refresh**: Switching to the Pages sidebar tab or selecting the root `/pages` route immediately fetches and re-renders the latest file version from workspace storage (`readGroupFile`), guaranteeing up-to-date content without requiring a manual reload.
- **Save Synchronization**: When the File Viewer successfully saves the file currently rendered by Pages, it dispatches a `shadow-claw-file-saved` event containing the file's `groupId` and workspace `path`. Pages re-renders only when both values match the selected page, so edits appear immediately without navigating away and back.
- **Visibility & Focus Syncing**: Listens to the Page Visibility API (`visibilitychange`) and window `focus` events. When the browser tab or desktop window regains focus while Pages is active, the active page content is re-rendered immediately.
- **Configurable Auto-Refresh Interval (`CONFIG_KEYS.PAGES_AUTO_REFRESH_INTERVAL`)**:
  - Configurable in Settings under **Navigation & Pages** (from `0` to `86,400` seconds / 24 hours).
  - Defaults to `0` seconds (disabled).
  - When configured to a value `> 0`, an interval timer periodically re-fetches and renders the latest pinned page content in a billboard-style loop.
  - Automatically pauses when the document is hidden or the component is disconnected to save CPU and storage I/O.

### Content Rendering

#### Markdown (`.md`, `.markdown`)

1. Rendered to HTML via `renderMarkdown()`.
2. YAML frontmatter is parsed from the document head and can be rendered as a visible metadata/details block when the relevant Settings toggle is enabled. Header titles safely decode HTML entities in frontmatter titles (such as `&#8211;` or `&amp;`) before display.
3. Link paths (`a[href]`) are rewritten to resolve against the active workspace route.
4. Images (`img[src]`) with relative workspace paths are fetched from OPFS via `readGroupFileBytes()`, converted to `Blob` data URLs based on their mime type, and injected back into the HTML.
5. Content is sanitized using `setSanitizedHtml` and a custom `DOMPurify` configuration (`previewSanitizeOptions`) that specifically allows `blob:` URIs.
6. **Custom Element Block Tokenizer:** `marked` is configured with a custom `tokenizer.html` rule (see `src/content/markdown.ts`) that detects standalone block-level custom element tags (any tag containing a hyphen, e.g. `<x-postpress-code>`) and forces them to be emitted as block-level HTML tokens rather than inline content. Without this rule, `marked` wraps unrecognized inline tags in `<p>` elements, which breaks light DOM slot behavior and causes custom elements to host a duplicate shadow root.
7. **Script Dependency Resolution & `hasInit` Gating:**
   - Pages declare required script dependencies in YAML frontmatter via `dependencies:` or `scripts:` (referencing approved script descriptors by `id`, `name`, filename, or stem).
   - Global scripts (`global: true` or `autoload: true`) are automatically resolved for all pages.
   - `resolvePageScriptDependencies` automatically scans markdown content for custom element tags (e.g. `<x-postpress-code`) and inline `<script src="...">` tags, auto-resolving them against approved `customElements.scripts` descriptors.
   - After approved custom element scripts are loaded but before page HTML is injected into the DOM, `shadow-claw-pages` calls `init()` on any script that declares `{ hasInit: true }` in its descriptor (see [`custom-element-security.md`](custom-element-security.md#6-approved-script-loader--script-descriptors-customelementscriptdescriptor)). This ensures element definitions are fully registered before `connectedCallback` fires on first paint.
   - Unrecognized script dependencies or legacy configs lacking an `id` fail gracefully without interrupting rendering.

#### HTML (`.html`, `.xhtml`)

1. The raw HTML content is wrapped in a full document structure and sanitized via `sanitizeSrcdocHtml`.
2. It is rendered inside a sandboxed `iframe` using `setTrustedSrcdoc`.
3. To prevent XSS, inline scripts and external scripts are blocked using a nonce-gated Content Security Policy (CSP).
4. A DOMPurify iframe hook removes unsafe embeds and only preserves iframe `src` values that match the Settings-backed host allowlist.
5. The iframe template initializes `<body class="${getIframeHtmlClass()}">` (`light-mode` or `dark-mode`). The iframe inlines two bridge scripts as nonce-gated `<script>` elements (via `safeInlineScript()` in `src/components/shadow-claw-file-viewer/utils/iframe-bridge-scripts.ts`, which escapes any `</script>` sequences for safe HTML interpolation): `FILE_VIEWER_PREVIEW_BRIDGE_SCRIPT` (synchronizes theme classes on both `document.documentElement` and `document.body` along with `style.colorScheme` upon receiving `shadow-claw-theme-update`, intercepts link navigation to prevent iframe self-navigation away from `srcdoc`, relays application query parameters like `?gameSave=` for generic Web Component re-initialization, routes external links via `window.open`, touch gestures, and `BroadcastChannel` messages under opaque `null` origins) and `IFRAME_STORAGE_BRIDGE_SCRIPT` (intercepts `IndexedDB` and `localStorage` security errors caused by opaque origin isolation and proxies CRUD storage requests via `dispatchStorageProxyCommand` in `dispatch-storage-proxy-command.ts` via `shadow-claw-storage-proxy` `postMessage` calls). Inlining the scripts eliminates external fetch round-trips inside the sandboxed iframe and removes the dependency on serving bridge scripts from the file-viewer public path.
6. Preview iframes include `clipboard-write` in their `allow` attribute (`allow="fullscreen; clipboard-write"`) so that embedded content calling `navigator.clipboard.writeText()` works without a SecurityError inside the sandboxed frame.

### Frontmatter and Embed Settings

- `CONFIG_KEYS.MARKDOWN_FRONTMATTER_PAGES`, `CONFIG_KEYS.MARKDOWN_FRONTMATTER_FILE_VIEWER`, `CONFIG_KEYS.MARKDOWN_FRONTMATTER_CHAT`, and `CONFIG_KEYS.MARKDOWN_FRONTMATTER_TASKS` control where frontmatter is rendered.
- `CONFIG_KEYS.ALLOWED_IFRAME_HOST_PATTERNS` stores the iframe host allowlist used by markdown and HTML previews.
- Allowlist entries can be plain domains, wildcard domains, or regex patterns; the default list covers common YouTube and ShadowClaw-hosted embeds.

---

## Pre-rendered Content, Routing & Pretty Paths

Applications pre-rendered with Declarative Shadow DOM (DSD) shell via `src/cli/prerender/dsd-shell/prerender-dsd-shell.ts` and `src/cli/prerender/pretty-paths/prerender-pretty-paths.ts` support static server-side rendering with pretty path resolution:

- **Production Asset Inlining**:
  - In production builds (`npm run build:prod`), `inlineCriticalAssets()` inlines critical assets (`index.css`, `theme-init.js`, and `service-worker/init.js`) plus small local same-origin stylesheets (`<= 24 KiB`, emitted as `<style data-inlined-stylesheet="...">`) directly into `index.html` and pre-rendered pages to eliminate render-blocking round-trips.
  - Auto-injects `<link rel="preload" as="image" ... fetchpriority="high" />` for the first hero `<img fetchpriority="high">` (supporting `<picture><source srcset sizes type>`).
  - Emits `<link rel="modulepreload">` tags for critical boot chunks while filtering out lazy opt-in and dynamic feature chunks (`e2e-bridge-*`, `transformers-*`, `webllm-*`, etc.).
  - Injects `#shadow-claw-static-manifest` and `#shadow-claw-static-routing` right before `</body>` (falling back to `</head>` when `</body>` is absent) to keep `<head>` compact and unblock hero image discovery.
- **Configurable Pre-rendering (`--prerender-pages` / `PRERENDER_PAGES`)**:
  - Configurable page range option (`all`, `none`/`0`, or a specific number `N`, defaulting to `1` / current page).
  - Defaults to embedding only the current page in the SSR DSD shell and `#shadow-claw-static-manifest` to minimize bundle size and eliminate redundant SSR overhead.
  - The build pipeline writes the full manifest to `static-main-manifest.json` and copies all source files to `static-main/` for runtime on-demand fetching.
- **In-Place DSD HTML Hydration & CLS Prevention**:
  - When initial HTML pages are served with pre-rendered DSD content, `shadow-claw-pages` preserves the rendered DOM tree directly during hydration instead of swapping in a blank or unstyled preview iframe.
  - The hidden iframe container is strictly suppressed (`[hidden] { display: none !important; }`), and container heights are preserved across subsequent navigations, eliminating Cumulative Layout Shift (CLS) between SSR and CSR.
- **Non-JavaScript DOM Visibility & Default Active Pages Container**:
  - The `data-page-id="pages"` container is marked `active` by default in `<shadow-claw>` component HTML (`<div class="page active" data-page-id="pages"></div>`) and stamped with `active` during DSD pre-rendering (`buildShadowClawDsdTemplate`).
  - This ensures pre-rendered SSR page content renders immediately in browsers with JavaScript disabled or prior to client hydration, eliminating blank page states.
- **Attribute-Order-Agnostic DSD Shell Replacement & Class Mutation**:
  - `buildShadowClawDsdTemplate` and `buildShadowClawDsdTemplateWithoutPages` in `src/cli/prerender/dsd-shell/prerender-dsd-shell.ts` employ attribute-order-agnostic helper functions (`addClassToTagAttrs`, `removeClassFromTagAttrs`) when mutating classes on container and navigation elements.
  - This ensures reliable injection of the `<shadow-claw-pages>` host into `<div data-page-id="pages">` and clean activation/deactivation of fallback pages (`chat` or `files`) regardless of attribute ordering or minification variations (such as `class="active page"` vs. `class="page active"`).
- **Build-Time Image Dimension & Resource Hint Injection**:
  - During DSD pre-rendering (`renderPageHtml`), `optimizeImgTags` parses local image dimensions (`width` and `height`) directly from file headers (supporting PNG, JPEG, GIF, WebP, SVG) and injects them onto `<img>` tags.
  - `getImageFileDimensions` resolves `node:fs/promises` and `node:path` dynamically at runtime via `process.getBuiltinModule` rather than static imports, preventing bundler import-resolution errors when `image-dimensions.ts` is included in browser client builds.
  - The first image is automatically designated as the LCP hero (`loading="eager"`, `fetchpriority="high"`, `decoding="async"`), while subsequent images receive lazy loading (`loading="lazy"`, `decoding="async"`).
- **Theme Stylesheet Shadow Root Injection**:
  - `prerender-dsd-shell.ts` and `prerender-pretty-paths.ts` inject `<link rel="stylesheet" data-theme-stylesheet="true" href="...">` directly into `<shadow-claw-pages>` DSD templates, and `ensureThemeStylesheet()` in `shadow-claw-pages.ts` injects it during CSR, preventing FOUC inside shadow roots.
- **Configurable Page Rendering Modes & Custom Element Initialization**:
  - By default, HTML pages render in a sandboxed `<iframe>` using `setTrustedSrcdoc` to ensure CSS isolation and script sandboxing.
  - Direct shadow DOM rendering is configurable via page frontmatter (`iframe: false`, `render: "shadow"` | `"direct"`, or `shadowDom: true`) or site configuration (`pages.iframe: false`, `pages.render: "shadow"` | `"direct"`, `pages.shadowDom: true`, `pages.directPages`, `pages.shadowDomPages`, with `pages.iframePages` for selective opt-in).
  - When adopting pre-rendered DSD shells or direct shadow DOM rendering, scripts with `hasInit: true` (such as `block-garden-adapter.js`) are dynamically imported with resolved origin URLs and initialized via `init(rendered)` to install BroadcastChannel bridges.
  - Local custom element script paths are normalized to root-relative URLs (`/.agents/...`, `/x.mjs`) across subroutes, and pre-rendering (`buildCustomElementScriptTags`) emits companion inline modules that invoke `init()`.
  - Scripts marked `global: true` are excluded from iframe srcdoc (`scopedScripts = approvedScripts.filter((s) => !s.global)`), preventing duplicate global script execution in sandboxed preview iframes.
- **Anchor Navigation & Smooth Scrolling**:
  - `handleAnchorNavigation` smoothly scrolls `#id` or `a[name="id"]` targets in rendered containers and preview iframes (via `shadow-claw-scroll-to-anchor` postMessage events handled by `file-viewer-preview-bridge.js`), re-scrolling once pending images settle.
  - The router listens for `hashchange` events alongside `popstate`, configures `scroll: "manual"` during navigation interception, and suppresses scroll reset (`resetScroll = false`) when navigating with an anchor in `showPage`.
- **Dynamic Hydration & Fallback Loading**:
  - When navigating to pages not embedded in the initial HTML or stored in local storage, `shadow-claw-pages` and `getStaticPageContent()` dynamically fetch individual markdown files from `static-main/` or fallback to `static-main-manifest.json`.
- **Pretty Paths, Sub-Routes & SEO Metadata (Yoast SEO Pattern)**:
  - Configured via `routes.json` (normally `pages/routes.json`) to map markdown page sources to clean URL paths (e.g. `/2026/06/30/on-developing-loops/`). Candidate locations include `pages/resources/`, `pages/deps/`, `resources/`, `deps/`, `pages/`, and the project root.
  - Supports recursive nested `subRoutes` entries matching child URL hierarchies, as well as root pretty path mapping (`"prettyPath": "/"`).
  - Routes can specify explicit SEO overrides: `"title"` and `"description"` directly on the route object.
  - The pre-render pipeline generates dedicated physical `index.html` files with page-specific DSD templates and Yoast-style SEO head tags:
    - **Page Titles**: Formatted via `formatSeoTitle` (`%%title%% %%sep%% %%sitename%%`, e.g. `Agent Skills & Skill Creator - ShadowClaw`), resolving in priority order: route `title` -> frontmatter `seo_title` / `title` -> first Markdown `# Heading` -> humanized path slug -> site title fallback.
    - **Meta Descriptions**: Extracted via `extractMarkdownDescription` from route `description`, frontmatter `description` / `excerpt`, or the first body paragraph truncated to 160 characters.
    - **Canonical URLs & Social Cards**: Resolves absolute canonical URLs (`resolveCanonicalUrl`) based on canonical origin/basePath and updates `<link rel="canonical">`, `og:title`, `og:description`, `og:url`, `og:site_name`, `twitter:title`, and `twitter:description`.
  - **Dynamic SPA Title Updates**: When navigating inside the browser SPA, `shadow-claw-pages` updates `document.title` to the formatted page title, restoring the base site title when on the home view.
  - If no `routes.json` exists, pretty-path generation is skipped without failing the build.
- **Page Script Dependency Pre-rendering**:
  - `prerender-pretty-paths.ts` and `prerender-dsd-shell.ts` invoke `resolvePageScriptDependencies` against approved `customElements.scripts` descriptors, inspecting each page's frontmatter declarations (`dependencies:` / `scripts:`) and body content.
  - Resolved dependencies (and any `global: true` or `autoload: true` scripts) are dynamically injected into `<head>` with duplicate protection (`headContent.includes(src)`), ensuring web components hydrate and render without hydration flash or reliance on client-side markdown re-parsing.
- **Static Routing Manifest**:
  - Embedded via `#shadow-claw-static-routing` JSON script tags or fetched via `static-routing.json` (`src/storage/static-routing.ts`), allowing client-side router (`app-routes.ts`) and pages component to resolve routes asynchronously (`resolvePrettyPathToRouteAsync`, `parseRouteFromUrlAsync`) across Node.js, Electron, and GitHub Pages.
- **Server Middleware Fallbacks**:
  - Express server includes static file middleware serving fallback content from `pages/main` for `/files/main/`, `/static-main/`, and `/pages/`, alongside SPA redirect fallback middleware for clean URL reloads, serving `index.html` for app routes even when matching directories exist on disk.
- **DSD Shell Override**:
  - Enabled via the "Override pre-rendered content" toggle in Settings (`CONFIG_KEYS.OVERRIDE_PRERENDER_SKELETON`). Hides the initial DSD shell on boot, showing the skeleton loader until hydration finishes.
  - `settings.overridePrerenderSkeleton` in `shadow-claw.config.json` sets the initial default when the user has not chosen a value: `false` shows pre-rendered DSD content immediately, while `true` enables the skeleton overlay. If omitted, the build-time `PRERENDER_MAIN_MEMORY` default is used.
  - An explicit `prerenderMainMemory` option passed to the build takes precedence over the config value.
- **Declarative Configuration (`shadow-claw.config.json`)**:
  - Template repositories and content publishers can declaratively brand and customize the site shell without editing ShadowClaw source files. The canonical location is `shadow-claw.config.json` in the project root (legacy `site-config.json` is also supported for backward compatibility):
    - **`site`**: `title`, `description`, `themeColor`, `lang`.
    - **`branding`**: `titleText`, `siteUrl`, `repoUrl`, `repoLabel`, `faviconPath`, `appleTouchIconPath`, `ogImagePath` (custom Open Graph fallback image URL or relative path, defaults to `assets/icons/512.png`), `appleStatusBarStyle` (`"black-translucent"` by default, `"default"`, or `"black"`), `appleMobileWebAppCapable` (`true`, `false`, `"yes"`, `"no"`), `logoSlotHtml` (custom logo markup, or `"none"` / `""` to remove the header logo).
    - **`pwa`**: `id` (unique PWA application ID in `manifest.json`; auto-derived from template title/slug if omitted to prevent PWA installation collisions), `scope` (PWA navigation scope), `name`, `shortName`, `backgroundColor`, `themeColor`, `startUrl`, `manifestPath`, `appleStatusBarStyle`, `appleMobileWebAppCapable`, `icons` (custom PWA manifest icons), `screenshots`.
    - **`sidebar`**: `pagesHidden`, `chatHidden`, `tasksHidden`, `filesHidden`, `defaultPage` (`"pages"` | `"chat"` | `"tasks"` | `"files"`), `slotHtml` (raw HTML string), `slotPath` (path to a custom sidebar HTML file), `sections` (array of declarative sidebar sections with `title`, `headerHref`, `items: [{ title, label, href, target, rel, active }]`, or `html`).
    - **`pages`**: `sortOrder` (`"asc"` | `"desc"`), `defaultPinnedPage`, `allowList` (array of allowed page or directory path patterns), `denyList` (array of denied page or directory path patterns excluded from the viewer, page navigation, and static manifest seeding), `iframe` (boolean, defaults to `true` for sandboxed iframe rendering; set `false` for direct shadow DOM rendering), `render` (`"iframe"` | `"shadow"` | `"direct"`), `shadowDom` (boolean), `directPages` / `shadowDomPages` (array of page paths to render directly in shadow DOM), `iframePages` (array of page paths to force iframe rendering).
    - **`feed`**: `true` or `{ "enabled": true }` generates RSS 2.0, Atom 1.0, and RDF 1.0 feeds from routed pages; optional `allowList` and `denyList` filter feed entries. `feedPath` copies a custom feed file into the build output.
    - **`sitemapPath`**: Selects a custom sitemap file to copy into the build output. Without a supplied sitemap, the build generates `sitemap.xml` from `routes.json` when a canonical origin is available.
    - **`theme`**: `stylesheet` (custom theme CSS stylesheet injected into head).
    - **`settings`**: `assistantName` (pre-seeds the default assistant name), `defaultToolsProfile` (pre-seeds the default tool profile e.g. `"__builtin_default"` or `"none"`), `enabledTools` (pre-seeds default enabled built-in tool array), `overridePrerenderSkeleton` (set `false` to disable the skeleton overlay at build time).
    - **`cacheDir`** / **`server.cacheDir`**: Custom directory for storing cache, control tokens, and SQLite databases.
  - **Slotted Sidebar & Custom Sections**:
    - The root `<shadow-claw>` web component exposes named slots for custom navigation: `slot="sidebar-nav"`, `slot="sidebar"`, `slot="sidebar-content"`, and `slot="sidebar-footer"`.
    - `applySiteConfig` discovers sidebar markup from `sidebar.slotHtml`, `sidebar.sections`, or auto-discovered candidate files (`pages/main/sidebar.html`, `pages/sidebar.html`, `sidebar.html`, `resources/sidebar.html`), patching the markup directly into `<shadow-claw>` light DOM.
    - Slotted links (`.sidebar-link`, `[slot^="sidebar"] a`) automatically synchronize active classes (`.active`) and `aria-current="page"` via `syncSlottedSidebarActiveLinks` on route changes, `popstate`, and Navigation API `navigate`.
    - On mobile viewports (<896px), clicking any slotted sidebar link automatically closes the navigation drawer.
  - **Build-Time Application**: `src/cli/site-config/apply.ts` patches `index.html`, `manifest.json`, and any copied `sitemap.xml` / `sitemap.txt`, and copies custom theme stylesheets into the build distribution. In `patchIndexHtml`, configuring `site.title`, `site.description`, or `branding.siteUrl` invokes `patchHtmlHeadMetadata` (`src/utils/seo.js`), synchronizing canonical URLs (`<link rel="canonical">`), Open Graph tags (`og:title`, `og:description`, `og:url`, `og:image` targeting `branding.ogImagePath` or `assets/icons/512.png`), and Twitter card metadata (`twitter:title`, `twitter:description`) in root `index.html`. It also injects Apple Home Screen Web App meta tags (`apple-mobile-web-app-capable`, `mobile-web-app-capable`, `apple-mobile-web-app-status-bar-style`, `apple-mobile-web-app-title`, `application-name`) into both `index.html` and `share/share-target.html`. A custom sitemap can be selected with top-level `sitemapPath`; otherwise existing `sitemap.xml` or `sitemap.txt` files are copied. If neither exists, the build generates `sitemap.xml` from `routes.json` when a canonical origin is available, using the site root and each unique `prettyPath`. The origin comes from `--origin` / `PAGES_ORIGIN`, falling back to `branding.siteUrl`. When feeds are enabled with `feed: true` or `feed.enabled: true`, the build emits RSS 2.0, Atom 1.0, and RDF 1.0 feeds under `/feed/`, `/feed/atom/`, and `/feed/rdf/`, plus HTML redirects and autodiscovery links. Feed allow/deny lists and page frontmatter can filter entries. `robots.txt` is copied as-is, so its sitemap URL must already match the deployed origin and base path. Stylesheets under `pages/resources/`, `pages/deps/`, `resources/`, `deps/`, `pages/assets/`, or `pages/main/assets/` are flattened to the distribution root and have that prefix removed from the generated `href`; other paths, such as `pages/main/theme.css`, retain their path.
  - **Branding Asset Precedence & Template Iconography**: For `faviconPath` and `appleTouchIconPath`, content-specific locations under `pages/` and its supported resource/dependency paths are checked before bare repository-root defaults. `ensureTemplateIconSet` automatically synthesizes missing raster PNG suites (`48.png` through `1024.png`, including iPad Pro `167.png`), `apple-touch-icon.png` (with opaque square backgrounds for `152.png`, `167.png`, `180.png`, and `apple-touch-icon.png`), and multi-resolution `favicon.ico` from vector SVG (`favicon.svg`, `logo.svg`, or `branding.logoSlotHtml`), existing custom PNGs, or dynamic initial-letter monogram SVGs. `applySiteConfig` copies `apple-touch-icon.png` to the distribution root and emits base-path-prefixed root-relative `manifest`, `icon`, and multi-size `apple-touch-icon` tags (`180x180`, `167x167`, `152x152`, plus unsized fallback) early in `<head>` before inline scripts. If `appleTouchIconPath` is configured with an `.svg` path, `applySiteConfig` automatically normalizes it to a raster PNG (`180.png` or `apple-touch-icon.png`) for iOS Home Screen compatibility. Furthermore, build isolation ensures that when building consumer template sites (`contentRoot !== toolchainRoot`), default ShadowClaw red lobster screenshots (`shadow-claw-screenshot-*`) are purged from `dist/public/assets/screenshots` and toolchain lobster icons (including `dist/public/apple-touch-icon.png`) are not copied, preventing default assets from leaking into downstream site builds.
  - **DSD Shell Navigation Visibility**: `src/cli/prerender/dsd-shell/prerender-dsd-shell.ts` applies `hidden` and `aria-hidden` attributes to sidebar navigation items at build time, preventing layout shift on first paint.
  - **Runtime Seeding**: `orchestratorStore.init()` reads the embedded `<script id="shadow-claw-site-config" type="application/json">` via `applySiteConfigDefaults()` to seed preferences into IndexedDB on first load.
  - **Reset**: Settings → Storage → **Reset Site Config** clears the local seed marker. The embedded defaults become eligible to apply again after the next reload; current settings are not overwritten immediately.
  - **Interactive User Controls**: Users can toggle sidebar visibility runtime in Settings under **Navigation**, triggering reactive events (`sidebar-pages-visibility-change`, `sidebar-chat-visibility-change`, `sidebar-tasks-visibility-change`, `sidebar-files-visibility-change`) with graceful fallback routing via `getDefaultSidebarPage()`.
  - **Opt-In Bluesky Hooks**: Only when `bluesky.enabled` is `true`, prerendering (`prerender-pretty-paths.ts`) and client-side rendering (`shadow-claw-pages.ts`) inspect post frontmatter for `siteStandardDocument` (injecting `<link rel="site.standard.document">`) and `blueskyUri` / `bluesky` (auto-appending `<shadow-claw-bluesky-thread>` when `comments.autoAppend` is enabled and lazy-loading the `"bluesky-thread"` component chunk).

### Static Publishing Build

The production build is orchestrated by `src/cli/build/build.ts` (invoked via `bin/build.mjs`). It copies optional
content, skills, and declarative tools, applies `shadow-claw.config.json` (or `site-config.json`), prerenders
the DSD shell, generates any configured pretty paths, and builds the service
worker. Published `skills/` and `tools/` entries are included in
`static-main-manifest.json` and seeded only into the Main conversation. A
repository may omit `pages/` entirely; the build still succeeds and publishes
the built-in default Pages content. The regression suite in
`src/cli/build/build.test.ts` covers both a normal `pages/` tree and the
absent-directory case.

---

## Agent Capabilities

The Pages system is primarily driven by the user interface and UI interactions. There are no direct agent-facing tools (e.g., `pin_page`) exposed to the LLM for managing the Pages sidebar. Agents can indirectly affect pages by writing to the underlying Markdown or HTML files via standard file manipulation tools (`write_file`, `patch_file`).
