import { globalFunctionRegistry } from "../registries/function-registry.js";
import { resolveScopedPointer } from "./resolve-json-pointer.js";

import type {
  A2UIFunctionCall,
  A2UIScopeContext,
  DataModelRef,
  DynamicString,
  FunctionCall,
  PathRef,
} from "../types.js";

export interface DynamicResolveOptions {
  scopeContext?: A2UIScopeContext;
  strictV1?: boolean;
  surfaceCatalogId?: string;
  isUserActivation?: boolean;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function resolveFunctionCallObj(
  obj: Record<string, unknown>,
  strictV1: boolean,
): { name: string; catalogId?: string; args: Record<string, unknown> } | null {
  if (typeof obj["@call"] === "string") {
    return {
      name: obj["@call"],
      catalogId:
        typeof obj["catalogId"] === "string" ? obj["catalogId"] : undefined,
      args: isPlainObject(obj["args"]) ? obj["args"] : {},
    };
  }
  if (!strictV1 && typeof obj["call"] === "string") {
    return {
      name: obj["call"],
      catalogId:
        typeof obj["catalogId"] === "string" ? obj["catalogId"] : undefined,
      args: isPlainObject(obj["args"]) ? obj["args"] : {},
    };
  }
  return null;
}

export function resolveDynamicValue(
  value: unknown,
  dataModel: Record<string, unknown>,
  options: DynamicResolveOptions = {},
): unknown {
  if (value == null) return undefined;
  if (typeof value !== "object" || Array.isArray(value)) return value;

  const obj = value as Record<string, unknown>;
  const strictV1 = options.strictV1 ?? false;

  if ("@path" in obj && typeof obj["@path"] === "string") {
    return resolveScopedPointer(dataModel, obj["@path"], options.scopeContext);
  }

  if (!strictV1) {
    if ("path" in obj && typeof obj["path"] === "string") {
      return resolveScopedPointer(
        dataModel,
        (obj as unknown as PathRef).path,
        options.scopeContext,
      );
    }
    if ("$dataModel" in obj && typeof obj["$dataModel"] === "string") {
      return resolveScopedPointer(
        dataModel,
        (obj as unknown as DataModelRef).$dataModel,
        options.scopeContext,
      );
    }
  }

  const fc = resolveFunctionCallObj(obj, strictV1);
  if (fc) {
    if (fc.name === "@index") {
      if (!options.scopeContext) {
        throw new Error(
          "EXPRESSION_ERROR: @index can only be evaluated inside a collection scope",
        );
      }
      const offset =
        typeof fc.args["offset"] === "number" ? fc.args["offset"] : 0;
      return options.scopeContext.index + offset;
    }

    return globalFunctionRegistry.execute(fc.name, fc.args, {
      dataModel,
      scopeContext: options.scopeContext,
      caller: "renderer",
      isUserActivation: options.isUserActivation ?? false,
      strictV1,
      catalogId: fc.catalogId,
      surfaceCatalogId: options.surfaceCatalogId,
    });
  }

  return undefined;
}

/**
 * Resolve a dynamic string against a data model and optional collection scope.
 */
export function resolveDynamicString(
  value:
    DynamicString | A2UIFunctionCall | { "@path": string } | undefined | null,
  dataModel: Record<string, unknown>,
  options: DynamicResolveOptions = {},
): string {
  if (value == null) {
    return "";
  }
  if (typeof value === "string") {
    return value;
  }
  if (typeof value !== "object") {
    return String(value);
  }

  const strictV1 = options.strictV1 ?? false;
  if (strictV1 && !("@path" in value) && !("@call" in value)) {
    return "";
  }

  try {
    const resolved = resolveDynamicValue(value, dataModel, options);
    return resolved == null ? "" : String(resolved);
  } catch (err) {
    console.warn(`[resolveDynamicString] Function evaluation failed:`, err);
    return "";
  }
}

export function extractFunctionCall(
  value: unknown,
  strictV1 = false,
): { name: string; catalogId?: string; args: Record<string, unknown> } | null {
  if (!isPlainObject(value)) return null;
  return resolveFunctionCallObj(value, strictV1);
}

export type { FunctionCall };
