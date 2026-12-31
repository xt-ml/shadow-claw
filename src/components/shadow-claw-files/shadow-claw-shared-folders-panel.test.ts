import { jest } from "@jest/globals";
import type { SharedFolderMeta } from "../../db/shared-folders.js";
import { ShadowClawSharedFoldersPanel } from "./shadow-claw-shared-folders-panel.js";

function makeFolder(
  overrides: Partial<SharedFolderMeta> = {},
): SharedFolderMeta {
  return {
    folderId: "fld-1",
    name: "Design Specs",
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
    totalFiles: 8,
    totalBytes: 12288,
    conflicts: [],
    createdAt: 1,
    updatedAt: 2,
    ...overrides,
  };
}

describe("<shadow-claw-shared-folders-panel>", () => {
  let panel: ShadowClawSharedFoldersPanel;

  beforeEach(() => {
    panel = new ShadowClawSharedFoldersPanel();
    document.body.appendChild(panel);
  });

  afterEach(() => {
    panel.remove();
  });

  it("hides itself when there are no shared folders", () => {
    panel.folders = [];
    const section = panel.shadowRoot?.querySelector("section");
    expect(section?.hasAttribute("hidden")).toBe(true);
  });

  it("renders accessible region, status badges, peer count, and connect toggle", () => {
    panel.folders = [
      makeFolder({ syncState: "syncing" }),
      makeFolder({
        folderId: "fld-2",
        name: "Read-Only Assets",
        mode: "read-only",
        connected: false,
        syncState: "disconnected",
      }),
    ];

    const section = panel.shadowRoot?.querySelector(
      'section[role="region"][aria-label="Shared folders"]',
    );
    expect(section).not.toBeNull();
    expect(section?.hasAttribute("hidden")).toBe(false);

    const rows = panel.shadowRoot?.querySelectorAll(".sf-panel__item") ?? [];
    expect(rows).toHaveLength(2);

    expect(rows[0].textContent).toContain("Design Specs");
    expect(rows[0].textContent).toContain("Syncing");
    expect(rows[0].textContent).toContain("1 peer");

    const toggle1 = rows[0].querySelector(
      'button[data-action="toggle-connect"]',
    ) as HTMLButtonElement;
    expect(toggle1.getAttribute("aria-pressed")).toBe("true");
    expect(toggle1.textContent).toContain("Disconnect");

    const sync1 = rows[0].querySelector(
      'button[data-action="sync"]',
    ) as HTMLButtonElement;
    expect(sync1.disabled).toBe(false);

    expect(rows[1].textContent).toContain("Read-only");
    expect(rows[1].textContent).toContain("Disconnected");
    const toggle2 = rows[1].querySelector(
      'button[data-action="toggle-connect"]',
    ) as HTMLButtonElement;
    expect(toggle2.getAttribute("aria-pressed")).toBe("false");
    expect(toggle2.textContent).toContain("Connect");

    const sync2 = rows[1].querySelector(
      'button[data-action="sync"]',
    ) as HTMLButtonElement;
    expect(sync2.disabled).toBe(true);
  });

  it("dispatches toggle-connect, sync, share, and open custom events and announces status", () => {
    const events: Array<{ type: string; detail: any }> = [];
    for (const type of [
      "shared-folder-toggle-connect",
      "shared-folder-sync",
      "shared-folder-share",
      "shared-folder-open",
    ]) {
      panel.addEventListener(type, (e) => {
        events.push({ type, detail: (e as CustomEvent).detail });
      });
    }

    panel.folders = [makeFolder()];

    (
      panel.shadowRoot?.querySelector(
        'button[data-action="toggle-connect"]',
      ) as HTMLButtonElement
    ).click();
    (
      panel.shadowRoot?.querySelector(
        'button[data-action="sync"]',
      ) as HTMLButtonElement
    ).click();
    (
      panel.shadowRoot?.querySelector(
        'button[data-action="share"]',
      ) as HTMLButtonElement
    ).click();
    (
      panel.shadowRoot?.querySelector(
        'button[data-action="open"]',
      ) as HTMLButtonElement
    ).click();

    expect(events).toEqual([
      {
        type: "shared-folder-toggle-connect",
        detail: { folderId: "fld-1", connected: false },
      },
      { type: "shared-folder-sync", detail: { folderId: "fld-1" } },
      { type: "shared-folder-share", detail: { folderId: "fld-1" } },
      {
        type: "shared-folder-open",
        detail: { folderId: "fld-1", localPath: "specs" },
      },
    ]);

    const status = panel.shadowRoot?.querySelector('[role="status"]');
    expect(status?.textContent?.length).toBeGreaterThan(0);
  });

  it("opens Peers & Conflicts dialog, resolves conflicts, and restores focus on close", () => {
    const resolveSpy = jest.fn();
    panel.addEventListener("shared-folder-resolve-conflict", (e) => {
      resolveSpy((e as CustomEvent).detail);
    });

    panel.folders = [
      makeFolder({
        syncState: "conflict",
        conflicts: [
          {
            path: "notes/plan.md",
            localSha256: "aaa111",
            remoteSha256: "bbb222",
            remotePeerId: "alice",
            detectedAt: Date.now(),
          },
        ],
      }),
    ];

    const trigger = panel.shadowRoot?.querySelector(
      'button[data-action="conflicts"]',
    ) as HTMLButtonElement;
    expect(trigger.textContent).toContain("1 conflict");
    const focusSpy = jest.spyOn(trigger, "focus");
    trigger.focus();
    trigger.click();

    const dialog = panel.shadowRoot?.querySelector(
      "dialog.sf-panel__dialog",
    ) as HTMLDialogElement;
    expect(dialog).not.toBeNull();
    expect(dialog.textContent).toContain("Alice");
    expect(dialog.textContent).toContain("notes/plan.md");

    const keepLocalBtn = dialog.querySelector(
      'button[data-resolution="keep-local"]',
    ) as HTMLButtonElement;
    const keepRemoteBtn = dialog.querySelector(
      'button[data-resolution="keep-remote"]',
    ) as HTMLButtonElement;
    const keepBothBtn = dialog.querySelector(
      'button[data-resolution="keep-both"]',
    ) as HTMLButtonElement;

    keepLocalBtn.click();
    keepRemoteBtn.click();
    keepBothBtn.click();

    expect(resolveSpy).toHaveBeenNthCalledWith(1, {
      folderId: "fld-1",
      path: "notes/plan.md",
      resolution: "keep-local",
    });
    expect(resolveSpy).toHaveBeenNthCalledWith(2, {
      folderId: "fld-1",
      path: "notes/plan.md",
      resolution: "keep-remote",
    });
    expect(resolveSpy).toHaveBeenNthCalledWith(3, {
      folderId: "fld-1",
      path: "notes/plan.md",
      resolution: "keep-both",
    });

    const closeBtn = dialog.querySelector(
      'button[data-action="close-dialog"]',
    ) as HTMLButtonElement;
    closeBtn.click();
    expect(dialog.hasAttribute("open")).toBe(false);
    expect(focusSpy).toHaveBeenCalledTimes(2);
  });

  it("renders Unshare danger button, dispatches shared-folder-unshare, and clears stale dialog state", () => {
    const unshareSpy = jest.fn();
    panel.addEventListener("shared-folder-unshare", (e) => {
      unshareSpy((e as CustomEvent).detail);
    });

    panel.folders = [makeFolder()];

    const unshareBtn = panel.shadowRoot?.querySelector(
      'button[data-action="unshare"]',
    ) as HTMLButtonElement;
    expect(unshareBtn).not.toBeNull();
    expect(unshareBtn.classList.contains("sf-panel__btn--danger")).toBe(true);
    expect(unshareBtn.getAttribute("aria-label")).toBe("Unshare Design Specs");

    unshareBtn.click();
    expect(unshareSpy).toHaveBeenCalledWith({
      folderId: "fld-1",
      name: "Design Specs",
      localPath: "specs",
    });

    // Open Peers & Conflicts dialog then clear folders (simulating unshare removal)
    const conflictsBtn = panel.shadowRoot?.querySelector(
      'button[data-action="conflicts"]',
    ) as HTMLButtonElement;
    conflictsBtn.click();
    expect(
      panel.shadowRoot?.querySelector("dialog.sf-panel__dialog"),
    ).not.toBeNull();

    expect(() => {
      panel.folders = [];
    }).not.toThrow();

    const section = panel.shadowRoot?.querySelector("section");
    expect(section?.hasAttribute("hidden")).toBe(true);
  });

  it("emits conflict policy changes and renders inline diffs (plus binary fallback) without closing the dialog", () => {
    const policySpy = jest.fn();
    const loadDiffsSpy = jest.fn();
    panel.addEventListener("shared-folder-set-policy", (e) => {
      policySpy((e as CustomEvent).detail);
    });
    panel.addEventListener("shared-folder-load-conflict-diffs", (e) => {
      loadDiffsSpy((e as CustomEvent).detail);
    });

    panel.folders = [
      makeFolder({
        syncState: "conflict",
        conflictPolicy: "keep-both",
        conflicts: [
          {
            path: "NEATO",
            localSha256: "aaaa1111bbbb2222",
            remoteSha256: "cccc3333dddd4444",
            remotePeerId: "alice",
            conflictCopyPath: "NEATO.conflict-alice-1",
            detectedAt: Date.now(),
          },
          {
            path: "logo.png",
            localSha256: "1111222233334444",
            remoteSha256: "5555666677778888",
            remotePeerId: "alice",
            conflictCopyPath: "logo.conflict-alice-1.png",
            detectedAt: Date.now(),
          },
        ],
      }),
    ];

    const trigger = panel.shadowRoot?.querySelector(
      'button[data-action="conflicts"]',
    ) as HTMLButtonElement;
    trigger.click();

    expect(loadDiffsSpy).toHaveBeenCalledWith({ folderId: "fld-1" });

    const dialog = panel.shadowRoot?.querySelector(
      "dialog.sf-panel__dialog",
    ) as HTMLDialogElement;
    expect(dialog.hasAttribute("open")).toBe(true);

    const select = dialog.querySelector(
      'select[data-action="conflict-policy"]',
    ) as HTMLSelectElement;
    expect(select).not.toBeNull();
    select.value = "auto-merge";
    select.dispatchEvent(new Event("change"));
    expect(policySpy).toHaveBeenCalledWith({
      folderId: "fld-1",
      conflictPolicy: "auto-merge",
    });

    // Updating conflictDiffs renders inline lines without closing the dialog
    panel.conflictDiffs = {
      "fld-1:NEATO": {
        path: "NEATO",
        conflictCopyPath: "NEATO.conflict-alice-1",
        localSha256: "aaaa1111bbbb2222",
        remoteSha256: "cccc3333dddd4444",
        localBytes: 8,
        remoteBytes: 14,
        status: "ready",
        diff: {
          removed: 1,
          added: 1,
          unchanged: 0,
          truncated: false,
          lines: [
            { type: "removed", text: "AHH YEAH" },
            { type: "added", text: "AHH YEAH !!!!!" },
          ],
        },
      },
      "fld-1:logo.png": {
        path: "logo.png",
        localSha256: "1111222233334444",
        remoteSha256: "5555666677778888",
        localBytes: 1024,
        remoteBytes: 2048,
        status: "binary",
      },
    };

    expect(panel.shadowRoot?.querySelector("dialog.sf-panel__dialog")).toBe(
      dialog,
    );
    expect(dialog.hasAttribute("open")).toBe(true);
    expect(dialog.textContent).toContain("AHH YEAH");
    expect(dialog.textContent).toContain("AHH YEAH !!!!!");
    expect(
      dialog.querySelector(".sf-panel__diff-line--removed"),
    ).not.toBeNull();
    expect(dialog.querySelector(".sf-panel__diff-line--added")).not.toBeNull();
    expect(dialog.textContent).toContain("Binary or large file");
  });
});
