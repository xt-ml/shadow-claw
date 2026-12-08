import { describe, expect, it } from "@jest/globals";
import {
  validateAgentCapabilities,
  validateAgentToRendererMessage,
  validateAgentToRendererMessageList,
  validateRendererCapabilities,
  validateRendererDataModel,
  validateRendererToAgentMessage,
  validateRendererToAgentMessageList,
} from "./validate-a2ui-message.js";
import { A2UI_BASIC_CATALOG_ID } from "../types.js";

describe("validate-a2ui-message (A2UI v1.0 JSON Schemas)", () => {
  describe("agent_to_renderer", () => {
    it("accepts minimal v1.0 createSurface", () => {
      const msg = {
        version: "1.0",
        createSurface: {
          surfaceId: "flight_search",
          catalogId: A2UI_BASIC_CATALOG_ID,
          sendDataModel: false,
        },
      };
      const res = validateAgentToRendererMessage(msg);
      expect(res.valid).toBe(true);
      expect(res.errors).toEqual([]);
    });

    it("accepts single-message v1.0 createSurface with inline components and dataModel", () => {
      const msg = {
        version: "1.0",
        createSurface: {
          surfaceId: "flight_search",
          catalogId: A2UI_BASIC_CATALOG_ID,
          sendDataModel: true,
          components: [
            {
              id: "root",
              component: "Column",
              children: ["title", "flight_card"],
            },
            {
              id: "title",
              component: "Text",
              text: "## Available Flights",
              variant: "body",
            },
            {
              id: "flight_card",
              component: "Card",
              child: "flight_info",
            },
            {
              id: "flight_info",
              component: "Text",
              text: { "@path": "/flights/0/summary" },
            },
          ],
          dataModel: {
            flights: [{ summary: "LH458 · BER -> SFO · $680", price: 680 }],
          },
        },
      };
      const res = validateAgentToRendererMessage(msg);
      expect(res.valid).toBe(true);
    });

    it("accepts updateComponents with @path, @call, @accessibility, @checks, @metadata, userMessage, and functionCall action", () => {
      const msg = {
        version: "1.0",
        updateComponents: {
          surfaceId: "contact_form_1",
          components: [
            {
              id: "root",
              component: "Column",
              children: ["email_input", "submit_btn", "open_docs"],
            },
            {
              id: "email_input",
              component: "TextField",
              label: "Email",
              value: { "@path": "/contact/email" },
              placeholder: "you@example.com",
              "@accessibility": {
                label: "Contact Email",
                description: "Enter your work email",
                live: "polite",
              },
              "@checks": [
                {
                  condition: {
                    "@call": "required",
                    args: { value: { "@path": "/contact/email" } },
                  },
                  message: "Email is required",
                },
                {
                  condition: {
                    "@call": "email",
                    args: { value: { "@path": "/contact/email" } },
                  },
                  message: "Must be a valid email",
                },
              ],
              "@metadata": {
                extensions: { custom_tag: "primary-email" },
              },
            },
            {
              id: "submit_lbl",
              component: "Text",
              text: {
                "@call": "formatString",
                args: { value: "Send to ${/contact/email}" },
              },
            },
            {
              id: "submit_btn",
              component: "Button",
              child: "submit_lbl",
              variant: "primary",
              action: {
                event: {
                  name: "submit_form",
                  userMessage: "Submitted contact form",
                  context: {
                    email: { "@path": "/contact/email" },
                  },
                },
              },
            },
            {
              id: "docs_lbl",
              component: "Text",
              text: "Open Docs",
            },
            {
              id: "open_docs",
              component: "Button",
              child: "docs_lbl",
              action: {
                functionCall: {
                  "@call": "openUrl",
                  args: { url: "https://a2ui.org" },
                },
              },
            },
          ],
        },
      };
      const res = validateAgentToRendererMessage(msg);
      expect(res.valid).toBe(true);
    });

    it("accepts updateDataModel with object value and null delete", () => {
      expect(
        validateAgentToRendererMessage({
          version: "1.0",
          updateDataModel: {
            surfaceId: "s1",
            path: "/selected",
            value: { id: "LH458", count: 2 },
          },
        }).valid,
      ).toBe(true);

      expect(
        validateAgentToRendererMessage({
          version: "1.0",
          updateDataModel: {
            surfaceId: "s1",
            path: "/selected",
            value: null,
          },
        }).valid,
      ).toBe(true);
    });

    it("accepts deleteSurface, callRendererFunction, and agentFunctionResponse", () => {
      expect(
        validateAgentToRendererMessage({
          version: "1.0",
          deleteSurface: { surfaceId: "s1" },
        }).valid,
      ).toBe(true);

      expect(
        validateAgentToRendererMessage({
          version: "1.0",
          callRendererFunction: {
            surfaceId: "s1",
            functionCallId: "call_1",
            callFunction: {
              "@call": "formatDate",
              catalogId: A2UI_BASIC_CATALOG_ID,
              args: { value: "2026-01-15T12:00:00Z", format: "yyyy-MM-dd" },
            },
          },
        }).valid,
      ).toBe(true);

      expect(
        validateAgentToRendererMessage({
          version: "1.0",
          agentFunctionResponse: {
            functionCallId: "call_2",
            value: { allowedBags: 2 },
          },
        }).valid,
      ).toBe(true);
    });

    it("validates a message list", () => {
      const list = [
        { version: "1.0", createSurface: { surfaceId: "s1" } },
        {
          version: "1.0",
          updateComponents: {
            surfaceId: "s1",
            components: [{ id: "root", component: "Text", text: "Hi" }],
          },
        },
      ];
      expect(validateAgentToRendererMessageList(list).valid).toBe(true);
    });

    it("rejects legacy flat { version: 'v1.0', type: 'createSurface' } envelopes", () => {
      const legacy = {
        version: "v1.0",
        type: "createSurface",
        surfaceId: "s1",
        catalogId: A2UI_BASIC_CATALOG_ID,
        components: [{ id: "root", component: "Text", text: "Hi" }],
      };
      const res = validateAgentToRendererMessage(legacy);
      expect(res.valid).toBe(false);
      expect(res.errors.length).toBeGreaterThan(0);
      expect(res.errors[0].code).toBe("VALIDATION_FAILED");
    });

    it("rejects updateDataModel when value is omitted", () => {
      const res = validateAgentToRendererMessage({
        version: "1.0",
        updateDataModel: {
          surfaceId: "s1",
          path: "/x",
        },
      });
      expect(res.valid).toBe(false);
    });

    it("rejects non-UAX #31 component IDs such as hyphenated user-card", () => {
      const res = validateAgentToRendererMessage({
        version: "1.0",
        updateComponents: {
          surfaceId: "s1",
          components: [{ id: "user-card", component: "Text", text: "Bad" }],
        },
      });
      expect(res.valid).toBe(false);
      expect(res.errors.some((e) => e.path.includes("/components/0/id"))).toBe(
        true,
      );
    });
  });

  describe("renderer_to_agent", () => {
    it("accepts canonical action, callAgentFunction, rendererFunctionResponse, and error", () => {
      expect(
        validateRendererToAgentMessage({
          version: "1.0",
          action: {
            name: "select_flight",
            surfaceId: "flight_search",
            sourceComponentId: "btn_lh458",
            timestamp: "2026-11-02T10:15:30.000Z",
            userMessage: "Selected flight LH458",
            context: { flightId: "LH458", price: 680 },
          },
        }).valid,
      ).toBe(true);

      expect(
        validateRendererToAgentMessage({
          version: "1.0",
          callAgentFunction: {
            surfaceId: "s1",
            functionCallId: "fn_1",
            callFunction: {
              "@call": "formatNumber",
              catalogId: A2UI_BASIC_CATALOG_ID,
              args: { value: 42 },
            },
          },
        }).valid,
      ).toBe(true);

      expect(
        validateRendererToAgentMessage({
          version: "1.0",
          rendererFunctionResponse: {
            functionCallId: "call_tz_101",
            value: { timeZone: "UTC" },
          },
        }).valid,
      ).toBe(true);

      expect(
        validateRendererToAgentMessage({
          version: "1.0",
          error: {
            code: "VALIDATION_FAILED",
            surfaceId: "s1",
            path: "/components/0/text",
            message: "Expected string",
          },
        }).valid,
      ).toBe(true);

      expect(
        validateRendererToAgentMessageList([
          {
            version: "1.0",
            error: {
              code: "INVALID_FUNCTION_CALL",
              functionCallId: "c1",
              message: "Unknown function",
            },
          },
        ]).valid,
      ).toBe(true);
    });

    it("rejects error with both surfaceId and functionCallId", () => {
      const res = validateRendererToAgentMessage({
        version: "1.0",
        error: {
          code: "EXPRESSION_ERROR",
          surfaceId: "s1",
          functionCallId: "c1",
          message: "Both ids cannot be set",
        },
      });
      expect(res.valid).toBe(false);
    });
  });

  describe("capabilities and dataModel metadata schemas", () => {
    it("validates renderer capabilities, agent capabilities, and renderer data model", () => {
      expect(
        validateRendererCapabilities({
          "1.0": {
            supportedCatalogIds: [A2UI_BASIC_CATALOG_ID],
          },
        }).valid,
      ).toBe(true);

      expect(
        validateAgentCapabilities({
          "1.0": {
            supportedCatalogIds: [A2UI_BASIC_CATALOG_ID],
            acceptsInlineCatalogs: false,
          },
        }).valid,
      ).toBe(true);

      expect(
        validateRendererDataModel({
          version: "1.0",
          surfaces: {
            flight_search: { selectedFlight: "LH458" },
          },
        }).valid,
      ).toBe(true);
    });
  });
});
