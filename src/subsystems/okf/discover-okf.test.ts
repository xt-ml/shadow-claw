import { beforeEach, describe, expect, it, jest } from "@jest/globals";

const mockGetGroupDir = jest.fn() as any;
const mockReadGroupFile = jest.fn() as any;
const mockIsHeadlessMode = jest.fn<() => boolean>(() => false);

jest.unstable_mockModule("../../storage/get-group-dir.js", () => ({
  getGroupDir: mockGetGroupDir,
}));

jest.unstable_mockModule("../../storage/read-group-file.js", () => ({
  readGroupFile: mockReadGroupFile,
}));

jest.unstable_mockModule("../../config/headless.js", () => ({
  isHeadlessMode: mockIsHeadlessMode,
}));

const { discoverOkfBundles, loadOkfConcept } =
  await import("./discover-okf.js");
const { DEFAULT_GROUP_ID } = await import("../../config/config.js");

function createMockDirectoryHandle(
  name: string,
  children: Record<string, any> = {},
) {
  return {
    kind: "directory",
    name,
    getDirectoryHandle: jest.fn(async (childName: string) => {
      const child = children[childName];
      if (!child || child.kind !== "directory") {
        throw new Error(`Directory not found: ${childName}`);
      }
      return child;
    }),
    entries: async function* () {
      for (const [childName, child] of Object.entries(children)) {
        yield [childName, child];
      }
    },
  };
}

function createMockFileHandle(name: string) {
  return { kind: "file", name };
}

describe("discoverOkfBundles and loadOkfConcept", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockIsHeadlessMode.mockReturnValue(false);
  });

  it("returns empty when no .agents/knowledge exists and root index.md lacks okf_version", async () => {
    const root = createMockDirectoryHandle("root", {
      "index.md": createMockFileHandle("index.md"),
    });
    mockGetGroupDir.mockResolvedValue(root);
    mockReadGroupFile.mockResolvedValue("# Normal Home Page\nNo okf_version");

    const res = await discoverOkfBundles({} as any, DEFAULT_GROUP_ID);
    expect(res.bundles).toEqual([]);
    expect(res.diagnostics).toEqual([]);
  });

  it("discovers default .agents/knowledge bundle and skips hidden files inside it", async () => {
    const knowledgeDir = createMockDirectoryHandle("knowledge", {
      "index.md": createMockFileHandle("index.md"),
      "log.md": createMockFileHandle("log.md"),
      "overview.md": createMockFileHandle("overview.md"),
      ".hidden": createMockDirectoryHandle(".hidden", {
        "secret.md": createMockFileHandle("secret.md"),
      }),
      concepts: createMockDirectoryHandle("concepts", {
        "arch.md": createMockFileHandle("arch.md"),
      }),
    });
    const agentsDir = createMockDirectoryHandle(".agents", {
      knowledge: knowledgeDir,
    });
    const root = createMockDirectoryHandle("root", {
      ".agents": agentsDir,
    });

    const files: Record<string, string> = {
      ".agents/knowledge/index.md":
        '---\nokf_version: "0.3"\ntitle: Project KB\ndescription: Core docs\n---\n# Project KB\n',
      ".agents/knowledge/log.md": "# Log\n\n## 2026-12-27\n- Created\n",
      ".agents/knowledge/overview.md":
        "---\ntype: concept\ntitle: Overview\n---\nSee [Arch](concepts/arch.md).\n",
      ".agents/knowledge/concepts/arch.md":
        "---\ntype: architecture\ntitle: Architecture\n---\n# Architecture\n",
      ".agents/knowledge/.hidden/secret.md":
        "---\ntype: concept\ntitle: Secret\n---\nHidden\n",
    };

    mockGetGroupDir.mockResolvedValue(root);
    mockReadGroupFile.mockImplementation(
      async (_db: any, _groupId: string, relPath: string) => {
        if (!(relPath in files)) {
          throw new Error(`Not found: ${relPath}`);
        }
        return files[relPath];
      },
    );

    const res = await discoverOkfBundles({} as any, DEFAULT_GROUP_ID);
    expect(res.bundles).toHaveLength(1);
    const bundle = res.bundles[0];
    expect(bundle.id).toBe("default");
    expect(bundle.okfVersion).toBe("0.3");
    expect(bundle.title).toBe("Project KB");
    expect(bundle.hasIndex).toBe(true);
    expect(bundle.hasLog).toBe(true);
    expect(bundle.concepts.map((c) => c.id)).toEqual([
      "concepts/arch",
      "overview",
    ]);

    const loaded = await loadOkfConcept(
      {} as any,
      DEFAULT_GROUP_ID,
      "concepts/arch",
    );
    expect(loaded.concept?.title).toBe("Architecture");
    expect(loaded.inboundLinks).toEqual(["overview"]);

    const loadedIndex = await loadOkfConcept(
      {} as any,
      DEFAULT_GROUP_ID,
      "index.md",
    );
    expect(loadedIndex.reservedFile?.name).toBe("index.md");
    expect(loadedIndex.reservedFile?.content).toContain("Project KB");
  });

  it("opts in workspace root bundle only when root index.md declares okf_version", async () => {
    const knowledgeDir = createMockDirectoryHandle("knowledge", {
      "local.md": createMockFileHandle("local.md"),
    });
    const root = createMockDirectoryHandle("root", {
      ".agents": createMockDirectoryHandle(".agents", {
        knowledge: knowledgeDir,
      }),
      "index.md": createMockFileHandle("index.md"),
      "guide.md": createMockFileHandle("guide.md"),
    });

    const files: Record<string, string> = {
      "index.md": '---\nokf_version: "0.3"\ntitle: Root Hub\n---\n# Root\n',
      "guide.md": "---\ntype: guide\ntitle: Guide\n---\n# Guide\n",
      ".agents/knowledge/local.md":
        "---\ntype: concept\ntitle: Local\n---\n# Local\n",
    };

    mockGetGroupDir.mockResolvedValue(root);
    mockReadGroupFile.mockImplementation(
      async (_db: any, _groupId: string, relPath: string) => {
        if (!(relPath in files)) {
          throw new Error(`Not found: ${relPath}`);
        }
        return files[relPath];
      },
    );

    const res = await discoverOkfBundles({} as any, DEFAULT_GROUP_ID);
    expect(res.bundles.map((b) => b.id)).toEqual(["default", "workspace"]);
    const ws = res.bundles.find((b) => b.id === "workspace")!;
    // .agents/knowledge/local.md must NOT be double-indexed inside workspace bundle
    expect(ws.concepts.map((c) => c.id)).toEqual(["guide"]);
  });

  it("inherits default group bundles in browser mode and skips inheritance in headless mode", async () => {
    const knowledgeDir = createMockDirectoryHandle("knowledge", {
      "shared.md": createMockFileHandle("shared.md"),
    });
    const defaultRoot = createMockDirectoryHandle("defaultRoot", {
      ".agents": createMockDirectoryHandle(".agents", {
        knowledge: knowledgeDir,
      }),
    });
    const customRoot = createMockDirectoryHandle("customRoot", {});

    mockGetGroupDir.mockImplementation(async (_db: any, gid: string) =>
      gid === DEFAULT_GROUP_ID ? defaultRoot : customRoot,
    );
    mockReadGroupFile.mockResolvedValue(
      "---\ntype: concept\ntitle: Shared\n---\n# Shared\n",
    );

    const browserRes = await discoverOkfBundles({} as any, "custom-group");
    expect(browserRes.bundles).toHaveLength(1);
    expect(browserRes.bundles[0].groupId).toBe(DEFAULT_GROUP_ID);

    mockIsHeadlessMode.mockReturnValue(true);
    const headlessRes = await discoverOkfBundles({} as any, "custom-group");
    expect(headlessRes.bundles).toEqual([]);
  });
});
