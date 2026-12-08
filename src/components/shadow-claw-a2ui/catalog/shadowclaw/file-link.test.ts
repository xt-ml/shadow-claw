import { jest } from "@jest/globals";
import { renderFileLink } from "./file-link.js";
import type { SurfaceState } from "../../../types.js";

describe("ShadowClaw Catalog — FileLink", () => {
  const surface: SurfaceState = {
    surfaceId: "s1",
    components: {},
    dataModel: { targetPath: "src/app.ts" },
    rootComponentId: "root",
  };

  it("renders workspace file path with line badge and dispatches open_file action", () => {
    const dispatchActionMeta = jest.fn();
    const dispatchAction = jest.fn();

    const el = renderFileLink(
      {
        id: "fl1",
        component: "FileLink",
        path: { "@path": "/targetPath" },
        line: 42,
      },
      surface,
      { dispatchActionMeta, dispatchAction },
    );

    expect(el.tagName.toLowerCase()).toBe("button");
    expect(el.textContent).toContain("src/app.ts");
    expect(el.textContent).toContain(":42");

    el.click();
    expect(dispatchActionMeta).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "open_file",
        sourceComponentId: "fl1",
        context: { path: "src/app.ts", line: 42 },
      }),
    );
  });
});
