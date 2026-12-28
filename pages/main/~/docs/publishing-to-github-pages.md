---
title: "Publishing to GitHub Pages"
created: "1970-01-01T00:00:00Z"
updated: "1970-01-01T00:00:00Z"
slug: "publishing-to-github-pages"
---

# Publishing to GitHub Pages

> How to drive automated static-site publishing pipelines with ShadowClaw and GitHub Actions.

ShadowClaw can drive a fully automated static-site publishing pipeline directly from the browser, with the only server-side requirement being a GitHub Actions workflow that runs the Node.js build.

---

## Deployment Strategies

### Strategy A — Full fork

Clone the entire ShadowClaw repository, add your pages to `pages/main/`, push to a new repo you own, and let CI build and deploy it.

### Strategy B — Pages-only repo (Git clone & inject in CI)

Your repo contains your content, an optional root-level `shadow-claw.config.json` (or `site-config.json`), and a GitHub Actions workflow. Content lives under `pages/`; the workflow checks out ShadowClaw as a build toolchain in CI and builds into `dist/public`.

### Strategy C — NPM Package & CLI (`npx shadow-claw`)

Run or deploy using the `shadow-claw` npm package directly:

- Locally: `npx shadow-claw dev` (or `shadow-claw run`) to preview with dev server.
- In CI: `npx shadow-claw build --prod` builds `dist/public` without needing to clone ShadowClaw or copy files.
- In `package.json`: add `"shadow-claw": "^1.28.0"` as a devDependency and run `npm run build`.

**Strategy B and Strategy C are both fully supported for content-only repositories and knowledge hubs.**

---

## Strategy B — Step-by-step

### 1. Create a new GitHub repository

Create an empty repo at `github.com/<you>/<your-site>`. Enable **Settings → Pages → Source: GitHub Actions**.

### 2. Add the workflow

Create `.github/workflows/deploy-pages.yml`:

```yaml
name: Build and Deploy via ShadowClaw

on:
  push:
    branches: [main]
  workflow_dispatch:
    inputs:
      shadowclaw_version:
        description: "ShadowClaw npm version (e.g. latest, 1.28.0)"
        required: false
        default: "latest"

permissions:
  contents: read
  pages: write
  id-token: write

concurrency:
  group: pages
  cancel-in-progress: true

jobs:
  build-and-deploy:
    environment:
      name: github-pages
      url: ${{ steps.deployment.outputs.page_url }}
    runs-on: ubuntu-latest
    steps:
      - name: Checkout repository
        uses: actions/checkout@v6

      - name: Setup Node.js
        uses: actions/setup-node@v6
        with:
          node-version: "24"

      - name: Build static site via ShadowClaw CLI
        env:
          PAGES_ORIGIN: "https://${{ github.repository_owner }}.github.io/${{ github.event.repository.name }}/"
          PAGES_BASE_PATH: "/${{ github.event.repository.name }}/"
        run: |
          VERSION="${{ github.event.inputs.shadowclaw_version || 'latest' }}"
          npx --yes "shadow-claw@$VERSION" build --prod

      - name: Upload Pages artifact
        uses: actions/upload-pages-artifact@v3
        with:
          path: dist/public

      - name: Deploy to GitHub Pages
        id: deployment
        uses: actions/deploy-pages@v4
```

### Version Pinning

ShadowClaw builds via `npx --yes shadow-claw@latest build --prod`. To pin to a specific npm release, specify the version in `.github/workflows/deploy-pages.yml` or supply `shadowclaw_version` when triggering the GitHub Actions workflow manually.

For a **custom apex domain** (e.g. `example.com`), override:

```yaml
PAGES_ORIGIN: "https://example.com/"
PAGES_BASE_PATH: "/"
```

### 3. Add your content

```text
pages/
  main/
    index.html        ← home page
    ~/content/
      about.md        ← any other pages
  routes.json         ← pretty-path config (optional)

shadow-claw.config.json  ← branding, default tool settings, and build configuration (optional)
```

Site configurations can also specify tool defaults under `settings`:

```json
{
  "settings": {
    "defaultToolsProfile": "__builtin_default",
    "enabledTools": ["javascript", "read_file", "write_file"]
  }
}
```

The `pages/` directory is optional. If it is absent, the build succeeds and ShadowClaw publishes its built-in `index.html` and `MEMORY.md` Pages content. Pretty paths are skipped unless a `routes.json` file is present.

Minimal `pages/routes.json`:

```json
{
  "routes": {
    "/pages/main/index.html": { "prettyPath": "/" },
    "/pages/main/~/content/about.md": { "prettyPath": "/about" },
    "/pages/main/MEMORY.md": { "prettyPath": "/memory" }
  }
}
```

> **Reserved path prefixes** — the following first-path-segments are owned by ShadowClaw's own router and **must not** be used as custom pretty path prefixes:
> `/chat`, `/files`, `/tasks`, `/pages`, `/settings`, `/tools`, `/channels`.
> Root (`/`) is supported as a pretty path (e.g. `"/pages/main/index.html": { "prettyPath": "/" }`). For custom subpaths, use a safe namespace like `/main/`, `/articles/`, `/docs/`, or any custom prefix that doesn't collide with the reserved list above.

#### Sitemaps, `robots.txt`, and Feeds

ShadowClaw copies a custom sitemap selected by `sitemapPath`; otherwise it copies existing `sitemap.xml` and/or `sitemap.txt` files. If neither exists, it generates `sitemap.xml` from `routes.json` when a canonical origin is available. The generated sitemap includes the site root and each unique `prettyPath`. The origin comes from `--origin` or `PAGES_ORIGIN`, falling back to `branding.siteUrl`. Existing XML and text sitemap URLs are rewritten to `--origin` or `PAGES_ORIGIN` when either is set.

`robots.txt` is copied as-is; its sitemap URL is not rewritten from `PAGES_ORIGIN`. Provide a content-specific file such as `pages/resources/robots.txt` with the deployed URL, including the repository subpath for GitHub Pages project sites:

```text
User-agent: *
Disallow:

Sitemap: https://<owner>.github.io/<repository>/sitemap.xml
```

To generate RSS 2.0, Atom 1.0, and RDF 1.0 feeds from routed pages, enable feeds in `shadow-claw.config.json`:

```json
{
  "feed": { "enabled": true }
}
```

`"feed": true` is also supported. Feed generation requires `routes.json` and publishes files under `/feed/`, `/feed/atom/`, and `/feed/rdf/`, along with HTML redirect pages and feed-discovery links in the app shell. Set `branding.siteUrl` to the deployed base URL, including any GitHub Pages repository subpath, so those discovery links resolve correctly. Feed entries can be filtered with `feed.allowList` / `feed.denyList`; page frontmatter can opt out with `feed: false`, `syndication: false`, or `rss: false`.

#### Custom Sidebar Navigation & Slots

Customize the navigation sidebar either by providing a custom sidebar template or defining declarative sections in `shadow-claw.config.json`:

- **Auto-discovered Template:** Add `pages/main/sidebar.html` (or `sidebar.html`) containing sidebar markup:
  ```html
  <nav
    slot="sidebar"
    class="sidebar-custom-sections"
    aria-label="Site Navigation"
  >
    <section class="sidebar-section">
      <div class="sidebar-section-header"><span>Documentation</span></div>
      <div class="sidebar-item"><a href="/" class="sidebar-link">Home</a></div>
      <div class="sidebar-item">
        <a href="/about" class="sidebar-link">About</a>
      </div>
    </section>
  </nav>
  ```
- **Declarative Sections in `shadow-claw.config.json`:**
  ```json
  {
    "sidebar": {
      "sections": [
        {
          "title": "Navigation",
          "headerHref": "/",
          "items": [
            { "title": "About", "href": "/about" },
            {
              "title": "GitHub",
              "href": "https://github.com/xt-ml/shadow-claw",
              "target": "_blank"
            }
          ]
        }
      ]
    }
  }
  ```
  Slotted navigation links (`.sidebar-link`) automatically synchronize `.active` and `aria-current="page"` on route navigation, and clicking a slotted link automatically closes the navigation drawer on mobile viewports.

#### Custom Theming, Stylesheets & Layout Tokens

Sites can supply custom styling and override shell visibility by declaring `theme.stylesheet` in `shadow-claw.config.json` (see [Theming Subsystem](https://github.com/xt-ml/shadow-claw/blob/main/docs/subsystems/theming.md)):

```json
{
  "theme": {
    "stylesheet": "pages/main/theme.css"
  }
}
```

In `pages/main/theme.css`, you can override CSS custom property tokens and style the light DOM slotted sidebar:

```css
:root {
  /* Hide unwanted built-in shell elements */
  --shadow-claw-sidebar-footer-display: none; /* Hides Settings footer */
  --shadow-claw-header-main-toggle-display: none; /* Hides top drawer menu */
  --shadow-claw-page-header-display: none; /* Hides page header bar */
  --shadow-claw-pages-dropdown-container-display: none; /* Hides pages dropdown */
  --shadow-claw-article-header-margin-bottom: 1.5rem;
}

/* Prevent outer window dual scrollbars */
html:has(shadow-claw),
body:has(shadow-claw) {
  height: 100%;
  height: 100dvh;
  overflow: hidden;
}

/* Make custom slotted sidebar scroll vertically within the viewport */
.sidebar-custom-sections {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  max-height: calc(100vh - 4rem);
  max-height: calc(100dvh - 4rem);
  overflow-y: auto;
  padding: 0.5rem;
}
```

The build pipeline (`npx shadow-claw build --prod`) copies the stylesheet into `dist/public`, injects `<link rel="stylesheet">` before `</head>` in all pre-rendered HTML pages, inlines small local same-origin stylesheets (`<= 24 KiB`) as `<style data-inlined-stylesheet="...">` to eliminate render-blocking CSS requests in `--prod` builds, and automatically mirrors the stylesheet and CSS tokens into sandboxed preview iframes.

#### Default Pinned Page (`/`)

When visitors navigate to the root URL (`/`) of your published site, ShadowClaw displays the **default pinned page**.

**How ShadowClaw selects the default page for `/`:**

1. Both the static site prerenderer (`prerender-dsd-shell`) and runtime page store (`orchestratorStore`) gather all page files in `pages/main/`. If `pages/main/` is absent, both use the built-in default `index.html` and `MEMORY.md` pages.
2. `MEMORY.md` is always moved to the bottom of the list.
3. All remaining pages are sorted by `pages.sortOrder` from `shadow-claw.config.json` (or `site-config.json`) (`"desc"` by default, natural numeric, or `"asc"`).
4. The first file in this sorted list (`pages[0]`) becomes the default page rendered at `/`.

**How to ensure your intended home page is rendered at `/`:**
Name your landing page file so it sorts first in reverse-alphabetical order relative to other files in `pages/main/`:

- `index.md` or `index.html` will sort ahead of `about.md`, `contact.md`, or `faq.md`.
- If you have files starting with letters after `i` (e.g. `welcome.md`), `welcome.md` will sort ahead of `index.md`. Ensure your preferred landing page filename sorts highest in reverse-alphabetical order.

### 4. Push — CI does the rest

Every push to `main` triggers a build and deploys to `https://<you>.github.io/<your-site>/`.

---

## In-browser automation (no LLM, no server)

ShadowClaw can publish to your content repo entirely from the browser using a `type: "tools"` task chain. The chain is deterministic — it makes **zero LLM calls**.

### Prerequisites

- Clone your content repo into the workspace: ask the agent to `git_clone https://github.com/<you>/<your-site>`, or do it manually.
- Configure a GitHub Personal Access Token in **Settings → Git → PAT** (needs `repo` scope for private repos, `public_repo` for public ones).

### Minimal publish chain

```json
{
  "type": "tools",
  "tools": [
    {
      "name": "write_file",
      "input": {
        "path": "repos/your-site/pages/main/post.md",
        "content": "---\ntitle: My Post\n---\n\n# Hello World\n\nContent here."
      }
    },
    {
      "name": "git_add",
      "input": {
        "repo": "your-site",
        "files": ["pages/main/post.md"]
      }
    },
    {
      "name": "git_commit",
      "input": {
        "repo": "your-site",
        "message": "publish: new post"
      }
    },
    {
      "name": "git_push",
      "input": {
        "repo": "your-site"
      }
    }
  ]
}
```

### Fetch-transform-publish chain (fully automated data pipeline)

This chain fetches an external data source, transforms it to markdown via the JavaScript sandbox, writes it as a page, and pushes — no human in the loop:

```json
{
  "type": "tools",
  "tools": [
    {
      "name": "fetch_url",
      "input": {
        "url": "https://api.github.com/repos/xt-ml/shadow-claw/releases/latest"
      }
    },
    {
      "name": "javascript",
      "input": {
        "code": "const match = $PIPE_DATA.match(/--- BEGIN EXTERNAL CONTENT[\\s\\S]*?---\\n([\\s\\S]*?)\\n--- END EXTERNAL CONTENT ---/); const raw = match ? match[1] : $PIPE_DATA; const rel = JSON.parse(raw); const date = rel.published_at?.slice(0, 10) ?? 'unknown'; return `---\\ntitle: ShadowClaw ${rel.tag_name}\\ndate: ${date}\\n---\\n\\n# ${rel.name}\\n\\nPublished: ${date}\\n\\n${rel.body ?? ''}`;",
        "data": { "$pipe": "prev" }
      }
    },
    {
      "name": "write_file",
      "input": {
        "path": "repos/your-site/pages/main/release-notes.md",
        "content": { "$pipe": "prev" }
      }
    },
    {
      "name": "git_add",
      "input": {
        "repo": "your-site",
        "files": ["pages/main/release-notes.md"]
      }
    },
    {
      "name": "git_commit",
      "input": {
        "repo": "your-site",
        "message": "shadow-claw[bot]: sync release notes"
      }
    },
    {
      "name": "git_push",
      "input": {
        "repo": "your-site"
      }
    }
  ]
}
```

---

## Strategy C — NPM Package & CLI Workflow

If you prefer building directly with `npx shadow-claw` without cloning the ShadowClaw repository in CI, use this minimal workflow:

```yaml
name: Build and Deploy via ShadowClaw CLI

on:
  push:
    branches: [main]
  workflow_dispatch:

permissions:
  contents: read
  pages: write
  id-token: write

concurrency:
  group: pages
  cancel-in-progress: true

jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - name: Checkout content repo
        uses: actions/checkout@v6

      - uses: actions/setup-node@v6
        with:
          node-version: "24"

      - name: Build production bundle
        env:
          NODE_ENV: production
          PAGES_ORIGIN: "https://${{ github.repository_owner }}.github.io/${{ github.event.repository.name }}/"
          PAGES_BASE_PATH: "/${{ github.event.repository.name }}/"
        run: npx shadow-claw build --prod

      - name: Upload Pages artifact
        uses: actions/upload-pages-artifact@v3
        with:
          path: dist/public

  deploy:
    needs: build
    runs-on: ubuntu-latest
    environment:
      name: github-pages
      url: ${{ steps.deployment.outputs.page_url }}
    steps:
      - name: Deploy to GitHub Pages
        id: deployment
        uses: actions/deploy-pages@v4
```

> **Tip:** Wrap this in a scheduled task (Tasks sidebar → New Task → type `tools`, set a cron interval) to run the pipeline automatically, e.g. every 24 hours. No LLM calls are made at execution time.

---

## WebVM Kiosk Deployments (Optional)

Static deployments can also boot directly into an Alpine Linux X11 GUI or terminal appliance by configuring `webvm` in `shadow-claw.config.json`:

- Set `webvm.mode: "kiosk"`, `webvm.policy: "enforce"`, and list portable recipes under `webvm.recipes` (local files are copied into `dist/public/webvm-recipes/<id>/`, or inlined with `contentBase64` under `--single-file`). WebVM kiosks also configure `security.workerScriptSrc: ["'wasm-unsafe-eval'", "blob:"]` (scaffolded automatically by `shadow-claw init --kiosk`) so Web Worker CSP permits WebAssembly execution without relaxing main-document or preview-iframe CSP.
- Specify two-phase networking (`network.provision` for install, e.g. zero-server `packages`, and `network.runtime`, e.g. `off` once `VM_RECIPE_STATE` + `kwdata` are synced).
- Recipes support shorthands (`main`, `community`, `testing`, `@testing`), version-pinned/tagged `repositories`, pre-`apk` `/etc/apk/keys/*` files, and tagged package specs (`pkg@testing`). Note that `dl-cdn.alpinelinux.org`, `deb.debian.org`, and `security.debian.org` work zero-server via `netMode: "packages"`, whereas third-party hosts require `netMode: "wisp"` or `"gateway"` during provisioning.
- Configure `webvm.display.dragAndDrop` (XDND v5 drop & guest staging limits), `webvm.display.keyboard` (`virtualKeyboard`, `showToolbar`, `showToggleButton`, `unicodeKeymap`, `captureShortcuts`, `layout`), and `webvm.kiosk.titlebar` (`visible` / `hidden` / `auto-hide`, `revealOn`, and per-button visibility including `"import"` and `"keyboard"`). Users can also override `webvm.display.keyboard` at runtime (and trigger **Toggle X11 Keyboard**) in **Settings → Environment → WebVM**.
- Visitors can bypass kiosk lock via `?kiosk=0` or `Ctrl+Shift+Alt+K` when `kiosk.allowExit` is enabled. See [docs/subsystems/vm.md](https://github.com/xt-ml/shadow-claw/blob/main/docs/subsystems/vm.md#declarative-webvm-kiosk-mode--portable-recipes).

---

## Agentic Resource Discovery (`/.well-known/ard.json`)

Static builds automatically emit a spec-compliant `dist/public/.well-known/ard.json` manifest anchored to `PAGES_ORIGIN` / `branding.siteUrl` and inject `<link rel="ard" href="<basePath>.well-known/ard.json" type="application/json" />` into `index.html` (supporting both root domains and GitHub Pages subpaths):

- Customize generated entries via `ard` in `shadow-claw.config.json` (`identifier`, `displayName`, `description`, `representativeQueries`, or full `entries`).
- Supply your own `.well-known/ard.json` at the repository root and it is preserved automatically when valid and `ard` is not explicitly configured.
- Opt out by setting `"ard": false` in `shadow-claw.config.json`.

---

## Bluesky (AT Protocol) Identity & Comments (Optional)

Static deployments can opt into Bluesky custom-domain handle verification and client-side discussion threads by setting `bluesky.enabled: true` in `shadow-claw.config.json`:

- Supply `bluesky.did` in config, pass `BLUESKY_DID=did:plc:...` in the GitHub Actions build env, or ship a static `.well-known/atproto-did` file (auto-detected and surfaced in `#shadow-claw-site-config`).
- Set `comments.enabled: true` and `comments.autoAppend: true`, then add `blueskyUri: "at://did:plc:.../app.bsky.feed.post/<rkey>"` to post frontmatter to render `<shadow-claw-bluesky-thread>` replies beneath static posts.
- See [docs/guides/bluesky-integration.md](https://github.com/xt-ml/shadow-claw/blob/main/docs/guides/bluesky-integration.md) for full configuration and `.htaccess` MIME type guidance.

---

## Open Knowledge Format (OKF v0.3) Bundles (Optional)

Static deployments can publish and pre-seed curated OKF v0.3 knowledge bundles stored under `.agents/knowledge/`:

- `shadow-claw build` publishes `.agents/knowledge/` (skipping hidden inner dot-entries) to `dist/public/.agents/knowledge/` and records files under `manifest.knowledge` in `static-main-manifest.json` (or inline `<script type="text/markdown" data-shadow-claw-knowledge="...">` tags under `--single-file`) for first-boot OPFS seeding without overwriting user edits.
- Set `"okf": true` (or `{ "enabled": true, "publish": true, "seedWorkspace": true, "ardEntry": true }`) in `shadow-claw.config.json` to advertise a `urn:air:<hostname>:okf:<slug>` entry pointing to the bundle's `index.md` inside `.well-known/ard.json`.
- To treat `pages/main/` itself as an opt-in OKF bundle (`workspace`), declare `okf_version` in `pages/main/index.md` frontmatter. Existing non-OKF Markdown pages are unaffected.
- See [docs/subsystems/okf.md](https://github.com/xt-ml/shadow-claw/blob/main/docs/subsystems/okf.md) for full CLI, zero-token `/okf`, and `okf://` MCP resource details.

---

## Template repository

A ready-to-fork starter template is available in the [`shadow-claw-template`](https://github.com/xt-ml/shadow-claw-template) repository. It contains the workflow, sample `pages/main/index.html`, `pages/main/~/content/about.md`, root-level `shadow-claw.config.json`, sample `.well-known/recipes/xeyes.recipe.json`, and `pages/routes.json`.
