import { jest } from "@jest/globals";

const mockSandboxedEval = jest.fn();
let vmStatusSubscriber: ((status: any) => void) | undefined;
let vmAudioSubscriber: ((port: any, meta: any) => void) | undefined;
let vmUsbSubscriber: ((port: any, meta: any) => void) | undefined;
let vmBluetoothSubscriber: ((port: any, meta: any) => void) | undefined;
let vmSerialSubscriber: ((port: any, meta: any) => void) | undefined;
let vmX11Subscriber: ((port: any, meta: any) => void) | undefined;

describe("worker and worker/agent.js", () => {
  let agentModule: any;
  let workerModule: any;
  let stripHtml: any;

  beforeAll(() => {
    self.postMessage = jest.fn();
  });

  beforeAll(async () => {
    // Mock the dependencies that agent.mjs imports
    jest.unstable_mockModule("../config/config.js", () => ({
      ASSISTANT_NAME: "example",
      BASH_DEFAULT_TIMEOUT_SEC: 120,
      BASH_MAX_TIMEOUT_SEC: 1800,
      DEFAULT_SUBAGENT_MAX_PARALLEL: 5,
      DEFAULT_SUBAGENT_WORKSPACE_MODE: "automatic",
      DEFAULT_PROMPT_API_FALLBACK_MODEL: "onnx-community/Qwen3-0.6B-ONNX",
      DEFAULT_TASK_SERVER_URL: "http://localhost:8888/schedule",
      TASK_SERVER_ENABLED: false,
      CONFIG_KEYS: {
        PROVIDER: "provider",
        API_KEY: "api_key",
        MODEL: "model",
        MAX_TOKENS: "max_tokens",
        VM_BOOT_MODE: "vm_boot_mode",
        VM_BOOT_HOST: "vm_boot_host",
        VM_ENGINE: "vm_engine",
        VM_UNKERNEL_ASSET_BASE_URL: "vm_unkernel_asset_base_url",
        SUBAGENT_MAX_PARALLEL: "subagent_max_parallel",
        SUBAGENT_WORKSPACE_MODE: "subagent_workspace_mode",
        VM_NETWORK_RELAY_URL: "vm_network_relay_url",
        VM_UNKERNEL_ALPINE_MIRROR: "vm_unkernel_alpine_mirror",
        VM_UNKERNEL_DATA_DISK_MODE: "vm_unkernel_data_disk_mode",
        VM_UNKERNEL_DATA_DISK_SIZE_GIB: "vm_unkernel_data_disk_size_gib",
        VM_UNKERNEL_DEBIAN_MIRROR: "vm_unkernel_debian_mirror",
        VM_UNKERNEL_DISTRO: "vm_unkernel_distro",
        VM_UNKERNEL_GATEWAY_URL: "vm_unkernel_gateway_url",
        VM_UNKERNEL_MEMORY_MIB: "vm_unkernel_memory_mib",
        VM_UNKERNEL_NET_MODE: "vm_unkernel_net_mode",
        VM_UNKERNEL_RELEASE_TAG: "vm_unkernel_release_tag",
        VM_UNKERNEL_WISP_URL: "vm_unkernel_wisp_url",
        VM_SOUND_ENABLED: "vm_sound_enabled",
        VM_X11_ENABLED: "vm_x11_enabled",
        VM_X11_TRANSPORT: "vm_x11_transport",
        VM_BASH_TIMEOUT_SEC: "vm_bash_timeout_sec",
        VM_BASH_FULL_INTERNET_ACCESS: "vm_bash_full_internet_access",
      },
      DEFAULT_GROUP_ID: "br:main",
      DEFAULT_CONTROL_PLANE_ENABLED: false,
      DEFAULT_CONTROL_PLANE_TRANSPORT: "http",
      DEFAULT_MAX_ITERATIONS: 50,
      FETCH_MAX_RESPONSE: 1000,
      DEFAULT_VM_BOOT_HOST: "https://xt-ml.github.io/v86/",
      DEFAULT_VM_BOOT_MODE: "disabled",
      DEFAULT_DEV_HOST: "localhost",
      DEFAULT_DEV_PORT: 8888,
      GENERAL_ACCOUNT_PROVIDER_CAPABILITIES: {},
      getGeneralAccountProviderCapabilities: jest.fn(() => null),
      getModelMaxTokens: jest.fn(() => 4096),
      getProvider: jest.fn(),
      getProviderApiKeyConfigKey: jest.fn(
        (providerId: string) => `api_key:${providerId}`,
      ),
      getProviderTokenAuthScheme: jest.fn(() => ({
        headerName: "Authorization",
        headerPrefix: "Bearer ",
      })),
      OPFS_ROOT: "shadowclaw",
      OAUTH_PROVIDER_DEFINITIONS: {},
      LLAMAFILE_PROXY_URL: "/proxy/llamafile",
      PROVIDERS: [],
      buildTriggerPattern: jest.fn(),
    }));

    jest.unstable_mockModule("../db/get-config.js", () => ({
      getConfig: jest.fn(async (_db: any, key: string) => {
        if (key === "vm_boot_mode") {
          return "ext2";
        }
        return undefined;
      }),
    }));

    jest.unstable_mockModule("../db/set-config.js", () => ({
      setConfig: jest.fn(),
    }));

    jest.unstable_mockModule("../db/open-database.js", () => ({
      openDatabase: jest.fn(),
    }));

    jest.unstable_mockModule("../shell/vm.js", () => ({
      attachTerminalWorkspaceAutoSync: jest.fn(),
      bootVM: jest.fn(),
      createTerminalSession: jest.fn(),
      executeInVM: jest.fn(),
      executeInVMRaw: jest.fn(),
      flushVMWorkspaceToHost: jest.fn(),
      getVMBootModePreference: jest.fn(),
      getVMBootModeRevision: jest.fn(() => 0),
      getEffectiveVMUnkernelDistro: jest.fn(() => "alpine"),
      getVMEnginePreference: jest.fn(() => "unkernel"),
      getVMBootHostPreference: jest.fn(),
      getVMNetworkRelayURLPreference: jest.fn(),
      getVMUnkernelAssetBaseUrlPreference: jest.fn(() => null),
      getVMUnkernelDataDiskModePreference: jest.fn(() => "persistent"),
      getVMUnkernelNetModePreference: jest.fn(() => "auto"),
      getVMSoundEnabledPreference: jest.fn(() => true),
      getVMX11EnabledPreference: jest.fn(() => true),
      getVMX11TransportPreference: jest.fn(() => "tcp"),
      getVMStatus: jest.fn(),
      isTerminalSessionActive: jest.fn(() => false),
      isVMBusy: jest.fn(() => false),
      isVMReady: jest.fn(),
      normalizeVMEngine: jest.fn((v: unknown) =>
        v === "v86" ? "v86" : "unkernel",
      ),
      readTerminalSessionOutput: jest.fn(() => ({
        active: false,
        output: "",
        lines: 0,
        totalLines: 0,
        truncated: false,
      })),
      resetUnkernelVMDataDisk: jest.fn(),
      sendToActiveTerminalSession: jest.fn(() => false),
      setVMAllowFullInternetAccessPreference: jest.fn(),
      setVMBootHostPreference: jest.fn(),
      setVMBootModePreference: jest.fn(),
      setVMEnginePreference: jest.fn(),
      setVMNetworkRelayURLPreference: jest.fn(),
      setVMUnkernelAlpineMirrorPreference: jest.fn(),
      setVMUnkernelAssetBaseUrlPreference: jest.fn(),
      setVMUnkernelDataDiskModePreference: jest.fn(),
      setVMUnkernelDataDiskSizeGiBPreference: jest.fn(),
      setVMUnkernelDebianMirrorPreference: jest.fn(),
      setVMUnkernelDiskNamespacePreference: jest.fn(),
      setVMUnkernelDistroPreference: jest.fn(),
      setVMUnkernelGatewayUrlPreference: jest.fn(),
      setVMUnkernelMemoryMiBPreference: jest.fn(),
      setVMUnkernelNetModePreference: jest.fn(),
      setVMUnkernelReleaseTagPreference: jest.fn(),
      setVMUnkernelWispUrlPreference: jest.fn(),
      setVMProvisionDistroOverride: jest.fn(),
      setVMProvisionMinMemoryMiB: jest.fn(),
      setVMProvisionNetworkOverride: jest.fn(),
      setVMSoundEnabledPreference: jest.fn(),
      setVMUsbEnabledPreference: jest.fn(),
      setVMBluetoothEnabledPreference: jest.fn(),
      setVMSerialEnabledPreference: jest.fn(),
      setVMX11EnabledPreference: jest.fn(),
      setVMX11TransportPreference: jest.fn(),
      shutdownVM: jest.fn(),
      stageFilesInVM: jest.fn(),
      subscribeVMBootOutput: jest.fn(),
      subscribeVMAudioConnection: jest.fn((cb: any) => {
        vmAudioSubscriber = cb;
        return jest.fn();
      }),
      subscribeVMUsbConnection: jest.fn((cb: any) => {
        vmUsbSubscriber = cb;
        return jest.fn();
      }),
      subscribeVMBluetoothConnection: jest.fn((cb: any) => {
        vmBluetoothSubscriber = cb;
        return jest.fn();
      }),
      subscribeVMSerialConnection: jest.fn((cb: any) => {
        vmSerialSubscriber = cb;
        return jest.fn();
      }),
      subscribeVMStatus: jest.fn((cb: any) => {
        vmStatusSubscriber = cb;
      }),
      subscribeVMX11Connection: jest.fn((cb: any) => {
        vmX11Subscriber = cb;
        return jest.fn();
      }),
      syncVMWorkspaceFromHost: jest.fn(),
      syncVMDataDisk: jest.fn(),
    }));

    jest.unstable_mockModule("../subsystems/providers/providers.js", () => ({
      buildHeaders: jest.fn(),
      formatRequest: jest.fn(),
      getContextLimit: jest.fn(),
      parseResponse: jest.fn(),
      normalizeMeshLlmResult: jest.fn((r) => r),
    }));

    jest.unstable_mockModule("../shell/shell.js", () => ({
      executeShell: jest.fn(),
    }));

    jest.unstable_mockModule("../storage/list-group-files.js", () => ({
      listGroupFiles: jest.fn(),
    }));

    jest.unstable_mockModule("../storage/read-group-file.js", () => ({
      readGroupFile: jest.fn(),
    }));

    jest.unstable_mockModule("../storage/storage.js", () => ({
      getOpfsRootDirName: jest.fn(() => "shadowclaw"),
      getStorageRoot: jest.fn(),
      setStorageRoot: jest.fn(),
      getStorageStatus: jest.fn(() => ({ type: "opfs" })),
      invalidateStorageRoot: jest.fn(),
      isStaleHandleError: jest.fn(),
    }));

    jest.unstable_mockModule("../storage/write-group-file.js", () => ({
      writeGroupFile: jest.fn(),
    }));

    jest.unstable_mockModule("../subsystems/tools/tools.js", () => ({
      TOOL_DEFINITIONS: [],
    }));

    jest.unstable_mockModule("../utils/ulid.js", () => ({
      ulid: jest.fn(() => "01AN4Z07BY79KA1307SR9X4MV3"),
    }));

    jest.unstable_mockModule("./utils/sandboxed-eval.js", () => ({
      sandboxedEval: mockSandboxedEval,
    }));

    // Import from agent.mjs for unit testing
    agentModule = await import("./agent.js");

    // Import extracted utilities
    const stripHtmlModule = await import("../utils/html.js");
    stripHtml = stripHtmlModule.stripHtml;

    // Import from worker.ts to verify no exports
    workerModule = await import("./worker.js");
  });

  describe("agent utilities (src/worker/agent.mjs)", () => {
    describe("worker module", () => {
      it("should have no exports", () => {
        expect(Object.keys(workerModule)).toEqual([]);
      });

      it("handles auto and 9p boot modes and string boot hosts", async () => {
        const { getConfig } = await import("../db/get-config.js");
        const {
          setVMAllowFullInternetAccessPreference,
          setVMBootModePreference,
          setVMBootHostPreference,
          setVMUnkernelAssetBaseUrlPreference,
          setVMUnkernelDataDiskModePreference,
          setVMUnkernelDataDiskSizeGiBPreference,
          setVMUnkernelMemoryMiBPreference,
          setVMUnkernelNetModePreference,
          setVMUnkernelWispUrlPreference,
          setVMUnkernelGatewayUrlPreference,
          bootVM,
        } = await import("../shell/vm.js");

        (getConfig as any).mockImplementation(async (_db: any, key: string) => {
          if (key === "vm_boot_mode") return "auto";
          if (key === "vm_boot_host") return "https://example.com/vm";
          if (key === "vm_bash_full_internet_access") return "true";
          if (key === "vm_unkernel_memory_mib") return "1024";
          if (key === "vm_unkernel_data_disk_mode") return "ephemeral";
          if (key === "vm_unkernel_data_disk_size_gib") return "16";
          if (key === "vm_unkernel_net_mode") return "wisp";
          if (key === "vm_unkernel_wisp_url") return "wss://wisp.example/";
          if (key === "vm_unkernel_gateway_url") return "wss://gw.example/";
          return undefined;
        });

        const autoSpecifier = "./worker.js?test=auto";
        await import(autoSpecifier);
        await new Promise((r) => setTimeout(r, 0));

        expect(setVMBootModePreference).toHaveBeenCalledWith("auto");
        expect(setVMUnkernelAssetBaseUrlPreference).toHaveBeenCalledWith(
          "https://xt-ml.github.io/unkernel/",
        );
        expect(setVMBootHostPreference).toHaveBeenCalledWith(
          "https://example.com/vm",
        );
        expect(setVMAllowFullInternetAccessPreference).toHaveBeenCalledWith(
          true,
        );
        expect(setVMUnkernelMemoryMiBPreference).toHaveBeenCalledWith("1024");
        expect(setVMUnkernelDataDiskModePreference).toHaveBeenCalledWith(
          "ephemeral",
        );
        expect(setVMUnkernelDataDiskSizeGiBPreference).toHaveBeenCalledWith(
          "16",
        );
        expect(setVMUnkernelNetModePreference).toHaveBeenCalledWith("wisp");
        expect(setVMUnkernelWispUrlPreference).toHaveBeenCalledWith(
          "wss://wisp.example/",
        );
        expect(setVMUnkernelGatewayUrlPreference).toHaveBeenCalledWith(
          "wss://gw.example/",
        );

        (getConfig as any).mockImplementation(async (_db: any, key: string) => {
          if (key === "vm_boot_mode") return "9p";
          return undefined;
        });

        const ninePSpecifier = "./worker.js?test=9p";
        await import(ninePSpecifier);
        expect(setVMBootModePreference).toHaveBeenCalledWith("9p");
        expect(bootVM).toHaveBeenCalled();
      });

      it("handles eager boot error gracefully", async () => {
        const { getConfig } = await import("../db/get-config.js");
        const { bootVM } = await import("../shell/vm.js");
        const warnSpy = jest
          .spyOn(console, "warn")
          .mockImplementation(() => {});

        (getConfig as any).mockImplementation(async (_db: any, key: string) => {
          if (key === "vm_boot_mode") return "ext2";
          if (key === "vm_x11_transport") return "unix";
          return undefined;
        });
        (bootVM as any).mockRejectedValueOnce(new Error("VM boot failed"));

        try {
          const errSpecifier = "./worker.js?test=err";
          await import(errSpecifier);
          // wait a microtick for the unhandled promise catch
          await new Promise((r) => setTimeout(r, 10));
          expect(warnSpy).toHaveBeenCalledWith(
            expect.stringContaining("[WebVM] Eager boot failed:"),
            expect.any(Error),
          );
          const vmMod = await import("../shell/vm.js");
          expect(vmMod.setVMX11TransportPreference).toHaveBeenCalledWith(
            "unix",
          );
        } finally {
          warnSpy.mockRestore();
        }
      });

      it("gates non-set-vm-mode messages until persisted VM config hydration completes", async () => {
        const { openDatabase } = await import("../db/open-database.js");
        const { getConfig } = await import("../db/get-config.js");
        const vmMod = await import("../shell/vm.js");
        const setBootModeSpy = vmMod.setVMBootModePreference as any;
        const getStatusSpy = vmMod.getVMStatus as any;
        const bootSpy = vmMod.bootVM as any;

        setBootModeSpy.mockClear();
        getStatusSpy.mockClear();
        bootSpy.mockClear();

        let resolveOpenDb!: (db: any) => void;
        (openDatabase as any)
          .mockImplementationOnce(
            () =>
              new Promise((resolve) => {
                resolveOpenDb = resolve;
              }),
          )
          .mockResolvedValue({});
        (getConfig as any).mockImplementation(async (_db: any, key: string) => {
          if (key === "vm_boot_mode") return "auto";
          return undefined;
        });
        getStatusSpy.mockReturnValue({
          ready: false,
          booting: false,
          bootAttempted: false,
          error: null,
        });

        const hydrationGateSpecifier = "./worker.js?test=hydration-gate";
        await import(hydrationGateSpecifier);
        const onmessage = (global.self as any).onmessage;
        expect(typeof onmessage).toBe("function");

        const terminalOpenPromise = onmessage({
          data: { type: "vm-terminal-open", payload: { groupId: "g1" } },
        });
        await new Promise((r) => setTimeout(r, 5));

        // handleMessage must not run vm-terminal-open while vmConfigReady is still pending
        expect(getStatusSpy).not.toHaveBeenCalled();

        resolveOpenDb({});
        await terminalOpenPromise;
        await new Promise((r) => setTimeout(r, 10));

        expect(setBootModeSpy).toHaveBeenCalledWith("auto");
        expect(getStatusSpy).toHaveBeenCalled();
        expect(bootSpy).toHaveBeenCalled();

        // Explicit set-vm-mode must bypass vmConfigReady and run immediately
        let resolveDelayedDb!: (db: any) => void;
        (openDatabase as any)
          .mockImplementationOnce(
            () =>
              new Promise((resolve) => {
                resolveDelayedDb = resolve;
              }),
          )
          .mockResolvedValue({});
        try {
          const modePromise = onmessage({
            data: { type: "set-vm-mode", payload: { mode: "disabled" } },
          });
          await new Promise((r) => setTimeout(r, 0));
          expect(typeof resolveDelayedDb).toBe("function");
          resolveDelayedDb({});
          await modePromise;
        } finally {
          (openDatabase as any).mockReset();
        }
      });
    });

    describe("stripHtml", () => {
      it("should remove script and style tags", () => {
        const html =
          "<div>Hello<script>alert(1)</script><style>body{}</style> World</div>";
        expect(stripHtml(html)).toBe("Hello World");
      });

      it("should remove HTML tags and keep text", () => {
        const html = "<p>This is <b>bold</b> text.</p>";
        expect(stripHtml(html)).toBe("This is bold text.");
      });

      it("should decode common entities", () => {
        const html = "Fish &amp; Chips &lt; &gt; &quot;quote&quot;";
        expect(stripHtml(html)).toBe('Fish & Chips < > "quote"');
      });
    });

    describe("executeTool", () => {
      beforeEach(() => {
        mockSandboxedEval.mockReset();
      });

      it("should handle unknown tool", async () => {
        const result = await agentModule.executeTool(
          {},
          "unknown_tool",
          {},
          "group",
        );
        expect(result).toBe("Unknown tool: unknown_tool");
      });

      it("should handle javascript tool with eval", async () => {
        (mockSandboxedEval as any).mockResolvedValueOnce({
          ok: true,
          value: 2,
        });

        const result = await agentModule.executeTool(
          {},
          "javascript",
          { code: "1 + 1" },
          "group",
        );
        expect(mockSandboxedEval).toHaveBeenCalledWith(
          "return (1 + 1);",
          undefined,
          false,
          undefined,
        );
        expect(result).toBe("2");
      });

      it("should handle javascript error", async () => {
        (mockSandboxedEval as any).mockResolvedValueOnce({
          ok: false,
          error: "fail",
        });

        const result = await agentModule.executeTool(
          {},
          "javascript",
          { code: "throw new Error('fail')" },
          "group",
        );
        expect(mockSandboxedEval).toHaveBeenCalledWith(
          "return (throw new Error('fail'));",
          undefined,
          false,
          undefined,
        );
        expect(result).toContain("JavaScript error: fail");
      });
    });
  });

  describe("Web Worker interface", () => {
    it("should respond to messages via handleMessage", async () => {
      // Mock self and postMessage
      const postMessageSpy = jest.fn();
      (global.self as any) = {
        postMessage: postMessageSpy,
      };

      try {
        // Mock openDatabase failure or success is fine, let's just mock it to return a dummy db
        const { openDatabase } = await import("../db/open-database.js");
        (openDatabase as any).mockResolvedValueOnce({} as any);

        // Call handleMessage directly
        await agentModule.handleMessage({
          data: {
            type: "invoke",
            payload: {
              groupId: "test-group",
              messages: [],
              systemPrompt: "test prompt",
              apiKey: "test-key",
              model: "test-model",
              maxTokens: 100,
              provider: "test-provider",
            },
          },
        });

        expect(postMessageSpy).toHaveBeenCalledWith(
          expect.objectContaining({
            type: "error",
            payload: expect.objectContaining({
              groupId: "test-group",
              error: "Unknown provider: test-provider",
            }),
          }),
        );
      } finally {
        delete (global as any).self;
      }
    });

    it("posts vm-audio-connection message transferring MessagePort when subscriber fires", () => {
      const postMessageSpy = jest.fn();
      (global.self as any) = {
        postMessage: postMessageSpy,
      };

      const fakePort = { close: jest.fn() };
      vmAudioSubscriber?.(fakePort, {
        connectionId: "unkernel-audio-1",
        engine: "unkernel",
        sampleRate: 48000,
      });

      expect(postMessageSpy).toHaveBeenCalledWith(
        {
          type: "vm-audio-connection",
          payload: {
            connectionId: "unkernel-audio-1",
            engine: "unkernel",
            sampleRate: 48000,
            port: fakePort,
          },
        },
        [fakePort],
      );

      delete (global as any).self;
    });

    it("posts vm-usb-connection message transferring MessagePort when subscriber fires", () => {
      const postMessageSpy = jest.fn();
      (global.self as any) = {
        postMessage: postMessageSpy,
      };

      const fakePort = { close: jest.fn() };
      vmUsbSubscriber?.(fakePort, {
        connectionId: "unkernel-usb-1",
        engine: "unkernel",
        ports: 4,
      });

      expect(postMessageSpy).toHaveBeenCalledWith(
        {
          type: "vm-usb-connection",
          payload: {
            connectionId: "unkernel-usb-1",
            engine: "unkernel",
            ports: 4,
            port: fakePort,
          },
        },
        [fakePort],
      );

      delete (global as any).self;
    });

    it("posts vm-bluetooth-connection message transferring MessagePort when subscriber fires", () => {
      const postMessageSpy = jest.fn();
      (global.self as any) = {
        postMessage: postMessageSpy,
      };

      const fakePort = { close: jest.fn() };
      vmBluetoothSubscriber?.(fakePort, {
        connectionId: "unkernel-bt-1",
        engine: "unkernel",
        address: "AA:BB:CC:DD:EE:01",
      });

      expect(postMessageSpy).toHaveBeenCalledWith(
        {
          type: "vm-bluetooth-connection",
          payload: {
            connectionId: "unkernel-bt-1",
            engine: "unkernel",
            address: "AA:BB:CC:DD:EE:01",
            port: fakePort,
          },
        },
        [fakePort],
      );

      delete (global as any).self;
    });

    it("posts vm-serial-connection message transferring MessagePort when subscriber fires", () => {
      const postMessageSpy = jest.fn();
      (global.self as any) = {
        postMessage: postMessageSpy,
      };

      const fakePort = { close: jest.fn() };
      vmSerialSubscriber?.(fakePort, {
        connectionId: "unkernel-serial-1",
        engine: "unkernel",
        ports: 4,
      });

      expect(postMessageSpy).toHaveBeenCalledWith(
        {
          type: "vm-serial-connection",
          payload: {
            connectionId: "unkernel-serial-1",
            engine: "unkernel",
            ports: 4,
            port: fakePort,
          },
        },
        [fakePort],
      );

      delete (global as any).self;
    });

    it("posts vm-x11-connection message transferring MessagePort when subscriber fires", () => {
      const postMessageSpy = jest.fn();
      (global.self as any) = {
        postMessage: postMessageSpy,
      };

      const fakePort = { close: jest.fn() };
      vmX11Subscriber?.(fakePort, {
        connectionId: "x11-6000-1",
        display: 0,
        vsockPort: 6000,
      });

      expect(postMessageSpy).toHaveBeenCalledWith(
        {
          type: "vm-x11-connection",
          payload: {
            connectionId: "x11-6000-1",
            display: 0,
            vsockPort: 6000,
            port: fakePort,
          },
        },
        [fakePort],
      );

      delete (global as any).self;
    });

    it("posts vm-status message when vmStatusSubscriber fires", () => {
      const postMessageSpy = jest.fn();
      (global.self as any) = {
        postMessage: postMessageSpy,
      };

      try {
        expect(vmStatusSubscriber).toBeDefined();
        vmStatusSubscriber?.({ ready: true, mode: "ext2" });
        expect(postMessageSpy).toHaveBeenCalledWith({
          type: "vm-status",
          payload: { ready: true, mode: "ext2" },
        });
      } finally {
        delete (global as any).self;
      }
    });

    it("defers initial vm-status emission until config hydration completes and sets boot mode before engine", async () => {
      const { openDatabase } = await import("../db/open-database.js");
      const { getConfig } = await import("../db/get-config.js");
      const vmMod = await import("../shell/vm.js");
      const subscribeSpy = vmMod.subscribeVMStatus as any;
      const setBootModeSpy = vmMod.setVMBootModePreference as any;
      const setEngineSpy = vmMod.setVMEnginePreference as any;

      const postMessageSpy = jest.fn();
      (global.self as any) = {
        postMessage: postMessageSpy,
      };

      const origSubscribeImpl = subscribeSpy.getMockImplementation();
      const origSetBootModeImpl = setBootModeSpy.getMockImplementation();
      const origSetEngineImpl = setEngineSpy.getMockImplementation();

      let currentListener: ((status: any) => void) | undefined;
      let bootModeValue = "disabled";
      let engineValue = "unkernel";
      const emitSimulatedStatus = () => {
        currentListener?.({
          ready: false,
          booting: false,
          bootAttempted: false,
          engine: engineValue,
          error:
            bootModeValue === "disabled"
              ? "WebVM is disabled. Enable it in Settings to use WebVM."
              : null,
        });
      };

      subscribeSpy.mockImplementation((cb: any) => {
        currentListener = cb;
        emitSimulatedStatus();
        return () => {};
      });
      setBootModeSpy.mockImplementation((mode: string) => {
        bootModeValue = mode;
        emitSimulatedStatus();
      });
      setEngineSpy.mockImplementation((engine: string) => {
        engineValue = engine;
        emitSimulatedStatus();
      });

      let resolveDb!: (db: any) => void;
      (openDatabase as any).mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveDb = resolve;
          }),
      );
      (getConfig as any).mockImplementation(async (_db: any, key: string) => {
        if (key === "vm_boot_mode") return "auto";
        if (key === "vm_engine") return "unkernel";
        return undefined;
      });

      setBootModeSpy.mockClear();
      setEngineSpy.mockClear();

      try {
        const deferSpecifier = "./worker.js?test=defer-status-hydration";
        await import(deferSpecifier);
        await new Promise((r) => setTimeout(r, 5));

        expect(postMessageSpy).not.toHaveBeenCalledWith(
          expect.objectContaining({
            type: "vm-status",
            payload: expect.objectContaining({
              error: expect.stringContaining("WebVM is disabled"),
            }),
          }),
        );

        resolveDb({});
        await new Promise((r) => setTimeout(r, 15));

        expect(setBootModeSpy).toHaveBeenCalledWith("auto");
        expect(setEngineSpy).toHaveBeenCalledWith("unkernel");
        expect(setBootModeSpy.mock.invocationCallOrder[0]).toBeLessThan(
          setEngineSpy.mock.invocationCallOrder[0],
        );

        expect(postMessageSpy).not.toHaveBeenCalledWith(
          expect.objectContaining({
            type: "vm-status",
            payload: expect.objectContaining({
              error: expect.stringContaining("WebVM is disabled"),
            }),
          }),
        );
        expect(postMessageSpy).toHaveBeenCalledWith({
          type: "vm-status",
          payload: expect.objectContaining({ error: null }),
        });

        // Early set-vm-mode while DB hydration is pending unlocks vm-status immediately
        let resolveEarlyDb!: (db: any) => void;
        (openDatabase as any).mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              resolveEarlyDb = resolve;
            }),
        );
        bootModeValue = "disabled";
        postMessageSpy.mockClear();

        const earlySpecifier = "./worker.js?test=early-set-vm-mode";
        await import(earlySpecifier);
        const onmessage = (global.self as any).onmessage;
        await onmessage({
          data: { type: "set-vm-mode", payload: { mode: "auto" } },
        });
        currentListener?.({
          ready: false,
          booting: false,
          bootAttempted: false,
          engine: "unkernel",
          error: null,
        });
        expect(postMessageSpy).toHaveBeenCalledWith({
          type: "vm-status",
          payload: expect.objectContaining({ error: null }),
        });
        resolveEarlyDb({});
        await new Promise((r) => setTimeout(r, 5));
      } finally {
        subscribeSpy.mockImplementation(origSubscribeImpl);
        setBootModeSpy.mockImplementation(origSetBootModeImpl);
        setEngineSpy.mockImplementation(origSetEngineImpl);
        (openDatabase as any).mockReset();
        delete (global as any).self;
      }
    });

    it("still hydrates other persisted VM settings when an early set-vm-mode arrives with mode, and gates partial set-vm-mode on vmConfigReady", async () => {
      const { openDatabase } = await import("../db/open-database.js");
      const { getConfig } = await import("../db/get-config.js");
      const vmMod = await import("../shell/vm.js");
      const setBootModeSpy = vmMod.setVMBootModePreference as any;
      const setAllowInternetSpy =
        vmMod.setVMAllowFullInternetAccessPreference as any;
      const setNetModeSpy = vmMod.setVMUnkernelNetModePreference as any;
      const getBootModeSpy = vmMod.getVMBootModePreference as any;
      const getStatusSpy = vmMod.getVMStatus as any;
      const bootSpy = vmMod.bootVM as any;
      const shutdownSpy = vmMod.shutdownVM as any;

      const postMessageSpy = jest.fn();
      (global.self as any) = {
        postMessage: postMessageSpy,
      };

      try {
        // Case A: early { mode: "auto" } before DB resolves still hydrates allowFullInternetAccess + netMode
        setBootModeSpy.mockClear();
        setAllowInternetSpy.mockClear();
        setNetModeSpy.mockClear();
        shutdownSpy.mockClear();
        bootSpy.mockClear();
        getBootModeSpy.mockReturnValue("auto");
        getStatusSpy.mockReturnValue({ ready: true, booting: false });

        let resolveDbA!: (db: any) => void;
        (openDatabase as any).mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              resolveDbA = resolve;
            }),
        );
        (getConfig as any).mockImplementation(async (_db: any, key: string) => {
          if (key === "vm_boot_mode") return "disabled";
          if (key === "vm_bash_full_internet_access") return "true";
          if (key === "vm_unkernel_net_mode") return "packages";
          return undefined;
        });

        const earlyHydrateSpecifier =
          "./worker.js?test=early-mode-still-hydrates";
        await import(earlyHydrateSpecifier);
        const onmessageA = (global.self as any).onmessage;
        await onmessageA({
          data: { type: "set-vm-mode", payload: { mode: "auto" } },
        });
        expect(setBootModeSpy).toHaveBeenCalledWith("auto");

        setBootModeSpy.mockClear();
        resolveDbA({});
        await new Promise((r) => setTimeout(r, 15));

        expect(setBootModeSpy).not.toHaveBeenCalledWith("disabled");
        expect(setAllowInternetSpy).toHaveBeenCalledWith(true);
        expect(setNetModeSpy).toHaveBeenCalledWith("packages");
        expect(shutdownSpy).toHaveBeenCalled();

        // Case B: partial set-vm-mode ({ unkernelNetMode: "packages" }) waits for vmConfigReady and is not overwritten by stale DB value
        setBootModeSpy.mockClear();
        setAllowInternetSpy.mockClear();
        setNetModeSpy.mockClear();
        shutdownSpy.mockClear();
        bootSpy.mockClear();
        (openDatabase as any).mockResolvedValue({});

        let resolveDbB!: (db: any) => void;
        (openDatabase as any).mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              resolveDbB = resolve;
            }),
        );
        (getConfig as any).mockImplementation(async (_db: any, key: string) => {
          if (key === "vm_boot_mode") return "auto";
          if (key === "vm_bash_full_internet_access") return "true";
          if (key === "vm_unkernel_net_mode") return "off";
          return undefined;
        });

        const partialGateSpecifier =
          "./worker.js?test=partial-set-vm-mode-gates";
        await import(partialGateSpecifier);
        const onmessageB = (global.self as any).onmessage;
        const partialPromise = onmessageB({
          data: {
            type: "set-vm-mode",
            payload: { unkernelNetMode: "packages" },
          },
        });
        await new Promise((r) => setTimeout(r, 5));

        // Partial set-vm-mode must wait for hydration so allowFullInternetAccess is hydrated first
        expect(setNetModeSpy).not.toHaveBeenCalled();

        resolveDbB({});
        await partialPromise;
        await new Promise((r) => setTimeout(r, 10));

        expect(setBootModeSpy).toHaveBeenCalledWith("auto");
        expect(setAllowInternetSpy).toHaveBeenCalledWith(true);
        // Must end with the new explicit "packages" setting, never clobbered by stale DB "off"
        expect(setNetModeSpy).toHaveBeenLastCalledWith("packages");
        expect(setNetModeSpy).not.toHaveBeenCalledWith("off");
      } finally {
        (openDatabase as any).mockReset();
        delete (global as any).self;
      }
    });

    it("defaults vm_boot_mode to disabled when stored config is unset", async () => {
      const { openDatabase } = await import("../db/open-database.js");
      const { getConfig } = await import("../db/get-config.js");
      const vmMod = await import("../shell/vm.js");
      const setBootModeSpy = vmMod.setVMBootModePreference as any;

      (global.self as any) = { postMessage: jest.fn() };
      try {
        setBootModeSpy.mockClear();
        (openDatabase as any).mockResolvedValue({});
        (getConfig as any).mockResolvedValue(undefined);

        const unsetBootModeSpecifier =
          "./worker.js?test=default-disabled-boot-mode";
        await import(unsetBootModeSpecifier);
        await new Promise((r) => setTimeout(r, 10));

        expect(setBootModeSpy).toHaveBeenCalledWith("disabled");
      } finally {
        (openDatabase as any).mockReset();
        delete (global as any).self;
      }
    });
  });

  describe("Toast helper functions (on globalThis)", () => {
    let postMessageSpy: any;

    beforeEach(() => {
      postMessageSpy = jest.fn();
      (global.self as any) = {
        postMessage: postMessageSpy,
      };
    });

    afterEach(() => {
      delete (global as any).self;
    });

    it("should call showToast with default type", () => {
      (globalThis as any).showToast("Test message");
      expect(postMessageSpy).toHaveBeenCalledWith({
        type: "show-toast",
        payload: { message: "Test message", type: "info", duration: undefined },
      });
    });

    it("should call showToast with custom type and duration", () => {
      (globalThis as any).showToast("Warning message", "warning", 5000);
      expect(postMessageSpy).toHaveBeenCalledWith({
        type: "show-toast",
        payload: {
          message: "Warning message",
          type: "warning",
          duration: 5000,
        },
      });
    });

    it("should call showSuccess", () => {
      (globalThis as any).showSuccess("Success message", 3000);
      expect(postMessageSpy).toHaveBeenCalledWith({
        type: "show-toast",
        payload: {
          message: "Success message",
          type: "success",
          duration: 3000,
        },
      });
    });

    it("should call showError", () => {
      (globalThis as any).showError("Error message");
      expect(postMessageSpy).toHaveBeenCalledWith({
        type: "show-toast",
        payload: {
          message: "Error message",
          type: "error",
          duration: undefined,
        },
      });
    });

    it("should call showWarning", () => {
      (globalThis as any).showWarning("Warning message");
      expect(postMessageSpy).toHaveBeenCalledWith({
        type: "show-toast",
        payload: {
          message: "Warning message",
          type: "warning",
          duration: undefined,
        },
      });
    });

    it("should call showInfo", () => {
      (globalThis as any).showInfo("Info message", 2000);
      expect(postMessageSpy).toHaveBeenCalledWith({
        type: "show-toast",
        payload: { message: "Info message", type: "info", duration: 2000 },
      });
    });
  });
});
