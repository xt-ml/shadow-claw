import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import type { OkfBundleRecord, OkfConceptRecord } from "./types.js";

const mockDiscoverOkfBundles = jest.fn() as any;
const mockLoadOkfConcept = jest.fn() as any;

jest.unstable_mockModule("./discover-okf.js", () => ({
  discoverOkfBundles: mockDiscoverOkfBundles,
  loadOkfConcept: mockLoadOkfConcept,
}));

const { executeOkfList, executeOkfRead } =
  await import("./execute-okf-tools.js");

const sampleConcept: OkfConceptRecord = {
  id: "metrics/mau",
  bundleId: "default",
  path: ".agents/knowledge/metrics/mau.md",
  relativePath: "metrics/mau.md",
  type: "Metric",
  title: "Monthly Active Users",
  description: "Distinct active users in the last 30 days.",
  tags: ["growth", "kpi"],
  status: "stable",
  staleAfter: "2026-01-01T00:00:00Z",
  isStale: true,
  frontmatter: {
    type: "Metric",
    title: "Monthly Active Users",
    status: "stable",
    stale_after: "2026-01-01T00:00:00Z",
    generated: { by: "agent:bot", at: "2025-12-01T00:00:00Z" },
    owner: "analytics",
  },
  body: "# Monthly Active Users\n\nCount distinct user IDs.",
  links: [
    {
      raw: "../overview.md",
      targetPath: "overview.md",
      targetConceptId: "overview",
      isExternal: false,
      isTraversal: false,
    },
  ],
};

const sampleBundle: OkfBundleRecord = {
  id: "default",
  rootPath: ".agents/knowledge",
  okfVersion: "0.3",
  hasIndex: true,
  hasLog: false,
  concepts: [sampleConcept],
};

describe("executeOkfList and executeOkfRead", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("returns clear message when no OKF bundles exist", async () => {
    mockDiscoverOkfBundles.mockResolvedValue({ bundles: [], diagnostics: [] });
    const res = await executeOkfList({} as any, {}, "g1");
    expect(res).toContain("No OKF knowledge bundles found");
  });

  it("filters concepts by type, tag, status, query, and stale_only", async () => {
    mockDiscoverOkfBundles.mockResolvedValue({
      bundles: [sampleBundle],
      diagnostics: [],
    });

    const hit = await executeOkfList(
      {} as any,
      {
        type: "metric",
        tag: "KPI",
        status: "stable",
        query: "distinct",
        stale_only: true,
      },
      "g1",
    );
    expect(hit).toContain("[default] metrics/mau");
    expect(hit).toContain("STALE");

    const miss = await executeOkfList({} as any, { tag: "billing" }, "g1");
    expect(miss).toContain("No OKF concepts matched");
  });

  it("reads concepts with staleness warning, custom metadata, and inbound/outbound links", async () => {
    mockLoadOkfConcept.mockResolvedValue({
      concept: sampleConcept,
      bundle: sampleBundle,
      inboundLinks: ["overview"],
      availableConcepts: ["default:metrics/mau"],
    });

    const res = await executeOkfRead({} as any, { id: "metrics/mau" }, "g1");
    expect(res).toContain(
      '<okf_concept id="metrics/mau" bundle="default" type="Metric"',
    );
    expect(res).toContain("WARNING: This concept is stale");
    expect(res).toContain("owner: analytics");
    expect(res).toContain("Outbound Links: overview");
    expect(res).toContain("Inbound Links: overview");
    expect(res).toContain("Count distinct user IDs.");
  });

  it("reads reserved index.md / log.md documents", async () => {
    mockLoadOkfConcept.mockResolvedValue({
      concept: null,
      bundle: sampleBundle,
      reservedFile: { name: "index.md", content: "# Index Content" },
      inboundLinks: [],
      availableConcepts: [],
    });

    const res = await executeOkfRead({} as any, { id: "index.md" }, "g1");
    expect(res).toContain('<okf_document bundle="default" file="index.md">');
    expect(res).toContain("# Index Content");
  });

  it("returns actionable errors on missing id or unknown concept", async () => {
    mockDiscoverOkfBundles.mockResolvedValue({
      bundles: [sampleBundle],
      diagnostics: [],
    });
    const missingId = await executeOkfRead({} as any, {}, "g1");
    expect(missingId).toContain("Error: okf_read requires a concept id.");
    expect(missingId).toContain("default:metrics/mau");

    mockLoadOkfConcept.mockResolvedValue({
      concept: null,
      bundle: sampleBundle,
      inboundLinks: [],
      availableConcepts: ["default:metrics/mau"],
    });
    const notFound = await executeOkfRead({} as any, { id: "nope" }, "g1");
    expect(notFound).toContain('OKF concept "nope" was not found');
    expect(notFound).toContain("default:metrics/mau");
  });
});
