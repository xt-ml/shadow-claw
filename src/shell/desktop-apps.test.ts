import { describe, expect, it, jest } from "@jest/globals";

import {
  DESKTOP_DUMP_MARKER,
  LAUNCH_STATE_DIR,
} from "../utils/desktop-entry.js";
import {
  launchDesktopApp,
  listDesktopApps,
  parseAllowListConfig,
  readDesktopAppIcon,
  type DesktopAppsDeps,
} from "./desktop-apps.js";

const DUMP = [
  `${DESKTOP_DUMP_MARKER} /usr/share/applications/freecell.desktop`,
  "[Desktop Entry]\nType=Application\nName=FreeCell\nExec=/usr/bin/freecell %f\nIcon=freecell",
  `${DESKTOP_DUMP_MARKER} /usr/share/applications/top.desktop`,
  "[Desktop Entry]\nType=Application\nName=Top\nExec=top\nTerminal=true",
  `${DESKTOP_DUMP_MARKER} /usr/share/applications/nodisplay.desktop`,
  "[Desktop Entry]\nType=Application\nName=Nope\nExec=nope\nNoDisplay=true",
].join("\n");

function ok(stdout = "") {
  return { stdout, stderr: "", exitCode: 0, timedOut: false };
}

function makeDeps(
  responses: Array<
    ReturnType<typeof ok> | ((cmd: string) => ReturnType<typeof ok>)
  >,
  overrides: Partial<DesktopAppsDeps> = {},
) {
  const calls: string[] = [];
  const exec = jest.fn(async (cmd: string) => {
    calls.push(cmd);
    const next = responses.shift();
    if (!next) {
      return ok();
    }
    return typeof next === "function" ? next(cmd) : next;
  });
  const deps: DesktopAppsDeps = {
    exec,
    sleep: async () => {},
    newId: () => "launch1",
    getAllowList: async () => [],
    terminal: { isActive: () => false, send: () => false },
    ...overrides,
  };
  return { deps, calls, exec };
}

describe("listDesktopApps", () => {
  it("returns visible apps with display fields", async () => {
    const { deps } = makeDeps([ok(DUMP)]);
    const apps = await listDesktopApps(deps);
    expect(apps.map((a) => a.id)).toEqual(["freecell.desktop", "top.desktop"]);
    expect(apps[0]).toMatchObject({
      name: "FreeCell",
      icon: "freecell",
      terminal: false,
    });
  });

  it("applies the allowList", async () => {
    const { deps } = makeDeps([ok(DUMP)], {
      getAllowList: async () => ["/usr/bin/"],
    });
    const apps = await listDesktopApps(deps);
    expect(apps.map((a) => a.id)).toEqual(["freecell.desktop"]);
  });

  it("throws when the guest command fails", async () => {
    const { deps } = makeDeps([
      {
        stdout: "",
        stderr: "WebVM is not ready.",
        exitCode: 1,
        timedOut: false,
      },
    ]);
    await expect(listDesktopApps(deps)).rejects.toThrow(/not ready/);
  });
});

describe("launchDesktopApp", () => {
  it("launches GUI apps detached and reports running", async () => {
    const { deps, calls } = makeDeps([ok(DUMP), ok(), ok("RUNNING\n")]);
    const result = await launchDesktopApp(deps, "freecell.desktop");
    expect(result).toMatchObject({
      ok: true,
      mode: "gui",
      id: "freecell.desktop",
      exited: false,
    });
    expect(calls[1]).toContain("setsid");
    expect(calls[1]).toContain("/usr/bin/freecell");
    expect(calls[1]).not.toContain("%f");
    expect(calls[1]).toContain(`${LAUNCH_STATE_DIR}/launch1`);
  });

  it("surfaces stderr when the app exits non-zero", async () => {
    const { deps } = makeDeps([
      ok(DUMP),
      ok(),
      ok("EXIT 127\nfreecell: not found"),
    ]);
    const result = await launchDesktopApp(deps, "freecell.desktop");
    expect(result.ok).toBe(false);
    expect(result).toMatchObject({
      exited: true,
      exitCode: 127,
      stderr: "freecell: not found",
    });
    expect(result.error).toMatch(/exited with code 127/);
  });

  it("treats an immediate clean exit as a single-instance hand-off", async () => {
    const { deps } = makeDeps([ok(DUMP), ok(), ok("EXIT 0\n")]);
    const result = await launchDesktopApp(deps, "freecell.desktop");
    expect(result).toMatchObject({ ok: true, exited: true, exitCode: 0 });
  });

  it("rejects unknown and disallowed ids without launching", async () => {
    const unknown = makeDeps([ok(DUMP)]);
    expect(
      (await launchDesktopApp(unknown.deps, "missing.desktop")).error,
    ).toMatch(/not found/i);
    expect(unknown.exec).toHaveBeenCalledTimes(1);

    const blocked = makeDeps([ok(DUMP)], {
      getAllowList: async () => ["top"],
    });
    const result = await launchDesktopApp(blocked.deps, "freecell.desktop");
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/not found/i);
    expect(blocked.exec).toHaveBeenCalledTimes(1);
  });

  it("sends Terminal=true apps to the active terminal", async () => {
    const send = jest.fn(() => true);
    const { deps, exec } = makeDeps([ok(DUMP)], {
      terminal: { isActive: () => true, send },
    });
    const result = await launchDesktopApp(deps, "top.desktop");
    expect(send).toHaveBeenCalledWith("'top'\r");
    expect(result).toMatchObject({
      ok: true,
      mode: "terminal",
      terminalSent: true,
      command: "'top'",
    });
    expect(exec).toHaveBeenCalledTimes(1);
  });

  it("reports needsTerminal when no terminal is attached", async () => {
    const { deps } = makeDeps([ok(DUMP)]);
    const result = await launchDesktopApp(deps, "top.desktop");
    expect(result).toMatchObject({
      ok: true,
      mode: "terminal",
      terminalSent: false,
      command: "'top'",
    });
  });
});

describe("readDesktopAppIcon", () => {
  it("picks the best candidate and returns base64 bytes", async () => {
    const { deps, calls } = makeDeps([
      ok(
        [
          "/usr/share/icons/hicolor/16x16/apps/freecell.png",
          "/usr/share/icons/hicolor/64x64/apps/freecell.png",
        ].join("\n"),
      ),
      ok("iVBORw0KGgo=\n"),
    ]);
    const icon = await readDesktopAppIcon(deps, "freecell");
    expect(icon).toEqual({
      path: "/usr/share/icons/hicolor/64x64/apps/freecell.png",
      mime: "image/png",
      base64: "iVBORw0KGgo=",
    });
    expect(calls[1]).toContain("base64");
  });

  it("returns null when nothing matches", async () => {
    const { deps } = makeDeps([ok("")]);
    expect(await readDesktopAppIcon(deps, "nothing")).toBeNull();
    expect(await readDesktopAppIcon(deps, "../etc/passwd")).toBeNull();
  });
});

describe("parseAllowListConfig", () => {
  it("treats a missing value as the documented allow-any default", () => {
    expect(parseAllowListConfig(undefined)).toEqual([]);
    expect(parseAllowListConfig("")).toEqual([]);
  });

  it("rejects malformed or non-list stored policy instead of allowing everything", () => {
    expect(() => parseAllowListConfig("{")).toThrow(/allowList/i);
    expect(() => parseAllowListConfig('{"path":"/usr/bin/"}')).toThrow(
      /allowList/i,
    );
  });
});
