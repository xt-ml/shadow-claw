import { jest } from "@jest/globals";

const mockRequestX11Action = jest.fn<any>();
const mockIsHeadlessMode = jest.fn(() => false);
const mockGetVMBootModePreference = jest.fn(() => "auto");
const mockGetVMEnginePreference = jest.fn(() => "unkernel");
const mockGetVMX11EnabledPreference = jest.fn(() => true);
const mockIsVMReady = jest.fn(() => true);
const mockWriteGroupFileBytes = jest.fn<any>(async () => {});

jest.unstable_mockModule("./x11-rpc.js", () => ({
  requestX11Action: mockRequestX11Action,
}));

jest.unstable_mockModule("../../../config/headless.js", () => ({
  isHeadlessMode: mockIsHeadlessMode,
}));

jest.unstable_mockModule("../../../shell/vm.js", () => ({
  getVMBootModePreference: mockGetVMBootModePreference,
  getVMEnginePreference: mockGetVMEnginePreference,
  getVMX11EnabledPreference: mockGetVMX11EnabledPreference,
  isVMReady: mockIsVMReady,
}));

jest.unstable_mockModule("../../../storage/write-group-file-bytes.js", () => ({
  writeGroupFileBytes: mockWriteGroupFileBytes,
}));

const {
  executeX11Interact,
  executeX11ListWindows,
  executeX11Screenshot,
  executeX11WaitForWindow,
} = await import("./x11-tools.js");
const { x11_interact, x11_list_windows, x11_wait_for_window } =
  await import("../../../subsystems/tools/vm.js");
const { validateWebMcpOutput } =
  await import("../../../subsystems/mcp/webmcp.js");

describe("x11-tools", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockIsHeadlessMode.mockReturnValue(false);
    mockGetVMBootModePreference.mockReturnValue("auto");
    mockGetVMEnginePreference.mockReturnValue("unkernel");
    mockGetVMX11EnabledPreference.mockReturnValue(true);
    mockIsVMReady.mockReturnValue(true);
  });

  describe("executeX11ListWindows", () => {
    it("returns schema-validated window list from requestX11Action", async () => {
      mockRequestX11Action.mockResolvedValue({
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
      });

      const raw = await executeX11ListWindows();
      const parsed = JSON.parse(raw);
      validateWebMcpOutput(parsed, {
        name: x11_list_windows.name,
        outputSchema: x11_list_windows.output_schema,
      });
      expect(parsed).toEqual({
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
      });
      expect(mockRequestX11Action).toHaveBeenCalledWith("list_windows", {});
    });

    it("gracefully returns empty windows without RPC when WebVM is disabled/not-ready/v86 or X11 disabled", async () => {
      mockGetVMBootModePreference.mockReturnValue("disabled");
      expect(JSON.parse(await executeX11ListWindows())).toEqual({
        windows: [],
      });

      mockGetVMBootModePreference.mockReturnValue("auto");
      mockIsVMReady.mockReturnValue(false);
      expect(JSON.parse(await executeX11ListWindows())).toEqual({
        windows: [],
      });

      mockIsVMReady.mockReturnValue(true);
      mockGetVMEnginePreference.mockReturnValue("v86");
      expect(JSON.parse(await executeX11ListWindows())).toEqual({
        windows: [],
      });

      mockGetVMEnginePreference.mockReturnValue("unkernel");
      mockGetVMX11EnabledPreference.mockReturnValue(false);
      expect(JSON.parse(await executeX11ListWindows())).toEqual({
        windows: [],
      });

      expect(mockRequestX11Action).not.toHaveBeenCalled();
    });

    it("returns empty windows in headless mode and Error string on RPC rejection", async () => {
      mockIsHeadlessMode.mockReturnValue(true);
      expect(JSON.parse(await executeX11ListWindows())).toEqual({
        windows: [],
      });
      expect(mockRequestX11Action).not.toHaveBeenCalled();

      mockIsHeadlessMode.mockReturnValue(false);
      mockRequestX11Action.mockRejectedValue(new Error("RPC failed"));
      const errRes = await executeX11ListWindows();
      expect(errRes).toContain("Error:");
      expect(errRes).toContain("RPC failed");
    });
  });

  describe("executeX11Screenshot", () => {
    it("captures window screenshot and returns multimodal image block", async () => {
      const base64Png = btoa("fake-png-bytes");
      mockRequestX11Action.mockResolvedValue({
        windowId: 101,
        title: "xeyes",
        width: 150,
        height: 100,
        capturedWidth: 150,
        capturedHeight: 100,
        mediaType: "image/png",
        data: base64Png,
      });

      const res = await executeX11Screenshot(
        {} as any,
        { window_id: 101, format: "png", max_width: 800, max_height: 600 },
        "group-1",
      );

      expect(mockRequestX11Action).toHaveBeenCalledWith("screenshot", {
        windowId: 101,
        format: "png",
        maxWidth: 800,
        maxHeight: 600,
      });
      expect(Array.isArray(res)).toBe(true);
      const blocks = res as any[];
      expect(blocks[0].type).toBe("text");
      expect(blocks[0].text).toContain("xeyes");
      expect(blocks[0].text).toContain("101");
      expect(blocks[1]).toEqual({
        type: "image",
        media_type: "image/png",
        data: base64Png,
      });
    });

    it("persists screenshot bytes to OPFS when save_path is provided", async () => {
      const base64Png = btoa("png-payload");
      mockRequestX11Action.mockResolvedValue({
        windowId: 101,
        title: "xeyes",
        width: 150,
        height: 100,
        capturedWidth: 150,
        capturedHeight: 100,
        mediaType: "image/png",
        data: base64Png,
      });

      const res = (await executeX11Screenshot(
        { id: "db" } as any,
        { save_path: "screenshots/xeyes.png" },
        "group-1",
      )) as any[];

      expect(mockWriteGroupFileBytes).toHaveBeenCalledWith(
        { id: "db" },
        "group-1",
        "screenshots/xeyes.png",
        new Uint8Array(Buffer.from("png-payload")),
      );
      expect(res[0].text).toContain("screenshots/xeyes.png");
    });

    it("degrades gracefully in headless/disabled states, invalid params, and RPC errors", async () => {
      mockIsHeadlessMode.mockReturnValue(true);
      expect(await executeX11Screenshot({} as any, {}, "g1")).toContain(
        "Error:",
      );

      mockIsHeadlessMode.mockReturnValue(false);
      mockGetVMX11EnabledPreference.mockReturnValue(false);
      expect(await executeX11Screenshot({} as any, {}, "g1")).toContain(
        "Error:",
      );

      mockGetVMX11EnabledPreference.mockReturnValue(true);
      expect(
        await executeX11Screenshot({} as any, { window_id: -1 }, "g1"),
      ).toContain("Error:");
      expect(
        await executeX11Screenshot({} as any, { format: "gif" }, "g1"),
      ).toContain("Error:");
      expect(
        await executeX11Screenshot({} as any, { max_width: 0 }, "g1"),
      ).toContain("Error:");
      expect(
        await executeX11Screenshot({} as any, { max_height: -5 }, "g1"),
      ).toContain("Error:");

      mockRequestX11Action.mockRejectedValue(
        new Error("No X11 windows are currently open."),
      );
      expect(await executeX11Screenshot({} as any, {}, "g1")).toBe(
        "Error: No X11 windows are currently open.",
      );
    });
  });

  describe("executeX11Interact", () => {
    it("validates parameters, calls requestX11Action('interact'), and validates output_schema", async () => {
      mockRequestX11Action.mockResolvedValue({
        ok: true,
        windowId: 101,
        title: "xeyes",
        action: "click",
        detail: "Clicked left button at (50, 40)",
      });

      const raw = await executeX11Interact({
        action: "click",
        window_id: 101,
        x: 50,
        y: 40,
        button: "left",
      });
      const parsed = JSON.parse(raw);
      validateWebMcpOutput(parsed, {
        name: x11_interact.name,
        outputSchema: x11_interact.output_schema,
      });
      expect(parsed.ok).toBe(true);
      expect(mockRequestX11Action).toHaveBeenCalledWith("interact", {
        action: "click",
        windowId: 101,
        x: 50,
        y: 40,
        button: "left",
      });
    });

    it("rejects invalid inputs and degrades cleanly in headless/disabled states", async () => {
      expect(await executeX11Interact({ action: "bogus" })).toContain("Error:");
      expect(await executeX11Interact({ action: "click", x: 10 })).toContain(
        "Error:",
      );
      expect(
        await executeX11Interact({
          action: "click",
          x: 10,
          y: 20,
          button: "side",
        }),
      ).toContain("Error:");
      expect(
        await executeX11Interact({ action: "scroll", x: 10, y: 20 }),
      ).toContain("Error:");
      expect(
        await executeX11Interact({ action: "type_text", text: "" }),
      ).toContain("Error:");
      expect(
        await executeX11Interact({
          action: "type_text",
          text: "a".repeat(2001),
        }),
      ).toContain("Error:");
      expect(
        await executeX11Interact({ action: "key_combo", keys: "" }),
      ).toContain("Error:");
      expect(
        await executeX11Interact({ action: "close", window_id: 0 }),
      ).toContain("Error:");

      mockIsHeadlessMode.mockReturnValue(true);
      expect(await executeX11Interact({ action: "close" })).toContain("Error:");

      mockIsHeadlessMode.mockReturnValue(false);
      mockGetVMX11EnabledPreference.mockReturnValue(false);
      expect(await executeX11Interact({ action: "close" })).toContain("Error:");
      expect(mockRequestX11Action).not.toHaveBeenCalled();
    });
  });

  describe("executeX11WaitForWindow", () => {
    it("clamps timeout_ms, calls requestX11Action('wait_for_window'), and validates output_schema", async () => {
      mockRequestX11Action.mockResolvedValue({
        matched: true,
        window: {
          windowId: 101,
          title: "xeyes",
          width: 150,
          height: 100,
          mode: "normal",
          active: true,
        },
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
      });

      const raw = await executeX11WaitForWindow({
        title_contains: "xeyes",
        timeout_ms: 50_000,
      });
      const parsed = JSON.parse(raw);
      validateWebMcpOutput(parsed, {
        name: x11_wait_for_window.name,
        outputSchema: x11_wait_for_window.output_schema,
      });
      expect(parsed.matched).toBe(true);
      expect(mockRequestX11Action).toHaveBeenCalledWith(
        "wait_for_window",
        {
          titleContains: "xeyes",
          timeoutMs: 30_000,
        },
        { timeoutMs: 32_000 },
      );
    });

    it("degrades gracefully when headless or X11/WebVM disabled", async () => {
      mockGetVMX11EnabledPreference.mockReturnValue(false);
      const res = JSON.parse(await executeX11WaitForWindow({}));
      expect(res).toEqual({ matched: false, window: null, windows: [] });

      mockGetVMX11EnabledPreference.mockReturnValue(true);
      mockIsHeadlessMode.mockReturnValue(true);
      const headlessRes = JSON.parse(await executeX11WaitForWindow({}));
      expect(headlessRes).toEqual({
        matched: false,
        window: null,
        windows: [],
      });
      expect(mockRequestX11Action).not.toHaveBeenCalled();
    });
  });
});
