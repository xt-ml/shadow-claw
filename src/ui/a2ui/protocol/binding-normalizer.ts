/**
 * A2UI Boundary Binding Normalizer (DOM-free)
 *
 * Upgrades v0.9 / legacy ShadowClaw component bindings and envelope mixins
 * into canonical A2UI v1.0 (`@path`, `@call`, `@accessibility`, `@checks`,
 * `@metadata`, `@catalogId`) ONLY at trusted boundaries (LLM tool inputs and
 * legacy message decoding).
 *
 * Never performs blind find-and-replace: preserves `ChildList` template
 * `{ path, componentId }`, `FunctionCall.catalogId`, and literal user data.
 */

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}

/**
 * Recursively normalize a dynamic value expression (`DynamicString`,
 * `DynamicNumber`, `DynamicBoolean`, `DynamicStringList`, or `FunctionCall` args).
 */
export function normalizeBindingsInDynamicValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => normalizeBindingsInDynamicValue(item));
  }
  if (!isPlainObject(value)) {
    return value;
  }

  const keys = Object.keys(value);

  // Canonical @path
  if ("@path" in value && keys.length === 1) {
    return { "@path": value["@path"] };
  }

  // v0.9 / legacy { path: "/foo" } in a Dynamic* slot (distinct from ChildList { path, componentId })
  if (
    "path" in value &&
    typeof value["path"] === "string" &&
    keys.length === 1
  ) {
    return { "@path": value["path"] };
  }

  // Legacy { $dataModel: "/foo" }
  if ("$dataModel" in value && typeof value["$dataModel"] === "string") {
    return { "@path": value["$dataModel"] };
  }

  // Canonical @call
  if ("@call" in value && typeof value["@call"] === "string") {
    const out: Record<string, unknown> = { "@call": value["@call"] };
    if ("catalogId" in value && value["catalogId"] !== undefined) {
      out["catalogId"] = value["catalogId"];
    }
    if ("args" in value && isPlainObject(value["args"])) {
      out["args"] = normalizeObjectValues(value["args"]);
    }
    return out;
  }

  // v0.9 / legacy { call: "fn", args?: {...}, catalogId?: "..." }
  if ("call" in value && typeof value["call"] === "string") {
    const out: Record<string, unknown> = { "@call": value["call"] };
    if ("catalogId" in value && value["catalogId"] !== undefined) {
      out["catalogId"] = value["catalogId"];
    }
    if ("args" in value && isPlainObject(value["args"])) {
      out["args"] = normalizeObjectValues(value["args"]);
    }
    return out;
  }

  return normalizeObjectValues(value);
}

function normalizeObjectValues(
  obj: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    out[k] = normalizeBindingsInDynamicValue(v);
  }
  return out;
}

function normalizeAction(action: unknown): unknown {
  if (!isPlainObject(action)) {
    return action;
  }

  const out: Record<string, unknown> = {};

  if (isPlainObject(action["event"])) {
    const ev = action["event"];
    const nextEv: Record<string, unknown> = {};
    if (ev["name"] !== undefined) nextEv["name"] = ev["name"];
    if (ev["userMessage"] !== undefined) {
      nextEv["userMessage"] = normalizeBindingsInDynamicValue(
        ev["userMessage"],
      );
    }
    if (isPlainObject(ev["context"])) {
      nextEv["context"] = normalizeObjectValues(ev["context"]);
    }
    // Preserve optional legacy correlation fields if caller attached them
    if (ev["wantResponse"] !== undefined)
      nextEv["wantResponse"] = ev["wantResponse"];
    if (ev["actionId"] !== undefined) nextEv["actionId"] = ev["actionId"];
    if (ev["responsePath"] !== undefined)
      nextEv["responsePath"] = ev["responsePath"];
    out["event"] = nextEv;
  } else if (typeof action["id"] === "string") {
    out["event"] = { name: action["id"] };
  } else if (typeof action["name"] === "string") {
    out["event"] = { name: action["name"] };
  }

  if (action["functionCall"] !== undefined) {
    out["functionCall"] = normalizeBindingsInDynamicValue(
      action["functionCall"],
    );
  }

  return out;
}

function normalizeChecks(
  rawChecks: unknown,
  validationRegexp?: unknown,
  boundValue?: unknown,
): unknown[] | undefined {
  const list: unknown[] = [];

  if (Array.isArray(rawChecks)) {
    for (const item of rawChecks) {
      if (!isPlainObject(item)) continue;
      if ("condition" in item) {
        const entry: Record<string, unknown> = {
          condition: normalizeBindingsInDynamicValue(item["condition"]),
        };
        if (item["message"] !== undefined) {
          entry["message"] = normalizeBindingsInDynamicValue(item["message"]);
        }
        list.push(entry);
      } else if ("rule" in item) {
        const entry: Record<string, unknown> = {
          condition: normalizeBindingsInDynamicValue(item["rule"]),
        };
        if (item["errorMessage"] !== undefined) {
          entry["message"] = normalizeBindingsInDynamicValue(
            item["errorMessage"],
          );
        }
        list.push(entry);
      }
    }
  }

  if (typeof validationRegexp === "string" && validationRegexp.length > 0) {
    list.push({
      condition: {
        "@call": "regex",
        args: {
          value:
            boundValue !== undefined
              ? normalizeBindingsInDynamicValue(boundValue)
              : "",
          pattern: validationRegexp,
        },
      },
      message: "Invalid value",
    });
  }

  return list.length > 0 ? list : undefined;
}

function normalizeHeadingVariant(out: Record<string, unknown>): void {
  const variant = out["variant"];
  if (
    out["component"] !== "Text" ||
    typeof variant !== "string" ||
    !/^h[1-5]$/.test(variant)
  ) {
    return;
  }

  const level = Number(variant.slice(1));
  const prefix = "#".repeat(level) + " ";
  const textVal = out["text"];

  if (typeof textVal === "string") {
    if (!/^#{1,6}\s/.test(textVal)) {
      out["text"] = `${prefix}${textVal}`;
    }
  } else if (isPlainObject(textVal) && "@path" in textVal) {
    out["text"] = {
      "@call": "formatString",
      args: { value: `${prefix}\${${String(textVal["@path"])}}` },
    };
  }

  delete out["variant"];
}

/** Component properties that hold Dynamic* values (not ChildList templates). */
const DYNAMIC_VALUE_PROPS = new Set([
  "text",
  "label",
  "value",
  "placeholder",
  "url",
  "posterUrl",
  "description",
  "checked",
  "min",
  "max",
  "name",
]);

/**
 * Normalize a single component object from legacy / v0.9 form into canonical v1.0.
 */
export function normalizeComponentMixins(
  spec: Record<string, unknown>,
): Record<string, unknown> {
  if (!isPlainObject(spec)) {
    return spec;
  }

  // Flatten nested `properties` bag if an LLM emitted it
  let flat: Record<string, unknown> = spec;
  if ("properties" in spec && isPlainObject(spec["properties"])) {
    const { properties, ...rest } = spec;
    flat = { ...rest, ...properties };
  }

  const out: Record<string, unknown> = {};

  for (const [key, val] of Object.entries(flat)) {
    // Envelope mixin keys -> @-prefixed
    if (key === "catalogId") {
      if (!("@catalogId" in flat)) out["@catalogId"] = val;
      continue;
    }
    if (key === "accessibility") {
      if (!("@accessibility" in flat) && isPlainObject(val)) {
        out["@accessibility"] = normalizeObjectValues(val);
      }
      continue;
    }
    if (key === "@accessibility" && isPlainObject(val)) {
      out["@accessibility"] = normalizeObjectValues(val);
      continue;
    }
    if (key === "metadata") {
      if (!("@metadata" in flat)) out["@metadata"] = val;
      continue;
    }
    if (key === "checks" || key === "validationRegexp") {
      // Handled below via normalizeChecks
      continue;
    }
    if (key === "@checks") {
      out["@checks"] = normalizeChecks(val);
      continue;
    }

    // Preserve ChildList template { path, componentId } untouched
    if (key === "children") {
      out["children"] = val;
      continue;
    }

    if (key === "action") {
      out["action"] = normalizeAction(val);
      continue;
    }

    if (key === "options" && Array.isArray(val)) {
      out["options"] = val.map((opt) =>
        isPlainObject(opt)
          ? {
              ...opt,
              label: normalizeBindingsInDynamicValue(opt["label"]),
            }
          : opt,
      );
      continue;
    }

    if (key === "tabs" && Array.isArray(val)) {
      out["tabs"] = val.map((tab) =>
        isPlainObject(tab)
          ? {
              ...tab,
              title: normalizeBindingsInDynamicValue(tab["title"]),
            }
          : tab,
      );
      continue;
    }

    if (DYNAMIC_VALUE_PROPS.has(key)) {
      out[key] = normalizeBindingsInDynamicValue(val);
      continue;
    }

    out[key] = val;
  }

  if (!("@checks" in out)) {
    const normalizedChecks = normalizeChecks(
      flat["checks"],
      flat["validationRegexp"],
      flat["value"],
    );
    if (normalizedChecks) {
      out["@checks"] = normalizedChecks;
    }
  }

  if (out["component"] === "Button" && out["variant"] === "secondary") {
    out["variant"] = "default";
  }

  normalizeHeadingVariant(out);

  return out;
}

export function normalizeBindingsInComponents(
  components: Array<Record<string, unknown>>,
): Array<Record<string, unknown>> {
  return components.map((comp) => normalizeComponentMixins(comp));
}
