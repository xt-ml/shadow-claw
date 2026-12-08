import { resolveDynamicString } from "../../../../ui/a2ui/utils/resolve-dynamic-string.js";
import { applyWeight, toDynamicResolveOptions } from "./shared.js";

import type { VideoSpec } from "../../../../ui/a2ui/types.js";
import type { RenderContext, SurfaceState } from "../../../types.js";

export function renderVideo(
  spec: VideoSpec,
  surface: SurfaceState,
  ctx: Pick<RenderContext, "resolveMediaUrl"> &
    Partial<
      Pick<RenderContext, "scopeContext" | "strictV1" | "surfaceCatalogId">
    >,
): HTMLElement {
  const opts = toDynamicResolveOptions(surface, ctx);
  const video = document.createElement("video");
  video.controls = true;
  video.className = "a2ui__video";

  let videoUrl =
    spec.url ??
    (spec as any).src ??
    (spec as any).source ??
    (spec as any).videoUrl ??
    "";
  videoUrl = resolveDynamicString(videoUrl, surface.dataModel, opts);

  const resolvedUrl = ctx.resolveMediaUrl(videoUrl);
  if (resolvedUrl.startsWith("/files/")) {
    video.setAttribute("data-a2ui-workspace-src", resolvedUrl);
  } else if (resolvedUrl) {
    video.src = resolvedUrl;
  }

  if (spec.posterUrl) {
    const posterUrl = ctx.resolveMediaUrl(
      resolveDynamicString(spec.posterUrl, surface.dataModel, opts),
    );
    if (posterUrl.startsWith("/files/")) {
      video.setAttribute("data-a2ui-workspace-poster", posterUrl);
    } else if (posterUrl) {
      video.poster = posterUrl;
    }
  }

  applyWeight(video, spec.weight);

  return video;
}
