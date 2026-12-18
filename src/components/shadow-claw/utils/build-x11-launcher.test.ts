import { jest } from "@jest/globals";

import { buildX11Launcher } from "./build-x11-launcher.js";

function makeEvents() {
  const listeners = new Map<string, Set<(p: any) => void>>();
  return {
    on: (ev: string, cb: (p: any) => void) => {
      if (!listeners.has(ev)) listeners.set(ev, new Set());
      listeners.get(ev)!.add(cb);
    },
    off: (ev: string, cb: (p: any) => void) => listeners.get(ev)?.delete(cb),
    emit: (ev: string, payload?: any) => {
      for (const cb of [...(listeners.get(ev) ?? [])]) cb(payload);
    },
  };
}

function setup(overrides: Record<string, any> = {}) {
  const events = makeEvents();
  const store = {
    listDesktopApps: jest.fn(async () => []),
    launchDesktopApp: jest.fn(async () => ({ ok: true, id: "x" })),
    readDesktopAppIcon: jest.fn(async () => null),
  };
  const requestDialog = jest.fn(async () => true);
  const openTerminal = jest.fn();
  const sendTerminalInput = jest.fn();
  const built = buildX11Launcher({
    store: store as any,
    events,
    requestDialog,
    openTerminal,
    sendTerminalInput,
    showIcons: false,
    terminalWaitMs: 50,
    ...overrides,
  });
  return {
    built,
    store,
    events,
    requestDialog,
    openTerminal,
    sendTerminalInput,
  };
}

describe("buildX11Launcher", () => {
  it("delegates handler calls to the store", async () => {
    const { built, store } = setup();
    await built.handler.list();
    await built.handler.launch("a.desktop");
    await built.handler.icon("a");
    expect(store.listDesktopApps).toHaveBeenCalled();
    expect(store.launchDesktopApp).toHaveBeenCalledWith("a.desktop");
    expect(store.readDesktopAppIcon).toHaveBeenCalledWith("a");
    expect(built.options.showIcons).toBe(false);
  });

  it("shows stderr in an info dialog on launch failure", async () => {
    const { built, requestDialog } = setup();
    await built.options.onError!(
      {
        ok: false,
        id: "a.desktop",
        name: "App",
        exitCode: 2,
        stderr: "line1\nline2",
        error: "App exited with code 2.",
      },
      { id: "a.desktop", name: "App" } as any,
    );
    expect(requestDialog).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "App failed to start",
        mode: "info",
        details: ["line1", "line2"],
        message: "App exited with code 2.",
      }),
    );
  });

  it("opens the terminal and sends the command once it is ready", async () => {
    const { built, events, openTerminal, sendTerminalInput } = setup();
    const pending = built.options.onNeedTerminal!(
      { ok: true, id: "top.desktop", mode: "terminal", command: "top" },
      { id: "top.desktop", name: "Top" } as any,
    );
    expect(openTerminal).toHaveBeenCalled();
    events.emit("vm-terminal-opened", { ok: true });
    await pending;
    expect(sendTerminalInput).toHaveBeenCalledWith("top\r");
  });

  it("reports a terminal readiness timeout instead of sending lost input", async () => {
    const { built, requestDialog, sendTerminalInput } = setup();
    await built.options.onNeedTerminal!(
      { ok: true, id: "top.desktop", mode: "terminal", command: "top" },
      { id: "top.desktop", name: "Top" } as any,
    );
    expect(sendTerminalInput).not.toHaveBeenCalled();
    expect(requestDialog).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Terminal unavailable",
        message: "The terminal did not become ready, so Top was not started.",
        mode: "info",
      }),
    );
  });
});
