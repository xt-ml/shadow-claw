---
name: okf
description: "Run zero-token OKF knowledge bundle commands directly in chat: /okf init, add, list, read, validate, index."
user-invocable: true
disable-model-invocation: true
metadata:
  allowed-tools: okf
  execution:
    type: tools
    suppressToast: true
    tools:
      - name: okf
---

# OKF Knowledge Bundle Command (/okf)

Manage Open Knowledge Format (OKF v0.3) knowledge bundles in `.agents/knowledge/` directly from chat **with zero LLM tokens**.

## Usage Examples

- `/okf init` — Scaffold `.agents/knowledge/{index.md, log.md, overview.md}`.
- `/okf init --title "Project KB" --description "Architecture & metrics"` — Initialize with custom metadata.
- `/okf add metrics/mau --type Metric --title "MAU" --tags growth,kpi --status stable --body "Count distinct active users."` — Add a concept and automatically update `log.md` and `index.md`.
- Multiline add:
  ```text
  /okf add concepts/auth --type concept --title "Authentication"
  Tokens are signed with Ed25519 and expire after 1 hour.
  ```
- `/okf list` — List all concepts across discovered OKF bundles.
- `/okf list --type Metric --tag growth --stale` — Filter concepts.
- `/okf read metrics/mau` — Read a concept (or `index.md` / `log.md`) with provenance, staleness warnings, and links.
- `/okf validate` (or `/okf validate --strict`) — Check frontmatter, timestamps, staleness, and relative links.
- `/okf index` — Regenerate `.agents/knowledge/index.md` grouped by concept `type`.
