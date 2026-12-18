---
name: webvm-alpine
description: "Run Linux commands, install Alpine aarch64 packages, sync workspace files, and launch X11 GUI apps safely inside ShadowClaw's Unkernel WebVM (with graceful fallback to v86, just-bash, or headless mode)."
user-invocable: true
metadata:
  allowed-tools: vm_status vm_list_apps vm_launch_app bash terminal_read terminal_send vm_preview_port x11_list_windows x11_wait_for_window x11_screenshot x11_interact read_file write_file list_files
---

# WebVM & Alpine Linux Guide

Use this workflow whenever running non-trivial shell tasks, installing packages, or launching GUI apps inside ShadowClaw.

## 1. Check the Runtime First (`vm_status`)

Always call `vm_status` before assuming Linux binaries, `apk`, or X11 are available. Do **not** probe blindly with failing shell commands.

- `runtime === "unkernel"` (`arch: "aarch64"`, `distro: "alpine"` by default or `"debian"` when selected/configured): Linux running on Unkernel Wasm. First `bash` call boots it on demand when `bootMode` is `"auto"`.
- `runtime === "v86"` (`arch: "x86"`, `distro: "alpine"`): Compatibility x86 Alpine VM without Unkernel X11 forwarding (`x11.enabled: false`).
- `runtime === "just-bash"` (`arch: "js-sandbox"`): Lightweight JS POSIX shell emulator (no `apk`, `python`, `node`, `git`, or X11). Check `vm_status.error` if WebVM failed to boot.
- `runtime === "headless"` (`arch: "host"`): Host-native OS shell under `shadow-claw agent`.

## 2. Package Management (`aarch64`)

Match commands to `vm_status.distro`:

- **`distro === "alpine"` (Default — `musl` libc):** Use `apk add --no-cache <pkg>` (never `apt` or `apt-get`). Note the architecture is **aarch64** with **musl libc** — prebuilt glibc binaries will not run natively.
- **`distro === "debian"` (`glibc`):** Use `apt-get update && apt-get install -y <pkg>` (never `apk`). Requires a Wisp or Gateway network connection when fetching Debian apt packages.
- Networking is **default-deny**: if `allowFullInternetAccess` is `false` (`netMode: "offline"`), `apk` and outbound network calls cannot reach the internet. Inform the user to enable **Settings -> Networking -> Allow full internet access** if packages are required.
- In zero-server `packages` mode, `community` repository packages require enabling community repos first:

```sh
/etc/kw-apk-enable
apk add --no-cache <pkg>
```

- Check `diskMode` (`"persistent"` vs `"ephemeral"` / `"tmpfs"`) to know whether installed packages persist across browser reloads.

## 3. Workspace Sync (`/home/user`)

- In browser mode (`unkernel`, `v86`, `just-bash`), the active conversation's OPFS workspace is exposed at `/home/user` (`workspacePath`).
- On every `bash` tool call in Unkernel, OPFS files are synced into `/home/user` before execution and flushed back afterward.
- `.git` is excluded from VM workspace sync — always use ShadowClaw's `git_*` tools for git operations.
- Prefer `read_file`, `write_file`, and `patch_file` for normal text inspection and edits instead of shell pipelines.

## 4. Launching X11 GUI Apps Safely

When `x11.enabled` is `true`, Unkernel exports `DISPLAY` (`127.0.0.1:0` for `tcp` transport, `:0` for `unix` transport) and runs `/tmp/x11-up` on boot.

Prefer `vm_list_apps` to discover installed desktop entries and `vm_launch_app` to launch by the returned `.desktop` id. These tools apply the site's launcher allow-list and report stderr when an app exits during its startup probe. Use `x11_wait_for_window` and `x11_list_windows` to confirm that the new window mapped. Apps marked `Terminal=true` run in the interactive terminal.

**Critical rule:** `bash` runs commands via non-interactive `exec` and waits for `stdout`/`stderr` pipes to close. Running `xeyes &` directly without closing stdio **will hang `bash` until timeout**.

Always detach `stdin`, `stdout`, and `stderr` when starting a background GUI app:

```sh
nohup xeyes >/tmp/xeyes.log 2>&1 </dev/null &
sleep 1
```

If an X11 app fails to connect to `DISPLAY`:

1. Verify `vm_status` reports `x11.enabled === true`.
2. Ensure the guest relay is running (`/tmp/x11-up` or `/usr/local/bin/x11-up`).
3. Inspect `/tmp/<app>.log` for errors.

### Verifying & Interacting with X11 Windows

- Launch a GUI app detached, then call `x11_wait_for_window` (e.g. `title_contains: "xeyes"`) instead of blind `sleep` loops.
- Call `x11_list_windows` to inspect mapped windows (`windowId`, `title`, `width`, `height`, `mode`, `active`).
- Call `x11_screenshot` (optionally targeting `window_id` and `max_width` / `max_height`) to inspect the rendered UI visually, or pass `save_path` (e.g. `"screenshots/app.png"`) to save to OPFS.
- Call `x11_interact` (`click`, `double_click`, `move`, `scroll`, `type_text`, `key_combo`, `close`) using window-local `(x, y)` coordinates, then re-capture with `x11_screenshot` to verify the UI updated.

### Interactive Terminal PTY (`terminal_read` & `terminal_send`)

- When the user has an interactive Alpine terminal open (`<shadow-claw-terminal>`), use `terminal_read` to inspect recent PTY lines and `terminal_send` (`data`, `press_enter`, `keys` like `["ctrl+c"]` or `["esc"]`) to drive TUI tools (`vim`, `htop`, REPLs) that non-interactive `bash` cannot control.

### Guest HTTP Port Preview (`vm_preview_port`)

- After starting a detached local web server inside Unkernel (e.g., `python3 -m http.server 8000` or Vite on `127.0.0.1:8000`), call `vm_preview_port` (`port: 8000`) to fetch the response over loopback, save it to OPFS, and open it in ShadowClaw's viewer without running a nested browser in X11.

## 5. Graceful Degradation

- If `runtime === "just-bash"`, stick to the 83 built-in POSIX/JS commands (`awk`, `sed`, `grep`, `jq`, `find`, etc.) or `javascript` / `fetch_url` tools, and clearly note when a task requires enabling WebVM in **Settings -> Environment -> WebVM**.
- In `headless` mode, operate against the host workspace directly and avoid browser-only X11 expectations.
