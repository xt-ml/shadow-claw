import { resolveDynamicBoolean } from "../../../../ui/a2ui/utils/resolve-dynamic-boolean.js";
import { resolveDynamicString } from "../../../../ui/a2ui/utils/resolve-dynamic-string.js";
import { extractBoundPointer, toDynamicResolveOptions } from "./shared.js";

import type { CheckBoxSpec } from "../../../../ui/a2ui/types.js";
import type { RenderContext, SurfaceState } from "../../../types.js";

export function renderCheckBox(
  spec: CheckBoxSpec,
  surface: SurfaceState,
  ctx: Pick<RenderContext, "dispatchAction" | "updateDataModelPointer"> &
    Partial<
      Pick<
        RenderContext,
        "dispatchActionMeta" | "scopeContext" | "strictV1" | "surfaceCatalogId"
      >
    >,
): HTMLElement {
  const opts = toDynamicResolveOptions(surface, ctx);
  const wrapper = document.createElement("label");
  wrapper.className = "a2ui__checkbox";

  const input = document.createElement("input");
  input.type = "checkbox";
  input.checked = resolveDynamicBoolean(spec.value, surface.dataModel, opts);

  const boundPointer = extractBoundPointer(spec.value, opts.strictV1);

  input.addEventListener("change", () => {
    if (boundPointer) {
      ctx.updateDataModelPointer(boundPointer, input.checked);
    }

    // Spec §actions: use event.name; fall back to deprecated id.
    const rawAction = (spec as any).action;
    const actionId = rawAction?.event?.name ?? rawAction?.id;
    if (actionId) {
      if (ctx.dispatchActionMeta && rawAction?.event) {
        ctx.dispatchActionMeta({
          name: actionId,
          sourceComponentId: spec.id,
          context: rawAction.event.context,
          userMessage: rawAction.event.userMessage,
        });
      } else {
        ctx.dispatchAction(actionId);
      }
    }
  });

  const label = document.createElement("span");
  label.className = "a2ui__checkbox-label";
  label.textContent = resolveDynamicString(spec.label, surface.dataModel, opts);

  wrapper.append(input, label);

  return wrapper;
}
