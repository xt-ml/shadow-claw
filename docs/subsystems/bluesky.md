# Bluesky (AT Protocol) Subsystem

> Opt-in static handle verification, embeddable comment threads, encrypted account management, and XRPC agent tools.

**Source:** `src/utils/bluesky-config.ts` · `src/subsystems/bluesky/` · `src/cli/site-config/bluesky/emit-bluesky-artifacts.ts` · `src/components/shadow-claw-bluesky-thread/` · `src/components/settings/shadow-claw-bluesky/` · `src/worker/tools/bluesky/` · `src/subsystems/tools/bluesky.ts`

For end-to-end site setup and usage examples, see the [Bluesky Integration Guide](../guides/bluesky-integration.md).

## Overview

The Bluesky (AT Protocol) subsystem gives static ShadowClaw sites sovereign domain identity, distribution, and discussion threads while keeping all server state on an external Personal Data Server (PDS) and public AppView.

It is **strictly opt-in and backward compatible**. When `bluesky` is omitted, `false`, or `{ enabled: false }` in `shadow-claw.config.json`:

- No `/.well-known/atproto-did` file is emitted (and any existing file is ignored).
- No `<link rel="me">` or `<link rel="site.standard.document">` tags are injected.
- No Bluesky origins are added to `connect-src` / CSP.
- `<shadow-claw-bluesky-thread>` is not auto-appended or loaded, and remains inert with zero network fetches if encountered (unless `force` is set).
- `DEFAULT_BUILTIN_PROFILE` is unchanged — Bluesky tools are opt-in.

## Build-Time Identity & Discovery

- **Config Normalization (`src/utils/bluesky-config.ts`)**: Shared browser/Node/Worker-safe helpers validate AT Protocol DIDs (`did:plc:` / `did:web:`), normalize handles and service URLs (`https:`, or `http:` for `localhost`/`127.0.0.1`), apply `BLUESKY_*` environment overrides, convert between AT URIs and `https://bsky.app` post URLs, and extract frontmatter post/document references (`blueskyUri`, `bluesky_uri`, `blueskyPost`, `bskyUri`, `bsky_uri`, `bluesky`, `siteStandardDocument`, `site_standard_document`, opt-out flags `bluesky: false` / `comments: false`).
- **Handle Verification (`src/cli/site-config/bluesky/emit-bluesky-artifacts.ts`)**: When `bluesky.enabled` and `emitAtprotoDid` are true:
  - Writes `<distPublicDir>/.well-known/atproto-did` from `BLUESKY_DID` or `bluesky.did` (throwing on malformed DIDs; skipped in `--single-file` builds).
  - If neither `bluesky.did` nor `BLUESKY_DID` is set, `readExistingAtprotoDid()` checks for a valid existing `<distPublicDir>/.well-known/atproto-did`, logs `Using existing .well-known/atproto-did (<did>)`, and propagates that DID into `#shadow-claw-site-config` via `resolvedBlueskyDid` in `src/cli/site-config/apply.ts`.
  - If no DID is available, logs a non-fatal skip notice.
- **Discovery Links & Auto-Append**:
  - `src/cli/site-config/apply.ts` injects `<link rel="me" href="..." />` into `index.html` when `emitProfileLink` is true (default) and embeds resolved public Bluesky config (never credentials) in `#shadow-claw-site-config`.
  - `src/cli/prerender/pretty-paths/prerender-pretty-paths.ts` injects `<link rel="site.standard.document" href="at://..." />` when frontmatter specifies a valid AT URI, and appends `<shadow-claw-bluesky-thread uri="...">` when `comments.enabled` and `comments.autoAppend` are true.
- **CSP Opt-In (`src/security/custom-element-security.ts`)**: `configureCustomElementSecurity()` appends `appViewUrl`, `comments.appViewUrl`, and `pdsUrl` origins to `connect-src` only when `isBlueskySiteEnabled(config)` is true.

## Persistence & Security

- **Plugin Catalog & Shared Storage (`src/subsystems/bluesky/catalog.ts`, `connections.ts`)**: Registers the `atproto` plugin manifest (`authTypes: ["basic_userpass"]`) and stores records in `CONFIG_KEYS.INTEGRATION_CONNECTIONS` alongside email (`imap`) connections. Both `bluesky/connections.ts` and `email/connections.ts` preserve all records belonging to other plugins when saving, preventing cross-plugin clobbering.
- **Encrypted Credentials & Backup**: App passwords are encrypted via AES-256-GCM (`encryptValue` / `decryptValue`) under `credentialRef.encryptedSecret`. Existing Settings Backup & Restore handling for `INTEGRATION_CONNECTIONS` strips/re-encrypts secrets automatically.
- **Dual-Runtime Auth Resolution (`src/worker/tools/bluesky/utils/resolve-bluesky-auth.ts`)**: Resolves credentials in order: (1) explicit tool input (`handle`/`identifier` + `app_password`/`password`), (2) stored `atproto` connection in IndexedDB (decrypted), (3) Node/CLI environment variables (`BLUESKY_*` / `BSKY_*`).
- **Secret Hygiene & Prompt Injection Defense**: `src/subsystems/bluesky/client.ts` redacts passwords and JWTs from all error messages and never returns them in tool outputs. External post/reply/feed/profile/notification results returned to the LLM are wrapped with `wrapUntrustedContent()`.

## UI Components & Lazy Loading

- **`<shadow-claw-bluesky-thread>` (`src/components/shadow-claw-bluesky-thread/`)**: Fetches public `app.bsky.feed.getPostThread` replies from the AppView with zero authentication, renders safely with DOM APIs (`textContent` only, `https:`-only `loading="lazy"` avatars), supports `uri`, `app-view`, `max-depth`, `max-replies`, `heading`, `sort` (`oldest` | `newest` | `likes`), and `force`, and stays inert when `#shadow-claw-site-config` disables Bluesky. Lazy-loaded via `load-component.ts` (`"bluesky-thread"`), `shadow-claw-pages.ts`, `iframe-importmap.ts`, and `build-html-page-srcdoc.ts`.
- **`<shadow-claw-bluesky>` (`src/components/settings/shadow-claw-bluesky/`)**: Mounted under **Settings → Integrations → Bluesky (AT Protocol)** in `shadow-claw-settings`. Displays read-only site identity status, manages encrypted AT Protocol accounts (add/edit/enable/disable/delete), and provides **Test Connection** against `com.atproto.server.createSession` (auto-filling the resolved DID).

## XRPC Client & Agent Tool Surface

`src/subsystems/bluesky/client.ts` implements a dependency-free `fetch` XRPC client with UTF-8 byte-offset link facet detection (`detectLinkFacets`), `createSession`, `resolveHandle`, `getProfile`, `getPostThread`, `getAuthorFeed`, `createRecord` (`app.bsky.feed.post`), `createRecord`/`putRecord` (`site.standard.document`), `deleteRecord`, and `listNotifications`.

Three opt-in headless-safe tools are registered in `src/subsystems/tools/bluesky.ts` and `src/worker/utils/execute-tool.ts`:

- `manage_bluesky` — Account management and full XRPC action surface (`status`, `list_plugins`, `list_connections`, `connect`, `configure`, `enable`, `disable`, `delete`, `test`, `create_post`, `delete_post`, `publish_document`, `get_thread`, `get_feed`, `get_profile`, `list_notifications`).
- `bluesky_create_post` — Shorthand for creating a post with automatic UTF-8 byte-offset link facets.
- `bluesky_get_thread` — Shorthand for public, unauthenticated thread retrieval from the AppView.
