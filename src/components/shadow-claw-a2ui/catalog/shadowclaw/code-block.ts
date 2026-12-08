import { resolveDynamicString } from "../../../../ui/a2ui/utils/resolve-dynamic-string.js";
import { applyWeight, toDynamicResolveOptions } from "../basic/shared.js";
import type { RenderContext, SurfaceState } from "../../../types.js";

export interface CodeBlockSpec {
  id: string;
  component: "CodeBlock";
  code: unknown;
  language?: unknown;
  title?: unknown;
  weight?: number;
}

export function renderCodeBlock(
  spec: CodeBlockSpec,
  surface: SurfaceState,
  ctx: Partial<
    Pick<RenderContext, "scopeContext" | "strictV1" | "surfaceCatalogId">
  > = {},
): HTMLElement {
  const opts = toDynamicResolveOptions(surface, ctx);
  const codeText = resolveDynamicString(
    spec.code as any,
    surface.dataModel,
    opts,
  );
  const langText = resolveDynamicString(
    spec.language as any,
    surface.dataModel,
    opts,
  );
  const titleText = resolveDynamicString(
    spec.title as any,
    surface.dataModel,
    opts,
  );

  const figure = document.createElement("figure");
  figure.className = "a2ui__code-block";
  applyWeight(figure, spec.weight);

  const header = document.createElement("figcaption");
  header.className = "a2ui__code-block-header";

  const labelEl = document.createElement("span");
  labelEl.className = "a2ui__code-block-label";
  const parts = [titleText, langText].filter(Boolean);
  labelEl.textContent = parts.join(" · ") || "code";

  const copyBtn = document.createElement("button");
  copyBtn.type = "button";
  copyBtn.className = "a2ui__code-block-copy";
  copyBtn.textContent = "Copy";
  copyBtn.setAttribute("aria-label", "Copy code");
  copyBtn.addEventListener("click", () => {
    const clip = globalThis.navigator?.clipboard;
    if (clip?.writeText) {
      Promise.resolve(clip.writeText(codeText))
        .then(() => {
          copyBtn.textContent = "Copied";
        })
        .catch(() => {});
    }
  });

  header.append(labelEl, copyBtn);

  const pre = document.createElement("pre");
  pre.className = "a2ui__code-block-pre";
  const codeEl = document.createElement("code");
  codeEl.textContent = codeText;
  pre.appendChild(codeEl);

  figure.append(header, pre);
  return figure;
}
