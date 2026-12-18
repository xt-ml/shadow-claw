import { jest } from "@jest/globals";
import { handleOrchestratorX11Connection } from "./handle-orchestrator-x11-connection.js";

describe("handleOrchestratorX11Connection", () => {
  it("no-ops when shadowRoot or port is missing without loading component", async () => {
    const load = jest.fn<() => Promise<void>>(async () => {});
    await handleOrchestratorX11Connection(
      null,
      { port: {} as MessagePort },
      load,
    );
    const host = document.createElement("div");
    const root = host.attachShadow({ mode: "open" });
    await handleOrchestratorX11Connection(root, {} as any, load);
    expect(load).not.toHaveBeenCalled();
  });

  it("lazily loads x11-window, creates element once, and attaches each port", async () => {
    const host = document.createElement("div");
    const root = host.attachShadow({ mode: "open" });
    const attachConnection = jest.fn();

    const load = jest.fn(async (_name: string) => {
      // Simulate element registration attaching attachConnection method
      const existing = root.querySelector("shadow-claw-x11-window") as any;
      if (existing) {
        existing.attachConnection = attachConnection;
      }
    });

    // Override createElement or attach method via prototype/mutation observer
    const origCreate = document.createElement.bind(document);
    const spy = jest
      .spyOn(document, "createElement")
      .mockImplementation((tag: string, options?: ElementCreationOptions) => {
        const el = origCreate(tag, options) as any;
        if (tag === "shadow-claw-x11-window") {
          el.attachConnection = attachConnection;
        }
        return el;
      });

    try {
      const port1 = { id: 1 } as unknown as MessagePort;
      const port2 = { id: 2 } as unknown as MessagePort;

      await handleOrchestratorX11Connection(
        root,
        { connectionId: "c1", display: 0, vsockPort: 6000, port: port1 },
        load,
      );
      await handleOrchestratorX11Connection(
        root,
        { connectionId: "c2", display: 0, vsockPort: 6000, port: port2 },
        load,
      );

      expect(load).toHaveBeenCalledTimes(2);
      expect(load).toHaveBeenCalledWith("x11-window");
      expect(root.querySelectorAll("shadow-claw-x11-window")).toHaveLength(1);
      expect(attachConnection).toHaveBeenNthCalledWith(1, port1);
      expect(attachConnection).toHaveBeenNthCalledWith(2, port2);
    } finally {
      spy.mockRestore();
    }
  });

  it("applies backdropEnabled option to shadow-claw-x11-window via setBackdropEnabled", async () => {
    const host = document.createElement("div");
    const root = host.attachShadow({ mode: "open" });
    const setBackdropEnabled = jest.fn();
    const attachConnection = jest.fn();
    const load = jest.fn(async () => {});

    const origCreate = document.createElement.bind(document);
    const spy = jest
      .spyOn(document, "createElement")
      .mockImplementation((tag: string, options?: ElementCreationOptions) => {
        const el = origCreate(tag, options) as any;
        if (tag === "shadow-claw-x11-window") {
          el.attachConnection = attachConnection;
          el.setBackdropEnabled = setBackdropEnabled;
        }
        return el;
      });

    try {
      const port = { id: 3 } as unknown as MessagePort;
      await handleOrchestratorX11Connection(root, { port }, load, false);
      expect(setBackdropEnabled).toHaveBeenLastCalledWith(false);

      await handleOrchestratorX11Connection(root, { port }, load, true);
      expect(setBackdropEnabled).toHaveBeenLastCalledWith(true);
    } finally {
      spy.mockRestore();
    }
  });

  it("forwards dragAndDropConfig, keyboardConfig, and stageFilesHandler when provided", async () => {
    const host = document.createElement("div");
    const root = host.attachShadow({ mode: "open" });
    const setDragAndDropConfig = jest.fn();
    const setKeyboardConfig = jest.fn();
    const setStageFilesHandler = jest.fn();
    const setLauncherHandler = jest.fn();
    const attachConnection = jest.fn();
    const load = jest.fn(async () => {});

    const origCreate = document.createElement.bind(document);
    const spy = jest
      .spyOn(document, "createElement")
      .mockImplementation((tag: string, options?: ElementCreationOptions) => {
        const el = origCreate(tag, options) as any;
        if (tag === "shadow-claw-x11-window") {
          el.attachConnection = attachConnection;
          el.setDragAndDropConfig = setDragAndDropConfig;
          el.setKeyboardConfig = setKeyboardConfig;
          el.setStageFilesHandler = setStageFilesHandler;
          el.setLauncherHandler = setLauncherHandler;
        }
        return el;
      });

    try {
      const port = { id: 4 } as unknown as MessagePort;
      const dnd = {
        enabled: true,
        mode: "xdnd" as const,
        stagingDir: "/home/user/drops",
        persistToWorkspace: false,
        maxFileBytes: 1024,
        maxTotalBytes: 2048,
        maxFilesPerDrop: 5,
        allowTextDrop: true,
        showImportButton: "always" as const,
      };
      const kbd = {
        virtualKeyboard: "auto" as const,
        showToolbar: "auto" as const,
        showToggleButton: "always" as const,
        unicodeKeymap: true,
        captureShortcuts: true,
        layout: "en",
      };
      const handler = jest.fn(async () => []);
      const launcherHandler = {
        list: jest.fn(async () => []),
        launch: jest.fn(async () => ({ ok: true, id: "x" })),
        icon: jest.fn(async () => null),
      };
      const launcherOptions = { showIcons: false };

      await handleOrchestratorX11Connection(root, { port }, load, false, null, {
        dragAndDropConfig: dnd,
        keyboardConfig: kbd,
        stageFilesHandler: handler,
        launcher: { handler: launcherHandler, options: launcherOptions },
      });

      expect(setDragAndDropConfig).toHaveBeenCalledWith(dnd);
      expect(setKeyboardConfig).toHaveBeenCalledWith(kbd);
      expect(setStageFilesHandler).toHaveBeenCalledWith(handler);
      expect(setLauncherHandler).toHaveBeenCalledWith(
        launcherHandler,
        launcherOptions,
      );
      expect(attachConnection).toHaveBeenCalledWith(port);
    } finally {
      spy.mockRestore();
    }
  });
});
