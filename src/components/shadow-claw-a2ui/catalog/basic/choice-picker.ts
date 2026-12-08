import { resolveDynamicString } from "../../../../ui/a2ui/utils/resolve-dynamic-string.js";
import {
  applyWeight,
  evaluateComponentChecks,
  extractBoundPointer,
  renderValidationMessages,
  resolveBoundValue,
  toDynamicResolveOptions,
} from "./shared.js";

import type { ChoicePickerSpec } from "../../../../ui/a2ui/types.js";
import type { RenderContext, SurfaceState } from "../../../types.js";

export function renderChoicePicker(
  spec: ChoicePickerSpec,
  surface: SurfaceState,
  ctx: Pick<RenderContext, "updateDataModelPointer"> &
    Partial<
      Pick<RenderContext, "scopeContext" | "strictV1" | "surfaceCatalogId">
    >,
): HTMLElement {
  const opts = toDynamicResolveOptions(surface, ctx);
  const wrapper = document.createElement("div");
  wrapper.className = "a2ui__choicepicker";
  wrapper.setAttribute("role", "group");
  applyWeight(wrapper, spec.weight);

  if (spec.label) {
    const labelText = resolveDynamicString(spec.label, surface.dataModel, opts);
    if (labelText) {
      wrapper.setAttribute("aria-label", labelText);
    }
  }

  const isMultiple = spec.variant === "multipleSelection";
  const boundPointer = extractBoundPointer(spec.value, opts.strictV1);

  let initial: string[] = [];
  const current = resolveBoundValue(spec.value, surface, ctx);
  if (Array.isArray(current)) {
    initial = current.map(String);
  } else if (typeof current === "string" && current !== "") {
    initial = [current];
  }

  (spec.options || []).forEach((rawOption) => {
    const isPrimitive =
      typeof rawOption === "string" || typeof rawOption === "number";
    const option = isPrimitive
      ? { label: String(rawOption), value: String(rawOption) }
      : rawOption;

    const id = `a2ui-choice-${surface.surfaceId}-${spec.id}-${option.value}`;
    const item = document.createElement("label");
    item.className = "a2ui__choice-item";

    const input = document.createElement("input");
    input.type = isMultiple ? "checkbox" : "radio";
    input.name = `a2ui-choice-${surface.surfaceId}-${spec.id}`;
    input.id = id;
    input.value = option.value;
    input.checked = initial.includes(option.value);

    input.addEventListener("change", () => {
      if (!boundPointer) {
        return;
      }

      if (isMultiple) {
        const checkedValues = Array.from(
          wrapper.querySelectorAll<HTMLInputElement>("input:checked"),
        ).map((inputEl) => inputEl.value);
        ctx.updateDataModelPointer(boundPointer, checkedValues);
      } else {
        const selected =
          wrapper.querySelector<HTMLInputElement>("input:checked");
        ctx.updateDataModelPointer(
          boundPointer,
          selected ? selected.value : "",
        );
      }
    });

    const span = document.createElement("span");
    span.textContent = resolveDynamicString(
      option.label,
      surface.dataModel,
      opts,
    );

    item.append(input, span);
    wrapper.appendChild(item);
  });

  const failures = evaluateComponentChecks(spec as any, surface, ctx);
  if (failures.length > 0) {
    renderValidationMessages(wrapper, null, failures);
  }

  return wrapper;
}
