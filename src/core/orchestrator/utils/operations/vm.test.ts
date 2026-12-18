import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { DEFAULT_GROUP_ID } from "../../../../config/config.js";

const mockDefaultSetConfig = jest.fn() as any;

jest.unstable_mockModule("../../../../db/set-config.js", () => ({
  setConfig: mockDefaultSetConfig,
}));

const {
  closeTerminalSession,
  openTerminalSession,
  resizeTerminalSession,
  sendTerminalInput,
  syncTerminalWorkspace,
  flushTerminalWorkspace,
  answerUserPrompt,
  respondX11Request,
  setVMBootMode,
  setVMBootHost,
  setVMEngine,
  setVMNetworkRelayURL,
  setVMUnkernelAlpineMirror,
  setVMUnkernelAssetBaseUrl,
  setVMUnkernelDataDiskMode,
  setVMUnkernelDataDiskSizeGiB,
  setVMUnkernelDebianMirror,
  setVMUnkernelDistro,
  setVMUnkernelGatewayUrl,
  setVMUnkernelImage,
  setVMUnkernelMemoryMiB,
  setVMUnkernelNetMode,
  setVMUnkernelReleaseTag,
  setVMUnkernelWispUrl,
  setVMSoundEnabled,
  setVMX11Backdrop,
  setVMX11Enabled,
  setVMX11KeyboardConfig,
  setVMX11Transport,
  requestVMApps,
  stageFilesToVM,
  toggleVMX11Keyboard,
  resetVMUnkernelDataDisk,
} = await import("./vm.js");

import type { OrchestratorState } from "../../orchestrator-state.js";

function makeState(withWorker = true) {
  return {
    agentWorker: withWorker ? ({ postMessage: jest.fn() } as any) : undefined,
    vmBootMode: "auto",
  } as unknown as OrchestratorState;
}

describe("vm operations", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockDefaultSetConfig.mockResolvedValue(undefined);
  });

  it("openTerminalSession sends open message with default and custom groupId", () => {
    const state = makeState();
    openTerminalSession(state, "group1");
    expect(state.agentWorker?.postMessage).toHaveBeenCalledWith({
      payload: { groupId: "group1" },
      type: "vm-terminal-open",
    });

    openTerminalSession(state);
    expect(state.agentWorker?.postMessage).toHaveBeenCalledWith({
      payload: { groupId: DEFAULT_GROUP_ID },
      type: "vm-terminal-open",
    });
  });

  it("closeTerminalSession sends close message with default and custom groupId", () => {
    const state = makeState();
    closeTerminalSession(state, "group1");
    expect(state.agentWorker?.postMessage).toHaveBeenCalledWith({
      payload: { groupId: "group1" },
      type: "vm-terminal-close",
    });

    closeTerminalSession(state);
    expect(state.agentWorker?.postMessage).toHaveBeenCalledWith({
      payload: { groupId: DEFAULT_GROUP_ID },
      type: "vm-terminal-close",
    });
  });

  it("sendTerminalInput sends input message", () => {
    const state = makeState();
    sendTerminalInput(state, "ls");
    expect(state.agentWorker?.postMessage).toHaveBeenCalledWith({
      payload: { data: "ls" },
      type: "vm-terminal-input",
    });
  });

  it("syncTerminalWorkspace sends sync message with default and custom groupId", () => {
    const state = makeState();
    syncTerminalWorkspace(state, "group-sync");
    expect(state.agentWorker?.postMessage).toHaveBeenCalledWith({
      payload: { groupId: "group-sync" },
      type: "vm-workspace-sync",
    });

    syncTerminalWorkspace(state);
    expect(state.agentWorker?.postMessage).toHaveBeenCalledWith({
      payload: { groupId: DEFAULT_GROUP_ID },
      type: "vm-workspace-sync",
    });
  });

  it("flushTerminalWorkspace sends flush message with default and custom groupId", () => {
    const state = makeState();
    flushTerminalWorkspace(state, "group-flush");
    expect(state.agentWorker?.postMessage).toHaveBeenCalledWith({
      payload: { groupId: "group-flush" },
      type: "vm-workspace-flush",
    });

    flushTerminalWorkspace(state);
    expect(state.agentWorker?.postMessage).toHaveBeenCalledWith({
      payload: { groupId: DEFAULT_GROUP_ID },
      type: "vm-workspace-flush",
    });
  });

  it("answerUserPrompt sends ask-user-response message", () => {
    const state = makeState();
    answerUserPrompt(state, "prompt-1", "user accepted");
    expect(state.agentWorker?.postMessage).toHaveBeenCalledWith({
      payload: { id: "prompt-1", response: "user accepted" },
      type: "ask-user-response",
    });
  });

  it("setVMBootMode sets mode, updates config and notifies worker", async () => {
    const state = makeState();
    const mockSetConfig = jest.fn().mockResolvedValue(undefined as never);

    await setVMBootMode(state, {} as any, "9p", mockSetConfig as any);
    expect(state.vmBootMode).toBe("9p");
    expect(mockSetConfig).toHaveBeenCalledWith({}, "vm_boot_mode", "9p");
    expect(state.agentWorker?.postMessage).toHaveBeenCalledWith({
      payload: { mode: "9p" },
      type: "set-vm-mode",
    });

    // Test invalid mode normalisation to 'disabled'
    await setVMBootMode(
      state,
      {} as any,
      "invalid-mode" as any,
      mockSetConfig as any,
    );
    expect(state.vmBootMode).toBe("disabled");
    expect(mockSetConfig).toHaveBeenCalledWith({}, "vm_boot_mode", "disabled");

    // Test other valid modes: ext2, auto, disabled
    await setVMBootMode(state, {} as any, "ext2", mockSetConfig as any);
    expect(state.vmBootMode).toBe("ext2");

    await setVMBootMode(state, {} as any, "auto", mockSetConfig as any);
    expect(state.vmBootMode).toBe("auto");

    await setVMBootMode(state, {} as any, "disabled", mockSetConfig as any);
    expect(state.vmBootMode).toBe("disabled");
  });

  it("setVMBootMode uses default setConfig and handles absent agentWorker", async () => {
    const state = makeState(false);
    await setVMBootMode(state, {} as any, "auto");
    expect(mockDefaultSetConfig).toHaveBeenCalledWith(
      {},
      "vm_boot_mode",
      "auto",
    );
  });

  it("setVMBootHost sets boot host, updates config and notifies worker", async () => {
    const state = makeState();
    const mockSetConfig = jest.fn().mockResolvedValue(undefined as never);

    await setVMBootHost(
      state,
      {} as any,
      "  https://v86.example.com  ",
      mockSetConfig as any,
    );
    expect(mockSetConfig).toHaveBeenCalledWith(
      {},
      "vm_boot_host",
      "https://v86.example.com",
    );
    expect(state.agentWorker?.postMessage).toHaveBeenCalledWith({
      payload: { bootHost: "https://v86.example.com" },
      type: "set-vm-mode",
    });
  });

  it("setVMBootHost handles non-string host, default setConfig, and absent agentWorker", async () => {
    const state = makeState(false);
    await setVMBootHost(state, {} as any, null as any);
    expect(mockDefaultSetConfig).toHaveBeenCalledWith({}, "vm_boot_host", "");
  });

  it("setVMNetworkRelayURL sets relay URL, updates config and notifies worker", async () => {
    const state = makeState();
    const mockSetConfig = jest.fn().mockResolvedValue(undefined as never);

    await setVMNetworkRelayURL(
      state,
      {} as any,
      " wss://relay.example.com ",
      mockSetConfig as any,
    );
    expect(mockSetConfig).toHaveBeenCalledWith(
      {},
      "vm_network_relay_url",
      "wss://relay.example.com",
    );
    expect(state.agentWorker?.postMessage).toHaveBeenCalledWith({
      payload: { networkRelayUrl: "wss://relay.example.com" },
      type: "set-vm-mode",
    });
  });

  it("setVMNetworkRelayURL handles non-string relay URL, default setConfig, and absent agentWorker", async () => {
    const state = makeState(false);
    await setVMNetworkRelayURL(state, {} as any, undefined as any);
    expect(mockDefaultSetConfig).toHaveBeenCalledWith(
      {},
      "vm_network_relay_url",
      "",
    );
  });

  it("setVMEngine normalizes engine, updates state/config, and notifies worker", async () => {
    const state = makeState();
    const mockSetConfig = jest.fn().mockResolvedValue(undefined as never);

    await setVMEngine(state, {} as any, "v86", mockSetConfig as any);
    expect(state.vmEngine).toBe("v86");
    expect(mockSetConfig).toHaveBeenCalledWith({}, "vm_engine", "v86");
    expect(state.agentWorker?.postMessage).toHaveBeenCalledWith({
      payload: { engine: "v86" },
      type: "set-vm-mode",
    });

    await setVMEngine(state, {} as any, "unknown" as any, mockSetConfig as any);
    expect(state.vmEngine).toBe("unkernel");
    expect(mockSetConfig).toHaveBeenCalledWith({}, "vm_engine", "unkernel");
  });

  it("setVMUnkernelAssetBaseUrl saves URL and notifies worker", async () => {
    const state = makeState();
    const mockSetConfig = jest.fn().mockResolvedValue(undefined as never);

    await setVMUnkernelAssetBaseUrl(
      state,
      {} as any,
      " https://cdn.example.com/unkernel/ ",
      mockSetConfig as any,
    );
    expect(mockSetConfig).toHaveBeenCalledWith(
      {},
      "vm_unkernel_asset_base_url",
      "https://cdn.example.com/unkernel/",
    );
    expect(state.agentWorker?.postMessage).toHaveBeenCalledWith({
      payload: { unkernelAssetBaseUrl: "https://cdn.example.com/unkernel/" },
      type: "set-vm-mode",
    });
  });

  it("setVMUnkernelImage, setVMUnkernelReleaseTag, and setVMUnkernelDistro persist and notify worker", async () => {
    const state = makeState();
    const mockSetConfig = jest.fn().mockResolvedValue(undefined as never);

    const saved = await setVMUnkernelImage(
      state,
      {} as any,
      { releaseTag: "v0.3.0-261211-8c60aa6", distro: "debian" },
      mockSetConfig as any,
    );
    expect(saved).toEqual({
      releaseTag: "v0.3.0-261211-8c60aa6",
      distro: "debian",
    });
    expect(mockSetConfig).toHaveBeenCalledWith(
      {},
      "vm_unkernel_release_tag",
      "v0.3.0-261211-8c60aa6",
    );
    expect(mockSetConfig).toHaveBeenCalledWith(
      {},
      "vm_unkernel_distro",
      "debian",
    );
    expect(state.agentWorker?.postMessage).toHaveBeenCalledWith({
      payload: {
        unkernelReleaseTag: "v0.3.0-261211-8c60aa6",
        unkernelDistro: "debian",
      },
      type: "set-vm-mode",
    });

    await setVMUnkernelReleaseTag(
      state,
      {} as any,
      "v0.3.0-261130-3ef745b",
      mockSetConfig as any,
    );
    await setVMUnkernelDistro(state, {} as any, "alpine", mockSetConfig as any);
    expect(mockSetConfig).toHaveBeenCalledWith(
      {},
      "vm_unkernel_release_tag",
      "v0.3.0-261130-3ef745b",
    );
    expect(mockSetConfig).toHaveBeenCalledWith(
      {},
      "vm_unkernel_distro",
      "alpine",
    );
  });

  it("setVMUnkernelNetMode, setVMUnkernelWispUrl, and setVMUnkernelGatewayUrl persist and notify worker", async () => {
    const state = makeState();
    const mockSetConfig = jest.fn().mockResolvedValue(undefined as never);

    await setVMUnkernelNetMode(state, {} as any, "wisp", mockSetConfig as any);
    expect(mockSetConfig).toHaveBeenCalledWith(
      {},
      "vm_unkernel_net_mode",
      "wisp",
    );
    expect(state.agentWorker?.postMessage).toHaveBeenCalledWith({
      payload: { unkernelNetMode: "wisp" },
      type: "set-vm-mode",
    });

    await setVMUnkernelWispUrl(
      state,
      {} as any,
      " wss://wisp.example/ ",
      mockSetConfig as any,
    );
    expect(mockSetConfig).toHaveBeenCalledWith(
      {},
      "vm_unkernel_wisp_url",
      "wss://wisp.example/",
    );
    expect(state.agentWorker?.postMessage).toHaveBeenCalledWith({
      payload: { unkernelWispUrl: "wss://wisp.example/" },
      type: "set-vm-mode",
    });

    await setVMUnkernelGatewayUrl(
      state,
      {} as any,
      " ws://localhost:8888/ws/gateway ",
      mockSetConfig as any,
    );
    expect(mockSetConfig).toHaveBeenCalledWith(
      {},
      "vm_unkernel_gateway_url",
      "ws://localhost:8888/ws/gateway",
    );
    expect(state.agentWorker?.postMessage).toHaveBeenCalledWith({
      payload: { unkernelGatewayUrl: "ws://localhost:8888/ws/gateway" },
      type: "set-vm-mode",
    });

    await setVMUnkernelAlpineMirror(
      state,
      {} as any,
      " https://repo.c48.uk/alpine/ ",
      mockSetConfig as any,
    );
    expect(mockSetConfig).toHaveBeenCalledWith(
      {},
      "vm_unkernel_alpine_mirror",
      "https://repo.c48.uk",
    );
    expect(state.agentWorker?.postMessage).toHaveBeenCalledWith({
      payload: { unkernelAlpineMirror: "https://repo.c48.uk" },
      type: "set-vm-mode",
    });

    await setVMUnkernelDebianMirror(
      state,
      {} as any,
      " https://mirrors.sustech.edu.cn/debian/ ",
      mockSetConfig as any,
    );
    expect(mockSetConfig).toHaveBeenCalledWith(
      {},
      "vm_unkernel_debian_mirror",
      "https://mirrors.sustech.edu.cn",
    );
    expect(state.agentWorker?.postMessage).toHaveBeenCalledWith({
      payload: { unkernelDebianMirror: "https://mirrors.sustech.edu.cn" },
      type: "set-vm-mode",
    });
  });

  it("setVMUnkernelMemoryMiB, setVMUnkernelDataDiskMode, setVMUnkernelDataDiskSizeGiB, and resetVMUnkernelDataDisk persist and notify worker", async () => {
    const state = makeState();
    const mockSetConfig = jest.fn().mockResolvedValue(undefined as never);

    await setVMUnkernelMemoryMiB(
      state,
      {} as any,
      "1024",
      mockSetConfig as any,
    );
    expect(mockSetConfig).toHaveBeenCalledWith(
      {},
      "vm_unkernel_memory_mib",
      "1024",
    );
    expect(state.agentWorker?.postMessage).toHaveBeenCalledWith({
      payload: { unkernelMemoryMiB: 1024 },
      type: "set-vm-mode",
    });

    await setVMUnkernelDataDiskMode(
      state,
      {} as any,
      "ephemeral",
      mockSetConfig as any,
    );
    expect(mockSetConfig).toHaveBeenCalledWith(
      {},
      "vm_unkernel_data_disk_mode",
      "ephemeral",
    );
    expect(state.agentWorker?.postMessage).toHaveBeenCalledWith({
      payload: { unkernelDataDiskMode: "ephemeral" },
      type: "set-vm-mode",
    });

    await setVMUnkernelDataDiskSizeGiB(
      state,
      {} as any,
      16,
      mockSetConfig as any,
    );
    expect(mockSetConfig).toHaveBeenCalledWith(
      {},
      "vm_unkernel_data_disk_size_gib",
      "16",
    );
    expect(state.agentWorker?.postMessage).toHaveBeenCalledWith({
      payload: { unkernelDataDiskSizeGiB: 16 },
      type: "set-vm-mode",
    });

    await resetVMUnkernelDataDisk(state);
    expect(state.agentWorker?.postMessage).toHaveBeenCalledWith({
      type: "vm-unkernel-reset-data-disk",
    });

    await setVMSoundEnabled(state, {} as any, false, mockSetConfig as any);
    expect(mockSetConfig).toHaveBeenCalledWith({}, "vm_sound_enabled", "false");
    expect(state.agentWorker?.postMessage).toHaveBeenCalledWith({
      payload: { soundEnabled: false },
      type: "set-vm-mode",
    });

    await setVMX11Enabled(state, {} as any, false, mockSetConfig as any);
    expect(mockSetConfig).toHaveBeenCalledWith({}, "vm_x11_enabled", "false");
    expect(state.agentWorker?.postMessage).toHaveBeenCalledWith({
      payload: { x11Enabled: false },
      type: "set-vm-mode",
    });

    await setVMX11Transport(state, {} as any, "unix", mockSetConfig as any);
    expect(mockSetConfig).toHaveBeenCalledWith({}, "vm_x11_transport", "unix");
    expect(state.agentWorker?.postMessage).toHaveBeenCalledWith({
      payload: { x11Transport: "unix" },
      type: "set-vm-mode",
    });

    await setVMX11Transport(state, {} as any, "invalid", mockSetConfig as any);
    expect(mockSetConfig).toHaveBeenCalledWith({}, "vm_x11_transport", "tcp");
    expect(state.agentWorker?.postMessage).toHaveBeenCalledWith({
      payload: { x11Transport: "tcp" },
      type: "set-vm-mode",
    });
  });

  it("resizeTerminalSession sends resize message", () => {
    const state = makeState();
    resizeTerminalSession(state, 120, 40);
    expect(state.agentWorker?.postMessage).toHaveBeenCalledWith({
      payload: { cols: 120, rows: 40 },
      type: "vm-terminal-resize",
    });
  });

  it("openTerminalSession initializes deferred worker via ensureWorkerReady before posting", async () => {
    const worker = { postMessage: jest.fn() } as any;
    const ensureWorkerReady = jest.fn(async () => {
      state.agentWorker = worker;
    });
    const state = {
      agentWorker: null,
      ensureWorkerReady,
    } as any;

    openTerminalSession(state, "g-deferred");
    expect(ensureWorkerReady).toHaveBeenCalledTimes(1);
    await new Promise((r) => setTimeout(r, 0));

    expect(worker.postMessage).toHaveBeenCalledWith({
      payload: { groupId: "g-deferred" },
      type: "vm-terminal-open",
    });
  });

  it("setVMBootMode initializes deferred worker only for non-disabled modes", async () => {
    const worker = { postMessage: jest.fn() } as any;
    const ensureWorkerReady = jest.fn(async () => {
      state.agentWorker = worker;
    });
    const state = {
      agentWorker: null,
      vmBootMode: "disabled",
      ensureWorkerReady,
    } as any;

    await setVMBootMode(state, {} as any, "disabled");
    expect(ensureWorkerReady).not.toHaveBeenCalled();

    await setVMBootMode(state, {} as any, "auto");
    expect(ensureWorkerReady).toHaveBeenCalledTimes(1);
    expect(worker.postMessage).toHaveBeenCalledWith({
      payload: { mode: "auto" },
      type: "set-vm-mode",
    });
  });

  it("setVMX11Backdrop persists boolean without rebooting and emits vm-x11-backdrop-change", async () => {
    const mockSetConfig = jest.fn(async () => {});
    const emit = jest.fn();
    const state = {
      agentWorker: { postMessage: jest.fn() },
      events: { emit },
    } as any;

    await setVMX11Backdrop(state, {} as any, true, mockSetConfig as any);
    expect(mockSetConfig).toHaveBeenCalledWith({}, "vm_x11_backdrop", "true");
    expect(emit).toHaveBeenCalledWith("vm-x11-backdrop-change", {
      enabled: true,
    });
    expect(state.agentWorker.postMessage).not.toHaveBeenCalled();

    await setVMX11Backdrop(state, {} as any, false, mockSetConfig as any);
    expect(mockSetConfig).toHaveBeenCalledWith({}, "vm_x11_backdrop", "false");
    expect(emit).toHaveBeenCalledWith("vm-x11-backdrop-change", {
      enabled: false,
    });
  });

  it("setVMX11KeyboardConfig persists runtime overrides and emits vm-x11-keyboard-change without rebooting", async () => {
    const mockSetConfig = jest.fn(async () => {});
    const emit = jest.fn();
    const state = {
      agentWorker: { postMessage: jest.fn() },
      events: { emit },
    } as any;

    const normalized = await setVMX11KeyboardConfig(
      state,
      {} as any,
      {
        virtualKeyboard: "builtin",
        showToggleButton: "always",
        showToolbar: "never",
        layout: " en-GB ",
      },
      mockSetConfig as any,
    );

    expect(normalized).toEqual({
      virtualKeyboard: "builtin",
      showToggleButton: "always",
      showToolbar: "never",
      layout: "en-GB",
    });
    expect(mockSetConfig).toHaveBeenCalledWith(
      {},
      "vm_x11_keyboard_mode",
      "builtin",
    );
    expect(mockSetConfig).toHaveBeenCalledWith(
      {},
      "vm_x11_keyboard_toggle_button",
      "always",
    );
    expect(mockSetConfig).toHaveBeenCalledWith(
      {},
      "vm_x11_keyboard_toolbar",
      "never",
    );
    expect(mockSetConfig).toHaveBeenCalledWith(
      {},
      "vm_x11_keyboard_layout",
      "en-GB",
    );
    expect(emit).toHaveBeenCalledWith("vm-x11-keyboard-change", {
      overrides: normalized,
    });
    expect(state.agentWorker.postMessage).not.toHaveBeenCalled();
  });

  it("toggleVMX11Keyboard reports whether an X11 window handled the toggle", () => {
    const unhandledState = {
      events: { emit: jest.fn() },
    } as any;
    expect(toggleVMX11Keyboard(unhandledState)).toEqual({
      handled: false,
      open: false,
    });

    const handledState = {
      events: {
        emit: jest.fn((_ev: string, payload: any) => payload.onResult(true)),
      },
    } as any;
    expect(toggleVMX11Keyboard(handledState)).toEqual({
      handled: true,
      open: true,
    });
  });

  it("respondX11Request posts vm-x11-response with result or error", () => {
    const postMessage = jest.fn();
    const state = { agentWorker: { postMessage } } as any;

    respondX11Request(state, "req-1", { windows: [] });
    expect(postMessage).toHaveBeenCalledWith({
      type: "vm-x11-response",
      payload: { id: "req-1", result: { windows: [] } },
    });

    respondX11Request(state, "req-2", undefined, "Window missing");
    expect(postMessage).toHaveBeenCalledWith({
      type: "vm-x11-response",
      payload: { id: "req-2", error: "Window missing" },
    });
  });

  it("stageFilesToVM transfers ArrayBuffers to worker and resolves staged results", async () => {
    const listeners = new Map<string, Set<(payload: any) => void>>();
    const postMessage = jest.fn((msg: any, _transfer?: any) => {
      queueMicrotask(() => {
        for (const cb of listeners.get("vm-stage-files-result") ?? []) {
          cb({
            requestId: msg.payload.requestId,
            ok: true,
            staged: [
              {
                originalName: "sample.png",
                name: "sample.png",
                guestPath: "/home/user/drops/sample.png",
                uri: "file:///home/user/drops/sample.png",
                bytes: 3,
              },
            ],
          });
        }
      });
    });
    const state = {
      agentWorker: { postMessage },
      events: {
        on: (ev: string, cb: (p: any) => void) => {
          if (!listeners.has(ev)) listeners.set(ev, new Set());
          listeners.get(ev)!.add(cb);
        },
        off: (ev: string, cb: (p: any) => void) => {
          listeners.get(ev)?.delete(cb);
        },
      },
    } as any;

    const bytes = new Uint8Array([1, 2, 3]);
    const staged = await stageFilesToVM(state, {
      files: [{ name: "sample.png", bytes }],
      persistToWorkspace: false,
      stagingDir: "/home/user/drops",
    });

    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "vm-stage-files",
        payload: expect.objectContaining({
          persistToWorkspace: false,
          stagingDir: "/home/user/drops",
        }),
      }),
      expect.arrayContaining([expect.any(ArrayBuffer)]),
    );
    expect(staged).toHaveLength(1);
    expect(staged[0]?.guestPath).toBe("/home/user/drops/sample.png");
  });
  describe("requestVMApps", () => {
    function makeEventState(reply: (msg: any) => any | null) {
      const listeners = new Map<string, Set<(p: any) => void>>();
      const postMessage = jest.fn((msg: any) => {
        const payload = reply(msg);
        if (payload) {
          queueMicrotask(() => {
            for (const cb of listeners.get("vm-apps-result") ?? []) {
              cb(payload);
            }
          });
        }
      });
      return {
        postMessage,
        state: {
          agentWorker: { postMessage },
          events: {
            on: (ev: string, cb: (p: any) => void) => {
              if (!listeners.has(ev)) listeners.set(ev, new Set());
              listeners.get(ev)!.add(cb);
            },
            off: (ev: string, cb: (p: any) => void) => {
              listeners.get(ev)?.delete(cb);
            },
          },
        } as any,
        listeners,
      };
    }

    it("posts a request and resolves with the worker result", async () => {
      const { state, postMessage, listeners } = makeEventState((msg) => ({
        requestId: msg.payload.requestId,
        ok: true,
        result: [{ id: "golf.desktop" }],
      }));
      const result = await requestVMApps(state, { action: "list" });
      expect(result).toEqual([{ id: "golf.desktop" }]);
      expect(postMessage).toHaveBeenCalledWith({
        type: "vm-apps-request",
        payload: expect.objectContaining({ action: "list" }),
      });
      expect(listeners.get("vm-apps-result")?.size).toBe(0);
    });

    it("rejects with the worker error and on timeout", async () => {
      const failing = makeEventState((msg) => ({
        requestId: msg.payload.requestId,
        ok: false,
        error: "boom",
      }));
      await expect(
        requestVMApps(failing.state, { action: "launch", id: "x" }),
      ).rejects.toThrow("boom");

      const silent = makeEventState(() => null);
      await expect(
        requestVMApps(silent.state, { action: "list", timeoutMs: 5 }),
      ).rejects.toThrow(/timed out/);
    });

    it("throws when no worker exists", async () => {
      await expect(
        requestVMApps({ events: undefined } as any, { action: "list" }),
      ).rejects.toThrow(/not available/);
    });
  });
});
