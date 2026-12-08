import { jest } from "@jest/globals";
import { A2UI_BASIC_CATALOG_ID } from "../../../ui/a2ui/types.js";

jest.unstable_mockModule("../../utils/post.js", () => ({
  post: jest.fn(),
}));

const { post } = await import("../../utils/post.js");
const { setHeadlessMode, setHeadlessA2UISink } =
  await import("../../../config/headless.js");
const { executeRenderComponent } = await import("./render-component.js");

describe("executeRenderComponent (A2UI v1.0)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    setHeadlessMode(false);
    setHeadlessA2UISink(null);
  });

  it("returns error when surfaceId is missing or not a string", () => {
    const res1 = executeRenderComponent({ action: "createSurface" }, "g1");
    expect(res1).toBe("Error: render_component requires a surfaceId string.");

    const res2 = executeRenderComponent(
      { action: "createSurface", surfaceId: 123 },
      "g1",
    );
    expect(res2).toBe("Error: render_component requires a surfaceId string.");
  });

  it("returns error on unknown action", () => {
    const res = executeRenderComponent(
      { surfaceId: "s1", action: "invalidAction" },
      "g1",
    );
    expect(res).toContain("Error: Unknown render_component action");
  });

  describe("createSurface", () => {
    it("allows empty/metadata-only createSurface or requires root when components provided", () => {
      const noRoot = executeRenderComponent(
        {
          surfaceId: "s1",
          action: "createSurface",
          components: [
            { id: "lbl", component: "Text", text: "Click" },
            {
              id: "btn",
              component: "Button",
              child: "lbl",
              action: { event: { name: "go" } },
            },
          ],
        },
        "g1",
      );
      expect(noRoot).toContain('requires a component with id "root"');
    });

    it("normalizes LLM bindings/mixins at boundary and posts canonical v1.0 createSurface", () => {
      const res = executeRenderComponent(
        {
          surfaceId: "s1",
          action: "createSurface",
          components: [
            {
              id: "root",
              component: "Column",
              properties: { children: ["title", "btn"] },
            },
            {
              id: "title",
              component: "Text",
              variant: "h2",
              text: { path: "/heading" },
            },
            {
              id: "btn_lbl",
              component: "Text",
              text: "Click",
            },
            {
              id: "btn",
              component: "Button",
              child: "btn_lbl",
              action: { id: "submit" },
            },
          ],
          dataModel: { heading: "Welcome", count: 0 },
          sendDataModel: true,
        },
        "group-123",
      );

      expect(res).toBe('A2UI surface "s1" rendered (action: createSurface).');
      expect(post).toHaveBeenCalledWith({
        type: "render-component",
        payload: {
          groupId: "group-123",
          envelope: {
            version: "1.0",
            createSurface: {
              surfaceId: "s1",
              catalogId: A2UI_BASIC_CATALOG_ID,
              sendDataModel: true,
              components: [
                { id: "root", component: "Column", children: ["title", "btn"] },
                {
                  id: "title",
                  component: "Text",
                  text: {
                    "@call": "formatString",
                    args: { value: "## ${/heading}" },
                  },
                },
                { id: "btn_lbl", component: "Text", text: "Click" },
                {
                  id: "btn",
                  component: "Button",
                  child: "btn_lbl",
                  action: { event: { name: "submit" } },
                },
              ],
              dataModel: { heading: "Welcome", count: 0 },
            },
          },
        },
      });
    });

    it("returns VALIDATION_FAILED without posting when schema validation fails (e.g., invalid UAX #31 id)", () => {
      const res = executeRenderComponent(
        {
          surfaceId: "s1",
          action: "createSurface",
          components: [
            { id: "root", component: "Column", children: ["bad-id"] },
            { id: "bad-id", component: "Text", text: "Nope" },
          ],
        },
        "g1",
      );
      expect(res).toContain("VALIDATION_FAILED");
      expect(res).toContain("/createSurface/components/1/id");
      expect(post).not.toHaveBeenCalled();
    });
  });

  describe("updateComponents", () => {
    it("posts canonical v1.0 updateComponents", () => {
      const res = executeRenderComponent(
        {
          surfaceId: "s1",
          action: "updateComponents",
          components: [
            { id: "lbl", component: "Text", text: "Updated" },
            {
              id: "btn",
              component: "Button",
              child: "lbl",
              action: { event: { name: "go" } },
            },
          ],
        },
        "group-123",
      );

      expect(res).toBe(
        'A2UI surface "s1" rendered (action: updateComponents).',
      );
      expect(post).toHaveBeenCalledWith({
        type: "render-component",
        payload: {
          groupId: "group-123",
          envelope: {
            version: "1.0",
            updateComponents: {
              surfaceId: "s1",
              components: [
                { id: "lbl", component: "Text", text: "Updated" },
                {
                  id: "btn",
                  component: "Button",
                  child: "lbl",
                  action: { event: { name: "go" } },
                },
              ],
            },
          },
        },
      });
    });
  });

  describe("updateDataModel", () => {
    it("supports any JSON type (strings, numbers, objects, arrays, and null delete)", () => {
      executeRenderComponent(
        {
          surfaceId: "s1",
          action: "updateDataModel",
          path: "/stats",
          value: { count: 42, tags: ["a", "b"] },
        },
        "group-123",
      );
      expect(post).toHaveBeenCalledWith({
        type: "render-component",
        payload: {
          groupId: "group-123",
          envelope: {
            version: "1.0",
            updateDataModel: {
              surfaceId: "s1",
              path: "/stats",
              value: { count: 42, tags: ["a", "b"] },
            },
          },
        },
      });

      // Omitted value converts to null (v1.0 delete)
      executeRenderComponent(
        {
          surfaceId: "s1",
          action: "updateDataModel",
          path: "/oldKey",
        },
        "group-123",
      );
      expect(post).toHaveBeenLastCalledWith({
        type: "render-component",
        payload: {
          groupId: "group-123",
          envelope: {
            version: "1.0",
            updateDataModel: {
              surfaceId: "s1",
              path: "/oldKey",
              value: null,
            },
          },
        },
      });
    });

    it("converts deprecated patches map into individual canonical v1.0 updateDataModel messages", () => {
      const res = executeRenderComponent(
        {
          surfaceId: "s1",
          action: "updateDataModel",
          patches: {
            "/user/k1": "v1",
            "/user/k2": 2,
          },
        },
        "group-123",
      );
      expect(res).toBe('A2UI surface "s1" rendered (action: updateDataModel).');
      expect(post).toHaveBeenCalledTimes(2);
      expect(post).toHaveBeenNthCalledWith(1, {
        type: "render-component",
        payload: {
          groupId: "group-123",
          envelope: {
            version: "1.0",
            updateDataModel: { surfaceId: "s1", path: "/user/k1", value: "v1" },
          },
        },
      });
      expect(post).toHaveBeenNthCalledWith(2, {
        type: "render-component",
        payload: {
          groupId: "group-123",
          envelope: {
            version: "1.0",
            updateDataModel: { surfaceId: "s1", path: "/user/k2", value: 2 },
          },
        },
      });
    });
  });

  describe("deleteSurface & batched messages", () => {
    it("posts canonical v1.0 deleteSurface", () => {
      const res = executeRenderComponent(
        { surfaceId: "s1", action: "deleteSurface" },
        "group-123",
      );
      expect(res).toBe('A2UI surface "s1" rendered (action: deleteSurface).');
      expect(post).toHaveBeenCalledWith({
        type: "render-component",
        payload: {
          groupId: "group-123",
          envelope: {
            version: "1.0",
            deleteSurface: { surfaceId: "s1" },
          },
        },
      });
    });

    it("validates and posts batched v1.0 messages array", () => {
      const res = executeRenderComponent(
        {
          messages: [
            { version: "1.0", createSurface: { surfaceId: "batch_1" } },
            {
              version: "1.0",
              updateComponents: {
                surfaceId: "batch_1",
                components: [{ id: "root", component: "Text", text: "Hi" }],
              },
            },
          ],
        },
        "g1",
      );
      expect(res).toContain("2 message(s)");
      expect(post).toHaveBeenCalledTimes(2);
    });
  });

  describe("headless A2UI sink routing", () => {
    it("delivers canonical v1.0 messages to the registered headless sink instead of worker post()", () => {
      const sink = jest.fn();
      setHeadlessMode(true);
      setHeadlessA2UISink(sink);

      const res = executeRenderComponent(
        {
          surfaceId: "cli_s1",
          action: "createSurface",
          components: [{ id: "root", component: "Text", text: "Hello CLI" }],
        },
        "server:main",
      );

      expect(res).toContain("cli_s1");
      expect(post).not.toHaveBeenCalled();
      expect(sink).toHaveBeenCalledWith({
        groupId: "server:main",
        messages: [
          expect.objectContaining({
            version: "1.0",
            createSurface: expect.objectContaining({ surfaceId: "cli_s1" }),
          }),
        ],
      });
    });

    it("returns a clear error in headless mode when no renderer sink is attached", () => {
      setHeadlessMode(true);
      setHeadlessA2UISink(null);

      const res = executeRenderComponent(
        {
          surfaceId: "cli_s1",
          action: "createSurface",
        },
        "server:main",
      );

      expect(res).toContain("Error:");
      expect(res).toContain("sink");
      expect(post).not.toHaveBeenCalled();
    });
  });
});
