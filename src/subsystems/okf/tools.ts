import type { ToolDefinition } from "../tools/types.js";

export const okf_list: ToolDefinition = {
  name: "okf_list",
  description:
    "List or search concepts in workspace Open Knowledge Format (OKF) bundles by bundle, type, tag, status, query, or staleness.",
  input_schema: {
    type: "object",
    properties: {
      bundle: {
        type: "string",
        description: "Optional OKF bundle ID to restrict the search to.",
      },
      type: {
        type: "string",
        description: "Optional concept type filter (case-insensitive).",
      },
      tag: {
        type: "string",
        description: "Optional tag filter (case-insensitive).",
      },
      status: {
        type: "string",
        description:
          "Optional lifecycle status filter (e.g. draft, stable, deprecated).",
      },
      query: {
        type: "string",
        description:
          "Optional case-insensitive text query across ID, title, description, tags, and body.",
      },
      stale_only: {
        type: "boolean",
        description:
          "If true, return only concepts whose stale_after timestamp has passed.",
      },
      limit: {
        type: "number",
        description:
          "Maximum number of concepts to return (default 50, max 200).",
      },
    },
  },
};

export const okf_read: ToolDefinition = {
  name: "okf_read",
  description:
    "Read a full OKF knowledge concept (or reserved index.md / log.md) with provenance, trust metadata, staleness warnings, and linked concepts.",
  input_schema: {
    type: "object",
    properties: {
      id: {
        type: "string",
        description:
          "Concept ID (bundle-relative path without .md, optionally prefixed with <bundle>:), or index.md / log.md.",
      },
      bundle: {
        type: "string",
        description: "Optional OKF bundle ID when multiple bundles exist.",
      },
    },
    required: ["id"],
  },
};

export const okf_init: ToolDefinition = {
  name: "okf_init",
  description:
    "Initialize an Open Knowledge Format (OKF v0.3) bundle at .agents/knowledge/ with index.md, log.md, and starter overview.md.",
  input_schema: {
    type: "object",
    properties: {
      title: {
        type: "string",
        description: "Optional bundle title for index.md.",
      },
      description: {
        type: "string",
        description: "Optional bundle description for index.md.",
      },
      force: {
        type: "boolean",
        description: "Overwrite existing starter files if true.",
      },
    },
  },
};

export const okf_add: ToolDefinition = {
  name: "okf_add",
  description:
    "Create a new OKF v0.3 concept under .agents/knowledge/ and automatically update log.md and index.md.",
  input_schema: {
    type: "object",
    properties: {
      id: {
        type: "string",
        description:
          "Bundle-relative concept ID without .md (e.g. metrics/mau).",
      },
      type: {
        type: "string",
        description: "Concept type (defaults to 'concept').",
      },
      title: {
        type: "string",
        description: "Human-readable title.",
      },
      description: {
        type: "string",
        description: "Concise one-sentence summary.",
      },
      tags: {
        type: "array",
        items: { type: "string" },
        description: "Optional categorization tags.",
      },
      status: {
        type: "string",
        description: "Optional lifecycle status (draft, stable, deprecated).",
      },
      resource: {
        type: "string",
        description: "Optional URI of the asset described by this concept.",
      },
      staleAfter: {
        type: "string",
        description: "Optional RFC 3339 timestamp with explicit UTC offset.",
      },
      body: {
        type: "string",
        description: "Markdown body content for the concept.",
      },
      force: {
        type: "boolean",
        description: "Overwrite an existing concept with the same ID if true.",
      },
      updateIndex: {
        type: "boolean",
        description: "Regenerate index.md after adding (default true).",
      },
      updateLog: {
        type: "boolean",
        description: "Append an entry to log.md after adding (default true).",
      },
    },
    required: ["id"],
  },
};

export const okf_validate: ToolDefinition = {
  name: "okf_validate",
  description:
    "Validate the workspace OKF knowledge bundle (frontmatter, timestamps, staleness, relative links, case collisions).",
  input_schema: {
    type: "object",
    properties: {
      strict: {
        type: "boolean",
        description: "Treat warnings (including stale concepts) as failures.",
      },
    },
  },
};

export const okf_index: ToolDefinition = {
  name: "okf_index",
  description:
    "Regenerate .agents/knowledge/index.md grouped alphabetically by concept type.",
  input_schema: {
    type: "object",
    properties: {
      title: {
        type: "string",
        description: "Optional title override for index.md.",
      },
      description: {
        type: "string",
        description: "Optional description override for index.md.",
      },
    },
  },
};

export const okf: ToolDefinition = {
  name: "okf",
  description:
    "Zero-token OKF command dispatcher supporting init, add, list, read, validate, and index via rawInput or structured action.",
  input_schema: {
    type: "object",
    properties: {
      action: {
        type: "string",
        description: "Subcommand: init | add | list | read | validate | index.",
      },
      rawInput: {
        type: "string",
        description: "CLI-like command string passed from /okf slash command.",
      },
    },
  },
};
