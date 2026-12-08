import { describe, it, expect, beforeEach, afterEach } from "@jest/globals";
import { PassThrough } from "node:stream";
import { A2UITtyRenderer } from "./a2ui-tty-renderer.js";
import { A2UI_BASIC_CATALOG_ID } from "../../ui/a2ui/types.js";

describe("A2UITtyRenderer (zero-dep TTY renderer)", () => {
  const prevNoColor = process.env.NO_COLOR;

  beforeEach(() => {
    delete process.env.NO_COLOR;
  });

  afterEach(() => {
    if (prevNoColor !== undefined) {
      process.env.NO_COLOR = prevNoColor;
    } else {
      delete process.env.NO_COLOR;
    }
  });

  it("renders all 18 Basic catalog components without ANSI escapes when color is disabled", () => {
    const renderer = new A2UITtyRenderer({ color: false, columns: 80 });
    renderer.processMessages([
      {
        version: "1.0",
        createSurface: {
          surfaceId: "all_18",
          catalogId: A2UI_BASIC_CATALOG_ID,
          sendDataModel: true,
        },
      },
      {
        version: "1.0",
        updateDataModel: {
          surfaceId: "all_18",
          value: {
            name: "Alice",
            accepted: true,
            choice: ["opt_a"],
            volume: 60,
            when: "2026-06-01",
            items: [{ label: "First item" }, { label: "Second item" }],
          },
        },
      },
      {
        version: "1.0",
        updateComponents: {
          surfaceId: "all_18",
          components: [
            { id: "root", component: "Column", children: ["card1", "modal1"] },
            { id: "card1", component: "Card", child: "card_col" },
            {
              id: "card_col",
              component: "Column",
              children: [
                {
                  component: "Text",
                  id: "t1",
                  text: "# Welcome",
                  variant: "h1",
                },
                "row1",
                "div1",
                "tabs1",
                "list1",
                "tf1",
                "cb1",
                "cp1",
                "sl1",
                "dt1",
                "btn1",
              ].map((x) => (typeof x === "string" ? x : x.id)),
            },
            { id: "t1", component: "Text", text: "# Welcome", variant: "h1" },
            {
              id: "row1",
              component: "Row",
              children: ["img1", "ico1", "vid1", "aud1"],
            },
            {
              id: "img1",
              component: "Image",
              url: "https://example.com/a.png",
              alt: "Logo",
            },
            { id: "ico1", component: "Icon", name: "check" },
            {
              id: "vid1",
              component: "Video",
              url: "https://example.com/v.mp4",
            },
            {
              id: "aud1",
              component: "AudioPlayer",
              url: "https://example.com/a.mp3",
              description: "Briefing",
            },
            { id: "div1", component: "Divider" },
            {
              id: "tabs1",
              component: "Tabs",
              tabItems: [{ title: "Overview", child: "tab_txt" }],
            },
            { id: "tab_txt", component: "Text", text: "Inside tab" },
            {
              id: "list1",
              component: "List",
              children: { path: "/items", componentId: "item_tpl" },
            },
            {
              id: "item_tpl",
              component: "Text",
              text: { "@path": "label" },
            },
            {
              id: "tf1",
              component: "TextField",
              label: "Your Name",
              value: { "@path": "/name" },
            },
            {
              id: "cb1",
              component: "CheckBox",
              label: "Agree",
              value: { "@path": "/accepted" },
            },
            {
              id: "cp1",
              component: "ChoicePicker",
              label: "Mode",
              options: [
                { label: "Alpha", value: "opt_a" },
                { label: "Beta", value: "opt_b" },
              ],
              value: { "@path": "/choice" },
            },
            {
              id: "sl1",
              component: "Slider",
              label: "Volume",
              min: 0,
              max: 100,
              value: { "@path": "/volume" },
            },
            {
              id: "dt1",
              component: "DateTimeInput",
              label: "Due Date",
              value: { "@path": "/when" },
            },
            {
              id: "btn1",
              component: "Button",
              child: "btn1_lbl",
              action: {
                event: {
                  name: "submit_form",
                  context: { who: { "@path": "/name" } },
                },
              },
            },
            { id: "btn1_lbl", component: "Text", text: "Submit Form" },
            {
              id: "modal1",
              component: "Modal",
              entryPointChild: "modal_trigger",
              contentChild: "modal_body",
            },
            { id: "modal_trigger", component: "Text", text: "Help Modal" },
            { id: "modal_body", component: "Text", text: "Details here" },
          ],
        },
      },
    ]);

    const output = renderer.renderToString("all_18");
    // No ANSI escape sequences when color is false
    expect(output).not.toMatch(/\x1b\[/);
    expect(output).toContain("Welcome");
    expect(output).toContain("Logo");
    expect(output).toContain("check");
    expect(output).toContain("https://example.com/v.mp4");
    expect(output).toContain("Briefing");
    expect(output).toContain("Overview");
    expect(output).toContain("Inside tab");
    expect(output).toContain("First item");
    expect(output).toContain("Second item");
    expect(output).toContain("Your Name: Alice");
    expect(output).toContain("[x] Agree");
    expect(output).toContain("Alpha");
    expect(output).toContain("60");
    expect(output).toContain("2026-06-01");
    expect(output).toContain("Submit Form");
    expect(output).toContain("Help Modal");
  });

  it("respects NO_COLOR env var and supports ANSI color when explicitly enabled", () => {
    process.env.NO_COLOR = "1";
    const plain = new A2UITtyRenderer();
    plain.processMessages([
      {
        version: "1.0",
        createSurface: {
          surfaceId: "s_color",
          components: [
            { id: "root", component: "Text", text: "Header", variant: "h1" },
          ],
        },
      },
    ]);
    expect(plain.renderToString("s_color")).not.toMatch(/\x1b\[/);

    delete process.env.NO_COLOR;
    const styled = new A2UITtyRenderer({ color: true });
    styled.processMessages([
      {
        version: "1.0",
        createSurface: {
          surfaceId: "s_color",
          components: [
            { id: "root", component: "Text", text: "Header", variant: "h1" },
          ],
        },
      },
    ]);
    expect(styled.renderToString("s_color")).toMatch(/\x1b\[/);
  });

  it("supports interactive input updates, numbered Button actions, and emits canonical v1.0 action JSONL", async () => {
    const renderer = new A2UITtyRenderer({ color: false });
    renderer.processMessages([
      {
        version: "1.0",
        createSurface: {
          surfaceId: "form_1",
          sendDataModel: true,
          components: [
            {
              id: "root",
              component: "Column",
              children: ["tf", "btn"],
            },
            {
              id: "tf",
              component: "TextField",
              label: "Title",
              value: { "@path": "/title" },
            },
            {
              id: "btn",
              component: "Button",
              child: "btn_txt",
              action: {
                event: {
                  name: "save_title",
                  context: { title: { "@path": "/title" } },
                },
              },
            },
            { id: "btn_txt", component: "Text", text: "Save" },
          ],
        },
      },
      {
        version: "1.0",
        updateDataModel: { surfaceId: "form_1", value: { title: "Draft" } },
      },
    ]);

    const input = new PassThrough();
    const output = new PassThrough();
    const emitted: unknown[] = [];
    let outText = "";
    output.on("data", (chunk) => {
      outText += chunk.toString();
    });

    const loopPromise = renderer.runInteractiveLoop({
      surfaceId: "form_1",
      input,
      output,
      onAction: (msg) => {
        emitted.push(msg);
      },
    });

    // Control 1 is TextField, Control 2 is Button ("Save")
    input.write("1=Updated Title\n");
    await new Promise((r) => setTimeout(r, 15));
    input.write("2\n");
    await new Promise((r) => setTimeout(r, 15));
    input.write("q\n");
    input.end();

    await loopPromise;

    expect(emitted).toHaveLength(1);
    expect(emitted[0]).toEqual(
      expect.objectContaining({
        version: "1.0",
        action: expect.objectContaining({
          name: "save_title",
          surfaceId: "form_1",
          sourceComponentId: "btn",
          context: { title: "Updated Title" },
        }),
      }),
    );
    expect(outText).toContain("Save");
  });

  it("handles deleteSurface cleanly", () => {
    const renderer = new A2UITtyRenderer({ color: false });
    renderer.processMessages([
      {
        version: "1.0",
        createSurface: {
          surfaceId: "gone",
          components: [{ id: "root", component: "Text", text: "Temp" }],
        },
      },
      { version: "1.0", deleteSurface: { surfaceId: "gone" } },
    ]);
    expect(renderer.renderToString("gone")).toBe("");
  });
});
