import type { ToolDefinition } from "./types.js";

export const get_call_status: ToolDefinition = {
  name: "get_call_status",
  description:
    "Read-only status check for the current voice, video, or screenshare call (active call ID, participants, mute/screen state).",
  input_schema: {
    type: "object",
    properties: {},
  },
};

export const propose_call: ToolDefinition = {
  name: "propose_call",
  description:
    "Propose a voice, video, or screenshare call to the user (never silently opens microphone, camera, or screen capture).",
  input_schema: {
    type: "object",
    properties: {
      kind: {
        type: "string",
        enum: ["audio", "video", "screen"],
        description: "Requested call type (audio, video, or screen).",
      },
      reason: {
        type: "string",
        description: "Short message explaining why a call is suggested.",
      },
    },
    required: ["kind"],
  },
};

export const share_call_invite: ToolDefinition = {
  name: "share_call_invite",
  description:
    "Generate a compact `?join=` call invite link with a 256-bit secret and optionally post it to the target peer or room Chat conversation.",
  input_schema: {
    type: "object",
    properties: {
      kind: {
        type: "string",
        enum: ["audio", "video", "screen"],
        description: "Call type advertised in the invite link.",
      },
      base_url: {
        type: "string",
        description: "Optional base URL (defaults to public ShadowClaw URL).",
      },
      post_to_chat: {
        type: "boolean",
        description: "If true, posts the invite link into the active chat.",
      },
    },
  },
};

export const end_call: ToolDefinition = {
  name: "end_call",
  description:
    "Request to hang up the active call (requires confirmation when human-initiated).",
  input_schema: {
    type: "object",
    properties: {
      reason: {
        type: "string",
        description: "Optional reason for ending the call.",
      },
    },
  },
};
