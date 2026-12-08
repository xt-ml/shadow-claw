import {
  resolveDynamicValue,
  type DynamicResolveOptions,
} from "./resolve-dynamic-string.js";

import type { DynamicNumber } from "../types.js";

/**
 * Resolve a dynamic number against a data model and optional scope.
 */
export function resolveDynamicNumber(
  value:
    | DynamicNumber
    | { "@path": string }
    | { "@call": string; args?: Record<string, unknown> }
    | undefined
    | null,
  dataModel: Record<string, unknown>,
  options: DynamicResolveOptions = {},
): number {
  if (value == null) return 0;
  if (typeof value === "number") return value;
  if (typeof value !== "object") return 0;

  try {
    const resolved = resolveDynamicValue(value, dataModel, options);
    if (resolved == null) return 0;
    const num = Number(resolved);
    return Number.isNaN(num) ? 0 : num;
  } catch (err) {
    console.warn(`[resolveDynamicNumber] Evaluation failed:`, err);
    return 0;
  }
}
