import { resolveDynamicBoolean } from "../../../../ui/a2ui/utils/resolve-dynamic-boolean.js";
import {
  applyWeight,
  evaluateComponentChecks,
  toDynamicResolveOptions,
} from "./shared.js";

import type {
  A2UIFunctionCall,
  ButtonSpec,
} from "../../../../ui/a2ui/types.js";
import type { RenderContext, SurfaceState } from "../../../types.js";

export function renderButton(
  spec: ButtonSpec,
  surface: SurfaceState,
  ctx: Pick<RenderContext, "renderComponent" | "dispatchAction"> &
    Partial<
      Pick<
        RenderContext,
        | "dispatchActionMeta"
        | "executeFunctionCall"
        | "scopeContext"
        | "strictV1"
        | "surfaceCatalogId"
      >
    >,
): HTMLElement {
  const opts = toDynamicResolveOptions(surface, ctx);
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = `a2ui__button a2ui__button--${spec.variant ?? "primary"}`;

  if (
    spec.checked !== undefined &&
    resolveDynamicBoolean(spec.checked, surface.dataModel, opts)
  ) {
    btn.classList.add("a2ui__button--checked");
  }

  applyWeight(btn, spec.weight);

  if (spec.child && surface.components[spec.child]) {
    const labelEl = ctx.renderComponent(spec.child);
    if (labelEl) {
      labelEl.style.color = "inherit";
      btn.appendChild(labelEl);
    }
  } else {
    const fallbackText = (spec as any).text;
    if (typeof fallbackText === "string" && fallbackText) {
      btn.textContent = fallbackText;
    }
  }

  const checkFailures = evaluateComponentChecks(spec as any, surface, ctx);
  const hasError = checkFailures.some(
    (f) => (f.severity ?? "error") === "error",
  );
  if (hasError) {
    btn.disabled = true;
    btn.classList.add("a2ui__button--disabled");
    btn.setAttribute("aria-invalid", "true");
    const msg = checkFailures
      .map((f) => f.message ?? "Validation failed")
      .join("; ");
    btn.title = msg;
    btn.dataset.validationMessage = msg;
  }

  btn.addEventListener("click", () => {
    if (!spec.action || btn.disabled) {
      return;
    }

    const rawAction = spec.action as any;
    if (rawAction.functionCall) {
      const fc = rawAction.functionCall as A2UIFunctionCall;
      if (ctx.executeFunctionCall) {
        ctx.executeFunctionCall(fc, true);
      }
      return;
    }

    // Spec §actions: use event.name; fall back to deprecated id field.
    const actionId = rawAction.event?.name ?? rawAction.id ?? rawAction.name;
    if (!actionId) {
      return;
    }

    if (ctx.dispatchActionMeta && rawAction.event) {
      ctx.dispatchActionMeta({
        name: actionId,
        sourceComponentId: spec.id,
        context: rawAction.event.context,
        userMessage: rawAction.event.userMessage,
      });
    } else {
      ctx.dispatchAction(actionId);
    }
  });

  return btn;
}
