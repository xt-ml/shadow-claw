import {
  applySidebarVisibilityToTemplate,
  applyStaticPagesContent,
  buildShadowClawDsdTemplate,
  buildShadowClawDsdTemplateWithoutPages,
  collectPageSources,
  escapeJsonForHtmlScript,
  extractTemplateContent,
  injectPageHeaderDsd,
  injectStaticManifestScript,
  inlineCriticalAssets,
  isPageFile,
  markNoSeedPrerenderHost,
  minifyDsdTemplateHtml,
  normalizePrerenderPagesOption,
  prerenderDsdShell,
  renderPageHtml,
  sortPagePaths,
  parsePageFrontmatter,
} from "./prerender-dsd-shell.js";

import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

describe("markNoSeedPrerenderHost", () => {
  it('adds data-prerender-no-seed="true" to shadow-claw element so CSS skeleton rules are active from first paint', () => {
    const html =
      "<html><head></head><body><shadow-claw></shadow-claw></body></html>";
    const result = markNoSeedPrerenderHost(html);
    expect(result).toContain('data-prerender-no-seed="true"');
    expect(result).toMatch(/<shadow-claw[^>]+data-prerender-no-seed="true"/);
  });

  it("does not duplicate data-prerender-no-seed if already present", () => {
    const html =
      '<html><head></head><body><shadow-claw data-prerender-no-seed="true"></shadow-claw></body></html>';
    const result = markNoSeedPrerenderHost(html);
    const matches = result.match(/data-prerender-no-seed/g);
    expect(matches).toHaveLength(1);
  });
});

describe("sortPagePaths", () => {
  it("places MEMORY.md at bottom and sorts remaining pages in reverse alphabetical order", () => {
    const input = [
      "posts/2003-08-27_03-00-59.md",
      "posts/2026-07-01_03-37-38.md",
      "MEMORY.md",
      "posts/2010-01-02_22-11-19.md",
    ];

    const sorted = sortPagePaths(input);

    expect(sorted).toEqual([
      "posts/2026-07-01_03-37-38.md",
      "posts/2010-01-02_22-11-19.md",
      "posts/2003-08-27_03-00-59.md",
      "MEMORY.md",
    ]);
  });
});

describe("prerender-dsd-shell script tag escaping", () => {
  it("escapes script tags, HTML comments, and special characters so HTML parsing does not truncate script elements", () => {
    const rawManifest = {
      pages: [
        {
          displayPath: "posts/script-test.md",
          content:
            "Here is a code post:\n<script type=\"module\">import 'https://unpkg.com/x-postpress-code@1.0/dist/x-postpress-code.js';</script>\n<!-- end -->",
        },
      ],
    };

    const manifestJson = JSON.stringify(rawManifest);
    const escapedJson = escapeJsonForHtmlScript(manifestJson);

    expect(escapedJson).not.toContain("<");
    expect(escapedJson).not.toContain(">");
    expect(escapedJson).not.toContain("/");
    expect(escapedJson).toContain("\\u003c");
    expect(escapedJson).toContain("\\u002f");

    const htmlHost =
      "<html><head></head><body><shadow-claw></shadow-claw></body></html>";
    const injectedHtml = injectStaticManifestScript(htmlHost, manifestJson);

    const scriptMatch = injectedHtml.match(
      /<script id="shadow-claw-static-manifest"[^>]*>([\s\S]*?)<\/script>/,
    );
    expect(scriptMatch).not.toBeNull();
    const scriptContent = scriptMatch![1];
    expect(scriptContent).not.toContain("</script>");

    const parsed = JSON.parse(scriptContent);
    expect(parsed).toEqual(rawManifest);
  });

  it("handles dollar signs ($1, $&, $') in manifest content safely during HTML replacement", () => {
    const rawManifest = {
      pages: [
        {
          displayPath: "posts/dollar-test.md",
          content: "Use str.replace(/foo/, '$1') or $& or $'",
        },
      ],
    };

    const manifestJson = JSON.stringify(rawManifest);
    const htmlHost = "<html><head></head><body></body></html>";
    const injectedHtml = injectStaticManifestScript(htmlHost, manifestJson);

    const scriptMatch = injectedHtml.match(
      /<script id="shadow-claw-static-manifest"[^>]*>([\s\S]*?)<\/script>/,
    );
    expect(scriptMatch).not.toBeNull();
    const parsed = JSON.parse(scriptMatch![1]);
    expect(parsed.pages[0].content).toBe(
      "Use str.replace(/foo/, '$1') or $& or $'",
    );
  });
});

describe("renderPageHtml frontmatter", () => {
  it("strips markdown frontmatter from body text and renders a frontmatter section", async () => {
    const markdown = [
      "---",
      'title: "On Developing Loops"',
      'slug: "on-developing-loops"',
      "---",
      "# Heading",
    ].join("\n");

    const rendered = await renderPageHtml(markdown, "page.md");

    expect(rendered).toContain("markdown-frontmatter");
    expect(rendered).toContain("data-frontmatter=");
    expect(rendered).toContain(
      "&quot;title&quot;: &quot;On Developing Loops&quot;",
    );
    expect(rendered).toContain("<h1>Heading</h1>");
    expect(rendered).not.toContain('slug: "on-developing-loops"');
  });

  it("preserves custom element blocks containing blank lines without wrapping in <p> or splitting <pre>", async () => {
    const markdown = [
      '<x-postpress-code type="javascript"><pre>(async () => {',
      "  const a = 1;",
      "",
      "  const b = 2;",
      "})();</pre></x-postpress-code>",
    ].join("\n");

    const rendered = await renderPageHtml(markdown, "page.md");
    expect(rendered).not.toContain("<p><x-postpress-code");
    expect(rendered).toContain(
      '<x-postpress-code type="javascript"><pre>(async () => {\n  const a = 1;\n\n  const b = 2;\n})();</pre></x-postpress-code>',
    );
  });
});

describe("pages DSD prerender parity", () => {
  it("injects page-header declarative shadow root and static title", () => {
    const pagesMarkup = [
      '<shadow-claw-page-header icon="📚" title="Pages">',
      '  <div slot="status" class="pages__status" data-pages-status></div>',
      "</shadow-claw-page-header>",
    ].join("\n");

    const pageHeaderTemplate = [
      '<header class="header">',
      '  <div class="header__main">',
      '    <h2 class="header__title"></h2>',
      '    <details class="header__actions-disclosure">',
      '      <summary class="header__actions-toggle">Actions</summary>',
      '      <div class="header__actions" id="header-actions-panel"></div>',
      "    </details>",
      "  </div>",
      "</header>",
    ].join("\n");

    const next = injectPageHeaderDsd(pagesMarkup, pageHeaderTemplate);

    expect(next).toContain("data-shadow-claw-page-header-dsd");
    expect(next).toContain('<h2 class="header__title">📚 Pages</h2>');
    expect(next).toContain('class="header__actions-disclosure" hidden');
    expect(next).toContain(
      'class="header__actions" id="header-actions-panel" hidden',
    );
  });

  it("renders status, selected path, both static lists, and rendered content", () => {
    const pagesTemplate = [
      '<shadow-claw-page-header icon="📚" title="Pages">',
      '  <div slot="status" class="pages__status" data-pages-status></div>',
      "</shadow-claw-page-header>",
      '<span class="pages__dropdown-selected" data-pages-dropdown-selected>Select a page...</span>',
      '<div class="pages__list" data-pages-list role="list"></div>',
      '<div class="pages__list" data-pages-list role="list"></div>',
      '<div class="pages__empty" data-pages-empty>empty</div>',
      '<div class="pages__rendered" data-pages-rendered hidden></div>',
    ].join("\n");

    const pageHeaderTemplate = [
      '<header class="header">',
      '  <div class="header__main">',
      '    <h2 class="header__title"></h2>',
      '    <details class="header__actions-disclosure">',
      '      <summary class="header__actions-toggle">Actions</summary>',
      '      <div class="header__actions" id="header-actions-panel"></div>',
      "    </details>",
      "  </div>",
      "</header>",
    ].join("\n");

    const next = applyStaticPagesContent(
      pagesTemplate,
      [{ displayPath: "MEMORY.md", absolutePath: null }],
      "<h1>Hello</h1>",
      pageHeaderTemplate,
    );

    expect(next).toContain("data-pages-status>1 saved page</div>");
    expect(next).toContain(
      '<span class="pages__dropdown-selected" data-pages-dropdown-selected>MEMORY.md</span>',
    );
    expect(next.match(/data-pages-list/g)).toHaveLength(2);
    expect(next.match(/pages__group-details/g)).toHaveLength(2);
    expect(next).toContain(
      '<div class="pages__empty" data-pages-empty hidden>',
    );
    expect(next).toContain(
      '<div class="pages__rendered" data-pages-rendered data-initial-path="MEMORY.md"><h1>Hello</h1></div>',
    );
  });

  it("stamps selected path when data-pages-dropdown-selected has internal whitespace or newlines, and stamps data-initial-path", () => {
    const pagesTemplateWithWhitespace = [
      '<shadow-claw-page-header icon="📚" title="Pages">',
      '  <div slot="status" class="pages__status" data-pages-status></div>',
      "</shadow-claw-page-header>",
      '<span class="pages__dropdown-selected"',
      "      data-pages-dropdown-selected",
      "      >Select a page...</span >",
      '<div class="pages__list" data-pages-list role="list"></div>',
      '<div class="pages__empty" data-pages-empty>empty</div>',
      '<div class="pages__rendered" data-pages-rendered hidden></div>',
    ].join("\n");

    const pageHeaderTemplate =
      '<header class="header"><h2 class="header__title"></h2></header>';

    const next = applyStaticPagesContent(
      pagesTemplateWithWhitespace,
      [{ displayPath: "index.html", absolutePath: null }],
      "<div>Home Content</div>",
      pageHeaderTemplate,
    );

    expect(next).toContain(
      '<span class="pages__dropdown-selected" data-pages-dropdown-selected>index.html</span>',
    );
    expect(next).toContain(
      '<div class="pages__rendered" data-pages-rendered data-initial-path="index.html"><div>Home Content</div></div>',
    );
  });

  it("ensures data-page-id='pages' container has the active class in DSD template so it renders without JavaScript", () => {
    const rawTemplate = [
      '<div class="main-content">',
      '  <div class="page" data-page-id="pages"></div>',
      '  <div class="page chat-page" data-page-id="chat"></div>',
      "</div>",
    ].join("\n");

    const host = "<shadow-claw-pages><p>SSR Content</p></shadow-claw-pages>";
    const dsd = buildShadowClawDsdTemplate(rawTemplate, host);

    expect(dsd).toContain('<div class="page active" data-page-id="pages">');
    expect(dsd).toContain(
      "<shadow-claw-pages><p>SSR Content</p></shadow-claw-pages>",
    );
  });

  it("handles minified class order (active page) and injects host content reliably", () => {
    const minifiedTemplate = [
      '<div class="main-content">',
      '  <div class="active page" data-page-id="pages"></div>',
      '  <div class="chat-page page" data-page-id="chat"></div>',
      "</div>",
    ].join("\n");

    const host = "<shadow-claw-pages><p>SSR Content</p></shadow-claw-pages>";
    const dsd = buildShadowClawDsdTemplate(minifiedTemplate, host);

    expect(dsd).toMatch(/<div\b[^>]*\bdata-page-id="pages"[^>]*>/i);
    expect(dsd).toContain(
      "<shadow-claw-pages><p>SSR Content</p></shadow-claw-pages>",
    );
    // Check both page and active classes are present
    const pagesDivMatch = dsd.match(/<div\b[^>]*\bdata-page-id="pages"[^>]*>/i);
    expect(pagesDivMatch?.[0]).toMatch(/class="[^"]*\bpage\b[^"]*"/i);
    expect(pagesDivMatch?.[0]).toMatch(/class="[^"]*\bactive\b[^"]*"/i);
  });

  it("buildShadowClawDsdTemplateWithoutPages removes active from pages regardless of class order", () => {
    const template = [
      '<nav><li class="active nav-item" data-page="pages">Pages</li><li class="nav-item" data-page="chat">Chat</li></nav>',
      '<div class="main-content">',
      '  <div class="active page" data-page-id="pages"></div>',
      '  <div class="chat-page page" data-page-id="chat"></div>',
      "</div>",
    ].join("\n");

    const dsd = buildShadowClawDsdTemplateWithoutPages(template);
    const pagesNavMatch = dsd.match(/<li\b[^>]*\bdata-page="pages"[^>]*>/i);
    expect(pagesNavMatch?.[0]).not.toMatch(/\bactive\b/);
    const pagesDivMatch = dsd.match(/<div\b[^>]*\bdata-page-id="pages"[^>]*>/i);
    expect(pagesDivMatch?.[0]).not.toMatch(/\bactive\b/);

    const chatNavMatch = dsd.match(/<li\b[^>]*\bdata-page="chat"[^>]*>/i);
    expect(chatNavMatch?.[0]).toMatch(/\bactive\b/);
    const chatDivMatch = dsd.match(/<div\b[^>]*\bdata-page-id="chat"[^>]*>/i);
    expect(chatDivMatch?.[0]).toMatch(/\bactive\b/);
  });
});

describe("normalizePrerenderPagesOption", () => {
  it("handles all input variations correctly", () => {
    expect(normalizePrerenderPagesOption("all")).toBe("all");
    expect(normalizePrerenderPagesOption("ALL")).toBe("all");
    expect(normalizePrerenderPagesOption("none")).toBe(0);
    expect(normalizePrerenderPagesOption("0")).toBe(0);
    expect(normalizePrerenderPagesOption(0)).toBe(0);
    expect(normalizePrerenderPagesOption("false")).toBe(0);
    expect(normalizePrerenderPagesOption(false)).toBe(0);
    expect(normalizePrerenderPagesOption("1")).toBe(1);
    expect(normalizePrerenderPagesOption(1)).toBe(1);
    expect(normalizePrerenderPagesOption("current")).toBe(1);
    expect(normalizePrerenderPagesOption("single")).toBe(1);
    expect(normalizePrerenderPagesOption(undefined)).toBe(1);
    expect(normalizePrerenderPagesOption("5")).toBe(5);
    expect(normalizePrerenderPagesOption(5)).toBe(5);
  });
});

describe("minifyDsdTemplateHtml", () => {
  it("flatly collapses whitespace and elements inside template shadowrootmode tags", () => {
    const input = [
      '<shadow-claw data-prerender-no-seed="true">',
      '  <template shadowrootmode="open" data-shadow-claw-dsd="true">',
      "    <style data-dsd-style>body { color: red; }</style>",
      '    <div class="app">',
      '      <header class="header">',
      '        <button aria-label="Open menu" id="menu-button">',
      "          <span>Menu</span>",
      "        </button>",
      "      </header>",
      "    </div>",
      "  </template>",
      "</shadow-claw>",
    ].join("\n");

    const result = minifyDsdTemplateHtml(input);

    expect(result).toContain(
      '<template shadowrootmode="open" data-shadow-claw-dsd="true"><style data-dsd-style>body { color: red; }</style><div class="app"><header class="header"><button aria-label="Open menu" id="menu-button"><span>Menu</span></button></header></div></template>',
    );
    expect(result).not.toContain('    <div class="app">');
    expect(result).not.toContain("\n    <header");
  });

  it("handles nested DSD templates correctly without truncating closing tags", () => {
    const input = [
      "<shadow-claw>",
      '  <template shadowrootmode="open" data-shadow-claw-dsd="true">',
      "    <style data-dsd-style>/* shadow-claw */</style>",
      '    <div class="app">',
      "      <shadow-claw-pages>",
      '        <template shadowrootmode="open" data-shadow-claw-pages-dsd="true">',
      "          <style data-dsd-style>/* pages */</style>",
      "          <shadow-claw-page-header>",
      '            <template shadowrootmode="open" data-shadow-claw-page-header-dsd="true">',
      "              <style data-dsd-style>/* header */</style>",
      '              <header class="header">',
      '                <h2 class="header__title">Pages</h2>',
      "              </header>",
      "            </template>",
      "          </shadow-claw-page-header>",
      '          <div class="pages__list">',
      '            <details class="pages__group-details" open>',
      '              <summary class="pages__group-label">Main</summary>',
      '              <div class="pages__group-pages">',
      '                <div class="pages__list-item active">',
      "                  <span>Item</span>",
      "                </div>",
      "              </div>",
      "            </details>",
      "          </div>",
      "        </template>",
      "      </shadow-claw-pages>",
      "    </div>",
      "    <shadow-claw-dialog>",
      "      <template>",
      '        <form method="dialog">',
      "          <h2>Confirm</h2>",
      "        </form>",
      "      </template>",
      "    </shadow-claw-dialog>",
      "  </template>",
      "</shadow-claw>",
    ].join("\n");

    const result = minifyDsdTemplateHtml(input);

    expect(result).toContain(
      '<template shadowrootmode="open" data-shadow-claw-page-header-dsd="true"><style data-dsd-style>/* header */</style><header class="header"><h2 class="header__title">Pages</h2></header></template>',
    );
    expect(result).toContain(
      '<template shadowrootmode="open" data-shadow-claw-pages-dsd="true"><style data-dsd-style>/* pages */</style><shadow-claw-page-header><template shadowrootmode="open" data-shadow-claw-page-header-dsd="true"><style data-dsd-style>/* header */</style><header class="header"><h2 class="header__title">Pages</h2></header></template></shadow-claw-page-header><div class="pages__list"><details class="pages__group-details" open><summary class="pages__group-label">Main</summary><div class="pages__group-pages"><div class="pages__list-item active"><span>Item</span></div></div></details></div></template>',
    );
    expect(result).toContain(
      '<shadow-claw-dialog><template><form method="dialog"><h2>Confirm</h2></form></template></shadow-claw-dialog>',
    );
    expect(result).toMatch(/<\/template>\s*<\/shadow-claw>$/);
  });

  it("safely preserves formatting and newlines inside <pre> code blocks", () => {
    const codeContent =
      "function hello() {\n    const a = 1;\n    return a;\n}";
    const input = [
      "<shadow-claw>",
      '  <template shadowrootmode="open" data-shadow-claw-dsd="true">',
      '    <div class="pages__rendered" data-pages-rendered>',
      `      <pre class="code"><code>${codeContent}</code></pre>`,
      "    </div>",
      "  </template>",
      "</shadow-claw>",
    ].join("\n");

    const result = minifyDsdTemplateHtml(input);

    expect(result).toContain(
      `<pre class="code"><code>${codeContent}</code></pre>`,
    );
    expect(result).toContain(
      '<div class="pages__rendered" data-pages-rendered>',
    );
  });

  it("handles null, undefined, and non-template html gracefully", () => {
    expect(minifyDsdTemplateHtml(null as unknown as string)).toBeNull();
    expect(
      minifyDsdTemplateHtml(undefined as unknown as string),
    ).toBeUndefined();
    expect(minifyDsdTemplateHtml("<div>hello</div>")).toBe("<div>hello</div>");
  });
});

describe("collectPageSources without a pages directory", () => {
  it("returns the built-in default pages", async () => {
    const sourcePath = path.join(
      os.tmpdir(),
      `sc-dsd-missing-pages-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    );

    const pages = await collectPageSources(sourcePath);

    expect(pages.map(({ displayPath }) => displayPath)).toEqual([
      "index.html",
      "MEMORY.md",
    ]);
    expect(
      pages.every(({ inlineContent }) => typeof inlineContent === "string"),
    ).toBe(true);
  });

  it("filters pages based on denyList and allowList", async () => {
    const tmpDir = path.join(
      os.tmpdir(),
      `sc-dsd-filter-test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    );
    const sourcePath = path.join(tmpDir, "pages/main");
    await mkdir(sourcePath, { recursive: true });
    await writeFile(
      path.join(sourcePath, "index.html"),
      "<h1>Home</h1>",
      "utf8",
    );
    await writeFile(
      path.join(sourcePath, "sidebar.html"),
      "<div>Sidebar</div>",
      "utf8",
    );
    await writeFile(path.join(sourcePath, "post1.md"), "# Post 1", "utf8");

    // Default: both blank/empty -> all 3 pages included
    const allPages = await collectPageSources(sourcePath, "desc", {
      allowList: [],
      denyList: [],
    });
    expect(allPages.map((p) => p.displayPath).sort()).toEqual([
      "index.html",
      "post1.md",
      "sidebar.html",
    ]);

    // Deny pages/main/sidebar.html
    const deniedPages = await collectPageSources(sourcePath, "desc", {
      denyList: ["pages/main/sidebar.html"],
    });
    expect(deniedPages.map((p) => p.displayPath).sort()).toEqual([
      "index.html",
      "post1.md",
    ]);

    // AllowList only post1.md
    const allowedOnly = await collectPageSources(sourcePath, "desc", {
      allowList: ["post1.md"],
    });
    expect(allowedOnly.map((p) => p.displayPath)).toEqual(["post1.md"]);

    await rm(tmpDir, { recursive: true, force: true });
  });
});

describe("prerenderDsdShell purge flag pages", () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = path.join(
      os.tmpdir(),
      `sc-dsd-purge-test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    );
    await mkdir(tmpDir, { recursive: true });
  });

  afterEach(async () => {
    await rm(tmpDir, { recursive: true, force: true });
  });

  it("excludes purge flag page from DSD pages list and rendered HTML while populating preRenderedStaticPages and purgeId in static manifest", async () => {
    const publicDir = path.join(tmpDir, "dist/public");
    const indexPath = path.join(publicDir, "index.html");
    const sourcePath = path.join(tmpDir, "pages/main");

    await mkdir(path.join(publicDir, "components/shadow-claw"), {
      recursive: true,
    });
    await mkdir(path.join(publicDir, "components/shadow-claw-pages"), {
      recursive: true,
    });
    await mkdir(path.join(publicDir, "components/shadow-claw-page-header"), {
      recursive: true,
    });
    await mkdir(sourcePath, { recursive: true });

    await writeFile(
      indexPath,
      '<!doctype html><html><head><base href="/"><title>ShadowClaw</title></head><body><shadow-claw></shadow-claw></body></html>',
      "utf8",
    );
    await writeFile(
      path.join(publicDir, "components/shadow-claw/shadow-claw.html"),
      '<template><div class="app"><shadow-claw-pages></shadow-claw-pages></div></template>',
      "utf8",
    );
    await writeFile(
      path.join(
        publicDir,
        "components/shadow-claw-pages/shadow-claw-pages.html",
      ),
      '<template><div class="pages__list" data-pages-list role="list"></div><div class="pages__rendered" data-pages-rendered hidden></div><div class="pages__empty" data-pages-empty></div><shadow-claw-page-header title="Pages"></shadow-claw-page-header></template>',
      "utf8",
    );
    await writeFile(
      path.join(
        publicDir,
        "components/shadow-claw-page-header/shadow-claw-page-header.html",
      ),
      '<template><header class="header"><h2 class="header__title"></h2><details class="header__actions-disclosure"></details><div class="header__actions" id="header-actions-panel"></div></header></template>',
      "utf8",
    );

    // 1. Regular post
    await writeFile(
      path.join(sourcePath, "post.md"),
      '---\ntitle: "My First Post"\nslug: "my-first-post"\n---\n# My First Post Content',
      "utf8",
    );

    // 2. Memory reset / purge flag page
    await writeFile(
      path.join(sourcePath, "MEMORY.md"),
      '---\ntitle: "MEMORY"\ncreated: "0000-01-01T00:00:00Z"\nupdated: "0000-01-01T00:00:00Z"\nslug: "shadow-claw--purge-pages"\npurge-id: "build-test-999"\n---\n',
      "utf8",
    );

    await prerenderDsdShell({
      indexPath,
      sourcePath,
      publicDir,
      prerenderPages: "all",
      silent: true,
    });

    const outputHtml = await readFile(indexPath, "utf8");

    // Must NOT contain MEMORY.md in pages list or as rendered page
    expect(outputHtml).not.toContain("shadow-claw--purge-pages");
    expect(outputHtml).not.toContain("MEMORY.md");
    expect(outputHtml).toContain("My First Post");
    expect(outputHtml).toContain("My First Post Content");

    // Static manifest script tag in index.html
    const scriptMatch = outputHtml.match(
      /<script id="shadow-claw-static-manifest"[^>]*>([\s\S]*?)<\/script>/,
    );
    expect(scriptMatch).not.toBeNull();
    const embeddedManifest = JSON.parse(scriptMatch![1]);

    // Pages array must only contain the real post, not the purge page
    expect(embeddedManifest.pages).toHaveLength(1);
    expect(embeddedManifest.pages[0].displayPath).toBe("post.md");
    expect(embeddedManifest.purgeId).toBe("build-test-999");
    expect(embeddedManifest.preRenderedStaticPages["br-main"]).toBeDefined();

    // static-main-manifest.json
    const manifestPath = path.join(publicDir, "static-main-manifest.json");
    const manifestJson = JSON.parse(await readFile(manifestPath, "utf8"));
    expect(manifestJson.pages).toHaveLength(1);
    expect(manifestJson.pages[0].displayPath).toBe("post.md");
    expect(manifestJson.purgeId).toBe("build-test-999");
    expect(manifestJson.preRenderedStaticPages["br-main"]).toBeDefined();
  });

  it("collects and bundles npx skills flat layout (.agents/skills/<name>) and symlinked skills alongside .agents/skills/main/<name>", async () => {
    const { symlink } = await import("node:fs/promises");
    const publicDir = path.join(tmpDir, "dist/public");
    const indexPath = path.join(publicDir, "index.html");
    const sourcePath = path.join(tmpDir, "pages/main");

    await mkdir(path.join(publicDir, "components/shadow-claw"), {
      recursive: true,
    });
    await mkdir(path.join(publicDir, "components/shadow-claw-pages"), {
      recursive: true,
    });
    await mkdir(path.join(publicDir, "components/shadow-claw-page-header"), {
      recursive: true,
    });
    await mkdir(sourcePath, { recursive: true });

    await writeFile(
      indexPath,
      '<!doctype html><html><head><base href="/"><title>ShadowClaw</title></head><body><shadow-claw></shadow-claw></body></html>',
      "utf8",
    );
    await writeFile(
      path.join(publicDir, "components/shadow-claw/shadow-claw.html"),
      '<template><div class="app"><shadow-claw-pages></shadow-claw-pages></div></template>',
      "utf8",
    );
    await writeFile(
      path.join(
        publicDir,
        "components/shadow-claw-pages/shadow-claw-pages.html",
      ),
      '<template><div class="pages__list" data-pages-list role="list"></div><div class="pages__rendered" data-pages-rendered hidden></div><div class="pages__empty" data-pages-empty></div><shadow-claw-page-header title="Pages"></shadow-claw-page-header></template>',
      "utf8",
    );
    await writeFile(
      path.join(
        publicDir,
        "components/shadow-claw-page-header/shadow-claw-page-header.html",
      ),
      '<template><header class="header"><h2 class="header__title"></h2><details class="header__actions-disclosure"></details><div class="header__actions" id="header-actions-panel"></div></header></template>',
      "utf8",
    );
    await writeFile(path.join(sourcePath, "post.md"), "# Hello", "utf8");

    // 1. Standard ShadowClaw skill in .agents/skills/main/main-skill
    const mainSkillDir = path.join(
      tmpDir,
      ".agents",
      "skills",
      "main",
      "main-skill",
    );
    await mkdir(mainSkillDir, { recursive: true });
    await writeFile(
      path.join(mainSkillDir, "SKILL.md"),
      "---\nname: main-skill\ndescription: Main skill\n---\nMain body",
      "utf8",
    );

    // 2. Flat npx skills skill in .agents/skills/npx-skill with companion file
    const npxSkillDir = path.join(tmpDir, ".agents", "skills", "npx-skill");
    await mkdir(path.join(npxSkillDir, "references"), { recursive: true });
    await writeFile(
      path.join(npxSkillDir, "SKILL.md"),
      "---\nname: npx-skill\ndescription: Installed via npx skills\n---\nNPX body",
      "utf8",
    );
    await writeFile(
      path.join(npxSkillDir, "references", "doc.md"),
      "# Companion Doc",
      "utf8",
    );

    // 3. Symlinked skill in .agents/skills/linked-skill
    const externalDir = path.join(tmpDir, "external-pkg", "linked-skill");
    await mkdir(externalDir, { recursive: true });
    await writeFile(
      path.join(externalDir, "SKILL.md"),
      "---\nname: linked-skill\ndescription: Symlinked skill\n---\nLinked body",
      "utf8",
    );
    await symlink(
      externalDir,
      path.join(tmpDir, ".agents", "skills", "linked-skill"),
      "dir",
    );

    await prerenderDsdShell({
      indexPath,
      sourcePath,
      publicDir,
      prerenderPages: 1,
      silent: true,
    });

    const manifestPath = path.join(publicDir, "static-main-manifest.json");
    const manifestJson = JSON.parse(await readFile(manifestPath, "utf8"));
    const skillDisplayPaths = (manifestJson.skills || []).map(
      (s: any) => s.displayPath,
    );
    expect(skillDisplayPaths).toEqual([
      "linked-skill/SKILL.md",
      "main-skill/SKILL.md",
      "npx-skill/references/doc.md",
      "npx-skill/SKILL.md",
    ]);

    // Verify files were also written to dist/public/skills/main/
    const bundledNpxSkill = await readFile(
      path.join(publicDir, "skills/main/npx-skill/SKILL.md"),
      "utf8",
    );
    expect(bundledNpxSkill).toContain("name: npx-skill");
    const bundledLinkedSkill = await readFile(
      path.join(publicDir, "skills/main/linked-skill/SKILL.md"),
      "utf8",
    );
    expect(bundledLinkedSkill).toContain("name: linked-skill");
  });

  describe("prerender helper functions", () => {
    it("parses YAML frontmatter from page content", () => {
      const src = "---\ntitle: Hello\n---\n# Content";
      const res = parsePageFrontmatter(src);
      expect(res.data.title).toBe("Hello");
      expect(res.content.trim()).toBe("# Content");
    });

    it("extracts template content and throws on missing template", () => {
      const html = "<template><div>Hello</div></template>";
      expect(extractTemplateContent(html)).toBe("<div>Hello</div>");
      expect(() => extractTemplateContent("<div>No template</div>")).toThrow(
        "Template wrapper not found",
      );
    });

    it("identifies page files by extension", () => {
      expect(isPageFile("index.md")).toBe(true);
      expect(isPageFile("page.html")).toBe(true);
      expect(isPageFile("script.js")).toBe(false);
    });

    it("applies sidebar visibility config to template", () => {
      const tpl =
        '<li class="nav-item" data-page="chat">Chat</li><li class="nav-item" data-page="files">Files</li><shadow-claw-conversations></shadow-claw-conversations>';
      const modified = applySidebarVisibilityToTemplate(tpl, {
        chatHidden: true,
      });
      expect(modified).toContain('data-page="chat" hidden aria-hidden="true"');
      expect(modified).toContain(
        '<shadow-claw-conversations hidden aria-hidden="true">',
      );
      expect(modified).not.toContain('data-page="files" hidden');
    });

    it("minifies DSD template HTML removing excess whitespace and comments", () => {
      const html =
        '<template shadowrootmode="open">\n<div>\n  <span>Text</span>\n</div>\n</template>';
      const minified = minifyDsdTemplateHtml(html);
      expect(minified).toBe(
        '<template shadowrootmode="open"><div><span>Text</span></div></template>',
      );
    });

    it("renders theme stylesheet href as a clean relative path without leading slash", async () => {
      const publicDir = path.join(tmpDir, "dist/public");
      const indexPath = path.join(publicDir, "index.html");
      const sourcePath = path.join(tmpDir, "pages/main");

      await mkdir(path.join(publicDir, "components/shadow-claw"), {
        recursive: true,
      });
      await mkdir(path.join(publicDir, "components/shadow-claw-pages"), {
        recursive: true,
      });
      await mkdir(path.join(publicDir, "components/shadow-claw-page-header"), {
        recursive: true,
      });
      await mkdir(sourcePath, { recursive: true });

      await writeFile(
        indexPath,
        '<!doctype html><html><head><base href="/repo/"><title>Test</title></head><body><shadow-claw></shadow-claw></body></html>',
        "utf8",
      );
      await writeFile(
        path.join(publicDir, "components/shadow-claw/shadow-claw.html"),
        '<template><div class="app"><shadow-claw-pages></shadow-claw-pages></div></template>',
        "utf8",
      );
      await writeFile(
        path.join(
          publicDir,
          "components/shadow-claw-pages/shadow-claw-pages.html",
        ),
        '<template><div class="pages"></div></template>',
        "utf8",
      );
      await writeFile(
        path.join(
          publicDir,
          "components/shadow-claw-page-header/shadow-claw-page-header.html",
        ),
        '<template><header class="header"></header></template>',
        "utf8",
      );
      await writeFile(path.join(sourcePath, "index.md"), "# Welcome", "utf8");

      await prerenderDsdShell({
        indexPath,
        sourcePath,
        publicDir,
        siteConfig: {
          theme: {
            stylesheet: "/pages/main/theme.css",
          },
        },
      });

      const outputHtml = await readFile(indexPath, "utf8");
      expect(outputHtml).toContain(
        'data-theme-stylesheet="true" href="pages/main/theme.css"',
      );
      expect(outputHtml).not.toContain('href="/pages/main/theme.css"');
    });
  });

  describe("inlineCriticalAssets", () => {
    let tempDir: string;

    beforeEach(async () => {
      tempDir = await mkdtemp(path.join(os.tmpdir(), "sc-inline-critical-"));
      await writeFile(
        path.join(tempDir, "index.css"),
        "body { margin: 0; }",
        "utf8",
      );
      await writeFile(
        path.join(tempDir, "theme-init.js"),
        "console.log('theme');",
        "utf8",
      );
      await mkdir(path.join(tempDir, "service-worker"), { recursive: true });
      await writeFile(
        path.join(tempDir, "service-worker/init.js"),
        "console.log('sw');",
        "utf8",
      );
    });

    afterEach(async () => {
      await rm(tempDir, { recursive: true, force: true });
    });

    const sampleHtml = [
      "<!doctype html>",
      "<html>",
      "<head>",
      '  <link rel="stylesheet" href="index.css" />',
      '  <script src="theme-init.js"></script>',
      "</head>",
      "<body>",
      '  <script type="module" src="service-worker/init.js"></script>',
      "</body>",
      "</html>",
    ].join("\n");

    it("inlines critical assets when isProduction is true", async () => {
      const result = await inlineCriticalAssets(sampleHtml, tempDir, {
        isProduction: true,
      });
      expect(result).toContain("<style>body { margin: 0; }</style>");
      expect(result).toContain("<script>console.log('theme');</script>");
      expect(result).toContain(
        "<script type=\"module\">console.log('sw');</script>",
      );
      expect(result).not.toContain('href="index.css"');
      expect(result).not.toContain('src="theme-init.js"');
      expect(result).not.toContain('src="service-worker/init.js"');
    });

    it("does not inline critical assets when isProduction is false", async () => {
      const result = await inlineCriticalAssets(sampleHtml, tempDir, {
        isProduction: false,
      });
      expect(result).toBe(sampleHtml);
    });

    it("does not inline critical assets when singleFile is true even in production", async () => {
      const result = await inlineCriticalAssets(sampleHtml, tempDir, {
        isProduction: true,
        singleFile: true,
      });
      expect(result).toBe(sampleHtml);
    });

    it("injects modulepreload link tags for index.js and its imported chunks in production", async () => {
      await writeFile(
        path.join(tempDir, "index.js"),
        'import { foo } from "./chunk-core.js";\nimport("./shadow-claw-chunk.js");',
        "utf8",
      );
      await writeFile(
        path.join(tempDir, "chunk-core.js"),
        'export const foo = "bar";',
        "utf8",
      );
      await writeFile(
        path.join(tempDir, "shadow-claw-chunk.js"),
        'console.log("shell");',
        "utf8",
      );

      const result = await inlineCriticalAssets(sampleHtml, tempDir, {
        isProduction: true,
      });
      expect(result).toContain('<link rel="modulepreload" href="index.js" />');
      expect(result).toContain(
        '<link rel="modulepreload" href="chunk-core.js" />',
      );
      expect(result).toContain(
        '<link rel="modulepreload" href="shadow-claw-chunk.js" />',
      );
    });

    it("injects modulepreload link tags for minified imports, re-exports, and template literal imports", async () => {
      await writeFile(
        path.join(tempDir, "index.js"),
        'import{A,B}from"./min-a.js";export{C}from"./min-b.js";async function load(){await import(`./min-c.js`);}',
        "utf8",
      );
      await writeFile(
        path.join(tempDir, "min-a.js"),
        "export const A=1,B=2;",
        "utf8",
      );
      await writeFile(
        path.join(tempDir, "min-b.js"),
        "export const C=3;",
        "utf8",
      );
      await writeFile(
        path.join(tempDir, "min-c.js"),
        "export const D=4;",
        "utf8",
      );

      const result = await inlineCriticalAssets(sampleHtml, tempDir, {
        isProduction: true,
      });
      expect(result).toContain('<link rel="modulepreload" href="min-a.js" />');
      expect(result).toContain('<link rel="modulepreload" href="min-b.js" />');
      expect(result).toContain('<link rel="modulepreload" href="min-c.js" />');
    });

    it("inlines small local stylesheets and skips external or print stylesheets", async () => {
      await mkdir(path.join(tempDir, "pages/main"), { recursive: true });
      await writeFile(
        path.join(tempDir, "pages/main/theme.css"),
        "/* theme comment */\n:root {\n  --color: #333;\n}\n",
        "utf8",
      );
      const htmlWithStyles = [
        "<!doctype html>",
        "<html>",
        "<head>",
        '  <link rel="stylesheet" href="index.css" />',
        '  <link rel="stylesheet" href="pages/main/theme.css" />',
        '  <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter" media="print" />',
        '  <link rel="stylesheet" href="https://example.com/ext.css" />',
        "</head>",
        "<body></body>",
        "</html>",
      ].join("\n");

      const result = await inlineCriticalAssets(htmlWithStyles, tempDir, {
        isProduction: true,
      });
      expect(result).toContain(
        '<style data-inlined-stylesheet="pages/main/theme.css">:root { --color: #333; }</style>',
      );
      expect(result).not.toContain('href="pages/main/theme.css"');
      expect(result).toContain('href="https://example.com/ext.css"');
      expect(result).toContain("fonts.googleapis.com");
    });

    it("does not emit modulepreload tags for lazy opt-in or dynamic shell chunks", async () => {
      await writeFile(
        path.join(tempDir, "index.js"),
        'import { boot } from "./shadow-claw-app.js";\nawait import("./e2e-bridge-abc123.js");\nboot();',
        "utf8",
      );
      await writeFile(
        path.join(tempDir, "shadow-claw-app.js"),
        'import { core } from "./chunk-core.js";\nexport function boot(){ import("./transformers-xyz789.js"); return core; }',
        "utf8",
      );
      await writeFile(
        path.join(tempDir, "chunk-core.js"),
        "export const core = 1;",
        "utf8",
      );

      const result = await inlineCriticalAssets(sampleHtml, tempDir, {
        isProduction: true,
      });
      expect(result).toContain('<link rel="modulepreload" href="index.js" />');
      expect(result).toContain(
        '<link rel="modulepreload" href="shadow-claw-app.js" />',
      );
      expect(result).toContain(
        '<link rel="modulepreload" href="chunk-core.js" />',
      );
      expect(result).not.toContain("e2e-bridge-abc123.js");
      expect(result).not.toContain("transformers-xyz789.js");
    });

    it("auto-injects LCP image preload for hero img inside picture or standalone", async () => {
      const htmlWithPicture = [
        "<!doctype html>",
        "<html>",
        "<head>",
        '  <link rel="stylesheet" href="index.css" />',
        "</head>",
        "<body>",
        "  <picture>",
        '    <source srcset="/hero-320.webp 320w, /hero.webp 640w" sizes="100vw" type="image/webp" />',
        '    <img src="/hero.jpg" alt="Hero" fetchpriority="high" />',
        "  </picture>",
        "</body>",
        "</html>",
      ].join("\n");

      const pictureResult = await inlineCriticalAssets(
        htmlWithPicture,
        tempDir,
        {
          isProduction: true,
        },
      );
      expect(pictureResult).toContain(
        '<link rel="preload" as="image" imagesrcset="/hero-320.webp 320w, /hero.webp 640w" imagesizes="100vw" type="image/webp" fetchpriority="high" />',
      );

      const htmlWithStandalone = [
        "<!doctype html>",
        "<html>",
        "<head></head>",
        "<body>",
        '  <img src="/banner.webp" alt="Banner" fetchpriority="high" />',
        "</body>",
        "</html>",
      ].join("\n");

      const standaloneResult = await inlineCriticalAssets(
        htmlWithStandalone,
        tempDir,
        { isProduction: true },
      );
      expect(standaloneResult).toContain(
        '<link rel="preload" as="image" href="/banner.webp" fetchpriority="high" />',
      );
    });

    it("leaves oversized, missing, or traversal stylesheet hrefs untouched", async () => {
      await writeFile(
        path.join(tempDir, "large.css"),
        `body { content: "${"a".repeat(25 * 1024)}"; }`,
        "utf8",
      );
      const htmlEdgeCases = [
        "<!doctype html>",
        "<html>",
        "<head>",
        '  <link rel="stylesheet" href="index.css" />',
        '  <link rel="stylesheet" href="large.css" />',
        '  <link rel="stylesheet" href="missing.css" />',
        '  <link rel="stylesheet" href="../outside.css" />',
        "</head>",
        "<body></body>",
        "</html>",
      ].join("\n");

      const result = await inlineCriticalAssets(htmlEdgeCases, tempDir, {
        isProduction: true,
      });
      expect(result).toContain('href="large.css"');
      expect(result).toContain('href="missing.css"');
      expect(result).toContain('href="../outside.css"');
      expect(result).not.toContain("data-inlined-stylesheet");
    });

    it("skips LCP image preload when already present, data URI, or only inside script tags", async () => {
      const alreadyPreloaded =
        '<!doctype html><html><head><link rel="preload" as="image" href="/existing.webp" /></head><body><img src="/hero.webp" fetchpriority="high" /></body></html>';
      expect(
        await inlineCriticalAssets(alreadyPreloaded, tempDir, {
          isProduction: true,
        }),
      ).not.toContain('href="/hero.webp"');

      const dataUriHero =
        '<!doctype html><html><head></head><body><img src="data:image/png;base64,AAAA" fetchpriority="high" /></body></html>';
      expect(
        await inlineCriticalAssets(dataUriHero, tempDir, {
          isProduction: true,
        }),
      ).not.toContain('rel="preload"');

      const scriptOnlyHero =
        '<!doctype html><html><head></head><body><script>var h = \'<img src="/fake.webp" fetchpriority="high">\';</script></body></html>';
      expect(
        await inlineCriticalAssets(scriptOnlyHero, tempDir, {
          isProduction: true,
        }),
      ).not.toContain('href="/fake.webp"');
    });
  });

  describe("OKF knowledge manifest collection", () => {
    it("includes .agents/knowledge files in static-main-manifest.json and skips hidden entries", async () => {
      const publicDir = path.join(tmpDir, "dist/public");
      const indexPath = path.join(publicDir, "index.html");
      const sourcePath = path.join(tmpDir, "pages/main");
      const knowledgeDir = path.join(tmpDir, ".agents/knowledge");

      await mkdir(path.join(publicDir, "components/shadow-claw"), {
        recursive: true,
      });
      await mkdir(path.join(publicDir, "components/shadow-claw-pages"), {
        recursive: true,
      });
      await mkdir(path.join(publicDir, "components/shadow-claw-page-header"), {
        recursive: true,
      });
      await mkdir(sourcePath, { recursive: true });
      await mkdir(path.join(knowledgeDir, ".hidden"), { recursive: true });
      await mkdir(path.join(knowledgeDir, "concepts"), { recursive: true });

      await writeFile(
        indexPath,
        '<!doctype html><html><head><base href="/"><title>ShadowClaw</title></head><body><shadow-claw></shadow-claw></body></html>',
        "utf8",
      );
      await writeFile(
        path.join(publicDir, "components/shadow-claw/shadow-claw.html"),
        '<template><div class="app"><shadow-claw-pages></shadow-claw-pages></div></template>',
        "utf8",
      );
      await writeFile(
        path.join(
          publicDir,
          "components/shadow-claw-pages/shadow-claw-pages.html",
        ),
        '<template><div class="pages__list" data-pages-list role="list"></div><div class="pages__rendered" data-pages-rendered hidden></div><div class="pages__empty" data-pages-empty></div><shadow-claw-page-header title="Pages"></shadow-claw-page-header></template>',
        "utf8",
      );
      await writeFile(
        path.join(
          publicDir,
          "components/shadow-claw-page-header/shadow-claw-page-header.html",
        ),
        '<template><header class="header"><h2 class="header__title"></h2><details class="header__actions-disclosure"></details><div class="header__actions" id="header-actions-panel"></div></header></template>',
        "utf8",
      );
      await writeFile(path.join(sourcePath, "post.md"), "# Hello", "utf8");
      await writeFile(
        path.join(knowledgeDir, "index.md"),
        '---\nokf_version: "0.3"\n---\n# KB\n',
        "utf8",
      );
      await writeFile(
        path.join(knowledgeDir, "concepts/arch.md"),
        "---\ntype: architecture\n---\n# Arch\n",
        "utf8",
      );
      await writeFile(
        path.join(knowledgeDir, ".hidden/secret.md"),
        "secret",
        "utf8",
      );

      await prerenderDsdShell({
        indexPath,
        sourcePath,
        publicDir,
        prerenderPages: "all",
        silent: true,
      });

      const manifest = JSON.parse(
        await readFile(
          path.join(publicDir, "static-main-manifest.json"),
          "utf8",
        ),
      );
      expect(manifest.knowledge).toEqual([
        {
          displayPath: "concepts/arch.md",
          content: expect.stringContaining("type: architecture"),
        },
        {
          displayPath: "index.md",
          content: expect.stringContaining('okf_version: "0.3"'),
        },
      ]);

      // Respects okf.seedWorkspace: false
      await prerenderDsdShell({
        indexPath,
        sourcePath,
        publicDir,
        prerenderPages: "all",
        silent: true,
        siteConfig: { okf: { seedWorkspace: false } },
      } as any);
      const suppressedManifest = JSON.parse(
        await readFile(
          path.join(publicDir, "static-main-manifest.json"),
          "utf8",
        ),
      );
      expect(suppressedManifest.knowledge).toBeUndefined();
    });
  });
});
