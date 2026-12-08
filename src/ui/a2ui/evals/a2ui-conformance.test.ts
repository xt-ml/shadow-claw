/**
 * Deterministic A2UI v1.0 Conformance & Parity Evaluation Suite
 *
 * Evaluates schema validity, codec round-trips, normalizer structural safety,
 * DOM-free A2UIMessageProcessor semantics, <shadow-claw-a2ui> Web Component
 * rendering (including @catalogId mixing & accessibility), and A2UITtyRenderer
 * cross-platform parity on identical canonical v1.0 fixtures.
 */

import { describe, it, expect } from "@jest/globals";
import {
  A2UI_BASIC_CATALOG_ID,
  A2UI_PROTOCOL_VERSION,
  A2UI_SHADOWCLAW_CATALOG_ID,
} from "../types.js";
import { normalizeBindingsInComponents } from "../protocol/binding-normalizer.js";
import {
  decodeAgentToRendererMessage,
  decodeRendererToAgentMessage,
  getDefaultRendererCapabilities,
} from "../protocol/codec.js";
import { A2UIMessageProcessor } from "../protocol/message-processor.js";
import {
  validateAgentToRendererMessage,
  validateRendererToAgentMessage,
} from "../utils/validate-a2ui-message.js";
import { A2UITtyRenderer } from "../../../cli/commands/a2ui-tty-renderer.js";
import "../../../components/shadow-claw-a2ui/shadow-claw-a2ui.js";
import type { ShadowClawA2UI } from "../../../components/shadow-claw-a2ui/shadow-claw-a2ui.js";

describe("A2UI v1.0 Conformance Evals", () => {
  const canonicalFormFixture = [
    {
      version: A2UI_PROTOCOL_VERSION,
      createSurface: {
        surfaceId: "eval_form",
        catalogId: A2UI_BASIC_CATALOG_ID,
        sendDataModel: true,
        components: [
          {
            id: "root",
            component: "Column",
            children: ["heading", "field", "cta"],
          },
          { id: "heading", component: "Text", text: "## Deploy Release" },
          {
            id: "field",
            component: "TextField",
            label: "Environment",
            value: { "@path": "/env" },
            "@accessibility": { label: "Target deployment environment" },
          },
          {
            id: "cta",
            component: "Button",
            child: "cta_lbl",
            action: {
              event: {
                name: "deploy",
                context: { env: { "@path": "/env" } },
              },
            },
          },
          { id: "cta_lbl", component: "Text", text: "Run Deploy" },
        ],
        dataModel: { env: "staging" },
      },
    },
  ];

  it("validates canonical v1.0 agent and renderer messages against vendored schemas", () => {
    for (const msg of canonicalFormFixture) {
      const res = validateAgentToRendererMessage(msg);
      expect(res.valid).toBe(true);
    }

    const bad = validateAgentToRendererMessage({
      version: "1.0",
      createSurface: {},
    });
    expect(bad.valid).toBe(false);

    const actionRes = validateRendererToAgentMessage({
      version: "1.0",
      action: {
        name: "deploy",
        surfaceId: "eval_form",
        sourceComponentId: "cta",
        timestamp: "2026-01-01T00:00:00Z",
        context: { env: "staging" },
      },
    });
    expect(actionRes.valid).toBe(true);
  });

  it("preserves ChildList.path and FunctionCall.catalogId while upgrading legacy bindings", () => {
    const normalized = normalizeBindingsInComponents([
      {
        id: "list1",
        component: "List",
        children: { path: "/items", componentId: "tpl" },
      },
      {
        id: "fn1",
        component: "Text",
        text: {
          call: "formatDate",
          catalogId: "custom",
          args: { value: "2026-01-01" },
        },
      },
    ]);

    expect((normalized[0] as any).children).toEqual({
      path: "/items",
      componentId: "tpl",
    });
    expect((normalized[1] as any).text).toEqual({
      "@call": "formatDate",
      catalogId: "custom",
      args: { value: "2026-01-01" },
    });
  });

  it("decodes v0.9 and legacy envelopes to canonical v1.0 indefinitely and gates sendDataModel", () => {
    const legacy = decodeAgentToRendererMessage({
      type: "createSurface",
      surfaceId: "leg_1",
      components: [{ id: "root", component: "Text", text: { path: "/msg" } }],
    });
    expect(legacy?.sourceVersion).toBe("legacy");
    expect(legacy?.message.version).toBe("1.0");
    expect((legacy?.message as any).createSurface.components[0].text).toEqual({
      "@path": "/msg",
    });

    const rendererEv = decodeRendererToAgentMessage({
      type: "a2ui-action",
      actionId: "click",
      surfaceId: "leg_1",
    });
    expect(rendererEv?.message.version).toBe("1.0");

    const proc = new A2UIMessageProcessor();
    proc.processMessages(canonicalFormFixture);
    expect(
      proc.getRendererDataModel(["eval_form"])?.surfaces.eval_form,
    ).toEqual({
      env: "staging",
    });
  });

  it("achieves cross-platform parity between <shadow-claw-a2ui> Web Component and A2UITtyRenderer", async () => {
    const caps = getDefaultRendererCapabilities();
    expect(caps["1.0"]?.supportedCatalogIds).toEqual(
      expect.arrayContaining([
        A2UI_BASIC_CATALOG_ID,
        A2UI_SHADOWCLAW_CATALOG_ID,
      ]),
    );

    // 1. Browser Web Component
    const el = document.createElement("shadow-claw-a2ui") as ShadowClawA2UI;
    document.body.appendChild(el);
    el.applyMessages(canonicalFormFixture as any);
    await new Promise((r) => setTimeout(r, 0));
    const domText = el.shadowRoot?.textContent || "";
    expect(domText).toContain("Deploy Release");
    expect(domText).toContain("Run Deploy");
    expect(
      el.shadowRoot?.querySelector(
        '[aria-label="Target deployment environment"]',
      ),
    ).not.toBeNull();
    document.body.removeChild(el);

    // 2. Zero-dep CLI TTY Renderer on identical fixture
    const tty = new A2UITtyRenderer({ color: false });
    tty.processMessages(canonicalFormFixture);
    const ttyOut = tty.renderToString("eval_form");
    expect(ttyOut).toContain("Deploy Release");
    expect(ttyOut).toContain("Environment: staging");
    expect(ttyOut).toContain("Run Deploy");
    const built = tty.triggerAction("eval_form", "cta");
    expect(built?.actionMessage?.action).toEqual(
      expect.objectContaining({
        name: "deploy",
        surfaceId: "eval_form",
        sourceComponentId: "cta",
        context: { env: "staging" },
      }),
    );
  });
});
