import type { ShadowClawDatabase } from "../../../db/types.js";
import { getPeerMediaManager } from "../../../subsystems/channels/peer-media.js";
import {
  buildPeerInviteUrl,
  generateInviteSecret,
} from "../../../utils/peer-invite.js";
import { ulid } from "../../../utils/ulid.js";
import { post } from "../../utils/post.js";

export function executeGetCallStatus(
  _db: ShadowClawDatabase,
  _input: Record<string, any>,
  _groupId: string,
): string {
  const mgr = getPeerMediaManager();
  if (!mgr) {
    return "Call status: idle (no active call).";
  }
  const snap = mgr.getSnapshot();
  if (snap.status === "idle" || snap.status === "ended") {
    return "Call status: idle (no active call).";
  }
  const participants = snap.participants.map((p) => p.alias || p.peerId);
  return JSON.stringify({
    status: snap.status,
    callId: snap.callId,
    scope: snap.scope,
    kind: snap.kind,
    audioMuted: snap.audioMuted,
    videoMuted: snap.videoMuted,
    screenSharing: snap.screenSharing,
    listenOnly: snap.listenOnly,
    agentInCall: snap.agentInCall,
    participants,
  });
}

export function executeProposeCall(
  _db: ShadowClawDatabase,
  input: Record<string, any>,
  groupId: string,
): string {
  const kind =
    input.kind === "video" || input.kind === "screen" ? input.kind : "audio";
  const reason =
    typeof input.reason === "string" && input.reason.trim()
      ? input.reason.trim()
      : `Suggested starting a ${kind} call.`;

  post({
    type: "call-action",
    payload: {
      action: "propose",
      groupId,
      kind,
      reason,
      requiresHumanConsent: true,
    },
  });

  return `Proposed a ${kind} call to the user. Waiting for explicit human consent before any microphone, camera, or screen capture starts.`;
}

export async function executeShareCallInvite(
  _db: ShadowClawDatabase,
  input: Record<string, any>,
  groupId: string,
): Promise<string> {
  const kind =
    input.kind === "video" || input.kind === "screen" ? input.kind : "audio";
  const callId = ulid();
  const baseUrl =
    typeof input.base_url === "string" && input.base_url.trim()
      ? input.base_url.trim()
      : "https://xt-ml.github.io/shadow-claw/";
  const url = await buildPeerInviteUrl(baseUrl, {
    v: 1,
    type: "call",
    id: callId,
    name: `${kind} call`,
    k: generateInviteSecret(),
  });

  post({
    type: "call-action",
    payload: {
      action: "share-invite",
      groupId,
      callId,
      kind,
      url,
      postToChat: Boolean(input.post_to_chat),
    },
  });

  return `Call invite link (${kind}): ${url}`;
}

export function executeEndCall(
  _db: ShadowClawDatabase,
  input: Record<string, any>,
  groupId: string,
): string {
  const reason =
    typeof input.reason === "string" && input.reason.trim()
      ? input.reason.trim()
      : "requested";

  post({
    type: "call-action",
    payload: {
      action: "end",
      groupId,
      reason,
      requireConfirmation: true,
    },
  });

  return "End-call request sent to the UI (confirmation required if human-initiated).";
}
