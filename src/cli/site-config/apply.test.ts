import {
  jest,
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
} from "@jest/globals";

import {
  applySiteConfig,
  copyBrandingAssets,
  escapeHtml,
  patch404Html,
  patchBaseHref,
  patchIndexHtml,
  patchManifest,
  patchShareTargetHtml,
  patchSitemap,
  resolveSiteBasePath,
} from "./apply.js";
import { isDefaultShadowClawIconBuffer } from "./generate-icons.js";

import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";

describe("apply-site-config", () => {
  let logSpy: any;
  let warnSpy: any;
  let logs: Array<{ type: string; args: any[] }> = [];

  beforeEach(() => {
    logs = [];
    logSpy = (jest.spyOn(console, "log") as any).mockImplementation(
      (...args: any[]) => {
        logs.push({ type: "log", args });
      },
    );
    warnSpy = (jest.spyOn(console, "warn") as any).mockImplementation(
      (...args: any[]) => {
        logs.push({ type: "warn", args });
      },
    );
  });

  afterEach(() => {
    const state: any = expect.getState();
    const testFailed =
      (state.suppressedErrors && state.suppressedErrors.length > 0) ||
      (state.assertionCalls > 0 &&
        state.numPassingAsserts < state.assertionCalls);

    logSpy.mockRestore();
    warnSpy.mockRestore();

    if (testFailed) {
      for (const item of logs) {
        if (item.type === "warn") {
          console.warn(...item.args);
        } else {
          console.log(...item.args);
        }
      }
    }
  });

  describe("escapeHtml", () => {
    it("escapes special HTML characters", () => {
      expect(escapeHtml("<script>alert(\"xss\" & 'test')</script>")).toBe(
        "&lt;script&gt;alert(&quot;xss&quot; &amp; &#39;test&#39;)&lt;/script&gt;",
      );
    });
  });

  describe("patchIndexHtml", () => {
    const baseHtml = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>ShadowClaw</title>
    <meta name="description" content="Default Description" />
    <meta name="theme-color" content="#000000" />
    <link rel="stylesheet" href="index.css" />
    <script src="theme-init.js"></script>
  </head>
  <body>
    <shadow-claw></shadow-claw>
    <script type="module" src="index.js"></script>
  </body>
</html>`;

    it.each([true, false])(
      "embeds settings.overridePrerenderSkeleton=%s as a meta tag before theme-init.js",
      (value) => {
        const patched = patchIndexHtml(baseHtml, {
          settings: { overridePrerenderSkeleton: value },
        });
        const meta = `<meta name="shadow-claw-override-prerender-skeleton" content="${value}" />`;

        expect(patched).toContain(meta);
        expect(patched.indexOf(meta)).toBeLessThan(
          patched.indexOf('<script src="theme-init.js">'),
        );
      },
    );

    it("replaces an existing override meta tag instead of duplicating it", () => {
      const html = baseHtml.replace(
        "</head>",
        '<meta name="shadow-claw-override-prerender-skeleton" content="true" /></head>',
      );
      const patched = patchIndexHtml(html, {
        settings: { overridePrerenderSkeleton: false },
      });

      expect(
        patched.match(/shadow-claw-override-prerender-skeleton/g),
      ).toHaveLength(1);
      expect(patched).toContain('content="false"');
    });

    it("adds no override meta tag when the setting is not configured", () => {
      const patched = patchIndexHtml(baseHtml, {});

      expect(patched).not.toContain("shadow-claw-override-prerender-skeleton");
    });

    it("patches site title, description, themeColor, and embeds site-config before theme-init.js", () => {
      const config = {
        site: {
          title: "Block Garden — 3D Sandbox & Knowledge Hub",
          description: "3D sandbox exploration powered by ShadowClaw.",
          themeColor: "#111c12",
          lang: "en-US",
        },
        customElements: {
          allowedElements: [
            "block-garden",
            "block-garden-select",
            "block-garden-option",
          ],
          allowedDomains: ["kherrick.github.io"],
          scripts: [
            "https://kherrick.github.io/block-garden/block-garden-bundle-min.mjs",
          ],
        },
      };

      const patched = patchIndexHtml(baseHtml, config);

      expect(patched).toContain(
        "<title>Block Garden — 3D Sandbox &amp; Knowledge Hub</title>",
      );
      expect(patched).toContain(
        '<meta name="description" content="3D sandbox exploration powered by ShadowClaw." />',
      );
      expect(patched).toContain(
        '<meta name="theme-color" content="#111c12" />',
      );
      expect(patched).toContain('<html lang="en-US"');
      expect(patched).not.toContain(
        '<script type="module" src="https://kherrick.github.io/block-garden/block-garden-bundle-min.mjs"></script>',
      );

      // Verify that embedded site-config is placed before theme-init.js
      expect(patched).toContain('id="shadow-claw-site-config"');
      const siteConfigIdx = patched.indexOf('id="shadow-claw-site-config"');
      const themeInitIdx = patched.indexOf('<script src="theme-init.js">');
      expect(siteConfigIdx).toBeGreaterThan(-1);
      expect(themeInitIdx).toBeGreaterThan(-1);
      expect(siteConfigIdx).toBeLessThan(themeInitIdx);
    });

    it("resolves theme.stylesheet to its actual on-disk dist path (pages/main/theme.css is never flattened to dist root)", () => {
      const config = {
        theme: {
          stylesheet: "pages/main/theme.css",
        },
      };

      const patched = patchIndexHtml(baseHtml, config);

      expect(patched).toContain(
        '<link rel="stylesheet" href="pages/main/theme.css" />',
      );
      expect(patched).not.toContain(
        '<link rel="stylesheet" href="theme.css" />',
      );
    });

    it("strips leading slashes from theme.stylesheet ensuring relative href", () => {
      const config = {
        theme: {
          stylesheet: "/pages/main/theme.css",
        },
      };

      const patched = patchIndexHtml(baseHtml, config);

      expect(patched).toContain(
        '<link rel="stylesheet" href="pages/main/theme.css" />',
      );
      expect(patched).not.toContain('href="/pages/main/theme.css"');
    });

    it.each([
      ["pages/resources/theme.css", "theme.css"],
      ["pages/deps/theme.css", "theme.css"],
      ["resources/theme.css", "theme.css"],
      ["deps/theme.css", "theme.css"],
      ["pages/assets/theme.css", "theme.css"],
      ["pages/main/assets/theme.css", "theme.css"],
    ])(
      "flattens theme.stylesheet %s to dist root as %s (contents of these dirs are flattened by copyResourceDirEntries)",
      (stylesheet, expectedHref) => {
        const patched = patchIndexHtml(baseHtml, { theme: { stylesheet } });

        expect(patched).toContain(
          `<link rel="stylesheet" href="${expectedHref}" />`,
        );
      },
    );

    it("blocks scripts from unapproved domains during build patching of embedded site-config", () => {
      const config = {
        customElements: {
          allowedElements: ["block-garden"],
          allowedDomains: ["kherrick.github.io"],
          scripts: [
            "https://evil.com/malicious.js",
            "https://kherrick.github.io/block-garden/block-garden-bundle-min.mjs",
          ],
        },
      };

      const patched = patchIndexHtml(baseHtml, config);

      expect(patched).not.toContain("evil.com");
      expect(patched).toContain("kherrick.github.io");
    });

    it("patches favicon tag with SVG type and root-relative hrefs when faviconPath is svg", () => {
      const htmlWithFavicon = `${baseHtml.replace("</head>", '<link href="assets/icons/favicon.ico" rel="icon" type="image/x-icon" /></head>')}`;
      const config = {
        branding: {
          faviconPath: "pages/main/favicon.svg",
          appleTouchIconPath: "pages/main/favicon.svg",
        },
      };

      const patched = patchIndexHtml(htmlWithFavicon, config);
      expect(patched).toContain(
        '<link rel="icon" href="/favicon.svg" type="image/svg+xml" />',
      );
      expect(patched).toContain(
        '<link rel="apple-touch-icon" href="/favicon.svg" />',
      );
    });

    it("injects slotted sidebar html into shadow-claw light DOM when slotHtml is configured", () => {
      const config = {
        sidebar: {
          slotHtml: '<nav class="custom-nav"><a href="/about">About</a></nav>',
        },
      };

      const patched = patchIndexHtml(baseHtml, config);
      expect(patched).toContain('slot="sidebar"');
      expect(patched).toContain('<a href="/about">About</a>');
      expect(patched).toContain("<shadow-claw>");
      expect(patched).toContain("</shadow-claw>");
    });

    it("injects RSS, Atom, and RDF autodiscovery link tags when feed is enabled", () => {
      const config = {
        site: { title: "My Blog" },
        branding: { siteUrl: "https://example.com" },
        feed: { enabled: true },
      };
      const patched = patchIndexHtml(baseHtml, config);

      expect(patched).toContain(
        '<link rel="alternate" type="application/rss+xml" title="My Blog &raquo; Feed" href="https://example.com/feed/" />',
      );
      expect(patched).toContain(
        '<link rel="alternate" type="application/atom+xml" title="My Blog &raquo; Atom Feed" href="https://example.com/feed/atom/" />',
      );
      expect(patched).toContain(
        '<link rel="alternate" type="application/rdf+xml" title="My Blog &raquo; RDF Feed" href="https://example.com/feed/rdf/" />',
      );
    });

    it("does not inject feed autodiscovery tags when feed is disabled or omitted", () => {
      const configDefault = {
        site: { title: "My Blog" },
        branding: { siteUrl: "https://example.com" },
      };
      const patchedDefault = patchIndexHtml(baseHtml, configDefault);
      expect(patchedDefault).not.toContain('type="application/rss+xml"');

      const configDisabled = {
        site: { title: "My Blog" },
        branding: { siteUrl: "https://example.com" },
        feed: { enabled: false },
      };
      const patchedDisabled = patchIndexHtml(baseHtml, configDisabled);
      expect(patchedDisabled).not.toContain('type="application/rss+xml"');
    });

    it("renders and injects declarative sidebar sections into shadow-claw light DOM", () => {
      const config = {
        sidebar: {
          sections: [
            {
              title: "Home",
              headerHref: "/",
              items: [{ title: "About", href: "/about" }],
            },
            {
              title: "Links",
              items: [
                {
                  title: "GitHub",
                  href: "https://github.com/xt-ml/shadow-claw",
                  target: "_blank",
                },
              ],
            },
          ],
        },
      };

      const patched = patchIndexHtml(baseHtml, config);
      expect(patched).toContain('slot="sidebar"');
      expect(patched).toContain('class="sidebar-custom-sections"');
      expect(patched).toContain('href="/" class="sidebar-link">Home</a>');
      expect(patched).toContain('href="/about" class="sidebar-link">About</a>');
      expect(patched).toContain(
        'href="https://github.com/xt-ml/shadow-claw" target="_blank" rel="noopener noreferrer"',
      );
    });

    it("injects customSidebarHtml parameter directly into shadow-claw light DOM", () => {
      const customHtml =
        '<div slot="sidebar" class="my-custom-sidebar"><p>Hello</p></div>';
      const patched = patchIndexHtml(baseHtml, {}, customHtml);
      expect(patched).toContain(customHtml);
    });

    it("preserves existing header logo SVG and heading tag when branding specifies siteUrl", () => {
      const htmlWithLogo = baseHtml.replace(
        "<shadow-claw></shadow-claw>",
        `<shadow-claw>
      <a class="header-title-link" href="/" slot="header-title-link">
        <svg class="header-title-logo" viewBox="0 0 128 128"><path d="M0 0" /></svg>
        <h1 class="header-title">ShadowClaw</h1>
      </a>
    </shadow-claw>`,
      );

      const patched = patchIndexHtml(htmlWithLogo, {
        branding: { siteUrl: "https://xt-ml.github.io/shadow-claw/" },
      });

      expect(patched).toContain('href="https://xt-ml.github.io/shadow-claw/"');
      expect(patched).toContain('class="header-title-logo"');
      expect(patched).toContain(
        '<svg class="header-title-logo" viewBox="0 0 128 128"><path d="M0 0" /></svg>',
      );
      expect(patched).toContain('<h1 class="header-title">ShadowClaw</h1>');
    });

    it("replaces header logo when branding logoSlotHtml is explicitly provided", () => {
      const htmlWithLogo = baseHtml.replace(
        "<shadow-claw></shadow-claw>",
        `<shadow-claw>
      <a class="header-title-link" href="/" slot="header-title-link">
        <svg class="header-title-logo"><path d="M0 0" /></svg>
        <h1 class="header-title">ShadowClaw</h1>
      </a>
    </shadow-claw>`,
      );

      const customLogo = '<img class="header-title-logo" src="custom.png" />';
      const patched = patchIndexHtml(htmlWithLogo, {
        branding: { logoSlotHtml: customLogo },
      });

      expect(patched).toContain(customLogo);
      expect(patched).not.toContain('<svg class="header-title-logo">');
    });

    it("removes header logo when branding logoSlotHtml is set to 'none'", () => {
      const htmlWithLogo = baseHtml.replace(
        "<shadow-claw></shadow-claw>",
        `<shadow-claw>
      <a class="header-title-link" href="/" slot="header-title-link">
        <svg class="header-title-logo"><path d="M0 0" /></svg>
        <h1 class="header-title">ShadowClaw</h1>
      </a>
    </shadow-claw>`,
      );

      const patched = patchIndexHtml(htmlWithLogo, {
        branding: { logoSlotHtml: "none" },
      });

      expect(patched).not.toContain('<svg class="header-title-logo">');
      expect(patched).not.toMatch(
        /<a[^>]*slot="header-title-link"[^>]*>\s*none/iu,
      );
      expect(patched).toContain('<h1 class="header-title">ShadowClaw</h1>');
    });

    it("removes header logo when branding logoSlotHtml is empty string or null", () => {
      const htmlWithLogo = baseHtml.replace(
        "<shadow-claw></shadow-claw>",
        `<shadow-claw>
      <a class="header-title-link" href="/" slot="header-title-link">
        <svg class="header-title-logo"><path d="M0 0" /></svg>
        <h1 class="header-title">ShadowClaw</h1>
      </a>
    </shadow-claw>`,
      );

      const patchedEmpty = patchIndexHtml(htmlWithLogo, {
        branding: { logoSlotHtml: "" },
      });
      expect(patchedEmpty).not.toContain('<svg class="header-title-logo">');
      expect(patchedEmpty).toContain(
        '<h1 class="header-title">ShadowClaw</h1>',
      );

      const patchedNull = patchIndexHtml(htmlWithLogo, {
        branding: { logoSlotHtml: null },
      });
      expect(patchedNull).not.toContain('<svg class="header-title-logo">');
      expect(patchedNull).toContain('<h1 class="header-title">ShadowClaw</h1>');
    });

    it("updates header titleText while preserving bespoke logo SVG", () => {
      const htmlWithLogo = baseHtml.replace(
        "<shadow-claw></shadow-claw>",
        `<shadow-claw>
      <a class="header-title-link" href="/" slot="header-title-link">
        <svg class="header-title-logo"><circle cx="10" cy="10" r="5" /></svg>
        <span class="header-title">Old Title</span>
      </a>
    </shadow-claw>`,
      );

      const patched = patchIndexHtml(htmlWithLogo, {
        branding: { titleText: "New Title" },
      });

      expect(patched).toContain('<span class="header-title">New Title</span>');
      expect(patched).toContain('<circle cx="10" cy="10" r="5" />');
    });

    it("resolves site base path from basePath, pagesOrigin, or branding.siteUrl", () => {
      expect(
        resolveSiteBasePath({
          siteUrl: "https://xt-ml.github.io/shadow-claw/",
        }),
      ).toBe("/shadow-claw/");
      expect(
        resolveSiteBasePath({
          siteUrl: "https://xt-ml.github.io/shadow-claw-template/",
        }),
      ).toBe("/shadow-claw-template/");
      expect(
        resolveSiteBasePath({
          siteUrl: "https://kherrick.github.io/block-garden-knowledge-hub/",
        }),
      ).toBe("/block-garden-knowledge-hub/");
      expect(
        resolveSiteBasePath({
          siteUrl: "https://kherrick.github.io/pwgen-knowledge-hub/",
        }),
      ).toBe("/pwgen-knowledge-hub/");
      expect(
        resolveSiteBasePath({
          basePath: "custom-repo",
          siteUrl: "https://xt-ml.github.io/shadow-claw/",
        }),
      ).toBe("/custom-repo/");
      expect(
        resolveSiteBasePath({
          pagesOrigin: "https://example.com/sub-path",
          siteUrl: "https://xt-ml.github.io/shadow-claw/",
        }),
      ).toBe("/sub-path/");
      expect(resolveSiteBasePath({})).toBe("/");
    });

    it("updates <base href> in patchIndexHtml from branding.siteUrl in production or explicit basePath", () => {
      const htmlWithBase = baseHtml.replace(
        "<head>",
        '<head>\n    <base href="/" />',
      );

      const patchedFromSiteUrlProd = patchIndexHtml(
        htmlWithBase,
        {
          branding: {
            siteUrl: "https://xt-ml.github.io/shadow-claw-template/",
          },
        },
        undefined,
        { isProduction: true },
      );
      expect(patchedFromSiteUrlProd).toContain(
        '<base href="/shadow-claw-template/" />',
      );

      const patchedFromSiteUrlDev = patchIndexHtml(htmlWithBase, {
        branding: {
          siteUrl: "https://xt-ml.github.io/shadow-claw-template/",
        },
      });
      expect(patchedFromSiteUrlDev).toContain('<base href="/" />');

      const patchedFromOption = patchIndexHtml(
        htmlWithBase,
        {
          branding: {
            siteUrl: "https://xt-ml.github.io/shadow-claw-template/",
          },
        },
        undefined,
        { basePath: "/pwgen-knowledge-hub/" },
      );
      expect(patchedFromOption).toContain(
        '<base href="/pwgen-knowledge-hub/" />',
      );

      expect(
        patchBaseHref('<head><base href="/"></head>', "/shadow-claw/"),
      ).toBe('<head><base href="/shadow-claw/" /></head>');
      expect(
        patchBaseHref(
          "<head><base href=/ ></head>",
          "/shadow-claw-single-file/",
        ),
      ).toBe('<head><base href="/shadow-claw-single-file/" /></head>');
    });

    it("patches canonical URL, og:url, og:title, and twitter:title when siteUrl or site metadata is configured", () => {
      const fullHtml = `<!doctype html>
<html>
  <head>
    <title>ShadowClaw</title>
    <meta name="description" content="Default Description" />
    <link rel="canonical" href="https://xt-ml.github.io/shadow-claw/" />
    <meta property="og:title" content="ShadowClaw" />
    <meta property="og:description" content="Default Description" />
    <meta property="og:url" content="https://xt-ml.github.io/shadow-claw/" />
    <meta name="twitter:title" content="ShadowClaw" />
    <meta name="twitter:description" content="Default Description" />
  </head>
  <body></body>
</html>`;

      const patched = patchIndexHtml(fullHtml, {
        site: {
          title: "TinyDuino LightMeter",
          description: "Web Bluetooth sensory workbench",
        },
        branding: {
          siteUrl: "https://xt-ml.github.io/shadow-claw-light-meter/",
        },
      });

      expect(patched).toContain(
        '<link rel="canonical" href="https://xt-ml.github.io/shadow-claw-light-meter/" />',
      );
      expect(patched).toContain(
        '<meta property="og:url" content="https://xt-ml.github.io/shadow-claw-light-meter/" />',
      );
      expect(patched).toContain(
        '<meta property="og:title" content="TinyDuino LightMeter" />',
      );
      expect(patched).toContain(
        '<meta property="og:description" content="Web Bluetooth sensory workbench" />',
      );
      expect(patched).toContain(
        '<meta name="twitter:title" content="TinyDuino LightMeter" />',
      );
      expect(patched).toContain(
        '<meta name="twitter:description" content="Web Bluetooth sensory workbench" />',
      );
    });

    it("injects and patches Apple Home Screen Web App and application-name meta tags", () => {
      const patched = patchIndexHtml(baseHtml, {
        site: {
          title: "TinyDuino LightMeter — Hardware Sensory Workbench",
        },
        branding: {
          titleText: "TinyDuino LightMeter",
        },
        pwa: {
          shortName: "LightMeter",
          appleStatusBarStyle: "black-translucent",
        },
      });

      expect(patched).toContain(
        '<meta name="apple-mobile-web-app-capable" content="yes" />',
      );
      expect(patched).toContain(
        '<meta name="mobile-web-app-capable" content="yes" />',
      );
      expect(patched).toContain(
        '<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />',
      );
      expect(patched).toContain(
        '<meta name="apple-mobile-web-app-title" content="LightMeter" />',
      );
      expect(patched).toContain(
        '<meta name="application-name" content="LightMeter" />',
      );
    });

    it("uses resolvedAppleTouchIconPath option when provided so .svg appleTouchIconPath resolves to a raster PNG", () => {
      const htmlWithApple = baseHtml.replace(
        "</head>",
        '<link href="assets/icons/180.png" rel="apple-touch-icon" /></head>',
      );
      const patched = patchIndexHtml(
        htmlWithApple,
        {
          branding: {
            faviconPath: "assets/icons/favicon.svg",
            appleTouchIconPath: "assets/icons/favicon.svg",
          },
        },
        undefined,
        { resolvedAppleTouchIconPath: "assets/icons/180.png" },
      );

      expect(patched).toContain(
        '<link rel="icon" href="/assets/icons/favicon.svg" type="image/svg+xml" />',
      );
      expect(patched).toContain(
        '<link rel="apple-touch-icon" sizes="180x180" href="/assets/icons/180.png" />',
      );
      expect(patched).toContain(
        '<link rel="apple-touch-icon" href="/assets/icons/180.png" />',
      );
    });

    it("emits base-path-prefixed root-relative manifest, icon, and multi-size apple-touch-icon tags early in head", () => {
      const htmlWithBaseAndLinks = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>ShadowClaw</title>
    <base href="/" />
    <script src="theme-init.js"></script>
    <link rel="manifest" href="manifest.json" />
    <link href="assets/icons/favicon.ico" rel="icon" type="image/x-icon" />
    <link href="assets/icons/180.png" rel="apple-touch-icon" />
  </head>
  <body><shadow-claw></shadow-claw></body>
</html>`;

      const patched = patchIndexHtml(
        htmlWithBaseAndLinks,
        {
          branding: {
            siteUrl: "https://xt-ml.github.io/shadow-claw-daw/",
            faviconPath: "assets/icons/favicon.svg",
            appleTouchIconPath: "assets/icons/180.png",
          },
          pwa: {
            manifestPath: "manifest.json",
          },
        },
        undefined,
        {
          isProduction: true,
          appleTouchIcons: [
            { sizes: "180x180", href: "assets/icons/180.png" },
            { sizes: "167x167", href: "assets/icons/167.png" },
            { sizes: "152x152", href: "assets/icons/152.png" },
            { href: "assets/icons/180.png" },
          ],
        },
      );

      expect(patched).toContain(
        '<link rel="manifest" href="/shadow-claw-daw/manifest.json" />',
      );
      expect(patched).toContain(
        '<link rel="icon" href="/shadow-claw-daw/assets/icons/favicon.svg" type="image/svg+xml" />',
      );
      expect(patched).toContain(
        '<link rel="apple-touch-icon" sizes="180x180" href="/shadow-claw-daw/assets/icons/180.png" />',
      );
      expect(patched).toContain(
        '<link rel="apple-touch-icon" sizes="167x167" href="/shadow-claw-daw/assets/icons/167.png" />',
      );
      expect(patched).toContain(
        '<link rel="apple-touch-icon" sizes="152x152" href="/shadow-claw-daw/assets/icons/152.png" />',
      );
      expect(patched).toContain(
        '<link rel="apple-touch-icon" href="/shadow-claw-daw/assets/icons/180.png" />',
      );

      // Rewrites existing links cleanly without leaving old relative links behind
      expect(patched).not.toContain('href="manifest.json"');
      expect(patched).not.toContain('href="assets/icons/180.png"');

      // When injected into head without prior tags, tags are placed before site-config and theme-init.js
      const freshHtml = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>ShadowClaw</title>
    <base href="/" />
    <script src="theme-init.js"></script>
  </head>
  <body><shadow-claw></shadow-claw></body>
</html>`;
      const injected = patchIndexHtml(
        freshHtml,
        {
          branding: {
            faviconPath: "assets/icons/favicon.svg",
            appleTouchIconPath: "assets/icons/180.png",
          },
          pwa: { manifestPath: "manifest.json" },
        },
        undefined,
        {
          basePath: "/shadow-claw-daw/",
          appleTouchIcons: [
            { sizes: "180x180", href: "assets/icons/180.png" },
            { sizes: "167x167", href: "assets/icons/167.png" },
            { sizes: "152x152", href: "assets/icons/152.png" },
            { href: "assets/icons/180.png" },
          ],
        },
      );
      const baseIdx = injected.indexOf('<base href="/shadow-claw-daw/" />');
      const manifestIdx = injected.indexOf(
        '<link rel="manifest" href="/shadow-claw-daw/manifest.json" />',
      );
      const appleIdx = injected.indexOf(
        '<link rel="apple-touch-icon" sizes="180x180" href="/shadow-claw-daw/assets/icons/180.png" />',
      );
      const siteConfigIdx = injected.indexOf('id="shadow-claw-site-config"');
      const themeInitIdx = injected.indexOf('<script src="theme-init.js">');
      expect(baseIdx).toBeGreaterThan(-1);
      expect(manifestIdx).toBeGreaterThan(baseIdx);
      expect(appleIdx).toBeGreaterThan(baseIdx);
      expect(appleIdx).toBeLessThan(siteConfigIdx);
      expect(siteConfigIdx).toBeLessThan(themeInitIdx);
    });

    it("rewrites existing relative manifest and icon links to basePath even when omitted from config, without double-prefixing or mutating external URLs", () => {
      const html = `<!doctype html>
<html>
  <head>
    <base href="/shadow-claw-daw/" />
    <link rel="manifest" href="manifest.json" />
    <link href="https://cdn.example.com/favicon.png" rel="icon" type="image/png" />
    <link href="/shadow-claw-daw/assets/icons/180.png" rel="apple-touch-icon" sizes="180x180" />
    <link href="assets/icons/152.png" rel="apple-touch-icon" sizes="152x152" />
  </head>
  <body></body>
</html>`;

      const patched = patchIndexHtml(html, {}, undefined, {
        basePath: "/shadow-claw-daw/",
      });

      expect(patched).toContain(
        '<link rel="manifest" href="/shadow-claw-daw/manifest.json" />',
      );
      expect(patched).toContain(
        '<link rel="icon" href="https://cdn.example.com/favicon.png" type="image/png" />',
      );
      expect(patched).toContain(
        '<link rel="apple-touch-icon" sizes="180x180" href="/shadow-claw-daw/assets/icons/180.png" />',
      );
      expect(patched).toContain(
        '<link rel="apple-touch-icon" sizes="152x152" href="/shadow-claw-daw/assets/icons/152.png" />',
      );
      expect(patched).not.toContain("/shadow-claw-daw/shadow-claw-daw/");
    });

    it("supports custom branding.ogImagePath when resolving og:image and twitter:image", () => {
      const fullHtml = `<!doctype html>
<html>
  <head>
    <title>ShadowClaw</title>
    <meta property="og:image" content="https://xt-ml.github.io/shadow-claw/assets/icons/512.png" />
    <meta name="twitter:image" content="https://xt-ml.github.io/shadow-claw/assets/icons/512.png" />
  </head>
  <body></body>
</html>`;

      const patched = patchIndexHtml(fullHtml, {
        site: { title: "Karl Herrick" },
        branding: {
          siteUrl: "https://infinitym.ca/",
          ogImagePath: "icon-192x192.png",
        },
      });

      expect(patched).toContain(
        '<meta property="og:image" content="https://infinitym.ca/icon-192x192.png" />',
      );
      expect(patched).toContain(
        '<meta name="twitter:image" content="https://infinitym.ca/icon-192x192.png" />',
      );
    });
  });

  describe("patchShareTargetHtml", () => {
    const baseShareHtml = `<!doctype html>
<html lang="en">
  <head>
    <title>ShadowClaw</title>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="description" content="ShadowClaw - multi-runtime AI assistant." />
    <meta name="theme-color" content="#fff" />
    <base href="/" />
    <link rel="manifest" href="manifest.json" />
    <link href="assets/icons/favicon.ico" rel="icon" type="image/x-icon" />
    <link href="assets/icons/180.png" rel="apple-touch-icon" />
  </head>
  <body>
    <shadow-claw>
      <template id="share-target-boot-template">
        <div aria-hidden="true" class="boot-shell">
          <header class="boot-shell-header">
            <div class="boot-shell-brand">🦞 ShadowClaw</div>
            <div class="boot-shell-status">Importing shared content...</div>
          </header>
        </div>
      </template>
    </shadow-claw>
  </body>
</html>`;

    it("patches title, description, theme-color, icons, Apple meta tags, and boot-shell-brand", () => {
      const patched = patchShareTargetHtml(
        baseShareHtml,
        {
          site: {
            title: "TinyDuino LightMeter — Hardware Sensory Workbench",
            description: "Hardware sensory workbench.",
            themeColor: "#060d14",
          },
          branding: {
            titleText: "TinyDuino LightMeter",
            faviconPath: "assets/icons/favicon.svg",
            appleTouchIconPath: "assets/icons/180.png",
          },
          pwa: {
            shortName: "LightMeter",
          },
        },
        { basePath: "/shadow-claw-light-meter/" },
      );

      expect(patched).toContain(
        "<title>TinyDuino LightMeter — Hardware Sensory Workbench</title>",
      );
      expect(patched).toContain(
        '<meta name="description" content="Hardware sensory workbench." />',
      );
      expect(patched).toContain(
        '<meta name="theme-color" content="#060d14" />',
      );
      expect(patched).toContain('<base href="/shadow-claw-light-meter/" />');
      expect(patched).toContain(
        '<link rel="manifest" href="/shadow-claw-light-meter/manifest.json" />',
      );
      expect(patched).toContain(
        '<link rel="icon" href="/shadow-claw-light-meter/assets/icons/favicon.svg" type="image/svg+xml" />',
      );
      expect(patched).toContain(
        '<link rel="apple-touch-icon" sizes="180x180" href="/shadow-claw-light-meter/assets/icons/180.png" />',
      );
      expect(patched).toContain(
        '<link rel="apple-touch-icon" href="/shadow-claw-light-meter/assets/icons/180.png" />',
      );
      expect(patched).toContain(
        '<meta name="apple-mobile-web-app-title" content="LightMeter" />',
      );
      expect(patched).toContain(
        '<div class="boot-shell-brand">TinyDuino LightMeter</div>',
      );
      expect(patched).not.toContain("🦞 ShadowClaw");
    });
  });

  describe("patchManifest", () => {
    it("derives a template-specific manifest id when manifest.id is 'shadow-claw' on a non-ShadowClaw site", () => {
      const baseManifest = JSON.stringify({
        id: "shadow-claw",
        name: "ShadowClaw",
        short_name: "ShadowClaw",
      });

      const patched = JSON.parse(
        patchManifest(baseManifest, {
          site: { title: "TinyDuino LightMeter" },
          branding: {
            siteUrl: "https://xt-ml.github.io/shadow-claw-light-meter/",
          },
          pwa: {
            name: "TinyDuino LightMeter — Hardware Sensory Workbench",
            shortName: "LightMeter",
          },
        }),
      );

      expect(patched.id).toBe("shadow-claw-light-meter");
      expect(patched.id).not.toBe("shadow-claw");
    });

    it("supports explicit pwa.id and pwa.scope overrides", () => {
      const baseManifest = JSON.stringify({
        id: "shadow-claw",
        name: "ShadowClaw",
      });

      const patched = JSON.parse(
        patchManifest(baseManifest, {
          pwa: {
            id: "custom-pwa-id",
            scope: ".",
            name: "Custom App",
          },
        }),
      );

      expect(patched.id).toBe("custom-pwa-id");
      expect(patched.scope).toBe(".");
    });

    it("replaces manifest.icons with pwa.icons instead of merging default ShadowClaw icons", () => {
      const baseManifest = JSON.stringify({
        name: "ShadowClaw",
        icons: [
          { src: "assets/icons/48.png", sizes: "48x48", type: "image/png" },
          { src: "assets/icons/512.png", sizes: "512x512", type: "image/png" },
        ],
      });

      const patched = JSON.parse(
        patchManifest(baseManifest, {
          pwa: {
            name: "Custom App",
            icons: [
              {
                src: "assets/icons/favicon.svg",
                sizes: "any",
                type: "image/svg+xml",
              },
              {
                src: "assets/icons/192.png",
                sizes: "192x192",
                type: "image/png",
                purpose: "any maskable",
              },
            ],
          },
        }),
      );

      const srcs = patched.icons.map((i: any) => i.src);
      expect(srcs).toContain("assets/icons/favicon.svg");
      expect(srcs).toContain("assets/icons/192.png");
      expect(srcs).not.toContain("assets/icons/48.png");
      expect(srcs).not.toContain("assets/icons/512.png");
    });
    it("patches manifest name, short_name, and colors", () => {
      const baseManifest = JSON.stringify({
        name: "ShadowClaw",
        short_name: "ShadowClaw",
        background_color: "#000000",
        theme_color: "#000000",
      });

      const config = {
        pwa: {
          name: "Block Garden Knowledge Hub",
          shortName: "BlockGarden",
          backgroundColor: "#09110a",
          themeColor: "#22c55e",
        },
      };

      const patched = JSON.parse(patchManifest(baseManifest, config));

      expect(patched.name).toBe("Block Garden Knowledge Hub");
      expect(patched.short_name).toBe("BlockGarden");
      expect(patched.background_color).toBe("#09110a");
      expect(patched.theme_color).toBe("#22c55e");
    });

    it("patches start_url using PAGES_ORIGIN environment variable", () => {
      const baseManifest = JSON.stringify({
        name: "ShadowClaw",
        start_url: "https://production.example.com/",
      });

      const oldEnv = process.env.PAGES_ORIGIN;
      try {
        process.env.PAGES_ORIGIN = "http://localhost:8888/shadow-claw/";
        const patched = JSON.parse(patchManifest(baseManifest, {}));
        expect(patched.start_url).toBe("http://localhost:8888/shadow-claw/");
      } finally {
        if (oldEnv !== undefined) {
          process.env.PAGES_ORIGIN = oldEnv;
        } else {
          delete process.env.PAGES_ORIGIN;
        }
      }
    });
  });

  describe("patchSitemap", () => {
    it("replaces sitemap origin when pagesOrigin is provided for xml", () => {
      const baseXml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url>
    <loc>https://example.com/</loc>
  </url>
</urlset>`;

      const patched = patchSitemap(
        baseXml,
        "https://kherrick.github.io/shadow-claw-template-demo/",
      );
      expect(patched).toContain(
        "<loc>https://kherrick.github.io/shadow-claw-template-demo/</loc>",
      );
    });

    it("keeps each path when rewriting a multi-url xml sitemap", () => {
      const xml = `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>https://example.com/</loc></url>
  <url><loc>https://example.com/about</loc></url>
</urlset>`;

      const patched = patchSitemap(xml, "https://demo.example.com/hub/");
      expect(patched).toContain("<loc>https://demo.example.com/hub/</loc>");
      expect(patched).toContain(
        "<loc>https://demo.example.com/hub/about</loc>",
      );
    });

    it("replaces sitemap origin when pagesOrigin is provided for text sitemaps", () => {
      const baseTxt = `https://example.com/
https://example.com/about`;

      const patched = patchSitemap(
        baseTxt,
        "https://kherrick.github.io/shadow-claw-template-demo/",
      );
      expect(patched).toContain(
        "https://kherrick.github.io/shadow-claw-template-demo/\nhttps://kherrick.github.io/shadow-claw-template-demo/about",
      );
    });
  });

  describe("patch404Html", () => {
    it("patches title and SPA redirect base path", () => {
      const base404 = `<title>Default</title><script>l.replace("/shadow-claw/");</script>`;
      const config = { site: { title: "Custom App" } };
      const patched = patch404Html(base404, config, "/custom-app/");

      expect(patched).toContain("<title>Custom App - Not Found</title>");
      expect(patched).toContain('l.replace("/custom-app/")');
    });
  });

  describe("applySiteConfig end-to-end", () => {
    let tmpDir: string;

    beforeEach(async () => {
      tmpDir = path.join(
        os.tmpdir(),
        `sc-site-config-test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      );
      await mkdir(tmpDir, { recursive: true });
    });

    afterEach(async () => {
      await rm(tmpDir, { recursive: true, force: true });
    });

    it("applies site configuration files on disk including custom 404, manifest, sitemap, and assets", async () => {
      const distPublicDir = path.join(tmpDir, "dist/public");
      const pagesDir = path.join(tmpDir, "pages");
      await mkdir(distPublicDir, { recursive: true });
      await mkdir(pagesDir, { recursive: true });

      const indexPath = path.join(distPublicDir, "index.html");
      const manifestPath = path.join(distPublicDir, "manifest.json");
      const siteConfigPath = path.join(pagesDir, "site-config.json");

      await writeFile(
        indexPath,
        '<!doctype html><html><head><script src="theme-init.js"></script></head><body><script type="module" src="index.js"></script></body></html>',
        "utf8",
      );
      await writeFile(
        manifestPath,
        JSON.stringify({ name: "ShadowClaw" }),
        "utf8",
      );

      const pagesMainDir = path.join(pagesDir, "main");
      await mkdir(pagesMainDir, { recursive: true });
      const faviconSourcePath = path.join(pagesMainDir, "favicon.svg");
      await writeFile(faviconSourcePath, "<svg></svg>", "utf8");

      // Custom template overrides
      const custom404Path = path.join(pagesDir, "404.html");
      await writeFile(
        custom404Path,
        '<title>Custom 404</title><script>l.replace("/shadow-claw/");</script>',
        "utf8",
      );

      const customManifestPath = path.join(pagesDir, "manifest.json");
      await writeFile(
        customManifestPath,
        JSON.stringify({ name: "Custom Manifest", start_url: "/demo/" }),
        "utf8",
      );

      const customSitemapPath = path.join(pagesDir, "sitemap.xml");
      await writeFile(
        customSitemapPath,
        "<urlset><url><loc>https://example.com/</loc></url></urlset>",
        "utf8",
      );

      const pagesAssetsDir = path.join(pagesDir, "assets");
      await mkdir(pagesAssetsDir, { recursive: true });
      await writeFile(
        path.join(pagesAssetsDir, "demo-asset.png"),
        "FAKE_PNG",
        "utf8",
      );

      const config = {
        site: { title: "Block Garden" },
        branding: {
          faviconPath: "pages/main/favicon.svg",
        },
        pwa: {
          icons: [{ src: "favicon.svg", type: "image/svg+xml" }],
        },
        customElements: {
          allowedElements: [
            "block-garden",
            "block-garden-select",
            "block-garden-option",
          ],
          allowedDomains: ["kherrick.github.io"],
        },
      };
      await writeFile(siteConfigPath, JSON.stringify(config), "utf8");

      const result = await applySiteConfig(distPublicDir, siteConfigPath);
      expect(result.applied).toBe(true);

      const patchedIndex = await readFile(indexPath, "utf8");
      expect(patchedIndex).toContain('id="shadow-claw-site-config"');
      expect(patchedIndex).toContain("block-garden-select");
      expect(patchedIndex).toContain("block-garden-option");

      const copiedFavicon = await readFile(
        path.join(distPublicDir, "favicon.svg"),
        "utf8",
      );
      expect(copiedFavicon).toBe("<svg></svg>");

      const copied404 = await readFile(
        path.join(distPublicDir, "404.html"),
        "utf8",
      );
      expect(copied404).toContain("Block Garden - Not Found");

      const copiedManifest = JSON.parse(
        await readFile(path.join(distPublicDir, "manifest.json"), "utf8"),
      );
      expect(copiedManifest.name).toBe("Block Garden");
      expect(copiedManifest.start_url).toBe("/demo/");

      const copiedSitemap = await readFile(
        path.join(distPublicDir, "sitemap.xml"),
        "utf8",
      );
      expect(copiedSitemap).toContain("<urlset>");

      const copiedAsset = await readFile(
        path.join(distPublicDir, "assets", "demo-asset.png"),
        "utf8",
      );
      expect(copiedAsset).toBe("FAKE_PNG");
    });

    it("applies site configuration files from dedicated pages/resources directory layout", async () => {
      const distPublicDir = path.join(tmpDir, "dist/public");
      const pagesDir = path.join(tmpDir, "pages");
      const resourcesDir = path.join(pagesDir, "resources");
      await mkdir(distPublicDir, { recursive: true });
      await mkdir(resourcesDir, { recursive: true });

      const indexPath = path.join(distPublicDir, "index.html");
      const siteConfigPath = path.join(resourcesDir, "site-config.json");

      await writeFile(
        indexPath,
        '<!doctype html><html><head><script src="theme-init.js"></script></head><body></body></html>',
        "utf8",
      );

      await writeFile(
        path.join(resourcesDir, "favicon.svg"),
        '<svg id="demo-fav"></svg>',
        "utf8",
      );
      await writeFile(
        path.join(resourcesDir, "404.html"),
        "<title>Resource 404</title>",
        "utf8",
      );
      await writeFile(
        path.join(resourcesDir, "manifest.json"),
        JSON.stringify({ name: "Resources Manifest" }),
        "utf8",
      );

      const resAssetsDir = path.join(resourcesDir, "assets");
      await mkdir(resAssetsDir, { recursive: true });
      await writeFile(
        path.join(resAssetsDir, "icon.png"),
        "PNG_RESOURCE",
        "utf8",
      );

      const config = {
        site: { title: "Resources Demo" },
        branding: { faviconPath: "favicon.svg" },
      };
      await writeFile(siteConfigPath, JSON.stringify(config), "utf8");

      const result = await applySiteConfig(distPublicDir, siteConfigPath);
      expect(result.applied).toBe(true);

      const copiedFavicon = await readFile(
        path.join(distPublicDir, "favicon.svg"),
        "utf8",
      );
      expect(copiedFavicon).toContain("demo-fav");

      const copiedManifest = JSON.parse(
        await readFile(path.join(distPublicDir, "manifest.json"), "utf8"),
      );
      expect(copiedManifest.name).toBe("Resources Demo");

      const copiedAsset = await readFile(
        path.join(distPublicDir, "assets", "icon.png"),
        "utf8",
      );
      expect(copiedAsset).toBe("PNG_RESOURCE");
    });

    it("copies README.md and AGENTS.md from root and ignores them in pages/resources", async () => {
      const distPublicDir = path.join(tmpDir, "dist/public");
      const pagesDir = path.join(tmpDir, "pages");
      const resourcesDir = path.join(pagesDir, "resources");
      await mkdir(distPublicDir, { recursive: true });
      await mkdir(resourcesDir, { recursive: true });

      const indexPath = path.join(distPublicDir, "index.html");
      const siteConfigPath = path.join(tmpDir, "shadow-claw.config.json");

      await writeFile(
        indexPath,
        '<!doctype html><html><head><script src="theme-init.js"></script></head><body></body></html>',
        "utf8",
      );

      // Put files at root
      await writeFile(
        path.join(tmpDir, "README.md"),
        "# Root Readme Content",
        "utf8",
      );
      await writeFile(
        path.join(tmpDir, "AGENTS.md"),
        "# Root Agents Content",
        "utf8",
      );

      // Put stale/conflicting files in pages/resources
      await writeFile(
        path.join(resourcesDir, "README.md"),
        "# Stale Resources Readme",
        "utf8",
      );
      await writeFile(
        path.join(resourcesDir, "AGENTS.md"),
        "# Stale Resources Agents",
        "utf8",
      );

      const config = {
        site: { title: "Test Readme Agents Copy" },
      };
      await writeFile(siteConfigPath, JSON.stringify(config), "utf8");

      const result = await applySiteConfig(distPublicDir, siteConfigPath);
      expect(result.applied).toBe(true);

      const distReadme = await readFile(
        path.join(distPublicDir, "README.md"),
        "utf8",
      );
      expect(distReadme).toBe("# Root Readme Content");

      const distAgents = await readFile(
        path.join(distPublicDir, "AGENTS.md"),
        "utf8",
      );
      expect(distAgents).toBe("# Root Agents Content");

      const distReadmeUpper = await readFile(
        path.join(distPublicDir, "README.MD"),
        "utf8",
      );
      expect(distReadmeUpper).toBe("# Root Readme Content");

      const distAgentsUpper = await readFile(
        path.join(distPublicDir, "AGENTS.MD"),
        "utf8",
      );
      expect(distAgentsUpper).toBe("# Root Agents Content");
    });

    it("prefers the content repo's pages/resources branding asset over a same-path ShadowClaw default at the repo root", async () => {
      const distPublicDir = path.join(tmpDir, "dist/public");
      const repoRootDir = tmpDir;
      const pagesResourcesDir = path.join(repoRootDir, "pages/resources");
      await mkdir(distPublicDir, { recursive: true });
      await mkdir(pagesResourcesDir, { recursive: true });

      const indexPath = path.join(distPublicDir, "index.html");
      await writeFile(
        indexPath,
        "<!doctype html><html><head></head><body></body></html>",
        "utf8",
      );

      // Simulates ShadowClaw's own bundled default icon at the repo root.
      const defaultIconDir = path.join(repoRootDir, "assets/icons");
      await mkdir(defaultIconDir, { recursive: true });
      await writeFile(
        path.join(defaultIconDir, "favicon.ico"),
        "SHADOW_CLAW_DEFAULT_ICON",
        "utf8",
      );

      // Simulates the content repo's own override, copied to pages/resources/.
      const contentIconDir = path.join(pagesResourcesDir, "assets/icons");
      await mkdir(contentIconDir, { recursive: true });
      await writeFile(
        path.join(contentIconDir, "favicon.ico"),
        "CONTENT_REPO_CUSTOM_ICON",
        "utf8",
      );

      const siteConfigPath = path.join(repoRootDir, "site-config.json");
      const config = {
        branding: { faviconPath: "assets/icons/favicon.ico" },
      };
      await writeFile(siteConfigPath, JSON.stringify(config), "utf8");

      await copyBrandingAssets(config, distPublicDir, siteConfigPath);

      const copiedFavicon = await readFile(
        path.join(distPublicDir, "assets/icons/favicon.ico"),
        "utf8",
      );
      expect(copiedFavicon).toBe("CONTENT_REPO_CUSTOM_ICON");
    });

    it("prioritizes template resources (pages/resources/manifest.json) over root repository defaults", async () => {
      const distPublicDir = path.join(tmpDir, "dist/public");
      const pagesDir = path.join(tmpDir, "pages");
      const resourcesDir = path.join(pagesDir, "resources");
      await mkdir(distPublicDir, { recursive: true });
      await mkdir(resourcesDir, { recursive: true });

      const indexPath = path.join(distPublicDir, "index.html");
      const siteConfigPath = path.join(resourcesDir, "site-config.json");

      await writeFile(
        indexPath,
        "<!doctype html><html><head></head><body></body></html>",
        "utf8",
      );

      // Root-level default manifest (simulating shadow-claw/manifest.json)
      const rootManifestPath = path.join(tmpDir, "manifest.json");
      await writeFile(
        rootManifestPath,
        JSON.stringify({
          name: "ShadowClaw Root",
          screenshots: [
            {
              sizes: "1920x1050",
              src: "assets/screenshots/shadow-claw-screenshot-1920x1052.png",
            },
          ],
        }),
        "utf8",
      );

      // Template-level manifest in pages/resources/manifest.json
      const templateManifestPath = path.join(resourcesDir, "manifest.json");
      await writeFile(
        templateManifestPath,
        JSON.stringify({
          name: "Template Custom Manifest",
          screenshots: [
            {
              sizes: "1920x1052",
              src: "assets/screenshots/shadow-claw-screenshot-1920x1052.png",
            },
          ],
        }),
        "utf8",
      );

      const config = {
        site: { title: "Template App" },
      };
      await writeFile(siteConfigPath, JSON.stringify(config), "utf8");

      const result = await applySiteConfig(distPublicDir, siteConfigPath);
      expect(result.applied).toBe(true);

      const copiedManifest = JSON.parse(
        await readFile(path.join(distPublicDir, "manifest.json"), "utf8"),
      );
      expect(copiedManifest.screenshots[0].sizes).toBe("1920x1052");
    });

    it("applies site configuration supporting sitemap.txt", async () => {
      const distPublicDir = path.join(tmpDir, "dist/public");
      const pagesDir = path.join(tmpDir, "pages");
      const resourcesDir = path.join(pagesDir, "resources");
      await mkdir(distPublicDir, { recursive: true });
      await mkdir(resourcesDir, { recursive: true });

      const indexPath = path.join(distPublicDir, "index.html");
      const siteConfigPath = path.join(resourcesDir, "site-config.json");

      await writeFile(
        indexPath,
        "<!doctype html><html><head></head><body></body></html>",
        "utf8",
      );
      await writeFile(
        path.join(resourcesDir, "sitemap.txt"),
        "https://example.com/\nhttps://example.com/about",
        "utf8",
      );

      const config = {
        site: { title: "Sitemap Txt Demo" },
        sitemapPath: "sitemap.txt",
      };
      await writeFile(siteConfigPath, JSON.stringify(config), "utf8");

      const oldEnv = process.env.PAGES_ORIGIN;
      try {
        process.env.PAGES_ORIGIN = "https://demo.example.com/";
        const result = await applySiteConfig(distPublicDir, siteConfigPath);
        expect(result.applied).toBe(true);

        const copiedSitemapTxt = await readFile(
          path.join(distPublicDir, "sitemap.txt"),
          "utf8",
        );
        expect(copiedSitemapTxt).toContain(
          "https://demo.example.com/\nhttps://demo.example.com/about",
        );
      } finally {
        if (oldEnv !== undefined) {
          process.env.PAGES_ORIGIN = oldEnv;
        } else {
          delete process.env.PAGES_ORIGIN;
        }
      }
    });

    it("generates sitemap.xml from routes.json when no sitemap is provided", async () => {
      const distPublicDir = path.join(tmpDir, "dist/public");
      const resourcesDir = path.join(tmpDir, "pages", "resources");
      await mkdir(distPublicDir, { recursive: true });
      await mkdir(resourcesDir, { recursive: true });

      const siteConfigPath = path.join(resourcesDir, "site-config.json");
      await writeFile(
        path.join(distPublicDir, "index.html"),
        "<!doctype html><html><head></head><body></body></html>",
        "utf8",
      );
      await writeFile(
        path.join(resourcesDir, "routes.json"),
        JSON.stringify({
          routes: {
            "/pages/main/index.html": { prettyPath: "/main" },
            "/pages/main/a.md": { prettyPath: "/main/a" },
          },
        }),
        "utf8",
      );
      await writeFile(
        siteConfigPath,
        JSON.stringify({ site: { title: "Generated Sitemap" } }),
        "utf8",
      );

      const oldOrigin = process.env.PAGES_ORIGIN;
      const oldBase = process.env.PAGES_BASE_PATH;
      try {
        process.env.PAGES_ORIGIN = "https://demo.example.com/hub/";
        process.env.PAGES_BASE_PATH = "/hub/";
        await applySiteConfig(distPublicDir, siteConfigPath);

        const sitemap = await readFile(
          path.join(distPublicDir, "sitemap.xml"),
          "utf8",
        );
        expect(sitemap).toContain("<loc>https://demo.example.com/hub/</loc>");
        expect(sitemap).toContain(
          "<loc>https://demo.example.com/hub/main</loc>",
        );
        expect(sitemap).toContain(
          "<loc>https://demo.example.com/hub/main/a</loc>",
        );
      } finally {
        if (oldOrigin !== undefined) {
          process.env.PAGES_ORIGIN = oldOrigin;
        } else {
          delete process.env.PAGES_ORIGIN;
        }

        if (oldBase !== undefined) {
          process.env.PAGES_BASE_PATH = oldBase;
        } else {
          delete process.env.PAGES_BASE_PATH;
        }
      }
    });

    it("falls back to branding.siteUrl for generated sitemap origin", async () => {
      const distPublicDir = path.join(tmpDir, "dist/public");
      const resourcesDir = path.join(tmpDir, "pages", "resources");
      await mkdir(distPublicDir, { recursive: true });
      await mkdir(resourcesDir, { recursive: true });

      const siteConfigPath = path.join(resourcesDir, "site-config.json");
      await writeFile(
        path.join(distPublicDir, "index.html"),
        "<!doctype html><html><head></head><body></body></html>",
        "utf8",
      );
      await writeFile(
        path.join(resourcesDir, "routes.json"),
        JSON.stringify({
          routes: { "/pages/a.md": { prettyPath: "/about" } },
        }),
        "utf8",
      );
      await writeFile(
        siteConfigPath,
        JSON.stringify({ branding: { siteUrl: "https://site.example.com" } }),
        "utf8",
      );

      const oldOrigin = process.env.PAGES_ORIGIN;
      try {
        delete process.env.PAGES_ORIGIN;
        await applySiteConfig(distPublicDir, siteConfigPath);

        const sitemap = await readFile(
          path.join(distPublicDir, "sitemap.xml"),
          "utf8",
        );
        expect(sitemap).toContain("<loc>https://site.example.com/about</loc>");
      } finally {
        if (oldOrigin !== undefined) {
          process.env.PAGES_ORIGIN = oldOrigin;
        }
      }
    });

    it("prioritizes template custom asset icons over root repository default asset icons", async () => {
      const distPublicDir = path.join(tmpDir, "dist/public");
      const pagesDir = path.join(tmpDir, "pages");
      const resourcesDir = path.join(pagesDir, "resources");
      const rootAssetsIconsDir = path.join(tmpDir, "assets", "icons");
      const templateAssetsIconsDir = path.join(resourcesDir, "assets", "icons");

      await mkdir(distPublicDir, { recursive: true });
      await mkdir(rootAssetsIconsDir, { recursive: true });
      await mkdir(templateAssetsIconsDir, { recursive: true });

      const indexPath = path.join(distPublicDir, "index.html");
      const siteConfigPath = path.join(resourcesDir, "site-config.json");

      await writeFile(
        indexPath,
        "<!doctype html><html><head></head><body></body></html>",
        "utf8",
      );

      // Root repository default asset icon
      await writeFile(
        path.join(rootAssetsIconsDir, "96.png"),
        "ROOT_BASE_96_PNG",
        "utf8",
      );

      // Template-level custom asset icon
      await writeFile(
        path.join(templateAssetsIconsDir, "96.png"),
        "TEMPLATE_DEMO_96_PNG",
        "utf8",
      );

      const config = {
        site: { title: "Custom Asset Prioritization Test" },
        assets: ["assets"],
        pwa: { manifestPath: "manifest.json" },
      };
      await writeFile(siteConfigPath, JSON.stringify(config), "utf8");

      const result = await applySiteConfig(distPublicDir, siteConfigPath);
      expect(result.applied).toBe(true);

      const copied96Icon = await readFile(
        path.join(distPublicDir, "assets", "icons", "96.png"),
        "utf8",
      );
      expect(copied96Icon).toBe("TEMPLATE_DEMO_96_PNG");
    });

    it("resolves template assets relative to the repo root (not its parent) when site-config.json lives at the project root", async () => {
      const workspaceDir = path.join(tmpDir, "workspace");
      const repoDir = path.join(workspaceDir, "shadow-claw-template");
      const distPublicDir = path.join(repoDir, "dist/public");

      await mkdir(distPublicDir, { recursive: true });
      await mkdir(path.join(repoDir, "assets", "icons"), { recursive: true });
      await mkdir(path.join(workspaceDir, "assets", "icons"), {
        recursive: true,
      });

      const indexPath = path.join(distPublicDir, "index.html");
      await writeFile(
        indexPath,
        "<!doctype html><html><head></head><body></body></html>",
        "utf8",
      );

      await writeFile(
        path.join(repoDir, "assets", "icons", "96.png"),
        "REPO_ROOT_96_PNG",
        "utf8",
      );
      await writeFile(
        path.join(workspaceDir, "assets", "icons", "96.png"),
        "OUTSIDE_REPO_96_PNG",
        "utf8",
      );
      await writeFile(
        path.join(workspaceDir, "assets", "leaked-secret.txt"),
        "SHOULD_NOT_LEAK",
        "utf8",
      );

      const siteConfigPath = path.join(repoDir, "site-config.json");
      const config = {
        site: { title: "Root Config Demo" },
        assets: ["assets"],
      };
      await writeFile(siteConfigPath, JSON.stringify(config), "utf8");

      const result = await applySiteConfig(distPublicDir, siteConfigPath);
      expect(result.applied).toBe(true);

      const copiedIcon = await readFile(
        path.join(distPublicDir, "assets", "icons", "96.png"),
        "utf8",
      );
      expect(copiedIcon).toBe("REPO_ROOT_96_PNG");

      await expect(
        readFile(
          path.join(distPublicDir, "assets", "leaked-secret.txt"),
          "utf8",
        ),
      ).rejects.toThrow();
    });

    it("discovers pages/main/sidebar.html and injects it into dist/public/index.html", async () => {
      const distPublicDir = path.join(tmpDir, "dist/public");
      const repoDir = tmpDir;
      const pagesMainDir = path.join(repoDir, "pages/main");
      await mkdir(distPublicDir, { recursive: true });
      await mkdir(pagesMainDir, { recursive: true });

      const indexPath = path.join(distPublicDir, "index.html");
      await writeFile(
        indexPath,
        "<!doctype html><html><head></head><body><shadow-claw></shadow-claw></body></html>",
        "utf8",
      );

      const sidebarContent =
        '<nav class="my-sidebar"><a href="/about">About Us</a></nav>';
      await writeFile(
        path.join(pagesMainDir, "sidebar.html"),
        sidebarContent,
        "utf8",
      );

      const siteConfigPath = path.join(repoDir, "shadow-claw.config.json");
      const config = {
        site: { title: "Custom Sidebar Site" },
      };
      await writeFile(siteConfigPath, JSON.stringify(config), "utf8");

      const result = await applySiteConfig(distPublicDir, siteConfigPath);
      expect(result.applied).toBe(true);

      const patchedIndex = await readFile(indexPath, "utf8");
      expect(patchedIndex).toContain('slot="sidebar"');
      expect(patchedIndex).toContain("About Us");
    });

    it("generates RSS 2.0, Atom, and RDF feeds when feed.enabled is true", async () => {
      const distPublicDir = path.join(tmpDir, "dist/public");
      const pagesDir = path.join(tmpDir, "pages");
      await mkdir(distPublicDir, { recursive: true });
      await mkdir(pagesDir, { recursive: true });

      const indexPath = path.join(distPublicDir, "index.html");
      const siteConfigPath = path.join(pagesDir, "site-config.json");
      const routesPath = path.join(pagesDir, "routes.json");

      await writeFile(
        indexPath,
        '<!doctype html><html><head><script src="theme-init.js"></script></head><body><script type="module" src="index.js"></script></body></html>',
        "utf8",
      );

      const routes = {
        routes: {
          "/pages/main/index.html": { prettyPath: "/" },
          "/pages/main/first-post.md": {
            prettyPath: "/posts/first/",
            title: "First Post",
            date: "2026-01-01T00:00:00Z",
            description: "First post description",
          },
        },
      };
      await writeFile(routesPath, JSON.stringify(routes), "utf8");

      const config = {
        site: { title: "Feed Site", description: "Feed Description" },
        branding: { siteUrl: "https://example.com" },
        feed: { enabled: true },
      };
      await writeFile(siteConfigPath, JSON.stringify(config), "utf8");

      const result = await applySiteConfig(distPublicDir, siteConfigPath);
      expect(result.applied).toBe(true);

      const rssXml = await readFile(
        path.join(distPublicDir, "feed/rss.xml"),
        "utf8",
      );
      expect(rssXml).toContain("<title>Feed Site</title>");
      expect(rssXml).toContain("<title>First Post</title>");
      expect(rssXml).toContain("<link>https://example.com/posts/first/</link>");

      const atomXml = await readFile(
        path.join(distPublicDir, "feed/atom/atom.xml"),
        "utf8",
      );
      expect(atomXml).toContain('<title type="text">Feed Site</title>');
      expect(atomXml).toContain(
        '<title type="html"><![CDATA[First Post]]></title>',
      );

      const rdfXml = await readFile(
        path.join(distPublicDir, "feed/rdf/index.xml"),
        "utf8",
      );
      expect(rdfXml).toContain("<title>Feed Site</title>");
      expect(rdfXml).toContain("<title>First Post</title>");

      const rssHtml = await readFile(
        path.join(distPublicDir, "feed/index.html"),
        "utf8",
      );
      expect(rssHtml).toContain('content="0; url=rss.xml"');

      const atomHtml = await readFile(
        path.join(distPublicDir, "feed/atom/index.html"),
        "utf8",
      );
      expect(atomHtml).toContain('content="0; url=atom.xml"');

      const rdfHtml = await readFile(
        path.join(distPublicDir, "feed/rdf/index.html"),
        "utf8",
      );
      expect(rdfHtml).toContain('content="0; url=index.xml"');

      const patchedIndex = await readFile(indexPath, "utf8");
      expect(patchedIndex).toContain('type="application/rss+xml"');
    });

    it("does not generate feeds when feed is not enabled", async () => {
      const distPublicDir = path.join(tmpDir, "dist/public");
      const pagesDir = path.join(tmpDir, "pages");
      await mkdir(distPublicDir, { recursive: true });
      await mkdir(pagesDir, { recursive: true });

      const indexPath = path.join(distPublicDir, "index.html");
      const siteConfigPath = path.join(pagesDir, "site-config.json");

      await writeFile(
        indexPath,
        '<!doctype html><html><head><script src="theme-init.js"></script></head><body><script type="module" src="index.js"></script></body></html>',
        "utf8",
      );

      const config = {
        site: { title: "No Feed Site" },
        branding: { siteUrl: "https://example.com" },
      };
      await writeFile(siteConfigPath, JSON.stringify(config), "utf8");

      await applySiteConfig(distPublicDir, siteConfigPath);

      let exists = false;
      try {
        await stat(path.join(distPublicDir, "feed"));
        exists = true;
      } catch {}
      expect(exists).toBe(false);
    });

    it("patches share/share-target.html base href when present", async () => {
      const distPublicDir = path.join(tmpDir, "dist/public");
      const shareDir = path.join(distPublicDir, "share");
      await mkdir(shareDir, { recursive: true });

      const indexPath = path.join(distPublicDir, "index.html");
      const sharePath = path.join(shareDir, "share-target.html");
      const siteConfigPath = path.join(tmpDir, "site-config.json");

      await writeFile(
        indexPath,
        '<!doctype html><html><head><base href="/" /></head><body></body></html>',
        "utf8",
      );
      await writeFile(
        sharePath,
        '<!doctype html><html><head><base href="/shadow-claw/" /></head><body></body></html>',
        "utf8",
      );

      const config = {
        branding: { siteUrl: "https://kherrick.github.io/block-garden/" },
      };
      await writeFile(siteConfigPath, JSON.stringify(config), "utf8");

      // In production
      await applySiteConfig(distPublicDir, siteConfigPath, {
        isProduction: true,
      });

      const shareContentProd = await readFile(sharePath, "utf8");
      expect(shareContentProd).toContain('<base href="/block-garden/" />');

      // In development
      await applySiteConfig(distPublicDir, siteConfigPath, {
        isProduction: false,
      });

      const shareContentDev = await readFile(sharePath, "utf8");
      expect(shareContentDev).toContain('<base href="/" />');
    });

    it("synthesizes non-lobster raster icons from template branding and normalizes .svg appleTouchIconPath to assets/icons/180.png", async () => {
      const distPublicDir = path.join(tmpDir, "dist/public");
      const distIconsDir = path.join(distPublicDir, "assets/icons");
      const shareDir = path.join(distPublicDir, "share");
      await mkdir(distIconsDir, { recursive: true });
      await mkdir(shareDir, { recursive: true });

      // Seed dist/public/assets/icons/180.png with the actual ShadowClaw red lobster icon
      const repoRoot = path.resolve(
        new URL("../../..", import.meta.url).pathname,
      );
      const lobster180 = await readFile(
        path.join(repoRoot, "assets/icons/180.png"),
      );
      await writeFile(path.join(distIconsDir, "180.png"), lobster180);

      const indexPath = path.join(distPublicDir, "index.html");
      await writeFile(
        indexPath,
        '<!doctype html><html><head><link href="assets/icons/favicon.ico" rel="icon" type="image/x-icon" /><link href="assets/icons/180.png" rel="apple-touch-icon" /><script src="theme-init.js"></script></head><body><shadow-claw></shadow-claw></body></html>',
        "utf8",
      );

      const siteConfigPath = path.join(tmpDir, "shadow-claw.config.json");
      const config = {
        site: {
          title: "TinyDuino LightMeter",
          themeColor: "#060d14",
        },
        branding: {
          titleText: "TinyDuino LightMeter",
          faviconPath: "assets/icons/favicon.svg",
          appleTouchIconPath: "assets/icons/favicon.svg",
          logoSlotHtml:
            '<svg class="header-title-logo" viewBox="0 0 32 32" fill="none" xmlns="http://www.w3.org/2000/svg"><rect width="32" height="32" rx="8" fill="#060d14"/><circle cx="16" cy="16" r="6" fill="#38bdf8"/></svg>',
        },
        pwa: {
          shortName: "LightMeter",
        },
      };
      await writeFile(siteConfigPath, JSON.stringify(config), "utf8");

      await applySiteConfig(distPublicDir, siteConfigPath);

      const patchedIndex = await readFile(indexPath, "utf8");
      // apple-touch-icon should resolve to raster 180.png instead of .svg with multi-size iOS links
      expect(patchedIndex).toContain(
        '<link rel="apple-touch-icon" sizes="180x180" href="/assets/icons/180.png" />',
      );
      expect(patchedIndex).toContain(
        '<link rel="apple-touch-icon" sizes="167x167" href="/assets/icons/167.png" />',
      );
      expect(patchedIndex).toContain(
        '<link rel="apple-touch-icon" sizes="152x152" href="/assets/icons/152.png" />',
      );
      expect(patchedIndex).toContain(
        '<link rel="apple-touch-icon" href="/assets/icons/180.png" />',
      );
      expect(patchedIndex).toContain(
        '<meta name="apple-mobile-web-app-title" content="LightMeter" />',
      );

      // And 180.png + root apple-touch-icon.png must exist and not be the red lobster icon
      const updated180 = await readFile(path.join(distIconsDir, "180.png"));
      expect(isDefaultShadowClawIconBuffer(updated180)).toBe(false);

      const rootAppleTouch = await readFile(
        path.join(distPublicDir, "apple-touch-icon.png"),
      );
      expect(isDefaultShadowClawIconBuffer(rootAppleTouch)).toBe(false);
    });

    it("prefixes multi-size apple-touch-icon and manifest links with basePath in applySiteConfig", async () => {
      const distPublicDir = path.join(tmpDir, "dist/public");
      await mkdir(distPublicDir, { recursive: true });

      const indexPath = path.join(distPublicDir, "index.html");
      await writeFile(
        indexPath,
        '<!doctype html><html><head><base href="/" /><link rel="manifest" href="manifest.json" /><link href="assets/icons/favicon.ico" rel="icon" type="image/x-icon" /><link href="assets/icons/180.png" rel="apple-touch-icon" /><script src="theme-init.js"></script></head><body><shadow-claw></shadow-claw></body></html>',
        "utf8",
      );

      const siteConfigPath = path.join(tmpDir, "shadow-claw.config.json");
      await writeFile(
        siteConfigPath,
        JSON.stringify({
          site: { title: "ShadowClaw DAW", themeColor: "#0e1415" },
          branding: {
            siteUrl: "https://xt-ml.github.io/shadow-claw-daw/",
            faviconPath: "assets/icons/favicon.svg",
            appleTouchIconPath: "assets/icons/180.png",
            logoSlotHtml:
              '<svg class="header-title-logo" viewBox="0 0 32 32" fill="none" xmlns="http://www.w3.org/2000/svg"><rect width="32" height="32" rx="8" fill="#1a2121"/><path d="M10 20V12M14 24V8" stroke="#9df0f8" stroke-width="2"/></svg>',
          },
          pwa: { manifestPath: "manifest.json" },
        }),
        "utf8",
      );

      await applySiteConfig(distPublicDir, siteConfigPath, {
        isProduction: true,
        basePath: "/shadow-claw-daw/",
      });

      const patchedIndex = await readFile(indexPath, "utf8");
      expect(patchedIndex).toContain(
        '<link rel="manifest" href="/shadow-claw-daw/manifest.json" />',
      );
      expect(patchedIndex).toContain(
        '<link rel="icon" href="/shadow-claw-daw/assets/icons/favicon.svg" type="image/svg+xml" />',
      );
      expect(patchedIndex).toContain(
        '<link rel="apple-touch-icon" sizes="180x180" href="/shadow-claw-daw/assets/icons/180.png" />',
      );
      expect(patchedIndex).toContain(
        '<link rel="apple-touch-icon" sizes="167x167" href="/shadow-claw-daw/assets/icons/167.png" />',
      );
      expect(patchedIndex).toContain(
        '<link rel="apple-touch-icon" sizes="152x152" href="/shadow-claw-daw/assets/icons/152.png" />',
      );
      expect(patchedIndex).toContain(
        '<link rel="apple-touch-icon" href="/shadow-claw-daw/assets/icons/180.png" />',
      );
      expect(
        await stat(path.join(distPublicDir, "apple-touch-icon.png")),
      ).toBeTruthy();
    });

    it("emits shadow-claw-kiosk-mode meta tag when webvm.mode is kiosk and omits it otherwise", () => {
      const sampleHtml = `<!doctype html><html lang="en"><head><title>ShadowClaw</title><script src="theme-init.js"></script></head><body><shadow-claw></shadow-claw></body></html>`;
      const kioskPatched = patchIndexHtml(sampleHtml, {
        webvm: { enabled: true, mode: "kiosk" },
      });
      expect(kioskPatched).toContain(
        '<meta name="shadow-claw-kiosk-mode" content="true" />',
      );
      expect(
        kioskPatched.indexOf('name="shadow-claw-kiosk-mode"'),
      ).toBeLessThan(kioskPatched.indexOf('<script src="theme-init.js">'));

      const standardPatched = patchIndexHtml(sampleHtml, {
        webvm: { enabled: true, mode: "standard" },
      });
      expect(standardPatched).not.toContain("shadow-claw-kiosk-mode");
    });

    it("resolves webvm.recipes files into distPublicDir during applySiteConfig", async () => {
      const sampleHtml = `<!doctype html><html lang="en"><head><title>ShadowClaw</title><script src="theme-init.js"></script></head><body><shadow-claw></shadow-claw></body></html>`;
      const tempDir = path.join(
        os.tmpdir(),
        `sc-apply-webvm-${Date.now()}-${Math.random()}`,
      );
      const distPublicDir = path.join(tempDir, "dist/public");
      await mkdir(path.join(tempDir, ".well-known/recipes/files"), {
        recursive: true,
      });
      await mkdir(distPublicDir, { recursive: true });

      try {
        await writeFile(
          path.join(tempDir, ".well-known/recipes/files/boot.sh"),
          "#!/bin/sh\necho ok\n",
          "utf8",
        );
        await writeFile(
          path.join(tempDir, ".well-known/recipes/xeyes.recipe.json"),
          JSON.stringify({
            schemaVersion: "1.0",
            id: "xeyes-demo",
            name: "Xeyes",
            packages: { apk: ["xeyes"] },
            files: [
              {
                src: "./files/boot.sh",
                dest: "/usr/local/bin/boot.sh",
                mode: "0755",
              },
            ],
            entrypoint: ["xeyes"],
          }),
          "utf8",
        );
        const siteConfigPath = path.join(tempDir, "shadow-claw.config.json");
        await writeFile(
          siteConfigPath,
          JSON.stringify({
            site: { title: "Xeyes Appliance" },
            webvm: {
              enabled: true,
              mode: "kiosk",
              recipes: ["./.well-known/recipes/xeyes.recipe.json"],
            },
          }),
          "utf8",
        );
        const indexPath = path.join(distPublicDir, "index.html");
        await writeFile(indexPath, sampleHtml, "utf8");

        await applySiteConfig(distPublicDir, siteConfigPath, {
          isProduction: true,
        });

        const patchedIndex = await readFile(indexPath, "utf8");
        expect(patchedIndex).toContain(
          '<meta name="shadow-claw-kiosk-mode" content="true" />',
        );
        expect(patchedIndex).toContain("xeyes-demo");
        const match = patchedIndex.match(
          /<script id="shadow-claw-site-config" type="application\/json">([\s\S]*?)<\/script>/,
        );
        expect(match).not.toBeNull();
        const embeddedConfig = JSON.parse(match![1]!);
        expect(embeddedConfig.webvm.recipes[0].files[0].src).toBe(
          "webvm-recipes/xeyes-demo/boot.sh",
        );

        const copiedBoot = await readFile(
          path.join(distPublicDir, "webvm-recipes/xeyes-demo/boot.sh"),
          "utf8",
        );
        expect(copiedBoot).toBe("#!/bin/sh\necho ok\n");
      } finally {
        await rm(tempDir, { recursive: true, force: true });
      }
    });
  });

  describe("bluesky opt-in integration", () => {
    it("leaves sites without bluesky config completely untouched", async () => {
      const tempDir = await mkdtemp(path.join(os.tmpdir(), "sc-bsky-off-"));
      try {
        const distPublicDir = path.join(tempDir, "dist/public");
        await mkdir(distPublicDir, { recursive: true });
        const indexPath = path.join(distPublicDir, "index.html");
        await writeFile(
          indexPath,
          "<!doctype html><html><head><title>Site</title></head><body><shadow-claw></shadow-claw></body></html>",
          "utf8",
        );
        const siteConfigPath = path.join(tempDir, "shadow-claw.config.json");
        await writeFile(
          siteConfigPath,
          JSON.stringify({ site: { title: "Plain Site" } }),
          "utf8",
        );

        await applySiteConfig(distPublicDir, siteConfigPath, {
          isProduction: true,
        });

        const patchedIndex = await readFile(indexPath, "utf8");
        expect(patchedIndex).not.toContain('rel="me"');
        expect(patchedIndex).not.toContain('"bluesky"');
        await expect(
          readFile(path.join(distPublicDir, ".well-known/atproto-did"), "utf8"),
        ).rejects.toThrow();
      } finally {
        await rm(tempDir, { recursive: true, force: true });
      }
    });

    it("emits .well-known/atproto-did and rel=me when opted in with BLUESKY_DID", async () => {
      const tempDir = await mkdtemp(path.join(os.tmpdir(), "sc-bsky-on-"));
      const prevDid = process.env.BLUESKY_DID;
      process.env.BLUESKY_DID = "did:plc:ewvi7nxzyoun6zhxrhs64oiz";
      try {
        const distPublicDir = path.join(tempDir, "dist/public");
        await mkdir(distPublicDir, { recursive: true });
        const indexPath = path.join(distPublicDir, "index.html");
        await writeFile(
          indexPath,
          "<!doctype html><html><head><title>Site</title></head><body><shadow-claw></shadow-claw></body></html>",
          "utf8",
        );
        const siteConfigPath = path.join(tempDir, "shadow-claw.config.json");
        await writeFile(
          siteConfigPath,
          JSON.stringify({
            site: { title: "infinitym.ca" },
            bluesky: {
              enabled: true,
              handle: "infinitym.ca",
              did: "",
              comments: { enabled: true, autoAppend: true },
            },
          }),
          "utf8",
        );

        await applySiteConfig(distPublicDir, siteConfigPath, {
          isProduction: true,
        });

        const didFile = await readFile(
          path.join(distPublicDir, ".well-known/atproto-did"),
          "utf8",
        );
        expect(didFile).toBe("did:plc:ewvi7nxzyoun6zhxrhs64oiz");

        const patchedIndex = await readFile(indexPath, "utf8");
        expect(patchedIndex).toContain(
          '<link rel="me" href="https://bsky.app/profile/infinitym.ca" />',
        );
        const match = patchedIndex.match(
          /<script id="shadow-claw-site-config" type="application\/json">([\s\S]*?)<\/script>/,
        );
        expect(match).not.toBeNull();
        const embedded = JSON.parse(match![1]!);
        expect(embedded.bluesky.did).toBe("did:plc:ewvi7nxzyoun6zhxrhs64oiz");
        expect(embedded.bluesky.comments.autoAppend).toBe(true);
      } finally {
        if (prevDid === undefined) {
          delete process.env.BLUESKY_DID;
        } else {
          process.env.BLUESKY_DID = prevDid;
        }
        await rm(tempDir, { recursive: true, force: true });
      }
    });

    it("populates bluesky.did from existing .well-known/atproto-did when enabled without did", async () => {
      const tempDir = await mkdtemp(path.join(os.tmpdir(), "sc-bsky-exist-"));
      const prevDid = process.env.BLUESKY_DID;
      delete process.env.BLUESKY_DID;
      try {
        const distPublicDir = path.join(tempDir, "dist/public");
        await mkdir(path.join(distPublicDir, ".well-known"), {
          recursive: true,
        });
        const existingDid = "did:plc:mqqqai6uxs6iml26eajlgfhw";
        await writeFile(
          path.join(distPublicDir, ".well-known/atproto-did"),
          `${existingDid}\n`,
          "utf8",
        );
        const indexPath = path.join(distPublicDir, "index.html");
        await writeFile(
          indexPath,
          "<!doctype html><html><head><title>Site</title></head><body><shadow-claw></shadow-claw></body></html>",
          "utf8",
        );
        const siteConfigPath = path.join(tempDir, "shadow-claw.config.json");
        await writeFile(
          siteConfigPath,
          JSON.stringify({
            site: { title: "infinitym.ca" },
            bluesky: {
              enabled: true,
              handle: "infinitym.ca",
              did: "",
            },
          }),
          "utf8",
        );

        await applySiteConfig(distPublicDir, siteConfigPath, {
          isProduction: true,
        });

        const patchedIndex = await readFile(indexPath, "utf8");
        const match = patchedIndex.match(
          /<script id="shadow-claw-site-config" type="application\/json">([\s\S]*?)<\/script>/,
        );
        expect(match).not.toBeNull();
        const embedded = JSON.parse(match![1]!);
        expect(embedded.bluesky.did).toBe(existingDid);
        expect(logSpy).toHaveBeenCalledWith(
          expect.stringContaining(
            `Using existing .well-known/atproto-did (${existingDid})`,
          ),
        );

        // Disabled config ignores existing .well-known/atproto-did
        await writeFile(
          siteConfigPath,
          JSON.stringify({
            site: { title: "Plain Site" },
          }),
          "utf8",
        );
        await writeFile(
          indexPath,
          "<!doctype html><html><head><title>Site</title></head><body><shadow-claw></shadow-claw></body></html>",
          "utf8",
        );
        await applySiteConfig(distPublicDir, siteConfigPath, {
          isProduction: true,
        });
        const disabledIndex = await readFile(indexPath, "utf8");
        expect(disabledIndex).not.toContain('"bluesky"');
      } finally {
        if (prevDid !== undefined) {
          process.env.BLUESKY_DID = prevDid;
        }
        await rm(tempDir, { recursive: true, force: true });
      }
    });
  });

  describe("ARD manifest generation", () => {
    it("emits .well-known/ard.json matching branding.siteUrl and injects link rel=ard", async () => {
      const tempDir = await mkdtemp(path.join(os.tmpdir(), "sc-apply-ard-"));
      try {
        const distPublicDir = path.join(tempDir, "dist/public");
        await mkdir(distPublicDir, { recursive: true });
        const siteConfigPath = path.join(tempDir, "shadow-claw.config.json");
        const indexPath = path.join(distPublicDir, "index.html");

        await writeFile(
          siteConfigPath,
          JSON.stringify({
            site: { title: "Demo Portal", description: "Demo ARD site." },
            branding: { siteUrl: "https://demo.example.com" },
          }),
          "utf8",
        );
        await writeFile(
          indexPath,
          "<!doctype html><html><head><title>Demo</title></head><body><shadow-claw></shadow-claw></body></html>",
          "utf8",
        );

        await applySiteConfig(distPublicDir, siteConfigPath, {
          isProduction: true,
        });

        const ard = JSON.parse(
          await readFile(
            path.join(distPublicDir, ".well-known/ard.json"),
            "utf8",
          ),
        );
        expect(ard.specVersion).toBe("1.0");
        expect(ard.entries[0].identifier).toBe(
          "urn:air:demo.example.com:mcp:shadow-claw",
        );
        expect(ard.entries[0].url).toBe(
          "https://demo.example.com/.well-known/mcp.json",
        );

        const patchedHtml = await readFile(indexPath, "utf8");
        expect(patchedHtml).toContain(
          '<link rel="ard" href="/.well-known/ard.json" type="application/json" />',
        );
      } finally {
        await rm(tempDir, { recursive: true, force: true });
      }
    });

    it("adds OKF bundle entry to .well-known/ard.json when okf is enabled and index.md exists", async () => {
      const tempDir = await mkdtemp(
        path.join(os.tmpdir(), "sc-apply-ard-okf-"),
      );
      try {
        const distPublicDir = path.join(tempDir, "dist/public");
        const knowledgeDir = path.join(distPublicDir, ".agents/knowledge");
        await mkdir(knowledgeDir, { recursive: true });
        await writeFile(
          path.join(knowledgeDir, "index.md"),
          '---\nokf_version: "0.3"\ntitle: Demo KB\n---\n# Demo KB\n',
          "utf8",
        );

        const siteConfigPath = path.join(tempDir, "shadow-claw.config.json");
        const indexPath = path.join(distPublicDir, "index.html");
        await writeFile(
          siteConfigPath,
          JSON.stringify({
            site: { title: "Demo Portal", description: "Demo ARD + OKF." },
            branding: { siteUrl: "https://demo.example.com" },
            okf: true,
          }),
          "utf8",
        );
        await writeFile(
          indexPath,
          "<!doctype html><html><head><title>Demo</title></head><body><shadow-claw></shadow-claw></body></html>",
          "utf8",
        );

        await applySiteConfig(distPublicDir, siteConfigPath, {
          isProduction: true,
        });

        const ard = JSON.parse(
          await readFile(
            path.join(distPublicDir, ".well-known/ard.json"),
            "utf8",
          ),
        );
        expect(ard.entries).toHaveLength(2);
        expect(ard.entries[1]).toMatchObject({
          identifier: "urn:air:demo.example.com:okf:shadow-claw",
          type: "text/markdown",
          url: "https://demo.example.com/.agents/knowledge/index.md",
        });
      } finally {
        await rm(tempDir, { recursive: true, force: true });
      }
    });

    it("uses basePath for link rel=ard and skips when ard is false", async () => {
      const tempDir = await mkdtemp(
        path.join(os.tmpdir(), "sc-apply-ard-off-"),
      );
      try {
        const distPublicDir = path.join(tempDir, "dist/public");
        await mkdir(distPublicDir, { recursive: true });
        const siteConfigPath = path.join(tempDir, "shadow-claw.config.json");
        const indexPath = path.join(distPublicDir, "index.html");

        await writeFile(
          siteConfigPath,
          JSON.stringify({
            site: { title: "Subpath" },
            branding: { siteUrl: "https://xt-ml.github.io/xeyes/" },
          }),
          "utf8",
        );
        await writeFile(
          indexPath,
          "<!doctype html><html><head><title>Sub</title></head><body><shadow-claw></shadow-claw></body></html>",
          "utf8",
        );

        await applySiteConfig(distPublicDir, siteConfigPath, {
          isProduction: true,
          basePath: "/xeyes/",
        });
        expect(await readFile(indexPath, "utf8")).toContain(
          '<link rel="ard" href="/xeyes/.well-known/ard.json" type="application/json" />',
        );

        await rm(path.join(distPublicDir, ".well-known"), {
          recursive: true,
          force: true,
        });
        await writeFile(
          siteConfigPath,
          JSON.stringify({
            site: { title: "No ARD" },
            ard: false,
          }),
          "utf8",
        );
        await writeFile(
          indexPath,
          "<!doctype html><html><head><title>No ARD</title></head><body><shadow-claw></shadow-claw></body></html>",
          "utf8",
        );
        await applySiteConfig(distPublicDir, siteConfigPath, {
          isProduction: true,
        });
        expect(await readFile(indexPath, "utf8")).not.toContain('rel="ard"');
        await expect(
          stat(path.join(distPublicDir, ".well-known/ard.json")),
        ).rejects.toThrow();
      } finally {
        await rm(tempDir, { recursive: true, force: true });
      }
    });
  });
});
