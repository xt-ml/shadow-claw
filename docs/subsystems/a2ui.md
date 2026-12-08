# A2UI Interactive Surfaces (v1.0)

ShadowClaw implements **A2UI v1.0** (`version: "1.0"`), the declarative protocol for agents to construct and update interactive UI surfaces across conversations, browsers, CLI terminals, and peer transports.

## Overview

- **Canonical Wire Protocol (v1.0):**
  - Agent → Renderer messages: `createSurface`, `updateComponents`, `updateDataModel`, `deleteSurface`, `callRendererFunction`, `agentFunctionResponse`
  - Renderer → Agent messages: `action`, `callAgentFunction`, `rendererFunctionResponse`, `error`
  - Reserved `@`-prefixed keys: `@path` (dynamic pointer binding), `@call` (function invocation), `@catalogId` (per-component catalog mixing), `@accessibility` (ARIA attributes), `@checks` (validation rules returning `ValidationResult`), `@metadata`.
- **Dual-Purpose Boundary Compatibility:**
  - `decodeAgentToRendererMessage()` and `decodeRendererToAgentMessage()` (`src/ui/a2ui/protocol/codec.ts`) read canonical v1.0, v0.9/v0.9.1, and legacy flat `{ type: "..." }` envelopes indefinitely (preserving persisted chats) and always normalize to canonical v1.0.
  - `binding-normalizer.ts` upgrades legacy `{ path }`, `{ $dataModel }`, and `{ call }` only at trusted ingress boundaries while preserving structural `ChildList.path` (`{ path, componentId }`) and `FunctionCall.catalogId`.
- **DOM-Free Engine:** `A2UIMessageProcessor` (`src/ui/a2ui/protocol/message-processor.ts`) runs identically in Browser Web Workers, Web Components, Node CLI / TTY renderer, and headless servers with zero DOM dependencies.
- **Mobile-First Web Component Renderer:** `<shadow-claw-a2ui>` (`src/components/shadow-claw-a2ui/`) renders all 18 Basic catalog components plus the 4 ShadowClaw extension catalog components (`CodeBlock`, `FileLink`, `DataTable`, `Badge`) with `@container` responsiveness, safe-area modal insets, and `@media (pointer: coarse)` 44×44 px touch targets.
- **Zero-Dep CLI & TTY Renderer:** `A2UITtyRenderer` (`src/cli/commands/a2ui-tty-renderer.ts`) renders A2UI surfaces in any terminal without React or Ink, and `shadow-claw a2ui` (`validate | send | render`) plus `shadow-claw agent --a2ui <tty|http|webrtc>` connect headless agents to browsers or terminals.

## Architecture

```
Agent Tool (render_component / call_renderer_function)
    → Vendored JSON Schema 2020-12 check (src/ui/a2ui/utils/validate-a2ui-message.ts)
    → Canonical v1.0 Message(s)
    ↓
Transports:
  ├─ Local Chat EventBus ("a2ui-surface") → <shadow-claw-a2ui> & AGUIAdapter (ACTIVITY_SNAPSHOT)
  ├─ Control Plane HTTP/SSE/WS (render-a2ui command + GET /api/control/a2ui/events SSE)
  ├─ WebRTC DataChannel (PeerJS A2A DataPart application/a2ui+json)
  ├─ A2A HTTP Server/Client (X-A2A-Extensions + application/a2ui+json DataPart)
  ├─ Stateless MCP / Remote MCP (org.a2ui/ui, a2ui:// resources, a2ui_action / a2ui_error)
  └─ Headless CLI Sink (A2UITtyRenderer or CliControlClient via --a2ui tty|http|webrtc)
    ↓
A2UIMessageProcessor (surface state, dataModel, @checks, sendDataModel gating)
    ↓
<shadow-claw-a2ui> / A2UITtyRenderer
    ↓
User action / rendererFunctionResponse / callAgentFunction / error
```

## Module Layout

### Protocol Core, Schemas & Evals (`src/ui/a2ui/`)

- `spec/v1_0/*.json` & `spec/v1_0/index.ts` — Official A2UI v1.0 JSON schemas & Basic catalog schema (synced via `bin/sync-a2ui-spec.mjs`, imported with `with { type: "json" }`).
- `spec/shadowclaw/catalog.json` & `spec/shadowclaw/index.ts` — ShadowClaw extension catalog (`CodeBlock`, `FileLink`, `DataTable`, `Badge`).
- `protocol/types.ts` — DOM-free canonical v1.0 types, MIME type (`application/a2ui+json`), extension URIs, and catalog IDs.
- `protocol/codec.ts` — Dual-purpose v1.0 / v0.9 / legacy decoder + canonical encoder, surface ID helpers, `getDefaultRendererCapabilities()`.
- `protocol/binding-normalizer.ts` — Safe boundary normalizer (`{ path }` → `{ "@path" }`, `{ call }` → `{ "@call" }`, `Text.variant: "h1".."h5"` → Markdown headings).
- `protocol/message-processor.ts` — Stateful DOM-free `A2UIMessageProcessor` (`processMessage`, `processMessages`, `updateDataModelLocal`, `getRendererDataModel`, `callRendererFunction`, `buildActionMessage`).
- `utils/` — `validate-a2ui-message.ts` (`@cfworker/json-schema`), `apply-data-model-update.ts` (`value: null` deletes keys), `evaluate-check-rule.ts`, `format-a2ui-action-prompt.ts`, `format-catalog-reference.ts`, `resolve-dynamic-{string,number,boolean}.ts`, `resolve-json-pointer.ts` (`resolveScopedPointer`), `normalise-components-to-map.ts`, `resolve-child-ids.ts`.
- `registries/` — `catalog-registry.ts`, `component-registry.ts` (catalog-scoped + `strictCatalog`), `function-registry.ts` (`allowedCallers`, `requiresUserActivation`), `basic-functions.ts`.
- `evals/a2ui-conformance.test.ts` — Deterministic conformance & CLI/Browser parity eval suite.

### Renderers (`src/components/shadow-claw-a2ui/`)

- `shadow-claw-a2ui.ts`, `.html`, `.css`, `.stories.ts`, `.test.ts`
- `catalog/basic/` — 18 Basic catalog component renderers + `shared.ts`.
- `catalog/shadowclaw/` — `code-block.ts`, `file-link.ts`, `data-table.ts`, `badge.ts` (+ co-located tests).

### CLI & Headless Integration (`src/cli/`, `src/config/headless.ts`)

- `src/config/headless.ts` — Single source of truth for `BROWSER_ONLY_TOOLS`, `A2UI_TOOLS`, and `setHeadlessA2UISink` / `getHeadlessA2UISink` / `hasHeadlessA2UISink`.
- `src/cli/commands/a2ui-tty-renderer.ts` — Zero-dependency interactive & non-interactive TTY renderer supporting all 18 Basic components, `NO_COLOR`, and narrow-terminal wrapping.
- `src/cli/commands/a2ui.ts` — `shadow-claw a2ui validate|send|render` CLI commands.
- `src/cli/commands/agent.ts` — `shadow-claw agent run --a2ui <tty|http|webrtc>` attaches the corresponding `HeadlessA2UISink`.

## Catalogs

1. **Basic Catalog** (`https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json`):
   `Text`, `Button`, `TextField`, `Row`, `Column`, `Image`, `Icon`, `Video`, `AudioPlayer`, `List`, `Card`, `Tabs`, `Modal`, `Divider`, `CheckBox`, `ChoicePicker`, `Slider`, `DateTimeInput`.
2. **ShadowClaw Extension Catalog** (`https://xt-ml.github.io/shadow-claw/a2ui/v1_0/catalog.json`):
   `CodeBlock`, `FileLink`, `DataTable`, `Badge` (mixed onto any surface via `"@catalogId"`).

## Agent Tools & Verification Loop

- `list_components` dynamically generates component/function guidance from the vendored `basic_catalog.json` via `formatCatalogReference()`.
- `render_component` accepts either structured `action` + `surfaceId` (`updateDataModel` with `value: any` / `null` delete) or batched v1.0 `messages`, validates against the vendored JSON schemas, and returns `VALIDATION_FAILED` diagnostics so LLMs can self-correct.
- `call_renderer_function` invokes client-side functions (with `functionCallId` correlation and `allowedCallers` safety enforcement).
