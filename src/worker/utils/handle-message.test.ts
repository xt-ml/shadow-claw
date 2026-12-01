import { jest } from "@jest/globals";

describe("handleMessage.js", () => {
  let handleMessage;
  let mockHandleCompact;
  let mockHandleInvoke;
  let mockOpenDatabase;
  let mockPendingTasks;
  let mockSetStorageRoot;
  let mockBootVM;
  let mockAttachTerminalWorkspaceAutoSync;
  let mockCreateTerminalSession;
  let mockFlushVMWorkspaceToHost;
  let mockGetVMStatus;
  let mockGetVMBootModePreference;
  let mockIsVMBusy;
  let mockPost;
  let mockSetVMBootHostPreference;
  let mockSetVMBootModePreference;
  let mockSetVMEnginePreference;
  let mockSetVMNetworkRelayURLPreference;
  let mockSetVMUnkernelAssetBaseUrlPreference;
  let mockShutdownVM;
  let mockSubscribeVMBootOutput;
  let mockSyncVMWorkspaceFromHost;
  let mockExecuteTool;

  beforeEach(async () => {
    jest.resetModules();

    mockHandleCompact = jest.fn();
    mockHandleInvoke = jest.fn();
    mockOpenDatabase = jest.fn();
    mockPendingTasks = new Map();
    mockSetStorageRoot = jest.fn();
    mockBootVM = jest.fn();
    mockAttachTerminalWorkspaceAutoSync = jest.fn();
    mockCreateTerminalSession = jest.fn();
    mockFlushVMWorkspaceToHost = (jest.fn() as any).mockResolvedValue(
      undefined,
    );
    mockGetVMStatus = jest.fn();
    mockGetVMBootModePreference = jest.fn(() => "disabled");
    mockIsVMBusy = jest.fn(() => false);
    mockPost = jest.fn();
    mockSetVMBootHostPreference = jest.fn();
    mockSetVMBootModePreference = jest.fn();
    mockSetVMEnginePreference = jest.fn();
    mockSetVMNetworkRelayURLPreference = jest.fn();
    mockSetVMUnkernelAssetBaseUrlPreference = jest.fn();
    mockShutdownVM = jest.fn();
    mockSubscribeVMBootOutput = jest.fn(() => jest.fn());
    mockSyncVMWorkspaceFromHost = (jest.fn() as any).mockResolvedValue(
      undefined,
    );
    mockExecuteTool = (jest.fn() as any).mockResolvedValue("ok");

    jest.unstable_mockModule("../../db/open-database.js", () => ({
      openDatabase: mockOpenDatabase,
    }));

    jest.unstable_mockModule("../../storage/storage.js", () => ({
      getOpfsRootDirName: jest.fn(() => "shadowclaw"),
      getStorageRoot: (jest.fn() as any).mockResolvedValue({
        name: "mock-root",
      }),
      getStorageStatus: jest.fn(() => ({
        type: "opfs",
        permission: "granted",
      })),
      invalidateStorageRoot: jest.fn(),
      isStaleHandleError: jest.fn(() => false),
      resetStorageDirectory: (jest.fn() as any).mockResolvedValue(undefined),
      setStorageRoot: mockSetStorageRoot,
    }));

    jest.unstable_mockModule("../../shell/vm.js", () => ({
      attachTerminalWorkspaceAutoSync: mockAttachTerminalWorkspaceAutoSync,
      bootVM: mockBootVM,
      createTerminalSession: mockCreateTerminalSession,
      executeInVM: jest.fn(),
      flushVMWorkspaceToHost: mockFlushVMWorkspaceToHost,
      getVMBootModePreference: mockGetVMBootModePreference,
      getVMStatus: mockGetVMStatus,
      isVMBusy: mockIsVMBusy,
      isVMReady: jest.fn(() => true),
      setVMBootHostPreference: mockSetVMBootHostPreference,
      setVMBootModePreference: mockSetVMBootModePreference,
      setVMEnginePreference: mockSetVMEnginePreference,
      setVMNetworkRelayURLPreference: mockSetVMNetworkRelayURLPreference,
      setVMUnkernelAssetBaseUrlPreference:
        mockSetVMUnkernelAssetBaseUrlPreference,
      subscribeVMBootOutput: mockSubscribeVMBootOutput,
      syncVMWorkspaceFromHost: mockSyncVMWorkspaceFromHost,
      shutdownVM: mockShutdownVM,
    }));

    jest.unstable_mockModule("./post.js", () => ({
      post: mockPost,
    }));

    jest.unstable_mockModule("./handle-invoke.js", () => ({
      handleInvoke: mockHandleInvoke,
    }));

    jest.unstable_mockModule("./handle-compact.js", () => ({
      handleCompact: mockHandleCompact,
    }));

    jest.unstable_mockModule("./pending-tasks.js", () => ({
      pendingTasks: mockPendingTasks,
    }));

    jest.unstable_mockModule("./execute-tool.js", () => ({
      executeTool: mockExecuteTool,
      resolveMcpReauth: jest.fn(),
    }));

    const module = await import("./handle-message.js");
    handleMessage = module.handleMessage;
  });

  it("should dispatch invoke message", async () => {
    const db: any = {} as any;
    (mockOpenDatabase as any).mockResolvedValue(db);

    const event: any = {
      data: { type: "invoke", payload: { some: "data" } },
    };

    await handleMessage(event);

    expect(mockHandleInvoke).toHaveBeenCalledWith(
      db,
      { some: "data" },
      expect.any(Object),
    );
  });

  it("should execute direct tool commands and post response", async () => {
    const db: any = {} as any;
    (mockOpenDatabase as any).mockResolvedValue(db);
    (mockExecuteTool as any).mockResolvedValue(
      "Chat history cleared successfully. New session started.",
    );

    const event: any = {
      data: {
        type: "execute-direct-tool",
        payload: {
          groupId: "tg:123",
          name: "clear_chat",
          input: {},
        },
      },
    };

    await handleMessage(event);

    expect(mockExecuteTool).toHaveBeenCalledWith(
      db,
      "clear_chat",
      {},
      "tg:123",
    );
    expect(mockPost).toHaveBeenCalledWith({
      type: "response",
      payload: {
        groupId: "tg:123",
        text: "Chat history cleared successfully. New session started.",
      },
    });
  });

  it("should dispatch compact message", async () => {
    const db: any = {} as any;
    (mockOpenDatabase as any).mockResolvedValue(db);

    const event: any = {
      data: { type: "compact", payload: { some: "data" } },
    };

    await handleMessage(event);

    expect(mockHandleCompact).toHaveBeenCalledWith(
      db,
      { some: "data" },
      expect.any(Object),
    );
  });

  it("should dispatch set-storage message", async () => {
    (mockOpenDatabase as any).mockResolvedValue({} as any);
    const event: any = {
      data: { type: "set-storage", payload: { storageHandle: "handle" } },
    };

    await handleMessage(event);

    expect(mockSetStorageRoot).toHaveBeenCalledWith("handle");
  });

  it("should handle task-list-response message", async () => {
    (mockOpenDatabase as any).mockResolvedValue({} as any);

    const resolve = jest.fn();
    mockPendingTasks.set("g1", resolve);

    const event: any = {
      data: {
        type: "task-list-response",
        payload: { groupId: "g1", tasks: ["t1"] },
      },
    };

    await handleMessage(event);

    expect(resolve).toHaveBeenCalledWith(["t1"]);

    expect(mockPendingTasks.has("g1")).toBe(false);
  });

  it("should handle database open failure", async () => {
    (mockOpenDatabase as any).mockRejectedValue(new Error("db fail"));
    const consoleSpy = jest
      .spyOn(console, "error")
      .mockImplementation(() => {});

    const event: any = {
      data: { type: "invoke", payload: {} },
    };

    await handleMessage(event);

    expect(consoleSpy).toHaveBeenCalledWith(
      "[Worker] Failed to open database:",
      expect.any(Error),
    );

    expect(mockHandleInvoke).not.toHaveBeenCalled();

    consoleSpy.mockRestore();
  });

  it("should handle set-storage without storageHandle", async () => {
    (mockOpenDatabase as any).mockResolvedValue({} as any);
    const event: any = {
      data: { type: "set-storage", payload: {} },
    };

    await handleMessage(event);

    expect(mockSetStorageRoot).not.toHaveBeenCalled();
  });

  it("should handle task-list-response when no pending resolver exists", async () => {
    (mockOpenDatabase as any).mockResolvedValue({} as any);

    const event: any = {
      data: {
        type: "task-list-response",
        payload: { groupId: "unknown", tasks: [] },
      },
    };

    // Should not throw
    await expect(handleMessage(event)).resolves.toBeUndefined();
  });

  it("should handle set-vm-mode message", async () => {
    (mockOpenDatabase as any).mockResolvedValue({} as any);
    (mockShutdownVM as any).mockResolvedValue(undefined);
    (mockBootVM as any).mockResolvedValue(undefined);

    await handleMessage({
      data: { type: "set-vm-mode", payload: { mode: "9p" } },
    });

    expect(mockSetVMBootModePreference).toHaveBeenCalledWith("9p");

    expect(mockShutdownVM).toHaveBeenCalled();

    expect(mockBootVM).toHaveBeenCalled();
  });

  it("should not block set-vm-mode on boot completion", async () => {
    (mockOpenDatabase as any).mockResolvedValue({} as any);
    (mockShutdownVM as any).mockResolvedValue(undefined);
    (mockBootVM as any).mockReturnValue(new Promise(() => {}));

    await expect(
      handleMessage({
        data: { type: "set-vm-mode", payload: { mode: "9p" } },
      }),
    ).resolves.toBeUndefined();

    expect(mockBootVM).toHaveBeenCalledTimes(1);
  });

  it("should not boot when vm mode is disabled", async () => {
    (mockOpenDatabase as any).mockResolvedValue({} as any);
    (mockShutdownVM as any).mockResolvedValue(undefined);

    await handleMessage({
      data: { type: "set-vm-mode", payload: { mode: "disabled" } },
    });

    expect(mockSetVMBootModePreference).toHaveBeenCalledWith("disabled");

    expect(mockShutdownVM).toHaveBeenCalled();

    expect(mockBootVM).not.toHaveBeenCalled();
  });

  it("should apply relay and boot host preferences without mode", async () => {
    (mockOpenDatabase as any).mockResolvedValue({} as any);
    (mockShutdownVM as any).mockResolvedValue(undefined);

    await handleMessage({
      data: {
        type: "set-vm-mode",
        payload: {
          bootHost: "https://example.com",
          networkRelayUrl: "wss://relay.widgetry.org/",
        },
      },
    });

    expect(mockSetVMBootHostPreference).toHaveBeenCalledWith(
      "https://example.com",
    );

    expect(mockSetVMNetworkRelayURLPreference).toHaveBeenCalledWith(
      "wss://relay.widgetry.org/",
    );

    expect(mockShutdownVM).toHaveBeenCalled();

    expect(mockBootVM).not.toHaveBeenCalled();
  });

  it("should open a worker-owned terminal session", async () => {
    const send = jest.fn();
    (mockOpenDatabase as any).mockResolvedValue({} as any);
    (mockGetVMStatus as any).mockReturnValue({
      ready: true,
      booting: false,
      bootAttempted: true,
      error: null,
    });

    (mockCreateTerminalSession as any).mockImplementation((onOutput) => {
      onOutput("booted\n");

      return { close: jest.fn(), send };
    });

    await handleMessage({
      data: { type: "vm-terminal-open" },
    });

    expect(mockCreateTerminalSession).toHaveBeenCalled();

    expect(mockPost).toHaveBeenCalledWith({
      type: "vm-terminal-output",
      payload: { chunk: "booted\n" },
    });

    expect(mockPost).toHaveBeenCalledWith({
      type: "vm-terminal-opened",
      payload: { ok: true },
    });
  });

  it("should not block terminal-opened on initial workspace sync", async () => {
    (mockOpenDatabase as any).mockResolvedValue({} as any);
    (mockGetVMStatus as any).mockReturnValue({
      ready: true,
      booting: false,
      bootAttempted: true,
      error: null,
    });

    (mockSyncVMWorkspaceFromHost as any).mockReturnValue(new Promise(() => {}));
    (mockCreateTerminalSession as any).mockReturnValue({
      close: jest.fn(),
      send: jest.fn(),
    });

    await expect(
      handleMessage({
        data: { type: "vm-terminal-open" },
      }),
    ).resolves.toBeUndefined();

    expect(mockCreateTerminalSession).toHaveBeenCalled();

    expect(mockPost).toHaveBeenCalledWith({
      type: "vm-terminal-opened",
      payload: { ok: true },
    });
  });

  it("should show a warning toast when initial workspace sync fails", async () => {
    (mockOpenDatabase as any).mockResolvedValue({} as any);
    (mockGetVMStatus as any).mockReturnValue({
      ready: true,
      booting: false,
      bootAttempted: true,
      error: null,
    });

    (mockCreateTerminalSession as any).mockReturnValue({
      close: jest.fn(),
      send: jest.fn(),
    });

    (mockSyncVMWorkspaceFromHost as any).mockRejectedValue(
      new Error("File not found"),
    );

    await expect(
      handleMessage({
        data: { type: "vm-terminal-open" },
      }),
    ).resolves.toBeUndefined();

    // Allow the async catch handler to run.
    await Promise.resolve();

    expect(mockPost).toHaveBeenCalledWith({
      type: "show-toast",
      payload: {
        message:
          "WebVM terminal connected, but workspace sync failed. File changes may not appear until the next sync.",
        type: "warning",
        duration: 5000,
      },
    });
  });

  it("should forward terminal input to the active session", async () => {
    const send = jest.fn();
    const close = jest.fn();
    (mockOpenDatabase as any).mockResolvedValue({} as any);
    (mockGetVMStatus as any).mockReturnValue({
      ready: true,
      booting: false,
      bootAttempted: true,
      error: null,
    });

    (mockCreateTerminalSession as any).mockReturnValue({ close, send });

    await handleMessage({
      data: { type: "vm-terminal-open" },
    });

    await handleMessage({
      data: { type: "vm-terminal-input", payload: { data: "ls\n" } },
    });

    await handleMessage({
      data: { type: "vm-terminal-close" },
    });

    expect(send).toHaveBeenCalledWith("ls\n");

    expect(close).toHaveBeenCalled();

    expect(mockPost).toHaveBeenCalledWith({
      type: "vm-terminal-closed",
      payload: { ok: true },
    });
  });

  it("flushes guest workspace changes on terminal close without reseeding host files", async () => {
    const send = jest.fn();
    const close = jest.fn();
    const db: any = {} as any;

    (mockOpenDatabase as any).mockResolvedValue(db);
    (mockGetVMStatus as any).mockReturnValue({
      ready: true,
      booting: false,
      bootAttempted: true,
      error: null,
    });

    (mockCreateTerminalSession as any).mockReturnValue({ close, send });

    await handleMessage({
      data: { type: "vm-terminal-open", payload: { groupId: "g1" } },
    });

    await handleMessage({
      data: { type: "vm-terminal-close", payload: { groupId: "g1" } },
    });

    expect(mockFlushVMWorkspaceToHost).toHaveBeenCalledWith({
      db,
      groupId: "g1",
    });

    expect(mockSyncVMWorkspaceFromHost).toHaveBeenCalledTimes(1);
  });

  it("silently syncs host workspace into the VM on request", async () => {
    const db: any = {} as any;

    (mockOpenDatabase as any).mockResolvedValue(db);
    (mockGetVMStatus as any).mockReturnValue({
      ready: true,
      booting: false,
      bootAttempted: true,
      error: null,
    });

    (mockCreateTerminalSession as any).mockReturnValue({
      close: jest.fn(),
      send: jest.fn(),
    });

    await handleMessage({
      data: { type: "vm-terminal-open", payload: { groupId: "g1" } },
    });

    mockSyncVMWorkspaceFromHost.mockClear();
    mockPost.mockClear();

    await handleMessage({
      data: { type: "vm-workspace-sync", payload: { groupId: "g1" } },
    });

    expect(mockSyncVMWorkspaceFromHost).toHaveBeenCalledWith({
      db,
      groupId: "g1",
    });

    expect(mockPost).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "vm-workspace-synced" }),
    );
  });

  it("ignores silent host-to-vm sync requests without an active terminal session", async () => {
    (mockOpenDatabase as any).mockResolvedValue({} as any);

    await handleMessage({
      data: { type: "vm-workspace-sync", payload: { groupId: "g1" } },
    });

    expect(mockSyncVMWorkspaceFromHost).not.toHaveBeenCalled();
  });

  it("should handle cancel message type", async () => {
    (mockOpenDatabase as any).mockResolvedValue({} as any);
    let capturedSignal;

    (mockHandleInvoke as any).mockImplementation(async (_, __, signal) => {
      capturedSignal = signal;
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const invokePromise = handleMessage({
      data: { type: "invoke", payload: { groupId: "g1" } },
    });

    const event: any = {
      data: { type: "cancel", payload: { groupId: "g1" } },
    };

    await Promise.resolve();

    await expect(handleMessage(event)).resolves.toBeUndefined();

    expect(capturedSignal).toBeDefined();

    expect(capturedSignal.aborted).toBe(true);

    await invokePromise;
  });

  describe("execute-task-tools with $pipe chaining", () => {
    it("should execute sequential tools and resolve pipe references", async () => {
      const db: any = {} as any;
      (mockOpenDatabase as any).mockResolvedValue(db);

      // Track calls to mockExecuteTool
      const executedCalls: any[] = [];
      (mockExecuteTool as any).mockImplementation((_db, name, input) => {
        executedCalls.push({ name, input });
        if (name === "tool1") return "output1";
        if (name === "tool2") return "output2";
        if (name === "tool3") return "output3";
        return "default";
      });

      const event: any = {
        data: {
          type: "execute-task-tools",
          payload: {
            groupId: "tg:123",
            isManual: true,
            tools: [
              {
                name: "tool1",
                input: { val: "start" },
              },
              {
                name: "tool2",
                input: {
                  prevVal: { $pipe: "prev" },
                  firstVal: { $pipe: 0 },
                },
              },
              {
                name: "tool3",
                input: {
                  namedVal: { $pipe: "tool1" },
                },
              },
            ],
          },
        },
      };

      await handleMessage(event);

      expect(executedCalls).toHaveLength(3);
      expect(executedCalls[0]).toEqual({
        name: "tool1",
        input: { val: "start" },
      });
      expect(executedCalls[1]).toEqual({
        name: "tool2",
        input: { prevVal: "output1", firstVal: "output1" },
      });
      expect(executedCalls[2]).toEqual({
        name: "tool3",
        input: { namedVal: "output1" },
      });

      expect(mockPost).toHaveBeenCalledWith({
        type: "response",
        payload: {
          groupId: "tg:123",
          text: "**Tool `tool1`**: output1\n\n**Tool `tool2`**: output2\n\n**Tool `tool3`**: output3",
        },
      });
    });

    it("should execute declarative skill chains through the same engine", async () => {
      const db: any = {} as any;
      (mockOpenDatabase as any).mockResolvedValue(db);
      (mockExecuteTool as any)
        .mockResolvedValueOnce("123")
        .mockResolvedValueOnce("toast shown");

      await handleMessage({
        data: {
          type: "execute-skill-tools",
          payload: {
            groupId: "g1",
            skillName: "toast-random-number",
            tools: [
              { name: "javascript", input: { code: "123" } },
              { name: "show_toast", input: { message: { $pipe: "prev" } } },
            ],
          },
        },
      });

      expect(mockExecuteTool).toHaveBeenNthCalledWith(
        1,
        db,
        "javascript",
        { code: "123" },
        "g1",
        { isScheduledTask: false, isTaskExecution: false },
      );
      expect(mockExecuteTool).toHaveBeenNthCalledWith(
        2,
        db,
        "show_toast",
        { message: "123" },
        "g1",
        { isScheduledTask: false, isTaskExecution: false },
      );
      expect(mockPost).toHaveBeenCalledWith({
        type: "response",
        payload: {
          groupId: "g1",
          text: "**Tool `javascript`**: 123\n\n**Tool `show_toast`**: toast shown",
        },
      });
    });
  });

  describe("vm engine switching and resize", () => {
    it("defers engine switch when VM is busy and restarts when idle", async () => {
      (mockOpenDatabase as any).mockResolvedValue({} as any);
      mockGetVMBootModePreference.mockReturnValue("auto");

      mockIsVMBusy.mockReturnValue(true);
      await handleMessage({
        data: { type: "set-vm-mode", payload: { engine: "v86" } },
      });
      expect(mockSetVMEnginePreference).toHaveBeenCalledWith("v86");
      expect(mockShutdownVM).not.toHaveBeenCalled();

      mockIsVMBusy.mockReturnValue(false);
      await handleMessage({
        data: {
          type: "set-vm-mode",
          payload: {
            engine: "unkernel",
            unkernelAssetBaseUrl: "https://cdn.example.com/uk/",
          },
        },
      });
      expect(mockSetVMEnginePreference).toHaveBeenCalledWith("unkernel");
      expect(mockSetVMUnkernelAssetBaseUrlPreference).toHaveBeenCalledWith(
        "https://cdn.example.com/uk/",
      );
      expect(mockShutdownVM).toHaveBeenCalledTimes(1);
      expect(mockBootVM).toHaveBeenCalledTimes(1);
    });

    it("forwards vm-terminal-resize to active session", async () => {
      const db: any = {} as any;
      const resize = jest.fn();
      (mockOpenDatabase as any).mockResolvedValue(db);
      (mockGetVMStatus as any).mockReturnValue({
        ready: true,
        booting: false,
        bootAttempted: true,
        error: null,
      });
      (mockCreateTerminalSession as any).mockReturnValue({
        close: jest.fn(),
        send: jest.fn(),
        resize,
      });

      await handleMessage({
        data: { type: "vm-terminal-open", payload: { groupId: "g1" } },
      });

      await handleMessage({
        data: { type: "vm-terminal-resize", payload: { cols: 100, rows: 35 } },
      });
      expect(resize).toHaveBeenCalledWith(100, 35);

      await handleMessage({
        data: { type: "vm-terminal-close", payload: { groupId: "g1" } },
      });
    });

    it("resolves concurrent vm-terminal-open after in-flight boot completes", async () => {
      const db: any = {} as any;
      (mockOpenDatabase as any).mockResolvedValue(db);

      let resolveBoot!: () => void;
      let status: any = {
        ready: false,
        booting: true,
        bootAttempted: true,
        error: null,
      };
      (mockGetVMStatus as any).mockImplementation(() => status);
      mockBootVM.mockImplementationOnce(
        () =>
          new Promise<void>((res) => {
            resolveBoot = () => {
              status = {
                ready: true,
                booting: false,
                bootAttempted: true,
                error: null,
              };
              res();
            };
          }),
      );
      (mockCreateTerminalSession as any).mockReturnValue({
        close: jest.fn(),
        send: jest.fn(),
        resize: jest.fn(),
      });

      const firstOpen = handleMessage({
        data: { type: "vm-terminal-open", payload: { groupId: "g1" } },
      });
      await new Promise((r) => setTimeout(r, 0));

      const secondOpen = handleMessage({
        data: { type: "vm-terminal-open", payload: { groupId: "g2" } },
      });
      await new Promise((r) => setTimeout(r, 0));

      expect(mockBootVM).toHaveBeenCalledTimes(1);
      resolveBoot();
      await Promise.all([firstOpen, secondOpen]);
      await new Promise((r) => setTimeout(r, 0));

      expect(mockCreateTerminalSession).toHaveBeenCalledTimes(1);
      const openedCalls = (mockPost as any).mock.calls.filter(
        ([msg]: any[]) => msg?.type === "vm-terminal-opened",
      );
      expect(openedCalls.length).toBeGreaterThanOrEqual(2);

      await handleMessage({
        data: { type: "vm-terminal-close", payload: { groupId: "g2" } },
      });
    });

    it("cancels in-flight vm-terminal-open when vm-terminal-close arrives", async () => {
      const db: any = {} as any;
      (mockOpenDatabase as any).mockResolvedValue(db);
      (mockCreateTerminalSession as any).mockClear();

      let resolveBoot!: () => void;
      let status: any = {
        ready: false,
        booting: true,
        bootAttempted: true,
        error: null,
      };
      (mockGetVMStatus as any).mockImplementation(() => status);
      mockBootVM.mockImplementationOnce(
        () =>
          new Promise<void>((res) => {
            resolveBoot = () => {
              status = {
                ready: true,
                booting: false,
                bootAttempted: true,
                error: null,
              };
              res();
            };
          }),
      );

      const pendingOpen = handleMessage({
        data: { type: "vm-terminal-open", payload: { groupId: "g1" } },
      });
      await new Promise((r) => setTimeout(r, 0));

      await handleMessage({
        data: { type: "vm-terminal-close", payload: { groupId: "g1" } },
      });

      resolveBoot();
      await pendingOpen;
      await new Promise((r) => setTimeout(r, 0));

      expect(mockCreateTerminalSession).not.toHaveBeenCalled();
    });

    it("emits vm-terminal-closed when set-vm-mode interrupts an in-flight vm-terminal-open", async () => {
      const db: any = {} as any;
      (mockOpenDatabase as any).mockResolvedValue(db);
      (mockPost as any).mockClear();

      let resolveBoot!: () => void;
      let status: any = {
        ready: false,
        booting: true,
        bootAttempted: true,
        error: null,
      };
      (mockGetVMStatus as any).mockImplementation(() => status);
      mockBootVM.mockImplementationOnce(
        () =>
          new Promise<void>((res) => {
            resolveBoot = () => {
              status = {
                ready: true,
                booting: false,
                bootAttempted: true,
                error: null,
              };
              res();
            };
          }),
      );

      const pendingOpen = handleMessage({
        data: { type: "vm-terminal-open", payload: { groupId: "g1" } },
      });
      await new Promise((r) => setTimeout(r, 0));

      mockIsVMBusy.mockReturnValue(false);
      await handleMessage({
        data: { type: "set-vm-mode", payload: { mode: "9p" } },
      });

      expect(mockPost).toHaveBeenCalledWith({
        type: "vm-terminal-closed",
        payload: { ok: true },
      });

      resolveBoot();
      await pendingOpen;
    });
  });
});
