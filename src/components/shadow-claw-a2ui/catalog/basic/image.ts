import { resolveDynamicString } from "../../../../ui/a2ui/utils/resolve-dynamic-string.js";
import { applyWeight, toDynamicResolveOptions } from "./shared.js";

import type { ImageSpec } from "../../../../ui/a2ui/types.js";
import type { RenderContext, SurfaceState } from "../../../types.js";

export function renderImage(
  spec: ImageSpec,
  surface: SurfaceState,
  ctx: Pick<RenderContext, "resolveMediaUrl"> &
    Partial<
      Pick<RenderContext, "scopeContext" | "strictV1" | "surfaceCatalogId">
    >,
): HTMLElement {
  const opts = toDynamicResolveOptions(surface, ctx);
  const img = document.createElement("img");
  img.className = `a2ui__image a2ui__image--${spec.variant ?? "mediumFeature"}`;
  img.loading = "lazy";

  let imageUrl =
    spec.url ??
    (spec as any).src ??
    (spec as any).source ??
    (spec as any).imageUrl ??
    "";
  imageUrl = resolveDynamicString(imageUrl, surface.dataModel, opts);

  const resolvedUrl = ctx.resolveMediaUrl(imageUrl);
  if (resolvedUrl.startsWith("/files/")) {
    img.setAttribute("data-a2ui-workspace-src", resolvedUrl);
  } else if (resolvedUrl) {
    img.src = resolvedUrl;
  }

  img.alt = spec.description
    ? resolveDynamicString(spec.description, surface.dataModel, opts)
    : "";
  img.style.objectFit = spec.fit ?? "fill";
  applyWeight(img, spec.weight);

  return img;
}
