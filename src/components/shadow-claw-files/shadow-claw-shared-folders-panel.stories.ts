import type { Meta, StoryObj } from "@storybook/web-components";
import type { SharedFolderMeta } from "../../db/shared-folders.js";
import { ShadowClawSharedFoldersPanel } from "./shadow-claw-shared-folders-panel.js";

const baseFolder: SharedFolderMeta = {
  folderId: "fld-story-1",
  name: "Project Specs",
  scope: "peer:alice",
  localPath: "specs",
  connected: true,
  mode: "read-write",
  conflictPolicy: "keep-both",
  ignorePatterns: [".git/**", "*.tmp"],
  peers: [
    {
      peerId: "alice",
      alias: "Alice",
      mode: "read-write",
      lastSeenAt: Date.now(),
    },
  ],
  syncState: "idle",
  totalFiles: 14,
  totalBytes: 48_128,
  conflicts: [],
  createdAt: Date.now() - 60_000,
  updatedAt: Date.now(),
};

function renderPanel(folder: SharedFolderMeta): HTMLElement {
  const container = document.createElement("div");
  container.style.maxWidth = "40rem";
  const panel = document.createElement(
    "shadow-claw-shared-folders-panel",
  ) as ShadowClawSharedFoldersPanel;
  if (
    typeof customElements !== "undefined" &&
    typeof customElements.upgrade === "function"
  ) {
    customElements.upgrade(panel);
  }
  panel.folders = [folder];
  container.appendChild(panel);
  return container;
}

const meta: Meta = {
  title: "Files/SharedFoldersPanel",
  component: "shadow-claw-shared-folders-panel",
  tags: ["autodocs"],
};

export default meta;
type Story = StoryObj;

export const Default: Story = {
  render: () => renderPanel({ ...baseFolder, syncState: "idle" }),
};

export const Syncing: Story = {
  render: () => renderPanel({ ...baseFolder, syncState: "syncing" }),
};

export const Disconnected: Story = {
  render: () =>
    renderPanel({
      ...baseFolder,
      connected: false,
      syncState: "disconnected",
    }),
};

export const Conflict: Story = {
  render: () =>
    renderPanel({
      ...baseFolder,
      syncState: "conflict",
      conflicts: [
        {
          path: "architecture/sync.md",
          localSha256: "111aaa",
          remoteSha256: "222bbb",
          remotePeerId: "alice",
          detectedAt: Date.now(),
        },
      ],
    }),
};

export const ReadOnly: Story = {
  render: () =>
    renderPanel({
      ...baseFolder,
      name: "Published Docs",
      mode: "read-only",
      syncState: "idle",
    }),
};
