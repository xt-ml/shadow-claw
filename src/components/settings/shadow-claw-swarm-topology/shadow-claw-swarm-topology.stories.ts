import type { Meta, StoryObj } from "@storybook/web-components";
import { ShadowClawSwarmTopology } from "./shadow-claw-swarm-topology.js";

const meta: Meta = {
  title: "Settings/SwarmTopology",
  component: "shadow-claw-swarm-topology",
  tags: ["autodocs"],
};

export default meta;
type Story = StoryObj;

export const Default: Story = {
  render: () => {
    const el = document.createElement(
      "shadow-claw-swarm-topology",
    ) as ShadowClawSwarmTopology;
    if (
      typeof customElements !== "undefined" &&
      typeof customElements.upgrade === "function"
    ) {
      customElements.upgrade(el);
    }
    el.data = {
      nodes: [
        { id: "me", label: "Browser", role: "self" },
        {
          id: "alice",
          label: "Alice",
          role: "peer",
          hasFolderSync: true,
          inCall: true,
        },
        { id: "local", label: "Local Server", role: "dht" },
        { id: "seed", label: "Pkg Seeder", role: "seeder" },
        { id: "relay", label: "Relay B", role: "relay" },
      ],
      edges: [
        { from: "me", to: "alice", kind: "call" },
        { from: "me", to: "local", kind: "folder" },
        { from: "me", to: "relay", kind: "relay" },
        { from: "relay", to: "seed", kind: "direct" },
      ],
    };
    return el;
  },
};
