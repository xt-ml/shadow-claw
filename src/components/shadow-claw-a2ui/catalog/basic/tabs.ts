import { resolveDynamicString } from "../../../../ui/a2ui/utils/resolve-dynamic-string.js";
import { applyWeight, toDynamicResolveOptions } from "./shared.js";

import type { TabsSpec } from "../../../../ui/a2ui/types.js";
import type { RenderContext, SurfaceState } from "../../../types.js";

export function renderTabs(
  spec: TabsSpec,
  surface: SurfaceState,
  ctx: Pick<RenderContext, "renderComponent"> &
    Partial<
      Pick<RenderContext, "scopeContext" | "strictV1" | "surfaceCatalogId">
    >,
): HTMLElement {
  const opts = toDynamicResolveOptions(surface, ctx);
  const container = document.createElement("div");
  container.className = "a2ui__tabs";
  applyWeight(container, spec.weight);

  const headers = document.createElement("div");
  headers.className = "a2ui__tabs-headers";
  headers.setAttribute("role", "tablist");

  const content = document.createElement("div");
  content.className = "a2ui__tabs-content";
  content.setAttribute("role", "tabpanel");

  const tabs = Array.isArray(spec.tabs) ? spec.tabs : [];
  if (!Array.isArray(spec.tabs)) {
    console.warn(
      `[shadow-claw-a2ui] Tab spec is missing or invalid for component id: "${spec.id}"`,
    );
  }

  const activate = (index: number) => {
    headers.querySelectorAll("button").forEach((b, i) => {
      const selected = i === index;
      b.classList.toggle("active", selected);
      b.setAttribute("aria-selected", selected ? "true" : "false");
    });
    content.replaceChildren();
    const childId = tabs[index]?.child;
    if (childId) {
      const childEl = ctx.renderComponent(childId);
      if (childEl) {
        content.appendChild(childEl);
      }
    }
  };

  tabs.forEach((tab, index) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "a2ui__tab-header";
    btn.setAttribute("role", "tab");
    btn.setAttribute("aria-selected", index === 0 ? "true" : "false");
    btn.textContent = resolveDynamicString(tab.title, surface.dataModel, opts);
    btn.addEventListener("click", () => activate(index));
    headers.appendChild(btn);
  });

  container.append(headers, content);
  if (tabs.length > 0) {
    activate(0);
  }

  return container;
}
