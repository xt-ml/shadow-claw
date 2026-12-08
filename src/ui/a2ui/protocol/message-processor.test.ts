import { beforeAll, describe, expect, it } from "@jest/globals";
import { registerBasicFunctions } from "../registries/basic-functions.js";
import { globalFunctionRegistry } from "../registries/function-registry.js";
import { A2UI_BASIC_CATALOG_ID } from "./types.js";
import { A2UIMessageProcessor } from "./message-processor.js";

beforeAll(() => {
  registerBasicFunctions();
});

describe("A2UIMessageProcessor (DOM-free v1.0 core)", () => {
  it("creates, updates, and deletes surfaces with v1.0 messages", () => {
    const processor = new A2UIMessageProcessor();

    const r1 = processor.processMessages([
      {
        version: "1.0",
        createSurface: {
          surfaceId: "flight_search",
          catalogId: A2UI_BASIC_CATALOG_ID,
          sendDataModel: true,
          components: [
            { id: "root", component: "Column", children: ["t1"] },
            { id: "t1", component: "Text", text: { "@path": "/status" } },
          ],
          dataModel: { status: "Loading", secret: "keep" },
        },
      },
      {
        version: "1.0",
        updateDataModel: {
          surfaceId: "flight_search",
          path: "/status",
          value: "Ready",
        },
      },
      {
        version: "1.0",
        updateDataModel: {
          surfaceId: "flight_search",
          path: "/secret",
          value: null,
        },
      },
    ]);

    expect(r1.every((r) => r.ok)).toBe(true);
    const surface = processor.getSurface("flight_search")!;
    expect(surface.dataModel).toEqual({ status: "Ready" });
    expect(surface.components["root"]).toBeDefined();
    expect(surface.sendDataModel).toBe(true);

    processor.processMessage({
      version: "1.0",
      deleteSurface: { surfaceId: "flight_search" },
    });
    expect(processor.getSurface("flight_search")).toBeUndefined();
  });

  it("enforces surface uniqueness on canonical v1.0 createSurface and emits INTEGRITY_ERROR", () => {
    const processor = new A2UIMessageProcessor();
    processor.processMessage({
      version: "1.0",
      createSurface: { surfaceId: "s1", catalogId: A2UI_BASIC_CATALOG_ID },
    });

    const dup = processor.processMessage({
      version: "1.0",
      createSurface: { surfaceId: "s1", catalogId: A2UI_BASIC_CATALOG_ID },
    });
    expect(dup.ok).toBe(false);
    expect(dup.error).toEqual({
      version: "1.0",
      error: {
        code: "INTEGRITY_ERROR",
        surfaceId: "s1",
        message: expect.stringContaining("already exists"),
      },
    });
  });

  it("validates UAX #31 component IDs and continues processing valid items in a batch", () => {
    const processor = new A2UIMessageProcessor();
    const results = processor.processMessages([
      {
        version: "1.0",
        createSurface: { surfaceId: "s1", catalogId: A2UI_BASIC_CATALOG_ID },
      },
      {
        version: "1.0",
        updateComponents: {
          surfaceId: "s1",
          components: [
            { id: "bad-id", component: "Text", text: "Invalid" },
            { id: "root", component: "Text", text: "Valid" },
          ],
        },
      },
    ]);

    expect(results[1].ok).toBe(false);
    expect(results[1].error).toEqual({
      version: "1.0",
      error: {
        code: "VALIDATION_FAILED",
        surfaceId: "s1",
        path: "/components/0/id",
        message: expect.stringContaining("UAX #31"),
      },
    });
    expect(processor.getSurface("s1")?.components["root"]).toBeDefined();
    expect(processor.getSurface("s1")?.components["bad-id"]).toBeUndefined();
  });

  it("executes callRendererFunction and rejects rendererOnly or missing-catalog calls", () => {
    globalFunctionRegistry.register({
      name: "rendererOnlyHelper",
      catalogId: A2UI_BASIC_CATALOG_ID,
      allowedCallers: "rendererOnly",
      evaluate: () => "secret",
    });

    const processor = new A2UIMessageProcessor();
    processor.processMessage({
      version: "1.0",
      createSurface: {
        surfaceId: "s1",
        catalogId: A2UI_BASIC_CATALOG_ID,
        dataModel: { user: "Ada" },
      },
    });

    const okRes = processor.processMessage({
      version: "1.0",
      callRendererFunction: {
        surfaceId: "s1",
        functionCallId: "fn_1",
        callFunction: {
          "@call": "formatString",
          args: { value: "Hi ${/user}" },
        },
      },
    });
    expect(okRes.functionResponse).toEqual({
      version: "1.0",
      rendererFunctionResponse: {
        functionCallId: "fn_1",
        value: "Hi Ada",
      },
    });

    const blockedRes = processor.processMessage({
      version: "1.0",
      callRendererFunction: {
        surfaceId: "s1",
        functionCallId: "fn_2",
        callFunction: {
          "@call": "rendererOnlyHelper",
          catalogId: A2UI_BASIC_CATALOG_ID,
          args: {},
        },
      },
    });
    expect(blockedRes.functionResponse).toEqual({
      version: "1.0",
      rendererFunctionResponse: {
        functionCallId: "fn_2",
        error: {
          code: "INVALID_FUNCTION_CALL",
          message: expect.stringContaining("rendererOnly"),
        },
      },
    });

    // No surface default catalogId AND no callFunction.catalogId -> INVALID_FUNCTION_CALL
    processor.processMessage({
      version: "1.0",
      createSurface: { surfaceId: "s_nocat" },
    });
    const noCatRes = processor.processMessage({
      version: "1.0",
      callRendererFunction: {
        surfaceId: "s_nocat",
        functionCallId: "fn_3",
        callFunction: {
          "@call": "formatString",
          args: { value: "Hi" },
        },
      },
    });
    expect(noCatRes.functionResponse).toEqual({
      version: "1.0",
      rendererFunctionResponse: {
        functionCallId: "fn_3",
        error: {
          code: "INVALID_FUNCTION_CALL",
          message: expect.stringContaining("catalogId"),
        },
      },
    });
  });

  it("correlates callAgentFunction and agentFunctionResponse", async () => {
    const processor = new A2UIMessageProcessor();
    processor.processMessage({
      version: "1.0",
      createSurface: { surfaceId: "s1", catalogId: A2UI_BASIC_CATALOG_ID },
    });

    const { message, promise } = processor.createAgentFunctionCall("s1", {
      "@call": "getBaggageAllowance",
      catalogId: "travel:flights",
      args: { flightId: "LH458" },
    });

    const callId = message.callAgentFunction.functionCallId;
    processor.processMessage({
      version: "1.0",
      agentFunctionResponse: {
        functionCallId: callId,
        value: { allowedBags: 2 },
      },
    });

    await expect(promise).resolves.toEqual({ allowedBags: 2 });
  });

  it("builds canonical ActionMessage with resolved context & userMessage and gates a2uiRendererDataModel on sendDataModel", () => {
    const processor = new A2UIMessageProcessor();
    processor.processMessages([
      {
        version: "1.0",
        createSurface: {
          surfaceId: "private_form",
          catalogId: A2UI_BASIC_CATALOG_ID,
          sendDataModel: false,
          dataModel: { flightId: "LH458", price: 680, internal: "hidden" },
        },
      },
      {
        version: "1.0",
        createSurface: {
          surfaceId: "synced_form",
          catalogId: A2UI_BASIC_CATALOG_ID,
          sendDataModel: true,
          dataModel: { passenger: "Ada" },
        },
      },
    ]);

    const privateBuilt = processor.buildActionMessage(
      "private_form",
      "btn_select",
      {
        name: "select_flight",
        userMessage: {
          "@call": "formatString",
          args: { value: "Selected ${/flightId}" },
        },
        context: {
          flightId: { "@path": "/flightId" },
          price: { "@path": "/price" },
        },
      },
    );

    expect(privateBuilt.actionMessage).toMatchObject({
      version: "1.0",
      action: {
        name: "select_flight",
        surfaceId: "private_form",
        sourceComponentId: "btn_select",
        userMessage: "Selected LH458",
        context: { flightId: "LH458", price: 680 },
      },
    });
    expect(privateBuilt.rendererDataModel).toBeUndefined();

    const syncedBuilt = processor.buildActionMessage(
      "synced_form",
      "btn_save",
      { name: "save" },
    );
    expect(syncedBuilt.rendererDataModel).toEqual({
      version: "1.0",
      surfaces: {
        synced_form: { passenger: "Ada" },
      },
    });
  });

  it("updates nested array dataModel items via relative pointers in collection scope", () => {
    const processor = new A2UIMessageProcessor();
    processor.processMessage({
      version: "1.0",
      createSurface: {
        surfaceId: "list_s",
        catalogId: A2UI_BASIC_CATALOG_ID,
        dataModel: { users: [{ name: "Alice" }, { name: "Bob" }] },
      },
    });

    processor.updateDataModelLocal("list_s", "name", "Bobby", {
      arrayPath: "/users",
      index: 1,
      itemValue: { name: "Bob" },
    });

    expect(processor.getSurface("list_s")?.dataModel).toEqual({
      users: [{ name: "Alice" }, { name: "Bobby" }],
    });
  });
});
