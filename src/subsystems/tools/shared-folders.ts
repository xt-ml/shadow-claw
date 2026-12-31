import type { ToolDefinition } from "./types.js";

export const create_shared_folder: ToolDefinition = {
  name: "create_shared_folder",
  description:
    "Register a workspace directory as a P2P shared synced folder that can be linked in Chat and managed (connected/disconnected) in Files.",
  input_schema: {
    type: "object",
    properties: {
      path: {
        type: "string",
        description: "Relative workspace directory path to share.",
      },
      name: {
        type: "string",
        description: "Human-readable name for the shared folder.",
      },
      scope: {
        type: "string",
        description:
          "Conversation scope (`peer:<id>`, `room:<id>`, or `shared:<id>`). Defaults to the active conversation.",
      },
      mode: {
        type: "string",
        enum: ["read-write", "read-only"],
        description: "Sync access mode (default: read-write).",
      },
      conflict_policy: {
        type: "string",
        enum: ["keep-both", "auto-merge", "lww", "manual"],
        description: "Conflict resolution strategy (default: keep-both).",
      },
      ignore_patterns: {
        type: "array",
        items: { type: "string" },
        description: "Glob patterns to exclude from sync.",
      },
    },
    required: ["path"],
  },
};

export const share_folder_link: ToolDefinition = {
  name: "share_folder_link",
  description:
    "Generate a compact `?join=` link for a shared synced folder and optionally post it into the target peer or room Chat conversation.",
  input_schema: {
    type: "object",
    properties: {
      folder_id: {
        type: "string",
        description: "The shared folder ID.",
      },
      base_url: {
        type: "string",
        description: "Optional base URL (defaults to current app origin/path).",
      },
      post_to_chat: {
        type: "boolean",
        description:
          "If true, posts the share link into the active peer/room chat.",
      },
      include_token: {
        type: "boolean",
        description:
          "If true, requests a one-time mutual-acceptance invite token.",
      },
    },
    required: ["folder_id"],
  },
};

export const connect_shared_folder: ToolDefinition = {
  name: "connect_shared_folder",
  description:
    "Connect (enable syncing for) an existing shared folder by `folder_id` or from a `?join=` invite URL.",
  input_schema: {
    type: "object",
    properties: {
      folder_id: {
        type: "string",
        description: "Existing shared folder ID to connect.",
      },
      invite_url: {
        type: "string",
        description: "Optional `?join=` folder invite URL.",
      },
      local_path: {
        type: "string",
        description:
          "Relative workspace directory path when connecting via invite_url.",
      },
    },
  },
};

export const disconnect_shared_folder: ToolDefinition = {
  name: "disconnect_shared_folder",
  description:
    "Disconnect (pause syncing for) a shared folder while preserving all local files and the last-synced snapshot.",
  input_schema: {
    type: "object",
    properties: {
      folder_id: {
        type: "string",
        description: "Shared folder ID to disconnect.",
      },
    },
    required: ["folder_id"],
  },
};

export const list_shared_folders: ToolDefinition = {
  name: "list_shared_folders",
  description:
    "List all shared synced folders with their connection state, peer count, mode, and conflict summary.",
  input_schema: {
    type: "object",
    properties: {
      scope: {
        type: "string",
        description:
          "Optional conversation scope filter (`peer:...` or `room:...`).",
      },
    },
  },
};

export const sync_shared_folder: ToolDefinition = {
  name: "sync_shared_folder",
  description:
    "Trigger an immediate manifest exchange and delta sync for a connected shared folder.",
  input_schema: {
    type: "object",
    properties: {
      folder_id: {
        type: "string",
        description: "Shared folder ID to sync.",
      },
    },
    required: ["folder_id"],
  },
};

export const resolve_shared_folder_conflict: ToolDefinition = {
  name: "resolve_shared_folder_conflict",
  description:
    "Resolve a sync conflict inside a shared folder using keep-local, keep-remote, or keep-both.",
  input_schema: {
    type: "object",
    properties: {
      folder_id: {
        type: "string",
        description: "Shared folder ID.",
      },
      path: {
        type: "string",
        description: "Relative file path of the conflict.",
      },
      resolution: {
        type: "string",
        enum: ["keep-local", "keep-remote", "keep-both"],
        description: "How to resolve the conflict.",
      },
    },
    required: ["folder_id", "path", "resolution"],
  },
};

export const unshare_shared_folder: ToolDefinition = {
  name: "unshare_shared_folder",
  description:
    "Unshare (stop sharing and remove from Shared Folders) a shared synced folder without deleting local files.",
  input_schema: {
    type: "object",
    properties: {
      folder_id: {
        type: "string",
        description: "Shared folder ID to unshare.",
      },
    },
    required: ["folder_id"],
  },
};
