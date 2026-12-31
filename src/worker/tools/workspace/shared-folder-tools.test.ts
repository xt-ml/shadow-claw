import { jest } from "@jest/globals";

const mockPost = jest.fn();
const configMap = new Map<string, string>();

jest.unstable_mockModule("../../utils/post.js", () => ({
  post: mockPost,
}));

jest.unstable_mockModule("../../../db/get-config.js", () => ({
  getConfig: jest.fn(async (_db: any, key: string) => configMap.get(key)),
}));

jest.unstable_mockModule("../../../db/set-config.js", () => ({
  setConfig: jest.fn(async (_db: any, key: string, value: string) => {
    configMap.set(key, value);
  }),
}));

const {
  executeConnectSharedFolder,
  executeCreateSharedFolder,
  executeDisconnectSharedFolder,
  executeListSharedFolders,
  executeResolveSharedFolderConflict,
  executeShareFolderLink,
  executeSyncSharedFolder,
  executeUnshareSharedFolder,
} = await import("./shared-folder-tools.js");

describe("shared-folder-tools", () => {
  const db = {} as any;

  beforeEach(() => {
    configMap.clear();
    mockPost.mockClear();
  });

  it("creates, shares, lists, disconnects, reconnects, syncs, and resolves conflicts", async () => {
    const createdMsg = await executeCreateSharedFolder(
      db,
      { path: "shared/docs", name: "Docs" },
      "peer:alice",
    );
    expect(createdMsg).toContain("Docs");
    expect(createdMsg).toContain("shared/docs");

    const listMsg = await executeListSharedFolders(db, {});
    const listed = JSON.parse(listMsg);
    expect(listed).toHaveLength(1);
    const folderId = listed[0].folderId;

    const shareMsg = await executeShareFolderLink(
      db,
      {
        folder_id: folderId,
        base_url: "https://xt-ml.github.io/shadow-claw/",
        post_to_chat: true,
      },
      "peer:alice",
    );
    expect(shareMsg).toContain("?join=");
    expect(mockPost).toHaveBeenCalledWith(
      expect.objectContaining({ type: "shared-folder-action" }),
    );

    const discMsg = await executeDisconnectSharedFolder(db, {
      folder_id: folderId,
    });
    expect(discMsg).toMatch(/disconnected/i);

    const connMsg = await executeConnectSharedFolder(
      db,
      {
        folder_id: folderId,
      },
      "peer:alice",
    );
    expect(connMsg).toMatch(/connected/i);

    const syncMsg = await executeSyncSharedFolder(db, {
      folder_id: folderId,
    });
    expect(syncMsg).toMatch(/sync/i);

    const resMsg = await executeResolveSharedFolderConflict(db, {
      folder_id: folderId,
      path: "readme.md",
      resolution: "keep-local",
    });
    expect(resMsg).toMatch(/resolve/i);

    mockPost.mockClear();
    const unshareMsg = await executeUnshareSharedFolder(db, {
      folder_id: folderId,
    });
    expect(unshareMsg).toMatch(/unshared/i);
    expect(unshareMsg).toMatch(/local files/i);
    expect(mockPost).toHaveBeenCalledWith({
      type: "shared-folder-action",
      payload: { action: "unshare", folderId },
    });

    const afterUnshare = JSON.parse(await executeListSharedFolders(db, {}));
    expect(afterUnshare).toEqual([]);
  });

  it("rejects traversal paths and missing folder IDs cleanly", async () => {
    await expect(
      executeCreateSharedFolder(db, { path: "../escape" }, "peer:a"),
    ).resolves.toMatch(/error/i);

    await expect(
      executeDisconnectSharedFolder(db, { folder_id: "missing" }),
    ).resolves.toMatch(/error/i);

    await expect(
      executeUnshareSharedFolder(db, { folder_id: "" }),
    ).resolves.toMatch(/error/i);

    await expect(
      executeUnshareSharedFolder(db, { folder_id: "missing" }),
    ).resolves.toMatch(/error/i);
  });
});
