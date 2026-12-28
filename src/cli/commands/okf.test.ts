import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from "@jest/globals";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { runOkfCommand, resolveOkfBundleDir } from "./okf.js";

describe("shadow-claw okf CLI command", () => {
  let tmpDir: string;
  let logSpy: jest.SpiedFunction<typeof console.log>;
  let errSpy: jest.SpiedFunction<typeof console.error>;
  let stdoutSpy: jest.SpiedFunction<typeof process.stdout.write>;

  beforeEach(async () => {
    tmpDir = await mkdtemp(path.join(os.tmpdir(), "sc-okf-cli-"));
    logSpy = jest.spyOn(console, "log").mockImplementation(() => {});
    errSpy = jest.spyOn(console, "error").mockImplementation(() => {});
    stdoutSpy = jest
      .spyOn(process.stdout, "write")
      .mockImplementation(() => true);
  });

  afterEach(async () => {
    logSpy.mockRestore();
    errSpy.mockRestore();
    stdoutSpy.mockRestore();
    await rm(tmpDir, { recursive: true, force: true });
  });

  it("initializes, validates, indexes, and lists a bundle", async () => {
    const bundleDir = path.join(tmpDir, ".agents", "knowledge");

    const initCode = await runOkfCommand("init", bundleDir, {
      title: "Test KB",
      description: "Knowledge for tests",
      quiet: true,
    });
    expect(initCode).toBe(0);

    const indexRaw = await readFile(path.join(bundleDir, "index.md"), "utf8");
    expect(indexRaw).toContain('okf_version: "0.3"');
    expect(indexRaw).toContain('title: "Test KB"');

    const validateCode = await runOkfCommand("validate", bundleDir, {
      strict: true,
      quiet: true,
    });
    expect(validateCode).toBe(0);

    // Add a second concept and regenerate index
    await writeFile(
      path.join(bundleDir, "metric.md"),
      '---\ntype: Metric\ntitle: Conversion Rate\nstatus: stable\ntags: [growth]\nstale_after: "2020-01-01T00:00:00Z"\n---\n# Conversion Rate\n',
      "utf8",
    );

    const indexCode = await runOkfCommand("index", bundleDir, {
      quiet: true,
    });
    expect(indexCode).toBe(0);

    const updatedIndex = await readFile(
      path.join(bundleDir, "index.md"),
      "utf8",
    );
    expect(updatedIndex).toContain("## Metric");
    expect(updatedIndex).toContain("Conversion Rate");

    // Non-strict validate passes with stale warning; strict fails
    expect(await runOkfCommand("validate", bundleDir, { quiet: true })).toBe(0);
    expect(
      await runOkfCommand("validate", bundleDir, { strict: true, quiet: true }),
    ).toBe(1);

    // List with JSON filter
    const listCode = await runOkfCommand("list", bundleDir, {
      type: "metric",
      stale: true,
      json: true,
    });
    expect(listCode).toBe(0);
    const parsedList = JSON.parse(String(logSpy.mock.calls.at(-1)?.[0]));
    expect(parsedList.concepts).toHaveLength(1);
    expect(parsedList.concepts[0].id).toBe("metric");

    // resolveOkfBundleDir picks nested .agents/knowledge when root index.md lacks okf_version
    const resolved = await resolveOkfBundleDir(tmpDir);
    expect(resolved).toBe(bundleDir);
  });

  it("fails validation on broken links and returns 1 for unknown action", async () => {
    const bundleDir = path.join(tmpDir, "kb");
    await runOkfCommand("init", bundleDir, { quiet: true });
    await writeFile(
      path.join(bundleDir, "broken.md"),
      "---\ntype: concept\ntitle: Broken\n---\nSee [Missing](missing.md).\n",
      "utf8",
    );

    expect(await runOkfCommand("validate", bundleDir, { quiet: true })).toBe(1);
    expect(await runOkfCommand("unknown", bundleDir)).toBe(1);
  });

  it("adds concepts via okf add, updates log.md and index.md, refuses overwrite, and rejects traversal IDs", async () => {
    const bundleDir = path.join(tmpDir, ".agents", "knowledge");
    await runOkfCommand("init", bundleDir, { quiet: true });

    const addCode = await runOkfCommand("add", "metrics/mau", {
      dir: bundleDir,
      type: "Metric",
      title: "MAU",
      tags: "growth,kpi",
      status: "stable",
      body: "Count distinct active users.",
      quiet: true,
    } as any);
    expect(addCode).toBe(0);

    const mauRaw = await readFile(
      path.join(bundleDir, "metrics/mau.md"),
      "utf8",
    );
    expect(mauRaw).toContain('type: "Metric"');
    expect(mauRaw).toContain("Count distinct active users.");

    const logRaw = await readFile(path.join(bundleDir, "log.md"), "utf8");
    expect(logRaw).toContain("metrics/mau");

    const idxRaw = await readFile(path.join(bundleDir, "index.md"), "utf8");
    expect(idxRaw).toContain("## Metric");
    expect(idxRaw).toContain("MAU");

    // Refuses overwrite without --force
    const dupCode = await runOkfCommand("add", "metrics/mau", {
      dir: bundleDir,
      body: "Duplicate",
      quiet: true,
    } as any);
    expect(dupCode).toBe(1);

    // Rejects traversal / reserved IDs
    expect(
      await runOkfCommand("add", "../escape", {
        dir: bundleDir,
        quiet: true,
      } as any),
    ).toBe(1);
    expect(
      await runOkfCommand("add", "index", {
        dir: bundleDir,
        quiet: true,
      } as any),
    ).toBe(1);
  });
});
