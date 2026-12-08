import type { A2UIScopeContext } from "../protocol/types.js";

/**
 * Minimal RFC 6901 JSON Pointer resolver (read).
 */
export function resolveJsonPointer(obj: unknown, pointer: string): unknown {
  if (!pointer || pointer === "/") {
    return obj;
  }

  const tokens = pointer
    .replace(/^\//, "")
    .split("/")
    .map((t) => t.replace(/~1/g, "/").replace(/~0/g, "~"));

  let current: unknown = obj;

  for (const token of tokens) {
    if (current == null || typeof current !== "object") {
      return undefined;
    }

    current = (current as Record<string, unknown>)[token];
  }

  return current;
}

/**
 * Scope-aware JSON Pointer resolver per A2UI v1.0 spec §Path resolution & scope.
 *
 * - Absolute paths starting with `/` resolve against the root `dataModel`.
 * - Relative paths (not starting with `/`) inside a `scopeContext` resolve
 *   against `scopeContext.itemValue` (with parentScope traversal if needed).
 * - Legacy `/@index` and `/@item` pointers continue to work inside `scopeContext`.
 */
export function resolveScopedPointer(
  dataModel: Record<string, unknown>,
  pointer: string,
  scopeContext?: A2UIScopeContext,
): unknown {
  if (!pointer || pointer === "/") {
    return scopeContext ? scopeContext.itemValue : dataModel;
  }

  // Legacy /@index and /@item compatibility inside collection scopes
  if (scopeContext) {
    if (pointer === "/@index") {
      return scopeContext.index;
    }
    if (pointer === "/@item") {
      return scopeContext.itemValue;
    }
    if (pointer.startsWith("/@item/")) {
      return resolveJsonPointer(
        scopeContext.itemValue,
        "/" + pointer.slice("/@item/".length),
      );
    }
  }

  // Absolute pointer -> root data model
  if (pointer.startsWith("/")) {
    return resolveJsonPointer(dataModel, pointer);
  }

  // Relative pointer -> current collection scope item
  if (scopeContext) {
    const val = resolveJsonPointer(scopeContext.itemValue, "/" + pointer);
    if (val !== undefined) {
      return val;
    }
    if (scopeContext.parentScope) {
      return resolveScopedPointer(dataModel, pointer, scopeContext.parentScope);
    }
  }

  // Fallback to root object lookup if no scope
  return resolveJsonPointer(dataModel, "/" + pointer);
}
