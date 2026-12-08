import { formatA2UIActionPrompt } from "./format-a2ui-action-prompt.js";

import type { A2UIAction } from "../types.js";

function action(overrides: Partial<A2UIAction> = {}): A2UIAction {
  return {
    type: "a2ui-action",
    surfaceId: "surf-1",
    actionId: "increment",
    dataModel: { count: 3 },
    ...overrides,
  };
}
describe("formatA2UIActionPrompt", () => {
  it("prefixes with [A2UI ACTION] so the orchestrator force-triggers", () => {
    expect(formatA2UIActionPrompt(action()).startsWith("[A2UI ACTION]")).toBe(
      true,
    );
  });

  it("includes the surfaceId, actionId, and serialized dataModel", () => {
    const prompt = formatA2UIActionPrompt(action());
    expect(prompt).toContain('surfaceId: "surf-1"');
    expect(prompt).toContain('actionId: "increment"');
    expect(prompt).toContain('"count": 3');
  });

  it("instructs the agent to update the surface via render_component", () => {
    const prompt = formatA2UIActionPrompt(action());
    expect(prompt).toContain("updateDataModel");
    expect(prompt).toContain("render_component");
  });

  it("attributes the action to the firing peer when an alias is provided", () => {
    const prompt = formatA2UIActionPrompt(action(), "Carol");
    expect(prompt).toContain('firedBy: "Carol"');
    expect(prompt).toContain("Carol triggered");
  });

  it("falls back to a generic actor when no alias is provided", () => {
    const prompt = formatA2UIActionPrompt(action());
    expect(prompt).not.toContain("firedBy:");
    expect(prompt).toContain("The user triggered");
  });

  it("tolerates a missing dataModel", () => {
    const prompt = formatA2UIActionPrompt(
      action({ dataModel: undefined as unknown as Record<string, unknown> }),
    );
    expect(prompt).toContain("dataModel:");
    expect(prompt).toContain("{}");
  });

  it("formats canonical v1.0 ActionMessage with userMessage, sourceComponentId, context, and optional rendererDataModel", () => {
    const prompt = formatA2UIActionPrompt(
      {
        version: "1.0",
        action: {
          name: "select_flight",
          surfaceId: "flight_search",
          sourceComponentId: "btn_lh458",
          timestamp: "2026-11-02T10:15:30.000Z",
          userMessage: "Selected flight LH458",
          context: { flightId: "LH458", price: 680 },
        },
      },
      undefined,
      {
        version: "1.0",
        surfaces: { flight_search: { passengers: 2 } },
      },
    );
    expect(prompt).toContain('surfaceId: "flight_search"');
    expect(prompt).toContain('actionId: "select_flight"');
    expect(prompt).toContain('sourceComponentId: "btn_lh458"');
    expect(prompt).toContain('userMessage: "Selected flight LH458"');
    expect(prompt).toContain('"flightId": "LH458"');
    expect(prompt).toContain('"passengers": 2');
  });
});
