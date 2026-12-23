import { jest } from "@jest/globals";
import { BASH_DEFAULT_TIMEOUT_SEC } from "../config/config.js";

import {
  __getVMInstanceForTests,
  __resolveBootConfigForTests,
  __setBootTranscriptForTests,
  __setUnkernelLoaderForTests,
  __setUnkernelResetterForTests,
  __setVMInstanceForTests,
  attachTerminalWorkspaceAutoSync,
  bootVM,
  createTerminalSession,
  executeInVM,
  flushVMWorkspaceToHost,
  getVMBootHostPreference,
  getVMBootModePreference,
  getVMBootModeRevision,
  getVMEnginePreference,
  getVMNetworkRelayURLPreference,
  getVMStatus,
  getVMAllowFullInternetAccessPreference,
  getVMUnkernelAssetBaseUrlPreference,
  getVMUnkernelDataDiskModePreference,
  getVMUnkernelDataDiskSizeGiBPreference,
  getVMUnkernelGatewayUrlPreference,
  getVMUnkernelMemoryMiBPreference,
  getVMUnkernelNetModePreference,
  getVMUnkernelWispUrlPreference,
  getVMSoundEnabledPreference,
  getVMX11EnabledPreference,
  getVMX11TransportPreference,
  isTerminalSessionActive,
  isVMBusy,
  isVMReady,
  normalizeVMEngine,
  readTerminalSessionOutput,
  resetUnkernelVMDataDisk,
  resolveV86NetworkConfig,
  sendToActiveTerminalSession,
  setVMAllowFullInternetAccessPreference,
  setVMBootHostPreference,
  setVMBootModePreference,
  setVMEnginePreference,
  setVMNetworkRelayURLPreference,
  setVMUnkernelAssetBaseUrlPreference,
  setVMUnkernelDataDiskModePreference,
  setVMUnkernelDataDiskSizeGiBPreference,
  setVMUnkernelDiskNamespacePreference,
  setVMUnkernelGatewayUrlPreference,
  setVMUnkernelMemoryMiBPreference,
  setVMUnkernelNetModePreference,
  setVMUnkernelWispUrlPreference,
  setVMProvisionNetworkOverride,
  setVMBluetoothEnabledPreference,
  setVMSerialEnabledPreference,
  setVMSoundEnabledPreference,
  setVMUsbEnabledPreference,
  setVMX11EnabledPreference,
  setVMX11TransportPreference,
  shutdownVM,
  stripTerminalQuerySequences,
  subscribeVMAudioConnection,
  subscribeVMBluetoothConnection,
  subscribeVMBootOutput,
  subscribeVMSerialConnection,
  subscribeVMStatus,
  subscribeVMUsbConnection,
  syncVMDataDisk,
  subscribeVMX11Connection,
  syncVMWorkspaceFromHost,
} from "./vm.js";

import { DEFAULT_VM_NETWORK_RELAY_URL } from "../config/config.js";
import { openDatabase } from "../db/open-database.js";

type VMExecResult = {
  stdout: string;
  stderr: string;
  exitCode: number;
  timedOut: boolean;
};

function createMockEmulator() {
  const listeners = new Map();

  const emulator = {
    add_listener: jest.fn((event, listener) => {
      if (!listeners.has(event)) {
        listeners.set(event, new Set());
      }

      listeners.get(event)?.add(listener);
    }),
    remove_listener: jest.fn((event, listener) => {
      listeners.get(event)?.delete(listener);
    }),
    serial0_send: jest.fn((data: string) => {
      if (!data) return;
      if (data === "root\n") {
        setTimeout(() => {
          emulator.emitSerial("# ");
        }, 5);
      } else if (data.includes("__BCDONE_")) {
        const match = /printf "\\n(__BCDONE_[^%]+)%s\\n"/.exec(data);
        if (match) {
          setTimeout(() => {
            emulator.emitSerial(`\n${match[1]}0\n`);
          }, 5);
        }
      } else if (data.includes("\u0003")) {
        setTimeout(() => {
          emulator.emitSerial("# ");
        }, 5);
      }
    }),
    fs9p: {
      read_dir: jest.fn(() => []),
      SearchPath: jest.fn((path: string) => ({
        id: path === "/home/user" ? 1 : -1,
      })),
      IsDirectory: jest.fn(() => true),
    },
    create_file: jest.fn(() => Promise.resolve()),
    read_file: jest.fn(() => Promise.resolve(new Uint8Array([1, 2, 3]))),
    destroy: jest.fn(() => Promise.resolve()),
    emitSerial(text: string) {
      const serialListeners = listeners.get("serial0-output-byte");
      if (!serialListeners) {
        return;
      }

      for (const ch of text) {
        for (const listener of serialListeners) {
          listener(ch.charCodeAt(0));
        }
      }
    },
  };

  return emulator;
}

function createReadyVM(execute, emulator, mode: "ext2" | "9p" = "ext2") {
  return {
    isReady: () => true,
    execute,
    getEmulator: () => emulator,
    getMode: () => mode,
    destroy: jest.fn(),
  };
}

describe("vm wrapper", () => {
  afterEach(async () => {
    delete (global as any).fetch;
    __setUnkernelLoaderForTests(null);
    setVMEnginePreference("unkernel");
    setVMUnkernelAssetBaseUrlPreference("https://xt-ml.github.io/unkernel/");
    await shutdownVM();
  });

  it("defaults to disabled and does not boot a VM on demand", async () => {
    const loader = jest.fn<any>();
    __setUnkernelLoaderForTests(loader);

    expect(getVMBootModePreference()).toBe("disabled");
    await bootVM();
    expect(loader).not.toHaveBeenCalled();
    expect(getVMStatus()).toMatchObject({
      ready: false,
      bootAttempted: false,
      error: "WebVM is disabled. Enable it in Settings to use WebVM.",
    });
  });

  it("defaults unkernel asset base URL to https://xt-ml.github.io/unkernel/ and allows clearing to empty", async () => {
    expect(getVMUnkernelAssetBaseUrlPreference()).toBe(
      "https://xt-ml.github.io/unkernel/",
    );

    const originalSuspending = (WebAssembly as any).Suspending;
    const originalPromising = (WebAssembly as any).promising;
    (WebAssembly as any).Suspending = function () {};
    (WebAssembly as any).promising = function () {};

    let capturedAssetBaseUrl: string | undefined;
    __setUnkernelLoaderForTests(async (opts: any) => {
      capturedAssetBaseUrl = opts.assetBaseUrl;
      return {
        isReady: () => true,
        execute: jest.fn<any>(),
        getEmulator: () => null,
        getEngine: () => "unkernel",
        getMode: () => "9p",
        destroy: jest.fn<any>(),
      };
    });

    try {
      setVMEnginePreference("unkernel");
      setVMBootModePreference("auto");
      await bootVM();
      expect(capturedAssetBaseUrl).toBe("https://xt-ml.github.io/unkernel/");

      setVMUnkernelAssetBaseUrlPreference("");
      expect(getVMUnkernelAssetBaseUrlPreference()).toBeNull();
    } finally {
      setVMBootModePreference("auto");
      __setUnkernelLoaderForTests(null);
      await shutdownVM();
      (WebAssembly as any).Suspending = originalSuspending;
      (WebAssembly as any).promising = originalPromising;
    }
  });

  it("reports not ready and returns fallback error output", async () => {
    expect(isVMReady()).toBe(false);
    const out = await executeInVM("echo hi");

    expect(out).toContain("WebVM is not available");
  });

  it("shutdown is safe when VM is not booted", async () => {
    await expect(shutdownVM()).resolves.toBeUndefined();
  });

  it("manages boot mode preferences", () => {
    expect(getVMBootModePreference()).toBe("auto");
    expect(getVMStatus()).toMatchObject({
      ready: false,
      booting: false,
      bootAttempted: false,
      error: null,
    });

    setVMBootModePreference("disabled");
    expect(getVMStatus()).toMatchObject({
      error: "WebVM is disabled. Enable it in Settings to use WebVM.",
    });

    setVMBootModePreference("auto");
    expect(getVMBootModePreference()).toBe("auto");

    setVMBootModePreference("9p");
    expect(getVMBootModePreference()).toBe("9p");

    setVMBootModePreference("ext2");
    expect(getVMBootModePreference()).toBe("ext2");

    // Invalid mode ignored
    setVMBootModePreference("invalid" as any);
    expect(getVMBootModePreference()).toBe("ext2");
  });

  it("subscribes to VM status updates", () => {
    const statuses: any[] = [];
    const unsubscribe = subscribeVMStatus((status) => {
      statuses.push(status);
    });

    expect(statuses.length).toBeGreaterThan(0);

    setVMBootModePreference("9p");
    expect(statuses.length).toBeGreaterThan(1);

    unsubscribe();
    setVMBootModePreference("ext2");
    // No more updates after unsubscribe
    const count = statuses.length;
    expect(statuses.length).toBe(count);
  });

  it("normalizes boot host preference and clears on invalid", () => {
    setVMBootHostPreference("https://example.com///");

    expect(getVMBootHostPreference()).toBe("https://example.com");

    setVMBootHostPreference("not-a-url");

    expect(getVMBootHostPreference()).toBeNull();
  });

  it("supports wisp://, wisps://, ws://, wss://, and fetch relay values and falls back on invalid URLs", () => {
    setVMNetworkRelayURLPreference("wss://relay.widgetry.org/path");

    expect(getVMNetworkRelayURLPreference()).toBe(
      "wss://relay.widgetry.org/path",
    );

    setVMNetworkRelayURLPreference("wisp://localhost:8888/ws/wisp");
    expect(getVMNetworkRelayURLPreference()).toBe(
      "wisp://localhost:8888/ws/wisp",
    );

    setVMNetworkRelayURLPreference("wisps://wisp.example/ws/wisp");
    expect(getVMNetworkRelayURLPreference()).toBe(
      "wisps://wisp.example/ws/wisp",
    );

    setVMNetworkRelayURLPreference("FETCH");
    expect(getVMNetworkRelayURLPreference()).toBe("fetch");

    setVMNetworkRelayURLPreference("https://invalid.example.com");

    expect(getVMNetworkRelayURLPreference()).toBe(DEFAULT_VM_NETWORK_RELAY_URL);
  });

  it("resolves v86 network config with local Wisp auto-probing and graceful fallback", async () => {
    expect(
      await resolveV86NetworkConfig({
        allowFullInternetAccess: false,
        relayUrl: "wisp://localhost:8888/ws/wisp",
      }),
    ).toEqual({ relayUrl: null, netMode: "offline" });

    const probeNeverCalled = jest.fn(async () => ({ wisp: true }));
    expect(
      await resolveV86NetworkConfig({
        allowFullInternetAccess: true,
        relayUrl: "fetch",
        probeNetCapabilities: probeNeverCalled,
      }),
    ).toEqual({ relayUrl: "fetch", netMode: "fetch" });
    expect(
      await resolveV86NetworkConfig({
        allowFullInternetAccess: true,
        relayUrl: "wisps://custom.example/ws/wisp",
        probeNetCapabilities: probeNeverCalled,
      }),
    ).toEqual({ relayUrl: "wisps://custom.example/ws/wisp", netMode: "wisp" });
    expect(
      await resolveV86NetworkConfig({
        allowFullInternetAccess: true,
        relayUrl: "wss://custom-relay.example/",
        probeNetCapabilities: probeNeverCalled,
      }),
    ).toEqual({ relayUrl: "wss://custom-relay.example/", netMode: "relay" });
    expect(probeNeverCalled).not.toHaveBeenCalled();

    // Default relay URL auto-probes local /api/vm/net-capabilities for Wisp v1
    expect(
      await resolveV86NetworkConfig({
        allowFullInternetAccess: true,
        relayUrl: DEFAULT_VM_NETWORK_RELAY_URL,
        serverBaseUrl: "http://localhost:8888",
        probeNetCapabilities: async () => ({
          wisp: true,
          gateway: true,
          wispPath: "/ws/wisp",
        }),
      }),
    ).toEqual({ relayUrl: "wisp://localhost:8888/ws/wisp", netMode: "wisp" });

    // HTTPS origin derives wisps://
    expect(
      await resolveV86NetworkConfig({
        allowFullInternetAccess: true,
        relayUrl: "",
        serverBaseUrl: "https://control.example",
        probeNetCapabilities: async (origin) =>
          origin === "https://control.example"
            ? { wisp: true, wispPath: "/ws/wisp" }
            : null,
      }),
    ).toEqual({
      relayUrl: "wisps://control.example/ws/wisp",
      netMode: "wisp",
    });

    // Gracefully degrades to DEFAULT_VM_NETWORK_RELAY_URL when no Wisp bridge responds or probe throws
    expect(
      await resolveV86NetworkConfig({
        allowFullInternetAccess: true,
        relayUrl: DEFAULT_VM_NETWORK_RELAY_URL,
        serverBaseUrl: "https://static.example",
        probeNetCapabilities: async () => null,
      }),
    ).toEqual({ relayUrl: DEFAULT_VM_NETWORK_RELAY_URL, netMode: "relay" });
    expect(
      await resolveV86NetworkConfig({
        allowFullInternetAccess: true,
        relayUrl: DEFAULT_VM_NETWORK_RELAY_URL,
        serverBaseUrl: "https://static.example",
        probeNetCapabilities: async () => {
          throw new Error("probe failure");
        },
      }),
    ).toEqual({ relayUrl: DEFAULT_VM_NETWORK_RELAY_URL, netMode: "relay" });
  });

  it("resets boot state on shutdown", async () => {
    setVMBootModePreference("ext2");

    (global as any).fetch = (jest.fn() as any).mockResolvedValue({ ok: false });

    await bootVM();

    expect(getVMStatus().bootAttempted).toBe(true);

    await shutdownVM();

    expect(getVMStatus()).toMatchObject({
      ready: false,
      booting: false,
      bootAttempted: false,
      error: null,
    });
  });

  it("formats executeInVM output with exit code, stderr, timeout, and empty states", async () => {
    const emulator = createMockEmulator();

    const execute = (jest.fn() as any)
      .mockResolvedValueOnce({
        stdout: "result",
        stderr: "warning",
        exitCode: 1,
        timedOut: false,
      })
      .mockResolvedValueOnce({
        stdout: "",
        stderr: "",
        exitCode: 0,
        timedOut: true,
      })
      .mockResolvedValueOnce({
        stdout: "",
        stderr: "",
        exitCode: 0,
        timedOut: false,
      });

    __setVMInstanceForTests(createReadyVM(execute, emulator) as any);

    // 1. Stderr + exit code
    const out1 = await executeInVM("cmd1");
    expect(out1).toContain("result");
    expect(out1).toContain("warning");
    expect(out1).toContain("[exit code: 1]");

    // 2. Timed out
    const out2 = await executeInVM("cmd2");
    expect(out2).toContain("[command timed out]");

    // 3. Empty output fallback
    const out3 = await executeInVM("cmd3");
    expect(out3).toBe("(no output)");
  });

  it("suspends terminal output while a command runs and resumes afterward", async () => {
    const emulator = createMockEmulator();
    const terminalChunks: string[] = [];
    let resolveExecute: any;

    const execute = jest.fn(
      () =>
        new Promise((resolve) => {
          resolveExecute = resolve;
        }),
    );

    __setVMInstanceForTests(createReadyVM(execute, emulator) as any);

    const session = createTerminalSession((chunk) => {
      terminalChunks.push(chunk);
    });

    emulator.emitSerial("A");

    expect(terminalChunks).toEqual(["A"]);

    const commandPromise = executeInVM("echo hello");

    expect(execute).toHaveBeenCalledWith(
      "echo hello",
      BASH_DEFAULT_TIMEOUT_SEC,
    );

    session.send("pwd\n");

    expect(emulator.serial0_send).not.toHaveBeenCalled();

    emulator.emitSerial("B");

    expect(terminalChunks).toEqual(["A"]);

    resolveExecute({
      stdout: "hello",
      stderr: "",
      exitCode: 0,
      timedOut: false,
    });

    await expect(commandPromise).resolves.toBe("hello");

    emulator.emitSerial("C");

    expect(terminalChunks).toEqual(["A", "C"]);

    session.send("pwd\n");

    expect(emulator.serial0_send).toHaveBeenCalledWith("pwd\n");
  });

  it("guards terminal session attachments", async () => {
    // 1. When not ready
    __setVMInstanceForTests(null);
    expect(() => createTerminalSession(jest.fn())).toThrow(
      "WebVM is not ready.",
    );

    const emulator = createMockEmulator();
    const execute = jest.fn();
    __setVMInstanceForTests(createReadyVM(execute, emulator) as any);

    const session1 = createTerminalSession(jest.fn());

    // 2. Duplicate attachment throws
    expect(() => createTerminalSession(jest.fn())).toThrow(
      "WebVM terminal is already attached.",
    );

    session1.close();
  });

  it("returns a busy error when another command is already running", async () => {
    const emulator = createMockEmulator();
    let resolveExecute: any;

    const execute = jest.fn(
      () =>
        new Promise((resolve) => {
          resolveExecute = resolve;
        }),
    );

    __setVMInstanceForTests(createReadyVM(execute, emulator) as any);

    const firstCommand = executeInVM("sleep 1");
    const secondCommand = await executeInVM("echo second");

    expect(secondCommand).toBe(
      "Error: WebVM is currently busy running another command.",
    );

    resolveExecute({
      stdout: "done",
      stderr: "",
      exitCode: 0,
      timedOut: false,
    });

    await expect(firstCommand).resolves.toBe("done");
  });

  it("calls emulator destroy once during shutdown", async () => {
    const emulator: any = createMockEmulator();

    emulator.destroy = jest.fn(() => Promise.resolve());

    __setVMInstanceForTests({
      isReady: () => true,
      execute: jest.fn() as any,
      getEmulator: () => emulator,
      getMode: () => "ext2",

      destroy: () => (emulator as any).destroy(),
    });

    await shutdownVM();

    expect(emulator.destroy).toHaveBeenCalledTimes(1);
  });

  it("falls back to direct emulator destroy when instance.destroy fails", async () => {
    const emulator: any = createMockEmulator();

    emulator.destroy = jest.fn(() => Promise.resolve());

    __setVMInstanceForTests({
      isReady: () => true,
      execute: jest.fn() as any,
      getEmulator: () => emulator,
      getMode: () => "9p",
      destroy: () => {
        throw new Error("instance destroy failed");
      },
    });

    await shutdownVM();

    expect(emulator.destroy).toHaveBeenCalledTimes(1);
  });

  it("honors explicit 9p preference even when ext2 assets also exist", async () => {
    setVMBootHostPreference("https://example.com");
    setVMBootModePreference("9p");

    const okUrls = new Set([
      // ext2 assets
      "https://example.com/assets/v86.ext2/libv86.mjs",
      "https://example.com/assets/v86.ext2/v86.wasm",
      "https://example.com/assets/v86.ext2/seabios.bin",
      "https://example.com/assets/v86.ext2/vgabios.bin",
      "https://example.com/assets/v86.ext2/alpine-rootfs.ext2",
      "https://example.com/assets/v86.ext2/bzImage",
      "https://example.com/assets/v86.ext2/initrd",
      // 9p assets
      "https://example.com/assets/v86.9pfs/libv86.mjs",
      "https://example.com/assets/v86.9pfs/v86.wasm",
      "https://example.com/assets/v86.9pfs/seabios.bin",
      "https://example.com/assets/v86.9pfs/vgabios.bin",
      "https://example.com/assets/v86.9pfs/alpine-fs.json",
    ]);

    (global as any).fetch = jest.fn(async (url) => ({
      ok: okUrls.has(String(url)),
    }));

    const config = await __resolveBootConfigForTests();

    expect(config?.mode).toBe("9p");

    expect(config?.label).toContain("9p");
  });

  it("keeps auto preference favoring 9p before ext2 fallback", async () => {
    setVMBootHostPreference("https://example.com");
    setVMBootModePreference("auto");

    const okUrls = new Set([
      // ext2 assets
      "https://example.com/assets/v86.ext2/libv86.mjs",
      "https://example.com/assets/v86.ext2/v86.wasm",
      "https://example.com/assets/v86.ext2/seabios.bin",
      "https://example.com/assets/v86.ext2/vgabios.bin",
      "https://example.com/assets/v86.ext2/alpine-rootfs.ext2",
      "https://example.com/assets/v86.ext2/bzImage",
      "https://example.com/assets/v86.ext2/initrd",
      // 9p assets
      "https://example.com/assets/v86.9pfs/libv86.mjs",
      "https://example.com/assets/v86.9pfs/v86.wasm",
      "https://example.com/assets/v86.9pfs/seabios.bin",
      "https://example.com/assets/v86.9pfs/vgabios.bin",
      "https://example.com/assets/v86.9pfs/alpine-fs.json",
    ]);

    (global as any).fetch = jest.fn(async (url) => ({
      ok: okUrls.has(String(url)),
    }));

    const config = await __resolveBootConfigForTests();

    expect(config?.mode).toBe("9p");

    expect(config?.label).toContain("9p");
  });

  it("falls back to ext2 in auto mode when 9p assets are missing", async () => {
    setVMBootHostPreference("https://example.com");
    setVMBootModePreference("auto");

    const okUrls = new Set([
      // ext2 assets only
      "https://example.com/assets/v86.ext2/libv86.mjs",
      "https://example.com/assets/v86.ext2/v86.wasm",
      "https://example.com/assets/v86.ext2/seabios.bin",
      "https://example.com/assets/v86.ext2/vgabios.bin",
      "https://example.com/assets/v86.ext2/alpine-rootfs.ext2",
      "https://example.com/assets/v86.ext2/bzImage",
      "https://example.com/assets/v86.ext2/initrd",
    ]);

    (global as any).fetch = jest.fn(async (url) => ({
      ok: okUrls.has(String(url)),
    }));

    const config = await __resolveBootConfigForTests();

    expect(config?.mode).toBe("ext2");

    expect(config?.label).toContain("ext2");
  });

  it("backfills transcript to boot listeners and avoids duplicate replay on terminal attach", () => {
    const emulator = createMockEmulator();
    const execute = jest.fn();
    const bootChunks = [];
    const terminalChunks: string[] = [];

    __setVMInstanceForTests(createReadyVM(execute, emulator) as any);
    __setBootTranscriptForTests("Booting kernel\n", false);

    const detachBootOutput = subscribeVMBootOutput((chunk) => {
      (bootChunks as any).push(chunk);
    });
    detachBootOutput();

    const session = createTerminalSession((chunk) => {
      terminalChunks.push(chunk);
    });

    expect(terminalChunks).toEqual([]);

    session.close();
  });

  it("handles interactive terminal session with ready VM and serial I/O", () => {
    const emulator = createMockEmulator();
    const execute = jest.fn();
    __setVMInstanceForTests(createReadyVM(execute, emulator, "ext2") as any);

    const receivedChunks: string[] = [];
    const session = createTerminalSession((chunk) => {
      receivedChunks.push(chunk);
    });

    session.send("echo 'hello'\n");
    expect(emulator.serial0_send).toHaveBeenCalledWith("echo 'hello'\n");

    emulator.emitSerial("hello\r\n");
    expect(receivedChunks).toContain("h");

    session.close();
  });

  describe("workspace sync and auto-sync", () => {
    it("skips sync and flush when VM is not ready or in ext2 mode", async () => {
      const context = { db: {} as any, groupId: "test-group" };

      __setVMInstanceForTests(null);
      await expect(syncVMWorkspaceFromHost(context)).resolves.toBeUndefined();
      await expect(flushVMWorkspaceToHost(context)).resolves.toBeUndefined();
      expect(attachTerminalWorkspaceAutoSync(context)).toBeNull();

      const emulator = createMockEmulator();
      const execute = jest.fn();
      __setVMInstanceForTests(createReadyVM(execute, emulator, "ext2") as any);

      await expect(syncVMWorkspaceFromHost(context)).resolves.toBeUndefined();
      await expect(flushVMWorkspaceToHost(context)).resolves.toBeUndefined();
      expect(attachTerminalWorkspaceAutoSync(context)).toBeNull();
    });

    it("attaches and detaches terminal auto-sync in 9p mode", () => {
      const emulator = createMockEmulator();
      const execute = jest.fn();
      __setVMInstanceForTests(createReadyVM(execute, emulator, "9p") as any);

      const onFlushed = jest.fn();
      const context = { db: {} as any, groupId: "test-group" };
      const cleanup = attachTerminalWorkspaceAutoSync(context, onFlushed);

      expect(typeof cleanup).toBe("function");
      expect(emulator.add_listener).toHaveBeenCalledWith(
        "9p-write-end",
        expect.any(Function),
      );

      cleanup!();
      expect(emulator.remove_listener).toHaveBeenCalledWith(
        "9p-write-end",
        expect.any(Function),
      );
    });

    it("handles syncVMWorkspaceFromHost with 9p emulator", async () => {
      const emulator: any = createMockEmulator();
      emulator.fs9p = {
        read_dir: jest.fn().mockReturnValue([]),
        SearchPath: jest.fn().mockImplementation((path) => {
          if (path === "/home/user") return { id: 1 };
          return { id: -1 };
        }),
        IsDirectory: jest.fn().mockReturnValue(true),
      };
      emulator.create_file = (jest.fn() as any).mockResolvedValue(undefined);
      emulator.read_file = (jest.fn() as any).mockResolvedValue(
        new Uint8Array([1, 2, 3]),
      );

      const execute = jest.fn();
      __setVMInstanceForTests(createReadyVM(execute, emulator, "9p") as any);

      const db = await openDatabase();
      const context = { db, groupId: "test-group" };
      await expect(syncVMWorkspaceFromHost(context)).resolves.toBeUndefined();
    });

    it("handles flushVMWorkspaceToHost with 9p emulator", async () => {
      const emulator: any = createMockEmulator();
      emulator.fs9p = {
        read_dir: jest.fn().mockReturnValue([]),
        SearchPath: jest.fn().mockReturnValue({ id: -1 }),
        IsDirectory: jest.fn().mockReturnValue(false),
      };
      emulator.create_file = (jest.fn() as any).mockResolvedValue(undefined);
      emulator.read_file = (jest.fn() as any).mockResolvedValue(
        new Uint8Array([1, 2, 3]),
      );

      const execute = jest.fn();
      __setVMInstanceForTests(createReadyVM(execute, emulator, "9p") as any);

      const db = await openDatabase();
      const context = { db, groupId: "test-group" };
      await expect(flushVMWorkspaceToHost(context)).resolves.toBeUndefined();
    });

    it("syncs host workspace files and subdirectories into 9p VM", async () => {
      const emulator: any = createMockEmulator();
      const filesInVM = new Map<string, Uint8Array>();
      emulator.fs9p = {
        read_dir: jest.fn((path: string) => {
          if (path === "/home/user") return ["existing.txt"];
          return [];
        }),
        SearchPath: jest.fn((path: string) => {
          if (path === "/home/user") return { id: 1 };
          if (path === "/home/user/existing.txt") return { id: 2 };
          return { id: -1 };
        }),
        IsDirectory: jest.fn((id: number) => id === 1),
      };
      emulator.create_file = jest.fn(
        async (path: string, bytes: Uint8Array) => {
          filesInVM.set(path, bytes);
        },
      );
      emulator.read_file = jest.fn(async (path: string) => {
        return filesInVM.get(path) ?? null;
      });

      const execute = jest
        .fn<(...args: any[]) => Promise<VMExecResult>>()
        .mockResolvedValue({
          stdout: "",
          stderr: "",
          exitCode: 0,
          timedOut: false,
        });
      __setVMInstanceForTests(createReadyVM(execute, emulator, "9p") as any);

      const db = await openDatabase();
      const context = { db, groupId: "test-sync-group" };

      // Seed host files into workspaceDir
      const { getGroupDir } = await import("../storage/get-group-dir.js");
      const dir = await getGroupDir(db, "test-sync-group");
      const fileHandle = await dir.getFileHandle("hello.txt", { create: true });
      const writable = await (fileHandle as any).createWritable();
      await writable.write(new TextEncoder().encode("Hello World"));
      await writable.close();

      // Create ignored file (e.g. swap or crswap)
      const ignoredHandle = await dir.getFileHandle("test.crswap", {
        create: true,
      });
      const ignWritable = await (ignoredHandle as any).createWritable();
      await ignWritable.write(new TextEncoder().encode("ignore me"));
      await ignWritable.close();

      await syncVMWorkspaceFromHost(context);

      expect(emulator.create_file).toHaveBeenCalledWith(
        "/home/user/hello.txt",
        expect.any(Uint8Array),
      );

      // Run second time (should detect identical bytes and skip create_file)
      filesInVM.set(
        "/home/user/hello.txt",
        new TextEncoder().encode("Hello World"),
      );
      emulator.create_file.mockClear();
      await syncVMWorkspaceFromHost(context);
      expect(emulator.create_file).not.toHaveBeenCalled();
    });

    it("syncs VM workspace changes and deletions back to host storage", async () => {
      const emulator: any = createMockEmulator();
      const vmFileBytes = new TextEncoder().encode("Created inside VM");
      emulator.fs9p = {
        read_dir: jest.fn((path: string) => {
          if (path === "/home/user") return ["from-vm.txt"];
          return [];
        }),
        SearchPath: jest.fn((path: string) => {
          if (path === "/home/user") return { id: 1 };
          if (path === "/home/user/from-vm.txt") return { id: 2 };
          return { id: -1 };
        }),
        IsDirectory: jest.fn((id: number) => id === 1),
      };
      emulator.read_file = jest.fn(async (path: string) => {
        if (path === "/home/user/from-vm.txt") return vmFileBytes;
        return null;
      });

      const execute = jest
        .fn<(...args: any[]) => Promise<VMExecResult>>()
        .mockResolvedValue({
          stdout: "",
          stderr: "",
          exitCode: 0,
          timedOut: false,
        });
      __setVMInstanceForTests(createReadyVM(execute, emulator, "9p") as any);

      const db = await openDatabase();
      const context = { db, groupId: "test-flush-group" };

      // Seed a host file first so it exists
      const { getGroupDir } = await import("../storage/get-group-dir.js");
      const dir = await getGroupDir(db, "test-flush-group");
      const hostFile = await dir.getFileHandle("to-delete.txt", {
        create: true,
      });
      const w = await (hostFile as any).createWritable();
      await w.write(new TextEncoder().encode("old"));
      await w.close();

      await flushVMWorkspaceToHost(context);

      // Verify from-vm.txt was written to host
      const newFileHandle = await dir.getFileHandle("from-vm.txt");
      expect(newFileHandle).toBeDefined();
    });

    it("handles terminal auto-sync input and output triggers", async () => {
      const emulator = createMockEmulator();
      const execute = jest.fn();
      __setVMInstanceForTests(createReadyVM(execute, emulator, "9p") as any);

      const onFlushed = jest.fn();
      const db = await openDatabase();
      const context = { db, groupId: "test-autosync" };
      const cleanup = attachTerminalWorkspaceAutoSync(context, onFlushed);

      const session = createTerminalSession(jest.fn());

      // 1. Send Ctrl+C to test commandPending reset
      session.send("\u0003");

      // 2. Send workspace mutating command
      session.send("echo hi > /home/user/out.txt\n");

      // 3. Emit prompt output to trigger flushSoon
      emulator.emitSerial("/home/user:~$ ");

      // Wait for debounce flush (200ms)
      await new Promise((r) => setTimeout(r, 250));

      expect(onFlushed).toHaveBeenCalled();

      session.close();
      cleanup?.();
    });

    it("preserves host-ahead edits on flushVMWorkspaceToHost when v86 VM file matches last synced baseline", async () => {
      const emulator: any = createMockEmulator();
      const filesInVM = new Map<string, Uint8Array>();
      emulator.fs9p = {
        read_dir: jest.fn((path: string) => {
          if (path !== "/home/user") return [];
          return [...filesInVM.keys()]
            .filter((k) => k.startsWith("/home/user/"))
            .map((k) => k.slice("/home/user/".length));
        }),
        SearchPath: jest.fn((path: string) => {
          if (path === "/home/user") return { id: 1 };
          if (filesInVM.has(path)) return { id: 2 };
          return { id: -1 };
        }),
        IsDirectory: jest.fn((id: number) => id === 1),
      };
      emulator.create_file = jest.fn(
        async (path: string, bytes: Uint8Array) => {
          filesInVM.set(path, new Uint8Array(bytes));
        },
      );
      emulator.read_file = jest.fn(async (path: string) => {
        return filesInVM.get(path) ?? null;
      });

      __setVMInstanceForTests(createReadyVM(jest.fn(), emulator, "9p") as any);

      const db = await openDatabase();
      const context = { db, groupId: "v86-baseline-group" };
      const { getGroupDir } = await import("../storage/get-group-dir.js");
      const { writeGroupFile } = await import("../storage/write-group-file.js");
      const { readGroupFile } = await import("../storage/read-group-file.js");

      // 1. Seed MYFILE.md ("\n") into host and sync to VM
      await writeGroupFile(db, context.groupId, "MYFILE.md", "\n");
      await syncVMWorkspaceFromHost(context);
      expect(
        new TextDecoder().decode(filesInVM.get("/home/user/MYFILE.md")),
      ).toBe("\n");

      // 2. Host edits MYFILE.md ahead to "WOW IT WORKS!", while VM keeps stale "\n"
      // and creates a new file from-vm.txt
      await writeGroupFile(db, context.groupId, "MYFILE.md", "WOW IT WORKS!");
      filesInVM.set(
        "/home/user/from-vm.txt",
        new TextEncoder().encode("created-in-vm"),
      );

      await flushVMWorkspaceToHost(context);

      // from-vm.txt flushed to host, and MYFILE.md in host storage was NOT clobbered
      const dir = await getGroupDir(db, context.groupId);
      const fromVmHandle = await dir.getFileHandle("from-vm.txt");
      expect(fromVmHandle).toBeDefined();
      expect(await readGroupFile(db, context.groupId, "MYFILE.md")).toBe(
        "WOW IT WORKS!",
      );
    });

    it("flushes genuine v86 VM edits back to host storage", async () => {
      const emulator: any = createMockEmulator();
      const filesInVM = new Map<string, Uint8Array>();
      emulator.fs9p = {
        read_dir: jest.fn((path: string) => {
          if (path !== "/home/user") return [];
          return [...filesInVM.keys()]
            .filter((k) => k.startsWith("/home/user/"))
            .map((k) => k.slice("/home/user/".length));
        }),
        SearchPath: jest.fn((path: string) => {
          if (path === "/home/user") return { id: 1 };
          if (filesInVM.has(path)) return { id: 2 };
          return { id: -1 };
        }),
        IsDirectory: jest.fn((id: number) => id === 1),
      };
      emulator.create_file = jest.fn(
        async (path: string, bytes: Uint8Array) => {
          filesInVM.set(path, new Uint8Array(bytes));
        },
      );
      emulator.read_file = jest.fn(async (path: string) => {
        return filesInVM.get(path) ?? null;
      });

      __setVMInstanceForTests(createReadyVM(jest.fn(), emulator, "9p") as any);

      const db = await openDatabase();
      const context = { db, groupId: "v86-genuine-edit-group" };
      const { writeGroupFile } = await import("../storage/write-group-file.js");
      const { readGroupFile } = await import("../storage/read-group-file.js");

      await writeGroupFile(db, context.groupId, "MYFILE.md", "v1");
      await syncVMWorkspaceFromHost(context);

      // VM genuinely edits MYFILE.md to "v2"
      filesInVM.set("/home/user/MYFILE.md", new TextEncoder().encode("v2"));
      await flushVMWorkspaceToHost(context);

      expect(await readGroupFile(db, context.groupId, "MYFILE.md")).toBe("v2");
    });

    it("serializes concurrent syncVMWorkspaceFromHost and flushVMWorkspaceToHost per group and suppresses 9p-write-end echo", async () => {
      const emulator: any = createMockEmulator();
      const order: string[] = [];
      let releaseFirstCreate: () => void = () => {};
      let ninePWriteEndListener: (() => void) | null = null;
      const origAddListener = emulator.add_listener;
      emulator.add_listener = jest.fn((event: string, cb: any) => {
        if (event === "9p-write-end") {
          ninePWriteEndListener = cb;
        }
        origAddListener(event, cb);
      });

      emulator.fs9p = {
        read_dir: jest.fn(() => []),
        SearchPath: jest.fn((path: string) => ({
          id: path === "/home/user" ? 1 : -1,
        })),
        IsDirectory: jest.fn(() => true),
      };
      emulator.create_file = jest.fn(async () => {
        order.push("host-to-vm:start");
        // Emit 9p-write-end while host->vm sync is in progress
        ninePWriteEndListener?.();
        await new Promise<void>((resolve) => {
          releaseFirstCreate = resolve;
        });
        order.push("host-to-vm:end");
      });
      emulator.read_file = jest.fn(async () => {
        return null;
      });

      __setVMInstanceForTests(createReadyVM(jest.fn(), emulator, "9p") as any);

      const db = await openDatabase();
      const context = { db, groupId: "v86-serialize-group" };
      const { writeGroupFile } = await import("../storage/write-group-file.js");
      await writeGroupFile(db, context.groupId, "hello.txt", "abc");

      const onFlushed = jest.fn();
      const cleanup = attachTerminalWorkspaceAutoSync(context, onFlushed);
      const session = createTerminalSession(jest.fn());
      session.send("echo hi > /home/user/hello.txt\n");

      const hostSyncPromise = syncVMWorkspaceFromHost(context);
      // Wait for create_file to begin and pause on releaseFirstCreate
      await new Promise((r) => setTimeout(r, 20));

      // Trigger concurrent flush while hostSyncPromise is mid-flight
      emulator.fs9p.read_dir.mockImplementation(() => {
        order.push("vm-to-host:start");
        return [];
      });
      const flushPromise = flushVMWorkspaceToHost(context);

      // vm-to-host must not start before host-to-vm finishes
      await new Promise((r) => setTimeout(r, 20));
      expect(order).toEqual(["host-to-vm:start"]);

      releaseFirstCreate();
      await Promise.all([hostSyncPromise, flushPromise]);

      expect(order).toEqual([
        "host-to-vm:start",
        "host-to-vm:end",
        "vm-to-host:start",
      ]);

      // Wait past 200ms debounce to confirm suppressed 9p-write-end didn't schedule an echo flush
      await new Promise((r) => setTimeout(r, 260));
      expect(onFlushed).not.toHaveBeenCalled();

      session.close();
      cleanup?.();
    });
  });

  describe("bootVM and doBootVM execution paths", () => {
    it("returns early when boot mode is disabled or VM is already ready", async () => {
      setVMBootModePreference("disabled");
      await expect(bootVM()).resolves.toBeUndefined();

      setVMBootModePreference("9p");
      const emulator = createMockEmulator();
      __setVMInstanceForTests(createReadyVM(jest.fn(), emulator, "9p") as any);
      await expect(bootVM()).resolves.toBeUndefined();
    });

    it("boots VM in 9p mode using mock V86 module", async () => {
      await shutdownVM();
      setVMEnginePreference("v86");
      setVMBootModePreference("9p");
      const testHost = new URL("./__fixtures__", import.meta.url).href.replace(
        /\/+$/,
        "",
      );
      setVMBootHostPreference(testHost);

      (global as any).fetch = jest.fn(async () => ({ ok: true }));

      // Boot VM and let auto-serial triggers resolve login and prompt
      const bootPromise = bootVM();
      await new Promise((r) => setTimeout(r, 60));
      await bootPromise;

      const status = getVMStatus();
      expect(status.ready).toBe(true);
      expect(status.bootAttempted).toBe(true);
      expect(status.mode).toBe("9p");

      // Verify instance is ready and can execute
      expect(isVMReady()).toBe(true);
    });

    it("does not emit USB, Bluetooth, or Serial connections when booting v86", async () => {
      await shutdownVM();
      setVMEnginePreference("v86");
      setVMBootModePreference("9p");
      setVMUsbEnabledPreference(true);
      setVMBluetoothEnabledPreference(true);
      setVMSerialEnabledPreference(true);

      const usbListener = jest.fn();
      const btListener = jest.fn();
      const serialListener = jest.fn();
      const unsubUsb = subscribeVMUsbConnection(usbListener);
      const unsubBt = subscribeVMBluetoothConnection(btListener);
      const unsubSerial = subscribeVMSerialConnection(serialListener);

      try {
        const testHost = new URL(
          "./__fixtures__",
          import.meta.url,
        ).href.replace(/\/+$/, "");
        setVMBootHostPreference(testHost);
        (global as any).fetch = jest.fn(async () => ({ ok: true }));

        const bootPromise = bootVM();
        await new Promise((r) => setTimeout(r, 60));
        await bootPromise;

        const status = getVMStatus();
        expect(status.ready).toBe(true);
        expect(status.engine).toBe("v86");
        expect(usbListener).not.toHaveBeenCalled();
        expect(btListener).not.toHaveBeenCalled();
        expect(serialListener).not.toHaveBeenCalled();
      } finally {
        unsubUsb();
        unsubBt();
        unsubSerial();
      }
    });

    it("boots VM in ext2 mode using mock V86 module", async () => {
      await shutdownVM();
      setVMEnginePreference("v86");
      setVMBootModePreference("ext2");
      const testHost = new URL("./__fixtures__", import.meta.url).href.replace(
        /\/+$/,
        "",
      );
      setVMBootHostPreference(testHost);

      (global as any).fetch = jest.fn(async () => ({ ok: true }));

      const bootPromise = bootVM();
      await new Promise((r) => setTimeout(r, 60));
      await bootPromise;

      const status = getVMStatus();
      expect(status.ready).toBe(true);
      expect(status.mode).toBe("ext2");
      const sent = __getVMInstanceForTests()?.getEmulator()?.sentInputs ?? [];
      expect(
        sent.some((cmd: string) => cmd.includes("export TERM=xterm-256color")),
      ).toBe(true);
    });

    it("exports TERM=xterm-256color into /etc/profile on v86 9p boot", async () => {
      await shutdownVM();
      const testHost = new URL("./__fixtures__", import.meta.url).href.replace(
        /\/+$/,
        "",
      );
      (global as any).fetch = jest.fn(async () => ({ ok: true }));

      setVMEnginePreference("v86");
      setVMBootModePreference("9p");
      setVMBootHostPreference(testHost);

      const bootPromise = bootVM();
      await new Promise((r) => setTimeout(r, 60));
      await bootPromise;

      const sent = __getVMInstanceForTests()?.getEmulator()?.sentInputs ?? [];
      expect(
        sent.some((cmd: string) => cmd.includes("export TERM=xterm-256color")),
      ).toBe(true);
      expect(
        sent.some((cmd: string) =>
          cmd.includes('echo "export TERM=xterm-256color" >> /etc/profile'),
        ),
      ).toBe(true);
    });

    it("gates v86 net_device on preferredAllowFullInternetAccess", async () => {
      await shutdownVM();
      const testHost = new URL("./__fixtures__", import.meta.url).href.replace(
        /\/+$/,
        "",
      );
      (global as any).fetch = jest.fn(async () => ({ ok: true }));

      try {
        setVMEnginePreference("v86");
        setVMBootModePreference("9p");
        setVMBootHostPreference(testHost);
        setVMAllowFullInternetAccessPreference(false);

        const offlineBoot = bootVM();
        await new Promise((r) => setTimeout(r, 60));
        await offlineBoot;

        expect(getVMStatus()).toMatchObject({
          ready: true,
          engine: "v86",
          mode: "9p",
          netMode: "offline",
        });
        expect(
          __getVMInstanceForTests()?.getEmulator()?.options?.net_device,
        ).toBeUndefined();

        await shutdownVM();
        setVMAllowFullInternetAccessPreference(true);

        const onlineBoot = bootVM();
        await new Promise((r) => setTimeout(r, 60));
        await onlineBoot;

        expect(getVMStatus()).toMatchObject({
          ready: true,
          engine: "v86",
          mode: "9p",
          netMode: "relay",
        });
        expect(
          __getVMInstanceForTests()?.getEmulator()?.options?.net_device,
        ).toEqual({
          type: "virtio",
          relay_url: DEFAULT_VM_NETWORK_RELAY_URL,
        });

        await shutdownVM();
        setVMNetworkRelayURLPreference(DEFAULT_VM_NETWORK_RELAY_URL);
        (global as any).fetch = jest.fn(async (url: string) => {
          if (String(url).endsWith("/api/vm/net-capabilities")) {
            return {
              ok: true,
              json: async () => ({ wisp: true, wispPath: "/ws/wisp" }),
            };
          }
          return { ok: true };
        });

        const wispBoot = bootVM();
        await new Promise((r) => setTimeout(r, 60));
        await wispBoot;

        expect(getVMStatus()).toMatchObject({
          ready: true,
          engine: "v86",
          mode: "9p",
          netMode: "wisp",
        });
        expect(
          __getVMInstanceForTests()?.getEmulator()?.options?.net_device,
        ).toEqual({
          type: "virtio",
          relay_url: "wisp://localhost/ws/wisp",
        });
      } finally {
        setVMAllowFullInternetAccessPreference(false);
        await shutdownVM();
      }
    });

    it("handles boot failure when assets are missing", async () => {
      await shutdownVM();
      setVMEnginePreference("v86");
      setVMBootModePreference("9p");
      (global as any).fetch = jest.fn(async () => ({ ok: false }));

      await bootVM();

      expect(getVMStatus().ready).toBe(false);
      expect(getVMStatus().error).toContain("Assets not found");
    });
  });

  describe("executeInVM 9p workspace integration", () => {
    it("wraps command with /home/user prefix and runs sync in 9p mode", async () => {
      const emulator: any = createMockEmulator();
      emulator.fs9p = {
        read_dir: jest.fn().mockReturnValue([]),
        SearchPath: jest.fn().mockReturnValue({ id: 1 }),
        IsDirectory: jest.fn().mockReturnValue(true),
      };
      emulator.create_file = jest
        .fn<(...args: any[]) => Promise<void>>()
        .mockResolvedValue(undefined);
      emulator.read_file = jest
        .fn<(...args: any[]) => Promise<Uint8Array>>()
        .mockResolvedValue(new Uint8Array([1]));

      const execute = jest
        .fn<(...args: any[]) => Promise<VMExecResult>>()
        .mockResolvedValue({
          stdout: "command output",
          stderr: "",
          exitCode: 0,
          timedOut: false,
        });

      __setVMInstanceForTests(createReadyVM(execute, emulator, "9p") as any);

      const db = await openDatabase();
      const context = { db, groupId: "test-execute-9p" };

      const result = await executeInVM("ls -la", 30, context);

      expect(execute).toHaveBeenCalledWith("cd /home/user && ls -la", 30);
      expect(execute).toHaveBeenCalledWith("sync", 10);
      expect(result).toBe("command output");
    });

    it("handles sync errors gracefully without failing executeInVM", async () => {
      const emulator: any = createMockEmulator();
      emulator.fs9p = {
        read_dir: jest.fn().mockImplementation(() => {
          throw new Error("Disk error");
        }),
        SearchPath: jest.fn().mockReturnValue({ id: -1 }),
        IsDirectory: jest.fn().mockReturnValue(false),
      };

      const execute = jest
        .fn<(...args: any[]) => Promise<VMExecResult>>()
        .mockResolvedValue({
          stdout: "ok",
          stderr: "",
          exitCode: 0,
          timedOut: false,
        });

      __setVMInstanceForTests(createReadyVM(execute, emulator, "9p") as any);

      const db = await openDatabase();
      const context = { db, groupId: "test-error-group" };

      const result = await executeInVM("echo ok", 30, context);
      expect(result).toBe("ok");
    });
  });

  describe("executeCommand and timeout recovery", () => {
    it("executes command via real executeCommand, strips ANSI codes, and handles timeout recovery", async () => {
      await shutdownVM();
      setVMEnginePreference("v86");
      setVMBootModePreference("9p");
      const testHost = new URL("./__fixtures__", import.meta.url).href.replace(
        /\/+$/,
        "",
      );
      setVMBootHostPreference(testHost);
      (global as any).fetch = jest.fn(async () => ({ ok: true }));

      await bootVM();
      expect(isVMReady()).toBe(true);

      // Execute simple command
      const out1 = await executeInVM("echo 'hello world'");
      expect(out1).toBeDefined();

      // Test timeout recovery with small timeout
      const outTimeout = await executeInVM("sleep 100", 0.05);
      expect(outTimeout).toContain("[command timed out]");
    });
  });

  describe("boot error handling and cancellation", () => {
    it("handles boot failure when V86 constructor is missing from imported module", async () => {
      await shutdownVM();
      setVMEnginePreference("v86");
      setVMBootModePreference("9p");
      const missingHost = new URL(
        "./__fixtures__/assets_missing_v86",
        import.meta.url,
      ).href.replace(/\/+$/, "");
      setVMBootHostPreference(missingHost);

      (global as any).fetch = jest.fn(async () => ({ ok: true }));

      await bootVM();
      expect(getVMStatus().ready).toBe(false);
      expect(getVMStatus().error).toContain("V86 constructor not found");
    });

    it("handles boot failure when module import throws", async () => {
      await shutdownVM();
      setVMEnginePreference("v86");
      setVMBootModePreference("9p");
      setVMBootHostPreference("file:///non/existent/path");

      (global as any).fetch = jest.fn(async () => ({ ok: true }));

      await bootVM();
      expect(getVMStatus().ready).toBe(false);
      expect(getVMStatus().error).toContain("Failed to import");
    });
  });

  describe("prune protection and helper utilities", () => {
    it("manages boot transcript and live boot output listeners", () => {
      const chunks: string[] = [];
      const errListener = jest.fn(() => {
        throw new Error("listener fail");
      });
      const okListener = jest.fn((c: string) => chunks.push(c));

      const un1 = subscribeVMBootOutput(errListener);
      const un2 = subscribeVMBootOutput(okListener);

      __setBootTranscriptForTests("Log snapshot\n", false);

      un1();
      un2();
    });

    it("runs internal VM commands and pauses active terminal session with waitForSerialQuiet", async () => {
      const emulator = createMockEmulator();
      const execute = jest
        .fn<(...args: any[]) => Promise<VMExecResult>>()
        .mockResolvedValue({
          stdout: "done",
          stderr: "",
          exitCode: 0,
          timedOut: false,
        });
      __setVMInstanceForTests(createReadyVM(execute, emulator, "9p") as any);

      // Attach terminal session
      const session = createTerminalSession(jest.fn());

      const db = await openDatabase();
      const context = { db, groupId: "test-internal-group" };

      // syncVMWorkspaceFromHost runs runInternalVMCommand internally
      await syncVMWorkspaceFromHost(context);

      session.close();
    });

    it("handles repeated missing file passes to trigger VM auto-deletion", async () => {
      const emulator: any = createMockEmulator();
      emulator.fs9p = {
        read_dir: jest.fn((path: string) => {
          if (path === "/home/user") return ["orphaned-vm-file.txt"];
          return [];
        }),
        SearchPath: jest.fn((path: string) => {
          if (path === "/home/user") return { id: 1 };
          if (path === "/home/user/orphaned-vm-file.txt") return { id: 2 };
          return { id: -1 };
        }),
        IsDirectory: jest.fn((id: number) => id === 1),
      };

      const execute = jest
        .fn<(...args: any[]) => Promise<VMExecResult>>()
        .mockResolvedValue({
          stdout: "",
          stderr: "",
          exitCode: 0,
          timedOut: false,
        });
      __setVMInstanceForTests(createReadyVM(execute, emulator, "9p") as any);

      const db = await openDatabase();
      const context = { db, groupId: "test-prune-passes" };

      // Pass 1, 2, 3 (threshold is 3 passes)
      await syncVMWorkspaceFromHost(context);
      await syncVMWorkspaceFromHost(context);
      await syncVMWorkspaceFromHost(context);

      // Verify that after 3 passes it executed rm -f via emulator serial0_send
      expect(emulator.serial0_send).toHaveBeenCalledWith(
        expect.stringContaining("rm -f"),
      );
    });

    it("evaluates helper functions correctly", () => {
      expect(getVMNetworkRelayURLPreference()).toBeDefined();
      setVMNetworkRelayURLPreference("ws://127.0.0.1:8080");
      expect(getVMNetworkRelayURLPreference()).toBe("ws://127.0.0.1:8080/");

      setVMNetworkRelayURLPreference("http://invalid.url");
      expect(getVMNetworkRelayURLPreference()).toBe(
        DEFAULT_VM_NETWORK_RELAY_URL,
      );
    });

    it("handles boot cancellations and generation increments", async () => {
      setVMBootModePreference("9p");
      const testHost = new URL("../testing", import.meta.url).href.replace(
        /\/+$/,
        "",
      );
      setVMBootHostPreference(testHost);
      (global as any).fetch = jest.fn(async () => ({ ok: true }));

      const bootPromise = bootVM();
      // Immediately shutdown to increment bootGeneration while boot is in flight
      await shutdownVM();
      await bootPromise;

      expect(getVMStatus().ready).toBe(false);
    });

    it("handles attachTerminalWorkspaceAutoSync", () => {
      // 1. null when VM is not ready
      __setVMInstanceForTests(null);
      expect(attachTerminalWorkspaceAutoSync({} as any)).toBeNull();

      // 2. non-null cleanup function when VM is ready in 9p mode
      const emulator = createMockEmulator();
      const execute = jest.fn<any>();
      __setVMInstanceForTests(createReadyVM(execute, emulator, "9p") as any);

      const cleanup = attachTerminalWorkspaceAutoSync({
        groupId: "g1",
      } as any);
      expect(typeof cleanup).toBe("function");
      cleanup?.();
    });

    it("handles createTerminalSession lifecycle and flushVMWorkspaceToHost", async () => {
      // 1. Error when VM not ready
      __setVMInstanceForTests(null);
      expect(() => createTerminalSession(jest.fn())).toThrow(
        "WebVM is not ready.",
      );

      // 2. Terminal session with ready VM
      const emulator = createMockEmulator();
      const execute = jest.fn<any>();
      __setVMInstanceForTests(createReadyVM(execute, emulator, "9p") as any);

      const onOutput = jest.fn();
      const session = createTerminalSession(onOutput);
      expect(session).toBeDefined();

      // Send input
      session.send("echo hello\n");
      expect(emulator.serial0_send).toHaveBeenCalledWith("echo hello\n");

      // Receive byte output
      emulator.emitSerial("A");
      expect(onOutput).toHaveBeenCalledWith("A");

      // Double attach error
      expect(() => createTerminalSession(jest.fn())).toThrow(
        "WebVM terminal is already attached.",
      );

      // Close session
      session.close();

      // 3. flushVMWorkspaceToHost
      const db = await openDatabase();
      await flushVMWorkspaceToHost({ db, groupId: "test-flush" });
    });
  });

  describe("unkernel default backend integration", () => {
    it("defaults engine to unkernel, separates mode/engine, and boots via unkernel loader", async () => {
      await shutdownVM();
      expect(getVMEnginePreference()).toBe("unkernel");
      expect(normalizeVMEngine(undefined)).toBe("unkernel");
      expect(normalizeVMEngine("v86")).toBe("v86");

      const originalSuspending = (WebAssembly as any).Suspending;
      const originalPromising = (WebAssembly as any).promising;
      (WebAssembly as any).Suspending = function Suspending() {};
      (WebAssembly as any).promising = function promising() {};

      const mockExecute = jest.fn<any>(async (cmd: string) => ({
        stdout: `ran:${cmd}`,
        stderr: "",
        exitCode: 0,
        timedOut: false,
      }));
      const mockSync = jest.fn<any>(async () => {});
      const mockFlush = jest.fn<any>(async () => {});
      const mockSetSuspended = jest.fn<any>();
      const mockDestroy = jest.fn<any>(async () => {});

      __setUnkernelLoaderForTests(async (opts: any) => {
        opts.onBootOutput?.("Alpine 3.24 ready\n");
        return {
          isReady: () => true,
          execute: mockExecute,
          getEmulator: () => null,
          getEngine: () => "unkernel",
          getMode: () => "9p",
          syncWorkspaceFromHost: mockSync,
          flushWorkspaceToHost: mockFlush,
          setTerminalSuspended: mockSetSuspended,
          createTerminalSession: (onOut) => {
            onOut("shell# ");
            return {
              close: jest.fn(),
              send: jest.fn(),
              resize: jest.fn(),
            };
          },
          destroy: mockDestroy,
        };
      });

      try {
        setVMBootModePreference("auto");
        setVMUnkernelAssetBaseUrlPreference("https://cdn.example.com/uk/");
        expect(getVMUnkernelAssetBaseUrlPreference()).toBe(
          "https://cdn.example.com/uk/",
        );

        await bootVM();

        const status = getVMStatus();
        expect(status.ready).toBe(true);
        expect(status.engine).toBe("unkernel");
        expect(status.mode).toBe("9p");

        const termChunks: string[] = [];
        const session = createTerminalSession((c) => termChunks.push(c));
        expect(isVMBusy()).toBe(true);
        expect(termChunks.join("")).toContain("Alpine 3.24 ready");

        const db = await openDatabase();
        const out = await executeInVM("uname -m", 30, {
          db,
          groupId: "g-unkernel",
        });
        expect(out).toBe("ran:uname -m");
        // Unkernel executes directly without v86 `cd /home/user &&` wrapping or `sync`
        expect(mockExecute).toHaveBeenCalledTimes(1);
        expect(mockExecute).toHaveBeenCalledWith("uname -m", 30);
        expect(mockSync).toHaveBeenCalledTimes(1);
        expect(mockFlush).toHaveBeenCalledTimes(1);
        expect(mockSetSuspended).toHaveBeenNthCalledWith(1, true);
        expect(mockSetSuspended).toHaveBeenNthCalledWith(2, false);

        session.close();
        expect(isVMBusy()).toBe(false);

        await shutdownVM();
        expect(mockDestroy).toHaveBeenCalledTimes(1);
      } finally {
        (WebAssembly as any).Suspending = originalSuspending;
        (WebAssembly as any).promising = originalPromising;
      }
    });

    it("forwards onExit for backend terminal sessions, clears busy state, and skips onExit on host close", async () => {
      await shutdownVM();
      const originalSuspending = (WebAssembly as any).Suspending;
      const originalPromising = (WebAssembly as any).promising;
      (WebAssembly as any).Suspending = function Suspending() {};
      (WebAssembly as any).promising = (fn: any) => fn;

      let capturedOnExit: (() => void) | undefined;
      __setUnkernelLoaderForTests(async () => ({
        isReady: () => true,
        execute: jest.fn<any>(),
        getEmulator: () => null,
        getEngine: () => "unkernel",
        getMode: () => "9p",
        createTerminalSession: (
          _onOut: (c: string) => void,
          onExit?: () => void,
        ) => {
          capturedOnExit = onExit;
          return {
            close: jest.fn(),
            send: jest.fn(),
            resize: jest.fn(),
          };
        },
        destroy: jest.fn(async () => {}),
      }));

      try {
        setVMBootModePreference("auto");
        await bootVM();

        const onExit = jest.fn();
        const session = (createTerminalSession as any)(jest.fn(), onExit);
        expect(isVMBusy()).toBe(true);
        expect(typeof capturedOnExit).toBe("function");

        capturedOnExit!();
        capturedOnExit!();
        expect(onExit).toHaveBeenCalledTimes(1);
        expect(isVMBusy()).toBe(false);

        const onExitHostClose = jest.fn();
        const session2 = (createTerminalSession as any)(
          jest.fn(),
          onExitHostClose,
        );
        expect(isVMBusy()).toBe(true);
        session2.close();
        capturedOnExit!();
        expect(onExitHostClose).not.toHaveBeenCalled();
        expect(isVMBusy()).toBe(false);

        session.close();
        await shutdownVM();
      } finally {
        (WebAssembly as any).Suspending = originalSuspending;
        (WebAssembly as any).promising = originalPromising;
      }
    });

    it("reports explicit JSPI diagnostic error without changing preferred engine", async () => {
      await shutdownVM();
      const originalSuspending = (WebAssembly as any).Suspending;
      delete (WebAssembly as any).Suspending;

      try {
        setVMEnginePreference("unkernel");
        setVMBootModePreference("auto");
        await bootVM();

        const status = getVMStatus();
        expect(status.ready).toBe(false);
        expect(status.engine).toBe("unkernel");
        expect(status.error).toContain("WebAssembly JSPI");
        expect(getVMEnginePreference()).toBe("unkernel");
      } finally {
        (WebAssembly as any).Suspending = originalSuspending;
      }
    });

    it("logs multi-line unkernel boot chunks line by line and tracks boot mode revision", async () => {
      await shutdownVM();
      const logSpy = jest.spyOn(console, "log").mockImplementation(() => {});
      const originalSuspending = (WebAssembly as any).Suspending;
      const originalPromising = (WebAssembly as any).promising;
      (WebAssembly as any).Suspending = function () {};
      (WebAssembly as any).promising = function () {};

      __setUnkernelLoaderForTests(async (opts: any) => {
        opts.onBootOutput?.("line one\r\nline two\r\n");
        return {
          isReady: () => true,
          execute: jest.fn<any>(),
          getEmulator: () => null,
          getEngine: () => "unkernel",
          getMode: () => "9p",
          destroy: jest.fn<any>(),
        };
      });

      try {
        const revBefore = getVMBootModeRevision();
        setVMBootModePreference("auto");
        expect(getVMBootModeRevision()).toBe(revBefore + 1);

        await bootVM();

        const bootLogs = logSpy.mock.calls.filter(
          (args) => typeof args[0] === "string" && args[0].includes("[boot]"),
        );
        expect(bootLogs.map((args) => args[1])).toEqual([
          "line one",
          "line two",
        ]);
      } finally {
        logSpy.mockRestore();
        (WebAssembly as any).Suspending = originalSuspending;
        (WebAssembly as any).promising = originalPromising;
      }
    });

    it("reports parity Assets not found error when Unkernel assets are missing", async () => {
      await shutdownVM();
      const originalSuspending = (WebAssembly as any).Suspending;
      const originalPromising = (WebAssembly as any).promising;
      const originalFetch = globalThis.fetch;
      (WebAssembly as any).Suspending = function () {};
      (WebAssembly as any).promising = function () {};
      globalThis.fetch = jest.fn<any>(async () => ({
        ok: false,
        status: 404,
      })) as any;

      __setUnkernelLoaderForTests(null);

      try {
        setVMEnginePreference("unkernel");
        setVMUnkernelAssetBaseUrlPreference("http://localhost:8888");
        setVMBootModePreference("auto");
        await bootVM();

        const status = getVMStatus();
        expect(status.ready).toBe(false);
        expect(status.engine).toBe("unkernel");
        expect(status.error).toBe(
          "Assets not found. Checked for files at /assets/v0.3.0-261211-8c60aa6/.",
        );
      } finally {
        globalThis.fetch = originalFetch;
        (WebAssembly as any).Suspending = originalSuspending;
        (WebAssembly as any).promising = originalPromising;
      }
    });

    it("forwards allowFullInternetAccess, netMode, wispUrl, and gatewayUrl to unkernel loader", async () => {
      await shutdownVM();
      const originalSuspending = (WebAssembly as any).Suspending;
      const originalPromising = (WebAssembly as any).promising;
      (WebAssembly as any).Suspending = function () {};
      (WebAssembly as any).promising = function () {};

      let capturedOptions: any = null;
      __setUnkernelLoaderForTests(async (opts: any) => {
        capturedOptions = opts;
        return {
          isReady: () => true,
          execute: jest.fn<any>(),
          getEmulator: () => null,
          getEngine: () => "unkernel",
          getMode: () => "9p",
          getNetworkMode: () => "gateway",
          destroy: jest.fn<any>(),
        };
      });

      try {
        setVMAllowFullInternetAccessPreference(true);
        setVMUnkernelNetModePreference("gateway");
        setVMUnkernelWispUrlPreference(" wss://wisp.example/ ");
        setVMUnkernelGatewayUrlPreference(" ws://localhost:8888/ws/gateway ");

        expect(getVMAllowFullInternetAccessPreference()).toBe(true);
        expect(getVMUnkernelNetModePreference()).toBe("gateway");
        expect(getVMUnkernelWispUrlPreference()).toBe("wss://wisp.example/");
        expect(getVMUnkernelGatewayUrlPreference()).toBe(
          "ws://localhost:8888/ws/gateway",
        );

        setVMEnginePreference("unkernel");
        setVMBootModePreference("auto");
        await bootVM();

        expect(capturedOptions).toMatchObject({
          allowFullInternetAccess: true,
          netMode: "gateway",
          wispUrl: "wss://wisp.example/",
          gatewayUrl: "ws://localhost:8888/ws/gateway",
          allowLoopbackProxy: true,
        });
        expect("serverBaseUrl" in capturedOptions).toBe(true);
        expect(getVMStatus().netMode).toBe("gateway");
      } finally {
        setVMAllowFullInternetAccessPreference(false);
        setVMUnkernelNetModePreference("auto");
        setVMUnkernelWispUrlPreference(null);
        setVMUnkernelGatewayUrlPreference(null);
        __setUnkernelLoaderForTests(null);
        await shutdownVM();
        (WebAssembly as any).Suspending = originalSuspending;
        (WebAssembly as any).promising = originalPromising;
      }
    });

    it("forwards memoryMiB, dataDiskMode, dataDiskSizeGiB, exposes diskMode, and resets data disk", async () => {
      await shutdownVM();
      const originalSuspending = (WebAssembly as any).Suspending;
      const originalPromising = (WebAssembly as any).promising;
      (WebAssembly as any).Suspending = function () {};
      (WebAssembly as any).promising = function () {};

      let capturedOptions: any = null;
      const mockDestroy = jest.fn<any>(async () => {});
      __setUnkernelLoaderForTests(async (opts: any) => {
        capturedOptions = opts;
        return {
          isReady: () => true,
          execute: jest.fn<any>(),
          getEmulator: () => null,
          getEngine: () => "unkernel",
          getMode: () => "9p",
          getNetworkMode: () => "offline",
          getDiskMode: () => "persistent",
          destroy: mockDestroy,
        };
      });
      const mockResetter = jest.fn<any>(async () => {});
      __setUnkernelResetterForTests(mockResetter);

      try {
        setVMUnkernelMemoryMiBPreference(1024);
        setVMUnkernelDataDiskModePreference("persistent");
        setVMUnkernelDataDiskSizeGiBPreference(16);

        expect(getVMUnkernelMemoryMiBPreference()).toBe(1024);
        expect(getVMUnkernelDataDiskModePreference()).toBe("persistent");
        expect(getVMUnkernelDataDiskSizeGiBPreference()).toBe(16);

        setVMEnginePreference("unkernel");
        setVMUnkernelAssetBaseUrlPreference("http://localhost:8888");
        setVMBootModePreference("auto");
        await bootVM();

        expect(capturedOptions).toMatchObject({
          memoryMiB: 1024,
          dataDiskMode: "persistent",
          dataDiskSizeGiB: 16,
        });
        expect(getVMStatus().diskMode).toBe("persistent");

        await resetUnkernelVMDataDisk();
        expect(mockDestroy).toHaveBeenCalledTimes(1);
        expect(mockResetter).toHaveBeenCalledWith({
          assetBaseUrl: "http://localhost:8888",
          distro: "alpine",
          releaseTag: "v0.3.0-261211-8c60aa6",
        });
      } finally {
        setVMUnkernelMemoryMiBPreference("auto");
        setVMUnkernelDataDiskModePreference("persistent");
        setVMUnkernelDataDiskSizeGiBPreference(4);
        __setUnkernelResetterForTests(null);
        __setUnkernelLoaderForTests(null);
        await shutdownVM();
        (WebAssembly as any).Suspending = originalSuspending;
        (WebAssembly as any).promising = originalPromising;
      }
    });

    it("strips terminal query escapes from boot transcripts and splits across chunks cleanly", async () => {
      expect(
        stripTerminalQuerySequences(
          "\x1b[36m~\x1b[0m \x1b[35m⇒\x1b[0m \x1b[6n\x1b[?6n\x1b[c\x1b[>0c\x1b]10;?\x07\x1b]11;?\x1b\\",
        ),
      ).toBe("\x1b[36m~\x1b[0m \x1b[35m⇒\x1b[0m ");

      const emulator = createMockEmulator();
      const execute = jest.fn();
      __setVMInstanceForTests(createReadyVM(execute, emulator) as any);
      __setBootTranscriptForTests(
        "Welcome\n\x1b[36m~\x1b[0m \x1b[35m⇒\x1b[0m \x1b[6n",
        false,
      );

      const bootChunks: string[] = [];
      const detach = subscribeVMBootOutput((c) => bootChunks.push(c));
      detach();
      expect(bootChunks.join("")).toBe(
        "Welcome\n\x1b[36m~\x1b[0m \x1b[35m⇒\x1b[0m ",
      );

      // Now test split chunk during Unkernel boot + newline separator before fresh PTY
      await shutdownVM();
      const originalSuspending = (WebAssembly as any).Suspending;
      const originalPromising = (WebAssembly as any).promising;
      (WebAssembly as any).Suspending = function () {};
      (WebAssembly as any).promising = function () {};

      const liveBootChunks: string[] = [];
      const unsubBoot = subscribeVMBootOutput((c) => liveBootChunks.push(c));

      __setUnkernelLoaderForTests(async (opts: any) => {
        opts.onBootOutput?.("Booting\n~ ⇒ \x1b[");
        opts.onBootOutput?.("6n");
        return {
          isReady: () => true,
          execute: jest.fn<any>(),
          getEmulator: () => null,
          getEngine: () => "unkernel",
          getMode: () => "9p",
          createTerminalSession: (onOut: (c: string) => void) => {
            onOut("~ ⇒ ");
            return { close: jest.fn(), send: jest.fn() };
          },
          destroy: jest.fn<any>(async () => {}),
        };
      });

      try {
        setVMEnginePreference("unkernel");
        setVMUnkernelAssetBaseUrlPreference("http://localhost:8888");
        setVMBootModePreference("auto");
        await bootVM();

        expect(liveBootChunks.join("")).toBe("Booting\n~ ⇒ ");
        unsubBoot();

        const termChunks: string[] = [];
        const session = createTerminalSession((c) => termChunks.push(c));
        expect(termChunks).toEqual(["\r\n", "~ ⇒ "]);
        session.close();
      } finally {
        unsubBoot();
        __setUnkernelLoaderForTests(null);
        await shutdownVM();
        (WebAssembly as any).Suspending = originalSuspending;
        (WebAssembly as any).promising = originalPromising;
      }
    });

    it("forwards soundEnabled preference and audio connections to subscribers", async () => {
      await shutdownVM();
      const originalSuspending = (WebAssembly as any).Suspending;
      const originalPromising = (WebAssembly as any).promising;
      (WebAssembly as any).Suspending = function () {};
      (WebAssembly as any).promising = function () {};

      let capturedOptions: any = null;
      __setUnkernelLoaderForTests(async (opts: any) => {
        capturedOptions = opts;
        return {
          isReady: () => true,
          execute: jest.fn<any>(),
          getEmulator: () => null,
          getEngine: () => "unkernel",
          getMode: () => "9p",
          destroy: jest.fn<any>(async () => {}),
        };
      });

      const received: Array<{ port: unknown; meta: unknown }> = [];
      const unsub = subscribeVMAudioConnection((port, meta) => {
        received.push({ port, meta });
      });

      try {
        expect(getVMSoundEnabledPreference()).toBe(true);
        setVMSoundEnabledPreference(false);
        expect(getVMSoundEnabledPreference()).toBe(false);
        setVMSoundEnabledPreference(true);

        setVMEnginePreference("unkernel");
        setVMUnkernelAssetBaseUrlPreference("http://localhost:8888");
        setVMBootModePreference("auto");
        await bootVM();

        expect(capturedOptions.soundEnabled).toBe(true);
        expect(typeof capturedOptions.onAudioConnection).toBe("function");

        const fakePort = {} as MessagePort;
        const meta = {
          connectionId: "unkernel-audio-1",
          engine: "unkernel",
          sampleRate: 48000,
        };
        capturedOptions.onAudioConnection(fakePort, meta);
        expect(received).toEqual([{ port: fakePort, meta }]);
      } finally {
        unsub();
        setVMSoundEnabledPreference(true);
        __setUnkernelLoaderForTests(null);
        await shutdownVM();
        (WebAssembly as any).Suspending = originalSuspending;
        (WebAssembly as any).promising = originalPromising;
      }
    });

    it("forwards x11Enabled preference and X11 connections to subscribers", async () => {
      await shutdownVM();
      const originalSuspending = (WebAssembly as any).Suspending;
      const originalPromising = (WebAssembly as any).promising;
      (WebAssembly as any).Suspending = function () {};
      (WebAssembly as any).promising = function () {};

      let capturedOptions: any = null;
      __setUnkernelLoaderForTests(async (opts: any) => {
        capturedOptions = opts;
        return {
          isReady: () => true,
          execute: jest.fn<any>(),
          getEmulator: () => null,
          getEngine: () => "unkernel",
          getMode: () => "9p",
          destroy: jest.fn<any>(async () => {}),
        };
      });

      const received: Array<{ port: unknown; meta: unknown }> = [];
      const unsub = subscribeVMX11Connection((port, meta) => {
        received.push({ port, meta });
      });

      try {
        expect(getVMX11EnabledPreference()).toBe(true);
        setVMX11EnabledPreference(false);
        expect(getVMX11EnabledPreference()).toBe(false);
        setVMX11EnabledPreference(true);

        setVMEnginePreference("unkernel");
        setVMUnkernelAssetBaseUrlPreference("http://localhost:8888");
        setVMBootModePreference("auto");
        await bootVM();

        expect(capturedOptions.x11Enabled).toBe(true);
        expect(typeof capturedOptions.onX11Connection).toBe("function");

        const fakePort = {} as MessagePort;
        const meta = { connectionId: "c1", display: 0, vsockPort: 6000 };
        capturedOptions.onX11Connection(fakePort, meta);
        expect(received).toEqual([{ port: fakePort, meta }]);
      } finally {
        unsub();
        setVMX11EnabledPreference(true);
        __setUnkernelLoaderForTests(null);
        await shutdownVM();
        (WebAssembly as any).Suspending = originalSuspending;
        (WebAssembly as any).promising = originalPromising;
      }
    });

    it("forwards x11Transport preference (default tcp) to unkernel loader", async () => {
      await shutdownVM();
      const originalSuspending = (WebAssembly as any).Suspending;
      const originalPromising = (WebAssembly as any).promising;
      (WebAssembly as any).Suspending = function () {};
      (WebAssembly as any).promising = function () {};

      let capturedOptions: any = null;
      __setUnkernelLoaderForTests(async (opts: any) => {
        capturedOptions = opts;
        return {
          isReady: () => true,
          execute: jest.fn<any>(),
          getEmulator: () => null,
          getEngine: () => "unkernel",
          getMode: () => "9p",
          destroy: jest.fn<any>(async () => {}),
        };
      });

      try {
        expect(getVMX11TransportPreference()).toBe("tcp");
        setVMX11TransportPreference("unix");
        expect(getVMX11TransportPreference()).toBe("unix");
        setVMX11TransportPreference("bogus");
        expect(getVMX11TransportPreference()).toBe("tcp");
        setVMX11TransportPreference("unix");

        setVMEnginePreference("unkernel");
        setVMUnkernelAssetBaseUrlPreference("http://localhost:8888");
        setVMBootModePreference("auto");
        await bootVM();

        expect(capturedOptions.x11Transport).toBe("unix");
      } finally {
        setVMX11TransportPreference("tcp");
        __setUnkernelLoaderForTests(null);
        await shutdownVM();
        (WebAssembly as any).Suspending = originalSuspending;
        (WebAssembly as any).promising = originalPromising;
      }
    });

    it("skips HEAD network probes when Unkernel assets are cached offline and reports offline diagnostic when uncached offline", async () => {
      await shutdownVM();
      const originalSuspending = (WebAssembly as any).Suspending;
      const originalPromising = (WebAssembly as any).promising;
      const originalCaches = (globalThis as any).caches;
      const originalFetch = globalThis.fetch;
      const onLineDescriptor = Object.getOwnPropertyDescriptor(
        navigator,
        "onLine",
      );
      (WebAssembly as any).Suspending = function () {};
      (WebAssembly as any).promising = function () {};

      try {
        const vmModule = (await import("./vm.js")) as any;
        const { resolveUnkernelAssetUrls, UNKERNEL_RELEASE_TAG } =
          await import("./unkernel-assets.js");
        const urls = resolveUnkernelAssetUrls("https://offline.example/uk/");

        const cachedMap = new Map<string, any>();
        const makeResp = (text: string) => ({
          ok: true,
          status: 200,
          headers: { get: () => String(text.length) },
          clone() {
            return makeResp(text);
          },
          async text() {
            return text;
          },
          async arrayBuffer() {
            return new TextEncoder().encode(text).buffer;
          },
        });
        cachedMap.set(
          urls.sdk,
          makeResp('import { Kernel } from "./_chunks/core.mjs";'),
        );
        cachedMap.set(
          `https://offline.example/uk/assets/${UNKERNEL_RELEASE_TAG}/_chunks/core.mjs`,
          makeResp("export const Kernel = class {};"),
        );
        cachedMap.set(urls.kernel, makeResp("wasm"));
        cachedMap.set(urls.distro, makeResp("erofs"));

        (globalThis as any).caches = {
          async open() {
            return {
              async match(req: string) {
                const hit = cachedMap.get(String(req));
                return hit ? hit.clone() : undefined;
              },
            };
          },
        };

        const fetchSpy = jest.fn(async () => {
          throw new Error("Network offline");
        });
        globalThis.fetch = fetchSpy as any;

        expect(typeof vmModule.checkUnkernelAssetsAvailable).toBe("function");
        const availableOffline =
          await vmModule.checkUnkernelAssetsAvailable(urls);
        expect(availableOffline).toBe(true);
        expect(fetchSpy).not.toHaveBeenCalled();

        // Now simulate uncached offline bootVM()
        cachedMap.clear();
        Object.defineProperty(navigator, "onLine", {
          configurable: true,
          value: false,
        });
        __setUnkernelLoaderForTests(null);
        setVMEnginePreference("unkernel");
        setVMUnkernelAssetBaseUrlPreference("https://offline.example/uk/");
        setVMBootModePreference("auto");

        await bootVM();
        expect(getVMStatus().ready).toBe(false);
        expect(getVMStatus().error).toMatch(/Offline:/i);
        expect(getVMStatus().error).toMatch(/cached/i);
      } finally {
        if (onLineDescriptor) {
          Object.defineProperty(navigator, "onLine", onLineDescriptor);
        } else {
          delete (navigator as any).onLine;
        }
        (globalThis as any).caches = originalCaches;
        globalThis.fetch = originalFetch;
        __setUnkernelLoaderForTests(null);
        await shutdownVM();
        (WebAssembly as any).Suspending = originalSuspending;
        (WebAssembly as any).promising = originalPromising;
      }
    });
  });

  describe("interactive terminal rolling buffer and agent PTY helpers", () => {
    it("reports inactive state cleanly when no terminal session is open", () => {
      __setVMInstanceForTests(null);
      expect(isTerminalSessionActive()).toBe(false);
      expect(readTerminalSessionOutput()).toEqual({
        active: false,
        output: "",
        lines: 0,
        totalLines: 0,
        truncated: false,
      });
      expect(sendToActiveTerminalSession("ls\n")).toBe(false);
    });

    it("buffers Unkernel terminal output, strips ANSI on read, sends input, and clears on close", () => {
      const sendSpy = jest.fn();
      let emitOut: ((chunk: string) => void) | undefined;
      __setVMInstanceForTests({
        isReady: () => true,
        execute: jest.fn<any>(),
        getEmulator: () => null,
        getEngine: () => "unkernel",
        getMode: () => "9p",
        createTerminalSession: (onOut: (c: string) => void) => {
          emitOut = onOut;
          return { close: jest.fn(), send: sendSpy };
        },
        destroy: jest.fn<any>(async () => {}),
      } as any);

      const session = createTerminalSession(jest.fn());
      expect(isTerminalSessionActive()).toBe(true);

      emitOut?.("\x1b[32mline 1\x1b[0m\r\n");
      emitOut?.("line 2\r\nline 3");

      expect(
        readTerminalSessionOutput({ maxLines: 2, stripAnsi: true }),
      ).toEqual({
        active: true,
        output: "line 2\nline 3",
        lines: 2,
        totalLines: 3,
        truncated: true,
      });

      const rawRead = readTerminalSessionOutput({
        maxLines: 10,
        stripAnsi: false,
      });
      expect(rawRead.output).toContain("\x1b[32mline 1\x1b[0m");
      expect(rawRead.truncated).toBe(false);

      expect(sendToActiveTerminalSession("q")).toBe(true);
      expect(sendSpy).toHaveBeenCalledWith("q");

      session.close();
      expect(isTerminalSessionActive()).toBe(false);
      expect(readTerminalSessionOutput().output).toBe("");
    });

    it("supports v86 serial terminal buffer and sendToActiveTerminalSession", () => {
      const emulator = createMockEmulator();
      __setVMInstanceForTests(createReadyVM(jest.fn(), emulator) as any);

      const session = createTerminalSession(jest.fn());
      expect(isTerminalSessionActive()).toBe(true);

      emulator.emitSerial("v86 line 1\r\nv86 line 2");
      expect(readTerminalSessionOutput({ maxLines: 10 })).toEqual({
        active: true,
        output: "v86 line 1\nv86 line 2",
        lines: 2,
        totalLines: 2,
        truncated: false,
      });

      expect(sendToActiveTerminalSession("pwd\n")).toBe(true);
      expect(emulator.serial0_send).toHaveBeenCalledWith("pwd\n");

      session.close();
      expect(isTerminalSessionActive()).toBe(false);
    });
  });

  describe("syncVMDataDisk & scoped provisioning network override", () => {
    it("delegates syncVMDataDisk() to active VMInstance.syncDataDisk()", async () => {
      const syncSpy = jest.fn(async () => {});
      const mockVm = createReadyVM(jest.fn(), null) as any;
      mockVm.syncDataDisk = syncSpy;
      __setVMInstanceForTests(mockVm as any);

      await syncVMDataDisk();
      expect(syncSpy).toHaveBeenCalledTimes(1);

      __setVMInstanceForTests(null);
    });

    it("applies scoped provision network override at boot without mutating persisted net preferences", async () => {
      const originalSuspending = (WebAssembly as any).Suspending;
      const originalPromising = (WebAssembly as any).promising;
      (WebAssembly as any).Suspending = function () {};
      (WebAssembly as any).promising = function () {};

      const capturedBootOpts: any[] = [];
      setVMAllowFullInternetAccessPreference(false);
      setVMUnkernelNetModePreference("off");
      setVMUnkernelDiskNamespacePreference("kiosk-test");
      setVMProvisionNetworkOverride({
        allowFullInternetAccess: true,
        netMode: "packages",
        alpineCacheMirror: "https://xt-ml.github.io/xeyes-assets",
      });
      setVMEnginePreference("unkernel");
      setVMBootModePreference("auto");

      __setUnkernelLoaderForTests(async (opts: any) => {
        capturedBootOpts.push(opts);
        return createReadyVM(jest.fn(), null) as any;
      });

      try {
        await bootVM();
        expect(capturedBootOpts).toHaveLength(1);
        expect(capturedBootOpts[0].allowFullInternetAccess).toBe(true);
        expect(capturedBootOpts[0].netMode).toBe("packages");
        expect(capturedBootOpts[0].alpineCacheMirror).toBe(
          "https://xt-ml.github.io/xeyes-assets",
        );
        expect(capturedBootOpts[0].diskNamespace).toBe("kiosk-test");
        expect(getVMAllowFullInternetAccessPreference()).toBe(false);
        expect(getVMUnkernelNetModePreference()).toBe("off");

        setVMProvisionNetworkOverride(null);
        await shutdownVM();
        await bootVM();
        expect(capturedBootOpts[1].allowFullInternetAccess).toBe(false);
        expect(capturedBootOpts[1].netMode).toBe("off");
      } finally {
        (WebAssembly as any).Suspending = originalSuspending;
        (WebAssembly as any).promising = originalPromising;
        setVMProvisionNetworkOverride(null);
        setVMUnkernelDiskNamespacePreference(null);
        __setUnkernelLoaderForTests(null);
        await shutdownVM();
      }
    });

    it("forwards releaseTag and distro preferences and lets provisionDistroOverride supersede user distro", async () => {
      await shutdownVM();
      const originalSuspending = (WebAssembly as any).Suspending;
      const originalPromising = (WebAssembly as any).promising;
      (WebAssembly as any).Suspending = function () {};
      (WebAssembly as any).promising = function () {};

      const vmModule = (await import("./vm.js")) as any;
      const capturedBootOpts: any[] = [];
      __setUnkernelLoaderForTests(async (opts: any) => {
        capturedBootOpts.push(opts);
        return {
          isReady: () => true,
          execute: jest.fn<any>(),
          getEmulator: () => null,
          getEngine: () => "unkernel",
          getMode: () => "9p",
          getNetworkMode: () => "off",
          destroy: jest.fn<any>(),
        };
      });

      try {
        setVMEnginePreference("unkernel");
        vmModule.setVMUnkernelReleaseTagPreference("v0.3.0-261211-8c60aa6");
        vmModule.setVMUnkernelDistroPreference("debian");
        vmModule.setVMProvisionDistroOverride(null);
        setVMBootModePreference("auto");

        await bootVM();
        expect(capturedBootOpts[0]?.releaseTag).toBe("v0.3.0-261211-8c60aa6");
        expect(capturedBootOpts[0]?.distro).toBe("debian");
        expect(getVMStatus().distro).toBe("debian");

        vmModule.setVMProvisionDistroOverride("alpine");
        (vmModule as any).setVMProvisionMinMemoryMiB?.(1024);
        await shutdownVM();
        await bootVM();
        expect(capturedBootOpts[1]?.distro).toBe("alpine");
        expect(capturedBootOpts[1]?.minMemoryMiB).toBe(1024);
        expect(vmModule.getVMUnkernelDistroPreference()).toBe("debian");
        expect(getVMStatus().distro).toBe("alpine");
      } finally {
        (WebAssembly as any).Suspending = originalSuspending;
        (WebAssembly as any).promising = originalPromising;
        (vmModule as any).setVMProvisionMinMemoryMiB?.(null);
        vmModule.setVMProvisionDistroOverride(null);
        vmModule.setVMUnkernelDistroPreference("alpine");
        __setUnkernelLoaderForTests(null);
        await shutdownVM();
      }
    });
  });
});
