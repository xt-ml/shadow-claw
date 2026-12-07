import { jest } from "@jest/globals";

const mockIsHeadlessMode = jest.fn(() => false);
const mockExecuteInVM = jest.fn<any>();
const mockGetVMBootModePreference = jest.fn(() => "auto");
const mockIsVMReady = jest.fn(() => true);
const mockWriteGroupFileBytes = jest.fn<any>(async () => {});
const mockPost = jest.fn();

jest.unstable_mockModule("../../../config/headless.js", () => ({
  isHeadlessMode: mockIsHeadlessMode,
}));

jest.unstable_mockModule("../../../shell/vm.js", () => ({
  executeInVM: mockExecuteInVM,
  getVMBootModePreference: mockGetVMBootModePreference,
  isVMReady: mockIsVMReady,
}));

jest.unstable_mockModule("../../../storage/write-group-file-bytes.js", () => ({
  writeGroupFileBytes: mockWriteGroupFileBytes,
}));

jest.unstable_mockModule("../../utils/post.js", () => ({
  post: mockPost,
}));

const {
  buildGuestHttpPreviewCommand,
  executeVmPreviewPort,
  parseGuestHttpPreviewOutput,
} = await import("./vm-preview-port.js");
const { vm_preview_port } = await import("../../../subsystems/tools/vm.js");
const { validateWebMcpOutput } =
  await import("../../../subsystems/mcp/webmcp.js");

describe("vm-preview-port", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockIsHeadlessMode.mockReturnValue(false);
    mockGetVMBootModePreference.mockReturnValue("auto");
    mockIsVMReady.mockReturnValue(true);
  });

  describe("buildGuestHttpPreviewCommand", () => {
    it("builds a loopback curl/wget command with markers and rejects unsafe inputs", () => {
      const cmd = buildGuestHttpPreviewCommand({
        port: 8000,
        path: "/index.html?v=1",
        method: "GET",
        timeoutSec: 10,
      });
      expect(cmd).toContain("http://127.0.0.1:8000/index.html?v=1");
      expect(cmd).toContain("2097152");
      expect(cmd).toContain("__SC_HTTP_HEADERS__");
      expect(cmd).toContain("__SC_HTTP_BODY_B64__");

      expect(() =>
        buildGuestHttpPreviewCommand({ port: 0, path: "/", method: "GET" }),
      ).toThrow();
      expect(() =>
        buildGuestHttpPreviewCommand({ port: 70000, path: "/", method: "GET" }),
      ).toThrow();
      expect(() =>
        buildGuestHttpPreviewCommand({
          port: 8000,
          path: "relative",
          method: "GET",
        }),
      ).toThrow();
      expect(() =>
        buildGuestHttpPreviewCommand({
          port: 8000,
          path: "/$(whoami)",
          method: "GET",
        }),
      ).toThrow();
      expect(() =>
        buildGuestHttpPreviewCommand({
          port: 8000,
          path: "/`id`",
          method: "GET",
        }),
      ).toThrow();
      expect(() =>
        buildGuestHttpPreviewCommand({
          port: 8000,
          path: "/ a",
          method: "GET",
        }),
      ).toThrow();
      expect(() =>
        buildGuestHttpPreviewCommand({
          port: 8000,
          path: "/",
          method: "POST" as any,
        }),
      ).toThrow();
    });
  });

  describe("parseGuestHttpPreviewOutput", () => {
    it("extracts status, content-type, and base64-decoded bytes", () => {
      const b64 = btoa("<h1>Hello</h1>");
      const parsed = parseGuestHttpPreviewOutput(
        `__SC_HTTP_HEADERS__\nHTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\n\r\n__SC_HTTP_BODY_B64__\n${b64}\n`,
      );
      expect(parsed.status).toBe(200);
      expect(parsed.contentType).toBe("text/html");
      expect(new TextDecoder().decode(parsed.bodyBytes)).toBe("<h1>Hello</h1>");

      const empty = parseGuestHttpPreviewOutput("Connection refused");
      expect(empty.status).toBeNull();
      expect(empty.contentType).toBeNull();
      expect(empty.bodyBytes.length).toBe(0);
    });
  });

  describe("executeVmPreviewPort", () => {
    it("fetches HTML from guest port, saves to OPFS, opens in viewer, and validates output_schema", async () => {
      const html = "<!doctype html><html><body>Hi</body></html>";
      mockExecuteInVM.mockResolvedValue(
        `__SC_HTTP_HEADERS__\nHTTP/1.0 200 OK\r\nContent-Type: text/html; charset=utf-8\r\n__SC_HTTP_BODY_B64__\n${btoa(html)}`,
      );

      const raw = await executeVmPreviewPort(
        { id: "db" } as any,
        { port: 8000 },
        "group-1",
      );
      const parsed = JSON.parse(raw);
      validateWebMcpOutput(parsed, {
        name: vm_preview_port.name,
        outputSchema: vm_preview_port.output_schema,
      });
      expect(parsed).toEqual({
        port: 8000,
        path: "/",
        status: 200,
        contentType: "text/html",
        bytes: html.length,
        savedPath: ".previews/port-8000.html",
        openedInViewer: true,
        textPreview: html,
      });
      expect(mockWriteGroupFileBytes).toHaveBeenCalledWith(
        { id: "db" },
        "group-1",
        ".previews/port-8000.html",
        expect.any(Uint8Array),
      );
      expect(mockPost).toHaveBeenCalledWith({
        type: "open-file",
        payload: { groupId: "group-1", path: ".previews/port-8000.html" },
      });
    });

    it("respects custom save_path, open_in_viewer=false, and binary content", async () => {
      const pngBytes = new Uint8Array([137, 80, 78, 71]);
      mockExecuteInVM.mockResolvedValue(
        `__SC_HTTP_HEADERS__\nHTTP/1.1 200 OK\r\nContent-Type: image/png\r\n__SC_HTTP_BODY_B64__\n${btoa(String.fromCharCode(...pngBytes))}`,
      );

      const parsed = JSON.parse(
        await executeVmPreviewPort(
          { id: "db" } as any,
          { port: 3000, path: "/plot.png", open_in_viewer: false },
          "group-1",
        ),
      );
      expect(parsed.savedPath).toBe(".previews/port-3000.png");
      expect(parsed.openedInViewer).toBe(false);
      expect(parsed.textPreview).toBeNull();
      expect(mockPost).not.toHaveBeenCalled();

      const customParsed = JSON.parse(
        await executeVmPreviewPort(
          { id: "db" } as any,
          { port: 3000, save_path: "out/custom.png", open_in_viewer: false },
          "group-1",
        ),
      );
      expect(customParsed.savedPath).toBe("out/custom.png");
    });

    it("degrades gracefully when headless, disabled, not ready, invalid, or unreachable", async () => {
      mockIsHeadlessMode.mockReturnValue(true);
      expect(
        await executeVmPreviewPort({} as any, { port: 8000 }, "g1"),
      ).toContain("Error:");

      mockIsHeadlessMode.mockReturnValue(false);
      mockGetVMBootModePreference.mockReturnValue("disabled");
      expect(
        await executeVmPreviewPort({} as any, { port: 8000 }, "g1"),
      ).toContain("Error:");

      mockGetVMBootModePreference.mockReturnValue("auto");
      mockIsVMReady.mockReturnValue(false);
      expect(
        await executeVmPreviewPort({} as any, { port: 8000 }, "g1"),
      ).toContain("Error:");

      mockIsVMReady.mockReturnValue(true);
      expect(
        await executeVmPreviewPort({} as any, { port: 99999 }, "g1"),
      ).toContain("Error:");

      mockExecuteInVM.mockResolvedValue("wget: can't connect to 127.0.0.1");
      expect(
        await executeVmPreviewPort({} as any, { port: 8000 }, "g1"),
      ).toContain("Error:");
    });
  });
});
