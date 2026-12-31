import type { Meta, StoryObj } from "@storybook/web-components";
import type { CallSnapshot } from "../../subsystems/channels/peer-media.js";
import { ShadowClawCallStage } from "./shadow-claw-call-stage.js";

const baseSnapshot: CallSnapshot = {
  status: "active",
  callId: "call-story-1",
  scope: "peer:alice",
  kind: "video",
  incomingInvite: null,
  localStream: null,
  screenStream: null,
  audioMuted: false,
  videoMuted: false,
  screenSharing: false,
  remoteAudioMuted: false,
  listenOnly: false,
  agentInCall: false,
  supportsScreenShare: true,
  participants: [
    {
      peerId: "alice",
      alias: "Alice",
      audioMuted: false,
      videoMuted: false,
      screenSharing: false,
      speaking: true,
      audioOnlyFallback: false,
    },
  ],
  lastMessage: "Connected to Alice.",
};

function renderStage(snapshot: CallSnapshot, minimized = false): HTMLElement {
  const container = document.createElement("div");
  container.style.minHeight = "20rem";
  const stage = document.createElement(
    "shadow-claw-call-stage",
  ) as ShadowClawCallStage;
  if (
    typeof customElements !== "undefined" &&
    typeof customElements.upgrade === "function"
  ) {
    customElements.upgrade(stage);
  }
  stage.snapshot = snapshot;
  if (minimized) {
    stage.toggleMinimize();
  }
  container.appendChild(stage);
  return container;
}

const meta: Meta = {
  title: "Components/CallStage",
  component: "shadow-claw-call-stage",
  tags: ["autodocs"],
};

export default meta;
type Story = StoryObj;

export const IncomingCall: Story = {
  render: () =>
    renderStage({
      ...baseSnapshot,
      status: "incoming",
      incomingInvite: {
        callId: "call-story-in",
        scope: "peer:alice",
        kind: "video",
        fromPeerId: "alice",
        callerAlias: "Alice",
      },
      lastMessage: "Incoming video call from Alice",
    }),
};

export const ActiveVoiceCall: Story = {
  render: () =>
    renderStage({
      ...baseSnapshot,
      kind: "audio",
      videoMuted: true,
      participants: [
        {
          ...baseSnapshot.participants[0],
          audioOnlyFallback: true,
        },
      ],
      lastMessage: "Voice call active.",
    }),
};

export const ActiveVideoCall: Story = {
  render: () => renderStage(baseSnapshot),
};

export const MinimizedPiP: Story = {
  render: () => renderStage(baseSnapshot, true),
};

export const AgentInCall: Story = {
  render: () =>
    renderStage({
      ...baseSnapshot,
      agentInCall: true,
      lastMessage: "Agent joined with explicit consent.",
    }),
};
