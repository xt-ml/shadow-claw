import { CONFIG_KEYS, DEFAULT_GROUP_ID } from "../../config/config.js";
import { effect } from "../../core/effect.js";
import { configurePeerJs } from "../../core/orchestrator/utils/configure-peer-js.js";
import {
  getPeerJsConfig,
  setChannelEnabled,
} from "../../core/orchestrator/utils/operations/channel.js";
import { getDb } from "../../db/db.js";
import { getConfig } from "../../db/get-config.js";
import {
  createSharedFolderRecord,
  deleteSharedFolder,
  getSharedFolder,
  getSharedFolders,
  setSharedFolderConnected,
  upsertSharedFolder,
  type SharedFolderConflictPolicy,
} from "../../db/shared-folders.js";
import { getOrCreateBrowserPeerIdentity } from "../../security/peer-identity.js";
import {
  computePeerInviteKeyId,
  derivePeerSessionKey,
  roomKeyToSecretString,
} from "../../security/room-crypto.js";
import { isTruthyConfigValue } from "../../utils/parse-boolean-config.js";
import {
  buildPeerInviteUrl,
  generateInviteSecret,
  type PeerInviteBundle,
} from "../../utils/peer-invite.js";

import { setSanitizedHtml } from "../../security/trusted-types.js";
import { copyGroupEntry } from "../../storage/copy-group-entry.js";
import { createGroupDirectory } from "../../storage/create-group-directory.js";
import { deleteAllGroupFiles } from "../../storage/delete-all-group-files.js";
import { deleteGroupDirectory } from "../../storage/delete-group-directory.js";
import { deleteGroupFile } from "../../storage/delete-group-file.js";
import { downloadAllGroupFilesAsZip } from "../../storage/download-all-group-files-as-zip.js";
import { downloadGroupDirectoryAsZip } from "../../storage/download-group-directory-as-zip.js";
import { downloadGroupFile } from "../../storage/download-group-file.js";
import { listGroupFiles } from "../../storage/list-group-files.js";
import { moveGroupEntry } from "../../storage/move-group-entry.js";
import { renameGroupEntry } from "../../storage/rename-group-entry.js";
import { restoreAllGroupFilesFromZip } from "../../storage/restore-all-group-files-from-zip.js";
import { uploadGroupFile } from "../../storage/upload-group-file.js";
import { writeGroupFile } from "../../storage/write-group-file.js";

import { fileViewerStore } from "../../stores/file-viewer.js";
import { filesUiStore } from "../../stores/files-ui.js";
import { orchestratorStore } from "../../stores/orchestrator.js";

import { showError, showSuccess, showWarning } from "../../ui/toast.js";

import { ulid } from "../../utils/ulid.js";
import { escapeHtml } from "../../utils/html.js";

import "../common/shadow-claw-empty-state/shadow-claw-empty-state.js";
import "../common/shadow-claw-page-header-action-button/shadow-claw-page-header-action-button.js";
import "../shadow-claw-dialog/shadow-claw-dialog.js";
import "../shadow-claw-page-header/shadow-claw-page-header.js";
import "./shadow-claw-shared-folders-panel.js";
import type { ShadowClawSharedFoldersPanel } from "./shadow-claw-shared-folders-panel.js";
import {
  extractFromDirectoryHandle,
  extractFromRelativeFiles,
  resolveDropSnapshot,
  snapshotDataTransfer,
  suggestUniqueName,
  type ExtractedDropPayload,
} from "./utils/extract-dropped-entries.js";

import type { ShadowClawDatabase } from "../../db/types.js";

import ShadowClawElement, { defineElement } from "../shadow-claw-element.js";
import shadowClawFilesStyles from "./shadow-claw-files.css" with { type: "css" };
import shadowClawFilesTemplate from "./shadow-claw-files.html" with { type: "html" };

const elementName = "shadow-claw-files";

export class ShadowClawFiles extends ShadowClawElement {
  static styles = shadowClawFilesStyles;
  static template = shadowClawFilesTemplate;

  private _isCreatingNewItem: boolean = false;
  private _isPastingEntry: boolean = false;
  private _isRenamingEntry: boolean = false;
  private _pendingRenameIsDirectory: boolean = false;
  private _pendingRenameName: string | null = null;
  private _pendingRenamePath: string | null = null;

  constructor() {
    super();
  }

  async connectedCallback() {
    const root = this.shadowRoot;
    if (!root) {
      throw new Error("shadowRoot not found");
    }

    const db = await getDb();

    this.dispatchTerminalSlotReady();

    const content = root.querySelector(".files__content");

    // Re-render when files, path, clipboard, pages, or active group changes
    this.addCleanup(
      effect(() => {
        orchestratorStore.files;
        orchestratorStore.currentPath;
        orchestratorStore.pages;
        orchestratorStore.activeGroupId;
        filesUiStore.clipboard;

        this.updateBreadcrumbs(db);
        this.updateFileList(db);
      }),
    );

    // Keep Paste button visibility/state in sync with clipboard signal.
    this.addCleanup(
      effect(() => {
        filesUiStore.clipboard;
        this.updatePasteButtonVisibility();
      }),
    );

    this.updatePasteButtonVisibility();

    // Keep upload progress UI in sync with signal state.
    this.addCleanup(
      effect(() => {
        const uploadTotal = filesUiStore.uploadTotal;
        const uploadCompleted = filesUiStore.uploadCompleted;
        this.updateUploadProgressUI(
          uploadTotal > 0,
          uploadCompleted,
          uploadTotal,
        );
      }),
    );

    // Toggle drag-over styling from signal state.
    this.addCleanup(
      effect(() => {
        const isDragActive = filesUiStore.isDragActive;
        if (content instanceof HTMLElement) {
          content.classList.toggle("files__content--dragover", isDragActive);
        }
      }),
    );

    const vmStatusListener = () => {
      this.updateSyncButtonsVisibility();
    };

    orchestratorStore.orchestrator?.events?.on?.("vm-status", vmStatusListener);
    this.addCleanup(() =>
      orchestratorStore.orchestrator?.events?.off?.(
        "vm-status",
        vmStatusListener,
      ),
    );

    this.updateSyncButtonsVisibility();
    this.setupSharedFoldersPanel(db);
    void this.refreshSharedFoldersPanel(db);

    const sharedFoldersChangedListener = () => {
      void this.refreshSharedFoldersPanel(db);
    };
    document.addEventListener(
      "shadow-claw-shared-folders-changed",
      sharedFoldersChangedListener,
    );
    this.addCleanup(() =>
      document.removeEventListener(
        "shadow-claw-shared-folders-changed",
        sharedFoldersChangedListener,
      ),
    );

    // Refresh button
    const refreshBtn = root.querySelector(".files__refresh-btn");
    refreshBtn?.addEventListener("click", () =>
      orchestratorStore.loadFiles(db),
    );

    // Upload button
    const uploadBtn = root.querySelector(".files__upload-btn");
    const uploadInput = root.querySelector(".files__hidden-upload");
    uploadBtn?.addEventListener("click", () => {
      if (uploadInput instanceof HTMLInputElement) {
        uploadInput.click();
      }
    });

    uploadInput?.addEventListener("change", (e) => {
      if (e.target instanceof HTMLInputElement) {
        this.handleUpload(db, e.target);
      }
    });

    // Upload Folder button (feature-detected with graceful degradation)
    const uploadFolderBtn = root.querySelector(".files__upload-folder-btn");
    const uploadFolderInput = root.querySelector(
      ".files__hidden-upload-folder",
    );
    const supportsFolderUpload =
      typeof (window as any).showDirectoryPicker === "function" ||
      (uploadFolderInput instanceof HTMLInputElement &&
        "webkitdirectory" in uploadFolderInput);
    if (uploadFolderBtn instanceof HTMLElement) {
      uploadFolderBtn.hidden = !supportsFolderUpload;
    }
    uploadFolderBtn?.addEventListener("click", () => {
      if (uploadFolderInput instanceof HTMLInputElement) {
        void this.handleUploadFolderClick(db, uploadFolderInput);
      }
    });
    uploadFolderInput?.addEventListener("change", (e) => {
      if (e.target instanceof HTMLInputElement) {
        void this.handleFolderInputUpload(db, e.target);
      }
    });

    if (content instanceof HTMLElement) {
      content.addEventListener("dragenter", (event) =>
        this.handleDragEnter(event, content),
      );

      content.addEventListener("dragover", (event) =>
        this.handleDragOver(event, content),
      );

      content.addEventListener("dragleave", (event) =>
        this.handleDragLeave(event, content),
      );

      content.addEventListener("drop", (event) =>
        this.handleDrop(event, db, content),
      );
    }

    // New button
    const newBtn = root.querySelector(".files__new-btn");
    const newDialog = root.querySelector(".files__new-dialog");
    const newCancelBtn = root.querySelector(".files__new-cancel");
    const newForm = root.querySelector(".files__new-form");

    newBtn?.addEventListener("click", () => this.openNewFileDialog());

    newDialog?.addEventListener("cancel", (event) => {
      if (this._isCreatingNewItem) {
        event.preventDefault();
      }
    });

    newCancelBtn?.addEventListener("click", () => {
      if (this._isCreatingNewItem) {
        return;
      }

      if (newDialog instanceof HTMLDialogElement) {
        newDialog.close();
      }
    });

    newForm?.addEventListener("submit", async (event) => {
      event.preventDefault();

      await this.handleCreateNewFile(db);
    });

    // Rename dialog
    const renameDialog = root.querySelector(".files__rename-dialog");
    const renameCancelBtn = root.querySelector(".files__rename-cancel");
    const renameForm = root.querySelector(".files__rename-form");

    renameDialog?.addEventListener("cancel", (event) => {
      if (this._isRenamingEntry) {
        event.preventDefault();
      }
    });

    renameCancelBtn?.addEventListener("click", () => {
      if (this._isRenamingEntry) {
        return;
      }

      if (renameDialog instanceof HTMLDialogElement) {
        renameDialog.close();
      }

      this._resetPendingRename();
    });

    renameForm?.addEventListener("submit", async (event) => {
      event.preventDefault();

      await this.handleRenameEntry(db);
    });

    // Backup button
    const backupBtn = root.querySelector(".files__backup-btn");
    backupBtn?.addEventListener("click", () => this.handleBackup(db));

    // Restore button
    const restoreBtn = root.querySelector(".files__restore-btn");
    const restoreInput = root.querySelector(".files__hidden-restore");
    restoreBtn?.addEventListener("click", () => {
      if (restoreInput instanceof HTMLInputElement) {
        restoreInput.click();
      }
    });

    restoreInput?.addEventListener("change", (e) => {
      if (e.target instanceof HTMLInputElement) {
        this.handleRestore(db, e.target);
      }
    });

    // Clear all button
    const clearBtn = root.querySelector(".files__clear-btn");
    clearBtn?.addEventListener("click", () => this.handleClearAll(db));

    const syncHostBtn = root.querySelector(".files__sync-host-btn");
    syncHostBtn?.addEventListener("click", () => this.handleSyncHostToVM());

    const syncVmBtn = root.querySelector(".files__sync-vm-btn");
    syncVmBtn?.addEventListener("click", () => this.handleSyncVMToHost(db));

    // Paste button
    const pasteBtn = root.querySelector(".files__paste-btn");
    pasteBtn?.addEventListener("click", () => {
      if (pasteBtn.hasAttribute("disabled")) {
        return;
      }

      this.openPasteDialog();
    });

    // Paste dialog listeners
    const pasteDialog = root.querySelector(".files__paste-dialog");
    const pasteCancelBtn = root.querySelector(".files__paste-cancel");
    const pasteForm = root.querySelector(".files__paste-form");

    const pasteOverwriteBtn = root.querySelector(".files__paste-overwrite");

    pasteDialog?.addEventListener("cancel", (event) => {
      if (this._isPastingEntry) {
        event.preventDefault();
      }
    });

    pasteCancelBtn?.addEventListener("click", () => {
      if (this._isPastingEntry) {
        return;
      }

      if (pasteDialog instanceof HTMLDialogElement) {
        pasteDialog.close();
      }
    });

    pasteForm?.addEventListener("submit", async (event) => {
      event.preventDefault();
      await this.handlePasteEntry(db, false);
    });

    pasteOverwriteBtn?.addEventListener("click", async (event) => {
      event.preventDefault();
      await this.handlePasteEntry(db, true);
    });
  }

  disconnectedCallback() {
    super.disconnectedCallback();
  }

  dispatchTerminalSlotReady() {
    this.dispatchEvent(
      new CustomEvent("shadow-claw-terminal-slot-ready", {
        bubbles: true,
        composed: true,
      }),
    );
  }

  /**
   * Escape HTML special characters
   */
  escapeHtml(text: string): string {
    const div = document.createElement("div");

    div.textContent = text;

    return div.innerHTML;
  }

  handleDragEnter(event: DragEvent, _content: HTMLElement) {
    if (!this.hasDragFiles(event)) {
      return;
    }

    event.preventDefault();
    filesUiStore.setDragActive(true);
  }

  handleDragLeave(event: DragEvent, _content: HTMLElement) {
    if (!filesUiStore.isDragActive) {
      return;
    }

    const related = event.relatedTarget;
    if (related instanceof Node && _content.contains(related)) {
      return;
    }

    filesUiStore.setDragActive(false);
  }

  handleDragOver(event: DragEvent, _content: HTMLElement) {
    if (!this.hasDragFiles(event)) {
      return;
    }

    event.preventDefault();
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = "copy";
    }

    filesUiStore.setDragActive(true);
  }

  handleSyncHostToVM() {
    const root = this.shadowRoot;
    const button = root?.querySelector(".files__sync-host-btn");
    if (!(button instanceof HTMLButtonElement)) {
      return;
    }

    button.disabled = true;
    button.textContent = "Syncing...";

    try {
      orchestratorStore.syncHostWorkspaceToVM();
      showSuccess("Requested host → VM workspace sync", 2200);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      showError(`Failed to request host → VM sync: ${message}`, 5000);
    } finally {
      setTimeout(() => {
        button.disabled = false;
        button.textContent = "Host → VM";
      }, 300);
    }
  }

  hasDragFiles(event: DragEvent): boolean {
    const types = event.dataTransfer?.types;

    return Boolean(types && Array.from(types).includes("Files"));
  }

  isInvalidFolderPasteTarget(
    clipboard: { sourcePath: string; isDirectory: boolean },
    destinationDir: string,
  ): boolean {
    if (!clipboard.isDirectory) {
      return false;
    }

    if (destinationDir === ".") {
      return false;
    }

    const sourceDir = clipboard.sourcePath.replace(/\/+$/, "");

    return (
      destinationDir === sourceDir || destinationDir.startsWith(`${sourceDir}/`)
    );
  }

  isPageCandidateFile(path: string, isDirectory: boolean): boolean {
    if (isDirectory) {
      return false;
    }

    return /\.(md|markdown|html?|xhtml)$/iu.test(path);
  }

  openNewFileDialog() {
    const root = this.shadowRoot;
    if (!root) {
      return;
    }

    const dialog = root.querySelector(".files__new-dialog");
    const input = root.querySelector(".files__new-input");
    const isFolderInput = root.querySelector(".files__new-is-folder");

    if (!(dialog instanceof HTMLDialogElement)) {
      return;
    }

    this.setNewDialogBusy(false);

    dialog.showModal();

    if (input instanceof HTMLInputElement) {
      input.value = "";
      input.focus();
    }

    if (isFolderInput instanceof HTMLInputElement) {
      isFolderInput.checked = false;
    }
  }

  openPasteDialog() {
    const root = this.shadowRoot;
    if (!root) {
      return;
    }

    const dialog = root.querySelector(".files__paste-dialog");
    const messageEl = root.querySelector(".files__paste-message");
    const renameContainer = root.querySelector(
      ".files__paste-rename-container",
    );
    const renameInput = root.querySelector(".files__paste-rename-input");
    const overwriteBtn = root.querySelector(".files__paste-overwrite");

    if (!(dialog instanceof HTMLDialogElement)) {
      return;
    }

    const clipboard = filesUiStore.clipboard;
    if (!clipboard) {
      showWarning("Nothing in clipboard to paste", 3000);

      return;
    }

    if (
      this.isInvalidFolderPasteTarget(clipboard, orchestratorStore.currentPath)
    ) {
      showWarning(
        "Cannot paste a folder into itself or one of its subfolders",
        4500,
      );

      return;
    }

    this.setPasteDialogBusy(false);

    // Get name of the file/folder being pasted
    const sourcePath = clipboard.sourcePath.replace(/\/$/, "");
    const parts = sourcePath.split("/");
    const name = parts[parts.length - 1];
    const isDir = clipboard.isDirectory;
    const fileNameWithSlash = isDir ? `${name}/` : name;

    const targetDirName =
      orchestratorStore.currentPath === "."
        ? "Root"
        : orchestratorStore.currentPath;

    const alreadyExists = orchestratorStore.files.includes(fileNameWithSlash);

    if (messageEl instanceof HTMLElement) {
      const operation = clipboard.type === "cut" ? "move" : "copy";
      if (alreadyExists) {
        messageEl.textContent = `"${name}" already exists in "${targetDirName}". Please rename or choose to overwrite.`;
      } else {
        messageEl.textContent = `Are you sure you want to ${operation} "${name}" into "${targetDirName}"?`;
      }
    }

    if (renameContainer instanceof HTMLElement) {
      renameContainer.hidden = !alreadyExists;
    }

    if (overwriteBtn instanceof HTMLElement) {
      overwriteBtn.hidden = !alreadyExists;
    }

    if (renameInput instanceof HTMLInputElement) {
      renameInput.value = name;
    }

    dialog.showModal();

    if (alreadyExists && renameInput instanceof HTMLInputElement) {
      renameInput.select();
      renameInput.focus();
    }
  }

  openRenameDialog(path: string, currentName: string, isDirectory: boolean) {
    const root = this.shadowRoot;
    if (!root) {
      return;
    }

    const dialog = root.querySelector(".files__rename-dialog");
    const input = root.querySelector(".files__rename-input");

    if (!(dialog instanceof HTMLDialogElement)) {
      return;
    }

    this.setRenameDialogBusy(false);

    this._pendingRenamePath = path;
    this._pendingRenameName = currentName;
    this._pendingRenameIsDirectory = isDirectory;

    dialog.showModal();

    if (input instanceof HTMLInputElement) {
      input.value = currentName;
      input.select();
      input.focus();
    }
  }

  setNewDialogBusy(isBusy: boolean) {
    this._isCreatingNewItem = isBusy;

    const root = this.shadowRoot;
    if (!root) {
      return;
    }

    const cancelBtn = root.querySelector(".files__new-cancel");
    const okBtn = root.querySelector(".files__new-ok");
    const input = root.querySelector(".files__new-input");
    const isFolderInput = root.querySelector(".files__new-is-folder");

    if (cancelBtn instanceof HTMLButtonElement) {
      cancelBtn.disabled = isBusy;
    }

    if (okBtn instanceof HTMLButtonElement) {
      okBtn.disabled = isBusy;
    }

    if (input instanceof HTMLInputElement) {
      input.disabled = isBusy;
    }

    if (isFolderInput instanceof HTMLInputElement) {
      isFolderInput.disabled = isBusy;
    }
  }

  setPasteDialogBusy(isBusy: boolean) {
    this._isPastingEntry = isBusy;

    const root = this.shadowRoot;
    if (!root) {
      return;
    }

    const cancelBtn = root.querySelector(".files__paste-cancel");
    const okBtn = root.querySelector(".files__paste-ok");

    if (cancelBtn instanceof HTMLButtonElement) {
      cancelBtn.disabled = isBusy;
    }

    if (okBtn instanceof HTMLButtonElement) {
      okBtn.disabled = isBusy;
    }
  }

  setRenameDialogBusy(isBusy: boolean) {
    this._isRenamingEntry = isBusy;

    const root = this.shadowRoot;
    if (!root) {
      return;
    }

    const cancelBtn = root.querySelector(".files__rename-cancel");
    const okBtn = root.querySelector(".files__rename-ok");
    const input = root.querySelector(".files__rename-input");

    if (cancelBtn instanceof HTMLButtonElement) {
      cancelBtn.disabled = isBusy;
    }

    if (okBtn instanceof HTMLButtonElement) {
      okBtn.disabled = isBusy;
    }

    if (input instanceof HTMLInputElement) {
      input.disabled = isBusy;
    }
  }

  updateBreadcrumbs(db: ShadowClawDatabase) {
    const root = this.shadowRoot;
    if (!root) {
      return;
    }

    const breadcrumbs = root.querySelector("[data-breadcrumb-path]");
    if (!(breadcrumbs instanceof HTMLElement)) {
      return;
    }

    const currentPath = orchestratorStore.currentPath;
    breadcrumbs.replaceChildren();

    // Root button
    const rootBtn = document.createElement("button");
    rootBtn.className = "files__breadcrumb-btn";
    rootBtn.textContent = "📁 Root";
    rootBtn.addEventListener("click", () =>
      orchestratorStore.resetToRootFolder(db),
    );

    breadcrumbs.appendChild(rootBtn);

    // Path segments
    if (currentPath !== ".") {
      const parts = currentPath.split("/").filter(Boolean);

      let currentSegmentPath = "";

      parts.forEach((part, index) => {
        const separator = document.createElement("span");
        separator.className = "files__breadcrumb-separator";
        separator.textContent = "/";

        breadcrumbs.appendChild(separator);

        currentSegmentPath =
          index === 0 ? part : `${currentSegmentPath}/${part}`;

        const btn = document.createElement("button");
        btn.className = "files__breadcrumb-btn";
        btn.textContent = part;

        const pathToNavigate = currentSegmentPath;
        btn.addEventListener("click", async () => {
          try {
            await orchestratorStore.setCurrentPath(db, pathToNavigate);
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            showError(`Failed to navigate to folder: ${message}`, 4500);
          }
        });

        breadcrumbs.appendChild(btn);
      });
    }
  }

  updateFileList(db: ShadowClawDatabase) {
    const root = this.shadowRoot;
    if (!root) {
      return;
    }

    const list = root.querySelector(".files__list");
    if (!list) {
      return;
    }

    const files = orchestratorStore.files;
    const currentPath = orchestratorStore.currentPath;

    if (files.length === 0) {
      setSanitizedHtml(
        list,
        `<shadow-claw-empty-state
          class="files__empty"
          message="No files in this folder."
          hint="Ask the agent to create some files!"
        ></shadow-claw-empty-state>`,
      );

      return;
    }

    list.replaceChildren();
    files.forEach((file) => {
      const isDir = file.endsWith("/");
      const name = isDir ? file.slice(0, -1) : file;
      const itemPath = currentPath === "." ? name : `${currentPath}/${name}`;
      const isPageCandidate = this.isPageCandidateFile(name, isDir);
      const isSavedPage =
        isPageCandidate &&
        orchestratorStore.pages.some((page) => {
          return (
            page.groupId === orchestratorStore.activeGroupId &&
            page.path === itemPath
          );
        });

      const item = document.createElement("div");
      item.className = "files__item";
      item.setAttribute("role", "listitem");
      item.setAttribute("data-file-name", name);

      const clipboard = filesUiStore.clipboard;
      if (
        clipboard &&
        clipboard.type === "cut" &&
        clipboard.sourcePath === itemPath
      ) {
        item.classList.add("files__item--cut");
      }

      const downloadTitle = isDir ? "Download as ZIP" : "Download";

      const actionsToggleBtn = document.createElement("button");
      actionsToggleBtn.className = "files__actions-toggle";
      actionsToggleBtn.setAttribute("title", "More actions");
      actionsToggleBtn.setAttribute("aria-label", `More actions for ${name}`);
      actionsToggleBtn.textContent = "⋮";

      setSanitizedHtml(
        item,
        `<button type="button" class="files__item-main" aria-label="${isDir ? "Open folder" : "Open file"} ${escapeHtml(name)}">
          <div class="files__icon" aria-hidden="true">${isDir ? "📁" : "📄"}</div>
          <div class="files__name">${escapeHtml(name)}</div>
        </button>`,
      );
      item.appendChild(actionsToggleBtn);

      const pageActionHtml = isPageCandidate
        ? `<button type="button" class="files__action-btn files__page-toggle" title="${isSavedPage ? "Remove from Pages" : "Set as Page"}" aria-label="${isSavedPage ? "Remove" : "Set"} ${escapeHtml(name)} as page">${isSavedPage ? "📕" : "📘"}</button>`
        : "";

      const isPeerOrRoom =
        orchestratorStore.activeGroupId.startsWith("peer:") ||
        orchestratorStore.activeGroupId.startsWith("room:");
      const isRoom = orchestratorStore.activeGroupId.startsWith("room:");
      const peerActionTitle = isRoom ? "Send to room peers" : "Send to peer";
      const peerActionHtml =
        !isDir && isPeerOrRoom
          ? `<button type="button" class="files__action-btn files__send-peer" title="${escapeHtml(peerActionTitle)}" aria-label="${escapeHtml(peerActionTitle)} ${escapeHtml(name)}">📡</button>`
          : "";
      const shareFolderActionHtml = isDir
        ? `<button type="button" class="files__action-btn files__share-folder" title="Share synced folder" aria-label="Share synced folder ${escapeHtml(name)}">🔗</button>`
        : "";

      const actionsContainer = document.createElement("div");
      actionsContainer.className = "files__actions";
      actionsContainer.setAttribute(
        "aria-label",
        `Actions for ${escapeHtml(name)}`,
      );
      setSanitizedHtml(
        actionsContainer,
        `<button type="button" class="files__action-btn files__cut" title="Cut" aria-label="Cut ${escapeHtml(name)}">✂️</button>
        <button type="button" class="files__action-btn files__copy" title="Copy" aria-label="Copy ${escapeHtml(name)}">📋</button>
        ${pageActionHtml}
        <button type="button" class="files__action-btn files__download" title="${escapeHtml(downloadTitle)}" aria-label="${escapeHtml(downloadTitle)} ${escapeHtml(name)}">📥</button>
        ${peerActionHtml}
        ${shareFolderActionHtml}
        <button type="button" class="files__action-btn files__rename" title="Rename" aria-label="Rename ${escapeHtml(name)}">✏️</button>
        <button type="button" class="files__action-btn files__action-btn--delete files__delete" title="Delete" aria-label="Delete ${escapeHtml(name)}">🗑️</button>`,
      );
      item.appendChild(actionsContainer);

      // Click to open file or navigate into folder
      const itemMain = item.querySelector(".files__item-main");
      itemMain?.addEventListener("click", async () => {
        item.classList.remove("show-actions");
        if (isDir) {
          // Navigate into folder
          await orchestratorStore.navigateIntoFolder(db, file);
        } else {
          // Open file in viewer
          const filePath =
            currentPath === "." ? file : `${currentPath}/${file}`;

          fileViewerStore.openFile(
            db,
            filePath,
            orchestratorStore.activeGroupId,
          );
        }
      });

      // Toggle actions menu
      actionsToggleBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        item.classList.toggle("show-actions");
      });

      // Cut button
      const cutBtn = item.querySelector(".files__cut");
      cutBtn?.addEventListener("click", (e) => {
        e.stopPropagation();
        item.classList.remove("show-actions");

        const itemPath = currentPath === "." ? file : `${currentPath}/${file}`;
        filesUiStore.setClipboard(
          itemPath,
          "cut",
          isDir,
          orchestratorStore.activeGroupId,
        );
        showSuccess(`Cut ${name} (ready to move)`, 2500);
      });

      // Copy button
      const copyBtn = item.querySelector(".files__copy");
      copyBtn?.addEventListener("click", (e) => {
        e.stopPropagation();
        item.classList.remove("show-actions");

        const itemPath = currentPath === "." ? file : `${currentPath}/${file}`;
        filesUiStore.setClipboard(
          itemPath,
          "copy",
          isDir,
          orchestratorStore.activeGroupId,
        );
        showSuccess(`Copied ${name} to clipboard`, 2500);
      });

      // Set/remove page button
      const pageToggleBtn = item.querySelector(".files__page-toggle");
      pageToggleBtn?.addEventListener("click", async (e) => {
        e.stopPropagation();
        item.classList.remove("show-actions");

        try {
          if (isSavedPage) {
            await orchestratorStore.removePage(
              db,
              itemPath,
              orchestratorStore.activeGroupId,
            );
            showSuccess(`Removed ${name} from Pages`, 2600);

            return;
          }

          await orchestratorStore.addPage(
            db,
            itemPath,
            orchestratorStore.activeGroupId,
          );
          showSuccess(`Added ${name} to Pages`, 2600);

          const appShell = document.querySelector("shadow-claw") as any;
          if (appShell && typeof appShell.showPage === "function") {
            appShell.showPage("pages");
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          showError(`Failed to update Pages: ${message}`, 5000);
        }
      });

      // Download button (for both files and directories)
      const downloadBtn = item.querySelector(".files__download");
      if (downloadBtn) {
        downloadBtn.addEventListener("click", async (e) => {
          e.stopPropagation();
          item.classList.remove("show-actions");
          try {
            if (downloadBtn instanceof HTMLButtonElement) {
              downloadBtn.disabled = true;
            }

            downloadBtn.textContent = "⏳";

            const itemPath =
              currentPath === "." ? file : `${currentPath}/${file}`;

            if (isDir) {
              await downloadGroupDirectoryAsZip(
                db,
                orchestratorStore.activeGroupId,
                itemPath,
              );
            } else {
              await downloadGroupFile(
                db,
                orchestratorStore.activeGroupId,
                itemPath,
              );
            }

            showSuccess(
              isDir ? `Downloaded folder: ${name}` : `Downloaded file: ${name}`,
              2500,
            );
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);

            showError(`Failed to download ${name}: ${message}`, 6000);

            console.error("Download error:", err);
          } finally {
            if (downloadBtn instanceof HTMLButtonElement) {
              downloadBtn.disabled = false;
            }

            downloadBtn.textContent = "📥";
          }
        });
      }

      // Send to peer button
      const sendPeerBtn = item.querySelector(".files__send-peer");
      if (sendPeerBtn) {
        sendPeerBtn.addEventListener("click", async (e) => {
          e.stopPropagation();
          item.classList.remove("show-actions");
          const itemPath =
            currentPath === "." ? file : `${currentPath}/${file}`;

          try {
            if (sendPeerBtn instanceof HTMLButtonElement) {
              sendPeerBtn.disabled = true;
            }
            await orchestratorStore.sendFileToPeer(itemPath);
          } catch {
            // Toast error handled in sendFileToPeer
          } finally {
            if (sendPeerBtn instanceof HTMLButtonElement) {
              sendPeerBtn.disabled = false;
            }
          }
        });
      }

      // Share synced folder button (directories only)
      const shareFolderBtn = item.querySelector(".files__share-folder");
      if (shareFolderBtn) {
        shareFolderBtn.addEventListener("click", async (e) => {
          e.stopPropagation();
          item.classList.remove("show-actions");
          const itemPath =
            currentPath === "." ? name : `${currentPath}/${name}`;
          await this.handleShareFolder(db, itemPath, name);
        });
      }

      const renameBtn = item.querySelector(".files__rename");
      if (renameBtn) {
        renameBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          item.classList.remove("show-actions");

          const itemPath =
            currentPath === "." ? name : `${currentPath}/${name}`;

          this.openRenameDialog(itemPath, name, isDir);
        });
      }

      // Delete button
      const deleteBtn = item.querySelector(".files__delete");
      if (deleteBtn) {
        deleteBtn.addEventListener("click", async (e) => {
          e.stopPropagation();
          item.classList.remove("show-actions");
          const action = isDir
            ? "delete this folder and all its contents"
            : "delete this file";

          const confirmed = await this.requestConfirmation({
            title: isDir ? "Delete Folder" : "Delete File",
            message: `Are you sure you want to ${action}?\n\n${name}`,
            confirmLabel: "Delete",
            cancelLabel: "Cancel",
          });

          if (!confirmed) {
            return;
          }

          try {
            const itemPath =
              currentPath === "." ? file : `${currentPath}/${file}`;
            if (isDir) {
              await deleteGroupDirectory(
                db,
                orchestratorStore.activeGroupId,
                itemPath,
              );
            } else {
              await this.removePageAssignmentIfNeeded(db, itemPath);
              await deleteGroupFile(
                db,
                orchestratorStore.activeGroupId,
                itemPath,
              );
            }

            orchestratorStore.syncHostWorkspaceToVM?.(
              orchestratorStore.activeGroupId,
            );
            (
              orchestratorStore.orchestrator as any
            )?.folderSync?.notifyLocalChange?.(
              orchestratorStore.activeGroupId,
              itemPath,
            );
            await orchestratorStore.loadFiles(db);

            showSuccess(
              isDir ? `Deleted folder: ${name}` : `Deleted file: ${name}`,
              3000,
            );
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);

            showError(`Failed to delete ${name}: ${message}`, 6000);

            console.error("Delete error:", err);
          }
        });
      }

      list.appendChild(item);
    });
  }

  updatePasteButtonVisibility() {
    const root = this.shadowRoot;
    if (!root) {
      return;
    }

    const clipboard = filesUiStore.clipboard;
    const pasteBtn = root.querySelector(".files__paste-btn");
    if (!(pasteBtn instanceof HTMLElement)) {
      return;
    }

    const hasClipboardEntry = Boolean(clipboard);
    pasteBtn.toggleAttribute("hidden", !hasClipboardEntry);
    pasteBtn.toggleAttribute("disabled", !hasClipboardEntry);
  }

  updateSyncButtonsVisibility() {
    const root = this.shadowRoot;
    if (!root) {
      return;
    }

    const spacer = root.querySelector(".files__breadcrumbs-spacer");
    const hostBtn = root.querySelector(".files__sync-host-btn");
    const vmBtn = root.querySelector(".files__sync-vm-btn");

    const vmStatus = orchestratorStore.orchestrator?.vmStatus;
    const vmMode = vmStatus?.mode;
    const showSyncButtons = vmMode === "9p";

    if (spacer instanceof HTMLElement) {
      spacer.hidden = !showSyncButtons;
    }

    if (hostBtn instanceof HTMLButtonElement) {
      hostBtn.hidden = !showSyncButtons;
    }

    if (vmBtn instanceof HTMLButtonElement) {
      vmBtn.hidden = !showSyncButtons;
    }
  }

  updateUploadProgressUI(
    active: boolean,
    uploadCompleted: number,
    uploadTotal: number,
  ) {
    const root = this.shadowRoot;
    if (!root) {
      return;
    }

    const panel = root.querySelector(".files__upload-progress");
    const label = root.querySelector(".files__upload-progress-label");
    const bar = root.querySelector(".files__upload-progress-bar");

    if (!(panel instanceof HTMLElement)) {
      return;
    }

    panel.classList.toggle("active", active);

    const percent =
      uploadTotal > 0 ? Math.round((uploadCompleted / uploadTotal) * 100) : 0;

    if (label instanceof HTMLElement) {
      label.textContent =
        uploadTotal > 0
          ? `Uploading ${uploadCompleted}/${uploadTotal} files (${percent}%)`
          : "Uploading files...";
    }

    if (bar instanceof HTMLElement) {
      bar.style.width = `${percent}%`;
    }
  }

  /**
   * Handle backup (download all files as zip)
   */
  async handleBackup(db: ShadowClawDatabase) {
    const groupId = orchestratorStore.activeGroupId;
    try {
      const btn = this.shadowRoot?.querySelector(".files__backup-btn");
      btn?.toggleAttribute("disabled", true);

      if (btn) {
        btn.textContent = "⏳";
      }

      await downloadAllGroupFilesAsZip(db, groupId);

      showSuccess("Backup created successfully", 3000);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);

      showError(`Failed to create backup: ${message}`, 6000);

      console.error("Backup error:", err);
    } finally {
      const btn = this.shadowRoot?.querySelector(".files__backup-btn");

      btn?.toggleAttribute("disabled", false);

      if (btn) {
        btn.textContent = "💾 Backup";
      }
    }
  }

  /**
   * Handle clear all (delete all files)
   */
  async handleClearAll(db: ShadowClawDatabase) {
    const confirmed = await this.requestConfirmation({
      title: "Clear All Files",
      message: "Delete ALL files? This cannot be undone!",
      confirmLabel: "Delete All",
      cancelLabel: "Cancel",
    });

    if (!confirmed) {
      return;
    }

    const groupId = orchestratorStore.activeGroupId;

    try {
      const btn = this.shadowRoot?.querySelector(".files__clear-btn");
      btn?.toggleAttribute("disabled", true);

      if (btn) {
        btn.textContent = "⏳";
      }

      await deleteAllGroupFiles(db, groupId);
      orchestratorStore.syncHostWorkspaceToVM?.(groupId);

      await orchestratorStore.resetToRootFolder(db);
      await orchestratorStore.loadFiles(db);

      showSuccess("All files deleted", 3500);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);

      showError(`Failed to clear files: ${message}`, 6000);

      console.error("Clear error:", err);
    } finally {
      const btn = this.shadowRoot?.querySelector(".files__clear-btn");
      btn?.toggleAttribute("disabled", false);

      if (btn) {
        btn.textContent = "🗑️ Clear All";
      }
    }
  }

  async handleCreateNewFile(db: ShadowClawDatabase) {
    const root = this.shadowRoot;
    if (!root) {
      return;
    }

    if (this._isCreatingNewItem) {
      return;
    }

    const dialog = root.querySelector(".files__new-dialog");
    const input = root.querySelector(".files__new-input");
    const isFolderInput = root.querySelector(".files__new-is-folder");
    if (!(input instanceof HTMLInputElement)) {
      return;
    }

    const isFolder =
      isFolderInput instanceof HTMLInputElement && isFolderInput.checked;
    const itemType = isFolder ? "folder" : "file";

    const fileName = input.value.trim();
    if (!fileName) {
      showWarning(`Please enter a ${itemType} name`, 3000);

      return;
    }

    if (fileName.includes("/") || fileName.includes("\\")) {
      showWarning(`Use only a ${itemType} name, not a path`, 3500);

      return;
    }

    const filePath =
      orchestratorStore.currentPath === "."
        ? fileName
        : `${orchestratorStore.currentPath}/${fileName}`;

    try {
      this.setNewDialogBusy(true);

      if (isFolder) {
        await createGroupDirectory(
          db,
          orchestratorStore.activeGroupId,
          filePath,
        );
      } else {
        await writeGroupFile(db, orchestratorStore.activeGroupId, filePath, "");
      }

      orchestratorStore.syncHostWorkspaceToVM?.(
        orchestratorStore.activeGroupId,
      );
      (orchestratorStore.orchestrator as any)?.folderSync?.notifyLocalChange?.(
        orchestratorStore.activeGroupId,
        filePath,
      );
      await orchestratorStore.loadFiles(db);

      showSuccess(`Created ${itemType}: ${fileName}`, 3000);

      if (dialog instanceof HTMLDialogElement) {
        dialog.close();
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      showError(`Failed to create ${itemType}: ${message}`, 6000);
    } finally {
      this.setNewDialogBusy(false);
    }
  }

  async handleDrop(
    event: DragEvent,
    db: ShadowClawDatabase,
    _content: HTMLElement,
  ) {
    if (!this.hasDragFiles(event)) {
      return;
    }

    event.preventDefault();
    filesUiStore.setDragActive(false);

    // Synchronously capture DataTransfer entries/handles before any await.
    const snapshot = snapshotDataTransfer(event.dataTransfer);
    if (!snapshot.hasDirectoryOrStructuredItems) {
      const dropped = event.dataTransfer?.files;
      if (!dropped || dropped.length === 0) {
        return;
      }

      await this.uploadFileList(db, dropped);
      return;
    }

    const payload = await resolveDropSnapshot(snapshot);
    await this.uploadDroppedPayload(db, payload);
  }

  async handlePasteEntry(db: ShadowClawDatabase, overwrite: boolean) {
    const root = this.shadowRoot;
    if (!root) {
      return;
    }

    if (this._isPastingEntry) {
      return;
    }

    const clipboard = filesUiStore.clipboard;
    if (!clipboard) {
      return;
    }

    const dialog = root.querySelector(".files__paste-dialog");
    const sourcePath = clipboard.sourcePath;
    const currentPath = orchestratorStore.currentPath;

    if (this.isInvalidFolderPasteTarget(clipboard, currentPath)) {
      showWarning(
        "Cannot paste a folder into itself or one of its subfolders",
        4500,
      );

      return;
    }

    // Compute target path
    const isDir = clipboard.isDirectory;
    const sourcePathNoSlash = sourcePath.replace(/\/$/, "");
    const parts = sourcePathNoSlash.split("/");
    const originalName = parts[parts.length - 1];

    let name = originalName;

    if (!overwrite) {
      const renameContainer = root.querySelector(
        ".files__paste-rename-container",
      );
      const renameInput = root.querySelector(".files__paste-rename-input");
      if (renameContainer && !renameContainer.hasAttribute("hidden")) {
        if (renameInput instanceof HTMLInputElement) {
          name = renameInput.value.trim();
          if (!name) {
            showWarning("Please enter a name", 3000);

            return;
          }

          if (name.includes("/") || name.includes("\\")) {
            showWarning("Use only a name, not a path", 3500);

            return;
          }
        }
      }
    }

    // Maintain trailing slash if is directory
    const fileNameWithSlash = isDir ? `${name}/` : name;
    const targetPath =
      currentPath === "."
        ? fileNameWithSlash
        : `${currentPath}/${fileNameWithSlash}`;

    if (!overwrite) {
      const alreadyExists = orchestratorStore.files.includes(fileNameWithSlash);
      if (alreadyExists) {
        showWarning(
          `"${name}" already exists. Please choose a different name.`,
          4000,
        );

        return;
      }
    }

    try {
      this.setPasteDialogBusy(true);

      const sourceGroupId = clipboard.sourceGroupId;
      const targetGroupId = orchestratorStore.activeGroupId;

      if (overwrite) {
        if (isDir) {
          await deleteGroupDirectory(db, targetGroupId, targetPath).catch(
            () => undefined,
          );
        } else {
          await this.removePageAssignmentIfNeeded(db, targetPath);
          await deleteGroupFile(db, targetGroupId, targetPath).catch(
            () => undefined,
          );
        }
      }

      if (clipboard.type === "copy") {
        await copyGroupEntry(
          db,
          sourceGroupId,
          targetGroupId,
          sourcePath,
          targetPath,
        );
        showSuccess(`Copied "${name}" successfully`, 3000);
      } else {
        await moveGroupEntry(
          db,
          sourceGroupId,
          targetGroupId,
          sourcePath,
          targetPath,
        );
        showSuccess(`Moved "${name}" successfully`, 3000);
        filesUiStore.clearClipboard(); // Clear clipboard after successful move
      }

      orchestratorStore.syncHostWorkspaceToVM?.(targetGroupId);
      (orchestratorStore.orchestrator as any)?.folderSync?.notifyLocalChange?.(
        targetGroupId,
        targetPath,
      );
      if (clipboard.type === "cut" && sourceGroupId !== targetGroupId) {
        orchestratorStore.syncHostWorkspaceToVM?.(sourceGroupId);
        (
          orchestratorStore.orchestrator as any
        )?.folderSync?.notifyLocalChange?.(sourceGroupId, sourcePath);
      }
      await orchestratorStore.loadFiles(db);

      if (dialog instanceof HTMLDialogElement) {
        dialog.close();
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      showError(`Failed to paste: ${message}`, 6000);
    } finally {
      this.setPasteDialogBusy(false);
    }
  }

  async handleRenameEntry(db: ShadowClawDatabase) {
    const root = this.shadowRoot;
    if (!root || !this._pendingRenamePath || !this._pendingRenameName) {
      return;
    }

    if (this._isRenamingEntry) {
      return;
    }

    const dialog = root.querySelector(".files__rename-dialog");
    const input = root.querySelector(".files__rename-input");
    if (!(input instanceof HTMLInputElement)) {
      return;
    }

    const nextName = input.value.trim();
    const currentName = this._pendingRenameName;

    if (!nextName) {
      showWarning("Please enter a name", 3000);

      return;
    }

    if (nextName.includes("/") || nextName.includes("\\")) {
      showWarning("Use only a name, not a path", 3500);

      return;
    }

    if (nextName === currentName) {
      if (dialog instanceof HTMLDialogElement) {
        dialog.close();
      }

      this._resetPendingRename();

      return;
    }

    try {
      this.setRenameDialogBusy(true);

      await renameGroupEntry(
        db,
        orchestratorStore.activeGroupId,
        this._pendingRenamePath,
        nextName,
      );

      orchestratorStore.syncHostWorkspaceToVM?.(
        orchestratorStore.activeGroupId,
      );
      (orchestratorStore.orchestrator as any)?.folderSync?.notifyLocalChange?.(
        orchestratorStore.activeGroupId,
        this._pendingRenamePath,
      );
      await orchestratorStore.loadFiles(db);

      showSuccess(
        this._pendingRenameIsDirectory
          ? `Renamed folder: ${currentName} -> ${nextName}`
          : `Renamed file: ${currentName} -> ${nextName}`,
        3200,
      );

      if (dialog instanceof HTMLDialogElement) {
        dialog.close();
      }

      this._resetPendingRename();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      showError(`Failed to rename ${currentName}: ${message}`, 6000);
    } finally {
      this.setRenameDialogBusy(false);
    }
  }

  /**
   * Handle restore (upload and extract zip)
   */
  async handleRestore(db: ShadowClawDatabase, input: HTMLInputElement) {
    const files = input.files;
    if (!files || files.length === 0) {
      return;
    }

    const zipFile = files[0];
    if (!zipFile.name.endsWith(".zip")) {
      showWarning("Please select a .zip file", 3500);

      return;
    }

    const groupId = orchestratorStore.activeGroupId;

    const confirmed = await this.requestConfirmation({
      title: "Restore Files",
      message: "Restore from backup will replace all current files. Continue?",
      confirmLabel: "Restore",
      cancelLabel: "Cancel",
    });

    if (!confirmed) {
      input.value = "";

      return;
    }

    try {
      const btn = this.shadowRoot?.querySelector(".files__restore-btn");
      btn?.toggleAttribute("disabled", true);

      if (btn) {
        btn.textContent = "⏳";
      }

      await restoreAllGroupFilesFromZip(db, groupId, zipFile);
      orchestratorStore.syncHostWorkspaceToVM?.(groupId);

      input.value = "";

      await orchestratorStore.resetToRootFolder(db);
      await orchestratorStore.loadFiles(db);

      showSuccess("Files restored successfully", 3500);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);

      showError(`Failed to restore from backup: ${message}`, 6000);

      console.error("Restore error:", err);
    } finally {
      const btn = this.shadowRoot?.querySelector(".files__restore-btn");
      btn?.toggleAttribute("disabled", false);

      if (btn) {
        btn.textContent = "♻️ Restore";
      }
    }
  }

  async handleSyncVMToHost(db: ShadowClawDatabase) {
    const root = this.shadowRoot;
    const button = root?.querySelector(".files__sync-vm-btn");
    if (!(button instanceof HTMLButtonElement)) {
      return;
    }

    button.disabled = true;
    button.textContent = "Syncing...";

    try {
      orchestratorStore.syncVMWorkspaceToHost();
      // Give the worker a short moment to emit vm-workspace-synced.
      await new Promise((resolve) => setTimeout(resolve, 180));
      await orchestratorStore.loadFiles(db);
      showSuccess("Requested VM → host workspace sync", 2200);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      showError(`Failed to request VM → host sync: ${message}`, 5000);
    } finally {
      button.disabled = false;
      button.textContent = "VM → Host";
    }
  }

  async handleUpload(db: ShadowClawDatabase, input: HTMLInputElement) {
    const files = input.files;
    if (!files || files.length === 0) {
      return;
    }

    await this.uploadFileList(db, files);

    // Clear the input
    input.value = "";
  }

  async handleUploadFolderClick(
    db: ShadowClawDatabase,
    input: HTMLInputElement,
  ) {
    const picker = (window as any).showDirectoryPicker;
    if (typeof picker === "function") {
      try {
        const dirHandle: FileSystemDirectoryHandle = await picker();
        const payload = await extractFromDirectoryHandle(dirHandle);
        await this.uploadDroppedPayload(db, payload);
        return;
      } catch (err) {
        const name = (err as { name?: string } | null)?.name;
        if (name === "AbortError") {
          return;
        }
        if (name === "SecurityError" || name === "NotSupportedError") {
          input.click();
          return;
        }
        const message = err instanceof Error ? err.message : String(err);
        showError(`Failed to open folder: ${message}`, 5000);
        return;
      }
    }

    input.click();
  }

  async handleFolderInputUpload(
    db: ShadowClawDatabase,
    input: HTMLInputElement,
  ) {
    const files = input.files;
    if (!files || files.length === 0) {
      return;
    }

    const payload = extractFromRelativeFiles(files);
    input.value = "";
    await this.uploadDroppedPayload(db, payload);
  }

  async promptUploadConflict(
    fileName: string,
    existingNames: Set<string>,
    options?: {
      isDirectory?: boolean;
      existingIsDirectory?: boolean;
      targetDirLabel?: string;
    },
  ): Promise<
    | { action: "overwrite" }
    | { action: "merge" }
    | { action: "replace" }
    | { action: "rename"; name: string }
    | null
  > {
    const root = this.shadowRoot;
    if (!root) {
      return null;
    }

    const dialog = root.querySelector(".files__upload-conflict-dialog");
    const titleEl = root.querySelector(".files__upload-conflict-title");
    const messageEl = root.querySelector(".files__upload-conflict-message");
    const renameInput = root.querySelector(
      ".files__upload-conflict-rename-input",
    );
    const form = root.querySelector(".files__upload-conflict-form");
    const cancelBtn = root.querySelector(".files__upload-conflict-cancel");
    const mergeBtn = root.querySelector(".files__upload-conflict-merge");
    const overwriteBtn = root.querySelector(
      ".files__upload-conflict-overwrite",
    );

    if (
      !(dialog instanceof HTMLDialogElement) ||
      !(form instanceof HTMLFormElement) ||
      !(renameInput instanceof HTMLInputElement)
    ) {
      return null;
    }

    dialog.setAttribute("aria-describedby", "files-upload-conflict-message");

    const isDirectory = Boolean(options?.isDirectory);
    const existingIsDirectory = Boolean(options?.existingIsDirectory);
    const targetDirName =
      options?.targetDirLabel ||
      (orchestratorStore.currentPath === "."
        ? "Root"
        : orchestratorStore.currentPath);

    if (isDirectory) {
      if (existingIsDirectory) {
        if (titleEl instanceof HTMLElement) {
          titleEl.textContent = "Folder Already Exists";
        }
        if (messageEl instanceof HTMLElement) {
          messageEl.textContent = `Folder "${fileName}" already exists in "${targetDirName}". Choose Merge to combine contents, Replace to overwrite the existing folder, or enter a new name.`;
        }
        if (mergeBtn instanceof HTMLButtonElement) {
          mergeBtn.hidden = false;
        }
      } else {
        if (titleEl instanceof HTMLElement) {
          titleEl.textContent = "Name Conflict";
        }
        if (messageEl instanceof HTMLElement) {
          messageEl.textContent = `A file named "${fileName}" already exists in "${targetDirName}". Rename the folder or replace the existing file.`;
        }
        if (mergeBtn instanceof HTMLButtonElement) {
          mergeBtn.hidden = true;
        }
      }
      if (overwriteBtn instanceof HTMLButtonElement) {
        overwriteBtn.textContent = "Replace";
      }
      renameInput.value = suggestUniqueName(fileName, existingNames);
    } else {
      if (mergeBtn instanceof HTMLButtonElement) {
        mergeBtn.hidden = true;
      }
      if (overwriteBtn instanceof HTMLButtonElement) {
        overwriteBtn.textContent = "Overwrite";
      }
      if (existingIsDirectory) {
        if (titleEl instanceof HTMLElement) {
          titleEl.textContent = "Name Conflict";
        }
        if (messageEl instanceof HTMLElement) {
          messageEl.textContent = `A folder named "${fileName}" already exists in "${targetDirName}". Please rename or overwrite it.`;
        }
      } else {
        if (titleEl instanceof HTMLElement) {
          titleEl.textContent = "File Already Exists";
        }
        if (messageEl instanceof HTMLElement) {
          messageEl.textContent = `"${fileName}" already exists in "${targetDirName}". Please rename or choose to overwrite.`;
        }
      }
      renameInput.value = fileName;
    }

    return new Promise((resolve) => {
      let resolved = false;

      const cleanup = () => {
        form.removeEventListener("submit", handleSubmit);
        cancelBtn?.removeEventListener("click", handleCancel);
        mergeBtn?.removeEventListener("click", handleMerge);
        overwriteBtn?.removeEventListener("click", handleOverwrite);
        dialog.removeEventListener("cancel", handleCancel);
        dialog.removeEventListener("close", handleClose);
      };

      const finish = (
        result:
          | { action: "overwrite" }
          | { action: "merge" }
          | { action: "replace" }
          | { action: "rename"; name: string }
          | null,
      ) => {
        if (resolved) {
          return;
        }
        resolved = true;
        cleanup();
        if (typeof dialog.close === "function") {
          dialog.close();
        } else {
          dialog.removeAttribute("open");
        }
        resolve(result);
      };

      const handleSubmit = (event: Event) => {
        event.preventDefault();
        const nextName = renameInput.value.trim();
        if (!nextName) {
          showWarning("Please enter a name", 3000);
          return;
        }

        if (nextName.includes("/") || nextName.includes("\\")) {
          showWarning("Use only a name, not a path", 3500);
          return;
        }

        if (existingNames.has(nextName) || existingNames.has(`${nextName}/`)) {
          showWarning(
            `"${nextName}" already exists. Please choose a different name.`,
            4000,
          );
          renameInput.select();
          return;
        }

        finish({ action: "rename", name: nextName });
      };

      const handleMerge = (event: Event) => {
        event.preventDefault();
        finish({ action: "merge" });
      };

      const handleOverwrite = (event: Event) => {
        event.preventDefault();
        finish({ action: isDirectory ? "replace" : "overwrite" });
      };

      const handleCancel = (event: Event) => {
        event.preventDefault();
        finish(null);
      };

      const handleClose = () => {
        finish(null);
      };

      form.addEventListener("submit", handleSubmit);
      cancelBtn?.addEventListener("click", handleCancel);
      mergeBtn?.addEventListener("click", handleMerge);
      overwriteBtn?.addEventListener("click", handleOverwrite);
      dialog.addEventListener("cancel", handleCancel);
      dialog.addEventListener("close", handleClose);

      if (typeof dialog.showModal === "function") {
        dialog.showModal();
      } else {
        dialog.setAttribute("open", "");
      }
      renameInput.select();
    });
  }

  async removePageAssignmentsUnderPath(
    db: ShadowClawDatabase,
    folderPath: string,
  ): Promise<void> {
    const groupId = orchestratorStore.activeGroupId;
    const normalized = folderPath.replace(/\/+$/, "");
    const matches = orchestratorStore.pages.filter((page) => {
      return (
        page.groupId === groupId &&
        (page.path === normalized || page.path.startsWith(`${normalized}/`))
      );
    });

    for (const page of matches) {
      await orchestratorStore.removePage(db, page.path, groupId);
    }
  }

  async uploadDroppedPayload(
    db: ShadowClawDatabase,
    payload: ExtractedDropPayload,
  ) {
    const folders = payload.folders ?? [];
    const looseFiles = payload.files ?? [];
    const totalUnits =
      folders.reduce(
        (sum, folder) => sum + Math.max(1, folder.files.length),
        0,
      ) + looseFiles.length;

    if (totalUnits === 0) {
      if (payload.skippedCount > 0) {
        showWarning(
          `Skipped ${payload.skippedCount} unsafe entr${payload.skippedCount === 1 ? "y" : "ies"}`,
          4500,
        );
      }
      return;
    }

    const appendUlid = await getConfig(db, CONFIG_KEYS.FILES_UPLOAD_APPEND_ULID)
      .then((val) => isTruthyConfigValue(val, false))
      .catch(() => false);

    const groupId = orchestratorStore.activeGroupId;
    const currentPath = orchestratorStore.currentPath;
    const joinPath = (rel: string) =>
      currentPath === "." ? rel : `${currentPath}/${rel}`;

    filesUiStore.startUpload(totalUnits);

    const existingNames = new Set(orchestratorStore.files);
    const dirListingCache = new Map<string, Set<string>>();
    const getDirEntries = async (dirPath: string): Promise<Set<string>> => {
      const cached = dirListingCache.get(dirPath);
      if (cached) {
        return cached;
      }
      const listed = await listGroupFiles(db, groupId, dirPath).catch(
        () => [] as string[],
      );
      const set = new Set(listed);
      dirListingCache.set(dirPath, set);
      return set;
    };

    let completed = 0;
    let uploadedFolders = 0;
    let uploadedFolderFiles = 0;
    let uploadedLooseFiles = 0;

    try {
      for (const folder of folders) {
        const folderUnits = Math.max(1, folder.files.length);
        let targetFolderName = folder.name;
        const existingIsDirectory = existingNames.has(`${targetFolderName}/`);
        const existingIsFile = existingNames.has(targetFolderName);
        let isMerge = false;

        if (existingIsDirectory || existingIsFile) {
          const decision = await this.promptUploadConflict(
            targetFolderName,
            existingNames,
            {
              isDirectory: true,
              existingIsDirectory,
            },
          );
          if (!decision) {
            completed += folderUnits;
            filesUiStore.setUploadCompleted(completed);
            continue;
          }

          if (decision.action === "rename") {
            targetFolderName = decision.name;
          } else if (decision.action === "replace") {
            const targetPath = joinPath(targetFolderName);
            if (existingIsDirectory) {
              await deleteGroupDirectory(db, groupId, targetPath);
              await this.removePageAssignmentsUnderPath(db, targetPath);
            } else {
              await this.removePageAssignmentIfNeeded(db, targetPath);
              await deleteGroupFile(db, groupId, targetPath);
              existingNames.delete(targetFolderName);
            }
          } else if (decision.action === "merge") {
            isMerge = true;
          }
        }

        const rootFolderPath = joinPath(targetFolderName);
        await createGroupDirectory(db, groupId, rootFolderPath);
        for (const subdir of folder.subdirectories) {
          await createGroupDirectory(
            db,
            groupId,
            `${rootFolderPath}/${subdir}`,
          );
        }

        if (folder.files.length === 0) {
          completed += 1;
          filesUiStore.setUploadCompleted(completed);
        } else {
          for (const entry of folder.files) {
            const parts = entry.relativePath.split("/");
            const rawFileName = parts.pop() as string;
            const relDir = parts.join("/");
            const parentDirPath = relDir
              ? `${rootFolderPath}/${relDir}`
              : rootFolderPath;
            let finalFileName = rawFileName;

            if (isMerge) {
              const dirEntries = await getDirEntries(parentDirPath);
              const collidesDir = dirEntries.has(`${finalFileName}/`);
              const collidesFile = dirEntries.has(finalFileName);
              if (collidesDir || collidesFile) {
                const fileDecision = await this.promptUploadConflict(
                  finalFileName,
                  dirEntries,
                  {
                    isDirectory: false,
                    existingIsDirectory: collidesDir,
                    targetDirLabel: relDir
                      ? `${targetFolderName}/${relDir}`
                      : targetFolderName,
                  },
                );
                if (!fileDecision) {
                  completed += 1;
                  filesUiStore.setUploadCompleted(completed);
                  continue;
                }
                if (fileDecision.action === "rename") {
                  finalFileName = fileDecision.name;
                } else if (fileDecision.action === "overwrite") {
                  const conflictTarget = `${parentDirPath}/${finalFileName}`;
                  if (collidesDir) {
                    await deleteGroupDirectory(db, groupId, conflictTarget);
                    await this.removePageAssignmentsUnderPath(
                      db,
                      conflictTarget,
                    );
                    dirEntries.delete(`${finalFileName}/`);
                  } else {
                    await this.removePageAssignmentIfNeeded(db, conflictTarget);
                  }
                }
              }
              dirEntries.add(finalFileName);
            }

            await uploadGroupFile(
              db,
              groupId,
              `${parentDirPath}/${finalFileName}`,
              entry.file,
            );
            uploadedFolderFiles++;
            completed += 1;
            filesUiStore.setUploadCompleted(completed);
          }
        }

        existingNames.add(`${targetFolderName}/`);
        uploadedFolders++;
      }

      for (const file of looseFiles) {
        let filename = appendUlid ? `${ulid()}-${file.name}` : file.name;
        const collidesDir = existingNames.has(`${filename}/`);
        const collidesFile = existingNames.has(filename);

        if (collidesDir || collidesFile) {
          const decision = await this.promptUploadConflict(
            filename,
            existingNames,
            {
              isDirectory: false,
              existingIsDirectory: collidesDir,
            },
          );
          if (!decision) {
            completed += 1;
            filesUiStore.setUploadCompleted(completed);
            continue;
          }

          if (decision.action === "rename") {
            filename = decision.name;
          } else if (decision.action === "overwrite") {
            const targetPath = joinPath(filename);
            if (collidesDir) {
              await deleteGroupDirectory(db, groupId, targetPath);
              await this.removePageAssignmentsUnderPath(db, targetPath);
              existingNames.delete(`${filename}/`);
            } else {
              await this.removePageAssignmentIfNeeded(db, targetPath);
            }
          }
        }

        await uploadGroupFile(db, groupId, joinPath(filename), file);
        existingNames.add(filename);
        uploadedLooseFiles++;
        completed += 1;
        filesUiStore.setUploadCompleted(completed);
      }

      const anyUploaded = uploadedFolders > 0 || uploadedLooseFiles > 0;
      if (anyUploaded) {
        orchestratorStore.syncHostWorkspaceToVM?.(groupId);
        (
          orchestratorStore.orchestrator as any
        )?.folderSync?.notifyLocalChange?.(
          groupId,
          currentPath === "." ? "" : currentPath,
        );
      }
      await orchestratorStore.loadFiles(db);

      if (anyUploaded) {
        const parts: string[] = [];
        if (uploadedFolders > 0) {
          const folderLabel = `${uploadedFolders} folder${uploadedFolders === 1 ? "" : "s"}`;
          parts.push(
            uploadedFolderFiles > 0
              ? `${folderLabel} (${uploadedFolderFiles} file${uploadedFolderFiles === 1 ? "" : "s"})`
              : folderLabel,
          );
        }
        if (uploadedLooseFiles > 0) {
          parts.push(
            `${uploadedLooseFiles} file${uploadedLooseFiles === 1 ? "" : "s"}`,
          );
        }
        showSuccess(`Uploaded ${parts.join(" and ")}`, 3000);
      }

      if (payload.skippedCount > 0) {
        showWarning(
          `Skipped ${payload.skippedCount} unsafe entr${payload.skippedCount === 1 ? "y" : "ies"}`,
          4500,
        );
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      showError(`Failed to upload files: ${message}`, 6000);
      console.error("Upload error:", err);
    } finally {
      filesUiStore.resetUpload();
    }
  }

  async removePageAssignmentIfNeeded(
    db: ShadowClawDatabase,
    filePath: string,
  ): Promise<void> {
    const groupId = orchestratorStore.activeGroupId;
    const isSavedPage = orchestratorStore.pages.some((page) => {
      return page.groupId === groupId && page.path === filePath;
    });

    if (!isSavedPage) {
      return;
    }

    await orchestratorStore.removePage(db, filePath, groupId);
  }

  async requestConfirmation(options: {
    title: string;
    message: string;
    confirmLabel?: string;
    cancelLabel?: string;
  }): Promise<boolean> {
    const appShell = document.querySelector("shadow-claw") as any;
    if (appShell && typeof appShell.requestDialog === "function") {
      return await appShell.requestDialog({ mode: "confirm", ...options });
    }

    showWarning(options.message, 4500);

    return false;
  }

  async uploadFileList(db: ShadowClawDatabase, files: FileList | File[]) {
    const fileList: File[] = Array.from(files) as File[];
    if (fileList.length === 0) {
      return;
    }

    const appendUlid = await getConfig(db, CONFIG_KEYS.FILES_UPLOAD_APPEND_ULID)
      .then((val) => isTruthyConfigValue(val, false))
      .catch(() => false);

    const groupId = orchestratorStore.activeGroupId;
    const currentPath = orchestratorStore.currentPath;
    const count = fileList.length;

    filesUiStore.startUpload(count);

    const existingNames = new Set(orchestratorStore.files);
    let uploadedCount = 0;

    try {
      for (let i = 0; i < count; i++) {
        const file = fileList[i];
        let filename = appendUlid ? `${ulid()}-${file.name}` : file.name;

        const hasConflict =
          existingNames.has(filename) || existingNames.has(`${filename}/`);

        if (hasConflict) {
          const decision = await this.promptUploadConflict(
            filename,
            existingNames,
          );
          if (!decision) {
            filesUiStore.setUploadCompleted(i + 1);
            continue;
          }

          if (decision.action === "rename") {
            filename = decision.name;
          } else if (decision.action === "overwrite") {
            const targetPath =
              currentPath === "." ? filename : `${currentPath}/${filename}`;
            await this.removePageAssignmentIfNeeded(db, targetPath);
          }
        }

        const fullPath =
          currentPath === "." ? filename : `${currentPath}/${filename}`;

        await uploadGroupFile(db, groupId, fullPath, file);
        existingNames.add(filename);
        uploadedCount++;
        filesUiStore.setUploadCompleted(i + 1);
      }

      // Reload files
      if (uploadedCount > 0) {
        orchestratorStore.syncHostWorkspaceToVM?.(groupId);
        (
          orchestratorStore.orchestrator as any
        )?.folderSync?.notifyLocalChange?.(
          groupId,
          currentPath === "." ? "" : currentPath,
        );
      }
      await orchestratorStore.loadFiles(db);

      if (uploadedCount > 0) {
        showSuccess(
          `Uploaded ${uploadedCount} file${uploadedCount === 1 ? "" : "s"}`,
          3000,
        );
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);

      showError(`Failed to upload files: ${message}`, 6000);

      console.error("Upload error:", err);
    } finally {
      filesUiStore.resetUpload();
    }
  }

  private setupSharedFoldersPanel(db: ShadowClawDatabase): void {
    const panel = this.shadowRoot?.querySelector(
      ".files__shared-folders",
    ) as ShadowClawSharedFoldersPanel | null;
    if (!panel) {
      return;
    }

    panel.addEventListener("shared-folder-toggle-connect", async (event) => {
      const { folderId, connected } = (event as CustomEvent).detail as {
        folderId: string;
        connected: boolean;
      };
      const folderSync = (orchestratorStore.orchestrator as any)?.folderSync;
      const existing = await getSharedFolder(db, folderId);
      let updated = existing;
      if (folderSync && existing) {
        folderSync.registerFolder?.(existing);
        if (connected) {
          updated = (await folderSync.connect?.(folderId)) ?? existing;
          void folderSync.syncFolder?.(folderId);
        } else {
          updated = (await folderSync.disconnect?.(folderId)) ?? existing;
        }
      } else {
        updated = await setSharedFolderConnected(db, folderId, connected);
      }
      await this.refreshSharedFoldersPanel(db);
      if (updated) {
        showSuccess(
          `${connected ? "Connected" : "Disconnected"} "${updated.name}"`,
          2500,
        );
      }
    });

    panel.addEventListener("shared-folder-sync", async (event) => {
      const { folderId } = (event as CustomEvent).detail as {
        folderId: string;
      };
      const folder = await getSharedFolder(db, folderId);
      if (!folder || !folder.connected) {
        return;
      }
      const folderSync = (orchestratorStore.orchestrator as any)?.folderSync;
      if (folderSync) {
        folderSync.registerFolder?.(folder);
        await folderSync.syncFolder?.(folderId);
      } else {
        await upsertSharedFolder(db, {
          ...folder,
          syncState: "syncing",
          lastSyncAt: Date.now(),
        });
      }
      await this.refreshSharedFoldersPanel(db);
      showSuccess(`Sync requested for "${folder.name}"`, 2500);
    });

    panel.addEventListener("shared-folder-share", async (event) => {
      const { folderId } = (event as CustomEvent).detail as {
        folderId: string;
      };
      const folder = await getSharedFolder(db, folderId);
      if (!folder) {
        return;
      }
      await this.handleShareFolder(db, folder.localPath, folder.name, folderId);
    });

    panel.addEventListener("shared-folder-resolve-conflict", async (event) => {
      const { folderId, path, resolution } = (event as CustomEvent).detail as {
        folderId: string;
        path: string;
        resolution: "keep-local" | "keep-remote" | "keep-both";
      };
      const folder = await getSharedFolder(db, folderId);
      if (!folder) {
        return;
      }
      const folderSync = (orchestratorStore.orchestrator as any)?.folderSync;
      if (folderSync) {
        folderSync.registerFolder?.(folder);
        await folderSync.resolveConflict?.(folderId, path, resolution);
      } else {
        const remaining = folder.conflicts.filter((c) => c.path !== path);
        await upsertSharedFolder(db, {
          ...folder,
          conflicts: remaining,
          syncState: remaining.length > 0 ? "conflict" : "idle",
        });
      }
      await this.refreshSharedFoldersPanel(db);
      await orchestratorStore.loadFiles(db);
      showSuccess(`Resolved conflict on ${path} (${resolution})`, 2500);
    });

    panel.addEventListener("shared-folder-set-policy", async (event) => {
      const { folderId, conflictPolicy } = (event as CustomEvent).detail as {
        folderId: string;
        conflictPolicy: SharedFolderConflictPolicy;
      };
      const folder = await getSharedFolder(db, folderId);
      if (!folder) {
        return;
      }
      const folderSync = (orchestratorStore.orchestrator as any)?.folderSync;
      if (folderSync) {
        folderSync.registerFolder?.(folder);
        await folderSync.setConflictPolicy?.(folderId, conflictPolicy);
      } else {
        await upsertSharedFolder(db, {
          ...folder,
          conflictPolicy,
        });
      }
      await this.refreshSharedFoldersPanel(db);
      showSuccess(`Updated conflict policy for "${folder.name}"`, 2500);
    });

    panel.addEventListener(
      "shared-folder-load-conflict-diffs",
      async (event) => {
        const { folderId } = (event as CustomEvent).detail as {
          folderId: string;
        };
        const folder = await getSharedFolder(db, folderId);
        if (!folder || !folder.conflicts.length) {
          return;
        }
        const folderSync = (orchestratorStore.orchestrator as any)?.folderSync;
        const nextDiffs: Record<string, any> = { ...panel.conflictDiffs };
        for (const conflict of folder.conflicts) {
          const key = `${folderId}:${conflict.path}`;
          if (folderSync?.getConflictDiff) {
            folderSync.registerFolder?.(folder);
            const snap = await folderSync.getConflictDiff(
              folderId,
              conflict.path,
            );
            if (snap) {
              nextDiffs[key] = snap;
              continue;
            }
          }
          nextDiffs[key] = {
            path: conflict.path,
            conflictCopyPath: conflict.conflictCopyPath,
            localSha256: conflict.localSha256,
            remoteSha256: conflict.remoteSha256,
            status: "unavailable",
          };
        }
        panel.conflictDiffs = nextDiffs;
      },
    );

    panel.addEventListener("shared-folder-open", async (event) => {
      const { localPath } = (event as CustomEvent).detail as {
        localPath: string;
      };
      if (localPath) {
        if (typeof orchestratorStore.setCurrentPath === "function") {
          await orchestratorStore.setCurrentPath(db, localPath);
        } else {
          await orchestratorStore.navigateIntoFolder(db, localPath);
        }
      }
    });

    panel.addEventListener("shared-folder-unshare", async (event) => {
      const { folderId } = (event as CustomEvent).detail as {
        folderId: string;
      };
      const folder = await getSharedFolder(db, folderId);
      if (!folder) {
        return;
      }

      const confirmed = await this.requestConfirmation({
        title: "Unshare Folder",
        message: `Stop sharing "${folder.name}" (${folder.localPath})? Syncing will stop and it will be removed from Shared Folders. Your local files will not be deleted.`,
        confirmLabel: "Unshare",
        cancelLabel: "Cancel",
      });
      if (!confirmed) {
        return;
      }

      const folderSync = (orchestratorStore.orchestrator as any)?.folderSync;
      if (folderSync) {
        folderSync.registerFolder?.(folder);
        await folderSync.unshare?.(folderId);
      }
      const removed = await deleteSharedFolder(db, folderId);
      if (!removed && !folderSync) {
        return;
      }

      await this.refreshSharedFoldersPanel(db);
      panel.announce(`Unshared ${folder.name}. Local files were kept.`);
      document.dispatchEvent(
        new CustomEvent("shadow-claw-shared-folders-changed", {
          detail: { folderId, removed: true },
          bubbles: true,
          composed: true,
        }),
      );
      showSuccess(`Unshared "${folder.name}" — local files kept`, 3000);
    });
  }

  private async refreshSharedFoldersPanel(
    db: ShadowClawDatabase,
  ): Promise<void> {
    const panel = this.shadowRoot?.querySelector(
      ".files__shared-folders",
    ) as ShadowClawSharedFoldersPanel | null;
    if (!panel) {
      return;
    }
    try {
      const folders = await getSharedFolders(db);
      panel.folders = folders;
    } catch {
      panel.folders = [];
    }
  }

  private async handleShareFolder(
    db: ShadowClawDatabase,
    localPath: string,
    name: string,
    existingFolderId?: string,
  ): Promise<void> {
    try {
      const orchestrator = orchestratorStore.orchestrator as any;
      const storageGroupId =
        orchestratorStore.activeGroupId || DEFAULT_GROUP_ID;

      const existing = existingFolderId
        ? await getSharedFolder(db, existingFolderId)
        : (await getSharedFolders(db)).find((f) => f.localPath === localPath);

      const scope =
        storageGroupId.startsWith("peer:") || storageGroupId.startsWith("room:")
          ? storageGroupId
          : existing?.folderId
            ? `shared:${existing.folderId}`
            : "";

      let folder =
        existing ??
        (await createSharedFolderRecord(db, {
          name,
          scope: scope || "",
          localPath,
          storageGroupId,
          connected: true,
        }));

      if (!folder.storageGroupId) {
        folder = await upsertSharedFolder(db, {
          ...folder,
          storageGroupId,
        });
      }

      orchestrator?.folderSync?.registerFolder?.(folder);

      let myPeerId = "";
      let cfg: ReturnType<typeof getPeerJsConfig> | null = null;
      if (orchestrator?.peerjs) {
        try {
          cfg = getPeerJsConfig(orchestrator);
          myPeerId = (cfg.myPeerId || "").trim();
          if (!myPeerId) {
            myPeerId = ulid().toLowerCase();
            await configurePeerJs(
              orchestrator,
              db,
              myPeerId,
              cfg.trustedPeerIds,
              cfg.serverHost,
              cfg.serverPort,
              cfg.serverPath,
              cfg.serverSecure,
            );
          }
          if (!cfg.enabled) {
            await setChannelEnabled(orchestrator, db, "peerjs", true);
          }
        } catch {
          // Gracefully continue in isolated/offline environments
        }
      }

      const inviteSecret = generateInviteSecret();
      const bundle: PeerInviteBundle = {
        v: 1,
        type: "folder",
        id: folder.folderId,
        ...(myPeerId ? { host: myPeerId } : {}),
        name: folder.name,
        k: inviteSecret,
      };

      if (myPeerId && orchestrator?.peerjs) {
        try {
          const sessionKey = await derivePeerSessionKey({
            hostPeerId: myPeerId,
            inviteKey: inviteSecret,
          });
          const keyId = await computePeerInviteKeyId(inviteSecret);
          orchestrator.peerjs.registerPendingInviteSessionKey?.(
            keyId,
            sessionKey,
          );
          const mrState = orchestrator.peerjs.getMultiRendezvousConfig?.();
          if (mrState?.enabled) {
            if (mrState.trackers?.length > 0) {
              bundle.wt = mrState.trackers.slice(0, 6);
            }
            if (mrState.relays?.length > 0) {
              bundle.nostr = mrState.relays.slice(0, 6);
            }
            void orchestrator.peerjs.registerRendezvousTopic?.(
              myPeerId,
              roomKeyToSecretString(sessionKey),
            );
          }
        } catch {
          // Gracefully continue if WebCrypto is unavailable
        }

        try {
          const identity = await getOrCreateBrowserPeerIdentity("ecdsa-p384");
          if (identity?.publicKey && identity?.alg) {
            bundle.pubkey = identity.publicKey;
            bundle.alg = identity.alg;
          }
        } catch {
          // Gracefully continue if identity keystore is unavailable
        }

        if (cfg?.serverHost) {
          bundle.server = {
            host: cfg.serverHost,
            ...(cfg.serverPort ? { port: cfg.serverPort } : {}),
            ...(cfg.serverPath ? { path: cfg.serverPath } : {}),
            secure: cfg.serverSecure,
          };
        }

        if ((cfg?.iceServers?.length ?? 0) > 0) {
          try {
            const shareIceRaw = await getConfig(
              db,
              CONFIG_KEYS.PEERJS_SHARE_ICE_IN_JOIN,
            );
            if (isTruthyConfigValue(shareIceRaw, false)) {
              bundle.ice = cfg!.iceServers.slice(0, 8);
            }
          } catch {
            // ignore config lookup failure
          }
        }

        if (
          cfg &&
          cfg.trustedPeerIds.length > 0 &&
          orchestrator.peerjs.inviteTokens?.issueToken
        ) {
          const issued = orchestrator.peerjs.inviteTokens.issueToken({
            scope: "folder",
            targetId: folder.folderId,
          });
          bundle.token = issued.token;
        }
      }

      const baseUrl =
        typeof window !== "undefined" && window.location?.origin
          ? `${window.location.origin}${window.location.pathname}`
          : "https://xt-ml.github.io/shadow-claw/";
      const shareUrl = await buildPeerInviteUrl(baseUrl, bundle);

      try {
        await navigator.clipboard?.writeText?.(shareUrl);
      } catch {
        // Clipboard permission unavailable
      }

      const groupId = orchestratorStore.activeGroupId;
      if (groupId.startsWith("peer:") || groupId.startsWith("room:")) {
        orchestrator?.router?.send?.(
          groupId,
          `Shared folder "${folder.name}": ${shareUrl}`,
        );
      }

      await this.refreshSharedFoldersPanel(db);
      document.dispatchEvent(
        new CustomEvent("shadow-claw-shared-folders-changed", {
          detail: { folderId: folder.folderId },
          bubbles: true,
          composed: true,
        }),
      );
      showSuccess(`Shared folder "${folder.name}" — invite link ready`, 3000);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      showError(`Failed to share folder "${name}": ${message}`, 5000);
    }
  }

  _resetPendingRename() {
    this._pendingRenamePath = null;
    this._pendingRenameName = null;
    this._pendingRenameIsDirectory = false;
  }
}

defineElement(elementName, ShadowClawFiles);
