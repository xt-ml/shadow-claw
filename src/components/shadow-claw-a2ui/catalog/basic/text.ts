import { resolveDynamicString } from "../../../../ui/a2ui/utils/resolve-dynamic-string.js";
import {
  applyWeight,
  hasMarkdownSyntax,
  renderSafeMarkdownToFragment,
  toDynamicResolveOptions,
  variantToTag,
} from "./shared.js";

import type { TextSpec } from "../../../../ui/a2ui/types.js";
import type { RenderContext, SurfaceState } from "../../../types.js";

export function renderText(
  spec: TextSpec,
  surface: SurfaceState,
  ctx?: Pick<RenderContext, "scopeContext" | "strictV1" | "surfaceCatalogId">,
): HTMLElement {
  const variant = spec.variant ?? "body";
  const textContent = resolveDynamicString(
    spec.text,
    surface.dataModel,
    toDynamicResolveOptions(surface, ctx),
  );

  // Legacy h1..h5 variant support
  if (/^h[1-5]$/.test(variant)) {
    const tag = variantToTag(variant);
    const el = document.createElement(tag);
    el.className = `a2ui__text a2ui__text--${variant}`;
    applyWeight(el, spec.weight);
    el.textContent = textContent;
    return el;
  }

  if (hasMarkdownSyntax(textContent)) {
    const frag = renderSafeMarkdownToFragment(textContent);
    // Single top-level heading or paragraph -> unwrap into that element directly
    if (frag.childElementCount === 1 && frag.firstElementChild) {
      const child = frag.firstElementChild as HTMLElement;
      if (variant === "caption") {
        child.classList.add("a2ui__text--caption");
      }
      applyWeight(child, spec.weight);
      return child;
    }
    const wrapper = document.createElement("div");
    wrapper.className = `a2ui__text a2ui__text--${variant} a2ui__text--markdown`;
    applyWeight(wrapper, spec.weight);
    wrapper.appendChild(frag);
    return wrapper;
  }

  const el = document.createElement("span");
  el.className = `a2ui__text a2ui__text--${variant}`;
  applyWeight(el, spec.weight);
  el.textContent = textContent;
  return el;
}
