import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from "@jest/globals";
import {
  emitBlueskyArtifacts,
  readExistingAtprotoDid,
} from "./emit-bluesky-artifacts.js";

describe("emitBlueskyArtifacts", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(path.join(tmpdir(), "sc-bsky-emit-"));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it("does nothing when Bluesky is omitted or disabled", async () => {
    const res1 = await emitBlueskyArtifacts({}, tempDir);
    const res2 = await emitBlueskyArtifacts(
      { bluesky: { enabled: false, did: "did:plc:ewvi7nxzyoun6zhxrhs64oiz" } },
      tempDir,
    );

    expect(res1.emitted).toBe(false);
    expect(res2.emitted).toBe(false);
    await expect(
      stat(path.join(tempDir, ".well-known", "atproto-did")),
    ).rejects.toThrow();
  });

  it("skips emitting cleanly with notice when enabled without DID", async () => {
    const logger = jest.fn();
    const res = await emitBlueskyArtifacts(
      { bluesky: { enabled: true, handle: "infinitym.ca", did: "" } },
      tempDir,
      { logger },
    );

    expect(res.emitted).toBe(false);
    expect(res.didSkipped).toBe(true);
    expect(logger).toHaveBeenCalledWith(
      expect.stringContaining("skipping /.well-known/atproto-did"),
    );
  });

  it("emits .well-known/atproto-did from config or BLUESKY_DID env override", async () => {
    const did = "did:plc:ewvi7nxzyoun6zhxrhs64oiz";
    const res = await emitBlueskyArtifacts(
      { bluesky: { enabled: true, handle: "infinitym.ca", did: "" } },
      tempDir,
      { env: { BLUESKY_DID: did }, logger: () => {} },
    );

    expect(res.emitted).toBe(true);
    expect(res.didFilePath).toBe(
      path.join(tempDir, ".well-known", "atproto-did"),
    );
    const content = await readFile(res.didFilePath!, "utf8");
    expect(content).toBe(did);
  });

  it("throws on malformed DID", async () => {
    await expect(
      emitBlueskyArtifacts(
        { bluesky: { enabled: true, did: "not-a-valid-did" } },
        tempDir,
        { logger: () => {} },
      ),
    ).rejects.toThrow(/Invalid Bluesky DID/);
  });

  it("respects emitAtprotoDid: false and singleFile mode", async () => {
    const did = "did:plc:ewvi7nxzyoun6zhxrhs64oiz";
    const r1 = await emitBlueskyArtifacts(
      { bluesky: { enabled: true, did, emitAtprotoDid: false } },
      tempDir,
    );
    const r2 = await emitBlueskyArtifacts(
      { bluesky: { enabled: true, did } },
      tempDir,
      { singleFile: true },
    );

    expect(r1.emitted).toBe(false);
    expect(r2.emitted).toBe(false);
  });

  it("falls back to a valid existing .well-known/atproto-did when enabled without DID", async () => {
    const did = "did:plc:mqqqai6uxs6iml26eajlgfhw";
    const wellKnownDir = path.join(tempDir, ".well-known");
    await mkdir(wellKnownDir, { recursive: true });
    await writeFile(path.join(wellKnownDir, "atproto-did"), `${did}\n`, "utf8");

    expect(await readExistingAtprotoDid(tempDir)).toBe(did);

    const logger = jest.fn();
    const res = await emitBlueskyArtifacts(
      { bluesky: { enabled: true, handle: "infinitym.ca", did: "" } },
      tempDir,
      { logger },
    );

    expect(res.emitted).toBe(false);
    expect(res.existingDid).toBe(true);
    expect(res.didSkipped).toBeUndefined();
    expect(res.normalized.did).toBe(did);
    expect(logger).toHaveBeenCalledWith(
      expect.stringContaining(
        `Using existing .well-known/atproto-did (${did})`,
      ),
    );

    // Disabled config ignores existing file
    const disabledRes = await emitBlueskyArtifacts(
      { bluesky: { enabled: false } },
      tempDir,
      { logger: jest.fn() },
    );
    expect(disabledRes.emitted).toBe(false);
    expect(disabledRes.existingDid).toBeUndefined();
  });

  it("ignores invalid existing .well-known/atproto-did files", async () => {
    const wellKnownDir = path.join(tempDir, ".well-known");
    await mkdir(wellKnownDir, { recursive: true });
    await writeFile(
      path.join(wellKnownDir, "atproto-did"),
      "not-a-did",
      "utf8",
    );

    expect(await readExistingAtprotoDid(tempDir)).toBeNull();

    const logger = jest.fn();
    const res = await emitBlueskyArtifacts(
      { bluesky: { enabled: true, handle: "infinitym.ca", did: "" } },
      tempDir,
      { logger },
    );
    expect(res.emitted).toBe(false);
    expect(res.didSkipped).toBe(true);
    expect(res.existingDid).toBeUndefined();
  });
});
