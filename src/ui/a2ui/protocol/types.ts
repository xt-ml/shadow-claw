/**
 * A2UI v1.0 Canonical Wire & Protocol Types (DOM-free / Node-safe)
 *
 * Strictly conforms to:
 * - https://a2ui.org/specification/v1.0-a2ui/
 * - https://a2ui.org/specification/v1.0/schemas/
 */

export const A2UI_PROTOCOL_VERSION = "1.0" as const;
export const A2UI_MIME_TYPE = "application/a2ui+json" as const;
export const A2UI_A2A_EXTENSION_URI =
  "https://a2ui.org/a2a-extension/a2ui/v1.0" as const;
export const A2UI_BASIC_CATALOG_ID =
  "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json" as const;
export const A2UI_SHADOWCLAW_CATALOG_ID =
  "https://xt-ml.github.io/shadow-claw/a2ui/v1_0/catalog.json" as const;

// ---------------------------------------------------------------------------
// Dynamic bindings, functions & extensions
// ---------------------------------------------------------------------------

/** Canonical v1.0 data binding reference: { "@path": "/json/pointer" } */
export interface A2UIPathBinding {
  "@path": string;
}

/** Canonical v1.0 function invocation: { "@call": "fn", catalogId?, args? } */
export interface A2UIFunctionCall {
  "@call": string;
  catalogId?: string;
  args?: Record<string, unknown>;
}

export type A2UIExtensions = Record<string, unknown>;

export interface A2UIAccessibilityAttributes {
  label?: A2UIDynamicString;
  description?: A2UIDynamicString;
  live?: "off" | "polite" | "assertive";
  hidden?: A2UIDynamicBoolean;
}

export interface A2UIValidationResult {
  valid: boolean;
  code?: string;
  message?: string;
  severity?: "error" | "warning" | "info";
  [key: string]: unknown;
}

export interface A2UICheckRule {
  condition: A2UIDynamicBoolean;
  message?: A2UIDynamicString;
}

export type A2UIDynamicString = string | A2UIPathBinding | A2UIFunctionCall;
export type A2UIDynamicBoolean = boolean | A2UIPathBinding | A2UIFunctionCall;
export type A2UIDynamicNumber = number | A2UIPathBinding | A2UIFunctionCall;
export type A2UIDynamicStringList =
  string[] | A2UIPathBinding | A2UIFunctionCall;

export type A2UIChildList = string[] | { path: string; componentId: string };

export interface A2UIComponentCommon {
  id: string;
  component: string;
  weight?: number;
  "@catalogId"?: string;
  "@accessibility"?: A2UIAccessibilityAttributes;
  "@metadata"?: {
    extensions?: A2UIExtensions;
  };
  "@checks"?: A2UICheckRule[];
  [prop: string]: unknown;
}

export interface A2UIActionDescriptorV1 {
  event?: {
    name: string;
    context?: Record<string, unknown>;
    userMessage?: A2UIDynamicString;
  };
  functionCall?: A2UIFunctionCall;
}

// ---------------------------------------------------------------------------
// Agent -> Renderer Messages (v1.0)
// ---------------------------------------------------------------------------

export interface CreateSurfacePayload {
  surfaceId: string;
  catalogId?: string;
  sendDataModel?: boolean;
  components?: A2UIComponentCommon[];
  dataModel?: Record<string, unknown>;
  metadata?: {
    extensions?: A2UIExtensions;
  };
}

export interface CreateSurfaceMessage {
  version: "1.0";
  createSurface: CreateSurfacePayload;
}

export interface UpdateComponentsMessage {
  version: "1.0";
  updateComponents: {
    surfaceId: string;
    components: A2UIComponentCommon[];
  };
}

export interface UpdateDataModelMessage {
  version: "1.0";
  updateDataModel: {
    surfaceId: string;
    path?: string;
    value: unknown;
  };
}

export interface DeleteSurfaceMessage {
  version: "1.0";
  deleteSurface: {
    surfaceId: string;
  };
}

export interface CallRendererFunctionMessage {
  version: "1.0";
  callRendererFunction: {
    surfaceId?: string;
    functionCallId: string;
    callFunction: A2UIFunctionCall;
  };
}

export interface FunctionRpcError {
  code: string;
  message: string;
}

export interface AgentFunctionResponseMessage {
  version: "1.0";
  agentFunctionResponse: {
    functionCallId: string;
    value?: unknown;
    error?: FunctionRpcError;
  };
}

export type A2UIAgentToRendererMessage =
  | CreateSurfaceMessage
  | UpdateComponentsMessage
  | UpdateDataModelMessage
  | DeleteSurfaceMessage
  | CallRendererFunctionMessage
  | AgentFunctionResponseMessage;

// ---------------------------------------------------------------------------
// Renderer -> Agent Messages (v1.0)
// ---------------------------------------------------------------------------

export interface ActionMessage {
  version: "1.0";
  action: {
    name: string;
    surfaceId: string;
    sourceComponentId: string;
    timestamp: string;
    context: Record<string, unknown>;
    userMessage?: string;
    metadata?: {
      extensions?: A2UIExtensions;
    };
  };
}

export interface CallAgentFunctionMessage {
  version: "1.0";
  callAgentFunction: {
    surfaceId: string;
    functionCallId: string;
    callFunction: A2UIFunctionCall;
  };
}

export interface RendererFunctionResponseMessage {
  version: "1.0";
  rendererFunctionResponse: {
    functionCallId: string;
    value?: unknown;
    error?: FunctionRpcError;
  };
}

export type ErrorMessagePayload =
  | {
      code: "VALIDATION_FAILED" | "UNALLOWED_PARENT" | "UNALLOWED_CHILD";
      surfaceId: string;
      path: string;
      message: string;
    }
  | {
      code: string;
      message: string;
      surfaceId: string;
      functionCallId?: never;
      [key: string]: unknown;
    }
  | {
      code: string;
      message: string;
      functionCallId: string;
      surfaceId?: never;
      [key: string]: unknown;
    };

export interface ErrorMessage {
  version: "1.0";
  error: ErrorMessagePayload;
}

export type A2UIRendererToAgentMessage =
  | ActionMessage
  | CallAgentFunctionMessage
  | RendererFunctionResponseMessage
  | ErrorMessage;

// ---------------------------------------------------------------------------
// Transport Metadata (v1.0)
// ---------------------------------------------------------------------------

export interface A2UIRendererCapabilities {
  "1.0": {
    supportedCatalogIds: string[];
    inlineCatalogs?: unknown[];
  };
}

export interface A2UIAgentCapabilities {
  "1.0": {
    supportedCatalogIds?: string[];
    acceptsInlineCatalogs?: boolean;
  };
}

export interface A2UIRendererDataModel {
  version: "1.0";
  surfaces: Record<string, Record<string, unknown>>;
}

// ---------------------------------------------------------------------------
// DOM-free Scope & Surface State
// ---------------------------------------------------------------------------

export interface A2UIScopeContext {
  arrayPath: string;
  index: number;
  itemValue: unknown;
  parentScope?: A2UIScopeContext;
}

export type A2UISourceVersion = "1.0" | "0.9" | "legacy";
