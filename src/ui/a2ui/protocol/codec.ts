/**
 * A2UI Unified Protocol Codec (DOM-free)
 *
 * Dual-purpose decode + encode across A2UI v1.0, v0.9/v0.9.1, and legacy
 * ShadowClaw flat envelopes (`type: "createSurface"`, `type: "a2ui-action"`, etc.).
 * Always encodes outbound payloads as canonical A2UI v1.0.
 */

import {
  normalizeBindingsInComponents,
  normalizeBindingsInDynamicValue,
} from "./binding-normalizer.js";
import {
  A2UI_BASIC_CATALOG_ID,
  A2UI_PROTOCOL_VERSION,
  A2UI_SHADOWCLAW_CATALOG_ID,
  type A2UIAgentToRendererMessage,
  type A2UIComponentCommon,
  type A2UIFunctionCall,
  type A2UIRendererCapabilities,
  type A2UIRendererToAgentMessage,
  type A2UISourceVersion,
} from "./types.js";

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}

const V1_AGENT_KEYS = [
  "createSurface",
  "updateComponents",
  "updateDataModel",
  "deleteSurface",
  "callRendererFunction",
  "agentFunctionResponse",
] as const;

const V1_RENDERER_KEYS = [
  "action",
  "callAgentFunction",
  "rendererFunctionResponse",
  "error",
] as const;

export function isCanonicalV1Message(raw: unknown): boolean {
  if (!isPlainObject(raw) || raw["version"] !== A2UI_PROTOCOL_VERSION) {
    return false;
  }
  const hasAgentKey = V1_AGENT_KEYS.some((k) => k in raw);
  const hasRendererKey = V1_RENDERER_KEYS.some((k) => k in raw);
  return hasAgentKey || hasRendererKey;
}

function normalizeComponentList(raw: unknown): A2UIComponentCommon[] {
  let list: Array<Record<string, unknown>> = [];
  if (Array.isArray(raw)) {
    list = raw.filter(isPlainObject);
  } else if (isPlainObject(raw)) {
    list = Object.entries(raw)
      .filter(([, spec]) => isPlainObject(spec))
      .map(([id, spec]) => ({ id, ...(spec as Record<string, unknown>) }));
  }
  return normalizeBindingsInComponents(list) as A2UIComponentCommon[];
}

export interface DecodedAgentMessage {
  message: A2UIAgentToRendererMessage;
  sourceVersion: A2UISourceVersion;
}

/**
 * Decode an Agent -> Renderer payload (v1.0, v0.9/v0.9.1, or legacy ShadowClaw)
 * into a canonical A2UI v1.0 message.
 */
export function decodeAgentToRendererMessage(
  raw: unknown,
): DecodedAgentMessage | null {
  if (!isPlainObject(raw)) {
    return null;
  }

  // 1. Canonical v1.0 envelope: { version: "1.0", <messageKey>: { ... } }
  if (raw["version"] === A2UI_PROTOCOL_VERSION) {
    for (const key of V1_AGENT_KEYS) {
      if (isPlainObject(raw[key])) {
        return {
          message: raw as unknown as A2UIAgentToRendererMessage,
          sourceVersion: "1.0",
        };
      }
    }
  }

  // 2. v0.9 / v0.9.1 envelope: { version: "v0.9"|"v0.9.1", createSurface|... }
  if (
    raw["version"] === "v0.9" ||
    raw["version"] === "v0.9.1" ||
    raw["version"] === "0.9" ||
    raw["version"] === "0.9.1" ||
    (!("type" in raw) && V1_AGENT_KEYS.some((k) => isPlainObject(raw[k])))
  ) {
    if (isPlainObject(raw["createSurface"])) {
      const cs = raw["createSurface"];
      const payload: Record<string, unknown> = {
        surfaceId: cs["surfaceId"],
      };
      if (cs["catalogId"] !== undefined) payload["catalogId"] = cs["catalogId"];
      if (cs["sendDataModel"] !== undefined) {
        payload["sendDataModel"] = cs["sendDataModel"];
      }
      if (cs["components"] !== undefined) {
        payload["components"] = normalizeComponentList(cs["components"]);
      }
      if (cs["dataModel"] !== undefined) payload["dataModel"] = cs["dataModel"];
      if (cs["metadata"] !== undefined) payload["metadata"] = cs["metadata"];
      return {
        message: {
          version: "1.0",
          createSurface: payload as any,
        },
        sourceVersion: "0.9",
      };
    }

    if (isPlainObject(raw["updateComponents"])) {
      const uc = raw["updateComponents"];
      return {
        message: {
          version: "1.0",
          updateComponents: {
            surfaceId: String(uc["surfaceId"] ?? ""),
            components: normalizeComponentList(uc["components"]),
          },
        },
        sourceVersion: "0.9",
      };
    }

    if (isPlainObject(raw["updateDataModel"])) {
      const udm = raw["updateDataModel"];
      const payload: { surfaceId: string; path?: string; value: unknown } = {
        surfaceId: String(udm["surfaceId"] ?? ""),
        value:
          "value" in udm && udm["value"] !== undefined ? udm["value"] : null,
      };
      if (udm["path"] !== undefined) payload.path = String(udm["path"]);
      return {
        message: {
          version: "1.0",
          updateDataModel: payload,
        },
        sourceVersion: "0.9",
      };
    }

    if (isPlainObject(raw["deleteSurface"])) {
      return {
        message: {
          version: "1.0",
          deleteSurface: {
            surfaceId: String(raw["deleteSurface"]["surfaceId"] ?? ""),
          },
        },
        sourceVersion: "0.9",
      };
    }

    if (isPlainObject(raw["callRendererFunction"])) {
      const crf = raw["callRendererFunction"];
      return {
        message: {
          version: "1.0",
          callRendererFunction: {
            ...(crf["surfaceId"] !== undefined
              ? { surfaceId: String(crf["surfaceId"]) }
              : {}),
            functionCallId: String(crf["functionCallId"] ?? ""),
            callFunction: normalizeBindingsInDynamicValue(
              crf["callFunction"],
            ) as A2UIFunctionCall,
          },
        },
        sourceVersion: "0.9",
      };
    }

    if (isPlainObject(raw["agentFunctionResponse"])) {
      return {
        message: {
          version: "1.0",
          agentFunctionResponse: raw["agentFunctionResponse"] as any,
        },
        sourceVersion: "0.9",
      };
    }
  }

  // 3. Legacy ShadowClaw flat envelope: { version?: "v1.0", type: "...", surfaceId, ... }
  const type = raw["type"];
  if (typeof type !== "string") {
    return null;
  }

  switch (type) {
    case "createSurface": {
      const payload: Record<string, unknown> = {
        surfaceId: String(raw["surfaceId"] ?? ""),
      };
      if (raw["catalogId"] !== undefined)
        payload["catalogId"] = raw["catalogId"];
      if (raw["sendDataModel"] !== undefined) {
        payload["sendDataModel"] = raw["sendDataModel"];
      }
      if (raw["components"] !== undefined) {
        payload["components"] = normalizeComponentList(raw["components"]);
      }
      if (raw["dataModel"] !== undefined) {
        payload["dataModel"] = raw["dataModel"];
      }
      if (isPlainObject(raw["surfaceProperties"])) {
        payload["metadata"] = {
          extensions: { surfaceProperties: raw["surfaceProperties"] },
        };
      }
      return {
        message: { version: "1.0", createSurface: payload as any },
        sourceVersion: "legacy",
      };
    }

    case "updateComponents": {
      return {
        message: {
          version: "1.0",
          updateComponents: {
            surfaceId: String(raw["surfaceId"] ?? ""),
            components: normalizeComponentList(raw["components"]),
          },
        },
        sourceVersion: "legacy",
      };
    }

    case "updateDataModel": {
      const payload: { surfaceId: string; path?: string; value: unknown } = {
        surfaceId: String(raw["surfaceId"] ?? ""),
        value:
          "value" in raw && raw["value"] !== undefined ? raw["value"] : null,
      };
      if (raw["path"] !== undefined) payload.path = String(raw["path"]);
      return {
        message: { version: "1.0", updateDataModel: payload },
        sourceVersion: "legacy",
      };
    }

    case "deleteSurface": {
      return {
        message: {
          version: "1.0",
          deleteSurface: { surfaceId: String(raw["surfaceId"] ?? "") },
        },
        sourceVersion: "legacy",
      };
    }

    case "callFunction": {
      return {
        message: {
          version: "1.0",
          callRendererFunction: {
            ...(raw["surfaceId"] !== undefined
              ? { surfaceId: String(raw["surfaceId"]) }
              : {}),
            functionCallId: String(raw["callId"] ?? ""),
            callFunction: normalizeBindingsInDynamicValue(
              raw["call"],
            ) as A2UIFunctionCall,
          },
        },
        sourceVersion: "legacy",
      };
    }

    case "actionResponse": {
      if (typeof raw["responsePath"] === "string") {
        return {
          message: {
            version: "1.0",
            updateDataModel: {
              surfaceId: String(raw["surfaceId"] ?? ""),
              path: raw["responsePath"],
              value: raw["value"] ?? null,
            },
          },
          sourceVersion: "legacy",
        };
      }
      return {
        message: {
          version: "1.0",
          agentFunctionResponse: {
            functionCallId: String(raw["actionId"] ?? ""),
            value: raw["value"],
          },
        },
        sourceVersion: "legacy",
      };
    }

    default:
      return null;
  }
}

export interface DecodedRendererMessage {
  message: A2UIRendererToAgentMessage;
  dataModel?: Record<string, unknown>;
  sourceVersion: A2UISourceVersion;
}

/**
 * Decode a Renderer -> Agent payload (v1.0, v0.9, or legacy `a2ui-action` / `functionResponse`)
 * into a canonical A2UI v1.0 message.
 */
export function decodeRendererToAgentMessage(
  raw: unknown,
): DecodedRendererMessage | null {
  if (!isPlainObject(raw)) {
    return null;
  }

  // 1. Canonical v1.0
  if (raw["version"] === A2UI_PROTOCOL_VERSION) {
    for (const key of V1_RENDERER_KEYS) {
      if (isPlainObject(raw[key])) {
        return {
          message: raw as unknown as A2UIRendererToAgentMessage,
          sourceVersion: "1.0",
        };
      }
    }
  }

  // 2. v0.9 action / error
  if (isPlainObject(raw["action"])) {
    const a = raw["action"];
    return {
      message: {
        version: "1.0",
        action: {
          name: String(a["name"] ?? ""),
          surfaceId: String(a["surfaceId"] ?? ""),
          sourceComponentId: String(a["sourceComponentId"] ?? "unknown"),
          timestamp:
            typeof a["timestamp"] === "string"
              ? a["timestamp"]
              : new Date().toISOString(),
          context: isPlainObject(a["context"]) ? a["context"] : {},
          ...(typeof a["userMessage"] === "string"
            ? { userMessage: a["userMessage"] }
            : {}),
        },
      },
      sourceVersion: "0.9",
    };
  }

  if (isPlainObject(raw["error"])) {
    return {
      message: {
        version: "1.0",
        error: raw["error"] as any,
      },
      sourceVersion: "0.9",
    };
  }

  // 3. Legacy ShadowClaw a2ui-action or functionResponse
  if (raw["type"] === "a2ui-action") {
    const dataModel = isPlainObject(raw["dataModel"])
      ? raw["dataModel"]
      : undefined;
    const context = isPlainObject(raw["context"])
      ? raw["context"]
      : (dataModel ?? {});
    return {
      message: {
        version: "1.0",
        action: {
          name: String(raw["actionId"] ?? raw["name"] ?? ""),
          surfaceId: String(raw["surfaceId"] ?? ""),
          sourceComponentId: String(raw["sourceComponentId"] ?? "legacy"),
          timestamp:
            typeof raw["timestamp"] === "string"
              ? raw["timestamp"]
              : new Date().toISOString(),
          context,
          ...(typeof raw["userMessage"] === "string"
            ? { userMessage: raw["userMessage"] }
            : {}),
        },
      },
      ...(dataModel ? { dataModel } : {}),
      sourceVersion: "legacy",
    };
  }

  if (raw["type"] === "functionResponse") {
    const payload: {
      functionCallId: string;
      value?: unknown;
      error?: { code: string; message: string };
    } = {
      functionCallId: String(raw["callId"] ?? raw["functionCallId"] ?? ""),
    };
    if (typeof raw["error"] === "string" && raw["error"].length > 0) {
      payload.error = { code: "EXECUTION_ERROR", message: raw["error"] };
    } else if (isPlainObject(raw["error"])) {
      payload.error = raw["error"] as { code: string; message: string };
    } else {
      payload.value = raw["value"] ?? null;
    }
    return {
      message: {
        version: "1.0",
        rendererFunctionResponse: payload,
      },
      sourceVersion: "legacy",
    };
  }

  return null;
}

export function encodeAgentToRendererMessage(
  msg: unknown,
): A2UIAgentToRendererMessage {
  const decoded = decodeAgentToRendererMessage(msg);
  if (!decoded) {
    throw new Error("Cannot encode unknown agent-to-renderer A2UI payload.");
  }
  return decoded.message;
}

export function encodeRendererToAgentMessage(
  msg: unknown,
): A2UIRendererToAgentMessage {
  const decoded = decodeRendererToAgentMessage(msg);
  if (!decoded) {
    throw new Error("Cannot encode unknown renderer-to-agent A2UI payload.");
  }
  return decoded.message;
}

export function getAgentMessageSurfaceId(raw: unknown): string | null {
  if (!isPlainObject(raw)) return null;
  for (const key of V1_AGENT_KEYS) {
    if (isPlainObject(raw[key]) && typeof raw[key]["surfaceId"] === "string") {
      return raw[key]["surfaceId"] as string;
    }
  }
  if (typeof raw["surfaceId"] === "string") {
    return raw["surfaceId"];
  }
  return null;
}

export function getRendererMessageSurfaceId(raw: unknown): string | null {
  if (!isPlainObject(raw)) return null;
  for (const key of V1_RENDERER_KEYS) {
    if (isPlainObject(raw[key]) && typeof raw[key]["surfaceId"] === "string") {
      return raw[key]["surfaceId"] as string;
    }
  }
  if (typeof raw["surfaceId"] === "string") {
    return raw["surfaceId"];
  }
  return null;
}

export function getActionName(raw: unknown): string | null {
  if (!isPlainObject(raw)) return null;
  if (
    isPlainObject(raw["action"]) &&
    typeof raw["action"]["name"] === "string"
  ) {
    return raw["action"]["name"] as string;
  }
  if (typeof raw["actionId"] === "string") {
    return raw["actionId"];
  }
  if (typeof raw["name"] === "string") {
    return raw["name"];
  }
  return null;
}

export function getDefaultRendererCapabilities(
  extraCatalogIds: string[] = [],
): A2UIRendererCapabilities {
  const ids = Array.from(
    new Set([
      A2UI_BASIC_CATALOG_ID,
      A2UI_SHADOWCLAW_CATALOG_ID,
      ...extraCatalogIds,
    ]),
  );
  return {
    "1.0": {
      supportedCatalogIds: ids,
    },
  };
}
