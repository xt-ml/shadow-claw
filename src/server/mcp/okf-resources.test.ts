import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  OKF_MIME_TYPE,
  OKF_URI_SCHEME,
  createOkfResourceProvider,
  formatOkfResourceUri,
  parseOkfResourceUri,
} from "./okf-resources.js";

describe("OKF MCP resource provider", () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await mkdtemp(path.join(os.tmpdir(), "sc-okf-mcp-"));
  });

  afterEach(async () => {
    await rm(tmpDir, { recursive: true, force: true });
  });

  describe("URI formatting and parsing", () => {
    it("formats and parses okf:// URIs including spaces and reserved files", () => {
      expect(OKF_URI_SCHEME).toBe("okf://");
      expect(OKF_MIME_TYPE).toBe("text/markdown");

      const uri = formatOkfResourceUri("default", "metrics/gross margin");
      expect(uri).toBe("okf://default/metrics/gross%20margin");
      expect(parseOkfResourceUri(uri)).toEqual({
        bundleId: "default",
        targetId: "metrics/gross margin",
      });

      expect(formatOkfResourceUri("default", "index.md")).toBe(
        "okf://default/index.md",
      );
      expect(parseOkfResourceUri("okf://default/index.md")).toEqual({
        bundleId: "default",
        targetId: "index.md",
      });
      expect(parseOkfResourceUri("okf://default/log.md")).toEqual({
        bundleId: "default",
        targetId: "log.md",
      });
    });

    it("rejects non-okf URIs, empty segments, null bytes, and path traversal", () => {
      const invalidUris = [
        "",
        "file:///etc/passwd",
        "https://example.com/okf/overview",
        "a2ui://dashboard",
        "okf://",
        "okf://default",
        "okf://default/",
        "okf:///overview",
        "okf://default//overview",
        "okf://default/overview/",
        "okf://default/../secret",
        "okf://default/%2e%2e/secret",
        "okf://../default/overview",
        "okf://default/./overview",
        "okf://default/sub\\secret",
        "okf://default/bad%00id",
        "okf://default/bad\0id",
      ];
      for (const uri of invalidUris) {
        expect(parseOkfResourceUri(uri)).toBeNull();
      }
    });
  });

  describe("default .agents/knowledge bundle", () => {
    it("lists index.md, log.md, and concepts in sorted order and reads live markdown from disk", async () => {
      const knowledgeDir = path.join(tmpDir, ".agents", "knowledge");
      const metricsDir = path.join(knowledgeDir, "metrics");
      const hiddenDir = path.join(knowledgeDir, ".hidden");
      await mkdir(metricsDir, { recursive: true });
      await mkdir(hiddenDir, { recursive: true });

      const indexMd =
        '---\nokf_version: "0.3"\ntitle: Acme KB\ndescription: Domain docs\n---\n# Acme KB\n';
      const logMd = "# Log\n\n## 2026-12-27\n- Created\n";
      const overviewMd =
        "---\ntype: concept\ntitle: Overview\ndescription: High-level summary.\n---\n# Overview\n";
      const mauMd =
        '---\ntype: Metric\ntitle: Monthly Active Users\ndescription: Distinct active users.\nstatus: stable\nstale_after: "2020-01-01T00:00:00Z"\n---\n# MAU\n';

      await writeFile(path.join(knowledgeDir, "index.md"), indexMd, "utf8");
      await writeFile(path.join(knowledgeDir, "log.md"), logMd, "utf8");
      await writeFile(
        path.join(knowledgeDir, "README.md"),
        "# README\nNo frontmatter.\n",
        "utf8",
      );
      await writeFile(
        path.join(knowledgeDir, "overview.md"),
        overviewMd,
        "utf8",
      );
      await writeFile(path.join(metricsDir, "mau.md"), mauMd, "utf8");
      await writeFile(
        path.join(hiddenDir, "secret.md"),
        "---\ntype: concept\ntitle: Secret\n---\nHidden\n",
        "utf8",
      );

      const provider = createOkfResourceProvider(tmpDir, {
        nowMs: () => Date.parse("2026-12-27T18:00:00Z"),
      });

      const list = await provider.listResources();
      expect(list.map((r) => r.uri)).toEqual([
        "okf://default/index.md",
        "okf://default/log.md",
        "okf://default/metrics/mau",
        "okf://default/overview",
      ]);
      expect(list.every((r) => r.mimeType === "text/markdown")).toBe(true);

      const indexDesc = list.find((r) => r.uri === "okf://default/index.md")!;
      expect(indexDesc._meta?.["org.okf/bundle"]).toMatchObject({
        id: "default",
        okfVersion: "0.3",
      });

      const mauDesc = list.find((r) => r.uri === "okf://default/metrics/mau")!;
      expect(mauDesc.description).toContain("[Metric, stable, STALE]");
      expect(mauDesc.description).toContain("Distinct active users.");
      expect(mauDesc._meta?.["org.okf/concept"]).toMatchObject({
        id: "metrics/mau",
        bundleId: "default",
        type: "Metric",
        status: "stable",
        isStale: true,
      });

      expect(await provider.readResource("okf://default/index.md")).toEqual({
        uri: "okf://default/index.md",
        mimeType: "text/markdown",
        text: indexMd,
      });
      expect(await provider.readResource("okf://default/log.md")).toEqual({
        uri: "okf://default/log.md",
        mimeType: "text/markdown",
        text: logMd,
      });
      expect(await provider.readResource("okf://default/metrics/mau")).toEqual({
        uri: "okf://default/metrics/mau",
        mimeType: "text/markdown",
        text: mauMd,
      });

      // Live reads reflect disk updates without stale caching
      const updatedMau = mauMd + "\nUpdated line.\n";
      await writeFile(path.join(metricsDir, "mau.md"), updatedMau, "utf8");
      expect(
        (await provider.readResource("okf://default/metrics/mau"))?.text,
      ).toBe(updatedMau);
    });
  });

  describe("strictly opt-in workspace root bundle", () => {
    it("ignores root markdown files unless root index.md declares okf_version", async () => {
      await writeFile(
        path.join(tmpDir, "index.md"),
        "# Normal Site Home\n",
        "utf8",
      );
      await writeFile(
        path.join(tmpDir, "note.md"),
        "---\ntype: concept\ntitle: Note\n---\n# Note\n",
        "utf8",
      );

      const provider = createOkfResourceProvider(tmpDir);
      expect(await provider.listResources()).toEqual([]);
    });

    it("exposes okf://workspace/* when root index.md declares okf_version without double-indexing .agents/", async () => {
      const knowledgeDir = path.join(tmpDir, ".agents", "knowledge");
      await mkdir(knowledgeDir, { recursive: true });
      await writeFile(
        path.join(knowledgeDir, "local.md"),
        "---\ntype: concept\ntitle: Local\n---\n# Local\n",
        "utf8",
      );
      await writeFile(
        path.join(tmpDir, "index.md"),
        '---\nokf_version: "0.3"\ntitle: Root Hub\n---\n# Root Hub\n',
        "utf8",
      );
      await writeFile(
        path.join(tmpDir, "guide.md"),
        "---\ntype: guide\ntitle: Guide\n---\n# Guide\n",
        "utf8",
      );

      const provider = createOkfResourceProvider(tmpDir);
      const list = await provider.listResources();
      expect(list.map((r) => r.uri)).toEqual([
        "okf://default/local",
        "okf://workspace/guide",
        "okf://workspace/index.md",
      ]);
    });
  });

  describe("error and boundary resilience", () => {
    it("returns empty/null for missing workspace, unknown URIs, and traversal attempts", async () => {
      const missingProvider = createOkfResourceProvider(
        path.join(tmpDir, "does-not-exist"),
      );
      expect(await missingProvider.listResources()).toEqual([]);
      expect(
        await missingProvider.readResource("okf://default/overview"),
      ).toBeNull();

      const knowledgeDir = path.join(tmpDir, ".agents", "knowledge");
      await mkdir(knowledgeDir, { recursive: true });
      await writeFile(
        path.join(knowledgeDir, "overview.md"),
        "---\ntype: concept\ntitle: Overview\n---\n# Overview\n",
        "utf8",
      );

      const provider = createOkfResourceProvider(tmpDir);
      expect(
        await provider.readResource("okf://default/nonexistent"),
      ).toBeNull();
      expect(await provider.readResource("okf://other/overview")).toBeNull();
      expect(await provider.readResource("okf://default/../secret")).toBeNull();
      expect(
        await provider.readResource("okf://default/%2e%2e/secret"),
      ).toBeNull();
    });
  });
});
