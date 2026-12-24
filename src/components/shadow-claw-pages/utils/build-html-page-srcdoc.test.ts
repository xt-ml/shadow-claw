import { buildHtmlPageSrcdoc } from "./build-html-page-srcdoc.js";
import { setAllowedCustomElements } from "../../../security/custom-element-security.js";

describe("buildHtmlPageSrcdoc", () => {
  afterEach(() => {
    const existing = document.getElementById("shadow-claw-site-config");
    if (existing) {
      existing.remove();
    }
  });

  it("builds complete HTML srcdoc with CSP, base href, scripts, and safe content", async () => {
    const html = await buildHtmlPageSrcdoc({
      content: "<h1>Hello World</h1>",
      filePath: "index.html",
      searchParams: "?foo=bar",
      groupId: "main",
      origin: "http://localhost:3000",
      resolveRelativeImagesInHtmlFn: async (c) => c,
    });

    expect(html).toContain("<!doctype html>");
    expect(html).toContain('<meta http-equiv="Content-Security-Policy"');
    expect(html).toContain("iframe-storage-bridge.js");
    expect(html).toContain("file-viewer-preview-bridge.js");
    expect(html).not.toContain(
      '<script src="/assets/iframe-storage-bridge.js"',
    );
    expect(html).not.toContain(
      '<script src="/assets/file-viewer-preview-bridge.js"',
    );
    expect(html).toMatch(
      /<script nonce="[a-f0-9]+">[\s\S]*?iframe-storage-bridge\.js/,
    );
    expect(html).toMatch(
      /<script nonce="[a-f0-9]+">[\s\S]*?file-viewer-preview-bridge\.js/,
    );
    expect(html).toContain("foo=bar");
    expect(html).not.toContain('<link rel="stylesheet" href="/theme.css">');
    expect(html).toMatch(/<body class="(light|dark)-mode">/);
  });

  it("preserves approved custom elements in srcdoc", async () => {
    setAllowedCustomElements(["block-garden"]);
    const html = await buildHtmlPageSrcdoc({
      content:
        '<block-garden id="live-block-garden" data-no-nav></block-garden>',
      filePath: "index.html",
      groupId: "main",
      origin: "http://localhost:3000",
    });

    expect(html).toContain("<block-garden");
    expect(html).toContain('id="live-block-garden"');
  });

  it("includes theme stylesheet link when configured in site config", async () => {
    const script = document.createElement("script");
    script.id = "shadow-claw-site-config";
    script.type = "application/json";
    script.textContent = JSON.stringify({
      theme: { stylesheet: "pages/main/theme.css" },
    });
    document.head.appendChild(script);

    const html = await buildHtmlPageSrcdoc({
      content: "<p>Themed content</p>",
      filePath: "index.html",
      groupId: "main",
      origin: "http://localhost:3000",
    });

    expect(html).toContain(
      '<link rel="stylesheet" href="/pages/main/theme.css">',
    );
  });

  it("does not inject custom element scripts when page content does not contain custom elements", async () => {
    setAllowedCustomElements(["block-garden"]);
    const script = document.createElement("script");
    script.id = "shadow-claw-site-config";
    script.type = "application/json";
    script.textContent = JSON.stringify({
      customElements: {
        allowedElements: ["block-garden"],
        scripts: ["pages/main/block-garden.js"],
      },
    });
    document.head.appendChild(script);

    const html = await buildHtmlPageSrcdoc({
      content: "<p>Just plain text without custom elements</p>",
      filePath: "index.html",
      groupId: "main",
      origin: "http://localhost:3000",
    });

    expect(html).not.toContain('<script type="module" src="/block-garden.js"');
  });

  it("injects custom element scripts when page content contains custom elements", async () => {
    setAllowedCustomElements(["block-garden"]);
    const script = document.createElement("script");
    script.id = "shadow-claw-site-config";
    script.type = "application/json";
    script.textContent = JSON.stringify({
      customElements: {
        allowedElements: ["block-garden"],
        scripts: ["pages/main/block-garden.js"],
      },
    });
    document.head.appendChild(script);

    const html = await buildHtmlPageSrcdoc({
      content: '<block-garden id="game"></block-garden>',
      filePath: "index.html",
      groupId: "main",
      origin: "http://localhost:3000",
    });

    expect(html).toContain('src="/block-garden.js"');
  });

  it("excludes global scripts from being injected into srcdoc", async () => {
    setAllowedCustomElements(["feed-scroller"]);
    const script = document.createElement("script");
    script.id = "shadow-claw-site-config";
    script.type = "application/json";
    script.textContent = JSON.stringify({
      customElements: {
        allowedElements: ["feed-scroller"],
        scripts: [
          {
            src: "pages/main/assets/feed-scroller.js",
            global: true,
          },
        ],
      },
    });
    document.head.appendChild(script);

    const html = await buildHtmlPageSrcdoc({
      content: '<feed-scroller id="feed"></feed-scroller>',
      filePath: "index.html",
      groupId: "main",
      origin: "http://localhost:3000",
    });

    expect(html).not.toMatch(
      /<script\b[^>]*src=["'][^"']*feed-scroller\.js["']/,
    );
  });

  it("injects a nonce-gated absolute importmap into srcdoc when custom element scripts are injected", async () => {
    setAllowedCustomElements(["block-garden"]);
    const script = document.createElement("script");
    script.id = "shadow-claw-site-config";
    script.type = "application/json";
    script.textContent = JSON.stringify({
      customElements: {
        allowedElements: ["block-garden"],
        scripts: ["pages/main/block-garden.js"],
      },
    });
    document.head.appendChild(script);

    const html = await buildHtmlPageSrcdoc({
      content: '<block-garden id="game"></block-garden>',
      filePath: "index.html",
      groupId: "main",
      origin: "http://localhost:8888",
    });

    const importMapMatch = html.match(
      /<script type="importmap" nonce="([a-f0-9]+)">([\s\S]*?)<\/script>/,
    );
    expect(importMapMatch).not.toBeNull();
    const parsedMap = JSON.parse(importMapMatch![2]);
    expect(parsedMap.imports["shadow-claw"]).toBe(
      "http://localhost:8888/lib/index.js",
    );
    expect(parsedMap.imports["shadow-claw/signals"]).toBe(
      "http://localhost:8888/lib/utils/signals.js",
    );
    expect(
      parsedMap.imports["shadow-claw/components/shadow-claw-status-bar"],
    ).toBe("http://localhost:8888/lib/components/shadow-claw-status-bar.js");
    expect(parsedMap.imports["shadow-claw/utils/page-swipe-guard"]).toBe(
      "http://localhost:8888/lib/utils/page-swipe-guard.js",
    );
    expect(parsedMap.imports["shadow-claw/utils/workbench-fullscreen"]).toBe(
      "http://localhost:8888/lib/utils/workbench-fullscreen.js",
    );
    expect(parsedMap.imports["shadow-claw/utils/workspace-fs"]).toBe(
      "http://localhost:8888/lib/utils/workspace-fs.js",
    );
    expect(parsedMap.imports["shadow-claw/utils/tool-adapter-bridge"]).toBe(
      "http://localhost:8888/lib/utils/tool-adapter-bridge.js",
    );
    expect(html.indexOf('<script type="importmap"')).toBeLessThan(
      html.indexOf('<script type="module"'),
    );
  });

  it("preserves query-only kiosk re-entry links in srcdoc HTML", async () => {
    const html = await buildHtmlPageSrcdoc({
      content: '<p><a href="?kiosk=1" target="_top">Launch LibreOffice</a></p>',
      filePath: "index.html",
      groupId: "br:main",
      origin: "https://xt-ml.github.io",
    });

    expect(html).toContain('href="?kiosk=1"');
    expect(html).toContain('target="_top"');
    expect(html).not.toContain("/files/main/?kiosk=1");
    expect(html).not.toContain("/files/br%3Amain/?kiosk=1");
  });

  it("injects bluesky-thread import only when Bluesky is enabled in site config", async () => {
    const content =
      '<shadow-claw-bluesky-thread uri="at://did:plc:ewvi7nxzyoun6zhxrhs64oiz/app.bsky.feed.post/3abc"></shadow-claw-bluesky-thread>';

    const disabledHtml = await buildHtmlPageSrcdoc({
      content,
      filePath: "index.html",
      groupId: "main",
      origin: "https://infinitym.ca",
    });
    expect(disabledHtml).not.toContain(
      'import("shadow-claw/components/shadow-claw-bluesky-thread")',
    );

    const script = document.createElement("script");
    script.id = "shadow-claw-site-config";
    script.type = "application/json";
    script.textContent = JSON.stringify({ bluesky: { enabled: true } });
    document.head.appendChild(script);

    const enabledHtml = await buildHtmlPageSrcdoc({
      content,
      filePath: "index.html",
      groupId: "main",
      origin: "https://infinitym.ca",
    });
    expect(enabledHtml).toContain(
      'import("shadow-claw/components/shadow-claw-bluesky-thread")',
    );
    expect(enabledHtml).toContain(
      '"shadow-claw/components/shadow-claw-bluesky-thread":"https://infinitym.ca/lib/components/shadow-claw-bluesky-thread.js"',
    );
  });
});
