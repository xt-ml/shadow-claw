/**
 * ShadowClaw — Lightweight Pure-SVG Swarm Topology Inspector
 *
 * Mobile-first, ARIA-accessible network graph (zero external deps, zero
 * `innerHTML`) showing the local node, direct peers, relay hops, shared folder
 * links, active calls, and DHT/seeder roles.
 */

import ShadowClawElement, { defineElement } from "../../shadow-claw-element.js";
import topologyStyles from "./shadow-claw-swarm-topology.css" with { type: "css" };

const SVG_NS = "http://www.w3.org/2000/svg";

export interface SwarmTopologyNode {
  id: string;
  label: string;
  title?: string;
  role: "self" | "peer" | "relay" | "dht" | "seeder";
  hasFolderSync?: boolean;
  inCall?: boolean;
}

export interface SwarmTopologyEdge {
  from: string;
  to: string;
  kind: "direct" | "relay" | "folder" | "call";
}

export interface SwarmTopologyData {
  nodes: SwarmTopologyNode[];
  edges: SwarmTopologyEdge[];
}

export class ShadowClawSwarmTopology extends ShadowClawElement {
  static styles = topologyStyles;

  private _data: SwarmTopologyData = { nodes: [], edges: [] };

  get data(): SwarmTopologyData {
    return this._data;
  }

  set data(value: SwarmTopologyData) {
    this._data = value ?? { nodes: [], edges: [] };
    this.renderGraph();
  }

  connectedCallback(): void {
    this.renderGraph();
  }

  private renderGraph(): void {
    const root = this.shadowRoot;
    if (!root) {
      return;
    }

    const doc = root.ownerDocument || document;
    root.replaceChildren();

    const section = doc.createElement("section");
    section.className = "topo";
    section.setAttribute("role", "region");
    section.setAttribute("aria-label", "Swarm topology");

    const header = doc.createElement("div");
    header.className = "topo__header";
    const title = doc.createElement("h4");
    title.className = "topo__title";
    title.textContent = "Swarm Topology";
    const count = doc.createElement("span");
    count.className = "topo__empty";
    count.textContent = `${this._data.nodes.length} ${this._data.nodes.length === 1 ? "node" : "nodes"}`;
    header.append(title, count);
    section.appendChild(header);

    const width = 480;
    const height = 220;
    const cx = width / 2;
    const cy = height / 2;
    const radius = 78;

    const svg = doc.createElementNS(SVG_NS, "svg");
    svg.setAttribute("class", "topo__svg");
    svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
    svg.setAttribute("role", "img");
    svg.setAttribute(
      "aria-label",
      `Swarm topology diagram with ${this._data.nodes.length} nodes and ${this._data.edges.length} connections`,
    );

    const positions = new Map<string, { x: number; y: number }>();
    const selfNode =
      this._data.nodes.find((n) => n.role === "self") ?? this._data.nodes[0];
    const others = this._data.nodes.filter((n) => n !== selfNode);

    if (selfNode) {
      positions.set(selfNode.id, { x: cx, y: cy });
    }
    others.forEach((node, idx) => {
      const angle =
        (2 * Math.PI * idx) / Math.max(1, others.length) - Math.PI / 2;
      positions.set(node.id, {
        x: Math.round(cx + Math.cos(angle) * radius * 1.45),
        y: Math.round(cy + Math.sin(angle) * radius),
      });
    });

    for (const edge of this._data.edges) {
      const p1 = positions.get(edge.from);
      const p2 = positions.get(edge.to);
      if (!p1 || !p2) continue;

      const line = doc.createElementNS(SVG_NS, "line");
      line.setAttribute("x1", String(p1.x));
      line.setAttribute("y1", String(p1.y));
      line.setAttribute("x2", String(p2.x));
      line.setAttribute("y2", String(p2.y));
      line.setAttribute(
        "stroke",
        edge.kind === "call"
          ? "#16a34a"
          : edge.kind === "folder"
            ? "#2563eb"
            : edge.kind === "relay"
              ? "#d97706"
              : "#6b7280",
      );
      line.setAttribute("stroke-width", edge.kind === "call" ? "3" : "2");
      if (edge.kind === "relay") {
        line.setAttribute("stroke-dasharray", "5 4");
      }
      svg.appendChild(line);
    }

    for (const node of this._data.nodes) {
      const pos = positions.get(node.id);
      if (!pos) continue;

      const g = doc.createElementNS(SVG_NS, "g");
      const nodeTitle = doc.createElementNS(SVG_NS, "title");
      nodeTitle.textContent =
        node.title ??
        (node.label && node.label !== node.id
          ? `${node.label} (${node.id})`
          : node.id);
      g.appendChild(nodeTitle);
      const circle = doc.createElementNS(SVG_NS, "circle");
      circle.setAttribute("cx", String(pos.x));
      circle.setAttribute("cy", String(pos.y));
      circle.setAttribute("r", node.role === "self" ? "18" : "13");
      circle.setAttribute(
        "fill",
        node.role === "self"
          ? "#2563eb"
          : node.role === "dht"
            ? "#7c3aed"
            : node.role === "seeder"
              ? "#059669"
              : node.role === "relay"
                ? "#d97706"
                : "#374151",
      );
      g.appendChild(circle);

      const text = doc.createElementNS(SVG_NS, "text");
      text.setAttribute("x", String(pos.x));
      text.setAttribute("y", String(pos.y + (node.role === "self" ? 31 : 25)));
      text.setAttribute("text-anchor", "middle");
      text.setAttribute("font-size", "11");
      text.setAttribute("fill", "currentColor");
      const tags: string[] = [];
      if (node.hasFolderSync) tags.push("sync");
      if (node.inCall) tags.push("call");
      text.textContent =
        tags.length > 0 ? `${node.label} (${tags.join(", ")})` : node.label;
      g.appendChild(text);

      svg.appendChild(g);
    }

    section.appendChild(svg);

    const summaryList = doc.createElement("ul");
    summaryList.className = "topo__legend";
    if (this._data.nodes.length === 0) {
      const empty = doc.createElement("p");
      empty.className = "topo__empty";
      empty.textContent = "No connected peers yet.";
      section.appendChild(empty);
    } else {
      for (const [label, desc] of [
        ["Blue", "Self"],
        ["Gray", "Peer"],
        ["Amber dashed", "Relay"],
        ["Purple", "DHT"],
        ["Green", "Seeder / Call"],
      ] as const) {
        const li = doc.createElement("li");
        li.textContent = `${label}: ${desc}`;
        summaryList.appendChild(li);
      }
      section.appendChild(summaryList);
    }

    root.appendChild(section);
  }
}

defineElement("shadow-claw-swarm-topology", ShadowClawSwarmTopology);
