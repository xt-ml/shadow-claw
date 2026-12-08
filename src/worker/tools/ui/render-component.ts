import { post } from "../../utils/post.js";
import {
  getHeadlessA2UISink,
  isHeadlessMode,
} from "../../../config/headless.js";

import { normalizeBindingsInComponents } from "../../../ui/a2ui/protocol/binding-normalizer.js";
import { decodeAgentToRendererMessage } from "../../../ui/a2ui/protocol/codec.js";
import {
  A2UI_BASIC_CATALOG_ID,
  A2UI_PROTOCOL_VERSION,
  type A2UIAgentToRendererMessage,
  type A2UIComponentCommon,
} from "../../../ui/a2ui/types.js";
import { validateAgentToRendererMessage } from "../../../ui/a2ui/utils/validate-a2ui-message.js";

function normaliseComponents(raw: unknown): Array<Record<string, unknown>> {
  let list: Array<Record<string, unknown>> = [];
  if (Array.isArray(raw)) {
    list = raw.filter(
      (item): item is Record<string, unknown> =>
        Boolean(item) && typeof item === "object" && !Array.isArray(item),
    );
  } else if (raw && typeof raw === "object") {
    list = Object.entries(raw as Record<string, Record<string, unknown>>)
      .filter(([, spec]) => Boolean(spec) && typeof spec === "object")
      .map(([id, spec]) => ({ id, ...spec }));
  }
  return normalizeBindingsInComponents(list);
}

function formatValidationFailure(
  errors: Array<{ path: string; message: string }>,
): string {
  const details = errors
    .slice(0, 5)
    .map((e) => `${e.path}: ${e.message}`)
    .join("; ");
  return `VALIDATION_FAILED: A2UI v1.0 schema check failed (${details}). Fix the payload and call render_component again.`;
}

function buildMessageFromInput(input: Record<string, any>): {
  messages?: A2UIAgentToRendererMessage[];
  error?: string;
} {
  // Mode 1: Raw batched v1.0 messages array
  if (Array.isArray(input.messages)) {
    if (input.messages.length === 0) {
      return { error: "Error: messages array cannot be empty." };
    }
    const messages: A2UIAgentToRendererMessage[] = [];
    for (const raw of input.messages) {
      const decoded = decodeAgentToRendererMessage(raw);
      if (!decoded) {
        return {
          error:
            "VALIDATION_FAILED: Each item in messages must be a valid A2UI v1.0 message.",
        };
      }
      const validation = validateAgentToRendererMessage(decoded.message);
      if (!validation.valid) {
        return { error: formatValidationFailure(validation.errors) };
      }
      messages.push(decoded.message);
    }
    return { messages };
  }

  // Mode 2: action + surfaceId parameters
  const { action, surfaceId } = input;
  if (!surfaceId || typeof surfaceId !== "string") {
    return { error: "Error: render_component requires a surfaceId string." };
  }

  switch (action) {
    case "createSurface": {
      const components =
        input.components !== undefined
          ? normaliseComponents(input.components)
          : undefined;

      if (components !== undefined) {
        if (
          typeof input.components !== "object" ||
          input.components === null ||
          !components.some((c) => c["id"] === "root")
        ) {
          return {
            error:
              'Error: createSurface requires a component with id "root". ' +
              'One component in the array must have {"id":"root"} to serve as the tree root.',
          };
        }
      }

      const metadata =
        input.metadata && typeof input.metadata === "object"
          ? input.metadata
          : input.surfaceProperties &&
              typeof input.surfaceProperties === "object"
            ? { extensions: { surfaceProperties: input.surfaceProperties } }
            : undefined;

      const msg: A2UIAgentToRendererMessage = {
        version: A2UI_PROTOCOL_VERSION,
        createSurface: {
          surfaceId,
          catalogId:
            typeof input.catalogId === "string" && input.catalogId
              ? input.catalogId
              : A2UI_BASIC_CATALOG_ID,
          ...(input.sendDataModel !== undefined
            ? { sendDataModel: Boolean(input.sendDataModel) }
            : {}),
          ...(components !== undefined
            ? { components: components as A2UIComponentCommon[] }
            : {}),
          ...(input.dataModel !== undefined
            ? { dataModel: input.dataModel }
            : {}),
          ...(metadata ? { metadata } : {}),
        },
      };

      const validation = validateAgentToRendererMessage(msg);
      if (!validation.valid) {
        return { error: formatValidationFailure(validation.errors) };
      }
      return { messages: [msg] };
    }

    case "updateComponents": {
      if (!input.components) {
        return {
          error:
            "Error: updateComponents requires a components array (or legacy map).",
        };
      }
      const components = normaliseComponents(input.components);
      const msg: A2UIAgentToRendererMessage = {
        version: A2UI_PROTOCOL_VERSION,
        updateComponents: {
          surfaceId,
          components: components as A2UIComponentCommon[],
        },
      };
      const validation = validateAgentToRendererMessage(msg);
      if (!validation.valid) {
        return { error: formatValidationFailure(validation.errors) };
      }
      return { messages: [msg] };
    }

    case "updateDataModel": {
      if (input.patches && typeof input.patches === "object") {
        const entries = Object.entries(
          input.patches as Record<string, unknown>,
        );
        if (entries.length === 0) {
          return { error: "Error: updateDataModel patches object is empty." };
        }
        const messages: A2UIAgentToRendererMessage[] = entries.map(
          ([p, v]) => ({
            version: A2UI_PROTOCOL_VERSION,
            updateDataModel: {
              surfaceId,
              path: p,
              value: v === undefined ? null : v,
            },
          }),
        );
        for (const msg of messages) {
          const validation = validateAgentToRendererMessage(msg);
          if (!validation.valid) {
            return { error: formatValidationFailure(validation.errors) };
          }
        }
        return { messages };
      }

      const msg: A2UIAgentToRendererMessage = {
        version: A2UI_PROTOCOL_VERSION,
        updateDataModel: {
          surfaceId,
          ...(input.path !== undefined ? { path: input.path } : {}),
          value: input.value === undefined ? null : input.value,
        },
      };
      const validation = validateAgentToRendererMessage(msg);
      if (!validation.valid) {
        return { error: formatValidationFailure(validation.errors) };
      }
      return { messages: [msg] };
    }

    case "deleteSurface": {
      const msg: A2UIAgentToRendererMessage = {
        version: A2UI_PROTOCOL_VERSION,
        deleteSurface: { surfaceId },
      };
      const validation = validateAgentToRendererMessage(msg);
      if (!validation.valid) {
        return { error: formatValidationFailure(validation.errors) };
      }
      return { messages: [msg] };
    }

    default:
      return {
        error: `Error: Unknown render_component action "${action}". Valid: createSurface, updateComponents, updateDataModel, deleteSurface.`,
      };
  }
}

export function executeRenderComponent(
  input: Record<string, any>,
  groupId: string,
): string {
  const { messages, error } = buildMessageFromInput(input);
  if (error || !messages) {
    return error ?? "Error: Failed to build A2UI message.";
  }

  if (isHeadlessMode()) {
    const sink = getHeadlessA2UISink();
    if (!sink) {
      return "Error: A2UI rendering is unavailable in headless mode without an attached renderer sink (pass --a2ui tty|http|webrtc).";
    }
    Promise.resolve(sink({ groupId, messages })).catch((err) => {
      console.warn("[render_component] Headless A2UI sink error:", err);
    });
  } else {
    for (const envelope of messages) {
      post({
        payload: { groupId, envelope },
        type: "render-component",
      });
    }
  }

  if (Array.isArray(input.messages)) {
    return `A2UI batch rendered (${messages.length} message(s)).`;
  }
  return `A2UI surface "${input.surfaceId}" rendered (action: ${input.action}).`;
}
