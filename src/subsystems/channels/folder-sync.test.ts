import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { MemoryDirectoryHandle } from "../../storage/memory-storage.js";
import { NodeFsDirectoryHandle } from "../../storage/node-fs-handle.js";
import type { SharedFolderMeta } from "../../db/shared-folders.js";
import { FOLDER_METHOD } from "./peer-protocol.js";
import {
  FolderSyncManager,
  computeThreeWayDiff,
  createDirectoryHandleStorageAdapter,
  isSafeSharedRelativePath,
  shouldIgnorePath,
  type FolderSyncTransport,
} from "./folder-sync.js";

function makeFolder(
  overrides: Partial<SharedFolderMeta> = {},
): SharedFolderMeta {
  const now = Date.now();
  return {
    folderId: "fld-1",
    name: "Shared Notes",
    scope: "peer:peer-b",
    localPath: "shared",
    connected: true,
    mode: "read-write",
    conflictPolicy: "keep-both",
    ignorePatterns: [".git/**", ".shadowclaw-sync/**", "*.tmp"],
    peers: [{ peerId: "peer-b", mode: "read-write", lastSeenAt: now }],
    syncState: "idle",
    conflicts: [],
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function createPairedManagers(
  handleA: FileSystemDirectoryHandle,
  handleB: FileSystemDirectoryHandle,
  folderA: SharedFolderMeta,
  folderB: SharedFolderMeta,
) {
  let mgrA!: FolderSyncManager;
  let mgrB!: FolderSyncManager;

  const transportA: FolderSyncTransport = {
    myPeerId: "peer-a",
    sendFolderMessage: (peerId, method, params) => {
      if (peerId === "peer-b") {
        void mgrB.handleNotification("peer-a", method, params);
        return true;
      }
      return false;
    },
    broadcastToScope: (_scope, method, params) => {
      void mgrB.handleNotification("peer-a", method, params);
      return true;
    },
  };

  const transportB: FolderSyncTransport = {
    myPeerId: "peer-b",
    sendFolderMessage: (peerId, method, params) => {
      if (peerId === "peer-a") {
        void mgrA.handleNotification("peer-b", method, params);
        return true;
      }
      return false;
    },
    broadcastToScope: (_scope, method, params) => {
      void mgrA.handleNotification("peer-b", method, params);
      return true;
    },
  };

  mgrA = new FolderSyncManager({
    transport: transportA,
    storage: createDirectoryHandleStorageAdapter(handleA),
    initialFolders: [folderA],
  });
  mgrB = new FolderSyncManager({
    transport: transportB,
    storage: createDirectoryHandleStorageAdapter(handleB),
    initialFolders: [folderB],
  });

  return { mgrA, mgrB };
}

async function flushAsync() {
  for (let i = 0; i < 15; i++) {
    await new Promise((r) => setTimeout(r, 5));
  }
}

describe("folder-sync", () => {
  it("validates relative paths and filters ignorePatterns", () => {
    expect(isSafeSharedRelativePath("docs/readme.md")).toBe(true);
    expect(isSafeSharedRelativePath("../secret.txt")).toBe(false);
    expect(isSafeSharedRelativePath("/etc/passwd")).toBe(false);
    expect(isSafeSharedRelativePath(".shadowclaw-sync/state.json")).toBe(false);
    expect(isSafeSharedRelativePath("")).toBe(false);

    const patterns = [".git/**", ".shadowclaw-sync/**", "*.tmp"];
    expect(shouldIgnorePath(".git/config", patterns)).toBe(true);
    expect(shouldIgnorePath(".shadowclaw-sync/manifest.json", patterns)).toBe(
      true,
    );
    expect(shouldIgnorePath("draft.tmp", patterns)).toBe(true);
    expect(shouldIgnorePath("notes/hello.md", patterns)).toBe(false);
  });

  it("computes 3-way diffs with tombstones and concurrent conflicts", () => {
    const base = {
      "same.txt": { path: "same.txt", sha256: "h1", size: 1, mtime: 1, rev: 1 },
      "del.txt": { path: "del.txt", sha256: "h2", size: 1, mtime: 1, rev: 1 },
      "both.txt": { path: "both.txt", sha256: "h3", size: 1, mtime: 1, rev: 1 },
    };
    const local = {
      "same.txt": { path: "same.txt", sha256: "h1", size: 1, mtime: 1, rev: 1 },
      "del.txt": { path: "del.txt", sha256: "h2", size: 1, mtime: 1, rev: 1 },
      "both.txt": {
        path: "both.txt",
        sha256: "h3-local",
        size: 2,
        mtime: 5,
        rev: 2,
      },
    };
    const remote = {
      "same.txt": { path: "same.txt", sha256: "h1", size: 1, mtime: 1, rev: 1 },
      "del.txt": {
        path: "del.txt",
        sha256: "",
        size: 0,
        mtime: 6,
        rev: 2,
        deleted: true,
      },
      "both.txt": {
        path: "both.txt",
        sha256: "h3-remote",
        size: 2,
        mtime: 6,
        rev: 2,
      },
      "new.txt": { path: "new.txt", sha256: "h4", size: 3, mtime: 6, rev: 1 },
    };

    const diff = computeThreeWayDiff(base, local, remote);
    expect(diff.toPull.map((e) => e.path)).toEqual(["new.txt"]);
    expect(diff.toDeleteLocal).toEqual(["del.txt"]);
    expect(diff.conflicts.map((c) => c.path)).toEqual(["both.txt"]);
  });

  it("syncs end-to-end across MemoryDirectoryHandle (OPFS-like) and respects connect/disconnect", async () => {
    const memA = new MemoryDirectoryHandle(
      "a",
    ) as unknown as FileSystemDirectoryHandle;
    const memB = new MemoryDirectoryHandle(
      "b",
    ) as unknown as FileSystemDirectoryHandle;
    const { mgrA, mgrB } = createPairedManagers(
      memA,
      memB,
      makeFolder({ scope: "peer:peer-b" }),
      makeFolder({
        scope: "peer:peer-a",
        peers: [
          { peerId: "peer-a", mode: "read-write", lastSeenAt: Date.now() },
        ],
      }),
    );

    const storeA = createDirectoryHandleStorageAdapter(memA);
    const storeB = createDirectoryHandleStorageAdapter(memB);
    await storeA.writeFile(
      "shared",
      "hello.md",
      new TextEncoder().encode("Hello P2P"),
    );
    await storeA.writeFile(
      "shared",
      ".git/config",
      new TextEncoder().encode("ignored"),
    );

    await mgrA.syncFolder("fld-1");
    await flushAsync();

    const pulled = await storeB.readFile("shared", "hello.md");
    expect(new TextDecoder().decode(pulled)).toBe("Hello P2P");
    await expect(storeB.readFile("shared", ".git/config")).rejects.toThrow();

    // Disconnect B -> offline edit on A must not sync to B while disconnected
    await mgrB.disconnect("fld-1");
    await storeA.writeFile(
      "shared",
      "offline.md",
      new TextEncoder().encode("While paused"),
    );
    await mgrA.syncFolder("fld-1");
    await flushAsync();
    await expect(storeB.readFile("shared", "offline.md")).rejects.toThrow();
    // Existing local file remains intact on B
    expect(
      new TextDecoder().decode(await storeB.readFile("shared", "hello.md")),
    ).toBe("Hello P2P");

    // Reconnect B -> delta syncs offline.md cleanly
    await mgrB.connect("fld-1");
    await mgrB.syncFolder("fld-1");
    await flushAsync();
    expect(
      new TextDecoder().decode(await storeB.readFile("shared", "offline.md")),
    ).toBe("While paused");
  });

  it("handles conflicts with keep-both and manual resolution, and rejects corrupted blobs", async () => {
    const tempA = mkdtempSync(path.join(os.tmpdir(), "sc-sync-a-"));
    const tempB = mkdtempSync(path.join(os.tmpdir(), "sc-sync-b-"));
    try {
      const nodeA = new NodeFsDirectoryHandle(
        tempA,
      ) as unknown as FileSystemDirectoryHandle;
      const nodeB = new NodeFsDirectoryHandle(
        tempB,
      ) as unknown as FileSystemDirectoryHandle;
      const { mgrA, mgrB } = createPairedManagers(
        nodeA,
        nodeB,
        makeFolder({ scope: "peer:peer-b", conflictPolicy: "keep-both" }),
        makeFolder({
          scope: "peer:peer-a",
          conflictPolicy: "keep-both",
          peers: [
            { peerId: "peer-a", mode: "read-write", lastSeenAt: Date.now() },
          ],
        }),
      );

      const storeA = createDirectoryHandleStorageAdapter(nodeA);
      const storeB = createDirectoryHandleStorageAdapter(nodeB);

      // Initial sync
      await storeA.writeFile(
        "shared",
        "doc.txt",
        new TextEncoder().encode("v1"),
      );
      await mgrA.syncFolder("fld-1");
      await flushAsync();
      expect(
        new TextDecoder().decode(await storeB.readFile("shared", "doc.txt")),
      ).toBe("v1");

      // Concurrent edit on both sides (distinct lengths to avoid same-ms FS mtime collision)
      await storeA.writeFile(
        "shared",
        "doc.txt",
        new TextEncoder().encode("from-A-v2"),
      );
      await storeB.writeFile(
        "shared",
        "doc.txt",
        new TextEncoder().encode("from-B-concurrent-edit"),
      );
      await mgrA.syncFolder("fld-1");
      await mgrB.syncFolder("fld-1");
      await flushAsync();

      const folderB = mgrB.getFolder("fld-1")!;
      expect(folderB.conflicts.length).toBeGreaterThanOrEqual(1);
      expect(folderB.conflicts[0].path).toBe("doc.txt");

      // Local doc.txt preserved on B, plus conflict copy written
      expect(
        new TextDecoder().decode(await storeB.readFile("shared", "doc.txt")),
      ).toBe("from-B-concurrent-edit");
      const entriesB = await storeB.listFiles("shared");
      expect(entriesB.some((e) => e.path.startsWith("doc.conflict-"))).toBe(
        true,
      );

      // Resolve conflict explicitly
      await mgrB.resolveConflict("fld-1", "doc.txt", "keep-local");
      await flushAsync();
      expect(mgrB.getFolder("fld-1")!.conflicts).toHaveLength(0);

      // Corrupted blob rejected without clobbering existing file
      await mgrB.handleNotification("peer-a", FOLDER_METHOD.BLOB_CHUNK, {
        folderId: "fld-1",
        path: "doc.txt",
        sha256: "0".repeat(64),
        size: 3,
        index: 0,
        totalChunks: 1,
        data: Buffer.from("bad").toString("base64"),
      });
      expect(
        new TextDecoder().decode(await storeB.readFile("shared", "doc.txt")),
      ).toBe("from-B-concurrent-edit");
    } finally {
      rmSync(tempA, { recursive: true, force: true });
      rmSync(tempB, { recursive: true, force: true });
    }
  });

  it("enforces maxFileBytes quota guard", async () => {
    const memA = new MemoryDirectoryHandle(
      "qa",
    ) as unknown as FileSystemDirectoryHandle;
    const memB = new MemoryDirectoryHandle(
      "qb",
    ) as unknown as FileSystemDirectoryHandle;
    const { mgrA, mgrB } = createPairedManagers(
      memA,
      memB,
      makeFolder({ scope: "peer:peer-b" }),
      makeFolder({
        scope: "peer:peer-a",
        peers: [
          { peerId: "peer-a", mode: "read-write", lastSeenAt: Date.now() },
        ],
      }),
    );
    (mgrB as any)._maxFileBytes = 10;

    const storeA = createDirectoryHandleStorageAdapter(memA);
    const storeB = createDirectoryHandleStorageAdapter(memB);
    await storeA.writeFile("shared", "big.bin", new Uint8Array(64));

    await mgrA.syncFolder("fld-1");
    await flushAsync();
    await expect(storeB.readFile("shared", "big.bin")).rejects.toThrow();
  });

  it("unshares a folder, broadcasts disconnect, invokes deleteFolder, and preserves local files", async () => {
    const mem = new MemoryDirectoryHandle(
      "u",
    ) as unknown as FileSystemDirectoryHandle;
    const store = createDirectoryHandleStorageAdapter(mem);
    await store.writeFile(
      "shared",
      "keep.txt",
      new TextEncoder().encode("stay safe"),
    );

    const broadcasted: Array<{ scope: string; method: string; params: any }> =
      [];
    const deleted: string[] = [];
    const mgr = new FolderSyncManager({
      transport: {
        myPeerId: "peer-a",
        sendFolderMessage: () => true,
        broadcastToScope: (scope, method, params) => {
          broadcasted.push({ scope, method, params });
          return true;
        },
      },
      storage: store,
      initialFolders: [makeFolder({ scope: "peer:peer-b", connected: true })],
      deleteFolder: (id) => {
        deleted.push(id);
      },
    });

    await expect(mgr.unshare("unknown")).resolves.toBe(false);
    expect(broadcasted).toHaveLength(0);

    await expect(mgr.unshare("fld-1")).resolves.toBe(true);
    expect(broadcasted).toEqual([
      {
        scope: "peer:peer-b",
        method: FOLDER_METHOD.DISCONNECT,
        params: { folderId: "fld-1", peerId: "peer-a" },
      },
    ]);
    expect(deleted).toEqual(["fld-1"]);
    expect(mgr.getFolder("fld-1")).toBeNull();
    expect(mgr.foldersSignal.get()).toEqual([]);

    // Local files remain untouched
    expect(
      new TextDecoder().decode(await store.readFile("shared", "keep.txt")),
    ).toBe("stay safe");
  });

  it("syncs Host TESTNG/NEATO to joining peer on handlePeerConnected, forwards storageGroupId, and resets idle when offline", async () => {
    const memA = new MemoryDirectoryHandle(
      "host",
    ) as unknown as FileSystemDirectoryHandle;
    const memB = new MemoryDirectoryHandle(
      "joiner",
    ) as unknown as FileSystemDirectoryHandle;
    const baseStoreA = createDirectoryHandleStorageAdapter(memA);
    const baseStoreB = createDirectoryHandleStorageAdapter(memB);
    await baseStoreA.writeFile(
      "TESTNG",
      "NEATO",
      new TextEncoder().encode("hello neato"),
    );

    const seenGroupIdsA: Array<string | undefined> = [];
    const seenGroupIdsB: Array<string | undefined> = [];
    let filesChangedCountB = 0;
    let mgrA!: FolderSyncManager;
    let mgrB!: FolderSyncManager;

    mgrA = new FolderSyncManager({
      transport: {
        myPeerId: "host-peer",
        sendFolderMessage: (peerId, method, params) => {
          if (peerId === "joiner-peer") {
            void mgrB.handleNotification("host-peer", method, params);
            return true;
          }
          return false;
        },
        broadcastToScope: () => false,
      },
      storage: {
        listFiles: (lp, g) => {
          seenGroupIdsA.push(g);
          return baseStoreA.listFiles(lp, g);
        },
        readFile: (lp, rp, g) => {
          seenGroupIdsA.push(g);
          return baseStoreA.readFile(lp, rp, g);
        },
        writeFile: (lp, rp, b, g) => baseStoreA.writeFile(lp, rp, b, g),
        deleteFile: (lp, rp, g) => baseStoreA.deleteFile(lp, rp, g),
      },
      initialFolders: [
        makeFolder({
          folderId: "fld-testng",
          name: "TESTNG",
          scope: "shared:fld-testng",
          localPath: "TESTNG",
          storageGroupId: "br:main",
          peers: [],
        }),
      ],
    });

    mgrB = new FolderSyncManager({
      transport: {
        myPeerId: "joiner-peer",
        sendFolderMessage: (peerId, method, params) => {
          if (peerId === "host-peer") {
            void mgrA.handleNotification("joiner-peer", method, params);
            return true;
          }
          return false;
        },
        broadcastToScope: () => false,
      },
      storage: {
        listFiles: (lp, g) => {
          seenGroupIdsB.push(g);
          return baseStoreB.listFiles(lp, g);
        },
        readFile: (lp, rp, g) => baseStoreB.readFile(lp, rp, g),
        writeFile: (lp, rp, b, g) => {
          seenGroupIdsB.push(g);
          return baseStoreB.writeFile(lp, rp, b, g);
        },
        deleteFile: (lp, rp, g) => baseStoreB.deleteFile(lp, rp, g),
      },
      initialFolders: [
        makeFolder({
          folderId: "fld-testng",
          name: "TESTNG",
          scope: "peer:host-peer",
          localPath: "TESTNG",
          storageGroupId: "br:joiner",
          peers: [
            {
              peerId: "host-peer",
              mode: "read-write",
              lastSeenAt: Date.now(),
            },
          ],
        }),
      ],
      onFilesChanged: () => {
        filesChangedCountB += 1;
      },
    });

    await mgrB.handlePeerConnected("host-peer");
    await flushAsync();

    // Host recorded the joining peer dynamically
    expect(mgrA.getFolder("fld-testng")?.peers.map((p) => p.peerId)).toEqual([
      "joiner-peer",
    ]);
    // Joiner received NEATO byte-for-byte
    expect(
      new TextDecoder().decode(await baseStoreB.readFile("TESTNG", "NEATO")),
    ).toBe("hello neato");
    expect(filesChangedCountB).toBeGreaterThanOrEqual(1);
    expect(mgrB.getFolder("fld-testng")?.totalFiles).toBe(1);
    expect(mgrB.getFolder("fld-testng")?.syncState).toBe("idle");
    expect(seenGroupIdsA).toContain("br:main");
    expect(seenGroupIdsB).toContain("br:joiner");

    // Offline manual sync resets to idle instead of staying stuck on "syncing"
    const offlineMgr = new FolderSyncManager({
      transport: {
        myPeerId: "solo",
        sendFolderMessage: () => false,
        broadcastToScope: () => false,
      },
      storage: baseStoreA,
      initialFolders: [
        makeFolder({
          folderId: "fld-offline",
          localPath: "TESTNG",
          scope: "shared:fld-offline",
          peers: [],
        }),
      ],
    });
    await offlineMgr.syncFolder("fld-offline");
    expect(offlineMgr.getFolder("fld-offline")?.syncState).toBe("idle");
  });

  it("persists baseSnapshot across reloads so single-sided edits sync cleanly with zero conflicts", async () => {
    const memA = new MemoryDirectoryHandle(
      "reload-a",
    ) as unknown as FileSystemDirectoryHandle;
    const memB = new MemoryDirectoryHandle(
      "reload-b",
    ) as unknown as FileSystemDirectoryHandle;
    const storeA = createDirectoryHandleStorageAdapter(memA);
    const storeB = createDirectoryHandleStorageAdapter(memB);
    await storeA.writeFile(
      "TESTNG",
      "NEATO",
      new TextEncoder().encode("AHH YEAH"),
    );

    let savedA: SharedFolderMeta = makeFolder({
      folderId: "fld-reload",
      name: "TESTNG",
      localPath: "TESTNG",
      scope: "peer:peer-b",
      storageGroupId: "default",
    });
    let savedB: SharedFolderMeta = makeFolder({
      folderId: "fld-reload",
      name: "TESTNG",
      localPath: "TESTNG",
      scope: "peer:peer-a",
      storageGroupId: "default",
      peers: [{ peerId: "peer-a", mode: "read-write", lastSeenAt: 1 }],
    });

    const wirePair = (initA: SharedFolderMeta, initB: SharedFolderMeta) => {
      let a!: FolderSyncManager;
      let b!: FolderSyncManager;
      a = new FolderSyncManager({
        transport: {
          myPeerId: "peer-a",
          sendFolderMessage: (p, m, params) => {
            if (p === "peer-b") {
              void b.handleNotification("peer-a", m, params);
              return true;
            }
            return false;
          },
          broadcastToScope: (_s, m, params) => {
            void b.handleNotification("peer-a", m, params);
            return true;
          },
        },
        storage: storeA,
        initialFolders: [initA],
        persistFolder: (f) => {
          savedA = structuredClone(f);
        },
      });
      b = new FolderSyncManager({
        transport: {
          myPeerId: "peer-b",
          sendFolderMessage: (p, m, params) => {
            if (p === "peer-a") {
              void a.handleNotification("peer-b", m, params);
              return true;
            }
            return false;
          },
          broadcastToScope: (_s, m, params) => {
            void a.handleNotification("peer-b", m, params);
            return true;
          },
        },
        storage: storeB,
        initialFolders: [initB],
        persistFolder: (f) => {
          savedB = structuredClone(f);
        },
      });
      return { a, b };
    };

    const run1 = wirePair(savedA, savedB);
    await run1.a.syncFolder("fld-reload");
    await flushAsync();
    expect(
      new TextDecoder().decode(await storeB.readFile("TESTNG", "NEATO")),
    ).toBe("AHH YEAH");
    expect(savedA.baseSnapshot?.["NEATO"]).toBeDefined();
    expect(savedB.baseSnapshot?.["NEATO"]).toBeDefined();

    // Simulate reload: brand-new FolderSyncManager instances hydrated from persisted metadata
    const run2 = wirePair(savedA, savedB);
    await storeB.writeFile(
      "TESTNG",
      "NEATO",
      new TextEncoder().encode("AHH YEAH !!!!!"),
    );
    await run2.b.syncFolder("fld-reload");
    await flushAsync();

    expect(
      new TextDecoder().decode(await storeA.readFile("TESTNG", "NEATO")),
    ).toBe("AHH YEAH !!!!!");
    expect(run2.a.getFolder("fld-reload")?.conflicts).toHaveLength(0);
    expect(run2.b.getFolder("fld-reload")?.conflicts).toHaveLength(0);
  });

  it("debounces notifyLocalChange and syncs only matching storageGroupId and localPath", async () => {
    const mem = new MemoryDirectoryHandle(
      "auto",
    ) as unknown as FileSystemDirectoryHandle;
    const store = createDirectoryHandleStorageAdapter(mem);
    const sent: Array<{ peerId: string; method: string }> = [];
    const mgr = new FolderSyncManager({
      transport: {
        myPeerId: "me",
        sendFolderMessage: (peerId, method) => {
          sent.push({ peerId, method });
          return true;
        },
        broadcastToScope: (_scope, method) => {
          sent.push({ peerId: "scope", method });
          return true;
        },
      },
      storage: store,
      initialFolders: [
        makeFolder({
          folderId: "fld-auto",
          localPath: "TESTNG",
          storageGroupId: "br:main",
          connected: true,
        }),
      ],
    });

    // Non-matching group or path -> ignored
    mgr.notifyLocalChange("other-group", "TESTNG/NEATO", 15);
    mgr.notifyLocalChange("br:main", "OTHER/file.txt", 15);
    await new Promise((r) => setTimeout(r, 40));
    expect(sent).toHaveLength(0);

    // Rapid matching edits debounce to a single sync
    mgr.notifyLocalChange("br:main", "TESTNG/NEATO", 20);
    mgr.notifyLocalChange("br:main", "TESTNG/NEATO", 20);
    await new Promise((r) => setTimeout(r, 60));
    expect(
      sent.filter((s) => s.method === FOLDER_METHOD.MANIFEST),
    ).toHaveLength(1);
  });

  it("auto-merges non-overlapping text edits in auto-merge policy with zero conflicts", async () => {
    const memA = new MemoryDirectoryHandle(
      "am-a",
    ) as unknown as FileSystemDirectoryHandle;
    const memB = new MemoryDirectoryHandle(
      "am-b",
    ) as unknown as FileSystemDirectoryHandle;
    const { mgrA, mgrB } = createPairedManagers(
      memA,
      memB,
      makeFolder({ scope: "peer:peer-b", conflictPolicy: "auto-merge" }),
      makeFolder({
        scope: "peer:peer-a",
        conflictPolicy: "auto-merge",
        peers: [
          { peerId: "peer-a", mode: "read-write", lastSeenAt: Date.now() },
        ],
      }),
    );

    const storeA = createDirectoryHandleStorageAdapter(memA);
    const storeB = createDirectoryHandleStorageAdapter(memB);
    await storeA.writeFile(
      "shared",
      "notes.txt",
      new TextEncoder().encode("line1\nline2\nline3\nline4"),
    );
    await mgrA.syncFolder("fld-1");
    await flushAsync();

    // Concurrent edits to non-overlapping lines
    await storeA.writeFile(
      "shared",
      "notes.txt",
      new TextEncoder().encode("LINE1\nline2\nline3\nline4"),
    );
    await storeB.writeFile(
      "shared",
      "notes.txt",
      new TextEncoder().encode("line1\nline2\nline3\nLINE4-extra"),
    );
    await mgrA.syncFolder("fld-1");
    await flushAsync();

    const expected = "LINE1\nline2\nline3\nLINE4-extra";
    expect(
      new TextDecoder().decode(await storeB.readFile("shared", "notes.txt")),
    ).toBe(expected);
    expect(
      new TextDecoder().decode(await storeA.readFile("shared", "notes.txt")),
    ).toBe(expected);
    expect(mgrB.getFolder("fld-1")?.conflicts).toHaveLength(0);
    expect(mgrA.getFolder("fld-1")?.conflicts).toHaveLength(0);
  });

  it("falls back to conflict copy on same-line conflict, computes inline diff, and cleans up on resolve", async () => {
    const memA = new MemoryDirectoryHandle(
      "df-a",
    ) as unknown as FileSystemDirectoryHandle;
    const memB = new MemoryDirectoryHandle(
      "df-b",
    ) as unknown as FileSystemDirectoryHandle;
    const { mgrA, mgrB } = createPairedManagers(
      memA,
      memB,
      makeFolder({ scope: "peer:peer-b", conflictPolicy: "auto-merge" }),
      makeFolder({
        scope: "peer:peer-a",
        conflictPolicy: "auto-merge",
        peers: [
          { peerId: "peer-a", mode: "read-write", lastSeenAt: Date.now() },
        ],
      }),
    );

    const storeA = createDirectoryHandleStorageAdapter(memA);
    const storeB = createDirectoryHandleStorageAdapter(memB);
    await storeA.writeFile(
      "shared",
      "NEATO",
      new TextEncoder().encode("AHH YEAH"),
    );
    await mgrA.syncFolder("fld-1");
    await flushAsync();

    await storeA.writeFile(
      "shared",
      "NEATO",
      new TextEncoder().encode("AHH YEAH remote"),
    );
    await storeB.writeFile(
      "shared",
      "NEATO",
      new TextEncoder().encode("AHH YEAH local!"),
    );
    await mgrA.syncFolder("fld-1");
    await flushAsync();

    const conflictB = mgrB.getFolder("fld-1")?.conflicts[0];
    expect(conflictB?.path).toBe("NEATO");
    expect(conflictB?.conflictCopyPath).toBeTruthy();

    const diffSnap = await mgrB.getConflictDiff("fld-1", "NEATO");
    expect(diffSnap?.status).toBe("ready");
    expect(diffSnap?.diff?.removed).toBe(1);
    expect(diffSnap?.diff?.added).toBe(1);
    expect(diffSnap?.diff?.lines.map((l) => [l.type, l.text])).toEqual([
      ["removed", "AHH YEAH local!"],
      ["added", "AHH YEAH remote"],
    ]);

    // Resolving keep-local deletes the .conflict-* copy and pushes local winner to A
    await mgrB.resolveConflict("fld-1", "NEATO", "keep-local");
    await flushAsync();
    expect(mgrB.getFolder("fld-1")?.conflicts).toHaveLength(0);
    await expect(
      storeB.readFile("shared", conflictB!.conflictCopyPath!),
    ).rejects.toThrow();
    expect(
      new TextDecoder().decode(await storeA.readFile("shared", "NEATO")),
    ).toBe("AHH YEAH local!");

    // Now test keep-remote applying from conflict copy and deleting copy
    await storeA.writeFile(
      "shared",
      "NEATO",
      new TextEncoder().encode("remote-round-2"),
    );
    await storeB.writeFile(
      "shared",
      "NEATO",
      new TextEncoder().encode("local-round-2-edit"),
    );
    await mgrA.syncFolder("fld-1");
    await flushAsync();
    const conflictB2 = mgrB.getFolder("fld-1")?.conflicts[0];
    expect(conflictB2?.conflictCopyPath).toBeTruthy();

    await mgrB.resolveConflict("fld-1", "NEATO", "keep-remote");
    await flushAsync();
    expect(
      new TextDecoder().decode(await storeB.readFile("shared", "NEATO")),
    ).toBe("remote-round-2");
    await expect(
      storeB.readFile("shared", conflictB2!.conflictCopyPath!),
    ).rejects.toThrow();
  });

  it("updates conflictPolicy via setConflictPolicy and propagates LWW winner", async () => {
    const memA = new MemoryDirectoryHandle(
      "lww-a",
    ) as unknown as FileSystemDirectoryHandle;
    const memB = new MemoryDirectoryHandle(
      "lww-b",
    ) as unknown as FileSystemDirectoryHandle;
    const { mgrA, mgrB } = createPairedManagers(
      memA,
      memB,
      makeFolder({ scope: "peer:peer-b", conflictPolicy: "keep-both" }),
      makeFolder({
        scope: "peer:peer-a",
        conflictPolicy: "keep-both",
        peers: [
          { peerId: "peer-a", mode: "read-write", lastSeenAt: Date.now() },
        ],
      }),
    );

    await mgrB.setConflictPolicy("fld-1", "lww");
    expect(mgrB.getFolder("fld-1")?.conflictPolicy).toBe("lww");

    const storeA = createDirectoryHandleStorageAdapter(memA);
    const storeB = createDirectoryHandleStorageAdapter(memB);
    await storeA.writeFile(
      "shared",
      "f.txt",
      new TextEncoder().encode("base-content"),
    );
    await mgrA.syncFolder("fld-1");
    await flushAsync();

    // Local B edits with newer mtime/longer text vs older remote A
    await storeA.writeFile(
      "shared",
      "f.txt",
      new TextEncoder().encode("a-edit"),
    );
    await new Promise((r) => setTimeout(r, 10));
    await storeB.writeFile(
      "shared",
      "f.txt",
      new TextEncoder().encode("b-newer-winner"),
    );
    await mgrA.syncFolder("fld-1");
    await flushAsync();

    expect(mgrB.getFolder("fld-1")?.conflicts).toHaveLength(0);
    expect(
      new TextDecoder().decode(await storeB.readFile("shared", "f.txt")),
    ).toBe("b-newer-winner");
    expect(
      new TextDecoder().decode(await storeA.readFile("shared", "f.txt")),
    ).toBe("b-newer-winner");
  });
});
