/**
 * ShadowClaw — Shared Synced Folders Management Panel
 *
 * Displays registered shared synced folders inside `<shadow-claw-files>` with
 * connect/disconnect toggles (`aria-pressed`), manual sync, share link trigger,
 * live `role="status"` announcements, and an accessible Peers & Conflicts
 * `<dialog>` with focus restoration on close/Escape.
 *
 * Uses pure DOM creation (`createElement`/`textContent`) — zero `innerHTML`.
 */

import type {
  SharedFolderConflict,
  SharedFolderConflictPolicy,
  SharedFolderMeta,
} from "../../db/shared-folders.js";
import type { ConflictDiffSnapshot } from "../../subsystems/channels/folder-sync.js";
import { formatBytesCompact } from "../shadow-claw-chat/utils/shared-folder-card.js";
import ShadowClawElement, { defineElement } from "../shadow-claw-element.js";
import styles from "./shadow-claw-shared-folders-panel.css" with { type: "css" };

const POLICY_OPTIONS: ReadonlyArray<{
  value: SharedFolderConflictPolicy;
  label: string;
  hint: string;
}> = [
  {
    value: "keep-both",
    label: "Keep Both (save conflict copy)",
    hint: "Saves both versions side-by-side so you can inspect the diff and choose.",
  },
  {
    value: "auto-merge",
    label: "Auto-Merge Text (fallback to Keep Both)",
    hint: "Automatically merges non-overlapping text edits; falls back to Keep Both on same-line or binary conflicts.",
  },
  {
    value: "lww",
    label: "Last-Write-Wins (automatic)",
    hint: "Automatically keeps the newest edit without prompting (may overwrite older offline edits).",
  },
  {
    value: "manual",
    label: "Manual (ask without copying)",
    hint: "Flags conflicts without creating a .conflict copy.",
  },
];

const STATUS_LABELS: Record<SharedFolderMeta["syncState"], string> = {
  idle: "Idle",
  syncing: "Syncing",
  disconnected: "Disconnected",
  conflict: "Conflict",
  error: "Error",
};

export class ShadowClawSharedFoldersPanel extends ShadowClawElement {
  static styles = styles;

  private _folders: SharedFolderMeta[] = [];
  private _activeDialogFolderId: string | null = null;
  private _dialogTriggerEl: HTMLElement | null = null;
  private _liveMessage = "";
  private _conflictDiffs: Record<string, ConflictDiffSnapshot> = {};

  get folders(): SharedFolderMeta[] {
    return this._folders;
  }

  set folders(value: SharedFolderMeta[]) {
    this._folders = Array.isArray(value) ? value : [];
    this.renderPanel();
  }

  get conflictDiffs(): Record<string, ConflictDiffSnapshot> {
    return this._conflictDiffs;
  }

  set conflictDiffs(value: Record<string, ConflictDiffSnapshot>) {
    this._conflictDiffs =
      value && typeof value === "object" ? { ...value } : {};
    this._updateVisibleConflictDiffs();
  }

  private _updateVisibleConflictDiffs(): void {
    const root = this.shadowRoot;
    if (!root || !this._activeDialogFolderId) {
      return;
    }
    const folder = this._folders.find(
      (f) => f.folderId === this._activeDialogFolderId,
    );
    if (!folder) {
      return;
    }
    const doc = root.ownerDocument || document;
    for (const conflict of folder.conflicts) {
      const key = `${folder.folderId}:${conflict.path}`;
      const hosts = root.querySelectorAll(".sf-panel__diff-host");
      for (const host of hosts) {
        if ((host as HTMLElement).dataset.conflictKey === key) {
          this._renderConflictDiff(
            doc,
            host as HTMLElement,
            conflict,
            this._conflictDiffs[key],
          );
        }
      }
    }
  }

  private _renderConflictDiff(
    doc: Document,
    host: HTMLElement,
    conflict: SharedFolderConflict,
    snapshot?: ConflictDiffSnapshot,
  ): void {
    host.replaceChildren();

    const shortSha = (sha?: string) => (sha ? sha.slice(0, 8) : "unknown");

    if (!snapshot) {
      const loading = doc.createElement("p");
      loading.className = "sf-panel__diff-note";
      loading.textContent = "Loading diff…";
      host.appendChild(loading);
      return;
    }

    if (snapshot.status === "binary") {
      const summary = doc.createElement("p");
      summary.className = "sf-panel__diff-summary";
      const localSize =
        formatBytesCompact(snapshot.localBytes) || "unknown size";
      const remoteSize =
        formatBytesCompact(snapshot.remoteBytes) || "unknown size";
      summary.textContent = `Binary or large file — Local (${localSize}, ${shortSha(snapshot.localSha256)}) vs Remote (${remoteSize}, ${shortSha(snapshot.remoteSha256)})`;
      host.appendChild(summary);
      return;
    }

    if (snapshot.status === "unavailable" || !snapshot.diff) {
      const summary = doc.createElement("p");
      summary.className = "sf-panel__diff-summary";
      summary.textContent = `Remote copy unavailable locally (Local ${shortSha(snapshot.localSha256)} vs Remote ${shortSha(snapshot.remoteSha256)})`;
      host.appendChild(summary);
      return;
    }

    const summary = doc.createElement("p");
    summary.className = "sf-panel__diff-summary";
    const sizeParts: string[] = [];
    const lSize = formatBytesCompact(snapshot.localBytes);
    const rSize = formatBytesCompact(snapshot.remoteBytes);
    if (lSize || rSize) {
      sizeParts.push(` · ${lSize || "?"} → ${rSize || "?"}`);
    }
    summary.textContent = `Local (-${snapshot.diff.removed}) vs Remote (+${snapshot.diff.added})${sizeParts.join("")}`;
    host.appendChild(summary);

    const diffBox = doc.createElement("div");
    diffBox.className = "sf-panel__diff";
    diffBox.setAttribute("role", "region");
    diffBox.setAttribute("aria-label", `Diff for ${conflict.path}`);
    diffBox.tabIndex = 0;

    if (snapshot.diff.lines.length === 0) {
      const same = doc.createElement("p");
      same.className = "sf-panel__diff-note";
      same.textContent = "Files have identical normalized text content.";
      diffBox.appendChild(same);
    } else {
      for (const line of snapshot.diff.lines) {
        const row = doc.createElement("div");
        row.className = `sf-panel__diff-line sf-panel__diff-line--${line.type}`;

        const prefix = doc.createElement("span");
        prefix.className = "sf-panel__diff-prefix";
        prefix.setAttribute("aria-hidden", "true");
        prefix.textContent =
          line.type === "removed" ? "-" : line.type === "added" ? "+" : " ";

        const text = doc.createElement("span");
        text.className = "sf-panel__diff-text";
        text.textContent = line.text;

        row.append(prefix, text);
        diffBox.appendChild(row);
      }
    }

    host.appendChild(diffBox);

    if (snapshot.diff.truncated) {
      const note = doc.createElement("p");
      note.className = "sf-panel__diff-note";
      note.textContent = "Diff truncated.";
      host.appendChild(note);
    }
  }

  connectedCallback(): void {
    this.renderPanel();
  }

  announce(message: string): void {
    this._liveMessage = message;
    const live = this.shadowRoot?.querySelector('[role="status"]');
    if (live) {
      live.textContent = message;
    }
  }

  private closeDialog(): void {
    const dialog = this.shadowRoot?.querySelector(
      "dialog.sf-panel__dialog",
    ) as HTMLDialogElement | null;
    if (dialog) {
      if (typeof dialog.close === "function" && dialog.open) {
        dialog.close();
      } else {
        dialog.removeAttribute("open");
      }
    }
    this._activeDialogFolderId = null;
    const restoreTarget = this._dialogTriggerEl;
    this._dialogTriggerEl = null;
    if (restoreTarget && typeof restoreTarget.focus === "function") {
      restoreTarget.focus();
    }
  }

  private openPeersDialog(
    folder: SharedFolderMeta,
    trigger: HTMLElement,
  ): void {
    this._activeDialogFolderId = folder.folderId;
    this._dialogTriggerEl = trigger;
    this.renderPanel();
    const dialog = this.shadowRoot?.querySelector(
      "dialog.sf-panel__dialog",
    ) as HTMLDialogElement | null;
    if (!dialog) {
      return;
    }
    if (typeof dialog.showModal === "function") {
      try {
        dialog.showModal();
      } catch {
        dialog.setAttribute("open", "");
      }
    } else {
      dialog.setAttribute("open", "");
    }
    const closeBtn = dialog.querySelector(
      'button[data-action="close-dialog"]',
    ) as HTMLButtonElement | null;
    closeBtn?.focus?.();
    if (folder.conflicts.length > 0) {
      this.emit("shared-folder-load-conflict-diffs", {
        folderId: folder.folderId,
      });
    }
  }

  private emit(name: string, detail: Record<string, unknown>): void {
    this.dispatchEvent(
      new CustomEvent(name, {
        detail,
        bubbles: true,
        composed: true,
      }),
    );
  }

  private renderPanel(): void {
    const root = this.shadowRoot;
    if (!root) {
      return;
    }

    const prevDialog = root.querySelector(
      "dialog.sf-panel__dialog",
    ) as HTMLDialogElement | null;
    const wasModalOpen = Boolean(
      prevDialog?.open || prevDialog?.hasAttribute("open"),
    );
    let nextDialog: HTMLDialogElement | null = null;

    const doc = root.ownerDocument || document;
    root.replaceChildren();

    const section = doc.createElement("section");
    section.className = "sf-panel";
    section.setAttribute("role", "region");
    section.setAttribute("aria-label", "Shared folders");

    if (this._folders.length === 0) {
      section.setAttribute("hidden", "");
      root.appendChild(section);
      return;
    }

    const header = doc.createElement("div");
    header.className = "sf-panel__header";

    const heading = doc.createElement("h2");
    heading.className = "sf-panel__title";
    heading.textContent = "Shared Folders";

    const live = doc.createElement("span");
    live.className = "sf-panel__live";
    live.setAttribute("role", "status");
    live.setAttribute("aria-live", "polite");
    live.textContent = this._liveMessage;

    header.append(heading, live);
    section.appendChild(header);

    const list = doc.createElement("ul");
    list.className = "sf-panel__list";

    for (const folder of this._folders) {
      const li = doc.createElement("li");
      li.className = "sf-panel__item";
      li.dataset.folderId = folder.folderId;

      const top = doc.createElement("div");
      top.className = "sf-panel__item-top";

      const openBtn = doc.createElement("button");
      openBtn.type = "button";
      openBtn.className = "sf-panel__name";
      openBtn.dataset.action = "open";
      openBtn.textContent = folder.name;
      openBtn.setAttribute("aria-label", `Open shared folder ${folder.name}`);
      openBtn.addEventListener("click", () => {
        this.emit("shared-folder-open", {
          folderId: folder.folderId,
          localPath: folder.localPath,
        });
      });

      const badges = doc.createElement("div");
      badges.className = "sf-panel__badges";

      const stateBadge = doc.createElement("span");
      stateBadge.className = `sf-panel__badge sf-panel__badge--${folder.syncState}`;
      stateBadge.textContent =
        STATUS_LABELS[folder.syncState] ?? folder.syncState;
      badges.appendChild(stateBadge);

      const modeBadge = doc.createElement("span");
      modeBadge.className = "sf-panel__badge";
      modeBadge.textContent =
        folder.mode === "read-only" ? "Read-only" : "Read-write";
      badges.appendChild(modeBadge);

      const peerCount = folder.peers.length;
      const peerBadge = doc.createElement("span");
      peerBadge.className = "sf-panel__badge";
      peerBadge.textContent = `${peerCount} ${peerCount === 1 ? "peer" : "peers"}`;
      badges.appendChild(peerBadge);

      top.append(openBtn, badges);
      li.appendChild(top);

      const metaParts = [folder.localPath];
      if (typeof folder.totalFiles === "number") {
        metaParts.push(
          `${folder.totalFiles} ${folder.totalFiles === 1 ? "file" : "files"}`,
        );
      }
      const sizeStr = formatBytesCompact(folder.totalBytes);
      if (sizeStr) {
        metaParts.push(sizeStr);
      }
      if (folder.lastError) {
        metaParts.push(folder.lastError);
      }
      const meta = doc.createElement("p");
      meta.className = "sf-panel__meta";
      meta.textContent = metaParts.join(" · ");
      li.appendChild(meta);

      const actions = doc.createElement("div");
      actions.className = "sf-panel__actions";

      const toggleBtn = doc.createElement("button");
      toggleBtn.type = "button";
      toggleBtn.className = "sf-panel__btn";
      toggleBtn.dataset.action = "toggle-connect";
      toggleBtn.setAttribute("aria-pressed", String(folder.connected));
      toggleBtn.textContent = folder.connected ? "Disconnect" : "Connect";
      toggleBtn.addEventListener("click", () => {
        const nextConnected = !folder.connected;
        this.announce(
          `${nextConnected ? "Connecting" : "Disconnected"} ${folder.name}.`,
        );
        this.emit("shared-folder-toggle-connect", {
          folderId: folder.folderId,
          connected: nextConnected,
        });
      });
      actions.appendChild(toggleBtn);

      const syncBtn = doc.createElement("button");
      syncBtn.type = "button";
      syncBtn.className = "sf-panel__btn";
      syncBtn.dataset.action = "sync";
      syncBtn.disabled = !folder.connected;
      syncBtn.textContent = "Sync Now";
      syncBtn.addEventListener("click", () => {
        this.announce(`Sync requested for ${folder.name}.`);
        this.emit("shared-folder-sync", { folderId: folder.folderId });
      });
      actions.appendChild(syncBtn);

      const shareBtn = doc.createElement("button");
      shareBtn.type = "button";
      shareBtn.className = "sf-panel__btn";
      shareBtn.dataset.action = "share";
      shareBtn.textContent = "Share Link";
      shareBtn.addEventListener("click", () => {
        this.announce(`Sharing link for ${folder.name}.`);
        this.emit("shared-folder-share", { folderId: folder.folderId });
      });
      actions.appendChild(shareBtn);

      const conflictCount = folder.conflicts.length;
      const conflictsBtn = doc.createElement("button");
      conflictsBtn.type = "button";
      conflictsBtn.className = "sf-panel__btn";
      conflictsBtn.dataset.action = "conflicts";
      conflictsBtn.textContent =
        conflictCount > 0
          ? `Peers & Conflicts (${conflictCount} ${conflictCount === 1 ? "conflict" : "conflicts"})`
          : "Peers & Conflicts";
      conflictsBtn.addEventListener("click", () => {
        this.openPeersDialog(folder, conflictsBtn);
      });
      actions.appendChild(conflictsBtn);

      const unshareBtn = doc.createElement("button");
      unshareBtn.type = "button";
      unshareBtn.className = "sf-panel__btn sf-panel__btn--danger";
      unshareBtn.dataset.action = "unshare";
      unshareBtn.setAttribute("aria-label", `Unshare ${folder.name}`);
      unshareBtn.textContent = "Unshare";
      unshareBtn.addEventListener("click", () => {
        this.emit("shared-folder-unshare", {
          folderId: folder.folderId,
          name: folder.name,
          localPath: folder.localPath,
        });
      });
      actions.appendChild(unshareBtn);

      li.appendChild(actions);
      list.appendChild(li);
    }

    section.appendChild(list);

    const dialogFolder = this._activeDialogFolderId
      ? this._folders.find((f) => f.folderId === this._activeDialogFolderId)
      : null;

    if (this._activeDialogFolderId && !dialogFolder) {
      this._activeDialogFolderId = null;
      this._dialogTriggerEl = null;
    }

    if (dialogFolder) {
      const dialog = doc.createElement("dialog");
      nextDialog = dialog;
      dialog.className = "sf-panel__dialog";
      dialog.setAttribute(
        "aria-label",
        `Peers and conflicts for ${dialogFolder.name}`,
      );
      dialog.addEventListener("cancel", (e) => {
        e.preventDefault();
        this.closeDialog();
      });
      dialog.addEventListener("keydown", (e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          this.closeDialog();
        }
      });

      const dialogHeader = doc.createElement("div");
      dialogHeader.className = "sf-panel__dialog-header";

      const dialogTitle = doc.createElement("h3");
      dialogTitle.className = "sf-panel__dialog-title";
      dialogTitle.textContent = `${dialogFolder.name} — Peers & Conflicts`;

      const closeBtn = doc.createElement("button");
      closeBtn.type = "button";
      closeBtn.className = "sf-panel__btn";
      closeBtn.dataset.action = "close-dialog";
      closeBtn.textContent = "Close";
      closeBtn.addEventListener("click", () => this.closeDialog());

      dialogHeader.append(dialogTitle, closeBtn);
      dialog.appendChild(dialogHeader);

      const peersSection = doc.createElement("div");
      peersSection.className = "sf-panel__dialog-section";
      const peersHeading = doc.createElement("h4");
      peersHeading.className = "sf-panel__dialog-subtitle";
      peersHeading.textContent = "Connected Peers";
      peersSection.appendChild(peersHeading);

      const peerList = doc.createElement("ul");
      peerList.className = "sf-panel__peer-list";
      if (dialogFolder.peers.length === 0) {
        const empty = doc.createElement("li");
        empty.className = "sf-panel__peer-item";
        empty.textContent = "No peers recorded yet.";
        peerList.appendChild(empty);
      } else {
        for (const peer of dialogFolder.peers) {
          const item = doc.createElement("li");
          item.className = "sf-panel__peer-item";
          item.textContent = `${peer.alias || peer.peerId} (${peer.mode})`;
          peerList.appendChild(item);
        }
      }
      peersSection.appendChild(peerList);
      dialog.appendChild(peersSection);

      const policySection = doc.createElement("div");
      policySection.className = "sf-panel__dialog-section";
      const policyHeading = doc.createElement("h4");
      policyHeading.className = "sf-panel__dialog-subtitle";
      policyHeading.textContent = "Conflict Policy";
      policySection.appendChild(policyHeading);

      const policyRow = doc.createElement("div");
      policyRow.className = "sf-panel__policy-row";
      const policyLabel = doc.createElement("label");
      policyLabel.className = "sf-panel__policy-label";
      policyLabel.setAttribute("for", "sf-policy-select");
      policyLabel.textContent = "When both peers edit the same file:";

      const policySelect = doc.createElement("select");
      policySelect.id = "sf-policy-select";
      policySelect.className = "sf-panel__select";
      policySelect.dataset.action = "conflict-policy";
      for (const opt of POLICY_OPTIONS) {
        const optionEl = doc.createElement("option");
        optionEl.value = opt.value;
        optionEl.textContent = opt.label;
        optionEl.selected = dialogFolder.conflictPolicy === opt.value;
        policySelect.appendChild(optionEl);
      }

      const policyHint = doc.createElement("p");
      policyHint.className = "sf-panel__policy-hint";
      policyHint.textContent =
        POLICY_OPTIONS.find((o) => o.value === dialogFolder.conflictPolicy)
          ?.hint ?? "";

      policySelect.addEventListener("change", () => {
        const nextPolicy = policySelect.value as SharedFolderConflictPolicy;
        policyHint.textContent =
          POLICY_OPTIONS.find((o) => o.value === nextPolicy)?.hint ?? "";
        this.announce(`Updated conflict policy for ${dialogFolder.name}.`);
        this.emit("shared-folder-set-policy", {
          folderId: dialogFolder.folderId,
          conflictPolicy: nextPolicy,
        });
      });

      policyRow.append(policyLabel, policySelect);
      policySection.append(policyRow, policyHint);
      dialog.appendChild(policySection);

      const conflictsSection = doc.createElement("div");
      conflictsSection.className = "sf-panel__dialog-section";
      const conflictsHeading = doc.createElement("h4");
      conflictsHeading.className = "sf-panel__dialog-subtitle";
      conflictsHeading.textContent = "Conflicts";
      conflictsSection.appendChild(conflictsHeading);

      const conflictList = doc.createElement("ul");
      conflictList.className = "sf-panel__conflict-list";
      if (dialogFolder.conflicts.length === 0) {
        const empty = doc.createElement("li");
        empty.className = "sf-panel__conflict-item";
        empty.textContent = "No active conflicts.";
        conflictList.appendChild(empty);
      } else {
        for (const conflict of dialogFolder.conflicts) {
          const item = doc.createElement("li");
          item.className = "sf-panel__conflict-item";

          const pathEl = doc.createElement("div");
          pathEl.className = "sf-panel__conflict-path";
          pathEl.textContent = conflict.path;
          item.appendChild(pathEl);

          const diffHost = doc.createElement("div");
          diffHost.className = "sf-panel__diff-host";
          const conflictKey = `${dialogFolder.folderId}:${conflict.path}`;
          diffHost.dataset.conflictKey = conflictKey;
          this._renderConflictDiff(
            doc,
            diffHost,
            conflict,
            this._conflictDiffs[conflictKey],
          );
          item.appendChild(diffHost);

          const btnRow = doc.createElement("div");
          btnRow.className = "sf-panel__conflict-actions";

          for (const [resolution, label] of [
            ["keep-local", "Keep Local"],
            ["keep-remote", "Keep Remote"],
            ["keep-both", "Keep Both"],
          ] as const) {
            const btn = doc.createElement("button");
            btn.type = "button";
            btn.className = "sf-panel__btn";
            btn.dataset.resolution = resolution;
            btn.textContent = label;
            btn.addEventListener("click", () => {
              this.announce(
                `Resolved conflict on ${conflict.path} with ${label}.`,
              );
              this.emit("shared-folder-resolve-conflict", {
                folderId: dialogFolder.folderId,
                path: conflict.path,
                resolution,
              });
            });
            btnRow.appendChild(btn);
          }

          item.appendChild(btnRow);
          conflictList.appendChild(item);
        }
      }
      conflictsSection.appendChild(conflictList);
      dialog.appendChild(conflictsSection);

      section.appendChild(dialog);
    }

    root.appendChild(section);

    if (nextDialog && wasModalOpen) {
      if (typeof nextDialog.showModal === "function") {
        try {
          nextDialog.showModal();
        } catch {
          nextDialog.setAttribute("open", "");
        }
      } else {
        nextDialog.setAttribute("open", "");
      }
    }
  }
}

defineElement("shadow-claw-shared-folders-panel", ShadowClawSharedFoldersPanel);
