import { resolveDynamicString } from "../../../../ui/a2ui/utils/resolve-dynamic-string.js";
import { applyWeight, toDynamicResolveOptions } from "./shared.js";

import type { IconSpec } from "../../../../ui/a2ui/types.js";
import type { RenderContext, SurfaceState } from "../../../types.js";

export function renderIcon(
  spec: IconSpec,
  surface: SurfaceState,
  ctx?: Pick<RenderContext, "scopeContext" | "strictV1" | "surfaceCatalogId">,
): HTMLElement {
  const span = document.createElement("span");
  span.className = "a2ui__icon material-symbols-outlined";
  span.setAttribute("aria-hidden", "true");

  if (typeof spec.name === "string") {
    span.dataset.iconName = spec.name;
    span.textContent = spec.name;
  } else if (spec.name && typeof spec.name === "object") {
    if ("@path" in spec.name || "@call" in spec.name) {
      const resolved = resolveDynamicString(
        spec.name as any,
        surface.dataModel,
        toDynamicResolveOptions(surface, ctx),
      );
      span.dataset.iconName = resolved;
      span.textContent = resolved;
    } else if ("path" in spec.name) {
      // Legacy image-path icon or dynamic path fallback
      const rawPath = (spec.name as { path: string }).path;
      if (
        rawPath.startsWith("/") &&
        !/\.(svg|png|jpe?g|webp)$/i.test(rawPath)
      ) {
        const resolved = resolveDynamicString(
          spec.name as any,
          surface.dataModel,
          toDynamicResolveOptions(surface, ctx),
        );
        span.dataset.iconName = resolved;
        span.textContent = resolved;
      } else {
        const img = document.createElement("img");
        img.src = rawPath;
        img.alt = "";
        span.appendChild(img);
      }
    }
  }

  applyWeight(span, spec.weight);

  return span;
}
