import { decodeRendererToAgentMessage } from "../protocol/codec.js";
import type {
  A2UIAction,
  A2UIRendererDataModel,
  ActionMessage,
} from "../types.js";

/**
 * Build the `[A2UI ACTION]` prompt delivered to the surface owner's agent when
 * a user interacts with a surface (clicks a Button, submits a TextField, …).
 *
 * Accepts either a canonical v1.0 `ActionMessage` (with optional
 * `rendererDataModel` metadata) or a legacy `A2UIAction`.
 */
export function formatA2UIActionPrompt(
  actionInput: A2UIAction | ActionMessage,
  actorAlias?: string,
  rendererDataModel?: A2UIRendererDataModel,
): string {
  const decoded = decodeRendererToAgentMessage(actionInput);
  const canonicalAction =
    decoded && "action" in decoded.message ? decoded.message.action : null;

  const surfaceId =
    canonicalAction?.surfaceId ?? (actionInput as A2UIAction).surfaceId;
  const actionId =
    canonicalAction?.name ?? (actionInput as A2UIAction).actionId;
  const sourceComponentId = canonicalAction?.sourceComponentId;
  const userMessage = canonicalAction?.userMessage;
  const context = canonicalAction?.context;

  const surfaceDataModel =
    rendererDataModel?.surfaces?.[surfaceId] ??
    decoded?.dataModel ??
    (actionInput as A2UIAction).dataModel ??
    {};

  const dataModelJson = JSON.stringify(surfaceDataModel, null, 2);
  const contextJson =
    context && Object.keys(context).length > 0
      ? JSON.stringify(context, null, 2)
      : null;
  const actor = actorAlias ? `${actorAlias}` : "The user";

  return (
    `[A2UI ACTION]\n` +
    `surfaceId: "${surfaceId}"\n` +
    `actionId: "${actionId}"\n` +
    (sourceComponentId &&
    sourceComponentId !== "legacy" &&
    sourceComponentId !== "unknown"
      ? `sourceComponentId: "${sourceComponentId}"\n`
      : "") +
    (userMessage ? `userMessage: "${userMessage}"\n` : "") +
    (actorAlias ? `firedBy: "${actorAlias}"\n` : "") +
    (contextJson ? `context:\n${contextJson}\n` : "") +
    `dataModel:\n${dataModelJson}\n\n` +
    `Instructions: ${actor} triggered the "${actionId}" action on ` +
    `surface "${surfaceId}". ` +
    `The dataModel above contains the current form values. ` +
    `Use the appropriate tool(s) to fulfill the action based on the actionId ` +
    `and dataModel values. ` +
    `After you have a result, call render_component with action ` +
    `"updateDataModel" on surfaceId "${surfaceId}" to update the ` +
    `surface (e.g. set path "/result" to the output value). ` +
    `Do NOT respond with plain text only — always update the surface via ` +
    `render_component.`
  );
}
