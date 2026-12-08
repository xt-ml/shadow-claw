import { resolveDynamicString } from "../../../../ui/a2ui/utils/resolve-dynamic-string.js";
import {
  applyWeight,
  evaluateComponentChecks,
  extractBoundPointer,
  renderValidationMessages,
  resolveBoundValue,
  toDynamicResolveOptions,
} from "./shared.js";

import type { DateTimeInputSpec } from "../../../../ui/a2ui/types.js";
import type { RenderContext, SurfaceState } from "../../../types.js";

export function renderDateTimeInput(
  spec: DateTimeInputSpec,
  surface: SurfaceState,
  ctx: Pick<RenderContext, "updateDataModelPointer"> &
    Partial<
      Pick<RenderContext, "scopeContext" | "strictV1" | "surfaceCatalogId">
    >,
): HTMLElement {
  const opts = toDynamicResolveOptions(surface, ctx);
  const wrapper = document.createElement("div");
  wrapper.className = "a2ui__datetime";
  applyWeight(wrapper, spec.weight);

  const inputId = `a2ui-datetime-${surface.surfaceId}-${spec.id}`;

  if (spec.label) {
    const labelEl = document.createElement("label");
    labelEl.className = "a2ui__datetime-label";
    labelEl.htmlFor = inputId;
    labelEl.textContent = resolveDynamicString(
      spec.label,
      surface.dataModel,
      opts,
    );
    wrapper.appendChild(labelEl);
  }

  const input = document.createElement("input");
  input.id = inputId;

  if (spec.enableDate && spec.enableTime) {
    input.type = "datetime-local";
  } else if (spec.enableDate) {
    input.type = "date";
  } else if (spec.enableTime) {
    input.type = "time";
  } else {
    input.type = "text";
  }

  const boundPointer = extractBoundPointer(spec.value, opts.strictV1);
  if (boundPointer) {
    const current = resolveBoundValue(spec.value, surface, ctx);
    if (typeof current === "string") {
      input.value = current;
    }
  } else if (typeof spec.value === "string" && spec.value) {
    input.value = spec.value;
  }

  if (spec.min) {
    input.min = resolveDynamicString(spec.min, surface.dataModel, opts);
  }

  if (spec.max) {
    input.max = resolveDynamicString(spec.max, surface.dataModel, opts);
  }

  input.addEventListener("input", () => {
    if (boundPointer) {
      ctx.updateDataModelPointer(boundPointer, input.value);
    }
  });

  wrapper.appendChild(input);

  const failures = evaluateComponentChecks(spec as any, surface, ctx);
  if (failures.length > 0) {
    renderValidationMessages(wrapper, input, failures);
  }

  return wrapper;
}
