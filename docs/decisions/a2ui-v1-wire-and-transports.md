# ADR: A2UI v1.0 Wire Compliance, Native Renderers, and Cross-Platform Transports

## Status

Accepted

## Context

ShadowClaw's original A2UI implementation used custom `version: "v1.0"` flat `{ type: "..." }` envelopes, pre-v1.0 `{ path }` / `{ call }` bindings, browser-only coupling in `render_component`, and WebRTC-only peer transport. The A2UI v1.0 specification standardizes `agent_to_renderer` / `renderer_to_agent` wire envelopes (`version: "1.0"`), `@`-prefixed bindings and metadata (`@path`, `@call`, `@accessibility`, `@checks`, `@catalogId`), bidirectional function RPC (`callRendererFunction` / `callAgentFunction`), `ValidationResult` objects, `sendDataModel` metadata gating, and official JSON Schema 2020-12 definitions.

At the same time, ShadowClaw needed full CLI ↔ Browser A2UI workflows (`shadow-claw a2ui`, `shadow-claw agent --a2ui`), A2A HTTP (`--a2a`), Stateless MCP (`org.a2ui/ui`), and AG-UI interoperability without adding heavy framework dependencies or breaking existing persisted chats and LLM tool prompts.

## Decisions

1. **Indefinite Legacy Read Compatibility + Canonical v1.0 Egress:**
   - Keep decoding legacy flat `{ type: "..." }` envelopes, v0.9/v0.9.1 payloads, and `{ kind: "a2ui" }` / `"a2ui-action"` parts indefinitely at ingress so historical IndexedDB conversations and older peers continue to render seamlessly.
   - Always emit canonical A2UI v1.0 envelopes (`version: "1.0"`) on all outbound channels, actions, errors, and RPC responses.

2. **Trusted Boundary Normalization Only:**
   - Upgrade legacy `{ path }`, `{ $dataModel }`, `{ call }`, and unprefixed component keys (`accessibility`, `checks`, `catalogId`) solely inside `binding-normalizer.ts` when invoked by `codec.ts` or `render_component` tool input.
   - Preserve structural `path` properties that are not dynamic bindings (specifically `ChildList` templates `{ path, componentId }` and `FunctionCall.catalogId`).

3. **Zero-Dependency In-House Renderers (No React/Ink, No `@a2ui/web_core`):**
   - Keep ShadowClaw's lightweight native Web Components (`<shadow-claw-a2ui>`) for browser/Electron rather than adding `@a2ui/web_core` / `@a2ui/lit`.
   - Share a single DOM-free `A2UIMessageProcessor` (`src/ui/a2ui/protocol/message-processor.ts`) between `<shadow-claw-a2ui>` and an in-house zero-dependency `A2UITtyRenderer` (`src/cli/commands/a2ui-tty-renderer.ts`) using Node built-ins (`NO_COLOR` graceful degradation, no Ink/React).

4. **Dual HTTP Transports (Control Plane SSE/WS + A2A HTTP):**
   - **Control Plane (`src/server/control-plane.ts`):** Add `"render-a2ui"` command dispatch, `GET /api/control/a2ui/events` SSE stream, and `"a2ui:event"` browser uplink so CLI tools drive connected browser sessions directly over HTTP or WebRTC.
   - **A2A HTTP (`src/server/a2a/`):** Advertise `https://a2ui.org/a2a-extension/a2ui/v1.0`, honor `X-A2A-Extensions`, and exchange `application/a2ui+json` `DataPart`s in `SendMessage` and task streams.

5. **MCP & AG-UI Coverage + ShadowClaw Extension Catalog:**
   - Expose `org.a2ui/ui` capability, `a2ui://` resources, and `a2ui_action` / `a2ui_error` tools in `McpServer`, and extract A2UI resources in `remote-mcp-client.ts`.
   - Map internal `"a2ui-surface"` events to AG-UI `ACTIVITY_SNAPSHOT` (`activityType: "a2ui-surface"`) in `AGUIAdapter`.
   - Introduce `https://xt-ml.github.io/shadow-claw/a2ui/v1_0/catalog.json` (`CodeBlock`, `FileLink`, `DataTable`, `Badge`) composable on Basic surfaces via per-component `@catalogId`.

## Consequences

- **Positive:** Strict compliance verified against vendored A2UI v1.0 JSON schemas; zero new UI runtime frameworks; uniform parity across Browser, CLI TTY, Control Plane HTTP, WebRTC, A2A HTTP, MCP, and AG-UI; safe headroom for models trained on v0.9 syntax.
- **Trade-offs:** Maintaining our own Basic + ShadowClaw renderers and in-house TTY renderer requires keeping conformance evals (`src/ui/a2ui/evals/a2ui-conformance.test.ts`) updated alongside upstream A2UI spec revisions via `bin/sync-a2ui-spec.mjs`.
