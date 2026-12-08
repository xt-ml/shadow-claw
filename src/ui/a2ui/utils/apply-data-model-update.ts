/**
 * Set a value at a JSON Pointer path in a plain object or array (write).
 * Creates intermediate objects as needed while preserving existing arrays.
 * @internal
 */
function setAtContainer(
  container: Record<string, unknown> | unknown[],
  tokens: string[],
  value: unknown,
  remove: boolean,
): Record<string, unknown> | unknown[] {
  if (tokens.length === 0) {
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? { ...(value as Record<string, unknown>) }
      : {};
  }

  const [head, ...rest] = tokens;

  if (Array.isArray(container)) {
    const idx = Number(head);
    const nextArr = [...container];
    if (rest.length === 0) {
      if (Number.isInteger(idx) && idx >= 0) {
        if (remove) {
          nextArr.splice(idx, 1);
        } else {
          nextArr[idx] = value;
        }
      }
      return nextArr;
    }
    const existing =
      Number.isInteger(idx) && idx >= 0 ? nextArr[idx] : undefined;
    const child =
      existing != null && typeof existing === "object"
        ? Array.isArray(existing)
          ? [...existing]
          : { ...(existing as Record<string, unknown>) }
        : {};
    if (Number.isInteger(idx) && idx >= 0) {
      nextArr[idx] = setAtContainer(child, rest, value, remove);
    }
    return nextArr;
  }

  if (rest.length === 0) {
    const next = { ...container };
    if (remove) {
      delete next[head];
    } else {
      next[head] = value;
    }
    return next;
  }

  const existing = container[head];
  const child =
    existing != null && typeof existing === "object"
      ? Array.isArray(existing)
        ? [...existing]
        : { ...(existing as Record<string, unknown>) }
      : {};

  return {
    ...container,
    [head]: setAtContainer(child, rest, value, remove),
  };
}

/**
 * Apply a single A2UI v1.0 `updateDataModel` operation to a data model.
 *
 * - `path` defaults to `"/"` (replace the entire data model).
 * - In v1.0, `value === null` deletes the key at `path`.
 * - For v0.9/legacy compatibility, omitting `value` (`hasValue === false` or
 *   `value === undefined`) also deletes the key at `path`.
 */
export function applyDataModelUpdate(
  dataModel: Record<string, unknown>,
  path?: string,
  value?: unknown,
  hasValue = true,
): Record<string, unknown> {
  const p = path ?? "/";
  if (p === "/" || p === "") {
    if (
      hasValue &&
      value !== null &&
      typeof value === "object" &&
      !Array.isArray(value)
    ) {
      return { ...(value as Record<string, unknown>) };
    }
    return {};
  }

  const tokens = p
    .replace(/^\//, "")
    .split("/")
    .map((t) => t.replace(/~1/g, "/").replace(/~0/g, "~"))
    .filter((t) => t !== "");

  if (tokens.length === 0) {
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? { ...(value as Record<string, unknown>) }
      : {};
  }

  const remove = !hasValue || value === undefined || value === null;
  return setAtContainer(dataModel, tokens, value, remove) as Record<
    string,
    unknown
  >;
}

/**
 * Apply multiple path/value updates in sequence.
 * @deprecated Kept for backward compatibility with legacy `patches` maps.
 */
export function applyDataModelPatches(
  dataModel: Record<string, unknown>,
  patches: Record<string, unknown>,
): Record<string, unknown> {
  let next = { ...dataModel };
  for (const [pointer, value] of Object.entries(patches)) {
    next = applyDataModelUpdate(next, pointer, value);
  }
  return next;
}
