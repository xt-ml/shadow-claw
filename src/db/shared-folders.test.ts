import {
  DEFAULT_SHARED_FOLDER_IGNORE_PATTERNS,
  createSharedFolderRecord,
  deleteSharedFolder,
  getSharedFolder,
  getSharedFolders,
  listSharedFoldersByScope,
  setSharedFolderConnected,
  upsertSharedFolder,
} from "./shared-folders.js";

function createInMemoryDb() {
  const store = new Map<string, string>();
  return {
    getConfigValue: (k: string) => store.get(k),
    setConfigValue: (k: string, v: string) => store.set(k, v),
    _store: store,
  };
}

describe("shared-folders db", () => {
  let mem: ReturnType<typeof createInMemoryDb>;
  let deps: {
    getConfigFn: (db: any, key: string) => Promise<string | undefined>;
    setConfigFn: (db: any, key: string, value: string) => Promise<void>;
  };

  beforeEach(() => {
    mem = createInMemoryDb();
    deps = {
      getConfigFn: async (_db, key) => mem.getConfigValue(key),
      setConfigFn: async (_db, key, value) => {
        mem.setConfigValue(key, value);
      },
    };
  });

  it("creates, reads, lists by scope, updates, and deletes shared folder records", async () => {
    const db = {} as any;
    const f1 = await createSharedFolderRecord(
      db,
      {
        name: "Notes",
        scope: "peer:alice",
        localPath: "shared/notes",
      },
      deps,
    );
    expect(f1.folderId).toBeTruthy();
    expect(f1.connected).toBe(true);
    expect(f1.mode).toBe("read-write");
    expect(f1.conflictPolicy).toBe("keep-both");
    expect(f1.syncState).toBe("idle");
    expect(f1.ignorePatterns).toEqual(DEFAULT_SHARED_FOLDER_IGNORE_PATTERNS);

    const f2 = await createSharedFolderRecord(
      db,
      {
        name: "Specs",
        scope: "room:design",
        localPath: "/workspace/specs/",
        mode: "read-only",
        conflictPolicy: "manual",
        connected: false,
      },
      deps,
    );
    expect(f2.localPath).toBe("specs");
    expect(f2.connected).toBe(false);
    expect(f2.syncState).toBe("disconnected");

    expect(await getSharedFolders(db, deps)).toHaveLength(2);
    expect(await getSharedFolder(db, f1.folderId, deps)).toEqual(f1);
    expect(await listSharedFoldersByScope(db, "peer:alice", deps)).toEqual([
      f1,
    ]);
    expect(await listSharedFoldersByScope(db, "room:design", deps)).toEqual([
      f2,
    ]);

    const updated = await upsertSharedFolder(
      db,
      { ...f1, name: "Team Notes" },
      deps,
    );
    expect(updated.name).toBe("Team Notes");
    expect((await getSharedFolder(db, f1.folderId, deps))?.name).toBe(
      "Team Notes",
    );

    const disconnected = await setSharedFolderConnected(
      db,
      f1.folderId,
      false,
      deps,
    );
    expect(disconnected?.connected).toBe(false);
    expect(disconnected?.syncState).toBe("disconnected");

    const reconnected = await setSharedFolderConnected(
      db,
      f1.folderId,
      true,
      deps,
    );
    expect(reconnected?.connected).toBe(true);
    expect(reconnected?.syncState).toBe("idle");

    await deleteSharedFolder(db, f1.folderId, deps);
    expect(await getSharedFolder(db, f1.folderId, deps)).toBeNull();
    expect(await getSharedFolders(db, deps)).toHaveLength(1);
  });

  it("rejects path traversal and empty localPath values", async () => {
    const db = {} as any;
    await expect(
      createSharedFolderRecord(
        db,
        { name: "Bad", scope: "peer:a", localPath: "../outside" },
        deps,
      ),
    ).rejects.toThrow(/traversal|\.\./i);

    await expect(
      createSharedFolderRecord(
        db,
        { name: "Empty", scope: "peer:a", localPath: "   " },
        deps,
      ),
    ).rejects.toThrow(/path/i);
  });
});
