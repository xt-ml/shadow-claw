import { describe, it, expect } from "@jest/globals";
import { injectStaticManifestScript } from "./inject-static-manifest-script.js";

describe("injectStaticManifestScript", () => {
  it("injects manifest script and empty static routing fallback before </body>", () => {
    const html =
      "<!doctype html><html><head><title>Test</title></head><body><main>Hi</main></body></html>";
    const manifest = JSON.stringify({ pages: ["a.md"] });
    const result = injectStaticManifestScript(html, manifest);

    expect(result).toContain('id="shadow-claw-static-manifest"');
    expect(result).toContain('id="shadow-claw-static-routing"');
    expect(result).toContain('{"routes":{}}');
    expect(result.indexOf('id="shadow-claw-static-manifest"')).toBeGreaterThan(
      result.indexOf("</head>"),
    );
    expect(result.indexOf('id="shadow-claw-static-manifest"')).toBeLessThan(
      result.indexOf("</body>"),
    );
  });

  it("replaces existing manifest script when present", () => {
    const html =
      '<!doctype html><html><head><script id="shadow-claw-static-manifest" type="application/json">{"old":true}</script></head><body></body></html>';
    const manifest = JSON.stringify({ updated: true });
    const result = injectStaticManifestScript(html, manifest);

    expect(result).not.toContain('{"old":true}');
    expect(result).toContain('{"updated":true}');
  });

  it("falls back to inserting before </head> when </body> is absent", () => {
    const html = "<!doctype html><html><head><title>Test</title></head></html>";
    const manifest = JSON.stringify({ pages: ["a.md"] });
    const result = injectStaticManifestScript(html, manifest);

    expect(result.indexOf('id="shadow-claw-static-manifest"')).toBeLessThan(
      result.indexOf("</head>"),
    );
  });

  it("preserves existing static routing script without duplicating it", () => {
    const html =
      '<!doctype html><html><head></head><body><script id="shadow-claw-static-routing" type="application/json">{"routes":{"/x":{"prettyPath":"/x/"}}}</script></body></html>';
    const manifest = JSON.stringify({ pages: ["a.md"] });
    const result = injectStaticManifestScript(html, manifest);

    expect(result.match(/id="shadow-claw-static-routing"/g)).toHaveLength(1);
    expect(result).toContain('"/x":{"prettyPath":"/x/"}');
  });
});
