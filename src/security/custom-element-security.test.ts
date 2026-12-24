import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";

import {
  configureCustomElementSecurity,
  DEFAULT_ALLOWED_CUSTOM_ELEMENTS,
  DEFAULT_ALLOWED_CUSTOM_ELEMENT_HOST_PATTERNS,
  DEFAULT_IFRAME_SANDBOX_POLICY,
  getAllowedCustomElementHostPatterns,
  getAllowedCustomElements,
  getApprovedCustomElementScriptDescriptors,
  getApprovedCustomElementScripts,
  getCustomElementPurifyConfig,
  getIframeCsp,
  getIframeSandboxPolicy,
  hasApprovedCustomElement,
  installCustomElementDomGuard,
  installCustomElementsRegistryGuard,
  isAllowedCustomElement,
  isApprovedScript,
  isSafeCustomElementSource,
  loadApprovedCustomElementScript,
  loadCustomElementSecurityFromDb,
  setAllowedCustomElementHostPatterns,
  setAllowedCustomElements,
  setApprovedCustomElementScripts,
  setIframeSandboxPolicy,
  uninstallCustomElementsRegistryGuard,
} from "./custom-element-security.js";
import { sanitizeHtml } from "../utils/utils.js";
import { CONFIG_KEYS } from "../config/config.js";
import { resetRuntimeAssetBaseCache } from "../utils/runtime-assets.js";

describe("custom-element-security", () => {
  beforeEach(() => {
    // Reset to defaults
    setAllowedCustomElements(DEFAULT_ALLOWED_CUSTOM_ELEMENTS);
    setAllowedCustomElementHostPatterns(
      DEFAULT_ALLOWED_CUSTOM_ELEMENT_HOST_PATTERNS,
    );
    setApprovedCustomElementScripts([]);
    uninstallCustomElementsRegistryGuard();
  });

  afterEach(() => {
    setApprovedCustomElementScripts([]);
    uninstallCustomElementsRegistryGuard();
  });

  describe("isAllowedCustomElement", () => {
    it("rejects custom elements by default", () => {
      expect(isAllowedCustomElement("block-garden")).toBe(false);
      expect(isAllowedCustomElement("sprite-garden")).toBe(false);
      expect(isAllowedCustomElement("x-pwgen")).toBe(false);
      expect(isAllowedCustomElement("malicious-tag")).toBe(false);
    });

    it("always permits built-in shadow-claw elements", () => {
      expect(isAllowedCustomElement("shadow-claw")).toBe(true);
      expect(isAllowedCustomElement("shadow-claw-pages")).toBe(true);
      expect(isAllowedCustomElement("shadow-claw-chat")).toBe(true);
      expect(isAllowedCustomElement("shadow-claw-dialog")).toBe(true);
    });

    it("permits standard non-custom HTML tags", () => {
      expect(isAllowedCustomElement("div")).toBe(true);
      expect(isAllowedCustomElement("p")).toBe(true);
      expect(isAllowedCustomElement("span")).toBe(true);
      expect(isAllowedCustomElement("article")).toBe(true);
    });

    it("allows configured custom elements", () => {
      setAllowedCustomElements(["block-garden", "sprite-garden", "x-pwgen"]);

      expect(isAllowedCustomElement("block-garden")).toBe(true);
      expect(isAllowedCustomElement("sprite-garden")).toBe(true);
      expect(isAllowedCustomElement("x-pwgen")).toBe(true);
      expect(isAllowedCustomElement("BLOCK-GARDEN")).toBe(true);
      expect(isAllowedCustomElement("unapproved-element")).toBe(false);
    });
  });

  describe("isSafeCustomElementSource", () => {
    it("rejects external domains by default", () => {
      expect(
        isSafeCustomElementSource(
          "https://kherrick.github.io/block-garden/index.mjs",
        ),
      ).toBe(false);
      expect(
        isSafeCustomElementSource("https://evil.com/block-garden/index.mjs"),
      ).toBe(false);
    });

    it("allows blob URLs and same-origin relative URLs", () => {
      expect(isSafeCustomElementSource("blob:http://localhost/1234")).toBe(
        true,
      );
      expect(isSafeCustomElementSource("/assets/script.js")).toBe(true);
      expect(isSafeCustomElementSource("./local-component.mjs")).toBe(true);
    });

    it("rejects javascript: and data: URIs", () => {
      expect(isSafeCustomElementSource("javascript:alert(1)")).toBe(false);
      expect(isSafeCustomElementSource("data:text/javascript,alert(1)")).toBe(
        false,
      );
    });

    it("allows URLs matching approved domain patterns", () => {
      setAllowedCustomElementHostPatterns([
        "kherrick.github.io",
        "xt-ml.github.io",
      ]);

      expect(
        isSafeCustomElementSource(
          "https://kherrick.github.io/block-garden/block-garden-bundle-min.mjs",
        ),
      ).toBe(true);
      expect(
        isSafeCustomElementSource(
          "https://xt-ml.github.io/components/engine.mjs",
        ),
      ).toBe(true);
      expect(
        isSafeCustomElementSource("https://attacker.github.io/malicious.js"),
      ).toBe(false);
      expect(isSafeCustomElementSource("https://evil.com/bundle.js")).toBe(
        false,
      );
    });
  });

  describe("configureCustomElementSecurity", () => {
    it("configures security from structured site-config object", () => {
      configureCustomElementSecurity({
        customElements: {
          allowedElements: ["block-garden", "sprite-garden"],
          allowedDomains: ["kherrick.github.io", "xt-ml.github.io"],
        },
      });

      expect(getAllowedCustomElements()).toEqual([
        "block-garden",
        "sprite-garden",
      ]);
      expect(getAllowedCustomElementHostPatterns()).toEqual([
        "kherrick.github.io",
        "xt-ml.github.io",
      ]);
      expect(isAllowedCustomElement("block-garden")).toBe(true);
      expect(
        isSafeCustomElementSource(
          "https://kherrick.github.io/block-garden/index.mjs",
        ),
      ).toBe(true);
    });
  });

  describe("installCustomElementsRegistryGuard", () => {
    it("blocks registration of unapproved custom elements by throwing", () => {
      setAllowedCustomElements(["block-garden"]);
      installCustomElementsRegistryGuard();

      class BlockGardenEl extends HTMLElement {}
      class UnapprovedEl extends HTMLElement {}

      expect(() => {
        customElements.define("block-garden", BlockGardenEl);
      }).not.toThrow();

      expect(() => {
        customElements.define("unapproved-el", UnapprovedEl);
      }).toThrow(/Registration blocked: <unapproved-el>/);
    });
  });

  describe("DOMPurify integration via sanitizeHtml", () => {
    it("strips unapproved custom elements during sanitization", () => {
      setAllowedCustomElements([]);

      const dirty = `
        <article>
          <h1>Test</h1>
          <block-garden id="game"></block-garden>
          <unapproved-tag>Secret</unapproved-tag>
        </article>
      `;

      const clean = sanitizeHtml(dirty);

      expect(clean).toContain("<h1>Test</h1>");
      expect(clean).not.toContain("<block-garden");
      expect(clean).not.toContain("<unapproved-tag");
    });

    it("preserves approved custom elements during sanitization", () => {
      setAllowedCustomElements(["block-garden", "sprite-garden"]);

      const dirty = `
        <article>
          <h1>Meadow</h1>
          <block-garden class="garden-view"></block-garden>
          <sprite-garden></sprite-garden>
          <evil-widget></evil-widget>
        </article>
      `;

      const clean = sanitizeHtml(dirty);

      expect(clean).toContain("<h1>Meadow</h1>");
      expect(clean).toContain(
        '<block-garden class="garden-view"></block-garden>',
      );
      expect(clean).toContain("<sprite-garden></sprite-garden>");
      expect(clean).not.toContain("<evil-widget");
    });
  });

  describe("installCustomElementDomGuard", () => {
    it("removes unapproved custom element nodes added to the DOM", async () => {
      setAllowedCustomElements(["block-garden"]);

      const container = document.createElement("div");
      document.body.appendChild(container);

      const observer = installCustomElementDomGuard(container);

      const approved = document.createElement("block-garden");
      const unapproved = document.createElement("unapproved-tag");

      container.appendChild(approved);
      container.appendChild(unapproved);

      // Wait for MutationObserver callback microtask
      await new Promise((resolve) => setTimeout(resolve, 50));

      expect(container.contains(approved)).toBe(true);
      expect(container.contains(unapproved)).toBe(false);

      observer?.disconnect();
      container.remove();
    });
  });

  describe("getCustomElementPurifyConfig", () => {
    it("returns purify config matching current allowlist", () => {
      setAllowedCustomElements(["block-garden"]);
      const config = getCustomElementPurifyConfig();

      expect(config.CUSTOM_ELEMENT_HANDLING?.tagNameCheck).toBeDefined();
      if (typeof config.CUSTOM_ELEMENT_HANDLING?.tagNameCheck === "function") {
        expect(
          config.CUSTOM_ELEMENT_HANDLING.tagNameCheck("block-garden"),
        ).toBe(true);
        expect(
          config.CUSTOM_ELEMENT_HANDLING.tagNameCheck("unapproved-el"),
        ).toBe(false);
      }
    });
  });

  describe("loadCustomElementSecurityFromDb", () => {
    it("loads config from database", async () => {
      const storeData: Record<string, string> = {
        [CONFIG_KEYS.ALLOWED_CUSTOM_ELEMENTS]: JSON.stringify([
          "block-garden",
          "x-pwgen",
        ]),
        [CONFIG_KEYS.ALLOWED_CUSTOM_ELEMENT_HOST_PATTERNS]: JSON.stringify([
          "kherrick.github.io",
        ]),
      };

      const mockDb: any = {
        transaction: () => ({
          objectStore: () => ({
            get: (key: string) => {
              const req: any = {
                result: storeData[key]
                  ? { key, value: storeData[key] }
                  : undefined,
              };
              setTimeout(() => req.onsuccess?.(), 0);

              return req;
            },
          }),
        }),
      };

      await loadCustomElementSecurityFromDb(mockDb);

      expect(isAllowedCustomElement("block-garden")).toBe(true);
      expect(isAllowedCustomElement("x-pwgen")).toBe(true);
      expect(isAllowedCustomElement("unapproved-tag")).toBe(false);
      expect(
        isSafeCustomElementSource(
          "https://kherrick.github.io/pwgen/dist/lib/esm/component/XPwgen.js",
        ),
      ).toBe(true);
    });

    it("merges embedded #shadow-claw-site-config allowlists with older database entries instead of overwriting them", async () => {
      const existing = document.getElementById("shadow-claw-site-config");
      existing?.remove();

      const siteConfigScript = document.createElement("script");
      siteConfigScript.id = "shadow-claw-site-config";
      siteConfigScript.type = "application/json";
      siteConfigScript.textContent = JSON.stringify({
        customElements: {
          allowedElements: ["scdaw-workbench", "scdaw-synth"],
          allowedDomains: ["cdn.jsdelivr.net", "esm.sh"],
        },
      });
      document.head.appendChild(siteConfigScript);

      const storeData: Record<string, string> = {
        [CONFIG_KEYS.ALLOWED_CUSTOM_ELEMENTS]: JSON.stringify([
          "scdaw-workbench",
          "user-custom-el",
        ]),
        [CONFIG_KEYS.ALLOWED_CUSTOM_ELEMENT_HOST_PATTERNS]: JSON.stringify([
          "cdn.jsdelivr.net",
        ]),
      };

      const mockDb: any = {
        transaction: () => ({
          objectStore: () => ({
            get: (key: string) => {
              const req: any = {
                result: storeData[key]
                  ? { key, value: storeData[key] }
                  : undefined,
              };
              setTimeout(() => req.onsuccess?.(), 0);

              return req;
            },
          }),
        }),
      };

      try {
        await loadCustomElementSecurityFromDb(mockDb);

        expect(isAllowedCustomElement("scdaw-workbench")).toBe(true);
        expect(isAllowedCustomElement("scdaw-synth")).toBe(true);
        expect(isAllowedCustomElement("user-custom-el")).toBe(true);
        expect(isAllowedCustomElement("unapproved-tag")).toBe(false);
        expect(
          isSafeCustomElementSource("https://cdn.jsdelivr.net/npm/pkg/a.js"),
        ).toBe(true);
        expect(isSafeCustomElementSource("https://esm.sh/pkg")).toBe(true);
      } finally {
        siteConfigScript.remove();
      }
    });
  });

  describe("loadApprovedCustomElementScript", () => {
    it("rejects loading scripts from unapproved domains", async () => {
      setAllowedCustomElementHostPatterns(["kherrick.github.io"]);

      await expect(
        loadApprovedCustomElementScript("https://evil.com/malicious.js"),
      ).rejects.toThrow(/Refused to load script from unapproved host/);
    });

    it("appends script for approved domains", async () => {
      setAllowedCustomElementHostPatterns(["kherrick.github.io"]);

      const scriptPromise = loadApprovedCustomElementScript(
        "https://kherrick.github.io/block-garden/block-garden-bundle-min.mjs",
      );

      const injected = document.querySelector(
        'script[src="https://kherrick.github.io/block-garden/block-garden-bundle-min.mjs"]',
      ) as HTMLScriptElement;

      expect(injected).not.toBeNull();
      expect(injected.type).toBe("module");

      // Trigger onload to complete promise
      injected.onload?.(new Event("load"));

      const scriptEl = await scriptPromise;
      expect(scriptEl).toBe(injected);
    });
  });

  describe("embedded site-config initialization", () => {
    it("synchronously seeds allowed custom elements and host patterns from DOM script tag during installCustomElementsRegistryGuard", () => {
      const siteConfigScript = document.createElement("script");
      siteConfigScript.id = "shadow-claw-site-config";
      siteConfigScript.type = "application/json";
      siteConfigScript.textContent = JSON.stringify({
        customElements: {
          allowedElements: [
            "block-garden",
            "block-garden-select",
            "block-garden-option",
          ],
          allowedDomains: ["kherrick.github.io"],
        },
      });
      document.head.appendChild(siteConfigScript);

      try {
        installCustomElementsRegistryGuard();

        expect(isAllowedCustomElement("block-garden")).toBe(true);
        expect(isAllowedCustomElement("block-garden-select")).toBe(true);
        expect(isAllowedCustomElement("block-garden-option")).toBe(true);
        expect(isAllowedCustomElement("unapproved-element")).toBe(false);

        class MockBlockGardenSelect extends HTMLElement {}
        class MockBlockGardenOption extends HTMLElement {}

        expect(() => {
          customElements.define("block-garden-select", MockBlockGardenSelect);
        }).not.toThrow();

        expect(() => {
          customElements.define("block-garden-option", MockBlockGardenOption);
        }).not.toThrow();
      } finally {
        siteConfigScript.remove();
      }
    });

    it("configures iframe sandbox policy and extracts approved scripts from embedded config", () => {
      const siteConfigScript = document.createElement("script");
      siteConfigScript.id = "shadow-claw-site-config";
      siteConfigScript.type = "application/json";
      siteConfigScript.textContent = JSON.stringify({
        customElements: {
          allowedElements: ["block-garden"],
          allowedDomains: ["kherrick.github.io"],
          scripts: [
            "https://kherrick.github.io/block-garden/block-garden-bundle-min.mjs",
            "https://unapproved.example.com/evil.js",
          ],
        },
        security: {
          iframeSandbox: [
            "allow-modals",
            "allow-scripts",
            "allow-popups",
            "allow-popups-to-escape-sandbox",
            "allow-same-origin",
          ],
        },
      });
      document.head.appendChild(siteConfigScript);

      try {
        installCustomElementsRegistryGuard();

        expect(getIframeSandboxPolicy()).toContain("allow-same-origin");
        expect(getApprovedCustomElementScripts()).toEqual([
          "https://kherrick.github.io/block-garden/block-garden-bundle-min.mjs",
        ]);
        expect(getApprovedCustomElementScriptDescriptors()).toEqual([
          {
            src: "https://kherrick.github.io/block-garden/block-garden-bundle-min.mjs",
            hasInit: false,
          },
        ]);

        const csp = getIframeCsp("test-nonce");
        expect(csp).toContain("script-src 'nonce-test-nonce'");
        expect(csp).toContain("https://kherrick.github.io");
        expect(csp).toContain("worker-src 'self' blob: data:");
        expect(csp).toContain("connect-src 'self' blob: data:");
      } finally {
        siteConfigScript.remove();
        setIframeSandboxPolicy(DEFAULT_IFRAME_SANDBOX_POLICY);
      }
    });

    it("parses object script descriptors with src and hasInit", () => {
      const siteConfigScript = document.createElement("script");
      siteConfigScript.id = "shadow-claw-site-config";
      siteConfigScript.type = "application/json";
      siteConfigScript.textContent = JSON.stringify({
        customElements: {
          allowedDomains: ["kherrick.github.io"],
          scripts: [
            { src: ".agents/scripts/main/pwgen-adapter.js", hasInit: true },
            { src: "https://kherrick.github.io/x-pwgen.js", hasInit: false },
            "local-element.js",
          ],
        },
      });
      document.head.appendChild(siteConfigScript);

      try {
        installCustomElementsRegistryGuard();

        expect(getApprovedCustomElementScripts()).toEqual([
          ".agents/scripts/main/pwgen-adapter.js",
          "https://kherrick.github.io/x-pwgen.js",
          "local-element.js",
        ]);
        expect(getApprovedCustomElementScriptDescriptors()).toEqual([
          {
            src: ".agents/scripts/main/pwgen-adapter.js",
            hasInit: true,
          },
          {
            src: "https://kherrick.github.io/x-pwgen.js",
            hasInit: false,
          },
          {
            src: "local-element.js",
            hasInit: false,
          },
        ]);
      } finally {
        uninstallCustomElementsRegistryGuard();
        siteConfigScript.remove();
      }
    });

    it("preserves id, name, global, and autoload in script descriptors and approves by id", () => {
      const siteConfigScript = document.createElement("script");
      siteConfigScript.id = "shadow-claw-site-config";
      siteConfigScript.type = "application/json";
      siteConfigScript.textContent = JSON.stringify({
        customElements: {
          allowedDomains: ["kherrick.github.io"],
          scripts: [
            {
              id: "feed-scroller",
              src: "/pages/main/assets/feed-scroller.js",
              global: true,
              hasInit: true,
            },
            {
              name: "x-hook-component",
              src: "/pages/main/assets/x-hook-component.js",
              hasInit: true,
            },
          ],
        },
      });
      document.head.appendChild(siteConfigScript);

      try {
        installCustomElementsRegistryGuard();

        const descriptors = getApprovedCustomElementScriptDescriptors();
        expect(descriptors).toEqual([
          {
            id: "feed-scroller",
            src: "/pages/main/assets/feed-scroller.js",
            global: true,
            autoload: true,
            hasInit: true,
          },
          {
            name: "x-hook-component",
            src: "/pages/main/assets/x-hook-component.js",
            hasInit: true,
          },
        ]);

        expect(isApprovedScript("feed-scroller")).toBe(true);
        expect(isApprovedScript("x-hook-component")).toBe(true);
        expect(isApprovedScript("unknown-id")).toBe(false);
      } finally {
        uninstallCustomElementsRegistryGuard();
        siteConfigScript.remove();
      }
    });
  });

  describe("hasApprovedCustomElement", () => {
    it("returns false for null, undefined, or empty content", () => {
      expect(hasApprovedCustomElement("")).toBe(false);
      expect(hasApprovedCustomElement(null as any)).toBe(false);
      expect(hasApprovedCustomElement(undefined as any)).toBe(false);
    });

    it("returns false for regular HTML without custom elements", () => {
      expect(
        hasApprovedCustomElement(
          "<h1>Title</h1><p>Hello world</p><article></article>",
        ),
      ).toBe(false);
    });

    it("returns false for built-in shadow-claw elements", () => {
      expect(
        hasApprovedCustomElement(
          "<shadow-claw><shadow-claw-pages></shadow-claw-pages></shadow-claw>",
        ),
      ).toBe(false);
    });

    it("detects configured allowed elements in HTML", () => {
      setAllowedCustomElements(["block-garden", "x-pwgen"]);
      expect(
        hasApprovedCustomElement('<block-garden id="live"></block-garden>'),
      ).toBe(true);
      expect(hasApprovedCustomElement('<x-pwgen length="16" />')).toBe(true);
      expect(
        hasApprovedCustomElement(
          "<div><block-garden>content</block-garden></div>",
        ),
      ).toBe(true);
      expect(hasApprovedCustomElement("<other-element></other-element>")).toBe(
        false,
      );
    });

    it("detects generic non-shadow-claw custom elements when allowedElements is empty", () => {
      setAllowedCustomElements([]);
      expect(
        hasApprovedCustomElement("<my-custom-widget></my-custom-widget>"),
      ).toBe(true);
      expect(hasApprovedCustomElement("<div><h1>Hello</h1></div>")).toBe(false);
      expect(
        hasApprovedCustomElement("<shadow-claw-toast></shadow-claw-toast>"),
      ).toBe(false);
    });
  });

  describe("isApprovedScript & setApprovedCustomElementScripts", () => {
    it("returns false for invalid or dangerous script sources", () => {
      setApprovedCustomElementScripts([
        "/pages/main/assets/x-hook-component.js",
      ]);

      expect(isApprovedScript("")).toBe(false);
      expect(isApprovedScript("   ")).toBe(false);
      expect(isApprovedScript(null as any)).toBe(false);
      expect(isApprovedScript(undefined as any)).toBe(false);
      expect(isApprovedScript("javascript:alert(1)")).toBe(false);
      expect(isApprovedScript("data:text/javascript,alert(1)")).toBe(false);
      expect(isApprovedScript("vbscript:alert(1)")).toBe(false);
    });

    it("returns false when no scripts are approved", () => {
      setApprovedCustomElementScripts([]);
      expect(isApprovedScript("/pages/main/assets/x-hook-component.js")).toBe(
        false,
      );
    });

    it("approves exact and normalized relative script paths", () => {
      setAllowedCustomElementHostPatterns(["unpkg.com"]);
      setApprovedCustomElementScripts([
        { src: "/pages/main/assets/x-hook-component.js", hasInit: true },
        "https://unpkg.com/my-lib@1.0.0/dist/index.js",
      ]);

      expect(isApprovedScript("/pages/main/assets/x-hook-component.js")).toBe(
        true,
      );
      expect(isApprovedScript("pages/main/assets/x-hook-component.js")).toBe(
        true,
      );
      expect(isApprovedScript("./pages/main/assets/x-hook-component.js")).toBe(
        true,
      );
      expect(
        isApprovedScript("/pages/main/assets/x-hook-component.js?v=2#hash"),
      ).toBe(true);
      expect(
        isApprovedScript("https://unpkg.com/my-lib@1.0.0/dist/index.js"),
      ).toBe(true);
    });

    it("approves script by stem or filename when config has no id", () => {
      setApprovedCustomElementScripts([
        "/pages/main/assets/x-hook-component.js",
        { src: "/pages/main/assets/x-postpress-code.js" },
      ]);

      expect(isApprovedScript("x-hook-component")).toBe(true);
      expect(isApprovedScript("x-hook-component.js")).toBe(true);
      expect(isApprovedScript("x-postpress-code")).toBe(true);
      expect(isApprovedScript("x-postpress-code.js")).toBe(true);
      expect(isApprovedScript("missing-widget")).toBe(false);
    });

    it("rejects unapproved script paths", () => {
      setApprovedCustomElementScripts([
        "/pages/main/assets/x-hook-component.js",
      ]);

      expect(isApprovedScript("/pages/main/assets/unapproved.js")).toBe(false);
      expect(isApprovedScript("https://evil.example.com/exploit.js")).toBe(
        false,
      );
    });

    it("filters out unsafe sources when registering approved scripts", () => {
      setApprovedCustomElementScripts([
        "javascript:alert(1)",
        "/pages/main/assets/valid.js",
      ]);

      const approved = getApprovedCustomElementScripts();
      expect(approved).toEqual(["/pages/main/assets/valid.js"]);
      expect(isApprovedScript("javascript:alert(1)")).toBe(false);
      expect(isApprovedScript("/pages/main/assets/valid.js")).toBe(true);
    });
  });

  describe("additional edge cases and configuration branches", () => {
    it("handles normalizeElementList and normalizePatternList string and fallback inputs", () => {
      setAllowedCustomElements("elem-one, elem-two\nelem-three");
      expect(isAllowedCustomElement("elem-one")).toBe(true);
      expect(isAllowedCustomElement("elem-two")).toBe(true);
      expect(isAllowedCustomElement("elem-three")).toBe(true);

      setAllowedCustomElements(123 as any);
      expect(getAllowedCustomElements()).toEqual([]);

      setAllowedCustomElementHostPatterns("cdn1.com, cdn2.com\ncdn3.org");
      expect(getAllowedCustomElementHostPatterns()).toContain("cdn1.com");
      expect(getAllowedCustomElementHostPatterns()).toContain("cdn2.com");
      expect(getAllowedCustomElementHostPatterns()).toContain("cdn3.org");

      setAllowedCustomElementHostPatterns(null as any);
      expect(getAllowedCustomElementHostPatterns()).toEqual([]);
    });

    it("handles invalid or empty inputs in isAllowedCustomElement and isSafeCustomElementSource", () => {
      expect(isAllowedCustomElement("")).toBe(false);
      expect(isAllowedCustomElement(null as any)).toBe(false);
      expect(isAllowedCustomElement(undefined as any)).toBe(false);
      expect(isAllowedCustomElement(123 as any)).toBe(false);

      expect(isSafeCustomElementSource("")).toBe(false);
      expect(isSafeCustomElementSource("   ")).toBe(false);
      expect(isSafeCustomElementSource(null as any)).toBe(false);
      expect(isSafeCustomElementSource(undefined as any)).toBe(false);
    });

    it("configures security CSP overrides and allowSameOrigin", () => {
      configureCustomElementSecurity(null as any);

      configureCustomElementSecurity({
        security: {
          allowSameOrigin: true,
          workerSrc: ["blob:", "data:"],
          connectSrc: "https://api.custom.com",
          scriptSrc: ["https://cdn.custom.com"],
          styleSrc: "https://fonts.custom.com",
          imgSrc: ["https://images.custom.com"],
        },
      });

      expect(getIframeSandboxPolicy()).toContain("allow-same-origin");
      const csp = getIframeCsp("test-nonce");
      expect(csp).toContain("https://api.custom.com");
      expect(csp).toContain("https://cdn.custom.com");
      expect(csp).toContain("'nonce-test-nonce'");
    });

    it("omits nonce from getIframeCsp script-src when unsafe-inline is specified", () => {
      configureCustomElementSecurity({
        security: {
          scriptSrc: ["'unsafe-inline'", "https://cdn.custom.com"],
        },
      });

      const csp = getIframeCsp("test-nonce");
      expect(csp).toContain("'unsafe-inline'");
      expect(csp).toContain("https://cdn.custom.com");
      expect(csp).not.toContain("'nonce-test-nonce'");
    });

    it("does not forward security.workerScriptSrc into getIframeCsp", () => {
      configureCustomElementSecurity({
        security: {
          scriptSrc: ["https://cdn.custom.com"],
          workerScriptSrc: ["'wasm-unsafe-eval'", "blob:"],
        } as any,
      });

      const csp = getIframeCsp("test-nonce");
      expect(csp).toContain("https://cdn.custom.com");
      expect(csp).toContain("'nonce-test-nonce'");
      expect(csp).not.toContain("'wasm-unsafe-eval'");
      const scriptSrcDirective = csp
        .split(";")
        .find((d) => d.trim().startsWith("script-src "));
      expect(scriptSrcDirective).toBeDefined();
      expect(scriptSrcDirective).not.toContain("blob:");
    });

    it("includes cross-origin runtime asset base origin in getIframeCsp script-src", () => {
      resetRuntimeAssetBaseCache();
      const meta = document.createElement("meta");
      meta.name = "shadow-claw-asset-base";
      meta.content = "https://unpkg.com/shadow-claw@1.59.2/dist/public/";
      document.head.appendChild(meta);

      try {
        const csp = getIframeCsp("test-nonce");
        expect(csp).toContain("https://unpkg.com");
      } finally {
        meta.remove();
        resetRuntimeAssetBaseCache();
      }
    });

    it("reads approved script descriptors from embedded site config script element", () => {
      setApprovedCustomElementScripts([]);
      const script = document.createElement("script");
      script.id = "shadow-claw-site-config";
      script.type = "application/json";
      script.textContent = JSON.stringify({
        customElements: {
          scripts: [{ src: "/assets/embedded-comp.js", hasInit: true }],
        },
      });
      document.body.appendChild(script);

      try {
        const descriptors = getApprovedCustomElementScriptDescriptors();
        expect(descriptors).toHaveLength(1);
        expect(descriptors[0].src).toBe("/assets/embedded-comp.js");
        expect(descriptors[0].hasInit).toBe(true);
      } finally {
        script.remove();
        setApprovedCustomElementScripts([]);
      }
    });

    it("verifies getCustomElementPurifyConfig tagNameCheck and attributeNameCheck", () => {
      setAllowedCustomElements(["allowed-comp"]);
      const config = getCustomElementPurifyConfig();
      const tagNameCheck = config.CUSTOM_ELEMENT_HANDLING?.tagNameCheck as
        ((t: string) => boolean) | undefined;
      const attributeNameCheck = config.CUSTOM_ELEMENT_HANDLING
        ?.attributeNameCheck as ((a: string) => boolean) | undefined;
      expect(tagNameCheck?.("allowed-comp")).toBe(true);
      expect(tagNameCheck?.("forbidden-comp")).toBe(false);
      expect(tagNameCheck?.("div")).toBe(true);
      expect(attributeNameCheck?.("some-attr")).toBe(true);
    });

    it("strips unapproved custom elements and unapproved scripts during sanitization", () => {
      setAllowedCustomElements([]);
      setApprovedCustomElementScripts(["/pages/main/assets/safe.js"]);

      const html =
        '<div><bad-elem>text</bad-elem><script src="/pages/main/assets/bad.js"></script><script>inline()</script></div>';
      const clean = sanitizeHtml(html, {
        ...getCustomElementPurifyConfig(),
        ADD_TAGS: ["script", "bad-elem"],
        ADD_ATTR: ["src"],
      });
      expect(clean).not.toContain("<bad-elem");
      expect(clean).not.toContain("bad.js");
      expect(clean).not.toContain("inline()");
    });
  });

  describe("bluesky connect-src opt-in", () => {
    it("does not add Bluesky origins when bluesky is omitted or disabled", () => {
      configureCustomElementSecurity({
        security: { connectSrc: ["'self'"] },
      });
      expect(getIframeCsp("abc")).not.toContain("public.api.bsky.app");
      expect(getIframeCsp("abc")).not.toContain("bsky.social");

      configureCustomElementSecurity({
        security: { connectSrc: ["'self'"] },
        bluesky: { enabled: false },
      });
      expect(getIframeCsp("abc")).not.toContain("public.api.bsky.app");
    });

    it("adds Bluesky AppView and PDS origins when bluesky is enabled", () => {
      configureCustomElementSecurity({
        security: { connectSrc: ["'self'"] },
        bluesky: {
          enabled: true,
          pdsUrl: "https://pds.example.com",
          appViewUrl: "https://public.api.bsky.app",
        },
      });
      const csp = getIframeCsp("abc");
      expect(csp).toContain("https://public.api.bsky.app");
      expect(csp).toContain("https://pds.example.com");
    });
  });
});
