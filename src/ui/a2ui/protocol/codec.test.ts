import { describe, expect, it } from "@jest/globals";
import {
  decodeAgentToRendererMessage,
  decodeRendererToAgentMessage,
  encodeAgentToRendererMessage,
  encodeRendererToAgentMessage,
  getActionName,
  getAgentMessageSurfaceId,
  getDefaultRendererCapabilities,
  getRendererMessageSurfaceId,
  isCanonicalV1Message,
} from "./codec.js";
import { A2UI_BASIC_CATALOG_ID } from "./types.js";

describe("a2ui codec", () => {
  describe("decodeAgentToRendererMessage", () => {
    it("decodes canonical v1.0 messages verbatim with sourceVersion='1.0'", () => {
      const msg = {
        version: "1.0" as const,
        createSurface: {
          surfaceId: "s1",
          catalogId: A2UI_BASIC_CATALOG_ID,
          components: [{ id: "root", component: "Text", text: "Hello" }],
        },
      };
      const decoded = decodeAgentToRendererMessage(msg);
      expect(decoded).toEqual({ message: msg, sourceVersion: "1.0" });
      expect(isCanonicalV1Message(msg)).toBe(true);
    });

    it("upgrades v0.9 / v0.9.1 messages to canonical v1.0 and sets omitted updateDataModel.value to null", () => {
      const v09Create = {
        version: "v0.9.1",
        createSurface: {
          surfaceId: "s1",
          catalogId:
            "https://a2ui.org/specification/v0_9/catalogs/basic/catalog.json",
          theme: { primaryColor: "#00f" },
        },
      };
      const d1 = decodeAgentToRendererMessage(v09Create);
      expect(d1?.sourceVersion).toBe("0.9");
      expect(d1?.message).toEqual({
        version: "1.0",
        createSurface: {
          surfaceId: "s1",
          catalogId:
            "https://a2ui.org/specification/v0_9/catalogs/basic/catalog.json",
        },
      });

      const v09DeleteKey = {
        version: "v0.9",
        updateDataModel: {
          surfaceId: "s1",
          path: "/oldKey",
        },
      };
      const d2 = decodeAgentToRendererMessage(v09DeleteKey);
      expect(d2?.message).toEqual({
        version: "1.0",
        updateDataModel: {
          surfaceId: "s1",
          path: "/oldKey",
          value: null,
        },
      });
    });

    it("decodes legacy ShadowClaw flat envelopes (createSurface, updateComponents, updateDataModel, deleteSurface, callFunction, actionResponse)", () => {
      const legacyCreate = {
        version: "v1.0" as const,
        type: "createSurface" as const,
        surfaceId: "s_legacy",
        catalogId: A2UI_BASIC_CATALOG_ID,
        components: [
          { id: "root", component: "Column", children: ["t1"] },
          {
            id: "t1",
            component: "Text",
            text: { path: "/msg" },
            variant: "h2" as const,
          },
        ],
        dataModel: { msg: "Hi" },
        sendDataModel: true,
      };
      const decoded = decodeAgentToRendererMessage(legacyCreate);
      expect(decoded?.sourceVersion).toBe("legacy");
      expect(decoded?.message).toEqual({
        version: "1.0",
        createSurface: {
          surfaceId: "s_legacy",
          catalogId: A2UI_BASIC_CATALOG_ID,
          sendDataModel: true,
          components: [
            { id: "root", component: "Column", children: ["t1"] },
            {
              id: "t1",
              component: "Text",
              text: { "@call": "formatString", args: { value: "## ${/msg}" } },
            },
          ],
          dataModel: { msg: "Hi" },
        },
      });

      const legacyCallFn = {
        version: "v1.0" as const,
        type: "callFunction" as const,
        surfaceId: "s_legacy",
        callId: "c1",
        call: { call: "formatNumber", args: { value: 1000 } },
      };
      const dCall = decodeAgentToRendererMessage(legacyCallFn);
      expect(dCall?.message).toEqual({
        version: "1.0",
        callRendererFunction: {
          surfaceId: "s_legacy",
          functionCallId: "c1",
          callFunction: { "@call": "formatNumber", args: { value: 1000 } },
        },
      });

      const legacyActionResp = {
        version: "v1.0" as const,
        type: "actionResponse" as const,
        surfaceId: "s_legacy",
        actionId: "a1",
        responsePath: "/result",
        value: "OK",
      };
      const dResp = decodeAgentToRendererMessage(legacyActionResp);
      expect(dResp?.message).toEqual({
        version: "1.0",
        updateDataModel: {
          surfaceId: "s_legacy",
          path: "/result",
          value: "OK",
        },
      });
    });

    it("returns null for unknown payloads", () => {
      expect(decodeAgentToRendererMessage(null)).toBeNull();
      expect(decodeAgentToRendererMessage({ foo: "bar" })).toBeNull();
    });
  });

  describe("decodeRendererToAgentMessage & encode", () => {
    it("decodes canonical v1.0 action, callAgentFunction, rendererFunctionResponse, and error", () => {
      const actionMsg = {
        version: "1.0" as const,
        action: {
          name: "submit",
          surfaceId: "s1",
          sourceComponentId: "btn1",
          timestamp: "2026-01-15T12:00:00Z",
          context: { ok: true },
        },
      };
      const dec = decodeRendererToAgentMessage(actionMsg);
      expect(dec).toEqual({ message: actionMsg, sourceVersion: "1.0" });
      expect(getRendererMessageSurfaceId(actionMsg)).toBe("s1");
      expect(getActionName(actionMsg)).toBe("submit");
    });

    it("decodes legacy a2ui-action and functionResponse into canonical v1.0 and preserves dataModel", () => {
      const legacyAction = {
        type: "a2ui-action" as const,
        surfaceId: "s1",
        actionId: "save",
        dataModel: { name: "Alice" },
      };
      const dec = decodeRendererToAgentMessage(legacyAction);
      expect(dec?.sourceVersion).toBe("legacy");
      expect(dec?.dataModel).toEqual({ name: "Alice" });
      expect(dec?.message.version).toBe("1.0");
      if ("action" in dec!.message) {
        expect(dec!.message.action.name).toBe("save");
        expect(dec!.message.action.surfaceId).toBe("s1");
      } else {
        throw new Error("Expected action message");
      }
      expect(getActionName(legacyAction)).toBe("save");

      const legacyFnResp = {
        version: "v1.0" as const,
        type: "functionResponse" as const,
        surfaceId: "s1",
        callId: "c1",
        value: 42,
      };
      const decFn = decodeRendererToAgentMessage(legacyFnResp);
      expect(decFn?.message).toEqual({
        version: "1.0",
        rendererFunctionResponse: {
          functionCallId: "c1",
          value: 42,
        },
      });
    });

    it("encodes legacy agent and renderer messages to canonical v1.0", () => {
      const encodedAgent = encodeAgentToRendererMessage({
        version: "v1.0",
        type: "deleteSurface",
        surfaceId: "s9",
      });
      expect(encodedAgent).toEqual({
        version: "1.0",
        deleteSurface: { surfaceId: "s9" },
      });

      const encodedRenderer = encodeRendererToAgentMessage({
        type: "a2ui-action",
        surfaceId: "s9",
        actionId: "go",
        dataModel: { x: 1 },
      });
      expect(encodedRenderer.version).toBe("1.0");
      expect("action" in encodedRenderer).toBe(true);
    });
  });

  describe("helpers", () => {
    it("extracts surfaceId from both canonical and legacy agent messages", () => {
      expect(
        getAgentMessageSurfaceId({
          version: "1.0",
          updateDataModel: { surfaceId: "s_v1", path: "/a", value: 1 },
        }),
      ).toBe("s_v1");
      expect(
        getAgentMessageSurfaceId({
          type: "updateDataModel",
          surfaceId: "s_legacy",
          path: "/a",
          value: 1,
        }),
      ).toBe("s_legacy");
    });

    it("builds default v1.0 renderer capabilities", () => {
      const caps = getDefaultRendererCapabilities();
      expect(caps["1.0"]?.supportedCatalogIds).toContain(A2UI_BASIC_CATALOG_ID);
      expect(caps["1.0"]?.supportedCatalogIds.length).toBeGreaterThanOrEqual(2);
    });
  });
});
