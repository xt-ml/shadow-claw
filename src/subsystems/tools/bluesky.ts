import type { ToolDefinition } from "./types.js";

export const manage_bluesky: ToolDefinition = {
  name: "manage_bluesky",
  description:
    "Manage Bluesky (AT Protocol) connections and workflows. " +
    "Supports status, list_plugins, list_connections, connect, configure, enable, disable, delete, test, " +
    "create_post, delete_post, publish_document, get_thread, get_feed, get_profile, and list_notifications. " +
    "Public reads (get_thread, get_feed, get_profile) work without authentication.",
  input_schema: {
    type: "object",
    properties: {
      action: {
        type: "string",
        enum: [
          "status",
          "list_plugins",
          "list_connections",
          "connect",
          "configure",
          "enable",
          "disable",
          "delete",
          "test",
          "create_post",
          "delete_post",
          "publish_document",
          "get_thread",
          "get_feed",
          "get_profile",
          "list_notifications",
        ],
        description: "Bluesky action to perform.",
      },
      connection_id: {
        type: "string",
        description:
          "Connection ID or label for configure, enable, disable, delete, test, or authenticated actions. Optional when exactly one enabled atproto connection exists or env vars are set.",
      },
      label: {
        type: "string",
        description: "Human-readable connection label for new connections.",
      },
      enabled: {
        type: "boolean",
        description: "Optional enabled flag for connect/configure.",
      },
      config: {
        type: "object",
        properties: {},
        description:
          "Connection config object (pdsUrl, appViewUrl, handle, did).",
      },
      handle: {
        type: "string",
        description: "Bluesky handle or identifier (e.g. infinitym.ca).",
      },
      identifier: {
        type: "string",
        description: "Alias for handle/identifier.",
      },
      did: {
        type: "string",
        description: "Optional AT Protocol DID (did:plc:... or did:web:...).",
      },
      pds_url: {
        type: "string",
        description:
          "Optional PDS URL override (default: https://bsky.social).",
      },
      app_view_url: {
        type: "string",
        description:
          "Optional AppView URL override (default: https://public.api.bsky.app).",
      },
      app_password: {
        type: "string",
        description:
          "Optional Bluesky app password for connect/configure/test/authenticated actions.",
      },
      password: {
        type: "string",
        description: "Alias for app_password.",
      },
      text: {
        type: "string",
        description: "Post text for create_post.",
      },
      langs: {
        type: "array",
        items: { type: "string" },
        description: "Optional BCP-47 language tags for create_post.",
      },
      reply: {
        type: "object",
        properties: {
          root: {
            type: "object",
            properties: {
              uri: { type: "string" },
              cid: { type: "string" },
            },
            required: ["uri", "cid"],
          },
          parent: {
            type: "object",
            properties: {
              uri: { type: "string" },
              cid: { type: "string" },
            },
            required: ["uri", "cid"],
          },
        },
        description: "Optional reply reference for create_post.",
      },
      uri: {
        type: "string",
        description:
          "AT URI (at://...) or Bluesky web post URL for get_thread or delete_post.",
      },
      actor: {
        type: "string",
        description: "Bluesky handle or DID for get_feed or get_profile.",
      },
      depth: {
        type: "number",
        description: "Optional reply depth for get_thread (default: 4).",
      },
      limit: {
        type: "number",
        description:
          "Optional result limit for get_feed or list_notifications (default: 20).",
      },
      cursor: {
        type: "string",
        description: "Optional pagination cursor.",
      },
      site: {
        type: "string",
        description:
          "Canonical site URL for publish_document (e.g. https://infinitym.ca).",
      },
      path: {
        type: "string",
        description:
          "Document path for publish_document (e.g. /2026/12/05/post/).",
      },
      title: {
        type: "string",
        description: "Document title for publish_document.",
      },
      description: {
        type: "string",
        description:
          "Optional document description/excerpt for publish_document.",
      },
      rkey: {
        type: "string",
        description:
          "Optional record key for delete_post or idempotent publish_document.",
      },
    },
    required: ["action"],
  },
};

export const bluesky_create_post: ToolDefinition = {
  name: "bluesky_create_post",
  description:
    "Create a Bluesky post via the AT Protocol PDS using a configured connection or BLUESKY_HANDLE/BLUESKY_APP_PASSWORD environment variables.",
  input_schema: {
    type: "object",
    properties: {
      text: {
        type: "string",
        description: "Post text content (links are auto-faceted).",
      },
      connection_id: {
        type: "string",
        description: "Optional Bluesky connection ID or label.",
      },
      langs: {
        type: "array",
        items: { type: "string" },
        description: "Optional BCP-47 language tags.",
      },
      reply: {
        type: "object",
        properties: {
          root: {
            type: "object",
            properties: {
              uri: { type: "string" },
              cid: { type: "string" },
            },
            required: ["uri", "cid"],
          },
          parent: {
            type: "object",
            properties: {
              uri: { type: "string" },
              cid: { type: "string" },
            },
            required: ["uri", "cid"],
          },
        },
        description: "Optional reply reference.",
      },
    },
    required: ["text"],
  },
};

export const bluesky_get_thread: ToolDefinition = {
  name: "bluesky_get_thread",
  description:
    "Fetch a public Bluesky post thread and replies from the AT Protocol AppView without requiring authentication.",
  input_schema: {
    type: "object",
    properties: {
      uri: {
        type: "string",
        description:
          "AT URI (at://...) or Bluesky post URL (https://bsky.app/profile/.../post/...).",
      },
      depth: {
        type: "number",
        description: "Optional reply nesting depth (default: 4).",
      },
      app_view_url: {
        type: "string",
        description:
          "Optional AppView URL override (default: https://public.api.bsky.app).",
      },
    },
    required: ["uri"],
  },
};
