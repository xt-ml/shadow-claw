# WebVM

> An optional Alpine Linux VM running in the Web Worker, providing a real
> Linux bash environment when the `just-bash` JS shell emulator isn't sufficient.
> Uses **Unkernel** (Linux 7.3 in WebAssembly + aarch64 userland) by default,
> with **v86** retained as a compatibility backend.

**Source:** `src/shell/vm.ts` · `src/shell/unkernel-vm.ts` · `src/shell/unkernel-assets.ts`

## Backends & Boot Modes

WebVM separates **enablement / v86 asset mode** (`VM_BOOT_MODE`, defaulting to `"disabled"`) from **backend engine selection** (`VM_ENGINE`, defaulting to `"unkernel"`).

```mermaid
flowchart TD
  A[VM Boot Mode] --> B{Mode?}
  B -->|disabled| C[just-bash JS shell only]
  B -->|auto / 9p / ext2| D{VM_ENGINE?}
  D -->|unkernel default| E{WebAssembly JSPI supported?}
  E -->|yes| F[Boot Unkernel Alpine aarch64 + 9p]
  E -->|no| C
  D -->|v86 compatibility| G{9p or ext2 assets exist?}
  G -->|yes| H[Boot v86 Alpine x86]
  G -->|no| C
```

### Unkernel Backend (Default)

- **Runtime requirements:** Requires WebAssembly JSPI (`WebAssembly.Suspending` and `WebAssembly.promising`) — Chrome/Edge 137+, Firefox 153+, Safari 27+. When JSPI is absent, WebVM reports an explicit diagnostic error and `bash` falls back to `just-bash` (without silently switching the saved engine).
- **Hosted runtime assets (MIT SDK + separate GPL-2.0 kernel):** ShadowClaw loads only the hosted MIT ESM entry (`web.mjs`), fetches `alpine.erofs` via plain `GET` into a read-only in-memory `BlockDevice` (avoiding cross-origin HTTP `Range` requirements), and passes explicit URLs for `unkernel.wasm` and the distro via `resolveUnkernelAssetUrls()`. Like `VM_BOOT_HOST` for v86, `VM_UNKERNEL_ASSET_BASE_URL` defaults to `"http://localhost:8888"` (falling back to the app's deployed host when saved empty) and expects `web.mjs`, `unkernel.wasm`, and `alpine.erofs` under `/assets/v0.3.0-261130-3ef745b/`. Before booting, `bootUnkernelVM()` checks those assets via `HEAD` and reports `Assets not found. Checked for files at /assets/v0.3.0-261130-3ef745b/.` if absent. The `unkernel` npm package is never bundled into ShadowClaw.
- **Boot Readiness & Execution/Terminal:** `createUnkernelVM()` verifies guest userspace readiness with `/bin/sh -c true` under an `AbortController` boot timeout before reporting `ready: true`. `vm.exec()` runs `/bin/sh -c` in `/home/user` with timeout enforcement; `vm.spawn()` provides a streamed PTY with resize support and pull-based backpressure.
- **Workspace 9p/OPFS Bridge:** `UnkernelWorkspaceBridge` mounts a `MemoryFs` at `/home/user` over 9p, enforces strict group-root isolation when switching `groupId`, rejects path traversal, and synchronizes OPFS ↔ guest files bidirectionally. Host-to-guest updates account for the 9p metadata cache window (~1 s).
- **Network Policy:** Default-deny (`net: undefined` when `VM_BASH_FULL_INTERNET_ACCESS` is `false`), leaving only guest loopback (`127.0.0.1`). Private/loopback Wisp proxy hosts are rejected when checking outbound proxy URLs.
- **Static Caching & Service Worker Exclusion:** Express static middleware serves `/assets/v0.3.0-261130-3ef745b/` (and `/assets/unkernel/`) with `Cache-Control: public, max-age=31536000, immutable`, while Workbox excludes those Unkernel asset paths (and `/unkernel/assets/`) from runtime JS/chunk caches.

### v86 Compatibility Backend

Users can select **v86 (Compatibility)** in **Settings → WebVM** (for browsers without JSPI or legacy x86 disk workflows):

- **ext2 Mode:** Full filesystem image on disk. Requires 7 asset files served from `${bootHost}/assets/v86.ext2/` (`alpine-rootfs.ext2`, `bzImage`, `initrd`, `v86.wasm`, `libv86.mjs`, `seabios.bin`, `vgabios.bin`).
- **9p Mode:** Flat manifest + virtio filesystem bridge (`alpine-fs.json` + `alpine-rootfs-flat/` served from `${bootHost}/assets/v86.9pfs/`).
- **Auto mode** prefers 9p if available and falls back to ext2.

## Exclusivity Guard

Both backends coordinate access between interactive terminal sessions and `bash` tool execution via `activeUsage`:

```text
activeUsage: 'command' | 'terminal' | null
```

| Current `activeUsage` | Tool `bash` call                    | Terminal `open`        |
| --------------------- | ----------------------------------- | ---------------------- |
| `null`                | Execute normally                    | Open normally          |
| `'command'`           | Error: "VM busy"                    | Error: "VM busy"       |
| `'terminal'`          | Suspend terminal → execute → resume | Reuse existing session |

Switching `VM_ENGINE` while `activeUsage !== null` updates the saved preference and takes effect on the next boot/restart rather than interrupting an active command or terminal.

## Terminal Bridge & 9p Workspace Sync

Interactive terminal sessions connect `<shadow-claw-terminal>` to the worker-owned backend PTY or v86 serial port (`vm-terminal-open`, `vm-terminal-input`, `vm-terminal-resize`, `vm-terminal-close`).

| Direction | Operation                                 | Worker Message       |
| --------- | ----------------------------------------- | -------------------- |
| Host → VM | Push OPFS files into VM `/home/user`      | `vm-workspace-sync`  |
| VM → Host | Pull VM `/home/user` changes back to OPFS | `vm-workspace-flush` |

## Configuration

| Config Key                   | Default                       | Range / Values                   | Purpose                                                       |
| ---------------------------- | ----------------------------- | -------------------------------- | ------------------------------------------------------------- |
| `VM_ENGINE`                  | `"unkernel"`                  | `"unkernel"`, `"v86"`            | WebVM backend selection                                       |
| `VM_BOOT_MODE`               | `"disabled"`                  | `disabled`, `auto`, `9p`, `ext2` | Enablement & v86 image mode                                   |
| `VM_UNKERNEL_ASSET_BASE_URL` | `"http://localhost:8888"`     | HTTP(S) URL                      | Unkernel asset server root (`/assets/v0.3.0-261130-3ef745b/`) |
| `VM_BOOT_HOST`               | `"http://localhost:8888"`     | URL                              | v86 asset server root                                         |
| `VM_BASH_TIMEOUT_SEC`        | `900` (15 min)                | 1–1800                           | Command execution timeout                                     |
| `VM_NETWORK_RELAY_URL`       | `"wss://relay.widgetry.org/"` | WebSocket URL                    | v86 network relay                                             |

## Eager Boot, Lazy Worker Startup & Fallback to JS Shell

- **Config hydration before message dispatch:** `src/worker/worker.ts` awaits IndexedDB hydration (`vmConfigReady` reading `VM_BOOT_MODE`, `VM_ENGINE`, `VM_UNKERNEL_ASSET_BASE_URL`, `VM_BOOT_HOST`, and `VM_NETWORK_RELAY_URL`) before dispatching incoming messages other than explicit `set-vm-mode` overrides, preventing early `vm-terminal-open` or `invoke` messages from racing against the default `"disabled"` boot mode after a page reload.
- **Boot triggers:** The worker eagerly boots on startup when persisted `VM_BOOT_MODE` is `"9p"` or `"ext2"`, and defers `"auto"` boot until the first visible `<shadow-claw-terminal>` attach or `bash` tool call. When the worker is lazily deferred (e.g., on Pages/Files routes), `openTerminalSession()` and non-disabled `setVMBootMode()` / WebVM setting updates invoke `orchestrator.ensureWorkerReady()` before posting messages.
- **Fallback:** When WebVM is disabled, JSPI is unsupported, or boot fails, the `bash` tool falls back to `just-bash` with a clear status reason.
