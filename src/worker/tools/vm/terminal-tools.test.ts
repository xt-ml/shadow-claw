import { jest } from "@jest/globals";

const mockIsHeadlessMode = jest.fn(() => false);
const mockIsTerminalSessionActive = jest.fn(() => true);
const mockReadTerminalSessionOutput = jest.fn<any>(() => ({
  active: true,
  output: "line 1\nline 2",
  lines: 2,
  totalLines: 2,
  truncated: false,
}));
const mockSendToActiveTerminalSession = jest.fn(() => true);

jest.unstable_mockModule("../../../config/headless.js", () => ({
  isHeadlessMode: mockIsHeadlessMode,
}));

jest.unstable_mockModule("../../../shell/vm.js", () => ({
  isTerminalSessionActive: mockIsTerminalSessionActive,
  readTerminalSessionOutput: mockReadTerminalSessionOutput,
  sendToActiveTerminalSession: mockSendToActiveTerminalSession,
}));

const { encodeTerminalKey, executeTerminalRead, executeTerminalSend } =
  await import("./terminal-tools.js");
const { terminal_read, terminal_send } =
  await import("../../../subsystems/tools/vm.js");
const { validateWebMcpOutput } =
  await import("../../../subsystems/mcp/webmcp.js");

describe("terminal-tools", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockIsHeadlessMode.mockReturnValue(false);
    mockIsTerminalSessionActive.mockReturnValue(true);
    mockReadTerminalSessionOutput.mockReturnValue({
      active: true,
      output: "line 1\nline 2",
      lines: 2,
      totalLines: 2,
      truncated: false,
    });
    mockSendToActiveTerminalSession.mockReturnValue(true);
  });

  describe("encodeTerminalKey", () => {
    it("encodes named terminal keys and Ctrl combinations", () => {
      expect(encodeTerminalKey("enter")).toBe("\r");
      expect(encodeTerminalKey("Return")).toBe("\r");
      expect(encodeTerminalKey("esc")).toBe("\x1b");
      expect(encodeTerminalKey("Escape")).toBe("\x1b");
      expect(encodeTerminalKey("tab")).toBe("\t");
      expect(encodeTerminalKey("backspace")).toBe("\x7f");
      expect(encodeTerminalKey("space")).toBe(" ");
      expect(encodeTerminalKey("up")).toBe("\x1b[A");
      expect(encodeTerminalKey("ArrowUp")).toBe("\x1b[A");
      expect(encodeTerminalKey("down")).toBe("\x1b[B");
      expect(encodeTerminalKey("right")).toBe("\x1b[C");
      expect(encodeTerminalKey("left")).toBe("\x1b[D");
      expect(encodeTerminalKey("ctrl+c")).toBe("\x03");
      expect(encodeTerminalKey("ctrl-c")).toBe("\x03");
      expect(encodeTerminalKey("ctrl+d")).toBe("\x04");
      expect(encodeTerminalKey("ctrl+z")).toBe("\x1a");
      expect(encodeTerminalKey("ctrl+l")).toBe("\x0c");
      expect(encodeTerminalKey("ctrl+o")).toBe("\x0f");
      expect(encodeTerminalKey("ctrl+x")).toBe("\x18");
      expect(encodeTerminalKey("ctrl+a")).toBe("\x01");
      expect(encodeTerminalKey("unknown-key")).toBeNull();
    });
  });

  describe("executeTerminalRead", () => {
    it("clamps lines, forwards strip_ansi, and matches output_schema", async () => {
      const raw = await executeTerminalRead({ lines: 900, strip_ansi: false });
      const parsed = JSON.parse(raw);
      validateWebMcpOutput(parsed, {
        name: terminal_read.name,
        outputSchema: terminal_read.output_schema,
      });
      expect(mockReadTerminalSessionOutput).toHaveBeenCalledWith({
        maxLines: 500,
        stripAnsi: false,
      });
      expect(parsed.output).toBe("line 1\nline 2");
    });

    it("degrades cleanly in headless mode or when terminal is inactive", async () => {
      mockIsHeadlessMode.mockReturnValue(true);
      const headless = JSON.parse(await executeTerminalRead({}));
      expect(headless).toEqual({
        active: false,
        output: "",
        lines: 0,
        totalLines: 0,
        truncated: false,
      });

      mockIsHeadlessMode.mockReturnValue(false);
      mockReadTerminalSessionOutput.mockReturnValue({
        active: false,
        output: "",
        lines: 0,
        totalLines: 0,
        truncated: false,
      });
      const inactive = JSON.parse(await executeTerminalRead({}));
      expect(inactive.active).toBe(false);
    });
  });

  describe("executeTerminalSend", () => {
    it("sends data with press_enter and keys array and validates output_schema", async () => {
      const raw = await executeTerminalSend({
        data: ":wq",
        press_enter: true,
        keys: ["ctrl+c"],
        wait_ms: 0,
      });
      const parsed = JSON.parse(raw);
      validateWebMcpOutput(parsed, {
        name: terminal_send.name,
        outputSchema: terminal_send.output_schema,
      });
      expect(mockSendToActiveTerminalSession).toHaveBeenCalledWith(":wq\r\x03");
      expect(parsed).toEqual({
        sent: true,
        bytesSent: 5,
        active: true,
        output: "line 1\nline 2",
      });
    });

    it("rejects empty, oversized, unknown-key, headless, and inactive terminal requests", async () => {
      expect(await executeTerminalSend({})).toContain("Error:");
      expect(await executeTerminalSend({ data: "a".repeat(4097) })).toContain(
        "Error:",
      );
      expect(
        await executeTerminalSend({ keys: ["ctrl+c", "badkey"] }),
      ).toContain("Error:");

      mockIsHeadlessMode.mockReturnValue(true);
      expect(await executeTerminalSend({ data: "ls\n" })).toContain("Error:");

      mockIsHeadlessMode.mockReturnValue(false);
      mockIsTerminalSessionActive.mockReturnValue(false);
      expect(await executeTerminalSend({ data: "ls\n" })).toContain("Error:");
    });
  });
});
