import { jest } from "@jest/globals";
import {
  extractFromDirectoryHandle,
  extractFromRelativeFiles,
  isSafeEntryName,
  resolveDropSnapshot,
  snapshotDataTransfer,
  suggestUniqueName,
} from "./extract-dropped-entries.js";

function makeFileEntry(name: string, content = "hello", type = "text/plain") {
  const file = new File([content], name, { type });
  return {
    isFile: true,
    isDirectory: false,
    name,
    fullPath: `/${name}`,
    file: (successCb: (f: File) => void, _errorCb?: (err: unknown) => void) => {
      successCb(file);
    },
  } as unknown as FileSystemFileEntry;
}

function makeDirEntry(name: string, children: FileSystemEntry[]) {
  return {
    isFile: false,
    isDirectory: true,
    name,
    fullPath: `/${name}`,
    createReader: () => {
      let sent = false;
      return {
        readEntries: (successCb: (entries: FileSystemEntry[]) => void) => {
          if (sent) {
            successCb([]);
            return;
          }
          sent = true;
          successCb(children);
        },
      };
    },
  } as unknown as FileSystemDirectoryEntry;
}

function makeMultiBatchDirEntry(name: string, batches: FileSystemEntry[][]) {
  return {
    isFile: false,
    isDirectory: true,
    name,
    fullPath: `/${name}`,
    createReader: () => {
      let idx = 0;
      return {
        readEntries: (successCb: (entries: FileSystemEntry[]) => void) => {
          if (idx >= batches.length) {
            successCb([]);
            return;
          }
          successCb(batches[idx++]);
        },
      };
    },
  } as unknown as FileSystemDirectoryEntry;
}

function makeFileHandle(name: string, content = "data") {
  const file = new File([content], name, { type: "text/plain" });
  return {
    kind: "file" as const,
    name,
    getFile: jest.fn(async () => file),
  } as unknown as FileSystemFileHandle;
}

function makeDirHandle(
  name: string,
  children: Array<FileSystemFileHandle | FileSystemDirectoryHandle>,
) {
  return {
    kind: "directory" as const,
    name,
    async *entries(): AsyncIterableIterator<
      [string, FileSystemFileHandle | FileSystemDirectoryHandle]
    > {
      for (const child of children) {
        yield [child.name, child];
      }
    },
  } as unknown as FileSystemDirectoryHandle;
}

function makeRelativeFile(
  name: string,
  relativePath: string,
  content = "body",
): File {
  const file = new File([content], name, { type: "text/plain" });
  Object.defineProperty(file, "webkitRelativePath", {
    value: relativePath,
    configurable: true,
  });
  return file;
}

describe("extract-dropped-entries", () => {
  describe("isSafeEntryName", () => {
    it("accepts normal file and folder names", () => {
      expect(isSafeEntryName("notes.md")).toBe(true);
      expect(isSafeEntryName("2026-09-29 meeting")).toBe(true);
      expect(isSafeEntryName(".hidden")).toBe(true);
      expect(isSafeEntryName("a..b")).toBe(true);
    });

    it("rejects empty, dot, parent traversal, slash, backslash, and NUL names", () => {
      expect(isSafeEntryName("")).toBe(false);
      expect(isSafeEntryName(".")).toBe(false);
      expect(isSafeEntryName("..")).toBe(false);
      expect(isSafeEntryName("a/b")).toBe(false);
      expect(isSafeEntryName("a\\b")).toBe(false);
      expect(isSafeEntryName("bad\0name")).toBe(false);
    });
  });

  describe("suggestUniqueName", () => {
    it("returns (2) when base name collides as a file or trailing-slash folder", () => {
      expect(suggestUniqueName("Docs", new Set(["Docs"]))).toBe("Docs (2)");
      expect(suggestUniqueName("Docs", new Set(["Docs/"]))).toBe("Docs (2)");
    });

    it("increments past existing numbered variants", () => {
      expect(
        suggestUniqueName("Docs", new Set(["Docs/", "Docs (2)/", "Docs (3)"])),
      ).toBe("Docs (4)");
    });
  });

  describe("snapshotDataTransfer + resolveDropSnapshot (webkitGetAsEntry)", () => {
    it("walks nested directories, multi-batch readEntries, empty subfolders, and empty top-level folders", async () => {
      const batch1 = [makeFileEntry("a.txt", "a"), makeFileEntry("b.txt", "b")];
      const batch2 = [
        makeDirEntry("sub", [
          makeFileEntry("nested.md", "nested"),
          makeDirEntry("empty-sub", []),
        ]),
      ];
      const mainFolder = makeMultiBatchDirEntry("Project", [batch1, batch2]);
      const emptyTopFolder = makeDirEntry("EmptyFolder", []);

      const dataTransfer = {
        items: [
          { kind: "file", webkitGetAsEntry: () => mainFolder },
          { kind: "file", webkitGetAsEntry: () => emptyTopFolder },
          { kind: "string", webkitGetAsEntry: () => null },
        ],
        files: [],
      } as unknown as DataTransfer;

      const snapshot = snapshotDataTransfer(dataTransfer);
      expect(snapshot.hasDirectoryOrStructuredItems).toBe(true);
      expect(snapshot.entries).toHaveLength(2);

      const payload = await resolveDropSnapshot(snapshot);
      expect(payload.skippedCount).toBe(0);
      expect(payload.files).toEqual([]);
      expect(payload.folders).toHaveLength(2);

      expect(payload.folders[0].name).toBe("Project");
      expect(payload.folders[0].subdirectories).toEqual(
        expect.arrayContaining(["sub", "sub/empty-sub"]),
      );
      expect(
        payload.folders[0].files.map((f) => f.relativePath).sort(),
      ).toEqual(["a.txt", "b.txt", "sub/nested.md"]);

      expect(payload.folders[1].name).toBe("EmptyFolder");
      expect(payload.folders[1].subdirectories).toEqual([]);
      expect(payload.folders[1].files).toEqual([]);
    });

    it("handles mixed drop of folders and loose files", async () => {
      const looseEntry = makeFileEntry("loose.txt", "loose");
      const folderEntry = makeDirEntry("Folder", [
        makeFileEntry("inside.txt", "in"),
      ]);

      const dataTransfer = {
        items: [
          { kind: "file", webkitGetAsEntry: () => looseEntry },
          { kind: "file", webkitGetAsEntry: () => folderEntry },
        ],
        files: [],
      } as unknown as DataTransfer;

      const snapshot = snapshotDataTransfer(dataTransfer);
      expect(snapshot.hasDirectoryOrStructuredItems).toBe(true);

      const payload = await resolveDropSnapshot(snapshot);
      expect(payload.files.map((f) => f.name)).toEqual(["loose.txt"]);
      expect(payload.folders).toHaveLength(1);
      expect(payload.folders[0].name).toBe("Folder");
      expect(payload.folders[0].files.map((f) => f.relativePath)).toEqual([
        "inside.txt",
      ]);
    });

    it("skips unsafe entry names and counts them in skippedCount", async () => {
      const badDir = makeDirEntry("Safe", [
        makeFileEntry("..", "bad"),
        makeFileEntry(".", "bad"),
        makeFileEntry("a/b", "bad"),
        makeFileEntry("bad\0.txt", "bad"),
        makeFileEntry("good.txt", "ok"),
      ]);
      const badTop = makeDirEntry("..", [makeFileEntry("x.txt", "x")]);

      const dataTransfer = {
        items: [
          { kind: "file", webkitGetAsEntry: () => badDir },
          { kind: "file", webkitGetAsEntry: () => badTop },
        ],
        files: [],
      } as unknown as DataTransfer;

      const payload = await resolveDropSnapshot(
        snapshotDataTransfer(dataTransfer),
      );
      expect(payload.skippedCount).toBe(5);
      expect(payload.folders).toHaveLength(1);
      expect(payload.folders[0].name).toBe("Safe");
      expect(payload.folders[0].files.map((f) => f.relativePath)).toEqual([
        "good.txt",
      ]);
    });
  });

  describe("getAsFileSystemHandle fallback", () => {
    it("falls back to getAsFileSystemHandle when webkitGetAsEntry is unavailable", async () => {
      const handle = makeDirHandle("HandleFolder", [
        makeFileHandle("top.txt", "top"),
        makeDirHandle("nested", [makeFileHandle("deep.txt", "deep")]),
        makeDirHandle("empty", []),
      ]);
      const looseHandle = makeFileHandle("standalone.txt", "one");

      const dataTransfer = {
        items: [
          {
            kind: "file",
            getAsFileSystemHandle: () => Promise.resolve(handle),
          },
          {
            kind: "file",
            getAsFileSystemHandle: () => Promise.resolve(looseHandle),
          },
        ],
        files: [],
      } as unknown as DataTransfer;

      const snapshot = snapshotDataTransfer(dataTransfer);
      expect(snapshot.hasDirectoryOrStructuredItems).toBe(true);
      expect(snapshot.handlePromises).toHaveLength(2);

      const payload = await resolveDropSnapshot(snapshot);
      expect(payload.files.map((f) => f.name)).toEqual(["standalone.txt"]);
      expect(payload.folders).toHaveLength(1);
      expect(payload.folders[0].name).toBe("HandleFolder");
      expect(payload.folders[0].subdirectories).toEqual(
        expect.arrayContaining(["nested", "empty"]),
      );
      expect(
        payload.folders[0].files.map((f) => f.relativePath).sort(),
      ).toEqual(["nested/deep.txt", "top.txt"]);
    });
  });

  describe("extractFromDirectoryHandle", () => {
    it("walks a FileSystemDirectoryHandle from showDirectoryPicker", async () => {
      const dirHandle = makeDirHandle("PickedDir", [
        makeFileHandle("readme.md", "hi"),
        makeDirHandle("assets", [makeDirHandle("icons", [])]),
      ]);

      const payload = await extractFromDirectoryHandle(dirHandle);
      expect(payload.skippedCount).toBe(0);
      expect(payload.files).toEqual([]);
      expect(payload.folders).toHaveLength(1);
      expect(payload.folders[0].name).toBe("PickedDir");
      expect(payload.folders[0].subdirectories).toEqual(
        expect.arrayContaining(["assets", "assets/icons"]),
      );
      expect(payload.folders[0].files.map((f) => f.relativePath)).toEqual([
        "readme.md",
      ]);
    });
  });

  describe("extractFromRelativeFiles", () => {
    it("groups webkitRelativePath files into folders and records intermediate subdirectories", () => {
      const f1 = makeRelativeFile("a.txt", "RootDir/a.txt");
      const f2 = makeRelativeFile("b.txt", "RootDir/sub/deep/b.txt");
      const f3 = makeRelativeFile("c.txt", "RootDir/sub/deep/c.txt");
      const flat = new File(["flat"], "flat.txt", { type: "text/plain" });
      const unsafe = makeRelativeFile("evil.txt", "RootDir/../evil.txt");

      const payload = extractFromRelativeFiles([f1, f2, f3, flat, unsafe]);
      expect(payload.skippedCount).toBe(1);
      expect(payload.files.map((f) => f.name)).toEqual(["flat.txt"]);
      expect(payload.folders).toHaveLength(1);
      expect(payload.folders[0].name).toBe("RootDir");
      expect(payload.folders[0].subdirectories).toEqual(["sub", "sub/deep"]);
      expect(
        payload.folders[0].files.map((f) => f.relativePath).sort(),
      ).toEqual(["a.txt", "sub/deep/b.txt", "sub/deep/c.txt"]);
    });

    it("keeps hasDirectoryOrStructuredItems false for flat dataTransfer.files without items", () => {
      const flat = new File(["flat"], "flat.txt", { type: "text/plain" });
      const dataTransfer = {
        types: ["Files"],
        files: [flat],
      } as unknown as DataTransfer;

      const snapshot = snapshotDataTransfer(dataTransfer);
      expect(snapshot.hasDirectoryOrStructuredItems).toBe(false);
      expect(snapshot.entries).toEqual([]);
      expect(snapshot.handlePromises).toEqual([]);
      expect(snapshot.fallbackFiles).toEqual([flat]);
    });
  });
});
