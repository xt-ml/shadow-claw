import fs from "node:fs";
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { jest } from "@jest/globals";

import { runBuild as runConsumerBuild } from "./build.js";
import { isDefaultShadowClawIconBuffer } from "../site-config/generate-icons.js";

const projectRoot = path.resolve(new URL("../../..", import.meta.url).pathname);

jest.setTimeout(120_000);

describe("build without and with pages", () => {
  let tempProjectRoot: string;

  beforeAll(async () => {
    tempProjectRoot = await mkdtemp(
      path.join(os.tmpdir(), "shadow-claw-build-"),
    );
    await cp(projectRoot, tempProjectRoot, {
      recursive: true,
      filter(source) {
        return !new Set([
          ".cache",
          ".git",
          ".lighthouseci",
          "cache",
          "coverage",
          "database",
          "dist",
          "dist-electron",
          "e2e-results",
          "node_modules",
          "out",
        ]).has(path.basename(source));
      },
    });
    await symlink(
      path.join(projectRoot, "node_modules"),
      path.join(tempProjectRoot, "node_modules"),
      "dir",
    );
    // bin/*.mjs wrappers import from dist/cli — copy the pre-built CLI artifacts
    // into the temp project so child-process invocations find them.
    await cp(
      path.join(projectRoot, "dist/cli"),
      path.join(tempProjectRoot, "dist/cli"),
      { recursive: true },
    );
  });

  afterAll(async () => {
    await rm(tempProjectRoot, { recursive: true, force: true });
  });

  async function runBuild() {
    await runConsumerBuild({
      contentRoot: tempProjectRoot,
      toolchainRoot: projectRoot,
      isProduction: false,
      quiet: true,
      stdio: "pipe",
    });
  }

  it("builds with the normal pages tree", async () => {
    await mkdir(path.join(tempProjectRoot, ".agents/tools/main"), {
      recursive: true,
    });
    await writeFile(
      path.join(tempProjectRoot, ".agents/tools/main/echo.json"),
      JSON.stringify({
        name: "echo",
        description: "Echo structured input.",
        input_schema: { type: "object" },
        execution: { type: "javascript", code: "return data;" },
      }),
      "utf8",
    );
    await mkdir(path.join(tempProjectRoot, ".agents/skills/main/example"), {
      recursive: true,
    });
    await writeFile(
      path.join(tempProjectRoot, ".agents/skills/main/example/SKILL.md"),
      "---\nname: example\ndescription: Example skill for build tests\n---\nUse the example workflow.",
      "utf8",
    );
    await writeFile(
      path.join(tempProjectRoot, ".agents/skills/main/purge.md"),
      "---\nslug: shadow-claw--purge-skills\npurge-id: skills-build-001\n---\n",
      "utf8",
    );
    await runBuild();

    const manifest = JSON.parse(
      await readFile(
        path.join(tempProjectRoot, "dist/public/static-main-manifest.json"),
        "utf8",
      ),
    );
    expect(manifest.pages.length).toBeGreaterThan(0);
    expect(manifest.tools).toEqual([
      {
        displayPath: "echo.json",
        content: expect.stringContaining('"name":"echo"'),
      },
    ]);
    expect(manifest.skills).toEqual(
      expect.arrayContaining([
        {
          displayPath: "example/SKILL.md",
          content: expect.stringContaining("name: example"),
        },
        {
          displayPath: "skill-creator/SKILL.md",
          content: expect.stringContaining("name: skill-creator"),
        },
        {
          displayPath: "okf/SKILL.md",
          content: expect.stringContaining("name: okf"),
        },
        {
          displayPath: "okf-author/SKILL.md",
          content: expect.stringContaining("name: okf-author"),
        },
        {
          displayPath: "webvm-alpine/SKILL.md",
          content: expect.stringContaining("name: webvm-alpine"),
        },
      ]),
    );
    expect(
      manifest.skills.filter((s: any) => s.displayPath.endsWith("SKILL.md")),
    ).toHaveLength(5);
    expect(manifest.skillsPurgeId).toBe("skills-build-001");

    const wellKnownIndexPath = path.join(
      tempProjectRoot,
      "dist/public/.well-known/agent-skills/index.json",
    );
    expect(fs.existsSync(wellKnownIndexPath)).toBe(true);
    const wellKnownIndex = JSON.parse(
      await readFile(wellKnownIndexPath, "utf8"),
    );
    expect(wellKnownIndex.$schema).toBe(
      "https://schemas.agentskills.io/discovery/0.2.0/schema.json",
    );
    expect(wellKnownIndex.skills.map((s: any) => s.name)).toEqual(
      expect.arrayContaining([
        "okf",
        "okf-author",
        "skill-creator",
        "webvm-alpine",
        "example",
      ]),
    );
    expect(wellKnownIndex.tools.map((t: any) => t.name)).toContain("echo");

    const builtIndexHtml = await readFile(
      path.join(tempProjectRoot, "dist/public/index.html"),
      "utf8",
    );
    expect(builtIndexHtml).toMatch(
      /<meta\s+name="version"\s+content="\d+\.\d+\.\d+"/,
    );
  });

  it("publishes .agents/knowledge to dist/public and seeds manifest.knowledge", async () => {
    const knowledgeDir = path.join(tempProjectRoot, ".agents", "knowledge");
    await mkdir(knowledgeDir, { recursive: true });
    await writeFile(
      path.join(knowledgeDir, "index.md"),
      '---\nokf_version: "0.3"\ntitle: Build KB\n---\n# Build KB\n',
      "utf8",
    );
    await writeFile(
      path.join(knowledgeDir, "overview.md"),
      "---\ntype: concept\ntitle: Overview\n---\n# Overview\n",
      "utf8",
    );

    await runBuild();

    const publishedIndex = path.join(
      tempProjectRoot,
      "dist/public/.agents/knowledge/index.md",
    );
    expect(fs.existsSync(publishedIndex)).toBe(true);

    const manifest = JSON.parse(
      await readFile(
        path.join(tempProjectRoot, "dist/public/static-main-manifest.json"),
        "utf8",
      ),
    );
    expect(manifest.knowledge).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ displayPath: "index.md" }),
        expect.objectContaining({ displayPath: "overview.md" }),
      ]),
    );
  });

  it("builds with no pages directory and keeps default pages", async () => {
    await rm(path.join(tempProjectRoot, "pages"), {
      recursive: true,
      force: true,
    });
    await runBuild();

    const manifest = JSON.parse(
      await readFile(
        path.join(tempProjectRoot, "dist/public/static-main-manifest.json"),
        "utf8",
      ),
    );
    expect(manifest.pages.map(({ displayPath }: any) => displayPath)).toEqual(
      expect.arrayContaining(["index.html", "MEMORY.md"]),
    );
    const configPath = [
      path.join(tempProjectRoot, "shadow-claw.config.json"),
      path.join(tempProjectRoot, "shadow-claw-config.json"),
      path.join(tempProjectRoot, "site-config.json"),
    ].find((p) => fs.existsSync(p))!;
    expect(await readFile(configPath, "utf8")).toContain("ShadowClaw");

    const wellKnownIndexPath = path.join(
      tempProjectRoot,
      "dist/public/.well-known/agent-skills/index.json",
    );
    expect(fs.existsSync(wellKnownIndexPath)).toBe(true);
  });

  it("builds an external consumer content root and falls back to toolchain .agents and .well-known", async () => {
    const tempConsumerRoot = await mkdtemp(
      path.join(os.tmpdir(), "shadow-claw-consumer-"),
    );
    const staleBr = path.join(tempProjectRoot, "dist/public/index.js.br");
    const staleGz = path.join(tempProjectRoot, "dist/public/index.js.gz");
    const hadBr = fs.existsSync(staleBr);
    const hadGz = fs.existsSync(staleGz);
    if (!hadBr) await writeFile(staleBr, "stale-br", "utf8");
    if (!hadGz) await writeFile(staleGz, "stale-gz", "utf8");
    const logSpy = jest.spyOn(console, "log").mockImplementation(() => {});
    try {
      await runConsumerBuild({
        contentRoot: tempConsumerRoot,
        toolchainRoot: tempProjectRoot,
        isProduction: false,
        quiet: true,
        stdio: "pipe",
      });

      const consumerDistPublic = path.join(tempConsumerRoot, "dist/public");
      expect(fs.existsSync(path.join(consumerDistPublic, "index.js.br"))).toBe(
        false,
      );
      expect(fs.existsSync(path.join(consumerDistPublic, "index.js.gz"))).toBe(
        false,
      );
      expect(
        fs.existsSync(
          path.join(consumerDistPublic, ".well-known/agent-skills/index.json"),
        ),
      ).toBe(true);
      expect(
        fs.existsSync(
          path.join(
            consumerDistPublic,
            ".agents/skills/skill-creator/SKILL.md",
          ),
        ),
      ).toBe(true);
      expect(
        fs.existsSync(path.join(consumerDistPublic, "assets/icons/152.png")),
      ).toBe(true);
      expect(
        fs.existsSync(
          path.join(
            consumerDistPublic,
            "assets/screenshots/shadow-claw-screenshot-1920x1052.png",
          ),
        ),
      ).toBe(false);
    } finally {
      if (!hadBr) await rm(staleBr, { force: true });
      if (!hadGz) await rm(staleGz, { force: true });
      logSpy.mockRestore();
      await rm(tempConsumerRoot, { recursive: true, force: true });
    }
  });

  it("builds an external consumer with custom skills and retains bundled skill-creator in .well-known index", async () => {
    const tempConsumerRoot = await mkdtemp(
      path.join(os.tmpdir(), "shadow-claw-custom-consumer-"),
    );
    const logSpy = jest.spyOn(console, "log").mockImplementation(() => {});
    try {
      await writeFile(
        path.join(tempConsumerRoot, "shadow-claw.config.json"),
        JSON.stringify({
          site: {
            title: "Custom Hub",
            description: "Custom hub description.",
          },
        }),
        "utf8",
      );

      const skillDir = path.join(
        tempConsumerRoot,
        ".agents",
        "skills",
        "main",
        "custom-skill",
      );
      await mkdir(skillDir, { recursive: true });
      await writeFile(
        path.join(skillDir, "SKILL.md"),
        "---\nname: custom-skill\ndescription: Custom consumer skill.\n---\n",
        "utf8",
      );

      await runConsumerBuild({
        contentRoot: tempConsumerRoot,
        toolchainRoot: tempProjectRoot,
        isProduction: true,
        quiet: true,
        stdio: "pipe",
      });

      const consumerDistPublic = path.join(tempConsumerRoot, "dist/public");
      const wellKnownPath = path.join(
        consumerDistPublic,
        ".well-known/agent-skills/index.json",
      );
      expect(fs.existsSync(wellKnownPath)).toBe(true);

      const wellKnownIndex = JSON.parse(await readFile(wellKnownPath, "utf8"));
      expect(wellKnownIndex.name).toBe("Custom Hub");
      expect(wellKnownIndex.description).toBe("Custom hub description.");
      expect(wellKnownIndex.skills.map((s: any) => s.name)).toEqual(
        expect.arrayContaining(["custom-skill", "skill-creator"]),
      );

      // Verify standardized MCP discovery files from toolchain were copied
      const consumerMcpJsonPath = path.join(
        consumerDistPublic,
        ".well-known/mcp.json",
      );
      const consumerServerCardPath = path.join(
        consumerDistPublic,
        ".well-known/mcp/server-card.json",
      );
      const consumerAiCatalogPath = path.join(
        consumerDistPublic,
        ".well-known/ai-catalog.json",
      );
      const consumerArdPath = path.join(
        consumerDistPublic,
        ".well-known/ard.json",
      );

      expect(fs.existsSync(consumerMcpJsonPath)).toBe(true);
      expect(fs.existsSync(consumerServerCardPath)).toBe(true);
      expect(fs.existsSync(consumerAiCatalogPath)).toBe(true);
      expect(fs.existsSync(consumerArdPath)).toBe(true);

      const consumerArdJson = JSON.parse(
        await readFile(consumerArdPath, "utf8"),
      );
      expect(consumerArdJson.specVersion).toBe("1.0");
      expect(Array.isArray(consumerArdJson.entries)).toBe(true);
      expect(consumerArdJson.entries.length).toBeGreaterThan(0);

      const consumerMcpJson = JSON.parse(
        await readFile(consumerMcpJsonPath, "utf8"),
      );
      expect(consumerMcpJson.name).toBe("shadow-claw");
      expect(consumerMcpJson.version).toBeDefined();

      const contentWellKnownPath = path.join(
        tempConsumerRoot,
        ".well-known/agent-skills/index.json",
      );
      expect(fs.existsSync(contentWellKnownPath)).toBe(true);
      const contentIndex = JSON.parse(
        await readFile(contentWellKnownPath, "utf8"),
      );
      expect(contentIndex.skills.map((s: any) => s.name)).toEqual(
        expect.arrayContaining(["custom-skill", "skill-creator"]),
      );

      // Verify skill-creator was materialized on disk so the advertised relative URL does not 404
      const contentSkillCreatorPath = path.join(
        tempConsumerRoot,
        ".agents",
        "skills",
        "skill-creator",
        "SKILL.md",
      );
      expect(fs.existsSync(contentSkillCreatorPath)).toBe(true);
    } finally {
      logSpy.mockRestore();
      await rm(tempConsumerRoot, { recursive: true, force: true });
    }
  });
  it("honours settings.overridePrerenderSkeleton: false from shadow-claw.config.json with pages pre-rendered", async () => {
    const tempConsumerRoot = await mkdtemp(
      path.join(os.tmpdir(), "shadow-claw-prerender-opt-out-"),
    );
    const logSpy = jest.spyOn(console, "log").mockImplementation(() => {});
    try {
      // Place a config that opts out of the skeleton overlay
      await writeFile(
        path.join(tempConsumerRoot, "shadow-claw.config.json"),
        JSON.stringify({
          site: { title: "No Skeleton Site", description: "Test." },
          settings: { overridePrerenderSkeleton: false },
        }),
        "utf8",
      );

      // Create pages/main/index.html
      const mainDir = path.join(tempConsumerRoot, "pages/main");
      await mkdir(mainDir, { recursive: true });
      await writeFile(
        path.join(mainDir, "index.html"),
        "<main><h1>Welcome to Pre-rendered Site</h1></main>",
        "utf8",
      );

      await runConsumerBuild({
        contentRoot: tempConsumerRoot,
        toolchainRoot: tempProjectRoot,
        isProduction: false,
        quiet: true,
        stdio: "pipe",
      });

      const indexHtml = await readFile(
        path.join(tempConsumerRoot, "dist/public/index.html"),
        "utf8",
      );

      // When overridePrerenderSkeleton is false, data-prerender-no-seed="true" is baked
      // and the meta tag is present so the skeleton overlay is disabled.
      expect(indexHtml).toMatch(/data-prerender-no-seed="true"/);
      expect(indexHtml).toContain(
        '<meta name="shadow-claw-override-prerender-skeleton" content="false" />',
      );
      // Pre-rendered page content must be preserved and present in DSD
      expect(indexHtml).toContain("Welcome to Pre-rendered Site");
      expect(indexHtml).toContain('data-initial-path="index.html"');
      // Static manifest must include the pre-rendered page
      expect(indexHtml).toContain('"displayPath":"index.html"');
    } finally {
      logSpy.mockRestore();
      await rm(tempConsumerRoot, { recursive: true, force: true });
    }
  });

  it("cleans stale artifacts in consumer outDir before building", async () => {
    const tempConsumerRoot = await mkdtemp(
      path.join(os.tmpdir(), "shadow-claw-consumer-clean-"),
    );
    const logSpy = jest.spyOn(console, "log").mockImplementation(() => {});
    try {
      const staleFile = path.join(
        tempConsumerRoot,
        "dist/public/stale-old-chunk.js",
      );
      await mkdir(path.dirname(staleFile), { recursive: true });
      await writeFile(staleFile, "stale content", "utf8");

      await runConsumerBuild({
        contentRoot: tempConsumerRoot,
        toolchainRoot: tempProjectRoot,
        isProduction: false,
        quiet: true,
        stdio: "pipe",
      });

      expect(fs.existsSync(staleFile)).toBe(false);
    } finally {
      logSpy.mockRestore();
      await rm(tempConsumerRoot, { recursive: true, force: true });
    }
  });

  it("builds an external consumer with copyAllAssets, pagesOrigin, scripts, and service worker", async () => {
    const tempConsumerRoot = await mkdtemp(
      path.join(os.tmpdir(), "shadow-claw-consumer-prod-"),
    );
    const logSpy = jest.spyOn(console, "log").mockImplementation(() => {});
    try {
      await mkdir(path.join(tempConsumerRoot, "assets/icons"), {
        recursive: true,
      });
      await mkdir(path.join(tempConsumerRoot, "assets/fonts"), {
        recursive: true,
      });
      await writeFile(
        path.join(tempConsumerRoot, "assets/icons/icon.png"),
        "icon",
      );
      await writeFile(
        path.join(tempConsumerRoot, "assets/fonts/font.woff2"),
        "font",
      );
      await mkdir(path.join(tempConsumerRoot, ".agents/scripts"), {
        recursive: true,
      });
      await writeFile(
        path.join(tempConsumerRoot, ".agents/scripts/run.sh"),
        "echo hi",
      );
      await writeFile(
        path.join(tempConsumerRoot, "manifest.json"),
        JSON.stringify({ start_url: "/initial" }),
      );

      // Create a dummy service-worker.js in tempProjectRoot/dist/public if missing
      const swPath = path.join(
        tempProjectRoot,
        "dist/public/service-worker.js",
      );
      if (!fs.existsSync(swPath)) {
        await writeFile(swPath, "// sw dummy\nimportScripts();");
      }

      await runConsumerBuild({
        contentRoot: tempConsumerRoot,
        toolchainRoot: tempProjectRoot,
        isProduction: true,
        copyAllAssets: true,
        pagesOrigin: "https://consumer.example.com",
        quiet: false,
        stdio: "pipe",
      });

      const distDir = path.join(tempConsumerRoot, "dist/public");
      expect(fs.existsSync(path.join(distDir, ".nojekyll"))).toBe(true);
      expect(fs.existsSync(path.join(distDir, ".agents/scripts/run.sh"))).toBe(
        true,
      );

      const manifest = JSON.parse(
        await readFile(path.join(distDir, "manifest.json"), "utf8"),
      );
      expect(manifest.start_url).toBe("https://consumer.example.com");
    } finally {
      logSpy.mockRestore();
      await rm(tempConsumerRoot, { recursive: true, force: true });
    }
  });

  it("builds in-repo with isProduction, copyAllAssets, and prerenderMainMemory false", async () => {
    const tempInRepoRoot = await mkdtemp(
      path.join(os.tmpdir(), "shadow-claw-in-repo-prod-"),
    );
    const logSpy = jest.spyOn(console, "log").mockImplementation(() => {});
    try {
      await runConsumerBuild({
        contentRoot: tempInRepoRoot,
        toolchainRoot: projectRoot,
        isProduction: true,
        copyAllAssets: true,
        prerenderMainMemory: false,
        pagesOrigin: "https://shadow-claw.example.com/",
        basePath: "/shadow-claw/",
        quiet: false,
        stdio: "pipe",
      });

      const indexHtml = await readFile(
        path.join(tempInRepoRoot, "dist/public/index.html"),
        "utf8",
      );
      expect(indexHtml).toContain('<base href="/shadow-claw/"');
      expect(
        fs.existsSync(path.join(tempInRepoRoot, "dist/public/.nojekyll")),
      ).toBe(true);
    } finally {
      logSpy.mockRestore();
      await rm(tempInRepoRoot, { recursive: true, force: true });
    }
  });

  it("applies branding.siteUrl base href to index.html and pre-rendered pretty paths during consumer build in production", async () => {
    const tempConsumerRoot = await mkdtemp(
      path.join(os.tmpdir(), "shadow-claw-base-href-consumer-"),
    );
    const logSpy = jest.spyOn(console, "log").mockImplementation(() => {});
    try {
      await writeFile(
        path.join(tempConsumerRoot, "shadow-claw.config.json"),
        JSON.stringify({
          site: { title: "Template Hub", description: "Template." },
          branding: {
            siteUrl: "https://xt-ml.github.io/shadow-claw-template/",
          },
        }),
        "utf8",
      );

      const mainDir = path.join(tempConsumerRoot, "pages/main");
      await mkdir(mainDir, { recursive: true });
      await writeFile(
        path.join(mainDir, "about.md"),
        "# About\n\nAbout page content.",
        "utf8",
      );
      await writeFile(
        path.join(tempConsumerRoot, "pages/routes.json"),
        JSON.stringify({
          routes: {
            "/pages/main/about.md": { prettyPath: "/docs/about" },
          },
        }),
        "utf8",
      );

      await runConsumerBuild({
        contentRoot: tempConsumerRoot,
        toolchainRoot: tempProjectRoot,
        isProduction: true,
        quiet: true,
        stdio: "pipe",
      });

      const indexHtml = await readFile(
        path.join(tempConsumerRoot, "dist/public/index.html"),
        "utf8",
      );
      const prettyIndexHtml = await readFile(
        path.join(tempConsumerRoot, "dist/public/docs/about/index.html"),
        "utf8",
      );
      const prettyFileHtml = await readFile(
        path.join(tempConsumerRoot, "dist/public/docs/about.html"),
        "utf8",
      );
      const shareTargetHtml = await readFile(
        path.join(tempConsumerRoot, "dist/public/share/share-target.html"),
        "utf8",
      );

      expect(indexHtml).toContain('<base href="/shadow-claw-template/" />');
      expect(prettyIndexHtml).toContain(
        '<base href="/shadow-claw-template/" />',
      );
      expect(prettyFileHtml).toContain(
        '<base href="/shadow-claw-template/" />',
      );
      expect(shareTargetHtml).toContain(
        '<base href="/shadow-claw-template/" />',
      );

      // Verify toolchain docs and site pages do not leak into consumer dist
      expect(
        fs.existsSync(
          path.join(tempConsumerRoot, "dist/public/docs/skill-creator.html"),
        ),
      ).toBe(false);
      expect(
        fs.existsSync(path.join(tempConsumerRoot, "dist/public/main.html")),
      ).toBe(false);
    } finally {
      logSpy.mockRestore();
      await rm(tempConsumerRoot, { recursive: true, force: true });
    }
  });

  it("defaults to root / base href during consumer build in development", async () => {
    const tempConsumerRoot = await mkdtemp(
      path.join(os.tmpdir(), "shadow-claw-base-href-dev-"),
    );
    const logSpy = jest.spyOn(console, "log").mockImplementation(() => {});
    try {
      await writeFile(
        path.join(tempConsumerRoot, "shadow-claw.config.json"),
        JSON.stringify({
          site: { title: "Template Hub", description: "Template." },
          branding: {
            siteUrl: "https://xt-ml.github.io/shadow-claw-template/",
          },
        }),
        "utf8",
      );

      const mainDir = path.join(tempConsumerRoot, "pages/main");
      await mkdir(mainDir, { recursive: true });
      await writeFile(
        path.join(mainDir, "about.md"),
        "# About\n\nAbout page content.",
        "utf8",
      );
      await writeFile(
        path.join(tempConsumerRoot, "pages/routes.json"),
        JSON.stringify({
          routes: {
            "/pages/main/about.md": { prettyPath: "/docs/about" },
          },
        }),
        "utf8",
      );

      await runConsumerBuild({
        contentRoot: tempConsumerRoot,
        toolchainRoot: tempProjectRoot,
        isProduction: false,
        quiet: true,
        stdio: "pipe",
      });

      const indexHtml = await readFile(
        path.join(tempConsumerRoot, "dist/public/index.html"),
        "utf8",
      );
      const shareTargetHtml = await readFile(
        path.join(tempConsumerRoot, "dist/public/share/share-target.html"),
        "utf8",
      );
      expect(indexHtml).toContain('<base href="/" />');
      expect(shareTargetHtml).toContain('<base href="/" />');
      expect(
        fs.existsSync(
          path.join(tempConsumerRoot, "dist/public/docs/skill-creator.html"),
        ),
      ).toBe(false);
    } finally {
      logSpy.mockRestore();
      await rm(tempConsumerRoot, { recursive: true, force: true });
    }
  });

  it("builds a single-file bundle embedding pages and theme with singleFile: true", async () => {
    const tempConsumerRoot = await mkdtemp(
      path.join(os.tmpdir(), "shadow-claw-single-file-build-"),
    );
    const logSpy = jest.spyOn(console, "log").mockImplementation(() => {});

    try {
      await writeFile(
        path.join(tempConsumerRoot, "shadow-claw.config.json"),
        JSON.stringify({
          site: { title: "Single File Hub" },
        }),
        "utf8",
      );

      const mainDir = path.join(tempConsumerRoot, "pages/main");
      await mkdir(mainDir, { recursive: true });
      await writeFile(
        path.join(mainDir, "about.md"),
        "# About Single File\n\nStandalone single-file markdown content.",
        "utf8",
      );
      await writeFile(
        path.join(mainDir, "theme.css"),
        ":root { --single-file-accent: #00ff00; }",
        "utf8",
      );

      await runConsumerBuild({
        contentRoot: tempConsumerRoot,
        toolchainRoot: tempProjectRoot,
        isProduction: false,
        quiet: true,
        stdio: "pipe",
        singleFile: true,
      });

      const indexHtml = await readFile(
        path.join(tempConsumerRoot, "dist/public/index.html"),
        "utf8",
      );
      expect(indexHtml).toContain("Single File Hub");
      expect(indexHtml).toContain('id="shadow-claw-theme"');
      expect(indexHtml).toContain("--single-file-accent: #00ff00;");
      expect(indexHtml).toContain('data-shadow-claw-page="about.md"');
      expect(indexHtml).toContain("Standalone single-file markdown content.");
      expect(indexHtml).toContain('name="shadow-claw-asset-base"');
      expect(indexHtml).toContain("https://cdn.jsdelivr.net/npm/shadow-claw@");
      expect(indexHtml).toContain("theme-init.js");
      expect(indexHtml).toContain("index.css");
      expect(indexHtml).toContain('data-shadow-claw-opfs-cleanup="true"');
      expect(indexHtml).toContain('data-shadow-claw-dedent="true"');
      expect(indexHtml).toContain("<!-- prettier-ignore -->");
      expect(indexHtml).not.toContain('<script type="module" src="index.js">');
      expect(indexHtml).not.toContain(
        '<script type="module" src="service-worker/init.js">',
      );
    } finally {
      logSpy.mockRestore();
      await rm(tempConsumerRoot, { recursive: true, force: true });
    }
  });

  it("builds a single-file bundle with custom cdnBase", async () => {
    const tempConsumerRoot = await mkdtemp(
      path.join(os.tmpdir(), "shadow-claw-custom-cdn-"),
    );
    const logSpy = jest.spyOn(console, "log").mockImplementation(() => {});

    try {
      await runConsumerBuild({
        contentRoot: tempConsumerRoot,
        toolchainRoot: tempProjectRoot,
        isProduction: false,
        quiet: true,
        stdio: "pipe",
        singleFile: true,
        cdn: "https://custom.example.com/cdn/shadow-claw@9.9.9",
      });

      const indexHtml = await readFile(
        path.join(tempConsumerRoot, "dist/public/index.html"),
        "utf8",
      );
      expect(indexHtml).toContain(
        '<meta name="shadow-claw-asset-base" content="https://custom.example.com/cdn/shadow-claw@9.9.9/dist/public/" />',
      );
      expect(indexHtml).toContain(
        'src="https://custom.example.com/cdn/shadow-claw@9.9.9/dist/public/theme-init.js"',
      );
      expect(indexHtml).toContain(
        'href="https://custom.example.com/cdn/shadow-claw@9.9.9/dist/public/index.css"',
      );
      expect(indexHtml).toContain(
        '"shadow-claw": "https://custom.example.com/cdn/shadow-claw@9.9.9/dist/lib/index.js"',
      );
    } finally {
      logSpy.mockRestore();
      await rm(tempConsumerRoot, { recursive: true, force: true });
    }
  });

  it("builds a single-file bundle without pages directory and embeds default index.html and MEMORY.md", async () => {
    const tempConsumerRoot = await mkdtemp(
      path.join(os.tmpdir(), "shadow-claw-single-file-no-pages-"),
    );
    const logSpy = jest.spyOn(console, "log").mockImplementation(() => {});

    try {
      await runConsumerBuild({
        contentRoot: tempConsumerRoot,
        toolchainRoot: tempProjectRoot,
        isProduction: false,
        quiet: true,
        stdio: "pipe",
        singleFile: true,
      });

      const indexHtml = await readFile(
        path.join(tempConsumerRoot, "dist/public/index.html"),
        "utf8",
      );

      // No local runtime references: a lone index.html has nothing to serve them
      expect(indexHtml).not.toMatch(/<link\b[^>]*rel="modulepreload"/);
      expect(indexHtml).not.toMatch(/<script\b[^>]*type="module"[^>]*\bsrc=/);
      expect(indexHtml).not.toContain("service-worker.js");

      // Must embed empty script tags for default index.html and MEMORY.md
      expect(indexHtml).toContain('data-shadow-claw-page="index.html"');
      expect(indexHtml).toContain('data-shadow-claw-page="MEMORY.md"');

      // Must pre-render index.html as the initial DSD page and dropdown selection
      expect(indexHtml).toContain('data-initial-path="index.html"');
      expect(indexHtml).toContain(
        '<span class="pages__dropdown-selected" data-pages-dropdown-selected>index.html</span>',
      );
    } finally {
      logSpy.mockRestore();
      await rm(tempConsumerRoot, { recursive: true, force: true });
    }
  });

  it("strips local modulepreload links and inline service worker registration from single-file builds", async () => {
    const tempConsumerRoot = await mkdtemp(
      path.join(os.tmpdir(), "shadow-claw-single-file-prod-shell-"),
    );
    const logSpy = jest.spyOn(console, "log").mockImplementation(() => {});
    const toolchainIndex = path.join(tempProjectRoot, "dist/public/index.html");

    try {
      // Ensure the toolchain is built, then simulate a production shell (as published)
      await runConsumerBuild({
        contentRoot: tempConsumerRoot,
        toolchainRoot: tempProjectRoot,
        isProduction: false,
        quiet: true,
        stdio: "pipe",
      });
      const shell = await readFile(toolchainIndex, "utf8");
      await writeFile(
        toolchainIndex,
        shell
          .replace(
            "</head>",
            '<link rel="modulepreload" href="index.js" /><link rel="modulepreload" href="orchestrator-abc.js" /></head>',
          )
          .replace(
            "</body>",
            '<script type="module">const w=new Workbox("service-worker.js");w.register()</script></body>',
          ),
      );

      await runConsumerBuild({
        contentRoot: tempConsumerRoot,
        toolchainRoot: tempProjectRoot,
        isProduction: false,
        quiet: true,
        stdio: "pipe",
        singleFile: true,
      });

      const indexHtml = await readFile(
        path.join(tempConsumerRoot, "dist/public/index.html"),
        "utf8",
      );
      expect(indexHtml).not.toMatch(/<link\b[^>]*rel="modulepreload"/);
      expect(indexHtml).not.toContain("service-worker.js");
      expect(indexHtml).toContain('import "shadow-claw";');
    } finally {
      logSpy.mockRestore();
      await rm(tempConsumerRoot, { recursive: true, force: true });
    }
  });

  it("emits a standalone service worker and registration with singleFile + serviceWorker", async () => {
    const tempConsumerRoot = await mkdtemp(
      path.join(os.tmpdir(), "shadow-claw-single-file-sw-"),
    );
    const logSpy = jest.spyOn(console, "log").mockImplementation(() => {});

    try {
      await runConsumerBuild({
        contentRoot: tempConsumerRoot,
        toolchainRoot: tempProjectRoot,
        isProduction: false,
        quiet: true,
        stdio: "pipe",
        singleFile: true,
        serviceWorker: true,
        cdn: "https://custom.example.com/cdn/shadow-claw@9.9.9",
      });

      const distDir = path.join(tempConsumerRoot, "dist/public");
      const indexHtml = await readFile(
        path.join(distDir, "index.html"),
        "utf8",
      );
      expect(indexHtml).toContain("register(swUrl,");
      expect(indexHtml).toContain('let swUrl = "service-worker.js";');
      expect(indexHtml).not.toMatch(/<link\b[^>]*rel="modulepreload"/);

      const sw = await readFile(
        path.join(distDir, "service-worker.js"),
        "utf8",
      );
      expect(sw).toContain("https://custom.example.com/cdn/shadow-claw@9.9.9");
      expect(sw).not.toContain("precacheAndRoute");
      expect(sw).toContain('request.mode === "navigate"');

      // Must wait for the update dialog instead of activating on install
      expect(sw).not.toMatch(/install[\s\S]{0,80}skipWaiting\(\)/);
      expect(sw).toContain('"SKIP_WAITING"');
      expect(sw).toMatch(/\/\/ build: [0-9a-f]{12}/);
      expect(indexHtml).toContain("requestDialog");
      expect(indexHtml).toContain("SKIP_WAITING");
      expect(indexHtml).toContain("registration.update()");
    } finally {
      logSpy.mockRestore();
      await rm(tempConsumerRoot, { recursive: true, force: true });
    }
  });

  it("warns when --service-worker is used with unpinned CDN tag", async () => {
    const tempConsumerRoot = await mkdtemp(
      path.join(os.tmpdir(), "shadow-claw-single-file-unpinned-"),
    );
    const logSpy = jest.spyOn(console, "log").mockImplementation(() => {});
    const warnSpy = jest.spyOn(console, "warn").mockImplementation(() => {});

    try {
      await runConsumerBuild({
        contentRoot: tempConsumerRoot,
        toolchainRoot: tempProjectRoot,
        isProduction: false,
        quiet: true,
        stdio: "pipe",
        singleFile: true,
        serviceWorker: true,
        cdn: "https://cdn.jsdelivr.net/npm/shadow-claw@latest",
      });

      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining("unpinned CDN URL"),
      );
    } finally {
      logSpy.mockRestore();
      warnSpy.mockRestore();
      await rm(tempConsumerRoot, { recursive: true, force: true });
    }
  });

  it("warns when --service-worker is used without --single-file", async () => {
    const tempConsumerRoot = await mkdtemp(
      path.join(os.tmpdir(), "shadow-claw-sw-no-single-file-"),
    );
    const logSpy = jest.spyOn(console, "log").mockImplementation(() => {});
    const warnSpy = jest.spyOn(console, "warn").mockImplementation(() => {});

    try {
      await runConsumerBuild({
        contentRoot: tempConsumerRoot,
        toolchainRoot: tempProjectRoot,
        isProduction: false,
        quiet: true,
        stdio: "pipe",
        singleFile: false,
        serviceWorker: true,
      });

      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining(
          "--service-worker is only supported in combination with --single-file",
        ),
      );
    } finally {
      logSpy.mockRestore();
      warnSpy.mockRestore();
      await rm(tempConsumerRoot, { recursive: true, force: true });
    }
  });

  it("does not emit a service worker for singleFile without serviceWorker", async () => {
    const tempConsumerRoot = await mkdtemp(
      path.join(os.tmpdir(), "shadow-claw-single-file-nosw-"),
    );
    const logSpy = jest.spyOn(console, "log").mockImplementation(() => {});

    try {
      await runConsumerBuild({
        contentRoot: tempConsumerRoot,
        toolchainRoot: tempProjectRoot,
        isProduction: false,
        quiet: true,
        stdio: "pipe",
        singleFile: true,
      });

      const distDir = path.join(tempConsumerRoot, "dist/public");
      const indexHtml = await readFile(
        path.join(distDir, "index.html"),
        "utf8",
      );
      expect(indexHtml).not.toContain("serviceWorker.register");
      expect(fs.existsSync(path.join(distDir, "service-worker.js"))).toBe(
        false,
      );
    } finally {
      logSpy.mockRestore();
      await rm(tempConsumerRoot, { recursive: true, force: true });
    }
  });

  it("rewrites favicon and manifest to deployed siteUrl in single-file builds", async () => {
    const tempConsumerRoot = await mkdtemp(
      path.join(os.tmpdir(), "shadow-claw-branding-urls-"),
    );
    const logSpy = jest.spyOn(console, "log").mockImplementation(() => {});

    try {
      await writeFile(
        path.join(tempConsumerRoot, "shadow-claw.config.json"),
        JSON.stringify({
          site: { title: "Branded Hub" },
          branding: {
            siteUrl: "https://example.github.io/branded-hub/",
            faviconPath: "assets/icons/favicon.ico",
            appleTouchIconPath: "assets/icons/apple-touch-icon.png",
          },
          pwa: {
            manifestPath: "manifest.json",
          },
        }),
        "utf8",
      );

      await runConsumerBuild({
        contentRoot: tempConsumerRoot,
        toolchainRoot: tempProjectRoot,
        isProduction: false,
        quiet: true,
        stdio: "pipe",
        singleFile: true,
      });

      const indexHtml = await readFile(
        path.join(tempConsumerRoot, "dist/public/index.html"),
        "utf8",
      );

      expect(indexHtml).toContain(
        '<link rel="icon" href="https://example.github.io/branded-hub/assets/icons/favicon.ico" type="image/x-icon" />',
      );
      expect(indexHtml).toContain(
        '<link rel="apple-touch-icon" href="https://example.github.io/branded-hub/assets/icons/apple-touch-icon.png" />',
      );
      expect(indexHtml).toContain(
        '<link rel="manifest" href="https://example.github.io/branded-hub/manifest.json" />',
      );
    } finally {
      logSpy.mockRestore();
      await rm(tempConsumerRoot, { recursive: true, force: true });
    }
  });

  it("updates service-worker.js precache revisions in consumer builds instead of keeping the toolchain index.html hash", async () => {
    const toolchainIndexJs = path.join(tempProjectRoot, "dist/public/index.js");
    if (!fs.existsSync(toolchainIndexJs)) {
      await runBuild();
    }

    const toolchainSwPath = path.join(
      tempProjectRoot,
      "dist/public/service-worker.js",
    );
    const hadToolchainSw = fs.existsSync(toolchainSwPath);
    const previousToolchainSw = hadToolchainSw
      ? await readFile(toolchainSwPath, "utf8")
      : "";
    if (!previousToolchainSw.includes("precacheAndRoute")) {
      await writeFile(
        toolchainSwPath,
        'if(!self.define){let e,s={};}define(["./workbox-123"],function(e){"use strict";importScripts("service-worker/fetch-proxy.js"),e.precacheAndRoute([{url:"index.html",revision:"toolchain_initial_rev"},{url:"404.html",revision:"toolchain_404_rev"}],{})});',
        "utf8",
      );
    }

    const toolchainSw = await readFile(toolchainSwPath, "utf8");
    const toolchainRevMatch = toolchainSw.match(
      /["']?url["']?\s*:\s*"index\.html"\s*,\s*["']?revision["']?\s*:\s*"([^"]+)"/,
    );
    expect(toolchainRevMatch).not.toBeNull();
    const toolchainIndexRev = toolchainRevMatch![1];

    const tempConsumerRoot = await mkdtemp(
      path.join(os.tmpdir(), "shadow-claw-sw-consumer-"),
    );
    const logSpy = jest.spyOn(console, "log").mockImplementation(() => {});

    try {
      await writeFile(
        path.join(tempConsumerRoot, "shadow-claw.config.json"),
        JSON.stringify({
          site: {
            title: "Consumer Synth Site",
            description: "Custom consumer build.",
          },
          customElements: {
            allowedElements: ["scdaw-synth"],
          },
        }),
        "utf8",
      );

      await runConsumerBuild({
        contentRoot: tempConsumerRoot,
        toolchainRoot: tempProjectRoot,
        isProduction: false,
        quiet: true,
        stdio: "pipe",
      });

      const consumerSw = await readFile(
        path.join(tempConsumerRoot, "dist/public/service-worker.js"),
        "utf8",
      );
      const consumerRevMatch = consumerSw.match(
        /["']?url["']?\s*:\s*"index\.html"\s*,\s*["']?revision["']?\s*:\s*"([^"]+)"/,
      );
      expect(consumerRevMatch).not.toBeNull();
      expect(consumerRevMatch![1]).not.toBe(toolchainIndexRev);
    } finally {
      if (hadToolchainSw) {
        await writeFile(toolchainSwPath, previousToolchainSw, "utf8");
      } else {
        await rm(toolchainSwPath, { force: true });
      }
      logSpy.mockRestore();
      await rm(tempConsumerRoot, { recursive: true, force: true });
    }
  });

  it("publishes non-lobster root apple-touch-icon.png and early base-path-prefixed iOS icon links in branded production consumer builds", async () => {
    const tempConsumerRoot = await mkdtemp(
      path.join(os.tmpdir(), "shadow-claw-ios-icons-"),
    );
    const logSpy = jest.spyOn(console, "log").mockImplementation(() => {});

    try {
      await writeFile(
        path.join(tempConsumerRoot, "shadow-claw.config.json"),
        JSON.stringify({
          site: {
            title: "ShadowClaw DAW",
            description: "In-browser Digital Audio Workstation.",
            themeColor: "#0e1415",
          },
          branding: {
            titleText: "ShadowClaw DAW",
            siteUrl: "https://xt-ml.github.io/shadow-claw-daw/",
            faviconPath: "assets/icons/favicon.svg",
            appleTouchIconPath: "assets/icons/180.png",
            logoSlotHtml:
              '<svg class="header-title-logo" viewBox="0 0 32 32" fill="none" xmlns="http://www.w3.org/2000/svg"><rect width="32" height="32" rx="8" fill="#1a2121"/><path d="M10 20V12M14 24V8" stroke="#9df0f8" stroke-width="2" stroke-linecap="round"/></svg>',
          },
          pwa: {
            manifestPath: "manifest.json",
          },
        }),
        "utf8",
      );

      await runConsumerBuild({
        contentRoot: tempConsumerRoot,
        toolchainRoot: tempProjectRoot,
        isProduction: true,
        basePath: "/shadow-claw-daw/",
        pagesOrigin: "https://xt-ml.github.io/shadow-claw-daw/",
        quiet: true,
        stdio: "pipe",
      });

      const distDir = path.join(tempConsumerRoot, "dist/public");
      const rootApplePath = path.join(distDir, "apple-touch-icon.png");
      expect(fs.existsSync(rootApplePath)).toBe(true);
      const rootAppleBuf = await readFile(rootApplePath);
      expect(isDefaultShadowClawIconBuffer(rootAppleBuf)).toBe(false);

      const indexHtml = await readFile(
        path.join(distDir, "index.html"),
        "utf8",
      );
      expect(indexHtml).toContain(
        '<link rel="manifest" href="/shadow-claw-daw/manifest.json" />',
      );
      expect(indexHtml).toContain(
        '<link rel="apple-touch-icon" sizes="180x180" href="/shadow-claw-daw/assets/icons/180.png" />',
      );
      expect(indexHtml).toContain(
        '<link rel="apple-touch-icon" sizes="167x167" href="/shadow-claw-daw/assets/icons/167.png" />',
      );
      expect(indexHtml).toContain(
        '<link rel="apple-touch-icon" sizes="152x152" href="/shadow-claw-daw/assets/icons/152.png" />',
      );
      expect(indexHtml).toContain(
        '<link rel="apple-touch-icon" href="/shadow-claw-daw/assets/icons/180.png" />',
      );

      const appleIdx = indexHtml.indexOf('rel="apple-touch-icon"');
      const themeInitIdx = indexHtml.indexOf("ShadowClawThemeInit");
      expect(appleIdx).toBeGreaterThan(-1);
      expect(themeInitIdx).toBeGreaterThan(-1);
      expect(appleIdx).toBeLessThan(themeInitIdx);
    } finally {
      logSpy.mockRestore();
      await rm(tempConsumerRoot, { recursive: true, force: true });
    }
  });

  it("publishes local /lib/ runtime bundles and injects base-path-aware importmap in standard consumer builds", async () => {
    const tempConsumerRoot = await mkdtemp(
      path.join(os.tmpdir(), "shadow-claw-local-lib-"),
    );
    const logSpy = jest.spyOn(console, "log").mockImplementation(() => {});

    try {
      await writeFile(
        path.join(tempConsumerRoot, "shadow-claw.config.json"),
        JSON.stringify({
          site: { title: "Local Lib Hub" },
          branding: { siteUrl: "https://example.com/my-hub/" },
        }),
        "utf8",
      );

      const mainDir = path.join(tempConsumerRoot, "pages/main");
      await mkdir(mainDir, { recursive: true });
      await writeFile(path.join(mainDir, "about.md"), "# About\n\nHi.", "utf8");
      await writeFile(
        path.join(tempConsumerRoot, "pages/routes.json"),
        JSON.stringify({
          routes: {
            "/pages/main/about.md": { prettyPath: "/about" },
          },
        }),
        "utf8",
      );

      await runConsumerBuild({
        contentRoot: tempConsumerRoot,
        toolchainRoot: tempProjectRoot,
        isProduction: true,
        basePath: "/my-hub/",
        pagesOrigin: "https://example.com/my-hub/",
        quiet: true,
        stdio: "pipe",
      });

      const distDir = path.join(tempConsumerRoot, "dist/public");
      expect(fs.existsSync(path.join(distDir, "lib/index.js"))).toBe(true);
      expect(
        fs.existsSync(
          path.join(distDir, "lib/components/shadow-claw-element.js"),
        ),
      ).toBe(true);
      expect(
        fs.existsSync(
          path.join(distDir, "lib/components/shadow-claw-resize-handle.js"),
        ),
      ).toBe(true);
      expect(
        fs.existsSync(
          path.join(distDir, "lib/components/shadow-claw-status-bar.js"),
        ),
      ).toBe(true);
      expect(
        fs.existsSync(path.join(distDir, "lib/components/base-styles.js")),
      ).toBe(true);
      expect(fs.existsSync(path.join(distDir, "lib/utils/signals.js"))).toBe(
        true,
      );
      expect(
        fs.existsSync(path.join(distDir, "lib/utils/page-swipe-guard.js")),
      ).toBe(true);
      expect(
        fs.existsSync(path.join(distDir, "lib/utils/workbench-fullscreen.js")),
      ).toBe(true);
      expect(
        fs.existsSync(path.join(distDir, "lib/utils/workspace-fs.js")),
      ).toBe(true);
      expect(
        fs.existsSync(path.join(distDir, "lib/utils/tool-adapter-bridge.js")),
      ).toBe(true);

      const indexHtml = await readFile(
        path.join(distDir, "index.html"),
        "utf8",
      );
      const importMapIdx = indexHtml.indexOf('<script type="importmap"');
      const moduleIdx = indexHtml.indexOf('<script type="module"');
      expect(importMapIdx).toBeGreaterThan(-1);
      expect(moduleIdx).toBeGreaterThan(-1);
      expect(importMapIdx).toBeLessThan(moduleIdx);
      expect(indexHtml).toContain('"shadow-claw": "/my-hub/lib/index.js"');
      expect(indexHtml).toContain(
        '"shadow-claw/components/shadow-claw-element": "/my-hub/lib/components/shadow-claw-element.js"',
      );
      expect(indexHtml).toContain(
        '"shadow-claw/components/shadow-claw-resize-handle": "/my-hub/lib/components/shadow-claw-resize-handle.js"',
      );
      expect(indexHtml).toContain(
        '"shadow-claw/components/shadow-claw-status-bar": "/my-hub/lib/components/shadow-claw-status-bar.js"',
      );
      expect(indexHtml).toContain(
        '"shadow-claw/signals": "/my-hub/lib/utils/signals.js"',
      );
      expect(indexHtml).toContain(
        '"shadow-claw/utils/page-swipe-guard": "/my-hub/lib/utils/page-swipe-guard.js"',
      );
      expect(indexHtml).toContain(
        '"shadow-claw/utils/workbench-fullscreen": "/my-hub/lib/utils/workbench-fullscreen.js"',
      );
      expect(indexHtml).toContain(
        '"shadow-claw/utils/workspace-fs": "/my-hub/lib/utils/workspace-fs.js"',
      );
      expect(indexHtml).toContain(
        '"shadow-claw/utils/tool-adapter-bridge": "/my-hub/lib/utils/tool-adapter-bridge.js"',
      );

      const prettyAboutHtml = await readFile(
        path.join(distDir, "about/index.html"),
        "utf8",
      );
      expect(prettyAboutHtml).toContain('<script type="importmap"');
      expect(prettyAboutHtml).toContain(
        '"shadow-claw/signals": "/my-hub/lib/utils/signals.js"',
      );
    } finally {
      logSpy.mockRestore();
      await rm(tempConsumerRoot, { recursive: true, force: true });
    }
  });
});
