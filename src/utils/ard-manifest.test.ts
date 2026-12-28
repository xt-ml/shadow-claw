import { describe, expect, it } from "@jest/globals";

import {
  buildArdManifest,
  isArdEnabled,
  isValidArdIdentifier,
  isValidArdManifest,
} from "./ard-manifest.js";

describe("ard-manifest", () => {
  it("builds a valid root-domain manifest (e.g. infinitym.ca)", () => {
    const manifest = buildArdManifest({
      origin: "https://infinitym.ca",
      siteTitle: "infinitym.ca",
      siteDescription: "Personal site of Karl Herrick.",
    });

    expect(isValidArdManifest(manifest)).toBe(true);
    expect(manifest.specVersion).toBe("1.0");
    expect(manifest.entries).toHaveLength(1);
    expect(manifest.entries[0]).toEqual({
      identifier: "urn:air:infinitym.ca:mcp:shadow-claw",
      displayName: "infinitym.ca MCP Server",
      type: "application/mcp-server-card+json",
      url: "https://infinitym.ca/.well-known/mcp.json",
      description: "Personal site of Karl Herrick.",
      representativeQueries: [
        "discover MCP tools and capabilities on infinitym.ca",
        "browse pages and documentation on infinitym.ca",
        "inspect the infinitym.ca MCP Server configuration",
      ],
    });
  });

  it("derives slug from GitHub Pages subpath origin", () => {
    const manifest = buildArdManifest({
      origin: "https://xt-ml.github.io/xeyes/",
      siteTitle: "xeyes",
    });

    expect(isValidArdManifest(manifest)).toBe(true);
    expect(manifest.entries[0].identifier).toBe(
      "urn:air:xt-ml.github.io:mcp:xeyes",
    );
    expect(manifest.entries[0].url).toBe(
      "https://xt-ml.github.io/xeyes/.well-known/mcp.json",
    );
  });

  it("builds a valid localhost manifest", () => {
    const manifest = buildArdManifest({
      origin: "http://localhost:8888",
      siteTitle: "ShadowClaw",
    });

    expect(isValidArdManifest(manifest)).toBe(true);
    expect(manifest.entries[0].identifier).toBe(
      "urn:air:localhost:mcp:shadow-claw",
    );
    expect(manifest.entries[0].url).toBe(
      "http://localhost:8888/.well-known/mcp.json",
    );
  });

  it("supports custom config.entries and representativeQueries overrides", () => {
    const customQueries = ["query one", "query two"];
    const overriddenQueries = buildArdManifest({
      origin: "https://example.com",
      config: { representativeQueries: customQueries },
    });
    expect(overriddenQueries.entries[0].representativeQueries).toEqual(
      customQueries,
    );

    const customEntries = [
      {
        identifier: "urn:air:example.com:skills:helper",
        displayName: "Helper Skill",
        type: "application/ai-skill",
        data: { name: "helper" },
      },
    ];
    const overriddenEntries = buildArdManifest({
      origin: "https://example.com",
      config: { specVersion: "1.1", entries: customEntries },
    });
    expect(overriddenEntries).toEqual({
      specVersion: "1.1",
      entries: customEntries,
    });
    expect(isValidArdManifest(overriddenEntries)).toBe(true);
  });

  it("validates ARD identifiers and manifests strictly", () => {
    expect(isValidArdIdentifier("urn:air:infinitym.ca:mcp:shadow-claw")).toBe(
      true,
    );
    expect(isValidArdIdentifier("not-a-urn")).toBe(false);

    expect(isValidArdManifest({})).toBe(false);
    expect(isValidArdManifest({ entries: "nope" })).toBe(false);
    expect(
      isValidArdManifest({
        entries: [
          {
            identifier: "urn:air:example.com:mcp:test",
            displayName: "Both url and data",
            type: "application/mcp-server-card+json",
            url: "https://example.com/.well-known/mcp.json",
            data: {},
          },
        ],
      }),
    ).toBe(false);
    expect(
      isValidArdManifest({
        entries: [
          {
            identifier: "urn:air:example.com:mcp:test",
            displayName: "Neither url nor data",
            type: "application/mcp-server-card+json",
          },
        ],
      }),
    ).toBe(false);
  });

  it("handles isArdEnabled states", () => {
    expect(isArdEnabled(undefined)).toBe(true);
    expect(isArdEnabled(true)).toBe(true);
    expect(isArdEnabled(false)).toBe(false);
    expect(isArdEnabled({ enabled: false })).toBe(false);
    expect(isArdEnabled({ enabled: true })).toBe(true);
  });

  it("appends a valid OKF knowledge bundle entry when okfBundleIndexUrl is provided", () => {
    const manifest = buildArdManifest({
      origin: "https://xt-ml.github.io/shadow-claw/",
      siteTitle: "ShadowClaw",
      okfBundleIndexUrl:
        "https://xt-ml.github.io/shadow-claw/.agents/knowledge/index.md",
    } as any);

    expect(isValidArdManifest(manifest)).toBe(true);
    expect(manifest.entries).toHaveLength(2);
    expect(manifest.entries[1]).toMatchObject({
      identifier: "urn:air:xt-ml.github.io:okf:shadow-claw",
      type: "text/markdown",
      url: "https://xt-ml.github.io/shadow-claw/.agents/knowledge/index.md",
    });

    // Does not append when custom ard.entries overrides defaults
    const custom = buildArdManifest({
      origin: "https://example.com",
      okfBundleIndexUrl: "https://example.com/.agents/knowledge/index.md",
      config: {
        entries: [
          {
            identifier: "urn:air:example.com:mcp:custom",
            displayName: "Custom",
            type: "application/mcp-server-card+json",
            url: "https://example.com/.well-known/mcp.json",
          },
        ],
      },
    } as any);
    expect(custom.entries).toHaveLength(1);
  });
});
