import type { A2UICheckRule, A2UIValidationResult } from "../protocol/types.js";
import type { CheckRule } from "../types.js";
import {
  resolveDynamicString,
  resolveDynamicValue,
  type DynamicResolveOptions,
} from "./resolve-dynamic-string.js";

/**
 * Evaluate a v1.0 CheckRule (`{ condition, message? }`) or legacy CheckRule
 * (`{ rule, errorMessage }`) returning a full `A2UIValidationResult`.
 */
export function evaluateCheckRuleDetailed(
  rule: CheckRule | A2UICheckRule,
  dataModel: Record<string, unknown>,
  options: DynamicResolveOptions = {},
): A2UIValidationResult {
  const condition =
    "condition" in rule ? rule.condition : (rule as CheckRule).rule;
  const fallbackMessage =
    "condition" in rule ? rule.message : (rule as CheckRule).errorMessage;

  try {
    const raw = resolveDynamicValue(condition, dataModel, {
      ...options,
      isUserActivation: false,
    });

    if (
      typeof raw === "object" &&
      raw !== null &&
      "valid" in raw &&
      typeof (raw as A2UIValidationResult).valid === "boolean"
    ) {
      const vr = raw as A2UIValidationResult;
      if (vr.valid) {
        return { valid: true };
      }
      const fallback = fallbackMessage
        ? resolveDynamicString(fallbackMessage, dataModel, options)
        : undefined;
      return {
        ...vr,
        valid: false,
        message: vr.message || fallback || "Validation failed",
        severity: vr.severity ?? "error",
      };
    }

    if (Boolean(raw)) {
      return { valid: true };
    }
    return {
      valid: false,
      message: fallbackMessage
        ? resolveDynamicString(fallbackMessage, dataModel, options)
        : "Validation failed",
      severity: "error",
    };
  } catch (err) {
    console.warn(`[evaluateCheckRule] Function evaluation failed:`, err);
    return {
      valid: false,
      message: fallbackMessage
        ? resolveDynamicString(fallbackMessage, dataModel, options)
        : err instanceof Error
          ? err.message
          : "Validation failed",
      severity: "error",
    };
  }
}

/**
 * Evaluate a check rule against the current data model.
 * Returns `null` if valid, or the error message string if invalid.
 */
export function evaluateCheckRule(
  rule: CheckRule | A2UICheckRule,
  dataModel: Record<string, unknown>,
  options: DynamicResolveOptions = {},
): string | null {
  const res = evaluateCheckRuleDetailed(rule, dataModel, options);
  return res.valid ? null : (res.message ?? "Validation failed");
}
