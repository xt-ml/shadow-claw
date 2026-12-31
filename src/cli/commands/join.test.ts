import { jest } from "@jest/globals";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  encodePeerInvite,
  generateInviteSecret,
} from "../../utils/peer-invite.js";
import { runJoinCommand } from "./join.js";

describe("runJoinCommand", () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "sc-join-test-"));
    jest.spyOn(console, "log").mockImplementation(() => {});
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
    jest.restoreAllMocks();
  });

  it("parses and persists a ?join= peer invite without accepting custom server by default", async () => {
    const secret = generateInviteSecret();
    const encoded = await encodePeerInvite({
      v: 1,
      type: "peer",
      id: "remote-peer-1",
      name: "Bob",
      k: secret,
      token: "tok-1",
      server: {
        host: "custom.example.com",
        port: 9443,
        path: "/pjs",
        secure: true,
      },
    });

    const result = await runJoinCommand(
      `https://xt-ml.github.io/shadow-claw/?join=${encodeURIComponent(encoded)}`,
      { cacheDir: tempDir, quiet: true },
    );

    expect(result.bundle.type).toBe("peer");
    expect(result.bundle.id).toBe("remote-peer-1");
    expect(result.serverAccepted).toBe(false);
    expect(result.serverIgnored).toBe(true);
    expect(result.myPeerId).toBeTruthy();

    const persisted = JSON.parse(readFileSync(result.configPath!, "utf8"));
    expect(persisted.trustedPeerIds).toContain("remote-peer-1");
    expect(persisted.server).toBeUndefined();
    expect(persisted.pendingInviteTokens["remote-peer-1"]).toBe("tok-1");
  });

  it("applies custom signaling server when --accept-server is passed", async () => {
    const encoded = await encodePeerInvite({
      v: 1,
      type: "room",
      id: "room-9",
      host: "host-9",
      name: "Ops",
      server: { host: "home.local", port: 8888, path: "/", secure: false },
    });

    const result = await runJoinCommand(
      `https://xt-ml.github.io/shadow-claw/?join=${encodeURIComponent(encoded)}`,
      { cacheDir: tempDir, acceptServer: true, quiet: true },
    );

    expect(result.serverAccepted).toBe(true);
    expect(result.serverIgnored).toBe(false);

    const persisted = JSON.parse(readFileSync(result.configPath!, "utf8"));
    expect(persisted.trustedPeerIds).toContain("host-9");
    expect(persisted.rooms["room-9"]).toEqual(
      expect.objectContaining({
        roomId: "room-9",
        hostPeerId: "host-9",
        name: "Ops",
      }),
    );
    expect(persisted.server).toEqual({
      host: "home.local",
      port: 8888,
      path: "/",
      secure: false,
    });
  });

  it("supports legacy ?peer= and ?room= URLs and --dry-run", async () => {
    const res1 = await runJoinCommand(
      "https://xt-ml.github.io/shadow-claw/?peer=legacy-1",
      { cacheDir: tempDir, dryRun: true, quiet: true },
    );
    expect(res1.bundle).toEqual({ v: 1, type: "peer", id: "legacy-1" });
    expect(res1.configPath).toBeUndefined();

    const res2 = await runJoinCommand(
      "https://xt-ml.github.io/shadow-claw/?room=r2&host=h2&name=Demo",
      { cacheDir: tempDir, quiet: true },
    );
    expect(res2.bundle).toEqual({
      v: 1,
      type: "room",
      id: "r2",
      host: "h2",
      name: "Demo",
    });
  });

  it("throws a descriptive error for invalid or non-join URLs", async () => {
    await expect(
      runJoinCommand("https://xt-ml.github.io/shadow-claw/", {
        cacheDir: tempDir,
        quiet: true,
      }),
    ).rejects.toThrow(/no join/i);

    await expect(
      runJoinCommand("not a url", { cacheDir: tempDir, quiet: true }),
    ).rejects.toThrow(/invalid/i);
  });
});
