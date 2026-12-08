import { renderDataTable } from "./data-table.js";
import type { SurfaceState } from "../../../types.js";

describe("ShadowClaw Catalog — DataTable", () => {
  const surface: SurfaceState = {
    surfaceId: "s1",
    components: {},
    dataModel: {
      rows: [
        { name: "Alice", role: "Admin" },
        { name: "<Bob>", role: "User" },
      ],
    },
    rootComponentId: "root",
  };

  it("renders accessible scrollable table from @path rows safely", () => {
    const el = renderDataTable(
      {
        id: "dt1",
        component: "DataTable",
        title: "Team Members",
        columns: [
          { key: "name", label: "Name" },
          { key: "role", label: "Role" },
        ],
        rows: { "@path": "/rows" },
      },
      surface,
      {},
    );

    expect(el.getAttribute("role")).toBe("region");
    expect(el.getAttribute("tabindex")).toBe("0");
    expect(el.querySelector("caption")?.textContent).toBe("Team Members");
    const headers = Array.from(el.querySelectorAll("thead th")).map(
      (th) => th.textContent,
    );
    expect(headers).toEqual(["Name", "Role"]);

    const cells = Array.from(el.querySelectorAll("tbody td")).map(
      (td) => td.textContent,
    );
    expect(cells).toEqual(["Alice", "Admin", "<Bob>", "User"]);
  });

  it("renders empty state when rows are empty", () => {
    const el = renderDataTable(
      {
        id: "dt_empty",
        component: "DataTable",
        columns: ["a", "b"],
        rows: [],
      },
      surface,
      {},
    );
    expect(el.querySelector("tbody")?.textContent).toContain("No rows");
  });
});
