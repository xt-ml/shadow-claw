import { resolveDynamicString } from "../../../../ui/a2ui/utils/resolve-dynamic-string.js";
import { applyWeight, toDynamicResolveOptions } from "../basic/shared.js";
import type { RenderContext, SurfaceState } from "../../../types.js";

export interface FileLinkSpec {
  id: string;
  component: "FileLink";
  path: unknown;
  label?: unknown;
  line?: number;
  action?: {
    event?: {
      name?: string;
      context?: Record<string, unknown>;
      userMessage?: unknown;
    };
  };
  weight?: number;
}

export function renderFileLink(
  spec: FileLinkSpec,
  surface: SurfaceState,
  ctx: Partial<
    Pick<
      RenderContext,
      | "dispatchAction"
      | "dispatchActionMeta"
      | "scopeContext"
      | "strictV1"
      | "surfaceCatalogId"
    >
  > = {},
): HTMLElement {
  const opts = toDynamicResolveOptions(surface, ctx);
  const filePath = resolveDynamicString(
    spec.path as any,
    surface.dataModel,
    opts,
  );
  const labelText =
    resolveDynamicString(spec.label as any, surface.dataModel, opts) ||
    filePath;

  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "a2ui__file-link";
  applyWeight(btn, spec.weight);

  const nameSpan = document.createElement("span");
  nameSpan.className = "a2ui__file-link-path";
  nameSpan.textContent = labelText || "file";
  btn.appendChild(nameSpan);

  if (typeof spec.line === "number" && Number.isFinite(spec.line)) {
    const lineSpan = document.createElement("span");
    lineSpan.className = "a2ui__file-link-line";
    lineSpan.textContent = `:${spec.line}`;
    btn.appendChild(lineSpan);
  }

  btn.addEventListener("click", () => {
    const evtName = spec.action?.event?.name || "open_file";
    const context = spec.action?.event?.context ?? {
      path: filePath,
      ...(typeof spec.line === "number" ? { line: spec.line } : {}),
    };
    if (ctx.dispatchActionMeta) {
      ctx.dispatchActionMeta({
        name: evtName,
        sourceComponentId: spec.id,
        context,
        userMessage: spec.action?.event?.userMessage,
      });
    } else if (ctx.dispatchAction) {
      ctx.dispatchAction(evtName);
    }
  });

  return btn;
}
