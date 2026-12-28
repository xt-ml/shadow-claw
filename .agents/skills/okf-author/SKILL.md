---
name: okf-author
description: "Author, maintain, link, and validate Open Knowledge Format (OKF v0.3) knowledge bundles under .agents/knowledge/."
user-invocable: true
metadata:
  allowed-tools: read_file write_file patch_file create_directory okf_list okf_read
---

# ShadowClaw OKF Author

Use this skill when creating, editing, reviewing, or validating Open Knowledge Format (OKF v0.3) knowledge bundles in a ShadowClaw workspace.

## Layout Conventions

- **Default bundle directory**: `.agents/knowledge/`
- **Opt-in workspace root bundle**: Only treated as an OKF bundle when the root `index.md` explicitly declares `okf_version` (e.g. `okf_version: "0.3"`). Non-OKF Markdown pages remain untouched.
- **Reserved files (never parsed as concepts)**:
  - `index.md` — Progressive-disclosure catalog of the bundle. The bundle-root `index.md` may declare `okf_version`, `title`, `description`, and `license`.
  - `log.md` — Human- and agent-readable changelog ordered newest-first under ISO date headings (`## YYYY-MM-DD`).
- **Hidden entries**: Dot-files and dot-directories _inside_ a bundle root are ignored.

## Concept Format

Every non-reserved `.md` file with YAML frontmatter is a concept. Its concept ID is its bundle-relative path without `.md`.

- **Required field**: `type` (any non-empty string, e.g. `concept`, `guide`, `decision`, `Metric`, `Playbook`).
- **Common optional fields**:
  - `title` — Human-readable title
  - `description` — Concise one-sentence summary
  - `resource` — URI of the described asset (API, table, repo, dashboard)
  - `tags` — Array of keywords
  - `status` — Lifecycle state (`draft`, `stable`, `deprecated`)
  - `stale_after` — Absolute RFC 3339 timestamp with explicit UTC offset (e.g. `"2027-06-01T00:00:00Z"`)
  - `generated` — `{ by, at }` authorship metadata
  - `verified` — Array of `{ by, at }` verification entries
  - `sources` — Array of `{ resource, id, title, last_modified }` provenance citations
- Custom/unknown frontmatter keys are allowed and preserved by conforming consumers.

## Workflow

1. Inspect existing concepts with `okf_list` and `okf_read` (or read `.agents/knowledge/index.md`) before adding or editing concepts.
2. Create or update concept files using `create_directory`, `write_file`, or `patch_file`.
3. Use standard relative Markdown links between concepts (e.g. `[Overview](../overview.md)`). Never use `..` to escape the bundle root.
4. Keep provenance current: record `generated` (`by`, `at`) and `sources` when synthesizing facts, and only set `stale_after` when a real review date is known.
5. Append a newest-first entry to `log.md` and keep `index.md` synchronized.
6. Verify via CLI when available:
   - `npx shadow-claw okf init`
   - `npx shadow-claw okf index`
   - `npx shadow-claw okf validate`
   - `npx shadow-claw okf list`
