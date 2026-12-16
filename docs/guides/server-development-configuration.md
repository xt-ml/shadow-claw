# Development Server Configuration

> Configure host, port, and CORS behavior for the Express development server.

**Source:** `src/server/server.ts` · `src/cli/build/build.ts`

## Overview

The ShadowClaw Express server supports flexible host, port, and CORS configuration via CLI flags and environment variables. This guide covers common setup scenarios.

## Quick Start

### Using the `shadow-claw` CLI (Recommended)

```bash
# Start local development server with live template build
npx shadow-claw dev

# Start on custom port and bind to all interfaces
npx shadow-claw dev 9000 --host 0.0.0.0

# Serve an existing pre-built dist/public directory
npx shadow-claw serve 8888

# Start backend services without building or serving the UI (headless mode)
npx shadow-claw server 8888
# Aliases: npx shadow-claw services, npx shadow-claw api
```

### In-Repo (`npm start`)

```bash
# Default: localhost:8888
npm start

# Custom port
npm start -- 3000

# Listen on all interfaces
npm start -- 8888 --host 0.0.0.0

# Full control
npm start -- 9000 --host 192.168.1.100 --cors-mode all
```

## CLI Flags

### Port

**Position 1** (first positional argument)

```bash
npx shadow-claw dev 5000   # Listen on port 5000
npm start -- 5000          # Listen on port 5000
npm start -- 8888          # Listen on port 8888 (explicit)
```

### Host / IP Binding

**Flags:** `--host`, `--ip`, `--bind-ip`

```bash
npm start -- 8888 --host 0.0.0.0              # All interfaces
npm start -- 8888 --host 127.0.0.1            # Localhost only (secure)
npm start -- 8888 --host 192.168.1.100        # Specific interface
```

**Resolution order:**

1. CLI flag (`--host`, `--ip`, `--bind-ip`)
2. Environment variable (`SHADOWCLAW_HOST`, `SHADOWCLAW_IP`, `SHADOWCLAW_BIND_IP`)
3. Default: `127.0.0.1` (localhost only)

### CORS Mode

**Flag:** `--cors-mode`

```bash
npm start -- 8888 --cors-mode localhost      # Default: localhost:3000, localhost:8888
npm start -- 8888 --cors-mode private        # Also allow 127.0.0.1, ::1, 192.168.*, 10.*, 172.16-31.*
npm start -- 8888 --cors-mode all            # Allow any origin
```

**Modes:**

| Mode        | Allows                                                             |
| ----------- | ------------------------------------------------------------------ |
| `localhost` | `localhost:*`, `127.0.0.1:*` (default)                             |
| `private`   | localhost + private IP ranges (192.168.x.x, 10.x.x.x, 172.16-31.x) |
| `all`       | Any origin (use only for development)                              |

### CORS Allowlist

**Flag:** `--cors-allow-origin` (repeatable)

```bash
npm start -- 8888 --cors-allow-origin https://example.com
npm start -- 8888 \
  --cors-allow-origin https://example.com \
  --cors-allow-origin https://app.example.com
```

**Can also use environment variable:**

```bash
export SHADOWCLAW_CORS_ALLOWED_ORIGINS="https://example.com,https://app.example.com"
npm start -- 8888
```

### HTTPS Support (Opt-In)

**Flags:** `--https`, `--cert`, `--key`, `--ssl-dir`

HTTPS is opt-in and disabled by default.

```bash
# Enable HTTPS with auto-generated self-signed dev certificate
npx shadow-claw dev --https
npm start -- 8888 --https

# Use custom TLS certificate and private key
npx shadow-claw dev --https --cert /path/to/cert.pem --key /path/to/key.pem
npm start -- 8888 --https --cert /path/to/cert.pem --key /path/to/key.pem
```

#### Manual TLS Certificate Generation (OpenSSL)

To manually generate a self-signed certificate with Subject Alternative Name (SAN) extensions covering local hostnames and IP addresses:

```bash
openssl req -x509 -newkey rsa:2048 -nodes -days 398 \
  -keyout .cache/tls/key.pem \
  -out .cache/tls/cert.pem \
  -subj "/CN=book" \
  -addext "subjectAltName=DNS:exampleHostname,IP:192.168.1.200,DNS:localhost,IP:127.0.0.1" \
  -addext "extendedKeyUsage=serverAuth"
```

Certificates placed in `.cache/tls/key.pem` and `.cache/tls/cert.pem` are automatically loaded when running with `--https` (via `SHADOWCLAW_SSL_DIR` / `config.sslDir`) without requiring explicit `--cert` or `--key` flags.

### Cache & Storage Configuration

**Flags:** `--cache-dir`, `--tmp` / `--temp`, `-y` / `--yes`

Control where SQLite databases, control tokens, self-signed TLS certificates, logs, backups, and WebRTC sockets are stored.

```bash
# Custom cache directory
npx shadow-claw dev --cache-dir /var/lib/shadow-claw
npm start -- --cache-dir /var/lib/shadow-claw

# Temporary OS directory (tmpdir())
npx shadow-claw dev --tmp
npm start -- --tmp

# Accept defaults and skip interactive cache prompt
npx shadow-claw dev -y
```

> [!NOTE]
> **Interactive Cache Selection Prompt:** When launching the server (`dev`, `run`, `serve`, or `server`) and no existing `.cache` directory or databases are detected, ShadowClaw displays upfront skip tips and interactively prompts to choose between the local directory (`.cache`), system temporary storage (`node:os` `tmpdir()`), or a custom directory. Passing `--tmp`, `-y`, `--cache-dir <dir>`, `SHADOWCLAW_TMP`, or `SHADOWCLAW_CACHE_DIR` bypasses the prompt. Pressing Ctrl+C exits cleanly without error traces.

## Environment Variables

| Variable                          | Purpose                                                            | Example                       |
| --------------------------------- | ------------------------------------------------------------------ | ----------------------------- |
| `SHADOWCLAW_HOST`                 | Server host (fallback)                                             | `0.0.0.0`                     |
| `SHADOWCLAW_IP`                   | Server host alias                                                  | `192.168.1.100`               |
| `SHADOWCLAW_BIND_IP`              | Server host alias                                                  | `127.0.0.1`                   |
| `SHADOWCLAW_CACHE_DIR`            | Custom cache and database storage directory                        | `/path/to/cache`              |
| `SHADOWCLAW_TMP`                  | Use system temporary directory (`tmpdir()`) for cache              | `1`, `true`, `yes`            |
| `SHADOWCLAW_HTTPS`                | Enable HTTPS dev server                                            | `1`, `true`, `yes`            |
| `SHADOWCLAW_TLS_CERT`             | Path to custom TLS certificate                                     | `/path/to/cert.pem`           |
| `SHADOWCLAW_TLS_KEY`              | Path to custom TLS private key                                     | `/path/to/key.pem`            |
| `SHADOWCLAW_SSL_DIR`              | Directory for self-signed TLS certs                                | `/path/to/.cache/tls`         |
| `SHADOWCLAW_CORS_MODE`            | CORS policy                                                        | `private`, `all`, `localhost` |
| `SHADOWCLAW_CORS_ALLOWED_ORIGINS` | Explicit allowlist (CSV)                                           | `https://a.com,https://b.com` |
| `SHADOWCLAW_ALLOW_PRIVATE_PROXY`  | Allow `/proxy`, `/ws/wisp`, and `/ws/gateway` to reach private IPs | `1`, `true`, `yes`            |
| `SHADOWCLAW_ROOT_PATH`            | Static files directory root                                        | `/path/to/dist/public`        |
| `SHADOWCLAW_DATABASE_DIR`         | Server SQLite database directory                                   | `/path/to/.cache/database`    |
| `SHADOWCLAW_CONTROL_TOKEN`        | Secret token for control-plane auth                                | `mysecrettoken`               |
| `SHADOWCLAW_SERVE_STATIC`         | Enable/disable serving static UI                                   | `0`, `false`, `1`, `true`     |
| `SHADOWCLAW_SERVICES_ONLY`        | Enable headless services-only mode                                 | `1`, `true`, `yes`            |

## Control Plane

Every server instance starts a **Control Plane** (supporting both Server-Sent Events at `/api/control/events` and WebSockets at `/ws/control`) that allows CLI commands and external tools to communicate with connected browser/Electron clients. Connected browser clients use proxy-friendly SSE + HTTP POST by default, with an opt-in WebSocket setting.

```bash
# Override the auto-generated token
npx shadow-claw dev --control-token mysecrettoken

# Or via environment variable
SHADOWCLAW_CONTROL_TOKEN=mysecrettoken npm start
```

On startup the server prints:

```text
Control plane active at ws://127.0.0.1:8888/ws/control
Control token: <auto-generated-or-configured-token>
```

Use this token with the CLI runtime commands (`clients`, `send`, `backup`, `tasks`) or with direct REST/SSE/WebSocket calls to `/api/control/*`.

**Full reference:** [docs/subsystems/control-plane.md](../subsystems/control-plane.md)

## WebVM Network Bridges

The server also exposes outbound networking endpoints for the browser WebVM (`src/server/vm-net-bridge.ts`):

- `GET /api/vm/net-capabilities` — Reports whether `/ws/wisp` and `/ws/gateway` bridges are enabled and whether authentication is required.
- `WS /ws/wisp` (`src/server/vm-wisp.ts`) — Wisp v1 TCP/UDP stream multiplexer for Unkernel and v86 WebVM networking.
- `WS /ws/gateway` (`src/server/vm-gateway.ts` over `src/utils/stream-mux.ts`) — Multiplexed TCP, DNS (`ENOTFOUND`), and ICMP `ping` gateway.

On startup the server prints:

```text
WebVM network bridges active at ws://127.0.0.1:8888/ws/wisp (Wisp v1) and ws://127.0.0.1:8888/ws/gateway (Gateway)
```

WebSocket upgrades authenticate via the control token (or allowed origin policy) and enforce post-DNS-resolution IPv4 SSRF blocking (`src/server/utils/vm-net-security.ts`) unless `--allow-private-proxy` (`SHADOWCLAW_ALLOW_PRIVATE_PROXY=1`) is enabled.

## Common Scenarios

### Local Development (Default)

```bash
npm start
# Listens on http://127.0.0.1:8888
# CORS: localhost only
```

### Network Access Within LAN

```bash
npm start -- 8888 --host 192.168.1.100 --cors-mode private
# Listens on http://192.168.1.100:8888
# Allows connections from 192.168.x.x, 10.x.x.x, 127.0.0.1
```

### Public Server (Restricted)

```bash
npm start -- 8888 \
  --host 0.0.0.0 \
  --cors-allow-origin https://example.com \
  --cors-allow-origin https://app.example.com
# Listens on all interfaces
# CORS: only example.com and app.example.com
```

### Development with Mobile Testing

```bash
npm start -- 8888 --host 0.0.0.0 --cors-mode private
# Listen on all interfaces
# Allow private IP ranges (192.168, 10.*, 172.16-31.*)
# Access via http://<your-computer-ip>:8888 from mobile device
```

### Docker / Container

```bash
# Inside container, listen on all interfaces
npm start -- 8888 --host 0.0.0.0
```

In `docker-compose.yml`:

```yaml
services:
  shadowclaw:
    build: .
    ports:
      - "8888:8888"
    environment:
      - SHADOWCLAW_HOST=0.0.0.0
      - SHADOWCLAW_CORS_MODE=private
```

## Diagnostics

### Check Help

```bash
node dist/server.js --help
```

### Request Logs

The server emits detailed request logs showing:

- **Origin**: Client origin header
- **Client**: Client IP address
- **CORS Status**: Whether request was allowed/blocked
- **Preflight**: If request was a CORS preflight

Example:

```
[CORS] Origin: http://example.com | Client: 192.168.1.50 | Status: ✅ allowed (explicit allowlist)
[CORS] Origin: http://blocked.com | Client: 192.168.1.51 | Status: ❌ blocked (not in allowlist)
```

Use these logs to debug CORS issues when integrating with external apps.

## SSRF Proxy Security

The generic `/proxy` endpoint enforces two layers of protection by default:

1. **Scheme allowlist** — Only `http:` and `https:` URLs are forwarded. Requests using `file:`, `ftp:`, `gopher:`, `data:`, or any other scheme are rejected with `400 Unsupported URL scheme`.
2. **Private-IP block** — Requests targeting loopback (`localhost`, `127.0.0.0/8`, `::1`), RFC-1918 ranges (`10.*`, `172.16–31.*`, `192.168.*`), and link-local / cloud-metadata addresses (`169.254.0.0/16`) are rejected with `403 Requests to private or internal addresses are blocked`.

Two mechanisms bypass the private-IP block:

- **`--allow-private-proxy` flag** (or `SHADOWCLAW_ALLOW_PRIVATE_PROXY=1`) — Disables the private-IP block globally on `/proxy`, `/ws/wisp`, and `/ws/gateway`. Use only in trusted, air-gapped environments.
- **Service-worker JSON format (`headersFromBody` heuristic)** — When the agent's `fetch_url` tool makes a proxy call using the body-based JSON format (identified by `Content-Type: application/json`), the request is treated as originating from the authenticated service worker and is allowed to reach local services (e.g. `localhost:8080` for a locally-running tool server) without requiring the global flag.

> **Warning:** On `/proxy`, the private-IP guard uses hostname-string matching, which is inherently bypassable via DNS rebinding; for hardened production deployments, add IP-level resolution on top of this guard. By contrast, `/ws/wisp` and `/ws/gateway` enforce post-DNS-resolution IPv4 SSRF blocking (`src/server/utils/vm-net-security.ts`).

## Modular Route Architecture

The server architecture has been refactored into modular routes and middleware for improved maintainability and security.

### Core Routes (`src/server/routes/`)

- **LLM Proxies**: `bedrock.ts`, `gemini.ts`, `vertex-ai.ts`, `ollama.ts`, `llamafile.ts`, `mesh-llm.ts`
- **Utility**: `oauth.ts` (OAuth flow), `http-proxy.ts` (generic fetch)

### Services (`src/server/services/`)

Long-running or complex backend logic is encapsulated in services:

- `llamafile-manager.ts`: Manages `.llamafile` binary lifecycles
- `transformers-runtime.ts`: Backend runtime for Transformers.js models

### Middleware (`src/server/middleware/`)

- `cors.ts`: Dynamic CORS policy enforcement
- `request-logger.ts`: Detailed diagnostic logging
- `pna.ts`: Private Network Access compliance
- `static-files.ts`: SPA-aware static asset delivery
- `csp.ts`: Content Security Policy (CSP) report-only compliance (including worker-scoped `security.workerScriptSrc` tokens applied only to `*.worker.js` responses); reports are accepted at `/__cspreport` and appended to daily rolling `csp-reports__YYYY-MM-DD.log` files under `.cache/logs`

## Production Deployment

For production deployments:

1. **Use explicit `--cors-allow-origin`** — never use `--cors-mode all`
2. **Bind to private interface** — e.g., `127.0.0.1` behind a reverse proxy (nginx, AWS ALB, etc.)
3. **Use HTTPS** — ensure all communication is encrypted
4. **Enable request logging** — monitor for unexpected access patterns
5. **Rate limit** — apply rate limiting at proxy/load-balancer level

Example production setup (behind nginx reverse proxy):

```bash
# Server listens only locally
npm start -- 8888 --host 127.0.0.1 --cors-mode localhost
```

**nginx config:**

```nginx
server {
    listen 443 ssl;
    server_name shadowclaw.example.com;

    ssl_certificate /etc/ssl/certs/cert.pem;
    ssl_certificate_key /etc/ssl/private/key.pem;

    location / {
        proxy_pass http://127.0.0.1:8888;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto https;
    }
}
```

## Electron App

The Electron desktop app runs the same Express server in-process. CLI flags don't apply to Electron; instead, configure via Settings or environment variables before launch:

```bash
SHADOWCLAW_HOST=0.0.0.0 SHADOWCLAW_CORS_MODE=private npm run electron
```

## Troubleshooting

### Port Already In Use

```
Error: listen EADDRINUSE :::8888
```

Solution:

```bash
# Use a different port
npm start -- 9000

# Or kill the process using port 8888
lsof -i :8888
kill -9 <PID>
```

### CORS Error in Browser Console

```
Access to XMLHttpRequest has been blocked by CORS policy
```

Causes:

- Request origin not in allowlist
- CORS mode is too restrictive for your setup

Solution:

- Check CORS logs with `--cors-mode private` or add origin with `--cors-allow-origin`
- Verify request origin matches configured allowlist exactly

### Can't Connect from Mobile on LAN

```
Failed to connect to 192.168.1.100:8888
```

Causes:

- Server bound to localhost only
- Firewall blocking port
- Wrong IP address

Solution:

```bash
# Bind to all interfaces and allow private ranges
npm start -- 8888 --host 0.0.0.0 --cors-mode private

# Find your computer's IP
ifconfig | grep "inet "  # macOS/Linux
ipconfig | grep IPv4      # Windows

# Access from mobile: http://<your-ip>:8888
```

### Reverse Proxy Issues

If behind nginx/ALB and getting CORS errors, ensure:

1. Reverse proxy forwards `Host` header
2. Reverse proxy forwards `X-Forwarded-Proto` (for https detection)
3. ShadowClaw CORS setting matches the public URL origin, not the internal proxy URL

Example fix:

```bash
# If public URL is https://shadowclaw.example.com
npm start -- 8888 --host 127.0.0.1 --cors-allow-origin https://shadowclaw.example.com
```
