import { beforeEach, describe, expect, it, jest } from "@jest/globals";

const memFiles = new Map<string, string>();

function makeDirHandle(prefix: string): any {
  return {
    kind: "directory",
    name: prefix ? prefix.split("/").pop() : "root",
    getDirectoryHandle: jest.fn(
      async (childName: string, opts?: { create?: boolean }) => {
        const childPrefix = prefix ? `${prefix}/${childName}` : childName;
        const hasAny = Array.from(memFiles.keys()).some((k) =>
          k.startsWith(`${childPrefix}/`),
        );
        if (!hasAny && !opts?.create) {
          throw new Error(`Directory not found: ${childPrefix}`);
        }
        return makeDirHandle(childPrefix);
      },
    ),
    entries: async function* () {
      const seenDirs = new Set<string>();
      const start = prefix ? `${prefix}/` : "";
      for (const fullPath of memFiles.keys()) {
        if (!fullPath.startsWith(start)) continue;
        const rest = fullPath.slice(start.length);
        const slashIdx = rest.indexOf("/");
        if (slashIdx === -1) {
          yield [rest, { kind: "file", name: rest }];
        } else {
          const dirName = rest.slice(0, slashIdx);
          if (!seenDirs.has(dirName)) {
            seenDirs.add(dirName);
            yield [dirName, makeDirHandle(`${start}${dirName}`)];
          }
        }
      }
    },
  };
}

jest.unstable_mockModule("../../storage/get-group-dir.js", () => ({
  getGroupDir: jest.fn(async () => makeDirHandle("")),
}));
jest.unstable_mockModule("../../storage/read-group-file.js", () => ({
  readGroupFile: jest.fn(async (_db: any, _gid: string, p: string) => {
    const val = memFiles.get(p);
    if (val === undefined) throw new Error(`ENOENT: ${p}`);
    return val;
  }),
}));
jest.unstable_mockModule("../../storage/write-group-file.js", () => ({
  writeGroupFile: jest.fn(
    async (_db: any, _gid: string, p: string, content: string) => {
      memFiles.set(p, content);
    },
  ),
}));
jest.unstable_mockModule("../../storage/group-file-exists.js", () => ({
  groupFileExists: jest.fn(async (_db: any, _gid: string, p: string) =>
    memFiles.has(p),
  ),
}));
jest.unstable_mockModule("../../config/headless.js", () => ({
  isHeadlessMode: () => false,
}));

const {
  executeOkfInit,
  executeOkfAdd,
  executeOkfValidate,
  executeOkfIndex,
  executeOkfCommand,
} = await import("./execute-okf-tools.js");

describe("zero-token OKF OPFS tools & /okf command", () => {
  const db = {} as any;
  const groupId = "br:main";

  beforeEach(() => {
    memFiles.clear();
  });

  it("initializes .agents/knowledge without overwriting existing files unless force is true", async () => {
    const first = await executeOkfInit(db, { title: "Demo KB" }, groupId);
    expect(first).toContain("Initialized OKF v0.3 bundle");
    expect(memFiles.has(".agents/knowledge/index.md")).toBe(true);
    expect(memFiles.has(".agents/knowledge/log.md")).toBe(true);
    expect(memFiles.has(".agents/knowledge/overview.md")).toBe(true);

    memFiles.set(".agents/knowledge/overview.md", "custom overview");
    await executeOkfInit(db, { title: "Demo KB" }, groupId);
    expect(memFiles.get(".agents/knowledge/overview.md")).toBe(
      "custom overview",
    );

    await executeOkfInit(db, { title: "Forced KB", force: true }, groupId);
    expect(memFiles.get(".agents/knowledge/index.md")).toContain("Forced KB");
  });

  it("adds concepts, updates log.md and index.md, refuses overwrite, and rejects bad IDs", async () => {
    await executeOkfInit(db, { title: "Test KB" }, groupId);

    const added = await executeOkfAdd(
      db,
      {
        id: "metrics/mau",
        type: "Metric",
        title: "MAU",
        tags: ["growth", "kpi"],
        status: "stable",
        body: "Count distinct active users.",
      },
      groupId,
    );
    expect(added).toContain("Added OKF concept");
    expect(memFiles.get(".agents/knowledge/metrics/mau.md")).toContain(
      'type: "Metric"',
    );
    expect(memFiles.get(".agents/knowledge/log.md")).toContain("metrics/mau");
    expect(memFiles.get(".agents/knowledge/index.md")).toContain("## Metric");
    expect(memFiles.get(".agents/knowledge/index.md")).toContain("MAU");

    const dup = await executeOkfAdd(db, { id: "metrics/mau" }, groupId);
    expect(dup).toContain("already exists");

    for (const badId of [
      "",
      "index",
      "log",
      "../escape",
      ".hidden/note",
      "a\\b",
    ]) {
      const res = await executeOkfAdd(db, { id: badId }, groupId);
      expect(res).toContain("Error:");
    }

    const noSideEffects = await executeOkfAdd(
      db,
      {
        id: "notes/quiet",
        body: "Quiet note.",
        updateIndex: false,
        updateLog: false,
      },
      groupId,
    );
    expect(noSideEffects).toContain("notes/quiet");
    expect(memFiles.get(".agents/knowledge/log.md")).not.toContain(
      "notes/quiet",
    );
    expect(memFiles.get(".agents/knowledge/index.md")).not.toContain(
      "notes/quiet",
    );
  });

  it("validates and reindexes OPFS bundle cleanly", async () => {
    await executeOkfInit(db, { title: "Val KB" }, groupId);
    const validRes = await executeOkfValidate(db, { strict: true }, groupId);
    expect(validRes).toContain("VALID");
    expect(validRes).toContain("0 error(s), 0 warning(s)");

    // Add a broken link and stale concept
    memFiles.set(
      ".agents/knowledge/broken.md",
      '---\ntype: concept\ntitle: Broken\nstale_after: "2020-01-01T00:00:00Z"\n---\nSee [Missing](missing.md).\n',
    );
    const invalidRes = await executeOkfValidate(db, {}, groupId);
    expect(invalidRes).toContain("INVALID");
    expect(invalidRes).toContain("broken-link");
    expect(invalidRes).toContain("stale-concept");

    const reindexRes = await executeOkfIndex(
      db,
      { title: "Reindexed KB" },
      groupId,
    );
    expect(reindexRes).toContain("Updated .agents/knowledge/index.md");
    expect(memFiles.get(".agents/knowledge/index.md")).toContain(
      'title: "Reindexed KB"',
    );
    expect(memFiles.get(".agents/knowledge/index.md")).toContain("Broken");
  });

  it("dispatches all /okf zero-token subcommands via rawInput", async () => {
    expect(await executeOkfCommand(db, { rawInput: "" }, groupId)).toContain(
      "/okf init",
    );
    expect(
      await executeOkfCommand(db, { rawInput: "bogus" }, groupId),
    ).toContain("Unknown /okf command");

    expect(
      await executeOkfCommand(
        db,
        { rawInput: 'init --title "Slash KB"' },
        groupId,
      ),
    ).toContain("Initialized OKF v0.3 bundle");

    expect(
      await executeOkfCommand(
        db,
        {
          rawInput:
            'add metrics/mau --type Metric --title "MAU" --body "Active users."',
        },
        groupId,
      ),
    ).toContain("Added OKF concept");

    expect(
      await executeOkfCommand(db, { rawInput: "list --type Metric" }, groupId),
    ).toContain("metrics/mau");

    expect(
      await executeOkfCommand(db, { rawInput: "read metrics/mau" }, groupId),
    ).toContain("Active users.");

    expect(
      await executeOkfCommand(db, { rawInput: "validate" }, groupId),
    ).toContain("VALID");

    expect(
      await executeOkfCommand(db, { rawInput: "index" }, groupId),
    ).toContain("Updated .agents/knowledge/index.md");
  });
});
