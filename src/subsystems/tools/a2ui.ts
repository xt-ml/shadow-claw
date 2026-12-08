import type { ToolDefinition } from "./types.js";

import {
  A2UI_AVAILABLE_CATALOGS,
  A2UI_BASIC_CATALOG_ID,
} from "../../ui/a2ui/types.js";

export const availableCatalogs = {
  basic: A2UI_BASIC_CATALOG_ID,
  all: A2UI_AVAILABLE_CATALOGS,
};

export const list_components: ToolDefinition = {
  name: "list_components",
  description:
    "List all available A2UI v1.0 Basic catalog components, functions, and schemas. " +
    "Returns a human-readable reference of component types, their required/optional properties, " +
    "@path / @call data binding syntax, and canonical v1.0 examples. Call this before render_component.",
  input_schema: {
    type: "object",
    properties: {},
    required: [],
  },
};

export const render_component: ToolDefinition = {
  name: "render_component",
  description:
    "Render an interactive A2UI v1.0 UI surface in the conversation or peer window using the Basic catalog. " +
    "Components: Text, Row, Column, Button, TextField, Image, Icon, Video, AudioPlayer, " +
    "List, Card, Tabs, Modal, Divider, CheckBox, ChoicePicker, Slider, DateTimeInput. " +
    "Use list_components first to inspect component schemas and @path/@call syntax. " +
    "Either provide (action + surfaceId) OR a batched `messages` array of canonical A2UI v1.0 envelopes. " +
    "All payloads are schema-validated before delivery; validation errors return VALIDATION_FAILED with exact JSON pointers.",
  input_schema: {
    type: "object",
    properties: {
      action: {
        type: "string",
        enum: [
          "createSurface",
          "updateComponents",
          "updateDataModel",
          "deleteSurface",
        ],
        description:
          "The A2UI operation to perform (when not passing `messages`)",
      },
      surfaceId: {
        type: "string",
        description:
          "Unique identifier for this surface. Use a stable ID so you can update it later.",
      },
      catalogId: {
        type: "string",
        description:
          "Optional default catalog ID for the surface (defaults to Basic catalog).",
      },
      sendDataModel: {
        type: "boolean",
        description:
          "When true, the renderer includes the full surface data model in metadata on every action.",
      },
      components: {
        type: "array",
        description:
          "Flat array of component objects (for createSurface/updateComponents). " +
          "Each object MUST have a UAX #31 'id' field and a 'component' field. " +
          "The root component MUST have id 'root'. Put all properties at the top level.",
        items: {
          type: "object",
          additionalProperties: true,
        },
      },
      dataModel: {
        type: "object",
        description:
          "Initial data model for the surface (used with createSurface). " +
          'Components reference values via { "@path": "/key" }.',
        properties: {},
        additionalProperties: true,
      },
      path: {
        type: "string",
        description:
          "JSON Pointer path to update (used with updateDataModel). " +
          'Examples: "/result", "/user/name". Use "/" to replace the entire data model.',
      },
      value: {
        description:
          "New JSON value to set at `path` (any type: string, number, boolean, object, array, or null to delete). " +
          "Omitting `value` deletes the key via null.",
      },
      metadata: {
        type: "object",
        description:
          "Optional surface-level extensions metadata ({ extensions: { ... } }).",
        properties: {},
        additionalProperties: true,
      },
      surfaceProperties: {
        type: "object",
        description:
          "Optional legacy display properties (mapped into surface metadata.extensions).",
        properties: {},
        additionalProperties: true,
      },
      messages: {
        type: "array",
        description:
          "Optional array of raw canonical A2UI v1.0 agent-to-renderer messages to validate and emit as a batch.",
        items: {
          type: "object",
          additionalProperties: true,
        },
      },
    },
    required: [],
  },
};

export const call_renderer_function: ToolDefinition = {
  name: "call_renderer_function",
  description:
    "Invoke a registered A2UI v1.0 catalog function on the client renderer via `callRendererFunction` " +
    "(only functions with allowedCallers of 'agentOnly' or 'rendererOrAgent').",
  input_schema: {
    type: "object",
    properties: {
      surfaceId: {
        type: "string",
        description:
          "Optional surface ID whose data model provides evaluation context.",
      },
      functionCallId: {
        type: "string",
        description:
          "Optional correlation ID (auto-generated ULID if omitted).",
      },
      functionName: {
        type: "string",
        description: "The catalog function name to execute on the renderer.",
      },
      catalogId: {
        type: "string",
        description: "Catalog ID containing the target function.",
      },
      args: {
        type: "object",
        description: "Arguments object passed to the function.",
        properties: {},
        additionalProperties: true,
      },
    },
    required: ["functionName"],
  },
};
