// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 ShadowClaw contributors

import { base64 } from "../utils/base64.js";
import { DEFAULT_X11_VSOCK_PORT } from "./unkernel-x11-bridge.js";

export type X11Transport = "tcp" | "unix";

export const DEFAULT_X11_TRANSPORT: X11Transport = "tcp";
export const X11_GUEST_HELPER_PATH = "/tmp/x11-up";
export const X11_GUEST_BIN_HELPER_PATH = "/usr/local/bin/x11-up";
export const X11_SOCKET_PATH = "/tmp/.X11-unix/X0";
export const X11_TCP_PORT = 6000;

const UNIX_DIR_ENSURE_CMD =
  "[ -d /tmp/.X11-unix ] || (mkdir -p /tmp/.X11-unix && chmod 1777 /tmp/.X11-unix)";

export function normalizeX11Transport(value: unknown): X11Transport {
  return value === "unix" ? "unix" : DEFAULT_X11_TRANSPORT;
}

export function getX11DisplayForTransport(transport: X11Transport): string {
  return transport === "unix" ? ":0" : "127.0.0.1:0";
}

function normalizePort(vsockPort: number): number {
  if (
    !Number.isInteger(vsockPort) ||
    vsockPort <= 0 ||
    vsockPort >= 0xffffffff
  ) {
    throw new RangeError(`Invalid X11 vsock port: ${String(vsockPort)}`);
  }
  return vsockPort;
}

/**
 * Generates the POSIX shell script placed at /tmp/x11-up (and best-effort
 * /usr/local/bin/x11-up) inside the Unkernel guest to bridge X11 traffic to
 * host vsock via either BusyBox nc loopback TCP ("tcp", default) or socat Unix
 * socket ("unix").
 */
export function buildX11GuestHelperScript(
  vsockPort = DEFAULT_X11_VSOCK_PORT,
  transport: X11Transport = DEFAULT_X11_TRANSPORT,
): string {
  const port = normalizePort(vsockPort);
  const resolvedTransport = normalizeX11Transport(transport);

  if (resolvedTransport === "unix") {
    return `#!/bin/sh
set -e
${UNIX_DIR_ENSURE_CMD}

if ! command -v socat >/dev/null 2>&1; then
  if [ "$(id -u)" != 0 ] && command -v sudo >/dev/null 2>&1; then
    apk_install_cmd="sudo -n apk add --no-cache socat"
  else
    apk_install_cmd="apk add --no-cache socat"
  fi
  if $apk_install_cmd >/dev/null 2>&1; then
    :
  else
    echo "socat is required for Unix socket X11 forwarding. Enable Internet Access in Settings -> Networking and run: /etc/kw-apk-enable && apk add socat" >&2
    exit 1
  fi
fi

relay_running=0
if [ -f /tmp/x11-relay.pid ]; then
  pid=$(cat /tmp/x11-relay.pid 2>/dev/null || true)
  if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null && [ -S ${X11_SOCKET_PATH} ]; then
    relay_running=1
  fi
fi

if [ "$relay_running" -eq 0 ]; then
  rm -f ${X11_SOCKET_PATH} /tmp/x11-relay.pid
  socat -b 65536 UNIX-LISTEN:${X11_SOCKET_PATH},fork,mode=777 EXEC:"kwbox vsock connect ${port}" </dev/null >/tmp/x11-relay.log 2>&1 &
  echo $! > /tmp/x11-relay.pid
  i=0
  while [ ! -S ${X11_SOCKET_PATH} ] && [ $i -lt 50 ]; do
    i=$((i + 1))
    sleep 0.05
  done
fi

export DISPLAY=:0
export GSK_RENDERER="\${GSK_RENDERER:-cairo}"
export GDK_CORE_DEVICE_EVENTS="\${GDK_CORE_DEVICE_EVENTS:-1}"
export NO_AT_BRIDGE="\${NO_AT_BRIDGE:-1}"
if [ $# -gt 0 ]; then
  exec "$@"
fi
`;
  }

  return `#!/bin/sh
set -e

relay_running=0
if [ -f /tmp/x11-relay.pid ]; then
  pid=$(cat /tmp/x11-relay.pid 2>/dev/null || true)
  if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
    relay_running=1
  fi
fi

if [ "$relay_running" -eq 0 ]; then
  rm -f /tmp/x11-relay.pid
  nc -lk -s 127.0.0.1 -p ${X11_TCP_PORT} -e kwbox vsock connect ${port} </dev/null >/tmp/x11-relay.log 2>&1 &
  echo $! > /tmp/x11-relay.pid
  i=0
  while [ $i -lt 10 ] && ! grep -qi ':1770 ' /proc/net/tcp 2>/dev/null; do
    i=$((i + 1))
    sleep 0.01
  done
fi

export DISPLAY=127.0.0.1:0
export GSK_RENDERER="\${GSK_RENDERER:-cairo}"
export GDK_CORE_DEVICE_EVENTS="\${GDK_CORE_DEVICE_EVENTS:-1}"
export NO_AT_BRIDGE="\${NO_AT_BRIDGE:-1}"
if [ $# -gt 0 ]; then
  exec "$@"
fi
`;
}

/**
 * Generates a fast, offline-safe boot setup command that installs /tmp/x11-up
 * (and best-effort /usr/local/bin/x11-up) and starts the loopback TCP relay
 * immediately via built-in BusyBox nc (or starts Unix relay when socat is
 * already installed).
 */
export function buildX11GuestBootSetupCmd(
  vsockPort = DEFAULT_X11_VSOCK_PORT,
  transport: X11Transport = DEFAULT_X11_TRANSPORT,
): string {
  const resolvedTransport = normalizeX11Transport(transport);
  const script = buildX11GuestHelperScript(vsockPort, resolvedTransport);
  const b64 = base64(new TextEncoder().encode(script));
  const installBinCmd = `(sudo -n install -m 755 ${X11_GUEST_HELPER_PATH} ${X11_GUEST_BIN_HELPER_PATH} 2>/dev/null || install -m 755 ${X11_GUEST_HELPER_PATH} ${X11_GUEST_BIN_HELPER_PATH} 2>/dev/null || true)`;

  if (resolvedTransport === "unix") {
    return `${UNIX_DIR_ENSURE_CMD} && printf '%s' '${b64}' | base64 -d > ${X11_GUEST_HELPER_PATH} && chmod +x ${X11_GUEST_HELPER_PATH} && ${installBinCmd} && (command -v socat >/dev/null 2>&1 && ${X11_GUEST_HELPER_PATH} || true)`;
  }

  return `printf '%s' '${b64}' | base64 -d > ${X11_GUEST_HELPER_PATH} && chmod +x ${X11_GUEST_HELPER_PATH} && ${installBinCmd} && ${X11_GUEST_HELPER_PATH}`;
}
