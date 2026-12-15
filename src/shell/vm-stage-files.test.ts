import {
  DEFAULT_MAX_STAGE_FILES,
  DEFAULT_MAX_STAGE_FILE_BYTES,
  DEFAULT_MAX_STAGE_TOTAL_BYTES,
  DEFAULT_STAGE_DIR,
  guestPathToFileUri,
  normalizeStagingDir,
  resolveUniqueStagedName,
  sanitizeStagedFileName,
  stagingDirToWorkspaceRelDir,
  validateStagingFiles,
} from "./vm-stage-files.js";

describe("vm-stage-files", () => {
  it("normalizes stagingDir and rejects traversal or relative paths", () => {
    expect(normalizeStagingDir(undefined)).toBe(DEFAULT_STAGE_DIR);
    expect(normalizeStagingDir("")).toBe(DEFAULT_STAGE_DIR);
    expect(normalizeStagingDir("drops")).toBe(DEFAULT_STAGE_DIR);
    expect(normalizeStagingDir("/home/user/../etc")).toBe(DEFAULT_STAGE_DIR);
    expect(normalizeStagingDir("/home/user/drops/")).toBe("/home/user/drops");
    expect(normalizeStagingDir("/tmp//custom/")).toBe("/tmp/custom");
    expect(normalizeStagingDir("/")).toBe(DEFAULT_STAGE_DIR);
  });

  it("maps stagingDir under /home/user to workspace-relative directory", () => {
    expect(stagingDirToWorkspaceRelDir("/home/user")).toBe("");
    expect(stagingDirToWorkspaceRelDir("/home/user/drops")).toBe("drops");
    expect(stagingDirToWorkspaceRelDir("/home/user/drops/sub")).toBe(
      "drops/sub",
    );
    expect(stagingDirToWorkspaceRelDir("/tmp/shadow-claw-drops")).toBeNull();
  });

  it("sanitizes staged file names and prevents traversal/dot names", () => {
    expect(sanitizeStagedFileName("../../etc/passwd", "drop-1")).toBe("passwd");
    expect(sanitizeStagedFileName("my drawing (final).svg", "drop-1")).toBe(
      "my-drawing-final-.svg",
    );
    expect(sanitizeStagedFileName("...", "drop-1")).toBe("drop-1.txt");
    expect(sanitizeStagedFileName("..", "drop-1")).toBe("drop-1.txt");
    const longName = `${"a".repeat(220)}.png`;
    const shortened = sanitizeStagedFileName(longName, "drop-1");
    expect(shortened.length).toBeLessThanOrEqual(180);
    expect(shortened.endsWith(".png")).toBe(true);
  });

  it("deduplicates colliding file names before extension", () => {
    const taken = new Set(["photo.png", "photo-2.png", "README"]);
    expect(resolveUniqueStagedName("other.png", (n) => taken.has(n))).toBe(
      "other.png",
    );
    expect(resolveUniqueStagedName("photo.png", (n) => taken.has(n))).toBe(
      "photo-3.png",
    );
    expect(resolveUniqueStagedName("README", (n) => taken.has(n))).toBe(
      "README-2",
    );
  });

  it("encodes guest paths to RFC 3986 file:// URIs", () => {
    expect(guestPathToFileUri("/home/user/drops/photo.png")).toBe(
      "file:///home/user/drops/photo.png",
    );
    expect(guestPathToFileUri("/home/user/drops/my file #1%.svg")).toBe(
      "file:///home/user/drops/my%20file%20%231%25.svg",
    );
  });

  it("validates file count, per-file byte limit, and total byte limit", () => {
    expect(() => validateStagingFiles([])).toThrow(/at least one/i);

    expect(() =>
      validateStagingFiles([{ name: "ok.txt", bytes: new Uint8Array(10) }]),
    ).not.toThrow();

    expect(() =>
      validateStagingFiles([{ name: "big.bin", bytes: new Uint8Array(2048) }], {
        maxFileBytes: 1024,
      }),
    ).toThrow(/exceeds/i);

    expect(() =>
      validateStagingFiles(
        [
          { name: "a.bin", bytes: new Uint8Array(600) },
          { name: "b.bin", bytes: new Uint8Array(600) },
        ],
        { maxFileBytes: 1000, maxTotalBytes: 1024 },
      ),
    ).toThrow(/total/i);

    expect(() =>
      validateStagingFiles(
        Array.from({ length: 3 }, (_, i) => ({
          name: `f${i}.txt`,
          bytes: new Uint8Array(1),
        })),
        { maxFilesPerDrop: 2 },
      ),
    ).toThrow(/maximum/i);

    expect(DEFAULT_MAX_STAGE_FILE_BYTES).toBe(100 * 1024 * 1024);
    expect(DEFAULT_MAX_STAGE_TOTAL_BYTES).toBe(256 * 1024 * 1024);
    expect(DEFAULT_MAX_STAGE_FILES).toBe(50);
  });
});
