import { TOOL_DEFINITIONS } from "./tools.js";

describe("TOOL_DEFINITIONS", () => {
  it("contains named tools with JSON schema", () => {
    expect(Array.isArray(TOOL_DEFINITIONS)).toBe(true);

    expect(TOOL_DEFINITIONS.length).toBeGreaterThan(5);
    for (const def of TOOL_DEFINITIONS) {
      expect(typeof def.name).toBe("string");
      expect(typeof def.description).toBe("string");
      expect(def.input_schema).toBeDefined();
    }
  });

  it("includes core tools", () => {
    const names = new Set(TOOL_DEFINITIONS.map((d) => d.name));

    expect(names.has("bash")).toBe(true);

    expect(names.has("read_file")).toBe(true);

    expect(names.has("open_file")).toBe(true);

    expect(names.has("attach_file_to_chat")).toBe(true);

    expect(names.has("write_file")).toBe(true);

    expect(names.has("patch_file")).toBe(true);

    expect(names.has("manage_email")).toBe(true);

    expect(names.has("email_read_messages")).toBe(true);

    expect(names.has("email_send_message")).toBe(true);

    const manageIntegration: any = TOOL_DEFINITIONS.find(
      (d) => d.name === "manage_email",
    );

    expect(manageIntegration.input_schema.properties.action.enum).toEqual(
      expect.arrayContaining([
        "read_messages",
        "send_message",
        "mark_as_read",
        "mark_as_unread",
        "delete_messages",
        "download_attachments",
      ]),
    );
  });

  it("read_file accepts both path (string) and paths (array)", () => {
    const readFile: any = TOOL_DEFINITIONS.find((d) => d.name === "read_file");

    expect(readFile).toBeDefined();

    expect(readFile!.input_schema.properties.path).toBeDefined();

    expect(readFile!.input_schema.properties.paths).toBeDefined();

    expect(readFile!.input_schema.properties.paths.type).toBe("array");

    expect(readFile!.input_schema.properties.paths.items.type).toBe("string");
  });

  it("patch_file requires path, old_string, and new_string", () => {
    const patchFile: any = TOOL_DEFINITIONS.find(
      (d) => d.name === "patch_file",
    );

    expect(patchFile).toBeDefined();

    expect(patchFile!.input_schema.required).toEqual(
      expect.arrayContaining(["path", "old_string", "new_string"]),
    );

    expect(patchFile!.input_schema.properties.path).toBeDefined();

    expect(patchFile!.input_schema.properties.old_string).toBeDefined();

    expect(patchFile!.input_schema.properties.new_string).toBeDefined();
  });

  it("send_notification requires body", () => {
    const tool: any = TOOL_DEFINITIONS.find(
      (d) => d.name === "send_notification",
    );

    expect(tool).toBeDefined();

    expect(tool!.input_schema.required).toEqual(["body"]);

    expect(tool!.input_schema.properties.body).toBeDefined();

    expect(tool!.input_schema.properties.title).toBeDefined();

    expect(tool!.input_schema.properties.title.type).toBe("string");

    expect(tool!.input_schema.properties.body.type).toBe("string");
  });

  it("write_text schema supports tone, format, length, outputLanguage, and sharedContext", () => {
    const tool: any = TOOL_DEFINITIONS.find((d) => d.name === "write_text");
    expect(tool).toBeDefined();
    expect(tool.input_schema.properties.prompt).toBeDefined();
    expect(tool.input_schema.properties.tone).toBeDefined();
    expect(tool.input_schema.properties.format).toBeDefined();
    expect(tool.input_schema.properties.length).toBeDefined();
    expect(tool.input_schema.properties.outputLanguage).toBeDefined();
    expect(tool.input_schema.properties.sharedContext).toBeDefined();
  });

  it("rewrite_text schema supports format, outputLanguage, and sharedContext", () => {
    const tool: any = TOOL_DEFINITIONS.find((d) => d.name === "rewrite_text");
    expect(tool).toBeDefined();
    expect(tool.input_schema.properties.text).toBeDefined();
    expect(tool.input_schema.properties.tone).toBeDefined();
    expect(tool.input_schema.properties.format).toBeDefined();
    expect(tool.input_schema.properties.length).toBeDefined();
    expect(tool.input_schema.properties.outputLanguage).toBeDefined();
    expect(tool.input_schema.properties.sharedContext).toBeDefined();
  });

  it("bash description reflects Unkernel (aarch64) default, v86 compatibility, and just-bash fallback", () => {
    const bashTool: any = TOOL_DEFINITIONS.find((d) => d.name === "bash");
    expect(bashTool).toBeDefined();
    expect(bashTool.description).not.toContain("Alpine Linux VM (x86)");
    expect(bashTool.description).toContain("Unkernel");
    expect(bashTool.description).toContain("aarch64");
    expect(bashTool.description).toContain("v86");
    expect(bashTool.description).toContain("JavaScript shell emulator");
    expect(bashTool.description).toContain("read_file/write_file");
  });

  it("includes vm_status with read-only empty input_schema and structured output_schema", () => {
    const tool: any = TOOL_DEFINITIONS.find((d) => d.name === "vm_status");
    expect(tool).toBeDefined();
    expect(tool.input_schema.type).toBe("object");
    expect(tool.output_schema).toBeDefined();
    expect(tool.output_schema.type).toBe("object");
    expect(tool.output_schema.required).toEqual(
      expect.arrayContaining([
        "runtime",
        "arch",
        "distro",
        "bootMode",
        "engine",
        "ready",
        "booting",
        "bootAttempted",
        "busy",
        "workspacePath",
        "allowFullInternetAccess",
        "netMode",
        "diskMode",
        "x11",
        "error",
      ]),
    );
    expect(tool.output_schema.properties.x11.required).toEqual(
      expect.arrayContaining(["enabled", "transport", "display"]),
    );
  });

  it("includes x11_list_windows and x11_screenshot with expected schemas", () => {
    const listTool: any = TOOL_DEFINITIONS.find(
      (d) => d.name === "x11_list_windows",
    );
    expect(listTool).toBeDefined();
    expect(listTool.input_schema.type).toBe("object");
    expect(listTool.output_schema).toBeDefined();
    expect(listTool.output_schema.required).toEqual(["windows"]);

    const shotTool: any = TOOL_DEFINITIONS.find(
      (d) => d.name === "x11_screenshot",
    );
    expect(shotTool).toBeDefined();
    expect(shotTool.input_schema.properties.window_id).toBeDefined();
    expect(shotTool.input_schema.properties.save_path).toBeDefined();
    expect(shotTool.input_schema.properties.format).toBeDefined();
    expect(shotTool.input_schema.properties.max_width).toBeDefined();
    expect(shotTool.input_schema.properties.max_height).toBeDefined();

    const interactTool: any = TOOL_DEFINITIONS.find(
      (d) => d.name === "x11_interact",
    );
    expect(interactTool).toBeDefined();
    expect(interactTool.input_schema.required).toEqual(["action"]);
    expect(interactTool.input_schema.properties.action.enum).toEqual([
      "click",
      "double_click",
      "move",
      "scroll",
      "type_text",
      "key_combo",
      "close",
    ]);
    expect(interactTool.output_schema).toBeDefined();

    const waitTool: any = TOOL_DEFINITIONS.find(
      (d) => d.name === "x11_wait_for_window",
    );
    expect(waitTool).toBeDefined();
    expect(waitTool.input_schema.properties.title_contains).toBeDefined();
    expect(waitTool.input_schema.properties.window_id).toBeDefined();
    expect(waitTool.input_schema.properties.timeout_ms).toBeDefined();
    expect(waitTool.output_schema).toBeDefined();
    expect(waitTool.output_schema.required).toEqual([
      "matched",
      "window",
      "windows",
    ]);

    const listApps: any = TOOL_DEFINITIONS.find(
      (d) => d.name === "vm_list_apps",
    );
    expect(listApps).toBeDefined();
    expect(listApps.output_schema.required).toEqual(
      expect.arrayContaining(["apps", "count"]),
    );

    const launchApp: any = TOOL_DEFINITIONS.find(
      (d) => d.name === "vm_launch_app",
    );
    expect(launchApp).toBeDefined();
    expect(launchApp.input_schema.required).toEqual(["id"]);
    expect(launchApp.input_schema.properties.id).toBeDefined();
    expect(launchApp.output_schema.required).toEqual(
      expect.arrayContaining(["ok", "id"]),
    );

    const termRead: any = TOOL_DEFINITIONS.find(
      (d) => d.name === "terminal_read",
    );
    expect(termRead).toBeDefined();
    expect(termRead.input_schema.properties.lines).toBeDefined();
    expect(termRead.input_schema.properties.strip_ansi).toBeDefined();
    expect(termRead.output_schema.required).toEqual(
      expect.arrayContaining([
        "active",
        "output",
        "lines",
        "totalLines",
        "truncated",
      ]),
    );

    const termSend: any = TOOL_DEFINITIONS.find(
      (d) => d.name === "terminal_send",
    );
    expect(termSend).toBeDefined();
    expect(termSend.input_schema.properties.data).toBeDefined();
    expect(termSend.input_schema.properties.keys).toBeDefined();
    expect(termSend.input_schema.properties.press_enter).toBeDefined();
    expect(termSend.output_schema.required).toEqual(
      expect.arrayContaining(["sent", "bytesSent", "active", "output"]),
    );

    const previewTool: any = TOOL_DEFINITIONS.find(
      (d) => d.name === "vm_preview_port",
    );
    expect(previewTool).toBeDefined();
    expect(previewTool.input_schema.required).toEqual(["port"]);
    expect(previewTool.output_schema.required).toEqual(
      expect.arrayContaining([
        "port",
        "path",
        "status",
        "contentType",
        "bytes",
        "savedPath",
        "openedInViewer",
        "textPreview",
      ]),
    );
  });
});
