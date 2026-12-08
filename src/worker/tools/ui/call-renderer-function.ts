import { ulid } from "../../../utils/ulid.js";
import { post } from "../../utils/post.js";
import {
  getHeadlessA2UISink,
  isHeadlessMode,
} from "../../../config/headless.js";

import {
  A2UI_BASIC_CATALOG_ID,
  A2UI_PROTOCOL_VERSION,
  type A2UIAgentToRendererMessage,
} from "../../../ui/a2ui/types.js";
import { validateAgentToRendererMessage } from "../../../ui/a2ui/utils/validate-a2ui-message.js";

export function executeCallRendererFunction(
  input: Record<string, any>,
  groupId: string,
): string {
  const functionName = input?.functionName;
  if (!functionName || typeof functionName !== "string") {
    return "Error: call_renderer_function requires a functionName string.";
  }

  const functionCallId =
    typeof input.functionCallId === "string" && input.functionCallId
      ? input.functionCallId
      : ulid();
  const catalogId =
    typeof input.catalogId === "string" && input.catalogId
      ? input.catalogId
      : A2UI_BASIC_CATALOG_ID;
  const args =
    input.args && typeof input.args === "object" && !Array.isArray(input.args)
      ? input.args
      : {};

  const envelope: A2UIAgentToRendererMessage = {
    version: A2UI_PROTOCOL_VERSION,
    callRendererFunction: {
      ...(typeof input.surfaceId === "string" && input.surfaceId
        ? { surfaceId: input.surfaceId }
        : {}),
      functionCallId,
      callFunction: {
        "@call": functionName,
        catalogId,
        args,
      },
    },
  };

  const validation = validateAgentToRendererMessage(envelope);
  if (!validation.valid) {
    const details = validation.errors
      .slice(0, 4)
      .map((e) => `${e.path}: ${e.message}`)
      .join("; ");
    return `VALIDATION_FAILED: ${details}`;
  }

  if (isHeadlessMode()) {
    const sink = getHeadlessA2UISink();
    if (!sink) {
      return "Error: A2UI call_renderer_function is unavailable in headless mode without an attached renderer sink (pass --a2ui tty|http|webrtc).";
    }
    Promise.resolve(sink({ groupId, messages: [envelope] })).catch((err) => {
      console.warn("[call_renderer_function] Headless A2UI sink error:", err);
    });
  } else {
    post({
      type: "render-component",
      payload: { groupId, envelope },
    });
  }

  return `A2UI callRendererFunction "${functionName}" dispatched (functionCallId: ${functionCallId}).`;
}
