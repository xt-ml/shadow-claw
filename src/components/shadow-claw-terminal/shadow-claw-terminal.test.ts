import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { jest } from "@jest/globals";

const createEventBus = () => {
  const listeners = new Map<string, Set<(payload: any) => void>>();

  return {
    on(event: string, callback: (payload: any) => void) {
      if (!listeners.has(event)) {
        listeners.set(event, new Set());
      }

      listeners.get(event)?.add(callback);
    },
    off(event: string, callback: (payload: any) => void) {
      listeners.get(event)?.delete(callback);
    },
    emit(event: string, payload: any) {
      listeners.get(event)?.forEach((callback) => callback(payload));
    },
  };
};

const mockOpenTerminalSession = jest.fn();
const mockSendTerminalInput = jest.fn();
const mockCloseTerminalSession = jest.fn();
const mockResizeTerminalSession = jest.fn();

jest.unstable_mockModule(
  "../../core/orchestrator/utils/operations/vm.js",
  () => ({
    openTerminalSession: mockOpenTerminalSession,
    sendTerminalInput: mockSendTerminalInput,
    closeTerminalSession: mockCloseTerminalSession,
    resizeTerminalSession: mockResizeTerminalSession,
    requestVMApps: jest.fn(),
    syncTerminalWorkspace: jest.fn(),
    flushTerminalWorkspace: jest.fn(),
    answerUserPrompt: jest.fn(),
    relaunchWebVMKiosk: jest.fn(),
    setVMBootMode: jest.fn(),
    setVMBootHost: jest.fn(),
    setVMNetworkRelayURL: jest.fn(),
    stageFilesToVM: jest.fn(),
    startWebVMKiosk: jest.fn(),
  }),
);

const { ShadowClawTerminal } = await import("./shadow-claw-terminal.js");

function createOrchestratorStub(initialStatus: any) {
  const events = createEventBus();

  mockOpenTerminalSession.mockImplementation(() => {
    if (initialStatus?.error) {
      events.emit("vm-terminal-error", { error: initialStatus.error });
      return;
    }
    events.emit("vm-status", {
      ready: true,
      booting: false,
      bootAttempted: true,
      error: null,
    });
    events.emit("vm-terminal-opened", { ok: true });
  });

  return {
    events,
    vmStatus: initialStatus ? { ...initialStatus } : undefined,
  };
}

describe("shadow-claw-terminal", () => {
  let originalRequestAnimationFrame: typeof globalThis.requestAnimationFrame;
  let originalCancelAnimationFrame: typeof globalThis.cancelAnimationFrame;

  beforeEach(() => {
    jest.clearAllMocks();
    document.body.innerHTML = "";

    originalRequestAnimationFrame = globalThis.requestAnimationFrame;
    originalCancelAnimationFrame = globalThis.cancelAnimationFrame;

    globalThis.requestAnimationFrame = (callback) => {
      callback(0);
      return 1;
    };

    globalThis.cancelAnimationFrame = () => {};
  });

  afterEach(() => {
    if (originalRequestAnimationFrame) {
      globalThis.requestAnimationFrame = originalRequestAnimationFrame;
    }

    if (originalCancelAnimationFrame) {
      globalThis.cancelAnimationFrame = originalCancelAnimationFrame;
    }
  });

  it("registers the custom element", () => {
    expect(customElements.get("shadow-claw-terminal")).toBe(ShadowClawTerminal);
  });

  it("mounts xterm.js in the screen, preserves raw ANSI output, and forwards raw keystrokes", async () => {
    const orchestrator = createOrchestratorStub({
      ready: false,
      booting: false,
      bootAttempted: false,
      error: null,
    });

    const element = new ShadowClawTerminal();
    element.orchestrator = orchestrator;
    document.body.appendChild(element);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(mockOpenTerminalSession).toHaveBeenCalledWith(
      orchestrator,
      "br:main",
    );

    const screen = element.shadowRoot?.querySelector('[data-role="screen"]');
    expect(screen?.querySelector(".xterm")).not.toBeNull();
    expect(element.shadowRoot?.querySelector('[data-role="input"]')).toBeNull();

    // Preserves ANSI escape sequences without stripping them
    const ansi = "\x1b[?1049h\x1b[2J\x1b[1;1HGNU nano 8.2";
    orchestrator.events.emit("vm-terminal-output", { chunk: ansi });
    expect((element as any).terminal.writtenChunks).toContain(ansi);

    // Raw keystrokes from xterm.js onData are sent straight to the worker
    (element as any).terminal._emitData("ls -la\r");
    expect(mockSendTerminalInput).toHaveBeenCalledWith(
      orchestrator,
      "ls -la\r",
    );

    (element as any).terminal._emitData("\x1b[A");
    expect(mockSendTerminalInput).toHaveBeenCalledWith(orchestrator, "\x1b[A");

    document.body.removeChild(element);
  });

  it("drops unsolicited terminal query replies before vm-terminal-opened and preserves sticky modifiers afterward", async () => {
    const orchestrator = createOrchestratorStub({
      ready: false,
      booting: true,
      bootAttempted: true,
      error: null,
    });
    // Simulate boot transcript phase before vm-terminal-opened arrives
    mockOpenTerminalSession.mockImplementationOnce(() => {});

    const element = new ShadowClawTerminal();
    element.orchestrator = orchestrator;
    document.body.appendChild(element);
    await new Promise((resolve) => setTimeout(resolve, 0));

    (element as any).terminal._emitData("\x1b[25;5R");
    expect(mockSendTerminalInput).not.toHaveBeenCalled();

    orchestrator.events.emit("vm-terminal-opened", { ok: true });
    (element as any).toggleModifier("ctrl");
    (element as any).terminal._emitData("\x1b[25;5R");
    expect(mockSendTerminalInput).toHaveBeenCalledWith(
      orchestrator,
      "\x1b[25;5R",
    );
    expect((element as any).modifiers.ctrl).toBe(true);

    document.body.removeChild(element);
  });

  it("supports sticky Ctrl and Alt modifier buttons for keystrokes like Ctrl+W and Alt+U", async () => {
    const orchestrator = createOrchestratorStub({
      ready: true,
      booting: false,
      bootAttempted: true,
      error: null,
    });

    const element = new ShadowClawTerminal();
    element.orchestrator = orchestrator;
    document.body.appendChild(element);
    await new Promise((resolve) => setTimeout(resolve, 0));

    const ctrlBtn = element.shadowRoot?.querySelector(
      '[data-modifier="ctrl"]',
    ) as HTMLButtonElement | null;
    const altBtn = element.shadowRoot?.querySelector(
      '[data-modifier="alt"]',
    ) as HTMLButtonElement | null;

    expect(ctrlBtn).not.toBeNull();
    expect(altBtn).not.toBeNull();
    expect(ctrlBtn?.getAttribute("aria-pressed")).toBe("false");
    expect(altBtn?.getAttribute("aria-pressed")).toBe("false");

    // Arm Ctrl, send 'w' -> sends \x17 and auto-disarms Ctrl
    ctrlBtn!.click();
    expect(ctrlBtn?.getAttribute("aria-pressed")).toBe("true");
    (element as any).terminal._emitData("w");
    expect(mockSendTerminalInput).toHaveBeenCalledWith(orchestrator, "\x17");
    expect(ctrlBtn?.getAttribute("aria-pressed")).toBe("false");

    // Next plain key is unmodified
    (element as any).terminal._emitData("q");
    expect(mockSendTerminalInput).toHaveBeenCalledWith(orchestrator, "q");

    // Arm Alt, send 'u' -> sends \x1bu and auto-disarms Alt
    altBtn!.click();
    expect(altBtn?.getAttribute("aria-pressed")).toBe("true");
    (element as any).terminal._emitData("u");
    expect(mockSendTerminalInput).toHaveBeenCalledWith(orchestrator, "\x1bu");
    expect(altBtn?.getAttribute("aria-pressed")).toBe("false");

    document.body.removeChild(element);
  });

  it("sends Nano/Vim special key combos from toolbar buttons and keeps terminal focused", async () => {
    const orchestrator = createOrchestratorStub({
      ready: true,
      booting: false,
      bootAttempted: true,
      error: null,
    });

    const element = new ShadowClawTerminal();
    element.orchestrator = orchestrator;
    document.body.appendChild(element);
    await new Promise((resolve) => setTimeout(resolve, 0));

    const term = (element as any).terminal;
    const focusSpy = jest.spyOn(term, "focus");

    const expected: Array<[string, string]> = [
      ["esc", "\x1b"],
      ["tab", "\t"],
      ["ctrl-o", "\x0f"],
      ["ctrl-x", "\x18"],
      ["ctrl-w", "\x17"],
      ["ctrl-k", "\x0b"],
      ["ctrl-u", "\x15"],
      ["ctrl-d", "\x04"],
      ["ctrl-z", "\x1a"],
      ["ctrl-l", "\x0c"],
      ["arrow-up", "\x1b[A"],
      ["arrow-down", "\x1b[B"],
      ["arrow-left", "\x1b[D"],
      ["arrow-right", "\x1b[C"],
    ];

    for (const [keyId, bytes] of expected) {
      const btn = element.shadowRoot?.querySelector(
        `[data-key="${keyId}"]`,
      ) as HTMLButtonElement | null;
      expect(btn).not.toBeNull();
      expect(btn?.disabled).toBe(false);
      btn!.click();
      expect(mockSendTerminalInput).toHaveBeenCalledWith(orchestrator, bytes);
    }

    expect(focusSpy).toHaveBeenCalledTimes(expected.length);

    document.body.removeChild(element);
  });

  it("handles browser shortcut overrides cleanly while allowing copy on selection", async () => {
    const orchestrator = createOrchestratorStub({
      ready: true,
      booting: false,
      bootAttempted: true,
      error: null,
    });

    const element = new ShadowClawTerminal();
    element.orchestrator = orchestrator;
    document.body.appendChild(element);
    await new Promise((resolve) => setTimeout(resolve, 0));

    const term = (element as any).terminal;

    const preventCtrlO = jest.fn();
    expect(
      term._invokeKeyEvent({
        type: "keydown",
        key: "o",
        ctrlKey: true,
        preventDefault: preventCtrlO,
      }),
    ).toBe(true);
    expect(preventCtrlO).toHaveBeenCalledTimes(1);

    const preventTab = jest.fn();
    expect(
      term._invokeKeyEvent({
        type: "keydown",
        key: "Tab",
        preventDefault: preventTab,
      }),
    ).toBe(true);
    expect(preventTab).toHaveBeenCalledTimes(1);

    // Without selection, Ctrl+C passes to xterm as interrupt (\x03)
    term.selection = "";
    const preventCtrlC = jest.fn();
    expect(
      term._invokeKeyEvent({
        type: "keydown",
        key: "c",
        ctrlKey: true,
        preventDefault: preventCtrlC,
      }),
    ).toBe(true);

    // With selection, Ctrl+C lets browser copy cleanly
    term.selection = "selected text";
    expect(
      term._invokeKeyEvent({
        type: "keydown",
        key: "c",
        ctrlKey: true,
        preventDefault: preventCtrlC,
      }),
    ).toBe(false);

    document.body.removeChild(element);
  });

  it("syncs PTY resize on session open and window maximize toggle, keeps Ctrl+C and Clear in bottom toolbar, and clears/interrupts cleanly", async () => {
    const orchestrator = createOrchestratorStub({
      ready: true,
      booting: false,
      bootAttempted: true,
      error: null,
    });

    const element = new ShadowClawTerminal();
    element.orchestrator = orchestrator;
    document.body.appendChild(element);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(
      element.shadowRoot?.querySelector('[data-action="expand"]'),
    ).toBeNull();

    const keysBar = element.shadowRoot?.querySelector('[data-role="keys"]');
    expect(keysBar?.querySelector('[data-action="interrupt"]')).not.toBeNull();
    expect(keysBar?.querySelector('[data-action="clear"]')).not.toBeNull();

    expect(mockResizeTerminalSession).toHaveBeenCalledWith(
      orchestrator,
      expect.any(Number),
      expect.any(Number),
    );

    mockResizeTerminalSession.mockClear();
    (element as any).terminal.resize(100, 32);
    await new Promise((resolve) => setTimeout(resolve, 75));
    expect(mockResizeTerminalSession).toHaveBeenCalledWith(
      orchestrator,
      100,
      32,
    );

    const maxBtn = element.shadowRoot?.querySelector(
      '[data-action="maximize"]',
    ) as HTMLButtonElement | null;
    const dialog = element.shadowRoot?.querySelector(
      "dialog.terminal-dialog",
    ) as HTMLDialogElement | null;
    expect(dialog).not.toBeNull();
    expect(maxBtn?.getAttribute("aria-pressed")).toBe("false");
    maxBtn!.click();
    expect(maxBtn?.getAttribute("aria-pressed")).toBe("true");
    expect(dialog?.classList.contains("terminal-dialog--maximized")).toBe(true);
    maxBtn!.click();
    expect(maxBtn?.getAttribute("aria-pressed")).toBe("false");
    expect(dialog?.classList.contains("terminal-dialog--maximized")).toBe(
      false,
    );

    orchestrator.events.emit("vm-terminal-output", { chunk: "one\n" });
    const termClearSpy = jest.spyOn((element as any).terminal, "clear");
    element.clearOutput();
    expect(termClearSpy).toHaveBeenCalledTimes(1);

    element.interrupt();
    expect(mockSendTerminalInput).toHaveBeenCalledWith(orchestrator, "\u0003");

    document.body.removeChild(element);
  });

  it("shows boot failure state and keeps action buttons disabled", async () => {
    const orchestrator = createOrchestratorStub({
      ready: false,
      booting: false,
      bootAttempted: true,
      error: "Assets not found",
    });

    const element = new ShadowClawTerminal();
    element.orchestrator = orchestrator;
    document.body.appendChild(element);
    await new Promise((resolve) => setTimeout(resolve, 0));

    const status = element.shadowRoot?.querySelector('[data-role="status"]');
    const escBtn = element.shadowRoot?.querySelector(
      '[data-key="esc"]',
    ) as HTMLButtonElement | null;
    const interruptBtn = element.shadowRoot?.querySelector(
      '[data-action="interrupt"]',
    ) as HTMLButtonElement | null;

    expect(status?.textContent).toContain("Assets not found");
    expect(escBtn?.disabled).toBe(true);
    expect(interruptBtn?.disabled).toBe(true);
    expect(mockOpenTerminalSession).not.toHaveBeenCalled();

    document.body.removeChild(element);
  });

  it("opens terminal when VM leaves disabled state and starts booting", async () => {
    const events = createEventBus();
    const orchestrator: any = {
      events,
      vmStatus: {
        ready: false,
        booting: false,
        bootAttempted: true,
        error: "WebVM is disabled. Enable it in Settings to use WebVM.",
      },
    };

    const element = new ShadowClawTerminal();
    element.orchestrator = orchestrator;
    document.body.appendChild(element);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(mockOpenTerminalSession).not.toHaveBeenCalled();
    expect(
      element.shadowRoot?.querySelector('[data-role="status"]')?.textContent,
    ).toContain("Enable it in Settings to use WebVM");

    const link = element.shadowRoot?.querySelector<HTMLAnchorElement>(
      '[data-role="status"] a',
    );
    expect(link?.textContent).toBe("Enable it in Settings to use WebVM");
    expect(link?.getAttribute("href")).toBe("/settings#webvm");
    const onNavigate = jest.fn();
    document.addEventListener("shadow-claw-navigate", onNavigate);
    link?.click();
    expect(onNavigate).toHaveBeenCalledWith(
      expect.objectContaining({
        detail: { page: "settings", anchor: "webvm" },
      }),
    );
    document.removeEventListener("shadow-claw-navigate", onNavigate);

    orchestrator.events.emit("vm-status", {
      ready: false,
      booting: true,
      bootAttempted: true,
      error: null,
    });

    expect(mockOpenTerminalSession).toHaveBeenCalledTimes(1);
    expect(
      element.shadowRoot?.querySelector('[data-role="status"] a'),
    ).toBeNull();

    document.body.removeChild(element);
  });

  it("reconnects terminal after mode switch closes previous session", async () => {
    const orchestrator = createOrchestratorStub({
      ready: false,
      booting: true,
      bootAttempted: true,
      error: null,
    });

    const element = new ShadowClawTerminal();
    element.orchestrator = orchestrator;
    document.body.appendChild(element);
    await new Promise((resolve) => setTimeout(resolve, 0));

    orchestrator.events.emit("vm-terminal-closed", { ok: true });
    orchestrator.events.emit("vm-status", {
      ready: true,
      booting: false,
      bootAttempted: true,
      error: null,
    });

    expect(mockOpenTerminalSession).toHaveBeenCalledTimes(2);
    const status = element.shadowRoot?.querySelector('[data-role="status"]');
    expect(status?.textContent).toContain("Connected to Alpine WebVM");

    orchestrator.events.emit("vm-status", {
      ready: true,
      booting: false,
      bootAttempted: true,
      engine: "unkernel",
      mode: "9p",
      error: null,
    });
    expect(status?.textContent).toBe("Connected to Alpine WebVM (Unkernel)");

    document.body.removeChild(element);
  });

  it("handles hidden buffer flush, ensureConnected unhide, and cleans up on disconnect", async () => {
    const orchestrator = createOrchestratorStub({
      ready: false,
      booting: true,
    });
    mockOpenTerminalSession.mockImplementation(() => {});

    const element = new ShadowClawTerminal();
    element.orchestrator = orchestrator;
    element.hidden = true;
    document.body.appendChild(element);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(mockOpenTerminalSession).not.toHaveBeenCalled();
    orchestrator.events.emit("vm-terminal-output", { chunk: "early boot\r\n" });

    element.hidden = false;
    element.ensureConnected();
    expect(mockOpenTerminalSession).toHaveBeenCalledTimes(1);
    expect((element as any).terminal.writtenChunks).toContain("early boot\r\n");

    const term = (element as any).terminal;
    document.body.removeChild(element);
    expect(term.disposed).toBe(true);
    expect(mockCloseTerminalSession).toHaveBeenCalledTimes(1);
  });

  it("uses floating dialog CSS with transparent click-through backdrop and prevents flex-column growth", () => {
    const cssPath = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      "shadow-claw-terminal.css",
    );
    const css = fs.readFileSync(cssPath, "utf8");
    const screenRuleMatch = css.match(/\.terminal__screen\s*\{([^}]*)\}/);
    const xtermRuleMatch = css.match(
      /\.terminal__screen\s+\.xterm\s*\{([^}]*)\}/,
    );
    const backdropRuleMatch = css.match(
      /\.terminal-dialog::backdrop\s*\{([^}]*)\}/,
    );
    const fsBackdropRuleMatch = css.match(
      /\.terminal-dialog:fullscreen::backdrop\s*\{([^}]*)\}/,
    );

    expect(screenRuleMatch).not.toBeNull();
    const screenRule = screenRuleMatch![1];
    expect(screenRule).toContain("flex: 1 1 0%;");
    expect(screenRule).toContain("min-height: 0;");
    expect(screenRule).toContain("overflow: hidden;");

    expect(xtermRuleMatch).not.toBeNull();
    expect(xtermRuleMatch![1]).toContain("overflow: hidden;");

    expect(backdropRuleMatch).not.toBeNull();
    expect(backdropRuleMatch![1]).toContain("background: transparent;");
    expect(backdropRuleMatch![1]).toContain("pointer-events: none;");
    expect(fsBackdropRuleMatch).not.toBeNull();
    expect(fsBackdropRuleMatch![1]).toContain("background: #000;");

    const fsDialogMatch = css.match(
      /\.terminal-dialog--fullscreen[\s\S]*?\{([^}]*)\}/,
    );
    expect(fsDialogMatch).not.toBeNull();
    expect(fsDialogMatch![1]).toContain("height: 100dvh !important;");

    // Outer .terminal rule must not collide with xterm's own <div class="terminal xterm">
    expect(css).not.toMatch(/^\s*\.terminal\s*\{/m);

    // Reset padding/border/min-height/box-sizing on xterm's container so rows fit flush
    expect(xtermRuleMatch![1]).toContain("box-sizing: border-box;");
    expect(xtermRuleMatch![1]).toContain("padding: 0;");
    expect(xtermRuleMatch![1]).toContain("border: none;");
    expect(xtermRuleMatch![1]).toContain("min-height: 0;");

    // Light/dark theme tokens and mobile-first container queries (no desktop-first max-width @media)
    const dialogRuleMatch = css.match(/\.terminal-dialog\s*\{([^}]*)\}/);
    const keysRuleMatch = css.match(/\.terminal__keys\s*\{([^}]*)\}/);
    const keyRuleMatch = css.match(/\.terminal__key\s*\{([^}]*)\}/);
    const minimizedRuleMatch = css.match(
      /\.terminal-dialog--minimized\s*\{([^}]*)\}/,
    );

    expect(css).not.toMatch(/@media\s*\(\s*max-width:/);
    expect(css).toContain("@container terminal-window");
    expect(dialogRuleMatch).not.toBeNull();
    expect(dialogRuleMatch![1]).toContain("var(--shadow-claw-bg-secondary");
    expect(dialogRuleMatch![1]).toContain("container-type: inline-size;");

    expect(keysRuleMatch).not.toBeNull();
    expect(keysRuleMatch![1]).toContain("flex-wrap: wrap;");
    expect(keysRuleMatch![1]).not.toContain("overflow-x: auto;");

    expect(keyRuleMatch).not.toBeNull();
    expect(keyRuleMatch![1]).toContain("var(--shadow-claw-bg-primary");
    expect(keyRuleMatch![1]).toContain("var(--shadow-claw-text-primary");
    expect(keyRuleMatch![1]).not.toContain("rgba(255, 255, 255, 0.9)");

    expect(minimizedRuleMatch).not.toBeNull();
    expect(minimizedRuleMatch![1]).toContain("13.75rem");
    expect(css).toContain(".terminal-dialog--minimized .terminal__status");
  });

  it("coalesces ResizeObserver fits per animation frame, skips unchanged sizes, and cancels pending frame on disconnect", async () => {
    const originalResizeObserver = globalThis.ResizeObserver;
    let observerCallback: ResizeObserverCallback | null = null;

    class MockResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        observerCallback = cb;
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    }

    globalThis.ResizeObserver = MockResizeObserver as any;

    const rafCallbacks = new Map<number, FrameRequestCallback>();
    let nextRafId = 10;
    const cancelSpy = jest.fn((id: number) => {
      rafCallbacks.delete(id);
    });

    globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      const id = nextRafId++;
      rafCallbacks.set(id, cb);
      return id;
    }) as any;
    globalThis.cancelAnimationFrame = cancelSpy as any;

    try {
      const orchestrator = createOrchestratorStub({
        ready: true,
        booting: false,
        bootAttempted: true,
        error: null,
      });

      const element = new ShadowClawTerminal();
      element.orchestrator = orchestrator;
      document.body.appendChild(element);
      await new Promise((resolve) => setTimeout(resolve, 0));

      const screen = element.shadowRoot?.querySelector(
        '[data-role="screen"]',
      ) as HTMLElement;
      Object.defineProperty(screen, "clientWidth", {
        configurable: true,
        value: 670,
      });
      Object.defineProperty(screen, "clientHeight", {
        configurable: true,
        value: 352,
      });

      const resizeSpy = jest.spyOn((element as any).terminal, "resize");
      resizeSpy.mockClear();

      expect(observerCallback).not.toBeNull();
      // Trigger multiple ResizeObserver notifications before the animation frame fires
      observerCallback!([], {} as ResizeObserver);
      observerCallback!([], {} as ResizeObserver);
      expect(rafCallbacks.size).toBe(1);

      const pendingEntry = Array.from(rafCallbacks.entries())[0];
      rafCallbacks.delete(pendingEntry[0]);
      pendingEntry[1](16);
      expect(resizeSpy).toHaveBeenCalledTimes(1);

      // Re-firing ResizeObserver with identical dimensions does not call resize again
      observerCallback!([], {} as ResizeObserver);
      expect(rafCallbacks.size).toBe(1);
      const secondEntry = Array.from(rafCallbacks.entries())[0];
      rafCallbacks.delete(secondEntry[0]);
      secondEntry[1](32);
      expect(resizeSpy).toHaveBeenCalledTimes(1);

      // Schedule one more frame and disconnect before it runs -> cancelAnimationFrame is called
      observerCallback!([], {} as ResizeObserver);
      expect(rafCallbacks.size).toBe(1);
      const pendingId = Array.from(rafCallbacks.keys())[0];

      document.body.removeChild(element);
      expect(cancelSpy).toHaveBeenCalledWith(pendingId);
    } finally {
      globalThis.ResizeObserver = originalResizeObserver;
    }
  });

  it("supports floating popover dialog window controls, tray minimize, dblclick/drag restore, 8-direction resize, real Fullscreen API, and close request", async () => {
    const orchestrator = createOrchestratorStub({
      ready: true,
      booting: false,
      bootAttempted: true,
      error: null,
    });

    const element = new ShadowClawTerminal() as any;
    element.orchestrator = orchestrator;

    const pointerEvent = (
      type: string,
      opts: { clientX?: number; clientY?: number; pointerId?: number } = {},
    ) => {
      const Ctor =
        typeof PointerEvent === "function" ? PointerEvent : MouseEvent;
      const ev = new Ctor(type, {
        bubbles: true,
        cancelable: true,
        clientX: opts.clientX ?? 0,
        clientY: opts.clientY ?? 0,
      }) as any;
      if (ev.pointerId === undefined) {
        ev.pointerId = opts.pointerId ?? 1;
      }
      return ev;
    };

    document.body.appendChild(element);
    await new Promise((resolve) => setTimeout(resolve, 0));

    const dialog = element.shadowRoot?.querySelector(
      "dialog.terminal-dialog",
    ) as HTMLDialogElement;
    expect(dialog).not.toBeNull();
    expect(dialog.getAttribute("popover")).toBe("manual");

    const minBtn = dialog.querySelector(
      '[data-action="minimize"]',
    ) as HTMLButtonElement;
    const maxBtn = dialog.querySelector(
      '[data-action="maximize"]',
    ) as HTMLButtonElement;
    const fsBtn = dialog.querySelector(
      '[data-action="fullscreen"]',
    ) as HTMLButtonElement;
    const closeBtn = dialog.querySelector(
      '[data-action="close"]',
    ) as HTMLButtonElement;

    for (const [btn, expectedIcon] of [
      [minBtn, "minimize"],
      [maxBtn, "maximize"],
      [fsBtn, "fullscreen"],
      [closeBtn, "close"],
    ] as const) {
      expect(btn).not.toBeNull();
      expect(btn.dataset.icon).toBe(expectedIcon);
      expect(btn.querySelector("svg")?.getAttribute("aria-hidden")).toBe(
        "true",
      );
    }

    const handles = Array.from(dialog.querySelectorAll("[data-resize]")).map(
      (h) => h.getAttribute("data-resize"),
    );
    expect(handles.sort()).toEqual(
      ["n", "s", "e", "w", "ne", "nw", "se", "sw"].sort(),
    );

    // Minimize -> bottom tray, restore on header click or showWindow()
    const origLeft = dialog.style.left;
    const origTop = dialog.style.top;
    minBtn.click();
    expect(dialog.classList.contains("terminal-dialog--minimized")).toBe(true);
    expect(minBtn.dataset.icon).toBe("restore");
    expect(element.isMinimized()).toBe(true);
    expect(dialog.style.bottom).toBeTruthy();

    const header = dialog.querySelector(".terminal__header") as HTMLElement;
    header.click();
    expect(dialog.classList.contains("terminal-dialog--minimized")).toBe(false);
    expect(minBtn.dataset.icon).toBe("minimize");
    expect(element.isMinimized()).toBe(false);
    expect(dialog.style.left).toBe(origLeft);
    expect(dialog.style.top).toBe(origTop);

    // Titlebar dblclick toggles maximize <-> restore, ignoring control buttons
    minBtn.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(dialog.classList.contains("terminal-dialog--maximized")).toBe(false);
    header.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(dialog.classList.contains("terminal-dialog--maximized")).toBe(true);
    expect(maxBtn.dataset.icon).toBe("restore");

    // Dragging maximized titlebar > 4px auto-restores under pointer
    header.dispatchEvent(
      pointerEvent("pointerdown", { clientX: 400, clientY: 10 }),
    );
    header.dispatchEvent(
      pointerEvent("pointermove", { clientX: 425, clientY: 22 }),
    );
    header.dispatchEvent(
      pointerEvent("pointerup", { clientX: 425, clientY: 22 }),
    );
    expect(dialog.classList.contains("terminal-dialog--maximized")).toBe(false);
    expect(maxBtn.dataset.icon).toBe("maximize");

    // 8-direction resize handles (SE and NW anchor-preserving)
    dialog.style.left = "100px";
    dialog.style.top = "100px";
    dialog.style.width = "600px";
    dialog.style.height = "400px";
    const seHandle = dialog.querySelector('[data-resize="se"]') as HTMLElement;
    seHandle.dispatchEvent(
      pointerEvent("pointerdown", { clientX: 700, clientY: 500 }),
    );
    seHandle.dispatchEvent(
      pointerEvent("pointermove", { clientX: 780, clientY: 560 }),
    );
    seHandle.dispatchEvent(
      pointerEvent("pointerup", { clientX: 780, clientY: 560 }),
    );
    expect(dialog.style.width).toBe("680px");
    expect(dialog.style.height).toBe("460px");

    const nwHandle = dialog.querySelector('[data-resize="nw"]') as HTMLElement;
    nwHandle.dispatchEvent(
      pointerEvent("pointerdown", { clientX: 100, clientY: 100 }),
    );
    nwHandle.dispatchEvent(
      pointerEvent("pointermove", { clientX: 60, clientY: 70 }),
    );
    nwHandle.dispatchEvent(
      pointerEvent("pointerup", { clientX: 60, clientY: 70 }),
    );
    expect(dialog.style.left).toBe("60px");
    expect(dialog.style.top).toBe("70px");
    expect(dialog.style.width).toBe("720px");
    expect(dialog.style.height).toBe("490px");

    // Fullscreen API + exit (targets inner non-dialog/non-popover surface so browsers allow requestFullscreen)
    const surface = dialog.querySelector(
      ".terminal-dialog__surface",
    ) as HTMLElement;
    expect(surface).not.toBeNull();
    expect(surface.tagName).toBe("DIV");

    const origFsDesc = Object.getOwnPropertyDescriptor(
      document,
      "fullscreenElement",
    );
    const origShadowFsDesc = Object.getOwnPropertyDescriptor(
      element.shadowRoot!,
      "fullscreenElement",
    );
    const origExitFs = (document as any).exitFullscreen;
    let docFsEl: Element | null = null;
    let shadowFsEl: Element | null = null;
    Object.defineProperty(document, "fullscreenElement", {
      configurable: true,
      get: () => docFsEl,
    });
    Object.defineProperty(element.shadowRoot!, "fullscreenElement", {
      configurable: true,
      get: () => shadowFsEl,
    });
    const exitFsSpy = jest.fn(() => {
      docFsEl = null;
      shadowFsEl = null;
      return Promise.resolve();
    });
    (document as any).exitFullscreen = exitFsSpy;
    const dialogReqFsSpy = jest.fn();
    (dialog as any).requestFullscreen = dialogReqFsSpy;
    const reqFsSpy = jest.fn(() => {
      docFsEl = element;
      shadowFsEl = surface;
      return Promise.resolve();
    });
    (surface as any).requestFullscreen = reqFsSpy;

    try {
      fsBtn.click();
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(dialogReqFsSpy).not.toHaveBeenCalled();
      expect(reqFsSpy).toHaveBeenCalledTimes(1);
      expect(dialog.classList.contains("terminal-dialog--fullscreen")).toBe(
        true,
      );
      expect(fsBtn.dataset.icon).toBe("exit-fullscreen");
      expect(fsBtn.innerHTML).not.toBe(closeBtn.innerHTML);

      // Simulate external Escape/browser exit via fullscreenchange
      docFsEl = null;
      shadowFsEl = null;
      element.shadowRoot!.dispatchEvent(new Event("fullscreenchange"));
      expect(dialog.classList.contains("terminal-dialog--fullscreen")).toBe(
        false,
      );
      expect(fsBtn.dataset.icon).toBe("fullscreen");

      // Re-enter fullscreen and exit via toolbar button
      fsBtn.click();
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(reqFsSpy).toHaveBeenCalledTimes(2);
      fsBtn.click();
      expect(exitFsSpy).toHaveBeenCalledTimes(1);
      expect(dialog.classList.contains("terminal-dialog--fullscreen")).toBe(
        false,
      );
      expect(fsBtn.dataset.icon).toBe("fullscreen");
    } finally {
      if (origFsDesc) {
        Object.defineProperty(document, "fullscreenElement", origFsDesc);
      } else {
        delete (document as any).fullscreenElement;
      }
      if (origShadowFsDesc) {
        Object.defineProperty(
          element.shadowRoot!,
          "fullscreenElement",
          origShadowFsDesc,
        );
      } else {
        delete (element.shadowRoot as any).fullscreenElement;
      }
      (document as any).exitFullscreen = origExitFs;
    }

    // Close button hides window and dispatches shadow-claw-terminal-close-request without disconnecting element
    const closeReqSpy = jest.fn();
    element.addEventListener("shadow-claw-terminal-close-request", closeReqSpy);
    closeBtn.click();
    expect(closeReqSpy).toHaveBeenCalledTimes(1);
    expect(element.hidden).toBe(true);

    document.body.removeChild(element);
  });

  it("stays mounted in host shadowRoot across route switches via syncTerminalPlacement without disconnecting", async () => {
    const { syncTerminalPlacement } =
      await import("../shadow-claw/utils/sync-terminal-placement.js");

    const appHost = document.createElement("div");
    const appShadow = appHost.attachShadow({ mode: "open" });
    document.body.appendChild(appHost);

    try {
      const orchestrator = createOrchestratorStub({
        ready: false,
        booting: false,
        bootAttempted: false,
        error: null,
      });

      const element = new ShadowClawTerminal();
      element.orchestrator = orchestrator;

      syncTerminalPlacement(appShadow, "files", element, true);
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(element.parentNode).toBe(appShadow);
      expect(mockOpenTerminalSession).toHaveBeenCalledTimes(1);

      orchestrator.vmStatus = {
        ready: true,
        booting: false,
        bootAttempted: true,
        engine: "unkernel",
        error: null,
      };
      orchestrator.events.emit("vm-status", orchestrator.vmStatus);

      orchestrator.events.emit("vm-terminal-output", {
        chunk: "hello from files\r\n",
      });
      const initialTerminal = (element as any).terminal;
      expect(initialTerminal.disposed).toBe(false);
      expect(initialTerminal.writtenChunks).toContain("hello from files\r\n");

      const status = element.shadowRoot?.querySelector(
        '[data-role="status"]',
      ) as HTMLElement;
      expect(status.textContent).toBe("Connected to Alpine WebVM (Unkernel)");

      for (const page of ["chat", "pages", "tasks", "settings"]) {
        syncTerminalPlacement(appShadow, page, element, true);

        expect(element.parentNode).toBe(appShadow);
        expect(mockCloseTerminalSession).not.toHaveBeenCalled();
        expect(initialTerminal.disposed).toBe(false);
        expect((element as any).terminal).toBe(initialTerminal);
        expect(initialTerminal.writtenChunks).toContain("hello from files\r\n");
        expect(status.textContent).toBe("Connected to Alpine WebVM (Unkernel)");
      }

      // Output and input still work across route switches
      orchestrator.events.emit("vm-terminal-output", {
        chunk: "still alive\r\n",
      });
      expect(initialTerminal.writtenChunks).toContain("still alive\r\n");
      initialTerminal._emitData("pwd\r");
      expect(mockSendTerminalInput).toHaveBeenCalledWith(orchestrator, "pwd\r");
    } finally {
      if (appHost.isConnected) {
        document.body.removeChild(appHost);
      }
    }
  });

  it("recreates a disposed terminal and reconnects cleanly when re-attached after a true disconnect", async () => {
    const orchestrator = createOrchestratorStub({
      ready: true,
      booting: false,
      bootAttempted: true,
      engine: "unkernel",
      error: null,
    });

    const element = new ShadowClawTerminal();
    element.orchestrator = orchestrator;
    document.body.appendChild(element);
    await new Promise((resolve) => setTimeout(resolve, 0));

    const firstTerminal = (element as any).terminal;
    const status = element.shadowRoot?.querySelector(
      '[data-role="status"]',
    ) as HTMLElement;
    expect(status.textContent).toContain("Connected to Alpine WebVM");
    expect(mockOpenTerminalSession).toHaveBeenCalledTimes(1);

    // True disconnect (not reparenting)
    document.body.removeChild(element);
    expect(firstTerminal.disposed).toBe(true);
    expect(mockCloseTerminalSession).toHaveBeenCalledTimes(1);

    // Re-attach and immediately call ensureConnected() synchronously (no wait for microtasks)
    mockOpenTerminalSession.mockClear();
    document.body.appendChild(element);
    element.ensureConnected();

    const secondTerminal = (element as any).terminal;
    expect(secondTerminal).not.toBe(firstTerminal);
    expect(secondTerminal.disposed).toBe(false);
    expect(mockOpenTerminalSession).toHaveBeenCalledTimes(1);
    expect(status.textContent).toContain("Connected to Alpine WebVM");

    // Screen contains only one .xterm container (old DOM cleared before re-open)
    const screen = element.shadowRoot?.querySelector('[data-role="screen"]');
    expect(screen?.querySelectorAll(".xterm").length).toBe(1);

    // DOM listeners should not be duplicated across reconnects; close request hides cleanly
    expect(element.hidden).toBe(false);
    const maxBtn = element.shadowRoot?.querySelector(
      '[data-action="maximize"]',
    ) as HTMLButtonElement;
    maxBtn.click();
    expect(maxBtn.getAttribute("aria-pressed")).toBe("true");
    maxBtn.click();
    expect(maxBtn.getAttribute("aria-pressed")).toBe("false");

    document.body.removeChild(element);
  });

  it("uses a concrete Canvas 2D-valid fontFamily without CSS var() so xterm 6 cell metrics match rendering", () => {
    const element = new ShadowClawTerminal();
    element.orchestrator = createOrchestratorStub({
      ready: true,
      booting: false,
      bootAttempted: true,
      error: null,
    });

    // Before mount: falls back to concrete monospace stack without var()
    expect(element.terminal.options.fontFamily).toBeTruthy();
    expect(element.terminal.options.fontFamily).not.toContain("var(");

    // When connected with a concrete computed --shadow-claw-font-mono token, resolves it cleanly
    const origGetComputedStyle = window.getComputedStyle;
    const computedSpy = jest
      .spyOn(window, "getComputedStyle")
      .mockImplementation((el, pseudo) => {
        if (el === element) {
          return {
            getPropertyValue: (prop: string) =>
              prop === "--shadow-claw-font-mono"
                ? '"JetBrains Mono", monospace'
                : "",
          } as unknown as CSSStyleDeclaration;
        }
        return origGetComputedStyle.call(window, el, pseudo);
      });

    try {
      document.body.appendChild(element);
      expect(element.terminal.options.fontFamily).toBe(
        '"JetBrains Mono", monospace',
      );
      document.body.removeChild(element);
    } finally {
      computedSpy.mockRestore();
    }
  });

  it("applies light and dark themes to the dialog and xterm terminal on mount and theme-change events", async () => {
    document.documentElement.classList.remove("dark-mode");
    document.documentElement.classList.add("light-mode");

    try {
      const element = new ShadowClawTerminal();
      element.orchestrator = createOrchestratorStub({
        ready: true,
        booting: false,
        bootAttempted: true,
        error: null,
      });

      document.body.appendChild(element);
      await new Promise((resolve) => setTimeout(resolve, 0));

      const dialog = element.shadowRoot?.querySelector(
        "dialog.terminal-dialog",
      ) as HTMLDialogElement;
      expect(dialog.dataset.theme).toBe("light");
      expect(element.terminal.options.theme?.background).toBe("#ffffff");
      expect(element.terminal.options.theme?.foreground).toBe("#0f172a");

      document.documentElement.classList.remove("light-mode");
      document.documentElement.classList.add("dark-mode");
      window.dispatchEvent(
        new CustomEvent("shadow-claw-theme-change", {
          detail: { theme: "dark" },
        }),
      );

      expect(dialog.dataset.theme).toBe("dark");
      expect(element.terminal.options.theme?.background).toBe("#0a0a0a");
      expect(element.terminal.options.theme?.foreground).toBe("#e5e7eb");

      document.documentElement.classList.remove("dark-mode");
      document.documentElement.classList.add("light-mode");
      window.dispatchEvent(
        new CustomEvent("shadow-claw-theme-change", {
          detail: { theme: "light" },
        }),
      );

      expect(dialog.dataset.theme).toBe("light");
      expect(element.terminal.options.theme?.background).toBe("#ffffff");

      document.body.removeChild(element);
    } finally {
      document.documentElement.classList.remove("light-mode", "dark-mode");
    }
  });

  it("uses mobile-first default bounds on narrow viewports and clamps open window on viewport resize", async () => {
    const origW = window.innerWidth;
    const origH = window.innerHeight;
    const setViewport = (w: number, h: number) => {
      Object.defineProperty(window, "innerWidth", {
        configurable: true,
        value: w,
      });
      Object.defineProperty(window, "innerHeight", {
        configurable: true,
        value: h,
      });
    };

    try {
      setViewport(375, 667);
      const element = new ShadowClawTerminal();
      element.orchestrator = createOrchestratorStub({
        ready: true,
        booting: false,
        bootAttempted: true,
        error: null,
      });

      const mobileBounds = element.computeDefaultBounds();
      expect(mobileBounds.left).toBeGreaterThanOrEqual(0);
      expect(mobileBounds.width).toBeGreaterThanOrEqual(280);
      expect(mobileBounds.left + mobileBounds.width).toBeLessThanOrEqual(375);

      // Desktop default bounds should fit all toolbar keys cleanly without wrapping
      setViewport(1280, 800);
      const desktopBounds = element.computeDefaultBounds();
      expect(desktopBounds.width).toBeGreaterThanOrEqual(1040);
      expect(desktopBounds.left + desktopBounds.width).toBeLessThanOrEqual(
        1280,
      );

      // Start on desktop, then shrink viewport while open in normal mode
      document.body.appendChild(element);
      await new Promise((resolve) => setTimeout(resolve, 0));

      const dialog = element.shadowRoot?.querySelector(
        "dialog.terminal-dialog",
      ) as HTMLDialogElement;
      dialog.style.left = "400px";
      dialog.style.top = "100px";
      dialog.style.width = "700px";
      dialog.style.height = "500px";

      setViewport(375, 667);
      window.dispatchEvent(new Event("resize"));

      const clampedLeft = parseFloat(dialog.style.left);
      const clampedWidth = parseFloat(dialog.style.width);
      expect(clampedLeft).toBeGreaterThanOrEqual(0);
      expect(clampedWidth).toBeLessThanOrEqual(375);
      expect(clampedLeft + clampedWidth).toBeLessThanOrEqual(375);

      document.body.removeChild(element);
    } finally {
      setViewport(origW, origH);
    }
  });

  it("clears output, hides window, and requests close when terminal main process exits, but keeps window open on plain vm-terminal-closed", async () => {
    const orchestrator = createOrchestratorStub({
      ready: true,
      booting: false,
      bootAttempted: true,
      error: null,
    });

    const element = new ShadowClawTerminal();
    element.orchestrator = orchestrator;
    document.body.appendChild(element);
    await new Promise((resolve) => setTimeout(resolve, 0));

    const closeReqSpy = jest.fn();
    element.addEventListener("shadow-claw-terminal-close-request", closeReqSpy);
    const clearSpy = jest.spyOn(element.terminal, "clear");

    // Plain close (e.g. reboot / closeTerminalSession) must not dismiss window
    orchestrator.events.emit("vm-terminal-closed", { ok: true });
    expect(element.hidden).toBe(false);
    expect(closeReqSpy).not.toHaveBeenCalled();

    // Explicit main process exit (e.g. `exit` command) must clear, hide, and request close
    orchestrator.events.emit("vm-terminal-closed", {
      ok: true,
      exited: true,
      bootMode: "disabled",
    });

    expect(clearSpy).toHaveBeenCalled();
    expect(element.hidden).toBe(true);
    expect(closeReqSpy).toHaveBeenCalledTimes(1);

    document.body.removeChild(element);
  });

  it("reports isWindowOpen() accurately and preserves minimized state across syncTerminalPlacement page changes", async () => {
    const { syncTerminalPlacement } =
      await import("../shadow-claw/utils/sync-terminal-placement.js");

    const host = document.createElement("div");
    const shadow = host.attachShadow({ mode: "open" });
    document.body.appendChild(host);
    const element = new ShadowClawTerminal();
    element.orchestrator = createOrchestratorStub({
      ready: true,
      booting: false,
      bootAttempted: true,
      error: null,
    });

    expect(element.isWindowOpen()).toBe(false);

    syncTerminalPlacement(shadow, "files", element, true);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(element.isWindowOpen()).toBe(true);
    expect(element.isMinimized()).toBe(false);

    element.setWindowMode("minimized");
    expect(element.isMinimized()).toBe(true);
    expect(element.isWindowOpen()).toBe(true);

    // Navigating to other pages/modules must keep the terminal minimized
    syncTerminalPlacement(shadow, "pages", element, true);
    expect(element.isMinimized()).toBe(true);

    syncTerminalPlacement(shadow, "chat", element, true);
    expect(element.isMinimized()).toBe(true);

    element.setWindowMode("maximized");
    expect(element.isMinimized()).toBe(false);
    expect(element.isWindowOpen()).toBe(true);

    element.hideWindow();
    expect(element.isWindowOpen()).toBe(false);

    element.showWindow();
    expect(element.isWindowOpen()).toBe(true);

    document.body.removeChild(host);
  });

  it("toggles WebVM audio mute and unlocks waiting audio via the header control button", async () => {
    const { getSharedAudioHost, resetSharedAudioHost } =
      await import("../../utils/audio.js");
    await resetSharedAudioHost();

    const host = getSharedAudioHost();
    const vmBus = host.getBus("vm");

    const element = new ShadowClawTerminal();
    element.orchestrator = createOrchestratorStub({
      ready: true,
      booting: false,
      bootAttempted: true,
      error: null,
    });
    document.body.appendChild(element);

    const audioBtn = element.shadowRoot?.querySelector(
      '[data-action="toggle-audio"]',
    ) as HTMLButtonElement;
    expect(audioBtn).not.toBeNull();
    expect(audioBtn.dataset.audioState).toBe("unmuted");

    // Waiting state prompts user to unlock
    host.markWaiting();
    await Promise.resolve();
    await Promise.resolve();
    expect(audioBtn.dataset.audioState).toBe("waiting");
    expect(audioBtn.getAttribute("aria-label")).toContain("unlock");

    // Clicking while waiting resumes audio and keeps bus unmuted
    const resumeSpy = jest.spyOn(host, "resume").mockResolvedValue(undefined);
    audioBtn.click();
    expect(resumeSpy).toHaveBeenCalledWith({ create: true });
    expect(vmBus.muted.get()).toBe(false);

    // Simulate running state and mute toggle
    host.state.set("running");
    element.updateAudioControlButton();
    expect(audioBtn.dataset.audioState).toBe("unmuted");

    audioBtn.click();
    expect(vmBus.muted.get()).toBe(true);
    expect(audioBtn.dataset.audioState).toBe("muted");
    expect(audioBtn.getAttribute("aria-pressed")).toBe("true");

    audioBtn.click();
    expect(vmBus.muted.get()).toBe(false);
    expect(audioBtn.dataset.audioState).toBe("unmuted");

    document.body.removeChild(element);
    await resetSharedAudioHost();
  });

  it("locks terminal maximized and hides close/minimize/maximize controls in kiosk mode, and restores cleanly on exit", () => {
    const element = new ShadowClawTerminal();
    element.orchestrator = createOrchestratorStub({
      ready: true,
      booting: false,
      bootAttempted: true,
      error: null,
    });
    document.body.appendChild(element);
    element.openDialogAtCurrentMode();

    (element as any).setKioskMode(true, {
      frameless: false,
      allowFullscreen: true,
      allowExit: true,
    });

    const dialog = element.getDialog()!;
    expect(element.getAttribute("data-kiosk")).toBe("true");
    expect(element.windowMode).toBe("maximized");
    expect(dialog.classList.contains("terminal-dialog--maximized")).toBe(true);

    const minBtn = dialog.querySelector(
      '[data-action="minimize"]',
    ) as HTMLElement;
    const maxBtn = dialog.querySelector(
      '[data-action="maximize"]',
    ) as HTMLElement;
    const closeBtn = dialog.querySelector(
      '[data-action="close"]',
    ) as HTMLElement;
    expect(minBtn.hidden).toBe(true);
    expect(maxBtn.hidden).toBe(true);
    expect(closeBtn.hidden).toBe(true);

    // Guard against restoring or minimizing while in kiosk mode
    element.setWindowMode("normal");
    expect(element.windowMode).toBe("maximized");
    element.setWindowMode("minimized");
    expect(element.windowMode).toBe("maximized");

    // Fullscreen toggle remains allowed
    element.setWindowMode("fullscreen");
    expect(element.windowMode).toBe("fullscreen");
    element.setWindowMode("maximized");
    expect(element.windowMode).toBe("maximized");

    // Exiting kiosk mode restores controls
    (element as any).setKioskMode(false);
    expect(element.hasAttribute("data-kiosk")).toBe(false);
    expect(minBtn.hidden).toBe(false);
    expect(maxBtn.hidden).toBe(false);
    expect(closeBtn.hidden).toBe(false);

    document.body.removeChild(element);
  });

  it("supports configurable terminal titlebar hidden, custom buttons, and auto-hide", () => {
    const element = document.createElement("shadow-claw-terminal") as any;
    element.orchestrator = createOrchestratorStub({
      ready: true,
      booting: false,
      bootAttempted: true,
      error: null,
    });
    document.body.appendChild(element);
    element.openDialogAtCurrentMode();

    const dialog = element.getDialog()!;
    const titleEl = dialog.querySelector(
      "#terminal-window-title",
    ) as HTMLElement;
    const minBtn = dialog.querySelector(
      '[data-action="minimize"]',
    ) as HTMLButtonElement;
    const maxBtn = dialog.querySelector(
      '[data-action="maximize"]',
    ) as HTMLButtonElement;
    const fsBtn = dialog.querySelector(
      '[data-action="fullscreen"]',
    ) as HTMLButtonElement;
    const closeBtn = dialog.querySelector(
      '[data-action="close"]',
    ) as HTMLButtonElement;
    const audioBtn = dialog.querySelector(
      '[data-action="toggle-audio"]',
    ) as HTMLButtonElement;
    const exitBtn = dialog.querySelector(
      '[data-action="kiosk-exit"]',
    ) as HTMLButtonElement;
    const revealZone = dialog.querySelector(
      ".terminal__reveal-zone",
    ) as HTMLElement;

    // 1. Custom visible titlebar with audio, fullscreen, and exit only
    const exitEvents: Event[] = [];
    element.addEventListener("shadow-claw-kiosk-exit-request", (ev) =>
      exitEvents.push(ev),
    );
    (element as any).setKioskMode(true, {
      titlebar: {
        mode: "visible",
        autoHideDelayMs: 3000,
        revealOnEdge: true,
        title: "Alpine Shell Kiosk",
        buttons: {
          audio: true,
          minimize: false,
          maximize: false,
          fullscreen: true,
          close: false,
          exit: true,
        },
      },
    });
    expect(element.getAttribute("data-kiosk-titlebar")).toBe("visible");
    expect(titleEl.textContent).toBe("Alpine Shell Kiosk");
    expect(audioBtn.hidden).toBe(false);
    expect(minBtn.hidden).toBe(true);
    expect(maxBtn.hidden).toBe(true);
    expect(fsBtn.hidden).toBe(false);
    expect(closeBtn.hidden).toBe(true);
    expect(exitBtn.hidden).toBe(false);
    exitBtn.click();
    expect(exitEvents).toHaveLength(1);

    // 2. Auto-hide hides after configured delay and reveals on edge trigger
    jest.useFakeTimers();
    try {
      (element as any).setKioskMode(true, {
        titlebar: {
          mode: "auto-hide",
          autoHideDelayMs: 1000,
          revealOnEdge: true,
          buttons: {
            audio: false,
            minimize: false,
            maximize: false,
            fullscreen: true,
            close: false,
            exit: false,
          },
        },
      });
      expect(element.getAttribute("data-kiosk-titlebar")).toBe("auto-hide");
      expect(revealZone.hidden).toBe(false);
      expect(element.hasAttribute("data-titlebar-hidden")).toBe(false);

      jest.advanceTimersByTime(1050);
      expect(element.getAttribute("data-titlebar-hidden")).toBe("true");

      revealZone.dispatchEvent(new Event("pointerenter"));
      expect(element.hasAttribute("data-titlebar-hidden")).toBe(false);
    } finally {
      jest.useRealTimers();
    }

    // 3. Reset cleans up attributes and title
    (element as any).setKioskMode(false);
    expect(element.hasAttribute("data-kiosk-titlebar")).toBe(false);
    expect(element.hasAttribute("data-titlebar-hidden")).toBe(false);
    expect(titleEl.textContent).toBe("Alpine Console");
    expect(exitBtn.hidden).toBe(true);

    document.body.removeChild(element);
  });

  it("reflects active distro in terminal title and connected status while preserving custom kiosk titles", () => {
    const element = document.createElement("shadow-claw-terminal") as any;
    document.body.appendChild(element);
    element.render();

    const titleEl = element.shadowRoot?.querySelector(
      "#terminal-window-title",
    ) as HTMLElement;
    const statusEl = element.shadowRoot?.querySelector(
      '[data-role="status"]',
    ) as HTMLElement;

    element.connectedToWorkerTerminal = true;
    element.vmStatus = {
      ready: true,
      booting: false,
      bootAttempted: true,
      engine: "unkernel",
      distro: "debian",
      error: null,
    };
    element.updateStatus(element.vmStatus);
    expect(titleEl.textContent).toBe("Debian Console");
    expect(statusEl.textContent).toBe("Connected to Debian WebVM (Unkernel)");

    // Kiosk with custom title keeps override
    element.setKioskMode(true, {
      titlebar: {
        mode: "visible",
        title: "My Debian App",
        buttons: {
          audio: true,
          minimize: false,
          maximize: false,
          fullscreen: true,
          close: false,
          exit: true,
        },
      },
    });
    element.updateStatus(element.vmStatus);
    expect(titleEl.textContent).toBe("My Debian App");

    // Exiting kiosk restores distro-specific console title
    element.setKioskMode(false);
    expect(titleEl.textContent).toBe("Debian Console");

    // v86 stays Alpine even if a stale distro field is present
    element.vmStatus = {
      ready: true,
      booting: false,
      bootAttempted: true,
      engine: "v86",
      distro: "debian",
      error: null,
    };
    element.updateStatus(element.vmStatus);
    expect(titleEl.textContent).toBe("Alpine Console");
    expect(statusEl.textContent).toBe("Connected to Alpine WebVM (v86)");

    // Switching Unkernel back to Alpine updates title and status
    element.vmStatus = {
      ready: true,
      booting: false,
      bootAttempted: true,
      engine: "unkernel",
      distro: "alpine",
      error: null,
    };
    element.updateStatus(element.vmStatus);
    expect(titleEl.textContent).toBe("Alpine Console");
    expect(statusEl.textContent).toBe("Connected to Alpine WebVM (Unkernel)");

    document.body.removeChild(element);
  });

  it("hides USB button without errors when WebUSB is unsupported and shows it when supported and connected", async () => {
    const { getSharedVmUsbHost, resetSharedVmUsbHostForTests } =
      await import("../../utils/vm-usb-host.js");
    const origUsbDesc = Object.getOwnPropertyDescriptor(navigator, "usb");
    const origSecureDesc = Object.getOwnPropertyDescriptor(
      globalThis,
      "isSecureContext",
    );

    const element = document.createElement(
      "shadow-claw-terminal",
    ) as InstanceType<typeof ShadowClawTerminal>;
    document.body.appendChild(element);

    try {
      const usbBtn = element.shadowRoot?.querySelector(
        '[data-action="open-usb"]',
      ) as HTMLButtonElement | null;
      expect(usbBtn).not.toBeNull();

      // Unsupported client
      Object.defineProperty(navigator, "usb", {
        configurable: true,
        value: undefined,
      });
      element.updateUsbControlButton();
      expect(usbBtn?.hidden).toBe(true);

      // Supported client + connected kwusb port
      Object.defineProperty(globalThis, "isSecureContext", {
        configurable: true,
        value: true,
      });
      Object.defineProperty(navigator, "usb", {
        configurable: true,
        value: {
          requestDevice: jest.fn(),
          getDevices: jest.fn(async () => []),
          addEventListener: jest.fn(),
          removeEventListener: jest.fn(),
        },
      });
      const host = getSharedVmUsbHost();
      host.attachMessagePort(
        {
          onmessage: null,
          postMessage: jest.fn(),
          start: jest.fn(),
          close: jest.fn(),
        } as any,
        { connectionId: "c1", engine: "unkernel", ports: 4 },
      );
      await new Promise((r) => setTimeout(r, 0));
      element.updateUsbControlButton();
      expect(usbBtn?.hidden).toBe(false);
      expect(element.toggleUsbPopover()).toBe(true);
      expect(element.toggleUsbPopover()).toBe(false);
    } finally {
      resetSharedVmUsbHostForTests(null);
      if (origUsbDesc) {
        Object.defineProperty(navigator, "usb", origUsbDesc);
      } else {
        delete (navigator as any).usb;
      }
      if (origSecureDesc) {
        Object.defineProperty(globalThis, "isSecureContext", origSecureDesc);
      } else {
        delete (globalThis as any).isSecureContext;
      }
      document.body.removeChild(element);
    }
  });

  it("hides Bluetooth button without errors when Web Bluetooth is unsupported and shows it when supported and connected", async () => {
    const { getSharedVmBluetoothHost, resetSharedVmBluetoothHostForTests } =
      await import("../../utils/vm-bluetooth-host.js");
    const origBtDesc = Object.getOwnPropertyDescriptor(navigator, "bluetooth");
    const origSecureDesc = Object.getOwnPropertyDescriptor(
      globalThis,
      "isSecureContext",
    );

    const element = document.createElement(
      "shadow-claw-terminal",
    ) as InstanceType<typeof ShadowClawTerminal>;
    document.body.appendChild(element);

    try {
      const btBtn = element.shadowRoot?.querySelector(
        '[data-action="open-bluetooth"]',
      ) as HTMLButtonElement | null;
      expect(btBtn).not.toBeNull();

      Object.defineProperty(navigator, "bluetooth", {
        configurable: true,
        value: undefined,
      });
      element.updateBluetoothControlButton();
      expect(btBtn?.hidden).toBe(true);

      Object.defineProperty(globalThis, "isSecureContext", {
        configurable: true,
        value: true,
      });
      Object.defineProperty(navigator, "bluetooth", {
        configurable: true,
        value: {
          requestDevice: jest.fn(),
          addEventListener: jest.fn(),
          removeEventListener: jest.fn(),
        },
      });
      const host = getSharedVmBluetoothHost();
      host.attachMessagePort(
        {
          onmessage: null,
          postMessage: jest.fn(),
          start: jest.fn(),
          close: jest.fn(),
        } as any,
        {
          connectionId: "bt1",
          engine: "unkernel",
          address: "AA:BB:CC:DD:EE:01",
        },
      );
      await new Promise((r) => setTimeout(r, 0));
      element.updateBluetoothControlButton();
      expect(btBtn?.hidden).toBe(false);
      expect(element.toggleBluetoothPopover()).toBe(true);
      expect(element.toggleBluetoothPopover()).toBe(false);
    } finally {
      resetSharedVmBluetoothHostForTests(null);
      if (origBtDesc) {
        Object.defineProperty(navigator, "bluetooth", origBtDesc);
      } else {
        delete (navigator as any).bluetooth;
      }
      if (origSecureDesc) {
        Object.defineProperty(globalThis, "isSecureContext", origSecureDesc);
      } else {
        delete (globalThis as any).isSecureContext;
      }
      document.body.removeChild(element);
    }
  });

  it("hides Serial button without errors when Web Serial is unsupported and shows it when supported and connected", async () => {
    const { getSharedVmSerialHost, resetSharedVmSerialHostForTests } =
      await import("../../utils/vm-serial-host.js");
    const origSerialDesc = Object.getOwnPropertyDescriptor(navigator, "serial");
    const origSecureDesc = Object.getOwnPropertyDescriptor(
      globalThis,
      "isSecureContext",
    );

    const element = document.createElement(
      "shadow-claw-terminal",
    ) as InstanceType<typeof ShadowClawTerminal>;
    document.body.appendChild(element);

    try {
      const serialBtn = element.shadowRoot?.querySelector(
        '[data-action="open-serial"]',
      ) as HTMLButtonElement | null;
      expect(serialBtn).not.toBeNull();

      Object.defineProperty(navigator, "serial", {
        configurable: true,
        value: undefined,
      });
      element.updateSerialControlButton();
      expect(serialBtn?.hidden).toBe(true);

      Object.defineProperty(globalThis, "isSecureContext", {
        configurable: true,
        value: true,
      });
      Object.defineProperty(navigator, "serial", {
        configurable: true,
        value: {
          requestPort: jest.fn(),
          addEventListener: jest.fn(),
          removeEventListener: jest.fn(),
        },
      });
      const host = getSharedVmSerialHost();
      host.attachMessagePort(
        {
          onmessage: null,
          postMessage: jest.fn(),
          start: jest.fn(),
          close: jest.fn(),
        } as any,
        { connectionId: "s1", engine: "unkernel", ports: 4 },
      );
      await new Promise((r) => setTimeout(r, 0));
      element.updateSerialControlButton();
      expect(serialBtn?.hidden).toBe(false);
      expect(element.toggleSerialPopover()).toBe(true);
      expect(element.toggleSerialPopover()).toBe(false);
    } finally {
      resetSharedVmSerialHostForTests(null);
      if (origSerialDesc) {
        Object.defineProperty(navigator, "serial", origSerialDesc);
      } else {
        delete (navigator as any).serial;
      }
      if (origSecureDesc) {
        Object.defineProperty(globalThis, "isSecureContext", origSecureDesc);
      } else {
        delete (globalThis as any).isSecureContext;
      }
      document.body.removeChild(element);
    }
  });

  it("hides USB, Bluetooth, and Serial buttons and auto-closes open popovers when hosts disconnect", async () => {
    const { getSharedVmUsbHost, resetSharedVmUsbHostForTests } =
      await import("../../utils/vm-usb-host.js");
    const { getSharedVmBluetoothHost, resetSharedVmBluetoothHostForTests } =
      await import("../../utils/vm-bluetooth-host.js");
    const { getSharedVmSerialHost, resetSharedVmSerialHostForTests } =
      await import("../../utils/vm-serial-host.js");

    const origUsbDesc = Object.getOwnPropertyDescriptor(navigator, "usb");
    const origBtDesc = Object.getOwnPropertyDescriptor(navigator, "bluetooth");
    const origSerialDesc = Object.getOwnPropertyDescriptor(navigator, "serial");
    const origSecureDesc = Object.getOwnPropertyDescriptor(
      globalThis,
      "isSecureContext",
    );

    const element = document.createElement(
      "shadow-claw-terminal",
    ) as InstanceType<typeof ShadowClawTerminal>;
    document.body.appendChild(element);

    try {
      Object.defineProperty(globalThis, "isSecureContext", {
        configurable: true,
        value: true,
      });
      Object.defineProperty(navigator, "usb", {
        configurable: true,
        value: {
          requestDevice: jest.fn(),
          getDevices: jest.fn(async () => []),
          addEventListener: jest.fn(),
          removeEventListener: jest.fn(),
        },
      });
      Object.defineProperty(navigator, "bluetooth", {
        configurable: true,
        value: {
          requestDevice: jest.fn(),
          addEventListener: jest.fn(),
          removeEventListener: jest.fn(),
        },
      });
      Object.defineProperty(navigator, "serial", {
        configurable: true,
        value: {
          requestPort: jest.fn(),
          addEventListener: jest.fn(),
          removeEventListener: jest.fn(),
        },
      });

      const makePort = () => ({
        onmessage: null,
        postMessage: jest.fn(),
        start: jest.fn(),
        close: jest.fn(),
      });

      const usbHost = getSharedVmUsbHost();
      const btHost = getSharedVmBluetoothHost();
      const serialHost = getSharedVmSerialHost();

      usbHost.attachMessagePort(makePort() as any, {
        connectionId: "u-close",
        engine: "unkernel",
        ports: 4,
      });
      btHost.attachMessagePort(makePort() as any, {
        connectionId: "b-close",
        engine: "unkernel",
        address: "AA:BB:CC:DD:EE:01",
      });
      serialHost.attachMessagePort(makePort() as any, {
        connectionId: "s-close",
        engine: "unkernel",
        ports: 4,
      });

      // Jest maps `signal-polyfill` to a non-reactive mock; trigger sync directly.
      element.updateUsbControlButton();
      element.updateBluetoothControlButton();
      element.updateSerialControlButton();

      const usbBtn = element.shadowRoot?.querySelector(
        '[data-action="open-usb"]',
      ) as HTMLButtonElement | null;
      const btBtn = element.shadowRoot?.querySelector(
        '[data-action="open-bluetooth"]',
      ) as HTMLButtonElement | null;
      const serialBtn = element.shadowRoot?.querySelector(
        '[data-action="open-serial"]',
      ) as HTMLButtonElement | null;

      expect(usbBtn?.hidden).toBe(false);
      expect(btBtn?.hidden).toBe(false);
      expect(serialBtn?.hidden).toBe(false);

      expect(element.toggleUsbPopover()).toBe(true);
      expect(element.toggleBluetoothPopover()).toBe(true);
      expect(element.toggleSerialPopover()).toBe(true);
      expect(element.usbPopover?.element.hidden).toBe(false);
      expect(element.bluetoothPopover?.element.hidden).toBe(false);
      expect(element.serialPopover?.element.hidden).toBe(false);

      // Simulate Unkernel teardown / switch to v86.
      usbHost.dispose();
      btHost.dispose();
      serialHost.dispose();
      element.updateUsbControlButton();
      element.updateBluetoothControlButton();
      element.updateSerialControlButton();

      expect(usbBtn?.hidden).toBe(true);
      expect(btBtn?.hidden).toBe(true);
      expect(serialBtn?.hidden).toBe(true);
      expect(element.usbPopover?.element.hidden).toBe(true);
      expect(element.bluetoothPopover?.element.hidden).toBe(true);
      expect(element.serialPopover?.element.hidden).toBe(true);
    } finally {
      resetSharedVmUsbHostForTests(null);
      resetSharedVmBluetoothHostForTests(null);
      resetSharedVmSerialHostForTests(null);
      if (origUsbDesc) {
        Object.defineProperty(navigator, "usb", origUsbDesc);
      } else {
        delete (navigator as any).usb;
      }
      if (origBtDesc) {
        Object.defineProperty(navigator, "bluetooth", origBtDesc);
      } else {
        delete (navigator as any).bluetooth;
      }
      if (origSerialDesc) {
        Object.defineProperty(navigator, "serial", origSerialDesc);
      } else {
        delete (navigator as any).serial;
      }
      if (origSecureDesc) {
        Object.defineProperty(globalThis, "isSecureContext", origSecureDesc);
      } else {
        delete (globalThis as any).isSecureContext;
      }
      document.body.removeChild(element);
    }
  });
});
