import {
  resolveDynamicString,
  resolveDynamicValue,
} from "../../../../ui/a2ui/utils/resolve-dynamic-string.js";
import { applyWeight, toDynamicResolveOptions } from "../basic/shared.js";
import type { RenderContext, SurfaceState } from "../../../types.js";

export interface DataTableColumn {
  key: string;
  label?: string;
}

export interface DataTableSpec {
  id: string;
  component: "DataTable";
  title?: unknown;
  columns: Array<DataTableColumn | string>;
  rows: unknown;
  weight?: number;
}

export function renderDataTable(
  spec: DataTableSpec,
  surface: SurfaceState,
  ctx: Partial<
    Pick<RenderContext, "scopeContext" | "strictV1" | "surfaceCatalogId">
  > = {},
): HTMLElement {
  const opts = toDynamicResolveOptions(surface, ctx);
  const titleText = resolveDynamicString(
    spec.title as any,
    surface.dataModel,
    opts,
  );
  const rawRows = Array.isArray(spec.rows)
    ? spec.rows
    : resolveDynamicValue(spec.rows as any, surface.dataModel, opts);
  const rows = Array.isArray(rawRows) ? rawRows : [];
  const columns: DataTableColumn[] = (
    Array.isArray(spec.columns) ? spec.columns : []
  ).map((c) => (typeof c === "string" ? { key: c, label: c } : c));

  const wrapper = document.createElement("div");
  wrapper.className = "a2ui__data-table";
  wrapper.setAttribute("role", "region");
  wrapper.setAttribute("tabindex", "0");
  if (titleText) {
    wrapper.setAttribute("aria-label", titleText);
  }
  applyWeight(wrapper, spec.weight);

  const table = document.createElement("table");
  table.className = "a2ui__data-table-el";

  if (titleText) {
    const caption = document.createElement("caption");
    caption.className = "a2ui__data-table-caption";
    caption.textContent = titleText;
    table.appendChild(caption);
  }

  const thead = document.createElement("thead");
  const headRow = document.createElement("tr");
  for (const col of columns) {
    const th = document.createElement("th");
    th.scope = "col";
    th.textContent = col.label ?? col.key;
    headRow.appendChild(th);
  }
  thead.appendChild(headRow);
  table.appendChild(thead);

  const tbody = document.createElement("tbody");
  if (rows.length === 0) {
    const emptyTr = document.createElement("tr");
    const emptyTd = document.createElement("td");
    emptyTd.colSpan = Math.max(1, columns.length);
    emptyTd.className = "a2ui__data-table-empty";
    emptyTd.textContent = "No rows";
    emptyTr.appendChild(emptyTd);
    tbody.appendChild(emptyTr);
  } else {
    for (const row of rows) {
      const tr = document.createElement("tr");
      const rec =
        row && typeof row === "object" ? (row as Record<string, unknown>) : {};
      for (const col of columns) {
        const td = document.createElement("td");
        const val = rec[col.key];
        td.textContent = val == null ? "" : String(val);
        tr.appendChild(td);
      }
      tbody.appendChild(tr);
    }
  }
  table.appendChild(tbody);
  wrapper.appendChild(table);
  return wrapper;
}
