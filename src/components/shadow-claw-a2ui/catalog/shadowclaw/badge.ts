import { resolveDynamicString } from "../../../../ui/a2ui/utils/resolve-dynamic-string.js";
import { applyWeight, toDynamicResolveOptions } from "../basic/shared.js";
import type { RenderContext, SurfaceState } from "../../../types.js";

export interface BadgeSpec {
  id: string;
  component: "Badge";
  label: unknown;
  tone?: "neutral" | "info" | "success" | "warning" | "danger";
  weight?: number;
}

const VALID_TONES = new Set([
  "neutral",
  "info",
  "success",
  "warning",
  "danger",
]);

export function renderBadge(
  spec: BadgeSpec,
  surface: SurfaceState,
  ctx: Partial<
    Pick<RenderContext, "scopeContext" | "strictV1" | "surfaceCatalogId">
  > = {},
): HTMLElement {
  const opts = toDynamicResolveOptions(surface, ctx);
  const labelText = resolveDynamicString(
    spec.label as any,
    surface.dataModel,
    opts,
  );
  const tone =
    typeof spec.tone === "string" && VALID_TONES.has(spec.tone)
      ? spec.tone
      : "neutral";

  const span = document.createElement("span");
  span.className = `a2ui__badge a2ui__badge--${tone}`;
  span.textContent = labelText;
  applyWeight(span, spec.weight);
  return span;
}
