import { jest } from "@jest/globals";

const { handleOrchestratorX11Request } =
  await import("./handle-orchestrator-x11-request.js");

describe("handleOrchestratorX11Request", () => {
  it("responds immediately with empty windows for list_windows when no x11 host exists", () => {
    const postMessage = jest.fn();
    const orchestrator = { agentWorker: { postMessage } };
    const host = document.createElement("div");
    const shadowRoot = host.attachShadow({ mode: "open" });

    handleOrchestratorX11Request(shadowRoot, orchestrator, {
      id: "req-1",
      action: "list_windows",
      params: {},
    });

    expect(shadowRoot.querySelector("shadow-claw-x11-window")).toBeNull();
    expect(postMessage).toHaveBeenCalledWith({
      type: "vm-x11-response",
      payload: {
        id: "req-1",
        result: { windows: [] },
      },
    });
  });

  it("forwards list_windows to existing shadow-claw-x11-window", () => {
    const postMessage = jest.fn();
    const orchestrator = { agentWorker: { postMessage } };
    const host = document.createElement("div");
    const shadowRoot = host.attachShadow({ mode: "open" });
    const x11El = document.createElement("shadow-claw-x11-window") as any;
    x11El.listWindows = jest.fn(() => [
      {
        windowId: 101,
        title: "xeyes",
        width: 150,
        height: 100,
        mode: "normal",
        active: true,
      },
    ]);
    shadowRoot.appendChild(x11El);

    handleOrchestratorX11Request(shadowRoot, orchestrator, {
      id: "req-2",
      action: "list_windows",
      params: {},
    });

    expect(x11El.listWindows).toHaveBeenCalledTimes(1);
    expect(postMessage).toHaveBeenCalledWith({
      type: "vm-x11-response",
      payload: {
        id: "req-2",
        result: {
          windows: [
            {
              windowId: 101,
              title: "xeyes",
              width: 150,
              height: 100,
              mode: "normal",
              active: true,
            },
          ],
        },
      },
    });
  });

  it("responds with error for screenshot when no x11 host exists", () => {
    const postMessage = jest.fn();
    const orchestrator = { agentWorker: { postMessage } };
    const host = document.createElement("div");
    const shadowRoot = host.attachShadow({ mode: "open" });

    handleOrchestratorX11Request(shadowRoot, orchestrator, {
      id: "req-3",
      action: "screenshot",
      params: {},
    });

    expect(postMessage).toHaveBeenCalledWith({
      type: "vm-x11-response",
      payload: {
        id: "req-3",
        error: "No X11 windows are currently open.",
      },
    });
  });

  it("forwards screenshot to existing shadow-claw-x11-window and catches thrown errors", () => {
    const postMessage = jest.fn();
    const orchestrator = { agentWorker: { postMessage } };
    const host = document.createElement("div");
    const shadowRoot = host.attachShadow({ mode: "open" });
    const x11El = document.createElement("shadow-claw-x11-window") as any;
    x11El.captureWindowScreenshot = jest.fn(() => ({
      windowId: 101,
      title: "xeyes",
      width: 150,
      height: 100,
      capturedWidth: 150,
      capturedHeight: 100,
      mediaType: "image/png",
      data: "abc=",
    }));
    shadowRoot.appendChild(x11El);

    handleOrchestratorX11Request(shadowRoot, orchestrator, {
      id: "req-4",
      action: "screenshot",
      params: { windowId: 101, format: "png" },
    });

    expect(x11El.captureWindowScreenshot).toHaveBeenCalledWith({
      windowId: 101,
      format: "png",
    });
    expect(postMessage).toHaveBeenCalledWith({
      type: "vm-x11-response",
      payload: {
        id: "req-4",
        result: expect.objectContaining({ windowId: 101, data: "abc=" }),
      },
    });

    x11El.captureWindowScreenshot.mockImplementation(() => {
      throw new Error("X11 window 999 not found.");
    });
    handleOrchestratorX11Request(shadowRoot, orchestrator, {
      id: "req-5",
      action: "screenshot",
      params: { windowId: 999 },
    });
    expect(postMessage).toHaveBeenCalledWith({
      type: "vm-x11-response",
      payload: {
        id: "req-5",
        error: "X11 window 999 not found.",
      },
    });
  });

  it("responds with Unsupported X11 action error for unknown actions", () => {
    const postMessage = jest.fn();
    const orchestrator = { agentWorker: { postMessage } };
    const host = document.createElement("div");
    const shadowRoot = host.attachShadow({ mode: "open" });

    handleOrchestratorX11Request(shadowRoot, orchestrator, {
      id: "req-6",
      action: "unknown_action",
      params: {},
    });

    expect(postMessage).toHaveBeenCalledWith({
      type: "vm-x11-response",
      payload: {
        id: "req-6",
        error: expect.stringContaining("Unsupported X11 action"),
      },
    });
  });

  it("handles interact action and errors cleanly when x11 host is absent", () => {
    const postMessage = jest.fn();
    const orchestrator = { agentWorker: { postMessage } };
    const host = document.createElement("div");
    const shadowRoot = host.attachShadow({ mode: "open" });

    handleOrchestratorX11Request(shadowRoot, orchestrator, {
      id: "req-7",
      action: "interact",
      params: { action: "click", x: 10, y: 10 },
    });

    expect(postMessage).toHaveBeenCalledWith({
      type: "vm-x11-response",
      payload: {
        id: "req-7",
        error: "No X11 windows are currently open.",
      },
    });

    const x11El = document.createElement("shadow-claw-x11-window") as any;
    x11El.interactWithWindow = jest.fn(() => ({
      ok: true,
      windowId: 101,
      title: "xeyes",
      action: "click",
      detail: "Clicked left button at (10, 10)",
    }));
    shadowRoot.appendChild(x11El);

    handleOrchestratorX11Request(shadowRoot, orchestrator, {
      id: "req-8",
      action: "interact",
      params: { action: "click", windowId: 101, x: 10, y: 10 },
    });

    expect(x11El.interactWithWindow).toHaveBeenCalledWith({
      action: "click",
      windowId: 101,
      x: 10,
      y: 10,
    });
    expect(postMessage).toHaveBeenCalledWith({
      type: "vm-x11-response",
      payload: {
        id: "req-8",
        result: {
          ok: true,
          windowId: 101,
          title: "xeyes",
          action: "click",
          detail: "Clicked left button at (10, 10)",
        },
      },
    });
  });

  it("handles wait_for_window immediately, on window-change event, and on timeout", () => {
    jest.useFakeTimers();
    try {
      const postMessage = jest.fn();
      const orchestrator = { agentWorker: { postMessage } };
      const host = document.createElement("div");
      const shadowRoot = host.attachShadow({ mode: "open" });

      // 1. Immediate match
      const x11El = document.createElement("shadow-claw-x11-window") as any;
      x11El.listWindows = jest.fn(() => [
        {
          windowId: 101,
          title: "xeyes",
          width: 150,
          height: 100,
          mode: "normal",
          active: true,
        },
      ]);
      shadowRoot.appendChild(x11El);

      handleOrchestratorX11Request(shadowRoot, orchestrator, {
        id: "req-wait-1",
        action: "wait_for_window",
        params: { titleContains: "XEYE", timeoutMs: 500 },
      });

      expect(postMessage).toHaveBeenCalledWith({
        type: "vm-x11-response",
        payload: {
          id: "req-wait-1",
          result: {
            matched: true,
            window: expect.objectContaining({ windowId: 101, title: "xeyes" }),
            windows: [expect.objectContaining({ windowId: 101 })],
          },
        },
      });

      // 2. Waits when initially empty, resolves when shadow-claw-x11-windows-change fires
      postMessage.mockClear();
      let currentWindows: any[] = [];
      x11El.listWindows = jest.fn(() => currentWindows);

      handleOrchestratorX11Request(shadowRoot, orchestrator, {
        id: "req-wait-2",
        action: "wait_for_window",
        params: { titleContains: "xclock", timeoutMs: 1000 },
      });
      expect(postMessage).not.toHaveBeenCalled();

      currentWindows = [
        {
          windowId: 202,
          title: "xclock",
          width: 164,
          height: 164,
          mode: "normal",
          active: true,
        },
      ];
      x11El.dispatchEvent(
        new CustomEvent("shadow-claw-x11-windows-change", {
          bubbles: true,
          composed: true,
        }),
      );

      expect(postMessage).toHaveBeenCalledWith({
        type: "vm-x11-response",
        payload: {
          id: "req-wait-2",
          result: {
            matched: true,
            window: expect.objectContaining({ windowId: 202, title: "xclock" }),
            windows: [expect.objectContaining({ windowId: 202 })],
          },
        },
      });

      // 3. Timeout resolves cleanly with matched: false
      postMessage.mockClear();
      currentWindows = [];
      handleOrchestratorX11Request(shadowRoot, orchestrator, {
        id: "req-wait-3",
        action: "wait_for_window",
        params: { titleContains: "missing", timeoutMs: 300 },
      });

      jest.advanceTimersByTime(300);
      expect(postMessage).toHaveBeenCalledWith({
        type: "vm-x11-response",
        payload: {
          id: "req-wait-3",
          result: {
            matched: false,
            window: null,
            windows: [],
          },
        },
      });
    } finally {
      jest.useRealTimers();
    }
  });
});
