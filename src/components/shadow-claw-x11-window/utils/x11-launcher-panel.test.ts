import { jest } from "@jest/globals";

import {
  X11LauncherPanel,
  iconToDataUrl,
  type X11LauncherHandler,
} from "./x11-launcher-panel.js";

const APPS = [
  {
    id: "freecell.desktop",
    name: "FreeCell",
    icon: "freecell",
    terminal: false,
    categories: [],
    path: "/a",
    exec: "freecell",
  },
  {
    id: "top.desktop",
    name: "Top",
    terminal: true,
    categories: [],
    path: "/b",
    exec: "top",
  },
];

function flush() {
  return new Promise((r) => setTimeout(r, 0));
}

function makePanel(
  overrides: Partial<X11LauncherHandler> = {},
  opts: any = {},
) {
  const handler: X11LauncherHandler = {
    list: jest.fn(async () => APPS),
    launch: jest.fn(async (id: string) => ({
      ok: true,
      id,
      mode: "gui" as const,
    })),
    icon: jest.fn(async () => ({
      path: "/i.png",
      mime: "image/png",
      base64: "AAAA",
    })),
    ...overrides,
  };
  const onLaunched = jest.fn();
  const onError = jest.fn();
  const onNeedTerminal = jest.fn();
  const panel = new X11LauncherPanel({
    doc: document,
    handler,
    onLaunched,
    onError,
    onNeedTerminal,
    ...opts,
  });
  document.body.appendChild(panel.element);
  return { panel, handler, onLaunched, onError, onNeedTerminal };
}

describe("iconToDataUrl", () => {
  it("builds data URLs for png and svg, converts xpm to png", () => {
    expect(
      iconToDataUrl(
        { path: "a.png", mime: "image/png", base64: "QQ==" },
        document,
      ),
    ).toBe("data:image/png;base64,QQ==");
    expect(
      iconToDataUrl(
        { path: "a.svg", mime: "image/svg+xml", base64: "QQ==" },
        document,
      ),
    ).toBe("data:image/svg+xml;base64,QQ==");

    const xpm = '/* XPM */ static char *a[] = {"1 1 1 1", ". c #FF0000", "."};';
    const fakeDoc = {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => ({ fillRect() {}, fillStyle: "" }),
        toDataURL: () => "data:image/png;base64,XPMPNG",
      }),
    } as unknown as Document;
    expect(
      iconToDataUrl(
        { path: "a.xpm", mime: "image/x-xpixmap", base64: btoa(xpm) },
        fakeDoc,
      ),
    ).toBe("data:image/png;base64,XPMPNG");
  });

  it("returns null for unsupported or broken icons", () => {
    expect(
      iconToDataUrl(
        { path: "a.xpm", mime: "image/x-xpixmap", base64: "!!" },
        document,
      ),
    ).toBeNull();
    expect(
      iconToDataUrl(
        { path: "a.bin", mime: "application/x", base64: "QQ==" },
        document,
      ),
    ).toBeNull();
  });
});

describe("X11LauncherPanel", () => {
  it("opens, lists apps with names, and loads icons lazily", async () => {
    const { panel, handler } = makePanel();
    await panel.open();
    await flush();

    const buttons =
      panel.element.querySelectorAll<HTMLButtonElement>("[data-app-id]");
    expect(Array.from(buttons).map((b) => b.dataset.appId)).toEqual([
      "freecell.desktop",
      "top.desktop",
    ]);
    expect(buttons[0].textContent).toContain("FreeCell");
    expect(panel.isOpen()).toBe(true);
    expect(handler.icon).toHaveBeenCalledTimes(1);
    const img = buttons[0].querySelector("img");
    expect(img?.getAttribute("src")).toBe("data:image/png;base64,AAAA");
    // app without Icon= falls back to the default icon
    expect(buttons[1].querySelector("img")?.getAttribute("src")).toMatch(
      /^data:image\/svg\+xml/,
    );
  });

  it("caches icons until manual refresh clears the cache", async () => {
    const { panel, handler } = makePanel();
    await panel.open();
    await flush();
    await panel.close();
    await panel.open();
    await flush();
    expect(handler.list).toHaveBeenCalledTimes(1);
    expect(handler.icon).toHaveBeenCalledTimes(1);

    const refresh = panel.element.querySelector<HTMLButtonElement>(
      '[data-action="refresh"]',
    )!;
    refresh.click();
    await flush();
    await flush();
    expect(handler.list).toHaveBeenCalledTimes(2);
    expect(handler.icon).toHaveBeenCalledTimes(2);
  });

  it("skips icon loading when showIcons is false", async () => {
    const { panel, handler } = makePanel({}, { showIcons: false });
    await panel.open();
    await flush();
    expect(handler.icon).not.toHaveBeenCalled();
    expect(panel.element.querySelector("img")).toBeNull();
  });

  it("launches an app, closes, and reports the result", async () => {
    const { panel, handler, onLaunched } = makePanel();
    await panel.open();
    panel.element
      .querySelector<HTMLButtonElement>('[data-app-id="freecell.desktop"]')!
      .click();
    await flush();
    await flush();
    expect(handler.launch).toHaveBeenCalledWith("freecell.desktop");
    expect(onLaunched).toHaveBeenCalledWith(
      expect.objectContaining({ ok: true, id: "freecell.desktop" }),
      expect.objectContaining({ id: "freecell.desktop" }),
    );
    expect(panel.isOpen()).toBe(false);
  });

  it("captures launch intent before requesting the guest launch", async () => {
    const order: string[] = [];
    const { panel } = makePanel(
      {
        launch: jest.fn(async (id: string) => {
          order.push(`launch:${id}`);
          return { ok: true, id, mode: "gui" as const };
        }),
      },
      {
        onLaunchStarted: (app: (typeof APPS)[number]) =>
          order.push(`start:${app.id}`),
      },
    );
    await panel.open();
    panel.element
      .querySelector<HTMLButtonElement>('[data-app-id="freecell.desktop"]')!
      .click();
    await flush();
    expect(order).toEqual([
      "start:freecell.desktop",
      "launch:freecell.desktop",
    ]);
  });

  it("surfaces failures through onError", async () => {
    const result = {
      ok: false,
      id: "freecell.desktop",
      stderr: "boom",
      error: "exited",
    };
    const { panel, onError } = makePanel({
      launch: jest.fn(async () => result),
    });
    await panel.open();
    panel.element
      .querySelector<HTMLButtonElement>('[data-app-id="freecell.desktop"]')!
      .click();
    await flush();
    await flush();
    expect(onError).toHaveBeenCalledWith(result, expect.anything());
  });

  it("requests a terminal for Terminal=true apps that were not sent", async () => {
    const result = {
      ok: true,
      id: "top.desktop",
      mode: "terminal" as const,
      terminalSent: false,
      command: "top",
    };
    const { panel, onNeedTerminal } = makePanel({
      launch: jest.fn(async () => result),
    });
    await panel.open();
    panel.element
      .querySelector<HTMLButtonElement>('[data-app-id="top.desktop"]')!
      .click();
    await flush();
    await flush();
    expect(onNeedTerminal).toHaveBeenCalledWith(result, expect.anything());
  });

  it("shows list errors and an empty state", async () => {
    const failing = makePanel({
      list: jest.fn(async () => {
        throw new Error("WebVM is not ready.");
      }),
    });
    await failing.panel.open();
    expect(failing.panel.element.textContent).toContain("WebVM is not ready.");

    const empty = makePanel({ list: jest.fn(async () => []) });
    await empty.panel.open();
    expect(empty.panel.element.textContent).toMatch(/No applications/i);
  });

  it("closes on Escape", async () => {
    const { panel } = makePanel();
    await panel.open();
    panel.element.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    expect(panel.isOpen()).toBe(false);
  });
});
