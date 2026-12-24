# Custom Element Security & Iframe Sandboxing

> Runtime guardrails, DOM element isolation, allowlists, and Content Security Policy for custom elements and iframe previews.

**Source:** `src/security/custom-element-security.ts` · `src/security/custom-element-guard.ts` · `src/security/utils/parse-host-pattern-match.ts` · `src/security/iframe-sanitizer.ts` · `src/security/custom-element-security.test.ts` · `src/security/custom-element-guard.test.ts`

## Overview

ShadowClaw provides deep support for rendering user-supplied markdown, HTML, and rich interactive documents. To protect against Cross-Site Scripting (XSS), script injection, and DOM clobbering, ShadowClaw enforces a multi-layered security architecture:

1. **Custom Element Registry Guard:** Intercepts `customElements.define()` to block unauthorized custom elements from registering handlers or prototypes.
2. **Custom Element DOM Guard:** Uses a `MutationObserver` to immediately detect and strip unapproved custom elements inserted into the DOM.
3. **DOMPurify Integration:** Custom hooks in DOMPurify validate tag names against the allowed custom element set (`isAllowedCustomElement`) during HTML sanitization.
4. **Sandboxed Iframe & CSP Isolation:** Previews render inside sandboxed iframes with a strict, nonce-gated Content Security Policy (CSP) and configurable sandbox directives.
5. **Approved Script Loading:** Dynamic loading of approved custom element scripts is restricted to safe origins, same-origin paths, and validated host patterns using Trusted Types.

---

## Architecture Overview

```mermaid
graph TD
  A["Embedded Config / shadow-claw.config.json"] --> B["initCustomElementSecurityFromEmbeddedConfig()"]
  B --> C["activeAllowedElements Set"]
  B --> D["activeHostPatterns & Matchers"]
  B --> E["activeIframeSandboxPolicy"]

  F["customElements.define(name)"] --> G["Registry Guard"]
  G -- "Allowed" --> H["Original Define"]
  G -- "Not Allowed" --> I["Block & Throw Error"]

  J["DOM Mutation (addedNodes)"] --> K["DOM Guard (MutationObserver)"]
  K -- "Unapproved Custom Element" --> L["el.remove()"]

  M["Markdown / HTML Content"] --> N["renderMarkdown() / DOMPurify"]
  N --> O["Custom Element Sanitizer Hook"]
  O -- "isAllowedCustomElement()" --> P["Clean DOM Tree"]

  Q["Preview Iframe"] --> R["getIframeCsp(nonce)"]
  R --> S["Sandboxed Execution"]
```

---

## Key Components

### 1. Custom Element Validation (`isAllowedCustomElement`)

- **Built-in Permitted Elements:** Standard HTML elements (no hyphen) and built-in ShadowClaw components (`shadow-claw` and `shadow-claw-*`) are always permitted.
- **Dynamic Allowlist:** Custom elements (tags containing `-`) outside the built-in prefix (`shadow-claw`, `shadow-claw-*`, `sc-*`) must match explicitly configured allowlists populated from `shadow-claw.config.json` (or legacy `site-config.json`) or persistent IndexedDB configuration. On startup, `loadCustomElementSecurityFromDb()` and `OrchestratorStore.applySiteConfigDefaults()` (`syncAllowlistConfigKey`) merge newly declared `#shadow-claw-site-config` `allowedElements` and `allowedDomains` with persisted IndexedDB entries via `mergeAllowlistValues()`, preserving existing entries while ensuring upgraded deployments never block newly added custom elements.

### 2. Registry Guard (`installCustomElementsRegistryGuard`)

Implemented in modular `src/security/custom-element-guard.ts` (re-exported by `src/security/custom-element-security.ts`). Monkey-patches `customElements.define` at application boot (`src/core/index.ts` and early bootstrap `src/core/theme-init.ts`). Because the guard is cleanly separated from heavy HTML sanitizers and CSP builders, bootstrap scripts initialize custom element enforcement without bloating the initial critical render path. If a script attempts to register an unapproved tag name, the guard throws an error and halts execution of that definition.

### 3. DOM Guard (`installCustomElementDomGuard`)

Installs a `MutationObserver` on the root DOM tree (also provided by `src/security/custom-element-guard.ts`):

- Proactively sweeps and removes any existing unapproved custom elements.
- Continuously observes child list mutations and immediately strips newly injected unapproved custom elements.

### 4. DOMPurify Hooks (`ensureCustomElementSanitizerHook`)

Registers `uponSanitizeElement` and `afterSanitizeElements` hooks with DOMPurify to strip any element containing a hyphen unless approved by `isAllowedCustomElement()`.

### 5. Sandboxed Previews & CSP (`getIframeCsp`, `getIframeSandboxPolicy`)

- **Default Sandbox Policy:** `allow-modals allow-scripts allow-popups allow-popups-to-escape-sandbox`. Notably, `allow-same-origin` is omitted by default to eliminate Chrome sandbox escape warnings and enforce strict opaque-origin (`null`) isolation.
- **Single-Load Sandboxed Execution:** Custom element scripts (`customElements.scripts`) are executed exclusively inside sandboxed preview `<iframe>` instances (`iframe.srcdoc`) and are deliberately excluded from injection into the parent document shell (`index.html`). This guarantees single-load execution of custom elements and isolates element styles and scripts from the parent application shell.
- **Transparent Storage Proxy Bridge (`iframe-storage-bridge.js` & `iframe-storage-proxy.ts`):** Because browsers deny direct `IndexedDB` and `localStorage` access in `null`-origin sandboxes, ShadowClaw injects `iframe-storage-bridge.js` into preview iframes. The bridge detects storage security errors and polyfills `indexedDB` and `localStorage` by proxying CRUD operations over `postMessage` (`shadow-claw-storage-proxy`). The parent frame receives these messages and executes them via `iframe-storage-proxy.ts` against a namespaced IndexedDB key-value store (`shadow-claw-iframe-storage`), giving interactive custom elements (like 3D game engines and canvas sandboxes) full storage capabilities without granting same-origin privileges.
- **File Picker Polyfills (`showOpenFilePicker` & `showSaveFilePicker`):** In sandboxed `null`-origin iframes where native File System Access APIs are blocked, `iframe-storage-bridge.js` polyfills `window.showOpenFilePicker` using hidden `<input type="file">` elements and `window.showSaveFilePicker` using synthetic Blob download links, allowing sandboxed custom elements to load and export user files seamlessly.
- **Programmatic Navigation & ServiceWorker Interception (`file-viewer-preview-bridge.js`):** Intercepts link clicks as well as programmatic navigation methods (`location.href`, `location.assign()`, and `location.replace()`) to prevent preview iframes from escaping `srcdoc` context or failing under opaque origins. It also catches and suppresses `SecurityError` rejections from `navigator.serviceWorker` and `window.caches` calls inside the sandbox.
- **Declarative BroadcastChannel Proxy Bridge (`file-viewer-preview-bridge.js` & `iframe-broadcast-proxy.ts`):** Browser `BroadcastChannel` instances are origin-partitioned and blocked under opaque `null` origins. ShadowClaw provides a zero-config, origin-agnostic `IframeBroadcastProxy` that automatically scans enabled declarative tools for `BroadcastChannel` instantiation patterns and relays messages bi-directionally between parent/worker tools and the sandboxed iframe. An `isRelayingCommandFromParent` guard inside the iframe bridge suppresses duplicate result relay to eliminate command echo feedback loops.
- **Local Static CORS Headers:** ShadowClaw's static file middleware sets `Access-Control-Allow-Origin: *` so sandboxed opaque-origin (`null`) iframes can fetch local custom element adapter scripts and assets during development.
- **Nonce-gated CSP:** Generates strict `script-src`, `worker-src`, `connect-src`, `style-src`, and `img-src` directives dynamically incorporating active nonce tokens and approved script hosts.
- **Opt-In Bluesky Origins & Lazy Import:** `configureCustomElementSecurity()` appends Bluesky `appViewUrl`, `comments.appViewUrl`, and `pdsUrl` origins to `connect-src` only when `isBlueskySiteEnabled(config)` is true. Likewise, `buildHtmlPageSrcdoc` injects the nonce-gated dynamic import for `shadow-claw/components/shadow-claw-bluesky-thread` only when Bluesky is enabled and the tag appears in the page content.

### 6. Approved Script Loader & Script Descriptors (`CustomElementScriptDescriptor`)

Validates and executes custom element scripts safely:

- **Protocol & Host Validation:** Validates URL protocols (restricting to `http:`/`https:` or relative same-origin paths) and validates hostnames against `activeHostMatchers`. Converts URLs to Trusted Types via `toTrustedScriptUrl()`.
- **Script Descriptor Format:** Script entries in `customElements.scripts` support both traditional string URLs and object descriptors `{ id?: string, name?: string, src: string, global?: boolean, autoload?: boolean, hasInit?: boolean, type?: string, async?: boolean, defer?: boolean }` (standardized on `src`).
- **Global & Autoload Scripts:** Descriptors with `global: true` or `autoload: true` are unconditionally resolved and injected into the `<head>` of all pre-rendered and client-side pages.
- **Page-Level Frontmatter Dependencies:** Markdown documents declare specific script dependencies in YAML frontmatter using `dependencies:` or `scripts:` (as arrays or comma-delimited strings), referencing scripts by `id`, `name`, filename (e.g. `x-postpress-code.js`), or filename stem (e.g. `x-postpress-code`).
- **Automatic Content Tag Scanning:** `resolvePageScriptDependencies` inspects page content for custom element tags (e.g. `<x-postpress-code`) and inline `<script src="...">` tags, auto-resolving them against approved descriptors so pages render with interactive web components without requiring manual frontmatter declarations.
- **SSR Pre-rendering & DSD Head Injection:** During SSR pre-rendering (`prerender-pretty-paths.ts`, `prerender-dsd-shell.ts`), resolved script dependencies are normalized to root-relative paths with the active base path via `normalizeCustomElementScriptSrc` (`src/cli/site-config/custom-elements/normalize-custom-element-script-src.ts`) and injected into the document `<head>`. Duplicate head checking (`headContent.includes(src)`) ensures scripts are placed in `<head>` even when inert script tags exist in Declarative Shadow DOM template bodies.
- **Graceful Failure & Backward Compatibility:** Legacy configurations lacking an explicit `id` resolve seamlessly via URL, filename, or stem matching. Declaring unrecognized script dependencies logs a warning and degrades gracefully without throwing errors or breaking page rendering.
- **Explicit `hasInit` Execution Gating:** Scripts defined with `{ src: "...", hasInit: true }` trigger an automated `import("${src}").then((m) => { if (typeof m?.init === "function") m.init(); })` within the preview iframe or after DOM injection. Standard custom elements or descriptors where `hasInit` is false/omitted are loaded without running an `init()` method, preventing unintended function executions.
- **Descriptors API:** The security subsystem exposes `getApprovedCustomElementScriptDescriptors(): CustomElementScriptDescriptor[]` for full descriptor access and `getApprovedCustomElementScripts(): string[]` for URL-only strings.
- **Single-Load Execution:** Custom element scripts execute exclusively inside sandboxed preview `<iframe>` environments (`iframe.srcdoc`) or page document heads with strict sandbox isolation, eliminating duplicate initialization and protecting the main application shell context.

### 7. Imported Artifacts & Runtime Isolation Boundary

ShadowClaw's Remote Tool Importer allows users to import tools, skills, and companion scripts from external discovery manifests into the local OPFS workspace (`.agents/tools/`, `.agents/skills/`, `.agents/scripts/`).

To preserve sandbox integrity against malicious or unvetted remote scripts:

- **No Dynamic Privilege Escalation**: Storing a script in OPFS does **not** grant it permission to register custom elements in the browser DOM, load arbitrary external resources, or execute un-nonced scripts inside preview iframes.
- **Strict DOMPurify Sanitization**: All HTML and markdown preview surfaces strictly strip `<script>` tags and unapproved custom elements before rendering. A user document cannot run an inline `<script type="module">` to load an OPFS script.
- **Declarative Allowlisting**: Any custom element tag, external bundle, or adapter script must be declared in `shadow-claw.config.json` under `customElements`. This ensures that custom elements are vetted at configuration time rather than arbitrarily injected at runtime.
- **BroadcastChannel Proxy Relay**: When approved custom elements are loaded inside preview iframes, `iframe-broadcast-proxy.ts` relays `BroadcastChannel` messages across the sandbox boundary so background agent worker tools can communicate with the component safely without breaking origin isolation.

---

## Configuration & Seeding

Configuration can be provided declaratively or loaded dynamically:

### Declarative Configuration (`shadow-claw.config.json`)

```json
{
  "customElements": {
    "allowedElements": ["my-chart", "math-formula", "x-pwgen"],
    "allowedDomains": [
      "cdn.jsdelivr.net",
      "*.cdnjs.cloudflare.com",
      "kherrick.github.io"
    ],
    "scripts": [
      "https://cdn.jsdelivr.net/npm/my-chart/dist/index.js",
      {
        "id": "pwgen-adapter",
        "src": ".agents/scripts/main/pwgen-adapter.js",
        "hasInit": true
      },
      {
        "name": "x-pwgen",
        "src": "https://kherrick.github.io/x-pwgen.js",
        "hasInit": false,
        "global": true
      }
    ]
  },
  "security": {
    "iframeSandbox": "allow-modals allow-scripts allow-popups",
    "allowSameOrigin": false,
    "scriptSrc": ["https://cdn.jsdelivr.net", "https://kherrick.github.io"],
    "workerScriptSrc": ["'wasm-unsafe-eval'", "blob:"],
    "connectSrc": ["https://api.example.com"]
  }
}
```

- **`workerScriptSrc`** (optional): Appends `script-src` tokens exclusively to Web Worker script responses (`*.worker.js` / `*.worker.mjs` / `*.worker.cjs`, such as `agent.worker.js` for WebVM kiosks), leaving main HTML documents and sandboxed preview iframes unaffected.

### IndexedDB Storage Keys

- `CONFIG_KEYS.ALLOWED_CUSTOM_ELEMENTS` (`allowed_custom_elements`): Persisted list of approved custom element tag names.
- `CONFIG_KEYS.ALLOWED_CUSTOM_ELEMENT_HOST_PATTERNS` (`allowed_custom_element_host_patterns`): Persisted list of approved host domain patterns.

---

## Related Documentation

- [System Overview](../architecture/overview.md)
- [Pages System](pages.md)
- [Trusted Types Tinyfill](trusted-types-tinyfill.md)
- [Cryptography & Secrets](crypto.md)
