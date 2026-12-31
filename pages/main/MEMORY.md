---
title: "Agent Memory"
created: "1970-01-01T00:00:00Z"
updated: "1970-01-01T00:00:00Z"
slug: "agent-memory"
---

## Memory

### Workspace Layout & Skills Conventions

- **Skills**: `.agents/skills/<skill-name>/SKILL.md` (canonical flat layout; legacy `.agents/skills/main/` supported for backward-compatible reads; bundled skills include `skill-creator`, `okf`, `okf-author`, and `webvm-alpine`)
- **Open Knowledge Format (OKF v0.3)**: `.agents/knowledge/` (default bundle path; workspace root is opt-in only when `index.md` declares `okf_version`). Zero-token slash command: `/okf init|add|list|read|validate|index`; CLI: `npx shadow-claw okf init|add|validate|index|list`. When present, read-only tools `okf_list` and `okf_read` are dynamically attached, and HTTP/CLI MCP servers expose bundles as `okf://` resources.
- **Declarative Tools**: `.agents/tools/<tool-name>.json` (canonical flat layout; legacy `.agents/tools/main/` supported for backward-compatible reads)
- **Skill Format**: Markdown file with YAML frontmatter AND a Markdown body (frontmatter is metadata only; always include a `# <Skill Title>` heading and human-readable description in the Markdown body so it renders in document previews):

  ```yaml
  ---
  name: <skill-name>
  description: <clear summary for model and slash command>
  user-invocable: true
  metadata:
    allowed-tools: <tool1> <tool2>
    execution:
      type: tools
      tools:
        - name: <tool1>
          input: { ... }
        - name: <tool2>
          input: { "$pipe": "prev" }
  ---
  # <Skill Title>

  <Overview and description of what the skill does, parameters, and usage instructions.>
  ```

- **Declarative Tool Format**: JSON with `"name"`, `"description"`, `"execution"` (e.g. `{ "type": "javascript", "code": "..." }`), `"input_schema"`, and optional `"output_schema"` (validated against tool execution results).
- **Open Agent Skills & Discovery**: Install community skills from [skills.sh](https://skills.sh) via `npx shadow-claw skills add <owner/repo>` (or `npx skills add`), search via `npx shadow-claw skills find <term>`, and publish RFC v0.2.0 discovery indexes via `npx shadow-claw skills:index` (`.well-known/agent-skills/index.json`). `shadow-claw build` also auto-emits domain-anchored `/.well-known/ard.json` ARD manifests and `<link rel="ard">` tags (configurable or opt-out via `ard` in `shadow-claw.config.json`).
- **A2UI v1.0 Surfaces**: Render interactive UI in Chat with `list_components`, `render_component` (`version: "1.0"`, `@path`, `@call`, `@accessibility`, `@checks`, `@catalogId`), and `call_renderer_function`; mix Basic catalog components with ShadowClaw extensions (`CodeBlock`, `FileLink`, `DataTable`, `Badge`).
- **WebVM Kiosk & Portable Recipes**: Declarative `webvm.mode: "kiosk"` site configs (`webvm.display.dragAndDrop`, `webvm.display.keyboard`, and configurable `kiosk.titlebar` controls) and `.well-known/recipes/*.recipe.json` files (`.well-known/schemas/webvm-recipe.v1.schema.json`) support two-phase `network.provision` → `network.runtime`, custom/tagged Alpine `repositories` + pre-`apk` `/etc/apk/keys/*` keys, XDND v5 host-to-X11 drag-and-drop / guest staging, Unicode/IME + 5-layer built-in OSK keyboard input (overridable in Settings → WebVM), optional feature-detected Unkernel WebUSB/Web Bluetooth/Web Serial passthrough (`webvm.{usb,bluetooth,serial}`, zero boot prompts, hidden on `v86`/Firefox/Safari), and `npx shadow-claw recipe validate|export|import`.
- **Bluesky (AT Protocol, Opt-In)**: Set `bluesky.enabled: true` in `shadow-claw.config.json` to emit `/.well-known/atproto-did` (from `bluesky.did`, `BLUESKY_DID`, or an existing valid `.well-known/atproto-did`), `rel="me"` / `site.standard.document` links, and `<shadow-claw-bluesky-thread>` comment embeds (`blueskyUri` frontmatter). Encrypted accounts are managed in **Settings → Integrations → Bluesky**, and opt-in headless-safe tools (`manage_bluesky`, `bluesky_create_post`, `bluesky_get_thread`) are excluded from `DEFAULT_BUILTIN_PROFILE`.
- **Peer-to-Peer (`peer:` / `room:`)**: Share compact `?join=` invite bundles (with 256-bit PQ-safe secrets, backwards-compatible with `?peer=` / `?room=`), serverless QR SDP pairing (`<shadow-claw-qr-scanner>`, multi-frame `SCQR1:`, `SC-SDP-INVITE:` markers), gossip `mesh/signal-relay` handshakes, mutual-acceptance invite tokens for locked hosts, crypto-agile identity fingerprints (`ecdsa-p384` / `ed25519` + hybrid PQ interface), custom ICE/STUN/TURN servers in **Settings → PeerJS**, opt-in multi-rendezvous WebTorrent/Nostr `wss://` fallback (`MultiRendezvousCoordinator`, `GossipContentResolver`, `docs/guides/local-p2p.md`), opt-in `--mdns` LAN discovery, optional Node-only `--dht` (`js-libp2p`) and `--holepunch` (`hyperswarm`) plugins with `/pkg-cache/*` SHA-256 mirror, pure-SVG `<shadow-claw-swarm-topology>` inspector, voice/video/screenshare calls (`PeerMediaManager`, `call/*`/`room/call-*` consent-before-answer signaling, `AudioHost` `"call"` bus, floating `<shadow-claw-call-stage>`, no silent mic/cam/screen capture, persistent "Agent in call" badge, and tools `get_call_status`, `propose_call`, `share_call_invite`, `end_call`), shared synced folders (`FolderSyncManager`, `folder/*` protocol, connect/disconnect lifecycle, 3-way SHA-256 delta sync, interactive `Chat` share cards, `Files` Shared Folders panel with Connect/Disconnect, Sync Now, Share Link, and Peers & Conflicts, and 7 agent tools: `create_shared_folder`, `share_folder_link`, `connect_shared_folder`, `disconnect_shared_folder`, `list_shared_folders`, `sync_shared_folder`, `resolve_shared_folder_conflict`), and CLI parity via `npx shadow-claw join <url> [--accept-server]` and `npx shadow-claw doctor [--skip-network] [--json]`.
- **Authoring**: Use `create_directory` before writing new directories, then `write_file`.
