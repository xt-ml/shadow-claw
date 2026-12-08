import { renderBadge } from "./badge.js";
import type { SurfaceState } from "../../../types.js";

describe("ShadowClaw Catalog — Badge", () => {
  const surface: SurfaceState = {
    surfaceId: "s1",
    components: {},
    dataModel: { statusText: "Verified" },
    rootComponentId: "root",
  };

  it("renders badge text and tone class", () => {
    const el = renderBadge(
      {
        id: "b1",
        component: "Badge",
        label: { "@path": "/statusText" },
        tone: "success",
      },
      surface,
      {},
    );

    expect(el.classList.contains("a2ui__badge")).toBe(true);
    expect(el.classList.contains("a2ui__badge--success")).toBe(true);
    expect(el.textContent).toBe("Verified");
  });
});
