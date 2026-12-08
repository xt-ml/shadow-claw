import { resolveDynamicString } from "../../../../ui/a2ui/utils/resolve-dynamic-string.js";
import {
  applyWeight,
  evaluateComponentChecks,
  renderValidationMessages,
  toDynamicResolveOptions,
} from "./shared.js";

import type { TextFieldSpec } from "../../../../ui/a2ui/types.js";
import type { RenderContext, SurfaceState } from "../../../types.js";

export function renderTextField(
  spec: TextFieldSpec,
  surface: SurfaceState,
  ctx: Pick<RenderContext, "updateDataModelKey"> &
    Partial<
      Pick<RenderContext, "scopeContext" | "strictV1" | "surfaceCatalogId">
    >,
): HTMLElement {
  const opts = toDynamicResolveOptions(surface, ctx);
  const wrapper = document.createElement("div");
  wrapper.className = "a2ui__field";
  applyWeight(wrapper, spec.weight);

  const label = document.createElement("label");
  label.className = "a2ui__field-label";
  label.textContent = resolveDynamicString(spec.label, surface.dataModel, opts);

  const placeholderText = spec.placeholder
    ? resolveDynamicString(spec.placeholder, surface.dataModel, opts)
    : "";

  const isLongText = spec.variant === "longText";
  let input: HTMLInputElement | HTMLTextAreaElement;

  if (isLongText) {
    const ta = document.createElement("textarea");
    ta.className = "a2ui__field-textarea";
    ta.rows = 3;
    if (placeholderText) {
      ta.placeholder = placeholderText;
    }
    if (spec.value !== undefined) {
      ta.value = resolveDynamicString(spec.value, surface.dataModel, opts);
    }

    ta.addEventListener("input", () => {
      ctx.updateDataModelKey(spec, ta.value);
    });
    input = ta;
  } else {
    const inp = document.createElement("input");
    inp.className = "a2ui__field-input";
    inp.type =
      spec.variant === "number"
        ? "number"
        : spec.variant === "obscured"
          ? "password"
          : "text";
    if (placeholderText) {
      inp.placeholder = placeholderText;
    }
    if (spec.value !== undefined) {
      inp.value = resolveDynamicString(spec.value, surface.dataModel, opts);
    }

    if (spec.validationRegexp) {
      inp.pattern = spec.validationRegexp;
    }

    inp.addEventListener("input", () => {
      ctx.updateDataModelKey(spec, inp.value);
    });
    input = inp;
  }

  const inputId = `a2ui-field-${surface.surfaceId}-${spec.id}`;
  input.id = inputId;
  label.htmlFor = inputId;

  wrapper.append(label, input);

  const failures = evaluateComponentChecks(spec as any, surface, ctx);
  if (failures.length > 0) {
    renderValidationMessages(wrapper, input, failures);
  }

  return wrapper;
}
