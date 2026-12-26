import { describe, it, expect } from "@jest/globals";
import { injectStaticRoutingScript } from "./inject-static-routing-script.js";

describe("injectStaticRoutingScript (utils)", () => {
  it("injects routing script safely before </body>", () => {
    const html = "<html><head></head><body><main>Hi</main></body></html>";
    const next = injectStaticRoutingScript(
      html,
      '{"routes":{"/a":{"prettyPath":"/b/"}}}',
    );
    expect(next).toContain('id="shadow-claw-static-routing"');
    expect(next).toContain("\\u002fb\\u002f");
    expect(next.indexOf('id="shadow-claw-static-routing"')).toBeGreaterThan(
      next.indexOf("</head>"),
    );
    expect(next.indexOf('id="shadow-claw-static-routing"')).toBeLessThan(
      next.indexOf("</body>"),
    );
  });

  it("replaces existing static routing script", () => {
    const html =
      '<html><head><script id="shadow-claw-static-routing" type="application/json">{"routes":{"a":1}}</script></head><body></body></html>';
    const next = injectStaticRoutingScript(
      html,
      '{"routes":{"b":2},"path":"/b"}',
    );
    expect(next).toContain('"b":2');
    expect(next).toContain("\\u002fb");
    expect(next).not.toContain('"a":1');
    expect(next.match(/id="shadow-claw-static-routing"/g)).toHaveLength(1);
  });
});
