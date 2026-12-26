import { describe, expect, it, jest } from "@jest/globals";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { emitArdManifest } from "./emit-ard-manifest.js";

describe("emitArdManifest", () => {
  it("emits .well-known/ard.json from site config", async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "sc-ard-emit-"));
    try {
      const log = jest.fn();
      const result = await emitArdManifest(
        {
          site: { title: "My Site", description: "My description." },
          branding: { siteUrl: "https://example.org" },
        },
        tempDir,
        { logger: log },
      );

      expect(result.emitted).toBe(true);
      const written = JSON.parse(
        await readFile(path.join(tempDir, ".well-known", "ard.json"), "utf8"),
      );
      expect(written.specVersion).toBe("1.0");
      expect(written.entries[0].identifier).toBe(
        "urn:air:example.org:mcp:shadow-claw",
      );
      expect(written.entries[0].url).toBe(
        "https://example.org/.well-known/mcp.json",
      );
      expect(written.entries[0].displayName).toBe("My Site MCP Server");
      expect(written.entries[0].description).toBe("My description.");
      expect(log).toHaveBeenCalledWith(
        expect.stringContaining("Emitted .well-known/ard.json"),
      );
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("skips emission when ard is false or singleFile is true", async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "sc-ard-skip-"));
    try {
      const disabled = await emitArdManifest({ ard: false }, tempDir);
      expect(disabled.emitted).toBe(false);
      expect(disabled.disabled).toBe(true);

      const single = await emitArdManifest({}, tempDir, { singleFile: true });
      expect(single.emitted).toBe(false);

      await expect(
        stat(path.join(tempDir, ".well-known", "ard.json")),
      ).rejects.toThrow();
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("preserves a valid custom ard.json file and regenerates invalid ones", async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "sc-ard-custom-"));
    try {
      const customPath = path.join(tempDir, "custom-ard.json");
      const customManifest = {
        specVersion: "1.0",
        entries: [
          {
            identifier: "urn:air:custom.example:mcp:portal",
            displayName: "Custom Portal",
            type: "application/mcp-server-card+json",
            url: "https://custom.example/.well-known/mcp.json",
          },
        ],
      };
      await writeFile(customPath, JSON.stringify(customManifest), "utf8");

      const preserved = await emitArdManifest({}, tempDir, {
        preserveExistingCustomArdPath: customPath,
        logger: jest.fn(),
      });
      expect(preserved.emitted).toBe(false);
      expect(preserved.existingCustom).toBe(true);
      const onDisk = JSON.parse(
        await readFile(path.join(tempDir, ".well-known", "ard.json"), "utf8"),
      );
      expect(onDisk).toEqual(customManifest);

      // Invalid custom file falls back to generated manifest
      await writeFile(customPath, JSON.stringify({ servers: [] }), "utf8");
      const regenerated = await emitArdManifest(
        { branding: { siteUrl: "https://fallback.example" } },
        tempDir,
        {
          preserveExistingCustomArdPath: customPath,
          logger: jest.fn(),
        },
      );
      expect(regenerated.emitted).toBe(true);
      const fallbackDisk = JSON.parse(
        await readFile(path.join(tempDir, ".well-known", "ard.json"), "utf8"),
      );
      expect(fallbackDisk.entries[0].identifier).toBe(
        "urn:air:fallback.example:mcp:shadow-claw",
      );
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});
