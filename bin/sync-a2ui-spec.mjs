#!/usr/bin/env node
/**
 * Sync the vendored A2UI v1.0 JSON schemas and Basic catalog from https://a2ui.org.
 */
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const targetDir = path.resolve(__dirname, "../src/ui/a2ui/spec/v1_0");

const FILES = [
  {
    name: "common_types.json",
    url: "https://a2ui.org/specification/v1_0/common_types.json",
  },
  {
    name: "agent_to_renderer.json",
    url: "https://a2ui.org/specification/v1_0/agent_to_renderer.json",
  },
  {
    name: "renderer_to_agent.json",
    url: "https://a2ui.org/specification/v1_0/renderer_to_agent.json",
  },
  {
    name: "agent_to_renderer_list.json",
    url: "https://a2ui.org/specification/v1_0/agent_to_renderer_list.json",
  },
  {
    name: "renderer_to_agent_list.json",
    url: "https://a2ui.org/specification/v1_0/renderer_to_agent_list.json",
  },
  {
    name: "renderer_capabilities.json",
    url: "https://a2ui.org/specification/v1_0/renderer_capabilities.json",
  },
  {
    name: "agent_capabilities.json",
    url: "https://a2ui.org/specification/v1_0/agent_capabilities.json",
  },
  {
    name: "renderer_data_model.json",
    url: "https://a2ui.org/specification/v1_0/renderer_data_model.json",
  },
  {
    name: "catalog_definition.json",
    url: "https://a2ui.org/specification/v1_0/catalog_definition.json",
  },
  {
    name: "basic_catalog.json",
    url: "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json",
  },
];

await fs.mkdir(targetDir, { recursive: true });

for (const file of FILES) {
  const res = await fetch(file.url);
  if (!res.ok) {
    throw new Error(`Failed to fetch ${file.url}: HTTP ${res.status}`);
  }
  const text = await res.text();
  // Verify valid JSON before writing
  JSON.parse(text);
  await fs.writeFile(path.join(targetDir, file.name), text, "utf8");
  console.log(`Synced ${file.name} (${text.length} bytes)`);
}
