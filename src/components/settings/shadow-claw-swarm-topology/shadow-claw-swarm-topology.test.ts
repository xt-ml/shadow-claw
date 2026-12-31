import { ShadowClawSwarmTopology } from "./shadow-claw-swarm-topology.js";

describe("<shadow-claw-swarm-topology>", () => {
  it("renders accessible empty state when no nodes are supplied", () => {
    const el = new ShadowClawSwarmTopology();
    document.body.appendChild(el);
    el.data = { nodes: [], edges: [] };

    const svg = el.shadowRoot?.querySelector('svg[role="img"]');
    expect(svg).not.toBeNull();
    expect(el.shadowRoot?.textContent).toContain("No connected peers yet.");
    el.remove();
  });

  it("renders nodes, edges, roles, and legend summary using pure SVG", () => {
    const el = new ShadowClawSwarmTopology();
    document.body.appendChild(el);
    el.data = {
      nodes: [
        { id: "me", label: "Local", role: "self" },
        {
          id: "p1",
          label: "Alice",
          role: "peer",
          hasFolderSync: true,
          inCall: true,
        },
        { id: "dht1", label: "Local Server", role: "dht" },
      ],
      edges: [
        { from: "me", to: "p1", kind: "call" },
        { from: "me", to: "dht1", kind: "relay" },
      ],
    };

    const circles = el.shadowRoot?.querySelectorAll("svg circle") ?? [];
    const lines = el.shadowRoot?.querySelectorAll("svg line") ?? [];
    expect(circles).toHaveLength(3);
    expect(lines).toHaveLength(2);
    expect(el.shadowRoot?.textContent).toContain("Alice (sync, call)");
    expect(el.shadowRoot?.textContent).toContain("Local Server");
    expect(el.shadowRoot?.textContent).toContain("3 nodes");
    el.remove();
  });

  it("renders SVG <title> tooltips using explicit title or fallback label/id", () => {
    const el = new ShadowClawSwarmTopology();
    document.body.appendChild(el);
    el.data = {
      nodes: [
        { id: "me-peer-id", label: "You", role: "self" },
        {
          id: "01mb5hc3vheg7skkana0vt2j7k",
          label: "clawpadpwa",
          title: "clawpadpwa (01mb5hc3vheg7skkana0vt2j7k)",
          role: "peer",
        },
        {
          id: "01mb5gx69ch85j9bcyf8z5fcy7",
          label: "01mb5gx69c",
          role: "peer",
        },
      ],
      edges: [],
    };

    const titles = Array.from(
      el.shadowRoot?.querySelectorAll("svg g title") ?? [],
    ).map((t) => t.textContent);
    expect(titles).toEqual([
      "You (me-peer-id)",
      "clawpadpwa (01mb5hc3vheg7skkana0vt2j7k)",
      "01mb5gx69c (01mb5gx69ch85j9bcyf8z5fcy7)",
    ]);
    el.remove();
  });
});
