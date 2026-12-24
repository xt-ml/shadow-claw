# Bluesky (AT Protocol) Integration

> For subsystem internals and security invariants, see [Bluesky (AT Protocol) Subsystem](../subsystems/bluesky.md).

ShadowClaw includes an **opt-in**, static-first Bluesky (AT Protocol) integration. Sites that omit `bluesky` or set `"enabled": false` in `shadow-claw.config.json` are completely unaffected: no `/.well-known/atproto-did` file is emitted, no `<link rel="me">` or `<link rel="site.standard.document">` tags are injected, no Bluesky origins are added to `connect-src`, and the thread component stays inert.

## 1. Opt-In Configuration (`shadow-claw.config.json`)

Add a `bluesky` section to your site's `shadow-claw.config.json` and include your AppView origin in `security.connectSrc` if you restrict CSP:

```json
{
  "bluesky": {
    "enabled": true,
    "handle": "infinitym.ca",
    "did": "",
    "pdsUrl": "https://bsky.social",
    "appViewUrl": "https://public.api.bsky.app",
    "emitAtprotoDid": true,
    "emitProfileLink": true,
    "comments": {
      "enabled": true,
      "autoAppend": true,
      "heading": "Discussion on Bluesky",
      "maxDepth": 4,
      "maxReplies": 50,
      "sort": "oldest"
    }
  },
  "security": {
    "connectSrc": ["'self'", "blob:", "data:", "https://public.api.bsky.app"]
  }
}
```

### Fields

- `enabled` (boolean): Must be `true` to enable any build-time or runtime Bluesky behavior.
- `handle` (string): Custom domain handle or `*.bsky.social` handle (leading `@` is stripped).
- `did` (string): AT Protocol DID (`did:plc:...` or `did:web:...`). May be left empty and supplied at build time via `BLUESKY_DID`.
- `pdsUrl` (string): PDS base URL (default: `https://bsky.social`).
- `appViewUrl` (string): Public AppView base URL for unauthenticated reads (default: `https://public.api.bsky.app`).
- `profileUrl` (string): Optional explicit profile URL for `<link rel="me">` (defaults to `https://bsky.app/profile/<handle-or-did>`).
- `emitAtprotoDid` (boolean): Emits `dist/public/.well-known/atproto-did` when a valid DID is configured (default: `true`).
- `emitProfileLink` (boolean): Injects `<link rel="me" href="..." />` into `index.html` (default: `true`).
- `comments` (boolean | object): Enables the lazy-loaded `<shadow-claw-bluesky-thread>` component. Set `autoAppend: true` to automatically append comment threads to posts that declare a Bluesky URI/URL in frontmatter.

## 2. Environment Variables

| Variable                                     | Purpose                                                                                         |
| :------------------------------------------- | :---------------------------------------------------------------------------------------------- |
| `BLUESKY_DID` / `BSKY_DID`                   | Build-time override for `bluesky.did` (emits `/.well-known/atproto-did`) and tool auth fallback |
| `BLUESKY_HANDLE` / `BSKY_HANDLE`             | Build-time handle override and headless agent credential fallback                               |
| `BLUESKY_APP_PASSWORD` / `BSKY_APP_PASSWORD` | Headless CLI / CI app password fallback (never commit this value)                               |
| `BLUESKY_PDS_URL` / `BSKY_PDS_URL`           | Optional PDS URL override                                                                       |
| `BLUESKY_APPVIEW_URL` / `BSKY_APPVIEW_URL`   | Optional AppView URL override                                                                   |

## 3. Static Handle Verification (`/.well-known/atproto-did`)

When `bluesky.enabled` and `emitAtprotoDid` are `true`:

- If `did` / `BLUESKY_DID` is empty, ShadowClaw checks for a valid existing `dist/public/.well-known/atproto-did` file (for example copied from the site's `.well-known/` directory). If found, it logs `Using existing .well-known/atproto-did (<did>)` and populates `bluesky.did` in `#shadow-claw-site-config`. Otherwise, it logs a notice and skips emitting the file cleanly.
- If `did` / `BLUESKY_DID` is malformed, the build throws an error.
- If valid, ShadowClaw writes `dist/public/.well-known/atproto-did` containing the trimmed DID as plain text.

### Hosting MIME Type

- **GitHub Pages** serves extensionless files as `application/octet-stream` or `text/plain` depending on content. Test `curl -i https://<your-domain>/.well-known/atproto-did` after deploying.
- **Apache** hosts should ensure `text/plain` via `.htaccess`:

```apache
<IfModule mod_headers.c>
    <Files "atproto-did">
        ForceType text/plain
        Header set Content-Type "text/plain; charset=utf-8"
        Header set Cache-Control "public, max-age=300, must-revalidate"
    </Files>
</IfModule>
```

## 4. Comment Threads (`<shadow-claw-bluesky-thread>`)

### Option A: Frontmatter (`autoAppend: true`)

Add any of the following frontmatter fields to a post:

```yaml
---
title: "My Post"
blueskyUri: "at://did:plc:.../app.bsky.feed.post/3abc"
# or: bluesky: "https://bsky.app/profile/infinitym.ca/post/3abc"
# optional Standard Site document link:
siteStandardDocument: "at://did:plc:.../site.standard.document/3doc"
---
```

To opt a single post out of auto-appended comments, set `bluesky: false` or `comments: false`.

### Option B: Explicit Tag

```html
<shadow-claw-bluesky-thread
  uri="at://did:plc:.../app.bsky.feed.post/3abc"
  heading="Comments on Bluesky"
  max-depth="4"
  max-replies="50"
  sort="oldest"
></shadow-claw-bluesky-thread>
```

The component renders replies using safe DOM APIs (`textContent`), accepts only `https:` avatar URLs, and remains completely inert with zero network fetches if `#shadow-claw-site-config` disables Bluesky (unless the `force` attribute is set).

## 5. Settings UI

Open **Settings → Integrations → Bluesky (AT Protocol)** to:

- Inspect your site-level Bluesky identity and `/.well-known/atproto-did` readiness.
- Add, edit, enable/disable, or delete AT Protocol accounts (app passwords are encrypted locally in IndexedDB under `INTEGRATION_CONNECTIONS`, alongside email connections without overwriting them).
- Click **Test Connection** to verify credentials via `com.atproto.server.createSession` and auto-fill the account DID.

## 6. Agent Worker Tools

Three opt-in tools are registered in `TOOL_DEFINITIONS` (not added to `DEFAULT_BUILTIN_PROFILE`):

- `manage_bluesky` — Full account & XRPC management (`status`, `list_plugins`, `list_connections`, `connect`, `configure`, `enable`, `disable`, `delete`, `test`, `create_post`, `delete_post`, `publish_document`, `get_thread`, `get_feed`, `get_profile`, `list_notifications`).
- `bluesky_create_post` — Shorthand for publishing a post (automatically attaches UTF-8 byte-offset link facets).
- `bluesky_get_thread` — Shorthand for public, unauthenticated thread retrieval from the AppView.

All three tools work in both the browser Web Worker and headless CLI (`npx shadow-claw agent`). External post/reply/notification content is wrapped with `wrapUntrustedContent`, and app passwords/JWTs are redacted from errors and never returned in tool output.
