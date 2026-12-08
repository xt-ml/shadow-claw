import {
  A2UI_BASIC_CATALOG_ID,
  type A2UIValidationResult,
} from "../protocol/types.js";
import {
  globalFunctionRegistry,
  type FunctionExecutionContext,
} from "./function-registry.js";

import { resolveDynamicBoolean } from "../utils/resolve-dynamic-boolean.js";
import { resolveDynamicNumber } from "../utils/resolve-dynamic-number.js";
import { resolveDynamicString } from "../utils/resolve-dynamic-string.js";
import { resolveScopedPointer } from "../utils/resolve-json-pointer.js";

function toResolveOptions(ctx: FunctionExecutionContext) {
  return {
    scopeContext: ctx.scopeContext,
    strictV1: ctx.strictV1,
    surfaceCatalogId: ctx.surfaceCatalogId,
    isUserActivation: ctx.isUserActivation,
  };
}

/**
 * Basic guard against unsupported or catastrophic-backtracking regex features
 * per A2UI v1.0 spec §The regex function.
 */
function isSafeA2UIRegex(pattern: string): { safe: boolean; reason?: string } {
  if (pattern.length > 256) {
    return { safe: false, reason: "Pattern exceeds 256 code points" };
  }
  // Disallow backreferences (\1), lookbehind (?<= / (?<!), named groups (?<name>), \p{...}
  if (/\\[1-9]|(?<!\\)\(\?<[!=]?|\\p\{/.test(pattern)) {
    return { safe: false, reason: "Unsupported regex construct" };
  }
  // Heuristic check for nested quantifiers such as (a+)+ or (.*)*
  if (/\([^)]*[+*][^)]*\)\s*[+*{]/.test(pattern)) {
    return { safe: false, reason: "Potential catastrophic backtracking" };
  }
  return { safe: true };
}

export function registerBasicFunctions(): void {
  globalFunctionRegistry.register({
    name: "capitalize",
    callableFrom: "rendererOrAgent",
    allowedCallers: "rendererOrAgent",
    evaluate: (args, context) => {
      const inner = resolveDynamicString(
        args.value,
        context.dataModel,
        toResolveOptions(context),
      );
      return inner.charAt(0).toUpperCase() + inner.slice(1);
    },
  });

  globalFunctionRegistry.register({
    name: "formatString",
    catalogId: A2UI_BASIC_CATALOG_ID,
    callableFrom: "rendererOrAgent",
    allowedCallers: "rendererOrAgent",
    evaluate: (args, context) => {
      const template = resolveDynamicString(
        args.value,
        context.dataModel,
        toResolveOptions(context),
      );
      return template.replace(/\$\{([^}]+)\}/g, (_, expr: string) => {
        const trimmed = expr.trim();
        if (trimmed === "@index") {
          return context.scopeContext ? String(context.scopeContext.index) : "";
        }
        return String(
          resolveScopedPointer(
            context.dataModel,
            trimmed,
            context.scopeContext,
          ) ?? "",
        );
      });
    },
  });

  globalFunctionRegistry.register({
    name: "formatNumber",
    catalogId: A2UI_BASIC_CATALOG_ID,
    callableFrom: "rendererOrAgent",
    allowedCallers: "rendererOrAgent",
    evaluate: (args, context) => {
      const opts = toResolveOptions(context);
      const num = resolveDynamicNumber(args.value, context.dataModel, opts);
      const decimals =
        args.decimals !== undefined
          ? Number(resolveDynamicNumber(args.decimals, context.dataModel, opts))
          : undefined;
      const grouping =
        args.grouping !== undefined
          ? resolveDynamicBoolean(args.grouping, context.dataModel, opts)
          : true;
      return num.toLocaleString(undefined, {
        minimumFractionDigits: decimals,
        maximumFractionDigits: decimals,
        useGrouping: grouping,
      });
    },
  });

  globalFunctionRegistry.register({
    name: "formatCurrency",
    catalogId: A2UI_BASIC_CATALOG_ID,
    callableFrom: "rendererOrAgent",
    allowedCallers: "rendererOrAgent",
    evaluate: (args, context) => {
      const opts = toResolveOptions(context);
      const num = resolveDynamicNumber(args.value, context.dataModel, opts);
      const currency = resolveDynamicString(
        args.currency,
        context.dataModel,
        opts,
      );
      const decimals =
        args.decimals !== undefined
          ? Number(resolveDynamicNumber(args.decimals, context.dataModel, opts))
          : 2;
      return num.toLocaleString(undefined, {
        style: "currency",
        currency: currency || "USD",
        minimumFractionDigits: decimals,
        maximumFractionDigits: decimals,
      });
    },
  });

  globalFunctionRegistry.register({
    name: "formatDate",
    catalogId: A2UI_BASIC_CATALOG_ID,
    callableFrom: "rendererOrAgent",
    allowedCallers: "rendererOrAgent",
    evaluate: (args, context) => {
      const dateStr = resolveDynamicString(
        args.value,
        context.dataModel,
        toResolveOptions(context),
      );
      try {
        const d = new Date(dateStr);
        return isNaN(d.getTime()) ? dateStr : d.toLocaleDateString();
      } catch {
        return dateStr;
      }
    },
  });

  globalFunctionRegistry.register({
    name: "pluralize",
    catalogId: A2UI_BASIC_CATALOG_ID,
    callableFrom: "rendererOrAgent",
    allowedCallers: "rendererOrAgent",
    evaluate: (args, context) => {
      const opts = toResolveOptions(context);
      const count = resolveDynamicNumber(args.value, context.dataModel, opts);
      const one = resolveDynamicString(args.one, context.dataModel, opts);
      const other = resolveDynamicString(args.other, context.dataModel, opts);
      return count === 1 ? one : other;
    },
  });

  globalFunctionRegistry.register({
    name: "openUrl",
    catalogId: A2UI_BASIC_CATALOG_ID,
    callableFrom: "rendererOnly",
    allowedCallers: "rendererOnly",
    requiresUserActivation: true,
    evaluate: (args, context) => {
      const url = resolveDynamicString(
        args.url,
        context.dataModel,
        toResolveOptions(context),
      ).trim();
      if (!url) {
        return "";
      }
      if (/^https?:\/\//i.test(url)) {
        if (
          typeof window !== "undefined" &&
          typeof window.open === "function"
        ) {
          window.open(url, "_blank", "noopener,noreferrer");
        }
        return url;
      }
      throw new Error(
        `EXPRESSION_ERROR: Disallowed URL scheme in openUrl: ${url}`,
      );
    },
  });

  globalFunctionRegistry.register({
    name: "and",
    catalogId: A2UI_BASIC_CATALOG_ID,
    callableFrom: "rendererOrAgent",
    allowedCallers: "rendererOrAgent",
    evaluate: (args, context) => {
      const opts = toResolveOptions(context);
      return Array.isArray(args.values)
        ? args.values.every((v: any) =>
            resolveDynamicBoolean(v, context.dataModel, opts),
          )
        : false;
    },
  });

  globalFunctionRegistry.register({
    name: "or",
    catalogId: A2UI_BASIC_CATALOG_ID,
    callableFrom: "rendererOrAgent",
    allowedCallers: "rendererOrAgent",
    evaluate: (args, context) => {
      const opts = toResolveOptions(context);
      return Array.isArray(args.values)
        ? args.values.some((v: any) =>
            resolveDynamicBoolean(v, context.dataModel, opts),
          )
        : false;
    },
  });

  globalFunctionRegistry.register({
    name: "not",
    catalogId: A2UI_BASIC_CATALOG_ID,
    callableFrom: "rendererOrAgent",
    allowedCallers: "rendererOrAgent",
    evaluate: (args, context) => {
      return !resolveDynamicBoolean(
        args.value,
        context.dataModel,
        toResolveOptions(context),
      );
    },
  });

  globalFunctionRegistry.register({
    name: "required",
    catalogId: A2UI_BASIC_CATALOG_ID,
    callableFrom: "rendererOrAgent",
    allowedCallers: "rendererOrAgent",
    returnType: "validationResult",
    evaluate: (args, context): A2UIValidationResult => {
      const v = resolveDynamicString(
        args.value,
        context.dataModel,
        toResolveOptions(context),
      );
      if (v.trim().length > 0) {
        return { valid: true };
      }
      return {
        valid: false,
        code: "REQUIRED",
        severity: "error",
      };
    },
  });

  globalFunctionRegistry.register({
    name: "email",
    catalogId: A2UI_BASIC_CATALOG_ID,
    callableFrom: "rendererOrAgent",
    allowedCallers: "rendererOrAgent",
    returnType: "validationResult",
    evaluate: (args, context): A2UIValidationResult => {
      const v = resolveDynamicString(
        args.value,
        context.dataModel,
        toResolveOptions(context),
      );
      if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)) {
        return { valid: true };
      }
      return {
        valid: false,
        code: "INVALID_EMAIL",
        severity: "error",
      };
    },
  });

  globalFunctionRegistry.register({
    name: "regex",
    catalogId: A2UI_BASIC_CATALOG_ID,
    callableFrom: "rendererOrAgent",
    allowedCallers: "rendererOrAgent",
    returnType: "validationResult",
    evaluate: (args, context): A2UIValidationResult => {
      const opts = toResolveOptions(context);
      const v = resolveDynamicString(args.value, context.dataModel, opts);
      const pattern = resolveDynamicString(
        args.pattern,
        context.dataModel,
        opts,
      );
      const safety = isSafeA2UIRegex(pattern);
      if (!safety.safe) {
        return {
          valid: false,
          code: "UNSAFE_REGEX",
          message: safety.reason ?? "Unsafe regular expression",
          severity: "error",
        };
      }
      try {
        const ok = new RegExp(pattern, "u").test(v);
        return ok
          ? { valid: true }
          : {
              valid: false,
              code: "REGEX_MISMATCH",
              severity: "error",
            };
      } catch {
        return {
          valid: false,
          code: "INVALID_REGEX",
          message: "Invalid regular expression",
          severity: "error",
        };
      }
    },
  });

  globalFunctionRegistry.register({
    name: "length",
    catalogId: A2UI_BASIC_CATALOG_ID,
    callableFrom: "rendererOrAgent",
    allowedCallers: "rendererOrAgent",
    returnType: "validationResult",
    evaluate: (args, context): A2UIValidationResult => {
      const opts = toResolveOptions(context);
      const v = resolveDynamicString(args.value, context.dataModel, opts);
      const min =
        args.min !== undefined
          ? resolveDynamicNumber(args.min, context.dataModel, opts)
          : 0;
      const max =
        args.max !== undefined
          ? resolveDynamicNumber(args.max, context.dataModel, opts)
          : Infinity;
      if (v.length >= min && v.length <= max) {
        return { valid: true };
      }
      return {
        valid: false,
        code: "LENGTH_OUT_OF_RANGE",
        severity: "error",
      };
    },
  });

  globalFunctionRegistry.register({
    name: "numeric",
    catalogId: A2UI_BASIC_CATALOG_ID,
    callableFrom: "rendererOrAgent",
    allowedCallers: "rendererOrAgent",
    returnType: "validationResult",
    evaluate: (args, context): A2UIValidationResult => {
      const opts = toResolveOptions(context);
      const v = resolveDynamicNumber(args.value, context.dataModel, opts);
      const min =
        args.min !== undefined
          ? resolveDynamicNumber(args.min, context.dataModel, opts)
          : -Infinity;
      const max =
        args.max !== undefined
          ? resolveDynamicNumber(args.max, context.dataModel, opts)
          : Infinity;
      if (v >= min && v <= max) {
        return { valid: true };
      }
      return {
        valid: false,
        code: "NUMERIC_OUT_OF_RANGE",
        severity: "error",
      };
    },
  });
}
