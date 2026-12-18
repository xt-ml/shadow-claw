import { describe, expect, it, jest } from "@jest/globals";

import { DESKTOP_DUMP_MARKER } from "../../utils/desktop-entry.js";
import { handleVMAppsRequest } from "./handle-vm-apps-request.js";

const DUMP = `${DESKTOP_DUMP_MARKER} /usr/share/applications/golf.desktop\n[Desktop Entry]\nType=Application\nName=Golf\nExec=golf`;

function deps() {
  return {
    exec: jest.fn(async () => ({
      stdout: DUMP,
      stderr: "",
      exitCode: 0,
      timedOut: false,
    })),
    sleep: async () => {},
    getAllowList: async () => [] as string[],
    terminal: { isActive: () => false, send: () => false },
  };
}

describe("handleVMAppsRequest", () => {
  it("lists apps", async () => {
    const result = (await handleVMAppsRequest(
      {} as any,
      { action: "list" },
      deps(),
    )) as any[];
    expect(result.map((a) => a.id)).toEqual(["golf.desktop"]);
  });

  it("returns a failure for an unknown launch id", async () => {
    const result = (await handleVMAppsRequest(
      {} as any,
      { action: "launch", id: "nope" },
      deps(),
    )) as any;
    expect(result.ok).toBe(false);
  });

  it("rejects unknown actions", async () => {
    await expect(
      handleVMAppsRequest({} as any, { action: "rm" }, deps()),
    ).rejects.toThrow(/Unknown vm-apps action/);
  });
});
