import { A2UI_BASIC_CATALOG_ID } from "../protocol/types.js";
import { basicCatalogSchema } from "../spec/v1_0/index.js";

function summarizeProps(compSchema: Record<string, unknown>): string {
  const props = (compSchema["properties"] ?? {}) as Record<
    string,
    Record<string, unknown>
  >;
  const required = new Set<string>(
    Array.isArray(compSchema["required"])
      ? (compSchema["required"] as string[])
      : [],
  );

  // Also check allOf entries for required & properties
  const allProps: Record<string, Record<string, unknown>> = { ...props };
  const allOf = compSchema["allOf"];
  if (Array.isArray(allOf)) {
    for (const part of allOf) {
      if (part && typeof part === "object") {
        const p = part as Record<string, unknown>;
        if (p["properties"] && typeof p["properties"] === "object") {
          Object.assign(
            allProps,
            p["properties"] as Record<string, Record<string, unknown>>,
          );
        }
        if (Array.isArray(p["required"])) {
          for (const r of p["required"] as string[]) required.add(r);
        }
      }
    }
  }

  const parts: string[] = [];
  for (const [key, def] of Object.entries(allProps)) {
    if (key === "component" || key === "weight") continue;
    const isReq = required.has(key);
    const enumVals = Array.isArray(def?.["enum"])
      ? ` (${(def["enum"] as string[]).map((v) => `"${v}"`).join("|")})`
      : "";
    parts.push(`${key}${isReq ? "" : "?"}${enumVals}`);
  }
  return parts.join(", ");
}

/**
 * Generate the human-readable Basic catalog reference directly from the
 * vendored official v1.0 `basic_catalog.json`.
 */
export function formatCatalogReference(): string {
  const catalogId =
    (basicCatalogSchema["catalogId"] as string) || A2UI_BASIC_CATALOG_ID;
  const protocolVersion =
    (basicCatalogSchema["protocolVersion"] as string) || "1.0";
  const instructions =
    typeof basicCatalogSchema["instructions"] === "string"
      ? basicCatalogSchema["instructions"].trim()
      : "";

  const components = (basicCatalogSchema["components"] ?? {}) as Record<
    string,
    Record<string, unknown>
  >;
  const functions = (basicCatalogSchema["functions"] ?? {}) as Record<
    string,
    Record<string, unknown>
  >;

  const componentLines = Object.entries(components).map(([name, schema]) => {
    const summary = summarizeProps(schema);
    return `${name.padEnd(14)} — ${summary}`;
  });

  const functionLines = Object.entries(functions).map(([name, schema]) => {
    const argsProps = ((
      schema["properties"] as Record<string, any> | undefined
    )?.["args"]?.["properties"] ?? {}) as Record<string, unknown>;
    const argNames = Object.keys(argsProps).join(", ");
    const flags: string[] = [];
    if (schema["returnType"]) flags.push(String(schema["returnType"]));
    if (schema["requiresUserActivation"]) flags.push("requiresUserActivation");
    if (schema["allowedCallers"]) flags.push(String(schema["allowedCallers"]));
    const suffix = flags.length > 0 ? ` [${flags.join(", ")}]` : "";
    return `${name}(${argNames})${suffix}`;
  });

  return `A2UI Basic Catalog — v${protocolVersion} Component & Function Reference
=========================================================

Catalog ID: ${catalogId}
Protocol Version: ${protocolVersion}

CRITICAL AUTHORING RULES (A2UI v1.0)
------------------------------------
1. Wire messages wrap payloads under a single key alongside "version": "1.0"
   (e.g. {"version":"1.0","createSurface":{"surfaceId":"s",...}}).
2. Put ALL component properties at the TOP LEVEL alongside "component" and "id"
   (UAX #31 identifiers: letters, digits, underscores; no hyphens).
   One component MUST have "id": "root".
3. Dynamic bindings use {"@path":"/your_key"} (plain {"path":...} is a literal!).
4. Function calls use {"@call":"formatString","args":{"value":"Hello \${/name}"}}.
5. Envelope mixins on components use "@"-prefixed keys:
   "@catalogId", "@accessibility" ({label,description,live,hidden}),
   "@checks" ([{condition,message}]), "@metadata" ({extensions}).
6. Text headings use Markdown in "text" (e.g. "## Welcome") with variant "body"|"caption".
7. Button "action" uses {"event":{"name":"myActionId","userMessage?":"...","context?":{...}}}
   or {"functionCall":{"@call":"openUrl","args":{"url":"https://..."}}}.
8. updateDataModel requires "value"; use "value": null to delete a key at "path".

Components (${Object.keys(components).length})
----------
${componentLines.join("\n")}

Functions (${Object.keys(functions).length})
---------
${functionLines.join("\n")}
(Plus ShadowClaw extension: capitalize(value))

${instructions ? `Catalog Notes\n-------------\n${instructions}\n\n` : ""}Example (canonical v1.0 single-message createSurface)
---------------------------------------------------
{
  "version": "1.0",
  "createSurface": {
    "surfaceId": "my_surface",
    "catalogId": "${catalogId}",
    "sendDataModel": true,
    "components": [
      {"id":"root","component":"Column","children":["title","btn"]},
      {"id":"title","component":"Text","text":"## Hello World","variant":"body"},
      {"id":"btn_lbl","component":"Text","text":"Click Me"},
      {"id":"btn","component":"Button","child":"btn_lbl","action":{"event":{"name":"submit"}},"variant":"primary"}
    ],
    "dataModel": {"result": ""}
  }
}

Example (updateDataModel)
-------------------------
action: "updateDataModel", surfaceId: "my_surface", path: "/result", value: "done!"
`;
}
