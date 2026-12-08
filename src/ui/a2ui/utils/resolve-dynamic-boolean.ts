import { coerceValidationResultToBoolean } from "../registries/function-registry.js";
import {
  resolveDynamicValue,
  type DynamicResolveOptions,
} from "./resolve-dynamic-string.js";

import type { DynamicBoolean } from "../types.js";

/**
 * Resolve a dynamic boolean against a data model, with A2UI v1.0
 * ValidationResult coercion.
 */
export function resolveDynamicBoolean(
  value:
    | DynamicBoolean
    | { "@path": string }
    | { "@call": string; args?: Record<string, unknown> }
    | undefined
    | null,
  dataModel: Record<string, unknown>,
  options: DynamicResolveOptions = {},
): boolean {
  if (value == null) return false;
  if (typeof value === "boolean") return value;
  if (typeof value !== "object") return coerceValidationResultToBoolean(value);

  try {
    const resolved = resolveDynamicValue(value, dataModel, options);
    return coerceValidationResultToBoolean(resolved);
  } catch (err) {
    console.warn(`[resolveDynamicBoolean] Function evaluation failed:`, err);
    return false;
  }
}
