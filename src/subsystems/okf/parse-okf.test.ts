import { describe, expect, it } from "@jest/globals";
import {
  DEFAULT_OKF_BUNDLE_PATH,
  OKF_SPEC_VERSION,
  appendOkfLogEntry,
  buildOkfConceptMarkdown,
  buildOkfStarterFiles,
  extractMarkdownLinks,
  generateOkfIndexMarkdown,
  hasYamlFrontmatter,
  isConceptStale,
  isHiddenBundleRelativePath,
  isReservedOkfFile,
  isValidRfc3339Timestamp,
  parseOkfBundleIndex,
  parseOkfCommandArgs,
  parseOkfConcept,
  resolveOkfLinkTarget,
  validateOkfBundle,
} from "./parse-okf.js";
import type { OkfBundleRecord } from "./types.js";

describe("parse-okf", () => {
  const NOW = Date.parse("2026-12-27T18:00:00Z");

  it("exports OKF v0.3 constants", () => {
    expect(OKF_SPEC_VERSION).toBe("0.3");
    expect(DEFAULT_OKF_BUNDLE_PATH).toBe(".agents/knowledge");
  });

  it("identifies reserved files and hidden bundle-relative paths", () => {
    expect(isReservedOkfFile("index.md")).toBe(true);
    expect(isReservedOkfFile("sub/INDEX.MD")).toBe(true);
    expect(isReservedOkfFile("log.md")).toBe(true);
    expect(isReservedOkfFile("overview.md")).toBe(false);

    expect(isHiddenBundleRelativePath(".git/config")).toBe(true);
    expect(isHiddenBundleRelativePath("sub/.secret.md")).toBe(true);
    expect(isHiddenBundleRelativePath("concepts/overview.md")).toBe(false);
    expect(isHiddenBundleRelativePath("")).toBe(false);
  });

  it("validates RFC 3339 timestamps with explicit UTC offset and checks staleness", () => {
    expect(isValidRfc3339Timestamp("2026-12-27T18:00:00Z")).toBe(true);
    expect(isValidRfc3339Timestamp("2026-12-27T12:00:00-06:00")).toBe(true);
    expect(isValidRfc3339Timestamp("2026-12-27T18:00:00.123+00:00")).toBe(true);
    expect(isValidRfc3339Timestamp("2026-12-27")).toBe(false);
    expect(isValidRfc3339Timestamp("2026-12-27T18:00:00")).toBe(false);
    expect(isValidRfc3339Timestamp("not-a-timestamp")).toBe(false);

    expect(isConceptStale("2026-12-27T18:00:00Z", NOW)).toBe(true);
    expect(isConceptStale("2026-12-01T00:00:00Z", NOW)).toBe(true);
    expect(isConceptStale("2027-01-01T00:00:00Z", NOW)).toBe(false);
    expect(isConceptStale("invalid", NOW)).toBe(false);
  });

  it("detects YAML frontmatter accurately", () => {
    expect(hasYamlFrontmatter("---\ntype: concept\n---\n# Hi")).toBe(true);
    expect(hasYamlFrontmatter("---\n---\n# Empty")).toBe(true);
    expect(hasYamlFrontmatter("# Just markdown\n\n---\n")).toBe(false);
  });

  it("resolves bundle-relative, root-relative, percent-encoded, external, and traversal links", () => {
    expect(resolveOkfLinkTarget("concepts/a.md", "./b.md")).toEqual({
      raw: "./b.md",
      targetPath: "concepts/b.md",
      targetConceptId: "concepts/b",
      isExternal: false,
      isTraversal: false,
    });

    expect(
      resolveOkfLinkTarget("concepts/deep/a.md", "../other%20doc.md#sec"),
    ).toEqual({
      raw: "../other%20doc.md#sec",
      targetPath: "concepts/other doc.md",
      targetConceptId: "concepts/other doc",
      anchor: "sec",
      isExternal: false,
      isTraversal: false,
    });

    expect(resolveOkfLinkTarget("concepts/a.md", "/overview.md")).toEqual({
      raw: "/overview.md",
      targetPath: "overview.md",
      targetConceptId: "overview",
      isExternal: false,
      isTraversal: false,
    });

    expect(resolveOkfLinkTarget("concepts/a.md", "../../secret.md")).toEqual({
      raw: "../../secret.md",
      targetPath: null,
      targetConceptId: null,
      isExternal: false,
      isTraversal: true,
    });

    expect(resolveOkfLinkTarget("a.md", "https://okf.md/spec")).toMatchObject({
      isExternal: true,
      isTraversal: false,
      targetPath: null,
    });

    expect(resolveOkfLinkTarget("a.md", "#heading")).toMatchObject({
      isExternal: true,
      anchor: "heading",
    });

    expect(resolveOkfLinkTarget("a.md", "index.md")).toMatchObject({
      targetPath: "index.md",
      targetConceptId: null,
    });
  });

  it("extracts Markdown links while ignoring code blocks, inline code, and images", () => {
    const body = [
      "See [Overview](overview.md) and [Guide](./guides/setup.md).",
      "Ignore ![Diagram](assets/diagram.png).",
      "Ignore `[Fake](missing.md)`.",
      "```md",
      "[CodeLink](nope.md)",
      "```",
    ].join("\n");

    const links = extractMarkdownLinks(body, "concepts/arch.md");
    expect(links.map((l) => l.targetPath)).toEqual([
      "concepts/overview.md",
      "concepts/guides/setup.md",
    ]);
  });

  it("parses bundle-root index.md metadata including okf_version", () => {
    const raw = `---
okf_version: "0.3"
title: Demo Bundle
description: Architecture & metrics
license: MIT
---

# Demo Bundle
`;
    const parsed = parseOkfBundleIndex(raw);
    expect(parsed.hasFrontmatter).toBe(true);
    expect(parsed.meta).toEqual({
      okf_version: "0.3",
      title: "Demo Bundle",
      description: "Architecture & metrics",
      license: "MIT",
    });
  });

  it("skips reserved files, frontmatter-less markdown, and SKILL.md without type", () => {
    expect(
      parseOkfConcept("index.md", "---\nokf_version: '0.3'\n---\n# Index"),
    ).toEqual({ concept: null, diagnostics: [] });

    expect(parseOkfConcept("log.md", "# Log\n\n## 2026-12-27")).toEqual({
      concept: null,
      diagnostics: [],
    });

    expect(parseOkfConcept("README.md", "# README\n\nPlain prose.")).toEqual({
      concept: null,
      diagnostics: [],
    });

    expect(
      parseOkfConcept(
        "skills/foo/SKILL.md",
        "---\nname: foo\ndescription: A skill\n---\n# Foo",
      ),
    ).toEqual({ concept: null, diagnostics: [] });
  });

  it("reports missing-type error for non-reserved frontmatter markdown lacking type", () => {
    const res = parseOkfConcept(
      "notes/missing.md",
      "---\ntitle: Missing Type\n---\n# Body",
    );
    expect(res.concept).toBeNull();
    expect(res.diagnostics).toEqual([
      expect.objectContaining({
        severity: "error",
        code: "missing-type",
        path: "notes/missing.md",
      }),
    ]);
  });

  it("parses concepts with unknown type, custom keys, provenance, and timestamps", () => {
    const raw = `---
type: AttestedMetric
title: Monthly Active Users
description: Distinct active users over 30 days.
tags:
  - metrics
  - growth
status: stable
stale_after: "2026-12-01T00:00:00Z"
generated:
  by: agent:shadow-claw
  at: "2026-11-01T12:00:00Z"
verified:
  - by: human:alice
    at: "2026-11-15T09:30:00Z"
sources:
  - resource: https://example.com/metrics
    id: m1
    title: Metrics Spec
    last_modified: "2026-10-01T00:00:00Z"
custom_vendor_key: keep-me
---

# MAU

See [Overview](../overview.md) and [Escape](../../outside.md).
`;
    const { concept, diagnostics } = parseOkfConcept("metrics/mau.md", raw, {
      bundleId: "default",
      rootPath: ".agents/knowledge",
      nowMs: NOW,
    });

    expect(concept).not.toBeNull();
    expect(concept!.id).toBe("metrics/mau");
    expect(concept!.path).toBe(".agents/knowledge/metrics/mau.md");
    expect(concept!.type).toBe("AttestedMetric");
    expect(concept!.title).toBe("Monthly Active Users");
    expect(concept!.tags).toEqual(["metrics", "growth"]);
    expect(concept!.status).toBe("stable");
    expect(concept!.isStale).toBe(true);
    expect(concept!.frontmatter.custom_vendor_key).toBe("keep-me");
    expect(concept!.frontmatter.sources).toHaveLength(1);
    expect(concept!.frontmatter.verified).toHaveLength(1);
    expect(diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          severity: "error",
          code: "path-traversal",
        }),
      ]),
    );
  });

  it("warns on malformed timestamps without rejecting the concept", () => {
    const raw = `---
type: concept
title: Bad TS
stale_after: "2026-12-27"
generated:
  by: bot
  at: "not-a-date"
---
# Bad TS
`;
    const { concept, diagnostics } = parseOkfConcept("bad-ts.md", raw, {
      nowMs: NOW,
    });
    expect(concept).not.toBeNull();
    expect(
      diagnostics.filter((d) => d.code === "invalid-timestamp"),
    ).toHaveLength(2);
  });

  it("validates broken links, missing index, case collisions, and stale concepts", () => {
    const parsedA = parseOkfConcept(
      "concepts/a.md",
      `---
type: concept
title: Concept A
stale_after: "2026-01-01T00:00:00Z"
---
See [B](b.md) and [Missing](missing.md) and [Dir](sub).
`,
      { nowMs: NOW },
    );

    const bundle: OkfBundleRecord = {
      id: "default",
      rootPath: ".agents/knowledge",
      hasIndex: false,
      hasLog: false,
      concepts: [parsedA.concept!],
    };

    const files = new Set([
      "concepts/a.md",
      "concepts/b.md",
      "concepts/B.md",
      "concepts/sub/index.md",
    ]);

    const result = validateOkfBundle(bundle, files, {
      nowMs: NOW,
      extraDiagnostics: parsedA.diagnostics,
    });

    expect(result.valid).toBe(false);
    expect(result.staleConcepts.map((c) => c.id)).toEqual(["concepts/a"]);
    const codes = result.diagnostics.map((d) => d.code);
    expect(codes).toContain("missing-index");
    expect(codes).toContain("case-collision");
    expect(codes).toContain("broken-link");
    expect(codes).toContain("stale-concept");
  });

  it("generates deterministic grouped index.md with percent-encoded spaces", () => {
    const c1 = parseOkfConcept(
      "metrics/gross margin.md",
      "---\ntype: Metric\ntitle: Gross Margin\ndescription: Revenue minus COGS.\n---\n# GM",
      { nowMs: NOW },
    ).concept!;
    const c2 = parseOkfConcept(
      "overview.md",
      "---\ntype: concept\ntitle: Overview\n---\n# Overview",
      { nowMs: NOW },
    ).concept!;

    const bundle: OkfBundleRecord = {
      id: "default",
      rootPath: ".agents/knowledge",
      okfVersion: "0.3",
      title: "Acme Knowledge",
      description: "Curated domain docs",
      license: "Apache-2.0",
      hasIndex: true,
      hasLog: true,
      concepts: [c1, c2],
    };

    const md = generateOkfIndexMarkdown(bundle);
    expect(md).toContain('okf_version: "0.3"');
    expect(md).toContain('title: "Acme Knowledge"');
    expect(md).toContain('license: "Apache-2.0"');
    expect(md).toContain("## concept\n\n- [Overview](overview.md)");
    expect(md).toContain(
      "## Metric\n\n- [Gross Margin](metrics/gross%20margin.md) — Revenue minus COGS.",
    );
  });

  it("builds valid OKF v0.3 concept markdown that round-trips through parseOkfConcept", () => {
    const md = buildOkfConceptMarkdown({
      id: "metrics/mau",
      type: "Metric",
      title: "Monthly Active Users",
      description: "Distinct users active in 30 days.",
      tags: ["growth", "kpi"],
      status: "stable",
      resource: "https://example.com/metrics/mau",
      staleAfter: "2027-06-01T00:00:00Z",
      generatedBy: "tool:okf-add",
      nowIso: "2026-12-27T18:00:00Z",
      body: "Count distinct authenticated user IDs.",
    });

    const parsed = parseOkfConcept("metrics/mau.md", md, { nowMs: NOW });
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.concept).not.toBeNull();
    expect(parsed.concept!.type).toBe("Metric");
    expect(parsed.concept!.title).toBe("Monthly Active Users");
    expect(parsed.concept!.tags).toEqual(["growth", "kpi"]);
    expect(parsed.concept!.status).toBe("stable");
    expect(parsed.concept!.staleAfter).toBe("2027-06-01T00:00:00Z");
    expect(parsed.concept!.frontmatter.resource).toBe(
      "https://example.com/metrics/mau",
    );
    expect(parsed.concept!.body).toContain(
      "Count distinct authenticated user IDs.",
    );
  });

  it("appends log entries newest-first under ISO date headings", () => {
    const created = appendOkfLogEntry(
      null,
      "Initialized bundle.",
      "2026-12-20",
    );
    expect(created).toContain("# Knowledge Bundle Log");
    expect(created).toContain("## 2026-12-20\n\n- Initialized bundle.");

    const sameDay = appendOkfLogEntry(
      created,
      "Added concept overview.",
      "2026-12-20",
    );
    expect(sameDay).toContain(
      "## 2026-12-20\n\n- Added concept overview.\n- Initialized bundle.",
    );

    const newerDay = appendOkfLogEntry(
      sameDay,
      "Added metric mau.",
      "2026-12-27",
    );
    expect(newerDay.indexOf("## 2026-12-27")).toBeLessThan(
      newerDay.indexOf("## 2026-12-20"),
    );
  });

  it("builds valid starter files that pass validateOkfBundle with zero diagnostics", () => {
    const files = buildOkfStarterFiles({
      title: "Demo KB",
      description: "Curated notes",
      nowIso: "2026-12-27T18:00:00Z",
    });
    expect(files.map((f) => f.name)).toEqual([
      "overview.md",
      "log.md",
      "index.md",
    ]);
    const overview = files.find((f) => f.name === "overview.md")!;
    const index = files.find((f) => f.name === "index.md")!;
    const parsedOverview = parseOkfConcept("overview.md", overview.content, {
      nowMs: NOW,
    });
    const parsedIndex = parseOkfBundleIndex(index.content);
    const validation = validateOkfBundle(
      {
        id: "default",
        rootPath: ".agents/knowledge",
        okfVersion: parsedIndex.meta.okf_version,
        title: parsedIndex.meta.title,
        hasIndex: true,
        hasLog: true,
        concepts: [parsedOverview.concept!],
      },
      new Set(["overview.md", "log.md", "index.md"]),
      { nowMs: NOW, extraDiagnostics: parsedOverview.diagnostics },
    );
    expect(validation.valid).toBe(true);
    expect(validation.diagnostics).toEqual([]);
  });

  it("parses CLI-like, multiline, and JSON /okf command arguments", () => {
    expect(parseOkfCommandArgs("")).toEqual({ action: "help", args: {} });
    expect(parseOkfCommandArgs("help")).toEqual({ action: "help", args: {} });

    expect(
      parseOkfCommandArgs(
        'init --title "My KB" --description "Domain docs" --force',
      ),
    ).toEqual({
      action: "init",
      args: { title: "My KB", description: "Domain docs", force: true },
    });

    expect(
      parseOkfCommandArgs("list --type Metric --tag growth --stale --limit 10"),
    ).toEqual({
      action: "list",
      args: { type: "Metric", tag: "growth", stale_only: true, limit: 10 },
    });

    expect(parseOkfCommandArgs("list active users")).toEqual({
      action: "list",
      args: { query: "active users" },
    });

    expect(parseOkfCommandArgs("read metrics/mau --bundle default")).toEqual({
      action: "read",
      args: { id: "metrics/mau", bundle: "default" },
    });

    expect(
      parseOkfCommandArgs(
        'add metrics/mau --type Metric --title "MAU" --tags growth,kpi --status stable --body "Count distinct users."',
      ),
    ).toEqual({
      action: "add",
      args: {
        id: "metrics/mau",
        type: "Metric",
        title: "MAU",
        tags: ["growth", "kpi"],
        status: "stable",
        body: "Count distinct users.",
      },
    });

    expect(
      parseOkfCommandArgs(
        'add concepts/auth --type concept --title "Auth"\nFirst paragraph.\nSecond line.',
      ),
    ).toEqual({
      action: "add",
      args: {
        id: "concepts/auth",
        type: "concept",
        title: "Auth",
        body: "First paragraph.\nSecond line.",
      },
    });

    expect(
      parseOkfCommandArgs(
        '{"action":"add","id":"foo","type":"concept","body":"Hi"}',
      ),
    ).toEqual({
      action: "add",
      args: { id: "foo", type: "concept", body: "Hi" },
    });

    expect(parseOkfCommandArgs("validate --strict")).toEqual({
      action: "validate",
      args: { strict: true },
    });
    expect(parseOkfCommandArgs('index --title "Updated"')).toEqual({
      action: "index",
      args: { title: "Updated" },
    });
  });
});
