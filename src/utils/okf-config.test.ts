import { describe, expect, it } from "@jest/globals";
import { isOkfSiteEnabled, normalizeOkfSiteConfig } from "./okf-config.js";

describe("okf-config", () => {
  it("handles isOkfSiteEnabled states (strictly opt-in)", () => {
    expect(isOkfSiteEnabled(undefined)).toBe(false);
    expect(isOkfSiteEnabled(false)).toBe(false);
    expect(isOkfSiteEnabled({ enabled: false })).toBe(false);
    expect(isOkfSiteEnabled(true)).toBe(true);
    expect(isOkfSiteEnabled({})).toBe(true);
    expect(isOkfSiteEnabled({ enabled: true })).toBe(true);
  });

  it("normalizes default enabled config with .agents/knowledge bundle", () => {
    expect(normalizeOkfSiteConfig(undefined)).toEqual({
      enabled: false,
      bundles: [],
      publish: false,
      seedWorkspace: false,
      ardEntry: false,
    });

    expect(normalizeOkfSiteConfig(true)).toEqual({
      enabled: true,
      bundles: [{ id: "default", path: ".agents/knowledge" }],
      publish: true,
      seedWorkspace: true,
      ardEntry: true,
    });
  });

  it("sanitizes custom bundles, deduplicates IDs, rejects traversal, and honors flags", () => {
    const normalized = normalizeOkfSiteConfig({
      enabled: true,
      publish: false,
      seedWorkspace: false,
      ardEntry: false,
      bundles: [
        { path: "./knowledge/" },
        { id: "knowledge", path: "other/knowledge" },
        { id: "evil", path: "../outside" },
        { id: "docs", path: "pages/main/docs" },
        { id: "bad-slash", path: "a/../../b" },
      ],
    });

    expect(normalized).toEqual({
      enabled: true,
      publish: false,
      seedWorkspace: false,
      ardEntry: false,
      bundles: [
        { id: "knowledge", path: "knowledge" },
        { id: "docs", path: "pages/main/docs" },
      ],
    });
  });
});
