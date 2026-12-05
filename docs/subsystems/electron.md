# Electron Desktop App

> Electron entry point that runs the full Express server in-process and loads
> the app in a BrowserWindow — full parity with the dev server.

**Source:** `electron/main.ts` · `electron/preload.cjs`

## Build Output

The Electron main process is compiled by Rolldown from `electron/main.ts` to `dist/electron/main.cjs` (CommonJS format, since Electron requires CJS for the main process).

```bash
npm run electron              # Build + launch desktop app
npm run electron:build        # Build distributable (auto-detect OS)
npm run electron:build:win    # Build for Windows (NSIS + MSI + ZIP)
npm run electron:build:mac    # Build for macOS (ZIP)
```

Output: `dist-electron/` (git-ignored). Built with `electron-builder`.

## Architecture

```mermaid
graph TD
  subgraph Electron ["Electron Main Process (dist/electron/main.cjs)"]
    Main["electron/main.ts"]
    Express["Express Server<br>(in-process, same as dist/server.js)"]
    Proxy["proxy.ts<br>Bedrock + Azure routes"]
    VmNet["vm-net-bridge.ts<br>/api/vm/net-capabilities, /ws/wisp, /ws/gateway"]
    OAuth["oauth.ts<br>OAuth callback + exchange"]
    Peer["peer.ts<br>/peerjs/* signaling"]
    Push["push-routes.ts<br>+ push-store.ts"]
    Tasks["task-schedule-routes.ts<br>+ task-schedule-store.ts"]
    Scheduler["ServerTaskScheduler<br>60s cron ticks"]
    AL["Activity Log<br>/activity-log persistence"]
    PSB["powerSaveBlocker<br>prevent-app-suspension"]
  end

  subgraph Renderer ["BrowserWindow (Renderer)"]
    App["ShadowClaw SPA<br>http://127.0.0.1:<port>"]
    Preload["preload.cjs<br>(contextIsolation)"]
  end

  Main --> Express
  Express --> Proxy
  Express --> VmNet
  Express --> OAuth
  Express --> Peer
  Express --> Push
  Express --> Tasks
  Tasks --> Scheduler
  Main --> PSB
  Main --> Renderer
  App --> Express
```

## Entry Point (`electron/main.ts`)

The Electron main process:

1. **Starts Express server** — same static serving + routes as `src/server/server.ts`
2. **Registers proxy routes** — Bedrock + Azure OpenAI pass-through
3. **Registers WebVM network bridges** — `/api/vm/net-capabilities` discovery plus `/ws/wisp` and `/ws/gateway` WebSocket bridges
4. **Registers OAuth & PeerJS routes** — `/oauth/*` callbacks and `/peerjs/*` signaling
5. **Applies CSP report-only middleware** — `Content-Security-Policy-Report-Only` parity with the dev server plus `/__cspreport` logging
6. **Opens push store** — SQLite database for VAPID keys + push subscriptions
7. **Opens task store** — SQLite database for scheduled tasks
8. **Starts server scheduler** — 60-second cron ticks for scheduled tasks
9. **Registers activity log routes** — persistence under `.cache/logs`
10. **Creates BrowserWindow** — loads `http://127.0.0.1:<port>`
11. **Enables power-save blocker** — prevents OS from suspending the app

## Window Configuration

| Setting               | Value                                          |
| --------------------- | ---------------------------------------------- |
| Size                  | 1280 × 900                                     |
| Menu bar              | Hidden (`autoHideMenuBar: true`)               |
| Context isolation     | `true` (sandboxed preload)                     |
| Background throttling | `false` (agent runs in background)             |
| Theme background      | Dynamic from `nativeTheme.shouldUseDarkColors` |

`backgroundThrottling: false` ensures the renderer process isn't throttled when the window is in the background — critical for scheduled tasks and ongoing agent conversations.

## Server Parity

The Electron app runs the **exact same server stack** as `src/server/server.ts`:

| Feature               | Module                                                                                                 |
| --------------------- | ------------------------------------------------------------------------------------------------------ |
| Static file serving   | `express.static()`                                                                                     |
| Bedrock + Azure proxy | `src/server/proxy.ts` → `registerProxyRoutes()`                                                        |
| WebVM network bridges | `src/server/vm-net-bridge.ts` → `registerVmNetRoutes()` + `attachVmNetBridge()`                        |
| OAuth & PeerJS        | `src/server/routes/oauth.ts` → `registerOAuthRoutes()`, `src/server/peer.ts` → `attachPeerServer()`    |
| CSP report-only       | `src/server/middleware/csp.ts` → `createCspReportOnlyMiddleware()` + `src/server/routes/csp-report.ts` |
| Push notifications    | `src/subsystems/notifications/push-routes.ts`                                                          |
| Task scheduling       | `src/subsystems/notifications/task-schedule-routes.ts`                                                 |
| Activity logging      | `src/server/routes/activity-log.ts`                                                                    |
| Server-side scheduler | `src/subsystems/notifications/task-scheduler-server.ts`                                                |

Both entry points call the same functions from shared modules — no code duplication between dev server and desktop app.

## SPA Fallback

Unmatched routes serve `index.html` — standard SPA behavior:

```ts
srv.use((_req, res) => {
  res.sendFile(path.join(ROOT, "index.html"));
});
```

## Lifecycle Management

| Event               | Action                                                |
| ------------------- | ----------------------------------------------------- |
| `ready`             | Create window, start server                           |
| `window-all-closed` | Quit on Windows/Linux; stay alive on macOS            |
| `activate`          | Recreate window on macOS dock click                   |
| `will-quit`         | Stop power blocker, close VM net bridge, close server |

## Preload Script (`electron/preload.cjs`)

Sandboxed preload with `contextIsolation: true`. The app loads the same compiled TypeScript bundle served over HTTP — no Electron modules are imported from browser-side code.

## Important Constraints

- **Never** import Electron modules from browser-side `.ts` files
- **Never** commit `dist-electron/` build outputs
- The Electron app loads the same source as the browser — no separate build
- Both SQLite databases (`push-subscriptions.db`, `scheduled-tasks.db`) are git-ignored and generated at runtime
