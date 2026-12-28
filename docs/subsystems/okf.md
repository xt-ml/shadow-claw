# Open Knowledge Format (OKF v0.3)

> Progressive-disclosure, Git-native knowledge bundles with provenance, freshness, and link validation.

## Layout & Opt-In Discovery

- **Default bundle path:** `.agents/knowledge/` (discovered automatically as bundle `default`).
- **Strictly opt-in workspace root bundle:** The workspace root (e.g. `pages/main/`) is only treated as an OKF bundle (`id: "workspace"`) when its root `index.md` explicitly declares `okf_version` in YAML frontmatter. Existing non-OKF Markdown pages are unaffected.
- **Reserved non-concept files:** `index.md` (catalog; root `index.md` may declare `okf_version`, `title`, `description`, `license`) and `log.md` (newest-first ISO-dated changelog).
- **Hidden entries:** Dot-prefixed files/directories _inside_ a bundle root are skipped.
- **Non-concept Markdown:** Markdown files without YAML frontmatter (such as `README.md` or `AGENTS.md`) and `SKILL.md` files without `type` are safely ignored.

## Concept Frontmatter

Every non-reserved concept file requires a non-empty `type` string and preserves all unknown/custom keys per OKF v0.3 conformance. Common optional fields include `title`, `description`, `resource`, `tags`, `status`, `stale_after` (RFC 3339 with explicit UTC offset), `generated`, `verified`, and `sources`.

## Agent Runtime Integration

- When at least one OKF bundle is discovered in the workspace, ShadowClaw dynamically attaches two read-only, headless-safe tools:
  - `okf_list`: filter concepts by `bundle`, `type`, `tag`, `status`, `query`, or `stale_only`.
  - `okf_read`: load a concept by ID (plus reserved `index.md` / `log.md`) with staleness warnings, provenance metadata, and inbound/outbound links.
- System prompts receive a compact `## Available Knowledge Bundles (OKF)` summary via `formatOkfPromptSection()` rather than inlining full concept bodies.
- `okf_list`, `okf_read` (when at least one OKF bundle exists), and `activate_skill` (when skills exist) are auto-injected into `activeTools` at invocation time rather than listed in static `TOOL_DEFINITIONS`, so they **do not appear in or require enabling in Tool Configuration**; workspaces without OKF bundles incur zero prompt/tool overhead.

## MCP Resources (`okf://`)

Both the Express HTTP MCP server (`POST /mcp`) and the headless CLI MCP server (`shadow-claw mcp`) expose workspace OKF bundles dynamically via `resources/list` and `resources/read` (`mimeType: "text/markdown"`):

- **URI format:**
  - `okf://<bundleId>/<conceptId>` (percent-encoded per path segment; e.g. `okf://default/overview`, `okf://default/metrics/gross%20margin`)
  - Reserved files: `okf://<bundleId>/index.md`, `okf://<bundleId>/log.md`
- **Metadata:** Descriptors include formatted status/type/staleness badges in `description` and structured `_meta["org.okf/concept"]` (or `_meta["org.okf/bundle"]` for `index.md`).
- **Live reads & containment:** `resources/read` reads raw Markdown + YAML frontmatter directly from disk (no stale cache), rejects traversal segments (literal `..` or `%2e%2e`), and verifies every resolved path remains strictly inside its bundle root.
- **Discovery:** `GET /.well-known/mcp/servers.json` and `server/discover` both advertise the `resources` capability.

## Zero-Token `/okf` Slash Command & OPFS Tools

Like `/pwgen`, the bundled `.agents/skills/okf/SKILL.md` skill sets `disable-model-invocation: true` and `metadata.execution: { type: "tools", tools: [{ name: "okf" }] }` so slash commands run directly in the worker with **0 LLM tokens**:

```text
/okf init [--title "..."] [--description "..."] [--force]
/okf add <id> [--type <type>] [--title "..."] [--tags a,b] [--status <draft|stable|deprecated>] [--body "..."] [--force]
/okf list [query] [--type <type>] [--tag <tag>] [--status <status>] [--stale] [--limit <n>]
/okf read <id> [--bundle <id>]
/okf validate [--strict]
/okf index [--title "..."] [--description "..."]
```

- Multiline `/okf add <id> ...` messages automatically use trailing lines as the concept Markdown body and update `log.md` and `index.md`.
- Individual worker tools (`okf`, `okf_init`, `okf_add`, `okf_list`, `okf_read`, `okf_validate`, `okf_index`) are registered in `TOOL_HANDLERS` and kept out of static `TOOL_DEFINITIONS`.
- Running `/okf ...` dispatches `execute-skill-tools` → `executeToolChain` directly without checking Tool Configuration's `enabledTools` allowlist, so all `/okf` subcommands work immediately even with zero tools enabled in Tool Configuration.

## CLI (`shadow-claw okf`)

```bash
npx shadow-claw okf init [dir]             # Scaffold index.md, log.md, and starter overview.md
npx shadow-claw okf add <id> [--dir <dir>] # Add a concept and update log.md + index.md
npx shadow-claw okf validate [dir]         # Check frontmatter, timestamps, staleness, and relative links
npx shadow-claw okf index [dir]            # Regenerate index.md grouped by concept type
npx shadow-claw okf list [dir]             # List/filter concepts (--type, --tag, --status, --stale, --json)
```

## Site Config, Static Publishing & Discovery

OKF publishing and ARD advertising are opt-in via `shadow-claw.config.json`:

```json
{
  "okf": {
    "enabled": true,
    "bundles": [{ "id": "default", "path": ".agents/knowledge" }],
    "publish": true,
    "seedWorkspace": true,
    "ardEntry": true
  }
}
```

- **Static publishing:** `shadow-claw build` copies `.agents/knowledge/` (skipping hidden dot-entries inside the bundle root) to `dist/public/.agents/knowledge/` unless `okf: false` or `okf.publish: false`.
- **Manifest & OPFS seeding:** `prerenderDsdShell()` populates `manifest.knowledge` in `static-main-manifest.json` (preserved by `prerenderPrettyPaths()`), and `seedStaticMainSite()` seeds entries into `.agents/knowledge/<displayPath>` for `DEFAULT_GROUP_ID` without overwriting existing OPFS files.
- **Single-file builds (`--single-file`):** `embedSingleFileBundle()` inlines `.agents/knowledge/` files as `<script type="text/markdown" data-shadow-claw-knowledge="...">` tags discovered by `getStaticMainManifest()`.
- **ARD manifest discovery:** When `okf` is enabled and `ardEntry !== false`, `applySiteConfig()` appends a `urn:air:<hostname>:okf:<slug>` (`type: "text/markdown"`) entry pointing at the bundle's `index.md` to `.well-known/ard.json`.
- **Pages UI badges:** `<shadow-claw-pages>` renders accessible, Trusted-Types-safe `.okf-badges` pills (version, `type`, `status`, `Verified (N)`, `Sources (N)`, and `Stale` / `Fresh until`) for Markdown pages whose frontmatter contains `type` or `okf_version`.

## Bundled Skills: `/okf` vs. `/okf-author`

| Aspect                 | `/okf` (`.agents/skills/okf/SKILL.md`)                                                                                          | `/okf-author` (`.agents/skills/okf-author/SKILL.md`)                                                                                                                                                                                                            |
| :--------------------- | :------------------------------------------------------------------------------------------------------------------------------ | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Execution**          | Deterministic tool dispatch (`metadata.execution.type: "tools"` → `okf`) — **0 LLM tokens**                                     | LLM-guided prompt skill using workspace tools (uses LLM tokens)                                                                                                                                                                                                 |
| **Invocability**       | Human-only (`disable-model-invocation: true`, hidden from model discovery)                                                      | User- and model-invocable                                                                                                                                                                                                                                       |
| **Scope**              | Mechanical single-shot commands: `init`, `add`, `list`, `read`, `validate`, `index` (you pass flags and Markdown body verbatim) | Synthesizing concepts from workspace files, targeted `patch_file` edits, relative Markdown cross-linking, rich provenance (`generated`, `verified`, `sources`, custom frontmatter), reviewing/fixing stale entries, and authoring opt-in workspace-root bundles |
| **Tool Configuration** | None required (`enabledTools` is bypassed)                                                                                      | No `okf*` toggles required (`activate_skill`, `okf_list`, and `okf_read` auto-inject), **but** standard filesystem tools (`read_file`, `write_file`, `patch_file`, `create_directory`) must be enabled in Tool Configuration (or pinned on the conversation)    |

None of the `okf*` tools are included in `TOOL_DEFINITIONS` or need to be toggled on in Tool Configuration. Enable standard filesystem tools only when you want the LLM agent to create or edit concept files via `/okf-author`.

### Consumer-Site Inclusion Matrix

| Build Scenario                                                                                                | Published in `dist/public/.agents/skills/` & `.well-known/agent-skills/index.json` | Seeded into OPFS & available in Chat                                                                                                                                                                          |
| :------------------------------------------------------------------------------------------------------------ | :--------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Standalone `shadow-claw`**                                                                                  | **Yes**                                                                            | **Yes**                                                                                                                                                                                                       |
| **Consumer site with `.agents/skills/`** (e.g. `shadow-claw-daw`, `shadow-claw-draw`, `shadow-claw-template`) | **Yes**                                                                            | **Yes** — `generateSkillsIndex(contentRoot, { includeBundled: true })` materializes `okf` and `okf-author` into `contentRoot/.agents/skills/` before `prerenderDsdShell()` builds `static-main-manifest.json` |
| **Consumer site without `.agents/skills/`** (e.g. `karlherrick.com`, `xeyes`)                                 | **Yes**                                                                            | **No** — `contentRoot/.agents/skills/` sync is skipped, so `static-main-manifest.json` omits `skills` (still importable via the Skills Importer or CLI)                                                       |

**OKF knowledge bundles** (`.agents/knowledge/`) are governed separately by `shadow-claw.config.json` `"okf"` (`enabled`, `publish`, `seedWorkspace`), whereas **bundled OKF skills** (`/okf`, `/okf-author`) follow the skill-seeding rules above (see [Agent Skills — Static publishing](skills.md#static-publishing)).

### Consumer-Site Inclusion Matrix

| Build Scenario                                                                                                | Published in `dist/public/.agents/skills/` & `.well-known/agent-skills/index.json` | Seeded into OPFS & available in Chat                                                                                                                                                                          |
| :------------------------------------------------------------------------------------------------------------ | :--------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Standalone `shadow-claw`**                                                                                  | **Yes**                                                                            | **Yes**                                                                                                                                                                                                       |
| **Consumer site with `.agents/skills/`** (e.g. `shadow-claw-daw`, `shadow-claw-draw`, `shadow-claw-template`) | **Yes**                                                                            | **Yes** — `generateSkillsIndex(contentRoot, { includeBundled: true })` materializes `okf` and `okf-author` into `contentRoot/.agents/skills/` before `prerenderDsdShell()` builds `static-main-manifest.json` |
| **Consumer site without `.agents/skills/`** (e.g. `karlherrick.com`, `xeyes`)                                 | **Yes**                                                                            | **No** — `contentRoot/.agents/skills/` sync is skipped, so `static-main-manifest.json` omits `skills` (still importable via the Skills Importer or CLI)                                                       |

**OKF knowledge bundles** (`.agents/knowledge/`) are governed separately by `shadow-claw.config.json` `"okf"` (`enabled`, `publish`, `seedWorkspace`), whereas **bundled OKF skills** (`/okf`, `/okf-author`) follow the skill-seeding rules above (see [Agent Skills — Static publishing](skills.md#static-publishing)).

## Source Locations

- `src/subsystems/okf/types.ts` — DOM-free OKF v0.3 types
- `src/subsystems/okf/parse-okf.ts` — parser, link resolver, validator, and `index.md` generator
- `src/subsystems/okf/discover-okf.ts` — OPFS / Node FS handle bundle discovery and concept loader
- `src/subsystems/okf/tools.ts` — `okf`, `okf_init`, `okf_add`, `okf_list`, `okf_read`, `okf_validate`, and `okf_index` tool definitions
- `src/subsystems/okf/execute-okf-tools.ts` — zero-token `okf` dispatcher and OKF tool executors (`init`, `add`, `list`, `read`, `validate`, `index`)
- `src/server/mcp/okf-resources.ts` — `okf://` MCP `McpResourceProvider` implementation
- `src/utils/okf-config.ts` — `shadow-claw.config.json` `okf` config normalizer
- `src/components/shadow-claw-pages/utils/render-okf-badges.ts` — Trusted-Types-safe OKF trust & freshness badge renderer
- `src/cli/commands/okf.ts` — `shadow-claw okf` CLI implementation
