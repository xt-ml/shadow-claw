import { describe, expect, it } from "@jest/globals";
import {
  extractOkfBadgeData,
  renderOkfBadgesElement,
} from "./render-okf-badges.js";

describe("render-okf-badges", () => {
  const NOW = Date.parse("2026-12-27T18:00:00Z");

  it("returns null for missing or non-OKF frontmatter", () => {
    expect(extractOkfBadgeData(null, NOW)).toBeNull();
    expect(extractOkfBadgeData(undefined, NOW)).toBeNull();
    expect(extractOkfBadgeData({}, NOW)).toBeNull();
    expect(
      extractOkfBadgeData(
        { title: "Normal Post", created: "2026-01-01", slug: "normal-post" },
        NOW,
      ),
    ).toBeNull();
    expect(renderOkfBadgesElement({ title: "Normal Post" }, NOW)).toBeNull();
  });

  it("extracts OKF concept metadata including verified, sources, and staleness", () => {
    const data = extractOkfBadgeData(
      {
        type: "Metric",
        status: "stable",
        verified: [{ by: "human:alice", at: "2026-12-01T00:00:00Z" }],
        sources: [
          { resource: "https://example.com/1" },
          { resource: "https://example.com/2" },
        ],
        stale_after: "2026-12-15T00:00:00Z",
      },
      NOW,
    );

    expect(data).toEqual({
      okfVersion: undefined,
      type: "Metric",
      status: "stable",
      verifiedCount: 1,
      sourcesCount: 2,
      staleAfter: "2026-12-15T00:00:00Z",
      isStale: true,
    });
  });

  it("renders accessible DOM badges safely without innerHTML", () => {
    const el = renderOkfBadgesElement(
      {
        okf_version: "0.3",
        type: "<img src=x onerror=alert(1)>",
        status: "draft",
        verified: [{ by: "ci", at: "2026-12-01T00:00:00Z" }],
        sources: [{ resource: "https://example.com" }],
        stale_after: "2026-01-01T00:00:00Z",
      },
      NOW,
    );

    expect(el).not.toBeNull();
    expect(el!.tagName.toLowerCase()).toBe("aside");
    expect(el!.classList.contains("okf-badges")).toBe(true);
    expect(el!.getAttribute("role")).toBe("note");
    expect(el!.getAttribute("aria-label")).toBe("Knowledge metadata");
    expect(el!.querySelector("img")).toBeNull();
    expect(el!.textContent).toContain("OKF v0.3");
    expect(el!.textContent).toContain("<img src=x onerror=alert(1)>");
    expect(el!.textContent).toContain("draft");
    expect(el!.textContent).toContain("Verified (1)");
    expect(el!.textContent).toContain("Sources (1)");
    expect(el!.querySelector(".okf-badge--stale")?.textContent).toContain(
      "Stale",
    );
  });

  it("renders a fresh indicator when stale_after is in the future", () => {
    const el = renderOkfBadgesElement(
      {
        type: "concept",
        stale_after: "2027-06-01T00:00:00Z",
      },
      NOW,
    );

    expect(el).not.toBeNull();
    expect(el!.querySelector(".okf-badge--stale")).toBeNull();
    expect(el!.textContent).toContain("Fresh until 2027-06-01");
  });
});
