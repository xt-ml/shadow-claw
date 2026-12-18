import { describe, expect, it } from "@jest/globals";

import {
  DESKTOP_DUMP_MARKER,
  buildIconLookupScript,
  buildLaunchProbeScript,
  buildLaunchScript,
  buildListScript,
  getExecProgram,
  iconMimeType,
  isDesktopEntryVisible,
  isLaunchAllowed,
  listDesktopEntries,
  parseDesktopDump,
  parseDesktopEntry,
  parseLaunchProbe,
  pickBestIcon,
  shellQuote,
  stripExecFieldCodes,
} from "./desktop-entry.js";

const FREECELL = `[Desktop Entry]
Type=Application
Name=FreeCell
Name[fr]=Cellule libre
Comment=Card game
Exec=freecell
Icon=freecell
Terminal=false
Categories=Game;CardGame;
`;

describe("parseDesktopEntry", () => {
  it("parses core keys and ignores localized keys", () => {
    const entry = parseDesktopEntry(
      FREECELL,
      "/usr/share/applications/freecell.desktop",
    );
    expect(entry).toMatchObject({
      id: "freecell.desktop",
      path: "/usr/share/applications/freecell.desktop",
      name: "FreeCell",
      comment: "Card game",
      exec: "freecell",
      icon: "freecell",
      terminal: false,
      type: "Application",
      categories: ["Game", "CardGame"],
      noDisplay: false,
      hidden: false,
    });
  });

  it("only reads the [Desktop Entry] group and honors boolean/list keys", () => {
    const entry = parseDesktopEntry(
      `# comment
[Desktop Entry]
Type=Application
Name=Top
Exec=top
Terminal=true
NoDisplay=true
Hidden=false
OnlyShowIn=GNOME;KDE;
NotShowIn=XFCE;
Path=/tmp

[Desktop Action new]
Name=New
Exec=other
`,
      "/x/top.desktop",
    );
    expect(entry).toMatchObject({
      name: "Top",
      exec: "top",
      terminal: true,
      noDisplay: true,
      hidden: false,
      onlyShowIn: ["GNOME", "KDE"],
      notShowIn: ["XFCE"],
      workingDir: "/tmp",
    });
  });

  it("returns null when there is no Desktop Entry group", () => {
    expect(parseDesktopEntry("Name=x\nExec=y", "/a.desktop")).toBeNull();
  });

  it("falls back to the file id for a missing Name", () => {
    const entry = parseDesktopEntry(
      "[Desktop Entry]\nType=Application\nExec=a",
      "/a/b.desktop",
    );
    expect(entry?.name).toBe("b");
  });
});

describe("isDesktopEntryVisible", () => {
  const base = parseDesktopEntry(FREECELL, "/a/freecell.desktop")!;

  it("shows regular applications", () => {
    expect(isDesktopEntryVisible(base)).toBe(true);
  });

  it("hides NoDisplay, Hidden, non-Application and Exec-less entries", () => {
    expect(isDesktopEntryVisible({ ...base, noDisplay: true })).toBe(false);
    expect(isDesktopEntryVisible({ ...base, hidden: true })).toBe(false);
    expect(isDesktopEntryVisible({ ...base, type: "Link" })).toBe(false);
    expect(isDesktopEntryVisible({ ...base, exec: "" })).toBe(false);
  });

  it("applies OnlyShowIn / NotShowIn against the current desktop", () => {
    expect(isDesktopEntryVisible({ ...base, onlyShowIn: ["GNOME"] }, {})).toBe(
      false,
    );
    expect(
      isDesktopEntryVisible(
        { ...base, onlyShowIn: ["GNOME"] },
        { currentDesktop: ["GNOME"] },
      ),
    ).toBe(true);
    expect(
      isDesktopEntryVisible(
        { ...base, notShowIn: ["ShadowClaw"] },
        { currentDesktop: ["ShadowClaw"] },
      ),
    ).toBe(false);
    expect(isDesktopEntryVisible({ ...base, notShowIn: ["GNOME"] }, {})).toBe(
      true,
    );
  });
});

describe("exec handling", () => {
  it("strips field codes and preserves argument boundaries safely", () => {
    expect(stripExecFieldCodes("gimp-2.10 %U")).toBe("'gimp-2.10'");
    expect(stripExecFieldCodes('sh -c "echo %f 100%%"')).toBe(
      "'sh' '-c' 'echo  100%'",
    );
    expect(stripExecFieldCodes("app --icon %i --name %c %k")).toBe(
      "'app' '--icon' '--name'",
    );
    expect(
      stripExecFieldCodes(
        '"/opt/My App/run" --title "A $label" 100%%; echo injected',
      ),
    ).toBe("'/opt/My App/run' '--title' 'A $label' '100%;' 'echo' 'injected'");
  });

  it("extracts the executable program", () => {
    expect(getExecProgram("/usr/bin/freecell %f")).toBe("/usr/bin/freecell");
    expect(getExecProgram('"/opt/my app/run" --x')).toBe("/opt/my app/run");
    expect(getExecProgram("env FOO=1 app")).toBe("env");
    expect(getExecProgram("")).toBe("");
  });
});

describe("isLaunchAllowed", () => {
  const entry = parseDesktopEntry(
    "[Desktop Entry]\nType=Application\nName=F\nExec=/usr/bin/freecell %f",
    "/usr/share/applications/freecell.desktop",
  )!;

  it("allows everything for an empty allowList", () => {
    expect(isLaunchAllowed(entry, [])).toBe(true);
    expect(isLaunchAllowed(entry, undefined)).toBe(true);
  });

  it("matches desktop path, program path/basename, and directory prefixes", () => {
    expect(
      isLaunchAllowed(entry, ["/usr/share/applications/freecell.desktop"]),
    ).toBe(true);
    expect(isLaunchAllowed(entry, ["/usr/bin/freecell"])).toBe(true);
    expect(isLaunchAllowed(entry, ["freecell"])).toBe(true);
    expect(isLaunchAllowed(entry, ["/usr/bin/"])).toBe(true);
    expect(isLaunchAllowed(entry, ["/opt/"])).toBe(false);
    expect(isLaunchAllowed(entry, ["solitaire"])).toBe(false);
  });
});

describe("dump parsing", () => {
  it("splits marker-delimited dumps and lists visible, allowed, deduped entries", () => {
    const dump = [
      `${DESKTOP_DUMP_MARKER} /root/.local/share/applications/freecell.desktop`,
      "[Desktop Entry]\nType=Application\nName=Override\nExec=freecell",
      `${DESKTOP_DUMP_MARKER} /usr/share/applications/freecell.desktop`,
      FREECELL,
      `${DESKTOP_DUMP_MARKER} /usr/share/applications/hidden.desktop`,
      "[Desktop Entry]\nType=Application\nName=Hid\nExec=hid\nNoDisplay=true",
      `${DESKTOP_DUMP_MARKER} /usr/share/applications/golf.desktop`,
      "[Desktop Entry]\nType=Application\nName=Golf\nExec=golf",
    ].join("\n");

    const files = parseDesktopDump(dump);
    expect(files).toHaveLength(4);
    expect(files[0].path).toBe(
      "/root/.local/share/applications/freecell.desktop",
    );

    const all = listDesktopEntries(dump);
    expect(all.map((e) => `${e.id}:${e.name}`)).toEqual([
      "golf.desktop:Golf",
      "freecell.desktop:Override",
    ]);

    const filtered = listDesktopEntries(dump, { allowList: ["golf"] });
    expect(filtered.map((e) => e.id)).toEqual(["golf.desktop"]);
  });
});

describe("icons", () => {
  it("prefers 64px, then scalable/smaller icons before fallback sizes", () => {
    const p = (s: string) => `/usr/share/icons/hicolor/${s}/apps/x.png`;
    expect(pickBestIcon([p("16x16"), p("64x64"), p("128x128")])).toBe(
      p("64x64"),
    );
    expect(
      pickBestIcon([
        p("16x16"),
        "/usr/share/icons/hicolor/scalable/apps/x.svg",
        p("128x128"),
      ]),
    ).toBe("/usr/share/icons/hicolor/scalable/apps/x.svg");
    expect(pickBestIcon([p("16x16"), p("48x48"), p("128x128")])).toBe(
      p("48x48"),
    );
    expect(pickBestIcon([p("256x256"), p("128x128")])).toBe(p("128x128"));
    expect(pickBestIcon([p("128x128"), "/usr/share/pixmaps/x.xpm"])).toBe(
      "/usr/share/pixmaps/x.xpm",
    );
    expect(pickBestIcon([])).toBeNull();
  });

  it("maps extensions to mime types", () => {
    expect(iconMimeType("/a/b.png")).toBe("image/png");
    expect(iconMimeType("/a/b.svg")).toBe("image/svg+xml");
    expect(iconMimeType("/a/b.xpm")).toBe("image/x-xpixmap");
    expect(iconMimeType("/a/b.webp")).toBe("image/webp");
    expect(iconMimeType("/a/b.jpeg")).toBe("image/jpeg");
    expect(iconMimeType("/a/b.txt")).toBeNull();
  });
});

describe("shell builders", () => {
  it("quotes safely", () => {
    expect(shellQuote("a'b")).toBe(`'a'\\''b'`);
  });

  it("builds a list script over default directories with the marker", () => {
    const script = buildListScript();
    expect(script).toContain(DESKTOP_DUMP_MARKER);
    expect(script).toContain("/usr/share/applications");
  });

  it("builds an icon lookup that handles absolute paths and names", () => {
    expect(buildIconLookupScript("/usr/share/pixmaps/a.png")).toContain(
      "/usr/share/pixmaps/a.png",
    );
    const named = buildIconLookupScript("freecell");
    expect(named).toContain("hicolor");
    expect(named).toContain("pixmaps");
    expect(named).toContain("'freecell'");
  });

  it("rejects icon names with path traversal", () => {
    expect(buildIconLookupScript("../../etc/passwd")).toBe("");
  });

  it("builds a detached launch script and probe", () => {
    const script = buildLaunchScript({
      command: "freecell",
      workingDir: "/tmp",
      launchId: "abc123",
    });
    expect(script).toContain("setsid");
    expect(script).toContain("/tmp/.sc-launch/abc123.err");
    expect(script).toContain("cd '/tmp'");
    expect(script).toContain("&");
    expect(buildLaunchProbeScript("abc123")).toContain("abc123.rc");
  });

  it("parses probe output", () => {
    expect(parseLaunchProbe("RUNNING\n")).toEqual({
      exited: false,
      stderr: "",
    });
    expect(parseLaunchProbe("EXIT 2\nboom\nmore")).toEqual({
      exited: true,
      exitCode: 2,
      stderr: "boom\nmore",
    });
    expect(parseLaunchProbe("")).toEqual({ exited: false, stderr: "" });
  });
});
