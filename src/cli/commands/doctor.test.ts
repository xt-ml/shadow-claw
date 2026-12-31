import { jest } from "@jest/globals";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { runDoctorCommand } from "./doctor.js";

describe("runDoctorCommand", () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "sc-doctor-test-"));
    jest.spyOn(console, "log").mockImplementation(() => {});
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
    jest.restoreAllMocks();
  });

  it("collects runtime, WebRTC, peer ID, mDNS, STUN, and post-quantum diagnostics", async () => {
    const report = await runDoctorCommand({
      cacheDir: tempDir,
      skipNetwork: true,
      quiet: true,
    });

    expect(report.nodeVersion).toBeTruthy();
    expect(report.opensslVersion).toBeTruthy();
    expect(typeof report.webrtcAvailable).toBe("boolean");
    expect(report.cliPeerId).toBeTruthy();
    expect(report.mdnsAvailable).toBe(true);
    expect(report.stun.status).toBe("skipped");
    expect(report.postQuantum).toEqual(
      expect.objectContaining({
        webCryptoEcdsaP384: true,
        nativeMlKem768: expect.any(Boolean),
        nativeMlDsa44: expect.any(Boolean),
        nativeMlDsa65: expect.any(Boolean),
        classicalFallbackWarning: expect.any(Boolean),
      }),
    );
  });

  it("uses injected STUN probe and reports reflexive address / JSON output", async () => {
    const stunProbe = jest.fn(async () => ({
      status: "ok" as const,
      server: "stun.l.google.com:19302",
      reflexiveAddress: "203.0.113.42:54321",
      latencyMs: 18,
    }));

    const report = await runDoctorCommand({
      cacheDir: tempDir,
      json: true,
      stunProbe,
    });

    expect(stunProbe).toHaveBeenCalled();
    expect(report.stun.status).toBe("ok");
    expect(report.stun.reflexiveAddress).toBe("203.0.113.42:54321");
    expect(console.log).toHaveBeenCalledWith(
      expect.stringContaining('"postQuantum"'),
    );
  });
});
