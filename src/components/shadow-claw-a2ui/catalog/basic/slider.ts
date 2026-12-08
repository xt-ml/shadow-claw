import { resolveDynamicNumber } from "../../../../ui/a2ui/utils/resolve-dynamic-number.js";
import { resolveDynamicString } from "../../../../ui/a2ui/utils/resolve-dynamic-string.js";
import {
  applyWeight,
  evaluateComponentChecks,
  extractBoundPointer,
  renderValidationMessages,
  toDynamicResolveOptions,
} from "./shared.js";

import type { SliderSpec } from "../../../../ui/a2ui/types.js";
import type { RenderContext, SurfaceState } from "../../../types.js";

export function renderSlider(
  spec: SliderSpec,
  surface: SurfaceState,
  ctx: Pick<RenderContext, "updateDataModelPointer"> &
    Partial<
      Pick<RenderContext, "scopeContext" | "strictV1" | "surfaceCatalogId">
    >,
): HTMLElement {
  const opts = toDynamicResolveOptions(surface, ctx);
  const wrapper = document.createElement("div");
  wrapper.className = "a2ui__slider";
  applyWeight(wrapper, spec.weight);

  const inputId = `a2ui-slider-${surface.surfaceId}-${spec.id}`;

  if (spec.label) {
    const labelEl = document.createElement("label");
    labelEl.className = "a2ui__slider-label";
    labelEl.htmlFor = inputId;
    labelEl.textContent = resolveDynamicString(
      spec.label,
      surface.dataModel,
      opts,
    );
    wrapper.appendChild(labelEl);
  }

  const input = document.createElement("input");
  input.type = "range";
  input.id = inputId;
  input.min = String(spec.min ?? 0);
  input.max = String(spec.max ?? 100);
  if (spec.steps !== undefined) {
    input.step = String(spec.steps);
  }

  if (typeof spec.value === "number") {
    input.value = String(spec.value);
  } else if (spec.value !== undefined) {
    input.value = String(
      resolveDynamicNumber(spec.value as any, surface.dataModel, opts),
    );
  }

  const boundPointer = extractBoundPointer(spec.value, opts.strictV1);

  input.addEventListener("input", () => {
    if (boundPointer) {
      ctx.updateDataModelPointer(boundPointer, Number(input.value));
    }
  });

  wrapper.appendChild(input);

  const failures = evaluateComponentChecks(spec as any, surface, ctx);
  if (failures.length > 0) {
    renderValidationMessages(wrapper, input, failures);
  }

  return wrapper;
}
