# WebVM

> An optional Alpine Linux VM running in the Web Worker, providing a real
> Linux bash environment when the `just-bash` JS shell emulator isn't sufficient.
> WebVM is disabled by default; `just-bash` runs shell commands instead. When
> enabled, **Unkernel** (Linux 7.3 in WebAssembly + aarch64 userland) is the
> default WebVM backend, with **v86** available for compatibility.

**Source:** `src/shell/vm.ts` · `src/shell/unkernel-vm.ts` · `src/shell/unkernel-assets.ts` · `src/shell/unkernel-asset-cache.ts` · `src/shell/unkernel-audio-bridge.ts` · `src/shell/v86-audio-bridge.ts` · `src/shell/unkernel-x11-bridge.ts` · `src/shell/x11-guest-helper.ts` · `src/utils/audio.ts` · `src/utils/audio-pcm-stream.ts` · `src/worker/tools/vm/vm-status.ts` · `src/worker/tools/vm/x11-tools.ts` · `src/worker/tools/vm/x11-rpc.ts` · `src/worker/tools/vm/terminal-tools.ts` · `src/worker/tools/vm/vm-preview-port.ts`

## Backends & Boot Modes

WebVM separates **enablement / v86 asset mode** (`VM_BOOT_MODE`, defaulting to `"disabled"` via `DEFAULT_VM_BOOT_MODE`) from **backend engine selection** (`VM_ENGINE`, defaulting to `"unkernel"`). The default uses `just-bash`; select and save **Auto** in **Settings → Environment → WebVM** to enable on-demand VM boot. Existing saved boot modes are preserved.

WebVM-dependent settings are disabled while **Disabled** is selected and become editable when an enabled boot mode is selected. Save the boot mode to activate it. The Bash timeout setting also applies to `just-bash`; its previously saved value remains in effect while the control is disabled.

When WebVM is disabled, the terminal status links directly to the expanded WebVM section at `/settings#webvm`.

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
- **Hosted runtime assets (MIT SDK + separate GPL-2.0 kernel):** ShadowClaw resolves explicit URLs for the hosted MIT ESM entry (`web.mjs`, plus relative `_chunks/*.mjs` modules), `unkernel.wasm`, and `alpine.erofs` via `resolveUnkernelAssetUrls()`, loading them cache-first through `shadow-claw-unkernel-assets-v1` (`src/shell/unkernel-asset-cache.ts`): `alpine.erofs` is loaded into a read-only in-memory `BlockDevice` via `fetchDistroBlockDevice()` (avoiding cross-origin HTTP `Range` requirements) and `unkernel.wasm` is passed as a cached `Response`. Like `VM_BOOT_HOST` for v86 (which defaults to `"https://xt-ml.github.io/v86/"`), `VM_UNKERNEL_ASSET_BASE_URL` defaults to `"https://xt-ml.github.io/unkernel/"` (falling back to the app's deployed host when saved empty) and expects `web.mjs`, `unkernel.wasm`, and `alpine.erofs` under `/assets/v0.3.0-261130-3ef745b/`. Before booting, `bootUnkernelVM()` runs `checkUnkernelAssetsAvailable()`, which skips network `HEAD` probes when all required assets are already cached locally (reporting an explicit offline diagnostic if uncached while offline, or `Assets not found. Checked for files at /assets/v0.3.0-261130-3ef745b/.` if absent online). The `unkernel` npm package is never bundled into ShadowClaw.
- **Boot Readiness & Execution/Terminal:** `createUnkernelVM()` verifies guest userspace readiness with `/bin/sh -c true` under an `AbortController` boot timeout before reporting `ready: true`. `vm.exec()` runs `/bin/sh -c` in `/home/user` with timeout enforcement; `vm.spawn()` provides a streamed PTY with resize support, pull-based backpressure, and `createUnkernelBootOutputForwarder()` to suppress duplicate initial `~ ⇒ ` boot prompts, backed by a 64 KiB rolling `terminalOutputBuffer` (`isTerminalSessionActive`, `readTerminalSessionOutput`, `sendToActiveTerminalSession` in `src/shell/vm.ts`).
- **Workspace 9p/OPFS Bridge:** `UnkernelWorkspaceBridge` mounts a `MemoryFs` at `/home/user` over 9p, enforces strict group-root isolation when switching `groupId`, rejects path traversal, and synchronizes OPFS ↔ guest files bidirectionally using three-way content fingerprinting (`fingerprintWorkspaceBytes`), per-group synced file digest tracking (`getOrCreateVMSyncedFileDigests`), and a serialized per-group sync queue (`enqueueGroupWorkspaceSync`) to prevent host↔VM clobbering. UI file edits, creations, renames, moves, uploads, deletes, and zip restores in `<shadow-claw-files>` and `<shadow-claw-file-viewer>` automatically trigger host→VM sync via `orchestratorStore.syncHostWorkspaceToVM(groupId)`. Host-to-guest updates account for the 9p metadata cache window (~1 s).
- **Guest Memory & Rootfs Data Disk (`kwdata`):**
  - **Memory Allocation:** `resolveUnkernelMemoryMiB()` calls Unkernel's `autoMemoryMiB()` when `VM_UNKERNEL_MEMORY_MIB` is `"auto"` (falling back to `512 MiB` when unavailable), or applies the configured integer MiB (`256`, `512`, `1024`, `2048`).
  - **Bundled `kwdata` ext4 Data Disk:** `resolveUnkernelDataDiskSpec()` attaches Unkernel's sparse bundled ext4 disk (`kind: "data"`, `template: "bundled"`, formatted/grown by `/init` and mounted over `/data` so root overlayfs packages like `nodejs` have GiB-scale storage instead of RAM-limited `tmpfs`):
    - **`persistent` (default):** Persists rootfs overlay changes in IndexedDB (`kwdisk:kwdata-v1`). Acquires a single-tab Web Lock (`navigator.locks.request("kwdisk:kwdata", { ifAvailable: true })`) before boot and downgrades to in-memory `snapshot` (ephemeral) if another tab holds the lock. On `destroy()`, runs `kernel.sync({ timeout: 3000 })` before `kernel.stop()` and releases the lock cleanly on boot failure, exit, or shutdown.
    - **`ephemeral`:** Uses Unkernel's in-memory `snapshot` CoW disk without persisting to IndexedDB.
    - **`off`:** Omits `disks`, keeping `/init` on in-memory `tmpfs` (50% of guest RAM).
  - **Quota Clamping & Reset:** Configured size (`VM_UNKERNEL_DATA_DISK_SIZE_GIB`, default `4` GiB; selectable `4`–`32` GiB) is clamped to `floor(quota / 1 GiB)` when `navigator.storage.estimate()` reports a quota at or above 4 GiB. Users can wipe the IndexedDB data disk from **Settings → WebVM** via **Reset Data Disk** (`vm-unkernel-reset-data-disk` → `resetUnkernelVMDataDisk()` → `sdk.resetDataDisk()`), which destroys the running VM, clears persisted data, and reboots if enabled.
- **Network Policy & Backends:** Default-deny (`net: undefined` when `VM_BASH_FULL_INTERNET_ACCESS` in **Settings → Networking** is `false` or `VM_UNKERNEL_NET_MODE` is `"off"`), leaving only guest loopback (`127.0.0.1`). When Internet Access is enabled, `resolveUnkernelNetwork()` supports configurable modes (`auto`, `gateway`, `wisp`, `packages`, `off`):
  - **Built-in Server Bridges (`src/server/vm-net-bridge.ts`):** ShadowClaw's Node/Electron server exposes `/api/vm/net-capabilities`, a **Wisp v1** bridge at `/ws/wisp` (`src/server/vm-wisp.ts`), and a **multiplexed Gateway** bridge at `/ws/gateway` (`src/server/vm-gateway.ts` over `src/utils/stream-mux.ts`, supporting real DNS `ENOTFOUND`, connect ACK, TCP half-close, and ICMP `ping`). Both enforce token/origin auth and post-DNS-resolution IPv4 SSRF blocking (`src/server/utils/vm-net-security.ts`) unless `--allow-private-proxy` is passed. In `auto`, `gateway`, and `wisp` modes without explicit URL overrides, `collectNetBridgeProbeOrigins()` probes `/api/vm/net-capabilities` across the app/server origin, the configured `VM_UNKERNEL_ASSET_BASE_URL` origin, and `http://localhost:8888` (supplying `targetAddressSpace: "loopback"` for Chromium PNA).
  - **External Proxy URLs:** `VM_UNKERNEL_WISP_URL` and `VM_UNKERNEL_GATEWAY_URL` default to empty (`""`, unconfigured) with example URLs documented as HTML comments in `<shadow-claw-webvm>`. Explicit `ws://`/`wss://` overrides block private/RFC1918 hosts (permitting loopback `localhost`/`127.0.0.1`/`::1` when `allowLoopbackProxy` is enabled by WebVM).
  - **Zero-Server Alpine `packages` Fallback (`fetchRoutes`):** In `packages` mode (or when `auto` probes no local bridge capabilities and no explicit proxy URL is set), `createAlpinePackagesBackend()` uses unkernel's `fetchRoutes()` against `https://repo.c48.uk/alpine/` and runs `ALPINE_PACKAGES_HTTP_REWRITE_CMD` after boot readiness to atomically rewrite both `/etc/apk/repositories` and `/etc/kw-apk-lazy` (auto-detecting the Alpine version and ensuring both `main` and `community` HTTP entries), calling `kernel.sync()` when modifying a persistent `kwdata` disk so `apk update && apk add` works on static / single-file deployments with no backend server.
- **Offline-First Runtime Cache (`CacheStorage`) & Service Worker Exclusion:** `src/shell/unkernel-asset-cache.ts` caches Unkernel's version-pinned runtime assets (`web.mjs`, static `_chunks/*.mjs` via rewritten `blob:` ESM imports with `import.meta.url` preserved, `unkernel.wasm` passed as a cached `Response`, and `alpine.erofs` via `fetchDistroBlockDevice()`) in a dedicated `shadow-claw-unkernel-assets-v1` `CacheStorage` bucket shared between the worker and main thread (works across both same-origin and cross-origin hosts and prunes older release tags automatically). `checkUnkernelAssetsAvailable()` checks `hasCachedUnkernelAssets(urls)` before issuing network `HEAD` probes so Unkernel boots offline with zero network calls once cached (with an explicit offline diagnostic if never cached). **Settings → WebVM → Offline Runtime Cache** surfaces cache status and **Download for Offline** / **Clear Runtime Cache** controls (`precacheUnkernelAssets()`, `clearUnkernelAssetCache()`), while Express serves `/assets/v0.3.0-261130-3ef745b/` (and `/assets/unkernel/`) with `Cache-Control: public, max-age=31536000, immutable` and Workbox excludes those paths from runtime JS/chunk caches.

### v86 Compatibility Backend

Users can select **v86 (Compatibility)** in **Settings → WebVM** (for browsers without JSPI or legacy x86 disk workflows):

- **ext2 Mode:** Full filesystem image on disk. Requires 7 asset files served from `${bootHost}/assets/v86.ext2/` (`alpine-rootfs.ext2`, `bzImage`, `initrd`, `v86.wasm`, `libv86.mjs`, `seabios.bin`, `vgabios.bin`).
- **9p Mode:** Flat manifest + virtio filesystem bridge (`alpine-fs.json` + `alpine-rootfs-flat/` served from `${bootHost}/assets/v86.9pfs/`).
- **Auto mode** prefers 9p if available and falls back to ext2.
- **Network Policy:** Like Unkernel, `just-bash`, and the `bash`/`javascript` tools, v86 obeys `VM_BASH_FULL_INTERNET_ACCESS` (**Settings → Networking → Allow full internet access**): it omits `net_device` (`netMode: "offline"`) when disabled and attaches a virtio NIC when enabled. Supports `wisp://`, `wisps://`, `ws://`, `wss://`, and `fetch`. When set to default (`wss://relay.widgetry.org/`) or left empty, `resolveV86NetworkConfig()` automatically probes local `/api/vm/net-capabilities` for `/ws/wisp` (`netMode: "wisp"`, `wisp://.../ws/wisp`) and gracefully degrades to `wss://relay.widgetry.org/` (`netMode: "relay"`) when no local Wisp bridge responds.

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

Changing VM or network settings while idle or while the interactive terminal is open closes any stale terminal session and reboots immediately so updated preferences take effect. Only while a non-terminal command is running (`activeUsage === 'command'`) is the reboot deferred via `pendingVMReboot` until the next `vm-terminal-open`.

## Terminal Bridge & 9p Workspace Sync

Interactive terminal sessions mount an `@xterm/xterm` emulator inside `<shadow-claw-terminal>`, wired directly to the worker-owned backend PTY or v86 serial port (`vm-terminal-open`, `vm-terminal-input`, `vm-terminal-resize`, `vm-terminal-close`):

- **Floating Popover Window & Route Persistence:** `syncTerminalPlacement()` mounts `<shadow-claw-terminal>` once directly into `<shadow-claw>`'s shadow root as a draggable, 8-edge resizable non-modal `<dialog popover="manual">` window sharing `src/components/common/floating-window-controls.ts` (titlebar drag + drag-to-restore, double-click maximize, minimize to a shared bottom-left tray, maximize, native Fullscreen API with CSS fallback, close via `shadow-claw-terminal-close-request`, and shared z-index stacking). `syncTerminalPlacement()` checks `isMinimized()` and `isWindowOpen()` so navigating between routes (Pages, Chat, Tasks, Files, Settings) preserves an existing minimized or floating terminal window's state instead of unminimizing or raising it. The header WebVM toggle (`updateTerminalToggle`) is available on all routes and restores a minimized terminal on click (`toggleTerminalVisibility`), while `<shadow-claw>` keeps the window open when WebVM is disabled or unavailable so the status message remains visible. Closing (`X`) or minimizing (`_`) keeps WebVM running in the background; explicitly exiting the interactive shell process (`exit` / `Ctrl+D`) flushes workspace changes to OPFS, persists `VM_BOOT_MODE = "disabled"`, shuts down WebVM, emits `vm-terminal-closed` (`{ ok: true, exited: true, bootMode: "disabled" }`), clears and hides `<shadow-claw-terminal>`, and live-updates `<shadow-claw-webvm>` Settings UI.
- **Direct VT100/ANSI & Theme Sync:** Raw output chunks write directly to `@xterm/xterm` (`terminal.write(chunk)`) with `TERM=xterm-256color` (set by Unkernel `spawn` and v86 boot setup) and raw keystrokes from `terminal.onData` stream immediately over `vm-terminal-input`, supporting full-screen TUI editors such as `nano` and `vim`. `themeStore` automatically synchronizes the xterm light/dark palette and `--shadow-claw-font-mono` font family with the active ShadowClaw theme. `stripTerminalQuerySequences()` sanitizes unsolicited terminal queries (`CSI 6n`, `CSI c`) across chunked `hvc0` boot output, and `shadow-claw-terminal` drops unsolicited query replies (`isTerminalQueryResponse()`) while disconnected so `^[[25;5R` artifacts do not leak into the prompt.
- **Dynamic Viewport & PTY Sizing:** `fitTerminal()` (`src/components/shadow-claw-terminal/utils/fit-terminal.ts`) and `requestAnimationFrame`-coalesced `ResizeObserver` fits (`fitScreen(force)`) keep terminal columns/rows synchronized with Unkernel's PTY via `vm-terminal-resize` across normal, maximized, and fullscreen window modes.
- **Nano/Vim Key Combos & Sticky Modifiers:** `shouldPreventBrowserShortcut()` keeps `Tab` and common editor Ctrl shortcuts (`Ctrl+O`, `Ctrl+S`, `Ctrl+K`, etc.) inside the terminal while preserving clipboard copy/paste (`Ctrl+C` with selection, `Ctrl+Shift+C/V`). A special-key toolbar provides sticky **Ctrl** / **Alt** modifiers plus one-tap **Esc**, **Tab**, **^O Save**, **^X Exit**, **^W Find**, **^K Cut**, **^U Paste**, **^D**, **^Z**, **^L**, and arrow keys.

| Direction | Operation                                 | Worker Message       |
| --------- | ----------------------------------------- | -------------------- |
| Host → VM | Push OPFS files into VM `/home/user`      | `vm-workspace-sync`  |
| VM → Host | Pull VM `/home/user` changes back to OPFS | `vm-workspace-flush` |

## X11 Display Forwarding (GUI Apps)

When `VM_X11_ENABLED` is enabled (the default on Unkernel), ShadowClaw forwards X11 applications from the guest into non-modal `<dialog>` windows backed by HTML5 `<canvas>` surfaces without modifying the VM's network policy:

1. **Guest → vsock (`src/shell/x11-guest-helper.ts` & `src/shell/unkernel-vm.ts`):** `VM_X11_TRANSPORT` selects between two transports (configured in **Settings → WebVM**):
   - **`"tcp"` (Default — zero setup):** Boot readiness installs `/tmp/x11-up` and best-effort `/usr/local/bin/x11-up`, immediately starts BusyBox `nc -lk -s 127.0.0.1 -p 6000 -e kwbox vsock connect 6000`, and `createUnkernelVM()` exports `DISPLAY=127.0.0.1:0` in both `exec()` and `spawn()` shells (no `socat` package required).
   - **`"unix"` (Optional):** Safely ensures `/tmp/.X11-unix` (`1777`), exports `DISPLAY=:0` in guest shells, and bridges `/tmp/.X11-unix/X0` to `vsock` port `6000` via `socat` (installed via `sudo -n apk add --no-cache socat` on demand by `x11-up` / `/tmp/x11-up`, or started automatically at boot when `socat` is already present).
2. **Worker vsock → `MessagePort` (`src/shell/unkernel-x11-bridge.ts`):** `attachUnkernelX11Bridge()` listens on `vm.vsock.listen(6000)` and pumps each accepted connection over a dedicated `MessageChannel` (`{ type: "x11-data", data }` / `{ type: "x11-end" }`), posting the peer `MessagePort` to the main thread via `vm-x11-connection`.
3. **Lazy Rootless X Server (`src/components/shadow-claw-x11-window/`):** On the first `vm-x11-connection` event, `<shadow-claw>` lazily loads `<shadow-claw-x11-window>`, instantiates a pure-JS `node-x11` `XServer` (`x11/lib/xserver`) + `MessagePortStream`, and attaches `RootlessX11Presenter`. Normal mapped top-level X windows open in their own draggable, 8-edge resizable non-modal popover `<dialog>` sharing `src/components/common/floating-window-controls.ts` (minimize to shared tray, maximize, native/CSS fullscreen, titlebar drag/drag-to-restore, click-to-raise z-ordering, and `clampDialogToViewport` mobile bounds clamping), backed by `RootlessX11Presenter` `moveWindow()` / `resizeWindow()` / `raiseWindow()` and a `ForgetGravity` resize clear/`Expose` patch, with `@media (pointer: coarse)` 44×44 px touch targets and `env(safe-area-inset-*)` safe-area padding. Normal windows synchronize their `<canvas>` viewport coordinates back to the X11 server (`moveWindow`) so the X11 root plane matches the browser viewport 1:1. `override_redirect` and EWMH popup windows (`_NET_WM_WINDOW_TYPE_POPUP_MENU`, `_DROPDOWN_MENU`, `_MENU`, `_COMBO`, `_TOOLTIP`, `_NOTIFICATION`, `_SPLASH`, `_DND`) render chromelessly as `<div popover="manual" class="x11-popup">` (without titlebars or resize handles, with `role="menu"|"listbox"|"tooltip"|"region"` and `aria-label`) positioned at their viewport-clamped server coordinates (`clampPopupToViewport`) while preserving the parent window's `active` state, restoring focus cleanly on close, and forwarding outside pointer clicks via `injectRootPointerButton()` to dismiss toolkit pointer grabs. Its `<canvas>` (`role="application"` + `aria-label`, paired with an ARIA `role="status"` live announcement region) composites the window's mapped subtree and forwards Pointer Events (`pointerdown`, `pointermove`, `pointerup`, `pointercancel` with pointer capture and document-wide off-canvas `pointermove` tracking for apps like `xeyes`), wheel, and keyboard events (`src/components/shadow-claw-x11-window/utils/x11-key-spec.ts` keysym/modifier mapping) back to the X server. An optional **X11 Desktop Backdrop** (`VM_X11_BACKDROP`, default `false`) lets users choose whether to darken the background behind open normal X11 windows or keep ShadowClaw visible and interactive underneath.

Pointer interaction focuses the X11 canvas without showing a focus outline or touch highlight. Keyboard interaction restores the visible focus indicator. Maximized X11 windows are borderless and shadowless, including their safe-area gutters. Sites can set `--shadow-claw-x11-background` to change the area behind X11 canvases; it defaults to black.

### Launching `xeyes`

1. In **Settings → Environment → WebVM**, select and save **Boot Mode: Auto**. Unkernel and **X11 Display Forwarding (GUI apps)** (`Loopback TCP` transport) are the defaults once WebVM is enabled.
2. In **Settings → Networking**, temporarily enable **Allow full internet access** once so Alpine can fetch packages on first run (packages persist on the `kwdata` disk, so you can turn Internet Access off again afterward).
3. Open the Alpine Console (WebVM terminal) and run:

```sh
xeyes
```

Because `DISPLAY=127.0.0.1:0` and the BusyBox `nc` relay are already active at boot, Alpine's `command_not_found_handle` automatically enables `community`, installs `xeyes`, and launches it directly into a draggable non-modal browser `<dialog>` canvas. (If installing `community` packages manually via `apk add`, run `/etc/kw-apk-enable` first; if using **Unix Socket** mode, run `x11-up xeyes` or rely on `DISPLAY=:0` once `socat` is installed.)

## Sound Output (Web Audio)

When `VM_SOUND_ENABLED` is enabled (default `"true"`), ShadowClaw bridges guest ALSA/OSS audio from the Web Worker to the main thread's shared `shadow-claw/audio` layer (`AudioHost` in `src/utils/audio.ts`, routed onto the named `"vm"` bus via `PcmAudioStream` in `src/utils/audio-pcm-stream.ts`):

- **Shared Meta-Framework Audio (`shadow-claw/audio`):** `getSharedAudioHost()` manages a single lazy `AudioContext` (`globalThis.__shadowClawAudioHost`) with gesture/iOS unlock, reactive TC39 Signals (`state`, `sampleRate`, `muted`, `volume`, `unlocked`), named buses (`"system"` for notifications, `"vm"` for WebVM, plus custom app buses whose `getOutputNode()` can be tapped by direct-rendered apps such as ShadowClaw DAW), and `acquireAudioLeaderLock()` for Web Locks tab coordination. `PcmAudioStream` drives a drift-steering `AudioWorklet` (`shadow-claw-pcm`) with automatic `AudioBufferSourceNode` fallback and a 10 s pre-unlock hold buffer.
- **Unkernel (`kwsnd`):** `createUnkernelAudioBridge()` (`src/shell/unkernel-audio-bridge.ts`) passes a `SoundSink` to `sdk.createKernel({ sound })`, transferring normalized Float32 PCM chunks and `audio-state` events over a `MessagePort` (`vm-audio-connection`) and reporting `audio-queued` frame delays back to the guest (`hw:0,0` / `/dev/snd/pcmC0D0p`, `/dev/dsp`).
- **v86 (`snd-sb16` + PC Speaker):** Keeps `disable_speaker: true` on `new V86(...)` to suppress v86's DOM-only adapter while `attachV86AudioBridge()` (`src/shell/v86-audio-bridge.ts`) runs a wall-clock `dac-request-data` pull pump on `emulator.bus`, interleaves stereo `dac-send-data` chunks, forwards SB16 `mixer-*` gains and `pcspeaker-*` square-wave tones, and runs best-effort `modprobe snd-sb16 isapnp=0 port=0x220 irq=5 dma8=1 dma16=5` after login.
- **UI Controls:** **Settings → Environment → WebVM → Sound Output (Web Audio)** toggles `VM_SOUND_ENABLED` across both engines, and `<shadow-claw-terminal>` includes a header speaker control (`data-action="toggle-audio"`) that unlocks `"waiting"` audio or toggles `"vm"` bus mute.

## Agent & WebMCP VM, X11 & Terminal Tools

Agents and external WebMCP callers can inspect WebVM state, drive X11 GUI windows, interact with the live terminal session, and preview guest HTTP services via dedicated tools in `src/subsystems/tools/vm.ts` (guided by the bundled `webvm-alpine` declarative skill at `.agents/skills/webvm-alpine/SKILL.md`):

- **`vm_status`** (`src/worker/tools/vm/vm-status.ts`, read-only, headless-safe): Reports active backend (`unkernel`, `v86`, or headless), boot state, outbound networking policy/mode, X11 forwarding state, and workspace paths.
- **X11 Window Inspection & Control** (`src/worker/tools/vm/x11-tools.ts`, browser-only):
  - **`x11_list_windows`** (read-only): Lists mapped X11 windows (`windowId`, `title`, geometry, mode, active state).
  - **`x11_screenshot`** (read-only): Captures a window's composited `<canvas>` as a multimodal PNG/JPEG image block + metadata (`normalizeWebMcpToolResult` adapts image blocks for WebMCP).
  - **`x11_wait_for_window`** (read-only): Polls until a matching X11 window maps or times out.
  - **`x11_interact`** (consequential): Dispatches window-targeted `click`, `double_click`, `move`, `scroll`, `type_text`, `key_combo`, or `close` actions.
  - **Worker ↔ UI X11 RPC Bridge:** Worker tools issue `vm-x11-request` messages (`src/worker/tools/vm/x11-rpc.ts`); `<shadow-claw>` dispatches them via `handleOrchestratorX11Request` (`src/components/shadow-claw/utils/handle-orchestrator-x11-request.ts`) against `<shadow-claw-x11-window>` and replies with `vm-x11-response` via `respondX11Request` (`src/core/orchestrator/utils/operations/vm.ts`).
- **Interactive Terminal & Port Preview** (`src/worker/tools/vm/terminal-tools.ts`, `src/worker/tools/vm/vm-preview-port.ts`, browser-only):
  - **`terminal_read`** (read-only): Reads the rolling 64 KiB PTY output buffer from the active interactive terminal session.
  - **`terminal_send`** (consequential): Sends raw text or encoded special keys (`encodeTerminalKey`) to the active terminal session.
  - **`vm_preview_port`**: Fetches an HTTP preview (status, headers, body/metadata) from a localhost port running inside the guest VM.

## Configuration

| Config Key                       | Default                               | Range / Values                               | Purpose                                                                                           |
| -------------------------------- | ------------------------------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `VM_ENGINE`                      | `"unkernel"`                          | `"unkernel"`, `"v86"`                        | WebVM backend selection                                                                           |
| `VM_BOOT_MODE`                   | `"disabled"`                          | `disabled`, `auto`, `9p`, `ext2`             | Enablement & v86 image mode (`auto` lazy-boots on demand)                                         |
| `VM_UNKERNEL_ASSET_BASE_URL`     | `"https://xt-ml.github.io/unkernel/"` | HTTP(S) URL                                  | Unkernel asset server root (`/assets/v0.3.0-261130-3ef745b/`)                                     |
| `VM_UNKERNEL_NET_MODE`           | `"auto"`                              | `auto`, `gateway`, `wisp`, `packages`, `off` | Unkernel outbound networking mode (requires Internet Access)                                      |
| `VM_UNKERNEL_WISP_URL`           | `""`                                  | `ws://` or `wss://` URL                      | Optional Unkernel Wisp v1 proxy URL override                                                      |
| `VM_UNKERNEL_GATEWAY_URL`        | `""`                                  | `ws://` or `wss://` URL                      | Optional Unkernel Gateway proxy URL override                                                      |
| `VM_UNKERNEL_MEMORY_MIB`         | `"auto"`                              | `"auto"`, `256`–`2048`                       | Unkernel guest RAM allocation (`autoMemoryMiB()` or explicit MiB)                                 |
| `VM_UNKERNEL_DATA_DISK_MODE`     | `"persistent"`                        | `persistent`, `ephemeral`, `off`             | Unkernel rootfs `kwdata` ext4 data disk mode (IndexedDB, snapshot, or tmpfs-only)                 |
| `VM_UNKERNEL_DATA_DISK_SIZE_GIB` | `4`                                   | `4`–`32` GiB                                 | Virtual size of the sparse Unkernel `kwdata` ext4 disk (clamped to quota)                         |
| `VM_SOUND_ENABLED`               | `"true"`                              | `"true"`, `"false"`                          | Enable WebVM audio forwarding (`kwsnd` / `snd-sb16`) to the shared `shadow-claw/audio` `"vm"` bus |
| `VM_X11_ENABLED`                 | `"true"`                              | `"true"`, `"false"`                          | Enable Unkernel vsock X11 display forwarding to `<shadow-claw-x11-window>`                        |
| `VM_X11_BACKDROP`                | `"false"`                             | `"true"`, `"false"`                          | Optional darkened backdrop behind open X11 windows (off by default)                               |
| `VM_X11_TRANSPORT`               | `"tcp"`                               | `"tcp"`, `"unix"`                            | Unkernel X11 transport: loopback BusyBox `nc` (`127.0.0.1:0`) vs Unix socket (`:0` via `socat`)   |
| `VM_BASH_FULL_INTERNET_ACCESS`   | `"false"`                             | `"true"`, `"false"`                          | Global Internet Access toggle (Unkernel, v86, `just-bash`, `bash`, `javascript`)                  |
| `VM_BOOT_HOST`                   | `"https://xt-ml.github.io/v86/"`      | URL                                          | v86 asset server root                                                                             |
| `VM_BASH_TIMEOUT_SEC`            | `900` (15 min)                        | 1–1800                                       | Command execution timeout                                                                         |
| `VM_NETWORK_RELAY_URL`           | `"wss://relay.widgetry.org/"`         | `wisp(s)://`, `ws(s)://`, or `fetch`         | v86 network relay (auto-probes local `/ws/wisp`, falls back to relay)                             |

## Eager Boot, Lazy Worker Startup & Fallback to JS Shell

- **Config hydration before message dispatch:** `src/worker/worker.ts` buffers `latestVMStatus` and defers `vm-status` emission until IndexedDB hydration (`vmConfigReady` reading `VM_BOOT_MODE`, `VM_ENGINE`, `VM_UNKERNEL_ASSET_BASE_URL`, `VM_BOOT_HOST`, `VM_NETWORK_RELAY_URL`, `VM_BASH_FULL_INTERNET_ACCESS`, `VM_UNKERNEL_NET_MODE`, `VM_UNKERNEL_WISP_URL`, `VM_UNKERNEL_GATEWAY_URL`, `VM_UNKERNEL_MEMORY_MIB`, `VM_UNKERNEL_DATA_DISK_MODE`, `VM_UNKERNEL_DATA_DISK_SIZE_GIB`, `VM_SOUND_ENABLED`, `VM_X11_ENABLED`, and `VM_X11_TRANSPORT`) resolves (or an explicit `set-vm-mode` with `mode` arrives), preventing premature `"disabled"` status flashes and early `vm-terminal-open` or `invoke` races after a page reload. `explicitSetVmModeKeys` tracks keys supplied before hydration completes so hydrated IndexedDB values (`allowFullInternetAccess`, `unkernelNetMode`, `unkernelDataDiskMode`, `unkernelAssetBaseUrl`) are preserved and trigger a post-hydration VM reboot if needed; `set-vm-mode` messages without an explicit `mode` await `vmConfigReady`, and non-terminal setting changes defer via `pendingVMReboot` only while a command is running.
- **Boot triggers:** The worker eagerly boots on startup when persisted `VM_BOOT_MODE` is `"9p"` or `"ext2"`, and defers `"auto"` boot until the first visible `<shadow-claw-terminal>` attach or `bash` tool call. When the worker is lazily deferred (e.g., on Pages/Files routes), `openTerminalSession()` and non-disabled `setVMBootMode()` / WebVM setting updates invoke `orchestrator.ensureWorkerReady()` before posting messages.
- **Fallback:** When WebVM is disabled, JSPI is unsupported, or boot fails, the `bash` tool falls back to `just-bash` with a clear status reason.

## Declarative WebVM Kiosk Mode & Portable Recipes

Sites can declare a `webvm` section in `shadow-claw.config.json` (`src/utils/webvm-config.ts`) to boot directly into a dedicated Linux/Alpine appliance (such as an X11 GUI app or full-screen terminal) behind an accessible Kiosk Boot Overlay (`.kiosk-boot-overlay` in `src/components/shadow-claw/`):

- **Host Policy (`webvm.mode: "kiosk"`, `webvm.policy: "enforce"`):** `applyWebVMSiteConfig()` (`src/stores/utils/apply-webvm-site-config.ts`) seeds/enforces WebVM engine, memory, `diskNamespace` (`CONFIG_KEYS.VM_UNKERNEL_DISK_NAMESPACE`), display/audio settings, and two-phase networking (`network.provision` vs. `network.runtime`), while bypassing static-site worker/WebMCP deferral (`src/core/orchestrator/orchestrator.ts`).
- **Self-Healing Recipe Runner (`src/shell/vm-recipe-runner.ts`):** Because Unkernel's `net` backend is bound at `sdk.createKernel()` time, the worker (`vm-kiosk-start`) inspects `CONFIG_KEYS.VM_RECIPE_STATE`:
  1. On first boot or recipe hash change, boots into `network.provision` (e.g., zero-server `packages` mode via scoped `setVMProvisionNetworkOverride()`), stages any `/etc/apk/keys/*` signing keys from `files` first, reconciles `recipe.repositories` into `/etc/apk/repositories` (supporting shorthands like `main`, `community`, `testing`, `@testing`, pinned version mirrors such as `v3.25`, tagged lines like `@testing https://dl-cdn.alpinelinux.org/alpine/edge/testing`, and custom `@personal` repositories), installs `packages.apk` (including tagged `pkg@tag` specs), writes remaining SHA-256-verified `files`, runs `setup` and `check`, calls `syncVMDataDisk()` (`kernel.sync()`), saves `VM_RECIPE_STATE`, reboots into `network.runtime` (e.g., `off`), and launches detached `entrypoint` processes. Note: `dl-cdn.alpinelinux.org` works zero-server under `netMode: "packages"` (auto-rewritten to `http://` for `fetchRoutes()`), whereas third-party repository hosts require `netMode: "wisp"` or `"gateway"` during provisioning.
  2. On subsequent boots, starts directly in `network.runtime` (`off`) and runs `check`; if the binary is missing, performs a single bounded self-heal reboot into `network.provision` to reinstall, sync, and lock back down.
- **Locked Kiosk Surfaces, Configurable Titlebars & Escape Hatch:** `<shadow-claw-x11-window>` (`setKioskConfig()`) locks only the primary top-level window maximized and non-closable while keeping secondary dialogs and `x11-popup` menus floating; `<shadow-claw-terminal>` (`setKioskMode()`) locks maximized for terminal kiosks. `webvm.kiosk.titlebar` configures `"visible" | "hidden" | "auto-hide"` (or boolean/string shorthands), `autoHide` (supports auto-hiding even the frameless corner pill when `mode: "hidden"`), `autoHideDelayMs`, `revealOn` (`"edge"` or `"click"`, plus `revealOnEdge`), optional `title`, and per-button visibility via array or `{ audio, minimize, maximize, fullscreen, close, exit }` (`buttons: []` omits even the frameless corner pill). When `kiosk.allowExit` is `true`, `?kiosk=0`, `Ctrl+Shift+Alt+K`, or the **Open ShadowClaw** button restores the full ShadowClaw UI. A fallback page rendered inside a preview iframe can reopen the appliance with a full top-level reload, for example `<a href="/xeyes/" target="_top">Open the kiosk</a>`.
- **Portable Recipe Schema (`.well-known/schemas/webvm-recipe.v1.schema.json`):** Recipes decouple workload requirements (`target`, `requires`, `repositories`, `packages`, `files`, `env`, `workdir`, `check`, `setup`, `entrypoint`, `healthcheck`) from ShadowClaw/Unkernel internals and can be validated, imported, or exported (`shadow-claw recipe export --format dockerfile|cloud-init|devcontainer|shell`).
