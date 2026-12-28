import { getPublishCopyPlan } from "./get-publish-copy-plan.js";

describe("getPublishCopyPlan", () => {
  it("returns publish copy plan entries for docs and core metadata", () => {
    const plan = getPublishCopyPlan();

    const readmeEntry = plan.find(
      (entry) => entry.dest === "dist/public/README.md",
    );
    expect(readmeEntry).toBeTruthy();
    expect(readmeEntry!.sources).toContain("README.MD");
    expect(
      plan.find((entry) => entry.dest === "dist/public/README.MD"),
    ).toBeUndefined();

    const agentsEntry = plan.find(
      (entry) => entry.dest === "dist/public/AGENTS.md",
    );
    expect(agentsEntry).toBeTruthy();
    expect(agentsEntry!.sources).toContain("AGENTS.MD");
    expect(
      plan.find((entry) => entry.dest === "dist/public/AGENTS.MD"),
    ).toBeUndefined();
    expect(plan.find((entry) => entry.dest === "dist/public/docs")).toEqual(
      expect.objectContaining({
        opts: { recursive: true },
      }),
    );
    expect(
      plan.find((entry) => entry.dest === "dist/public/robots.txt"),
    ).toBeTruthy();
    expect(
      plan.find((entry) => entry.dest === "dist/public/manifest.json"),
    ).toBeTruthy();
    expect(
      plan.find((entry) => entry.dest === "dist/public/favicon.svg"),
    ).toBeTruthy();
    expect(
      plan.find((entry) => entry.dest === "dist/public/favicon.ico"),
    ).toBeTruthy();
    const appleEntry = plan.find(
      (entry) => entry.dest === "dist/public/apple-touch-icon.png",
    );
    expect(appleEntry).toBeTruthy();
    expect(appleEntry!.sources).toContain(
      "pages/resources/assets/icons/apple-touch-icon.png",
    );
    expect(appleEntry!.sources).toContain("assets/icons/180.png");
  });

  it("resolves sources and dest with custom contentRoot and distPublicDir", () => {
    const contentRoot = "/custom/content";
    const distPublicDir = "/custom/content/dist/public";
    const plan = getPublishCopyPlan({ contentRoot, distPublicDir });

    const readmeEntry = plan.find(
      (entry) => entry.dest === "/custom/content/dist/public/README.md",
    );
    expect(readmeEntry).toBeTruthy();
    expect(readmeEntry!.sources).toContain("/custom/content/README.md");
    expect(readmeEntry!.sources[0]).toBe("/custom/content/README.md");
    expect(readmeEntry!.sources).toContain("/custom/content/pages/README.md");

    const agentsEntry = plan.find(
      (entry) => entry.dest === "/custom/content/dist/public/AGENTS.md",
    );
    expect(agentsEntry).toBeTruthy();
    expect(agentsEntry!.sources).toContain("/custom/content/AGENTS.md");
    expect(agentsEntry!.sources[0]).toBe("/custom/content/AGENTS.md");
  });

  it("does not leak toolchain docs, README, or sitemap when toolchainRoot !== contentRoot", () => {
    const contentRoot = "/custom/content";
    const toolchainRoot = "/toolchain/root";
    const distPublicDir = "/custom/content/dist/public";
    const plan = getPublishCopyPlan({
      contentRoot,
      toolchainRoot,
      distPublicDir,
    });

    const docsEntry = plan.find(
      (entry) => entry.dest === "/custom/content/dist/public/docs",
    );
    expect(docsEntry).toBeTruthy();
    expect(
      docsEntry!.sources.some((src) => src.startsWith(toolchainRoot)),
    ).toBe(false);

    const readmeEntry = plan.find(
      (entry) => entry.dest === "/custom/content/dist/public/README.md",
    );
    expect(readmeEntry).toBeTruthy();
    expect(
      readmeEntry!.sources.some((src) => src.startsWith(toolchainRoot)),
    ).toBe(false);

    const manifestEntry = plan.find(
      (entry) => entry.dest === "/custom/content/dist/public/manifest.json",
    );
    expect(manifestEntry).toBeTruthy();
    expect(
      manifestEntry!.sources.some((src) => src.startsWith(toolchainRoot)),
    ).toBe(true);
  });
});
