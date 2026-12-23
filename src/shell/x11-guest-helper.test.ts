import {
  DEFAULT_X11_TRANSPORT,
  X11_GUEST_BIN_HELPER_PATH,
  X11_GUEST_HELPER_PATH,
  X11_SOCKET_PATH,
  X11_TCP_PORT,
  buildX11GuestBootSetupCmd,
  buildX11GuestHelperScript,
  getX11DisplayForTransport,
  normalizeX11Transport,
} from "./x11-guest-helper.js";

describe("x11-guest-helper", () => {
  it("exports expected paths, transport defaults, normalizer, and DISPLAY helpers", () => {
    expect(X11_GUEST_HELPER_PATH).toBe("/tmp/x11-up");
    expect(X11_GUEST_BIN_HELPER_PATH).toBe("/usr/local/bin/x11-up");
    expect(X11_SOCKET_PATH).toBe("/tmp/.X11-unix/X0");
    expect(X11_TCP_PORT).toBe(6000);
    expect(DEFAULT_X11_TRANSPORT).toBe("tcp");

    expect(normalizeX11Transport("unix")).toBe("unix");
    expect(normalizeX11Transport("tcp")).toBe("tcp");
    expect(normalizeX11Transport("invalid")).toBe("tcp");
    expect(normalizeX11Transport(undefined)).toBe("tcp");

    expect(getX11DisplayForTransport("tcp")).toBe("127.0.0.1:0");
    expect(getX11DisplayForTransport("unix")).toBe(":0");
  });

  it("builds default tcp helper script using BusyBox nc without socat", () => {
    const script = buildX11GuestHelperScript(6000);
    expect(script.startsWith("#!/bin/sh\n")).toBe(true);
    expect(script).toContain(
      "nc -lk -s 127.0.0.1 -p 6000 -e kwbox vsock connect 6000 </dev/null >/tmp/x11-relay.log 2>&1 &",
    );
    expect(script).not.toContain("socat");
    expect(script).toContain("export DISPLAY=127.0.0.1:0");
    expect(script).toContain('export GSK_RENDERER="${GSK_RENDERER:-cairo}"');
    expect(script).toContain(
      'export GDK_CORE_DEVICE_EVENTS="${GDK_CORE_DEVICE_EVENTS:-1}"',
    );
    expect(script).toContain('export NO_AT_BRIDGE="${NO_AT_BRIDGE:-1}"');
    expect(script).not.toContain("\n  sleep 0.05\n");
    expect(script).toContain("/proc/net/tcp");
    expect(script).toContain("1770");
    expect(script).toContain('exec "$@"');

    const customPortScript = buildX11GuestHelperScript(6010, "tcp");
    expect(customPortScript).toContain(
      "nc -lk -s 127.0.0.1 -p 6000 -e kwbox vsock connect 6010 </dev/null >/tmp/x11-relay.log 2>&1 &",
    );
  });

  it("builds unix helper script with safe /tmp/.X11-unix creation, sudo apk socat, and DISPLAY=:0", () => {
    const script = buildX11GuestHelperScript(6000, "unix");
    expect(script.startsWith("#!/bin/sh\n")).toBe(true);
    expect(script).toContain(
      "[ -d /tmp/.X11-unix ] || (mkdir -p /tmp/.X11-unix && chmod 1777 /tmp/.X11-unix)",
    );
    expect(script).toContain('if [ "$(id -u)" != 0 ]');
    expect(script).toContain("sudo -n apk add --no-cache socat");
    expect(script).toContain("apk add --no-cache socat");
    expect(script).toContain(
      'socat -b 65536 UNIX-LISTEN:/tmp/.X11-unix/X0,fork,mode=777 EXEC:"kwbox vsock connect 6000" </dev/null >/tmp/x11-relay.log 2>&1 &',
    );
    expect(script).toContain("export DISPLAY=:0");
    expect(script).toContain('export GSK_RENDERER="${GSK_RENDERER:-cairo}"');
    expect(script).toContain(
      'export GDK_CORE_DEVICE_EVENTS="${GDK_CORE_DEVICE_EVENTS:-1}"',
    );
    expect(script).toContain('export NO_AT_BRIDGE="${NO_AT_BRIDGE:-1}"');
    expect(script).toContain('exec "$@"');

    const customPortScript = buildX11GuestHelperScript(6010, "unix");
    expect(customPortScript).toContain('EXEC:"kwbox vsock connect 6010"');
  });

  it("validates vsock port across transports", () => {
    expect(() => buildX11GuestHelperScript(-1)).toThrow(RangeError);
    expect(() => buildX11GuestHelperScript(NaN)).toThrow(RangeError);
    expect(() => buildX11GuestHelperScript(0)).toThrow(RangeError);
    expect(() => buildX11GuestHelperScript(0xffffffff)).toThrow(RangeError);
  });

  it("builds boot setup command installing /tmp/x11-up and /usr/local/bin/x11-up for tcp and unix", () => {
    const tcpCmd = buildX11GuestBootSetupCmd(6000);
    expect(tcpCmd).toContain("/tmp/x11-up");
    expect(tcpCmd).toContain("chmod +x /tmp/x11-up");
    expect(tcpCmd).toContain(
      "sudo -n install -m 755 /tmp/x11-up /usr/local/bin/x11-up 2>/dev/null || install -m 755 /tmp/x11-up /usr/local/bin/x11-up 2>/dev/null || true",
    );
    expect(tcpCmd).not.toContain("command -v socat");
    expect(tcpCmd).toContain("&& /tmp/x11-up");

    const unixCmd = buildX11GuestBootSetupCmd(6000, "unix");
    expect(unixCmd).toContain(
      "[ -d /tmp/.X11-unix ] || (mkdir -p /tmp/.X11-unix && chmod 1777 /tmp/.X11-unix)",
    );
    expect(unixCmd).toContain("chmod +x /tmp/x11-up");
    expect(unixCmd).toContain("/usr/local/bin/x11-up");
    expect(unixCmd).toContain(
      "(command -v socat >/dev/null 2>&1 && /tmp/x11-up || true)",
    );
  });
});
