import { describe, it, expect, beforeEach, afterEach } from "@jest/globals";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

/**
 * TDD tests for the browser-only tool gate in executeTool.ts.
 *
 * In headless mode, tools that require a browser surface (DOM, canvas,
 * custom elements, Web Share) must return a clear error string rather than
 * silently failing or throwing.
 */
describe("executeTool browser-only tool gate in headless mode", () => {
  let tmpDir: string;
  let db: any;

  const BROWSER_ONLY_TOOLS = [
    "ask_user",
    "attach_file_to_chat",
    "clear_chat",
    "create_room",
    "invite_to_room",
    "leave_room",
    "list_components",
    "list_room_members",
    "open_file",
    "render_component",
    "send_file",
    "show_toast",
    "send_notification",
    "spawn_subagent",
  ];

  beforeEach(async () => {
    tmpDir = await mkdtemp(path.join(tmpdir(), "sc-exectool-test-"));
    const { setHeadlessMode } = await import("../../config/headless.js");
    setHeadlessMode(true);

    const { openSqliteDatabase, closeSqliteDatabase } =
      await import("../../db/sqlite/open-sqlite-database.js");
    closeSqliteDatabase();
    db = openSqliteDatabase(path.join(tmpDir, "test.db"));

    const { setStorageRootFromPath } =
      await import("../../storage/node-fs-handle.js");
    setStorageRootFromPath(tmpDir);
    await import("../tools/bash/native-bash-executor.js");
  });

  afterEach(async () => {
    const { setHeadlessMode } = await import("../../config/headless.js");
    setHeadlessMode(false);
    const { closeSqliteDatabase } =
      await import("../../db/sqlite/open-sqlite-database.js");
    closeSqliteDatabase();
    const { invalidateStorageRoot } = await import("../../storage/storage.js");
    invalidateStorageRoot();
    await rm(tmpDir, { recursive: true, force: true });
  });

  for (const toolName of BROWSER_ONLY_TOOLS) {
    it(`returns headless-unavailable error for browser-only tool: ${toolName}`, async () => {
      const { executeTool } =
        await import("../../worker/utils/execute-tool.js");
      const result = await executeTool(db, toolName, {}, "br:main");
      expect(typeof result).toBe("string");
      expect(result as string).toMatch(/headless/i);
      expect(result as string).toMatch(/browser/i);
    });
  }
});

describe("executeTool headless-safe tools work with SQLite + NodeFs", () => {
  let tmpDir: string;
  let db: any;

  beforeEach(async () => {
    tmpDir = await mkdtemp(path.join(tmpdir(), "sc-exectool-safe-test-"));
    const { setHeadlessMode } = await import("../../config/headless.js");
    setHeadlessMode(true);

    const { openSqliteDatabase, closeSqliteDatabase } =
      await import("../../db/sqlite/open-sqlite-database.js");
    closeSqliteDatabase();
    db = openSqliteDatabase(path.join(tmpDir, "test.db"));

    const { setStorageRootFromPath } =
      await import("../../storage/node-fs-handle.js");
    setStorageRootFromPath(tmpDir);
    await import("../tools/bash/native-bash-executor.js");
  });

  afterEach(async () => {
    const { setHeadlessMode } = await import("../../config/headless.js");
    setHeadlessMode(false);
    const { closeSqliteDatabase } =
      await import("../../db/sqlite/open-sqlite-database.js");
    closeSqliteDatabase();
    const { invalidateStorageRoot } = await import("../../storage/storage.js");
    invalidateStorageRoot();
    await rm(tmpDir, { recursive: true, force: true });
  });

  it("get_current_time returns a timestamp string", async () => {
    const { executeTool } = await import("../../worker/utils/execute-tool.js");
    const result = await executeTool(db, "get_current_time", {}, "br:main");
    expect(typeof result).toBe("string");
    // Should contain a year
    expect(result as string).toMatch(/202\d/);
  });

  it("blocks browser-only X11 tools cleanly in headless mode", async () => {
    const { executeTool } = await import("../../worker/utils/execute-tool.js");
    const listRes = await executeTool(db, "x11_list_windows", {}, "br:main");
    expect(listRes).toContain("headless CLI mode");
    const shotRes = await executeTool(db, "x11_screenshot", {}, "br:main");
    expect(shotRes).toContain("headless CLI mode");
    const interactRes = await executeTool(
      db,
      "x11_interact",
      { action: "close" },
      "br:main",
    );
    expect(interactRes).toContain("headless CLI mode");
    const waitRes = await executeTool(db, "x11_wait_for_window", {}, "br:main");
    expect(waitRes).toContain("headless CLI mode");
    const termReadRes = await executeTool(db, "terminal_read", {}, "br:main");
    expect(termReadRes).toContain("headless CLI mode");
    const termSendRes = await executeTool(
      db,
      "terminal_send",
      { data: "ls\n" },
      "br:main",
    );
    expect(termSendRes).toContain("headless CLI mode");
    const previewRes = await executeTool(
      db,
      "vm_preview_port",
      { port: 8000 },
      "br:main",
    );
    expect(previewRes).toContain("headless CLI mode");
  });

  it("list_tasks returns empty task list when no tasks saved", async () => {
    const { executeTool } = await import("../../worker/utils/execute-tool.js");
    const result = await executeTool(db, "list_tasks", {}, "br:main");
    expect(typeof result).toBe("string");
    expect(result as string).toMatch(/no tasks/i);
  });

  it("write_file + read_file round-trip through NodeFs", async () => {
    const { executeTool } = await import("../../worker/utils/execute-tool.js");
    await executeTool(
      db,
      "write_file",
      { path: "hello.txt", content: "hi there" },
      "br:main",
    );
    const result = await executeTool(
      db,
      "read_file",
      { path: "hello.txt" },
      "br:main",
    );
    expect(result as string).toContain("hi there");
  });

  it("list_files returns files written via write_file", async () => {
    const { executeTool } = await import("../../worker/utils/execute-tool.js");
    await executeTool(
      db,
      "write_file",
      { path: "a.txt", content: "aaa" },
      "br:main",
    );
    await executeTool(
      db,
      "write_file",
      { path: "b.txt", content: "bbb" },
      "br:main",
    );
    const result = await executeTool(
      db,
      "list_files",
      { path: "." },
      "br:main",
    );
    expect(result as string).toContain("a.txt");
    expect(result as string).toContain("b.txt");
  });

  describe("Built-in AI tools in headless mode", () => {
    it("executes rewrite_text with active provider or returns error if key missing", async () => {
      const { executeTool } = await import("./execute-tool.js");

      // Without API key for external provider, returns a clean error string instead of hanging
      const res = await executeTool(
        db,
        "rewrite_text",
        { text: "hello world", tone: "more-casual" },
        "server:main",
        {
          invokeContext: {
            provider: "openrouter",
            model: "openrouter/free",
            apiKey: "",
          } as any,
        },
      );
      expect(typeof res).toBe("string");
      expect(res).toMatch(/Error rewriting text:.*requires an API key/i);
    });

    it("executes rewrite_text successfully when provider responds", async () => {
      const { executeTool } = await import("./execute-tool.js");
      const { setNativeAiTaskHandler } =
        await import("../tools/builtin-ai/builtin-ai.js");

      setNativeAiTaskHandler(async (_taskType, input) => {
        return `Rewritten: ${input.text} (${input.tone})`;
      });

      const res = await executeTool(
        db,
        "rewrite_text",
        { text: "how are you doing", tone: "happier" },
        "server:main",
      );

      expect(res).toBe("Rewritten: how are you doing (happier)");
      setNativeAiTaskHandler(null);
    });

    it("executes write_text and forwards tone, format, length options", async () => {
      const { executeTool } = await import("./execute-tool.js");
      const { setNativeAiTaskHandler } =
        await import("../tools/builtin-ai/builtin-ai.js");

      let receivedInput: any;
      setNativeAiTaskHandler(async (_taskType, input) => {
        receivedInput = input;
        return `Written: ${input.prompt}`;
      });

      const res = await executeTool(
        db,
        "write_text",
        {
          prompt: "Draft an email",
          tone: "formal",
          format: "plain-text",
          length: "short",
        },
        "server:main",
      );

      expect(res).toBe("Written: Draft an email");
      expect(receivedInput).toEqual(
        expect.objectContaining({
          prompt: "Draft an email",
          tone: "formal",
          format: "plain-text",
          length: "short",
        }),
      );
      setNativeAiTaskHandler(null);
    });

    it("executes summarize_text and forwards overridePrompt option", async () => {
      const { executeTool } = await import("./execute-tool.js");
      const { setNativeAiTaskHandler } =
        await import("../tools/builtin-ai/builtin-ai.js");

      let receivedInput: any;
      setNativeAiTaskHandler(async (_taskType, input) => {
        receivedInput = input;
        return `Summary of: ${input.text}`;
      });

      const res = await executeTool(
        db,
        "summarize_text",
        {
          text: "Article text here",
          overridePrompt: "Custom summarizer prompt",
        },
        "server:main",
      );

      expect(res).toBe("Summary of: Article text here");
      expect(receivedInput).toEqual(
        expect.objectContaining({
          text: "Article text here",
          overridePrompt: "Custom summarizer prompt",
        }),
      );
      setNativeAiTaskHandler(null);
    });
  });
});
