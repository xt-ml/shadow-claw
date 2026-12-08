/**
 * A2A AgentCard builder for HTTP JSON-RPC 2.0 Binding.
 *
 * References:
 * - A2A v1.0 Spec §4.4 (Agent Discovery)
 * - ADR: docs/decisions/server-a2a-http-binding.md
 */

import type {
  AgentCard,
  AgentInterface,
  AgentCapabilities,
} from "../../subsystems/channels/peer-protocol.js";

import { A2A_PROTOCOL_VERSION } from "../../subsystems/channels/peer-protocol.js";
import {
  A2UI_A2A_EXTENSION_URI,
  A2UI_BASIC_CATALOG_ID,
  A2UI_MIME_TYPE,
  A2UI_SHADOWCLAW_CATALOG_ID,
} from "../../ui/a2ui/types.js";

import {
  A2A_HTTP_PROTOCOL_BINDING,
  type HttpAgentCardOptions,
} from "./types.js";

export { A2A_HTTP_PROTOCOL_BINDING };

/**
 * Construct an A2A v1.0 AgentCard for the server's HTTP JSON-RPC interface.
 */
export function buildHttpAgentCard(options: HttpAgentCardOptions): AgentCard {
  const cleanBaseUrl = options.baseUrl.replace(/\/+$/, "");

  const iface: AgentInterface = {
    url: `${cleanBaseUrl}/a2a`,
    protocolBinding: A2A_HTTP_PROTOCOL_BINDING,
    protocolVersion: A2A_PROTOCOL_VERSION,
  };

  const a2uiEnabled = options.enableA2UI !== false;
  const capabilities: AgentCapabilities = {
    streaming: options.streaming ?? true,
    pushNotifications: options.pushNotifications ?? false,
    ...(a2uiEnabled
      ? {
          extensions: [
            {
              uri: A2UI_A2A_EXTENSION_URI,
              description:
                "Ability to render and produce A2UI v1.0 declarative surfaces",
              required: false,
              params: {
                supportedCatalogIds: options.supportedCatalogIds ?? [
                  A2UI_BASIC_CATALOG_ID,
                  A2UI_SHADOWCLAW_CATALOG_ID,
                ],
                acceptsInlineCatalogs: options.acceptsInlineCatalogs ?? false,
              },
            },
          ],
        }
      : {}),
  };

  const modes = a2uiEnabled
    ? ["text/plain", "application/json", A2UI_MIME_TYPE]
    : ["text/plain", "application/json"];

  return {
    name: options.name,
    description: options.description ?? `AI assistant agent (${options.name})`,
    version: options.version ?? "1.0.0",
    supportedInterfaces: [iface],
    capabilities,
    defaultInputModes: [...modes],
    defaultOutputModes: [...modes],
    skills: options.skills ?? [],
    iconUrl: options.iconUrl,
    documentationUrl: options.documentationUrl,
  };
}
