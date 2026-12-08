import { jest } from "@jest/globals";
import { renderCodeBlock } from "./code-block.js";
import type { SurfaceState } from "../../../types.js";

describe("ShadowClaw Catalog — CodeBlock", () => {
  const surface: SurfaceState = {
    surfaceId: "s1",
    components: {},
    dataModel: {
      snippet: { lang: "ts", body: "const x = 1 < 2;" },
    },
    rootComponentId: "root",
  };

  it("renders literal or @path code safely with textContent and supports copy", async () => {
    const writeText = jest.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    const el = renderCodeBlock(
      {
        id: "cb1",
        component: "CodeBlock",
        title: "example.ts",
        language: { "@path": "/snippet/lang" },
        code: { "@path": "/snippet/body" },
      },
      surface,
      {},
    );

    expect(el.classList.contains("a2ui__code-block")).toBe(true);
    expect(el.textContent).toContain("example.ts");
    expect(el.textContent).toContain("ts");
    const codeEl = el.querySelector("pre code")!;
    expect(codeEl.textContent).toBe("const x = 1 < 2;");
    expect(codeEl.querySelector("script")).toBeNull();

    const copyBtn = el.querySelector("button")!;
    copyBtn.click();
    await Promise.resolve();
    expect(writeText).toHaveBeenCalledWith("const x = 1 < 2;");
  });
});
