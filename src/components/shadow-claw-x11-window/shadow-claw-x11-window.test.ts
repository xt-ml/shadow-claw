import { jest } from "@jest/globals";
import type { XServerLike } from "./utils/rootless-x11-presenter.js";

const { ShadowClawX11Window } = await import("./shadow-claw-x11-window.js");

function createFakeServer() {
  const listeners = new Map<string, Set<(...args: any[]) => void>>();
  const win = {
    id: 101,
    x: 10,
    y: 20,
    width: 150,
    height: 100,
    mapped: true,
    raster: {
      width: 150,
      height: 100,
      data: new Uint32Array(150 * 100).fill(0xffffff),
    },
    children: [],
    properties: new Map([
      [
        39,
        {
          type: 31,
          format: 8,
          data: new TextEncoder().encode("xeyes"),
        },
      ],
    ]),
    owner: { destroy: jest.fn(), sendEvent: jest.fn() },
  };

  const server: XServerLike & {
    emitEvent: (ev: string, ...args: any[]) => void;
    win: typeof win;
  } = {
    width: 1280,
    height: 800,
    root: {
      id: 1,
      x: 0,
      y: 0,
      width: 1280,
      height: 800,
      mapped: true,
      children: [win],
    },
    win,
    atomsByName: new Map([["WM_NAME", 39]]),
    atomsById: new Map([[39, "WM_NAME"]]),
    keymap: {
      keycodeForKeysym: jest.fn(() => 38),
    },
    on(event: string, fn: (...args: any[]) => void) {
      let set = listeners.get(event);
      if (!set) {
        set = new Set();
        listeners.set(event, set);
      }
      set.add(fn);
    },
    off(event: string, fn: (...args: any[]) => void) {
      listeners.get(event)?.delete(fn);
    },
    emitEvent(event: string, ...args: any[]) {
      for (const fn of listeners.get(event) ?? []) {
        fn(...args);
      }
    },
    injectPointerMove: jest.fn(),
    injectButton: jest.fn(),
    injectKey: jest.fn(),
  };

  return server;
}

describe("shadow-claw-x11-window", () => {
  it("registers custom element", () => {
    expect(customElements.get("shadow-claw-x11-window")).toBe(
      ShadowClawX11Window,
    );
  });

  it("opens non-modal popover dialog with canvas, forwards input, and closes on button click", async () => {
    const el = document.createElement("shadow-claw-x11-window") as InstanceType<
      typeof ShadowClawX11Window
    >;
    document.body.appendChild(el);
    await new Promise((r) => setTimeout(r, 10));

    const fakeCtx = {
      createImageData: jest.fn((w: number, h: number) => ({
        width: w,
        height: h,
        data: new Uint8ClampedArray(w * h * 4),
      })),
      putImageData: jest.fn(),
    };
    const origGetContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = jest.fn(() => fakeCtx as any);

    try {
      const server = createFakeServer();
      el.attachServer(server);
      await new Promise((r) => setTimeout(r, 30));

      const dialog = el.shadowRoot?.querySelector(
        "dialog.x11-dialog",
      ) as HTMLDialogElement;
      expect(dialog).not.toBeNull();
      expect(dialog.getAttribute("popover")).toBe("manual");
      expect(dialog.getAttribute("role")).toBeNull();
      expect(dialog.getAttribute("aria-modal")).toBeNull();
      expect(
        dialog.hasAttribute("open") || dialog.matches?.(":popover-open"),
      ).toBe(true);

      const title = dialog.querySelector(".x11-dialog__title");
      expect(title?.textContent).toBe("xeyes");

      const canvas = dialog.querySelector(
        "canvas.x11-dialog__canvas",
      ) as HTMLCanvasElement;
      expect(canvas).not.toBeNull();
      expect(canvas.width).toBe(150);
      expect(canvas.height).toBe(100);
      expect(fakeCtx.putImageData).toHaveBeenCalled();

      canvas.getBoundingClientRect = () =>
        ({
          left: 100,
          top: 50,
          width: 150,
          height: 100,
          right: 250,
          bottom: 150,
        }) as DOMRect;

      canvas.dispatchEvent(
        new MouseEvent("mousemove", { clientX: 120, clientY: 75 }),
      );
      expect(server.injectPointerMove).toHaveBeenCalledWith(30, 45);

      canvas.dispatchEvent(
        new MouseEvent("mousedown", {
          clientX: 120,
          clientY: 75,
          button: 0,
        }),
      );
      expect(server.injectButton).toHaveBeenCalledWith(1, true);

      canvas.dispatchEvent(
        new KeyboardEvent("keydown", { code: "KeyA", key: "a" }),
      );
      expect(server.injectKey).toHaveBeenCalledWith(38, true);

      const closeBtn = dialog.querySelector(
        ".x11-dialog__close",
      ) as HTMLButtonElement;
      expect(closeBtn.getAttribute("aria-label")).toBe("Close window");
      closeBtn.click();
      expect(server.win.owner.destroy).toHaveBeenCalledTimes(1);

      el.remove();
    } finally {
      HTMLCanvasElement.prototype.getContext = origGetContext;
    }
  });

  it("attachConnection() lazily creates XServer + MessagePortStream and opens dialog on real X11 client messages", async () => {
    const el = document.createElement("shadow-claw-x11-window") as InstanceType<
      typeof ShadowClawX11Window
    >;
    document.body.appendChild(el);
    await new Promise((r) => setTimeout(r, 10));

    const fakeCtx = {
      createImageData: jest.fn((w: number, h: number) => ({
        width: w,
        height: h,
        data: new Uint8ClampedArray(w * h * 4),
      })),
      putImageData: jest.fn(),
    };
    const origGetContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = jest.fn(() => fakeCtx as any);

    let onMsg1: ((ev: { data: any }) => void) | null = null;
    let onMsg2: ((ev: { data: any }) => void) | null = null;
    const receivedFromServer: Uint8Array[] = [];

    const port1 = {
      set onmessage(fn: ((ev: { data: any }) => void) | null) {
        onMsg1 = fn;
      },
      postMessage(data: any) {
        queueMicrotask(() => onMsg2?.({ data }));
      },
      start: jest.fn(),
      close: jest.fn(),
    } as unknown as MessagePort;

    const port2 = {
      set onmessage(fn: ((ev: { data: any }) => void) | null) {
        onMsg2 = fn;
      },
      postMessage(data: any) {
        queueMicrotask(() => onMsg1?.({ data }));
      },
      start: jest.fn(),
      close: jest.fn(),
    } as unknown as MessagePort;

    onMsg1 = (ev) => {
      if (ev.data?.type === "x11-data") {
        receivedFromServer.push(new Uint8Array(ev.data.data));
      }
    };

    try {
      el.attachConnection(port2);

      // Send X11 little-endian setup packet
      const setup = new Uint8Array(12);
      setup[0] = 0x6c;
      new DataView(setup.buffer).setUint16(2, 11, true);
      port1.postMessage({ type: "x11-data", data: setup.buffer }, [
        setup.buffer,
      ]);

      await new Promise((r) => setTimeout(r, 30));
      expect(receivedFromServer.length).toBeGreaterThan(0);

      const reply = Buffer.concat(
        receivedFromServer.map((u) => Buffer.from(u)),
      );
      const vendorLen = reply.readUInt16LE(24);
      const numFormats = reply[29];
      const screenOff = 40 + ((vendorLen + 3) & ~3) + numFormats * 8;
      const rootId = reply.readUInt32LE(screenOff);
      const baseId = reply.readUInt32LE(12);
      const wid = baseId + 1;

      const makeReq = (op: number, detail: number, words: number[]) => {
        const buf = new ArrayBuffer(4 + words.length * 4);
        const dv = new DataView(buf);
        const u8 = new Uint8Array(buf);
        u8[0] = op;
        u8[1] = detail;
        dv.setUint16(2, 1 + words.length, true);
        words.forEach((w, i) => dv.setUint32(4 + i * 4, w >>> 0, true));
        return buf;
      };

      const createBuf = makeReq(1, 24, [
        wid,
        rootId,
        0,
        (90 << 16) | 140,
        0,
        0,
        0,
      ]);
      port1.postMessage({ type: "x11-data", data: createBuf }, [createBuf]);
      const mapBuf = makeReq(8, 0, [wid]);
      port1.postMessage({ type: "x11-data", data: mapBuf }, [mapBuf]);

      await new Promise((r) => setTimeout(r, 40));

      const dialog = el.shadowRoot?.querySelector(
        "dialog.x11-dialog",
      ) as HTMLDialogElement;
      expect(dialog).not.toBeNull();
      const canvas = dialog.querySelector("canvas") as HTMLCanvasElement;
      expect(canvas.width).toBe(140);
      expect(canvas.height).toBe(90);

      el.remove();
    } finally {
      HTMLCanvasElement.prototype.getContext = origGetContext;
    }
  });

  it("supports minimize tray tiling, maximize/restore, titlebar dblclick, and drag-from-maximized", async () => {
    const el = document.createElement("shadow-claw-x11-window") as InstanceType<
      typeof ShadowClawX11Window
    >;
    document.body.appendChild(el);
    await new Promise((r) => setTimeout(r, 10));

    const fakeCtx = {
      createImageData: jest.fn((w: number, h: number) => ({
        width: w,
        height: h,
        data: new Uint8ClampedArray(w * h * 4),
      })),
      putImageData: jest.fn(),
    };
    const origGetContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = jest.fn(() => fakeCtx as any);

    const pointerEvent = (
      type: string,
      opts: { clientX?: number; clientY?: number; pointerId?: number } = {},
    ) => {
      const Ctor =
        typeof PointerEvent === "function" ? PointerEvent : MouseEvent;
      const ev = new Ctor(type, {
        bubbles: true,
        cancelable: true,
        clientX: opts.clientX ?? 0,
        clientY: opts.clientY ?? 0,
      }) as any;
      if (ev.pointerId === undefined) {
        ev.pointerId = opts.pointerId ?? 1;
      }
      return ev;
    };

    try {
      const server = createFakeServer();
      const win2 = {
        id: 102,
        x: 50,
        y: 60,
        width: 220,
        height: 160,
        mapped: true,
        raster: {
          width: 220,
          height: 160,
          data: new Uint32Array(220 * 160).fill(0x222222),
        },
        children: [],
        properties: new Map([
          [
            39,
            {
              type: 31,
              format: 8,
              data: new TextEncoder().encode("Calculator"),
            },
          ],
        ]),
        owner: { destroy: jest.fn(), sendEvent: jest.fn() },
      };
      server.root.children!.push(win2);

      el.attachServer(server);
      await new Promise((r) => setTimeout(r, 30));

      const dialogs = Array.from(
        el.shadowRoot?.querySelectorAll("dialog.x11-dialog") ?? [],
      ) as HTMLDialogElement[];
      expect(dialogs).toHaveLength(2);
      const [d1, d2] = dialogs;

      // All 4 WinBox-style buttons and 8 resize handles should exist
      const controls = d1.querySelector(".x11-dialog__controls");
      expect(controls).not.toBeNull();
      const minBtn = d1.querySelector(
        '[data-action="minimize"]',
      ) as HTMLButtonElement;
      const maxBtn = d1.querySelector(
        '[data-action="maximize"]',
      ) as HTMLButtonElement;
      const fsBtn = d1.querySelector(
        '[data-action="fullscreen"]',
      ) as HTMLButtonElement;
      const closeBtn = d1.querySelector(
        '[data-action="close"]',
      ) as HTMLButtonElement;
      expect(minBtn).not.toBeNull();
      expect(maxBtn).not.toBeNull();
      expect(fsBtn).not.toBeNull();
      expect(closeBtn).not.toBeNull();

      for (const [btn, expectedIcon] of [
        [minBtn, "minimize"],
        [maxBtn, "maximize"],
        [fsBtn, "fullscreen"],
        [closeBtn, "close"],
      ] as const) {
        expect(btn.dataset.icon).toBe(expectedIcon);
        const svg = btn.querySelector("svg");
        expect(svg).not.toBeNull();
        expect(svg?.getAttribute("aria-hidden")).toBe("true");
      }

      const handles = Array.from(d1.querySelectorAll("[data-resize]")).map(
        (h) => h.getAttribute("data-resize"),
      );
      expect(handles.sort()).toEqual(
        ["n", "s", "e", "w", "ne", "nw", "se", "sw"].sort(),
      );

      // Focus raise: clicking d1 raises win101 above win102 in X11 stacking order
      expect(server.root.children!.map((w) => w.id)).toEqual([101, 102]);
      d1.dispatchEvent(pointerEvent("pointerdown"));
      expect(server.root.children!.map((w) => w.id)).toEqual([102, 101]);

      // Minimize both dialogs -> docked cleanly along bottom without overlapping or closing X11 windows
      const origD1Left = d1.style.left;
      const origD1Top = d1.style.top;
      minBtn.click();
      expect(d1.classList.contains("x11-dialog--minimized")).toBe(true);
      expect(minBtn.getAttribute("aria-pressed")).toBe("true");
      expect(minBtn.dataset.icon).toBe("restore");
      expect(server.win.owner.destroy).not.toHaveBeenCalled();

      const minBtn2 = d2.querySelector(
        '[data-action="minimize"]',
      ) as HTMLButtonElement;
      minBtn2.click();
      expect(d2.classList.contains("x11-dialog--minimized")).toBe(true);
      expect(parseFloat(d2.style.left)).toBeGreaterThan(
        parseFloat(d1.style.left),
      );
      expect(d1.style.bottom).toBeTruthy();

      // Clicking minimized header restores d1 and reflows d2 to first slot
      const header1 = d1.querySelector(".x11-dialog__header") as HTMLElement;
      header1.click();
      expect(d1.classList.contains("x11-dialog--minimized")).toBe(false);
      expect(minBtn.getAttribute("aria-pressed")).toBe("false");
      expect(minBtn.dataset.icon).toBe("minimize");
      expect(d1.style.left).toBe(origD1Left);
      expect(d1.style.top).toBe(origD1Top);
      expect(parseFloat(d2.style.left)).toBeLessThan(20);

      // Maximize d1 -> fills viewport & resizes X11 window/canvas; click again -> restores bounds + size
      const canvas1 = d1.querySelector("canvas") as HTMLCanvasElement;
      expect(canvas1.width).toBe(150);
      expect(canvas1.height).toBe(100);

      maxBtn.click();
      expect(d1.classList.contains("x11-dialog--maximized")).toBe(true);
      expect(maxBtn.getAttribute("aria-pressed")).toBe("true");
      expect(maxBtn.dataset.icon).toBe("restore");
      expect(maxBtn.textContent?.trim()).not.toBe("✕");
      expect(canvas1.width).toBeGreaterThan(150);
      expect(canvas1.height).toBeGreaterThan(100);
      expect(server.win.width).toBe(canvas1.width);

      maxBtn.click();
      expect(d1.classList.contains("x11-dialog--maximized")).toBe(false);
      expect(maxBtn.getAttribute("aria-pressed")).toBe("false");
      expect(maxBtn.dataset.icon).toBe("maximize");
      expect(d1.style.left).toBe(origD1Left);
      expect(d1.style.top).toBe(origD1Top);
      expect(canvas1.width).toBe(150);
      expect(canvas1.height).toBe(100);

      // Double-click titlebar toggles maximize <-> restore, ignoring clicks on control buttons
      minBtn.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
      expect(d1.classList.contains("x11-dialog--maximized")).toBe(false);

      header1.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
      expect(d1.classList.contains("x11-dialog--maximized")).toBe(true);
      expect(canvas1.width).toBeGreaterThan(150);

      // Dragging a maximized header > 4px auto-restores under the pointer
      header1.dispatchEvent(
        pointerEvent("pointerdown", { clientX: 500, clientY: 12 }),
      );
      header1.dispatchEvent(
        pointerEvent("pointermove", { clientX: 520, clientY: 28 }),
      );
      header1.dispatchEvent(
        pointerEvent("pointerup", { clientX: 520, clientY: 28 }),
      );
      expect(d1.classList.contains("x11-dialog--maximized")).toBe(false);
      expect(canvas1.width).toBe(150);
      expect(canvas1.height).toBe(100);

      el.remove();
    } finally {
      HTMLCanvasElement.prototype.getContext = origGetContext;
    }
  });

  it("supports real Fullscreen API on the dialog element, fullscreenchange sync, CSS fallback Escape, and 8-direction resizing", async () => {
    const el = document.createElement("shadow-claw-x11-window") as InstanceType<
      typeof ShadowClawX11Window
    >;
    document.body.appendChild(el);
    await new Promise((r) => setTimeout(r, 10));

    const fakeCtx = {
      createImageData: jest.fn((w: number, h: number) => ({
        width: w,
        height: h,
        data: new Uint8ClampedArray(w * h * 4),
      })),
      putImageData: jest.fn(),
    };
    const origGetContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = jest.fn(() => fakeCtx as any);

    const pointerEvent = (
      type: string,
      opts: { clientX?: number; clientY?: number; pointerId?: number } = {},
    ) => {
      const Ctor =
        typeof PointerEvent === "function" ? PointerEvent : MouseEvent;
      const ev = new Ctor(type, {
        bubbles: true,
        cancelable: true,
        clientX: opts.clientX ?? 0,
        clientY: opts.clientY ?? 0,
      }) as any;
      if (ev.pointerId === undefined) {
        ev.pointerId = opts.pointerId ?? 2;
      }
      return ev;
    };

    const origFsDesc = Object.getOwnPropertyDescriptor(
      document,
      "fullscreenElement",
    );
    const origShadowFsDesc = Object.getOwnPropertyDescriptor(
      el.shadowRoot!,
      "fullscreenElement",
    );
    const origExitFs = (document as any).exitFullscreen;
    const origInnerW = window.innerWidth;
    const origInnerH = window.innerHeight;

    let docFsEl: Element | null = null;
    let shadowFsEl: Element | null = null;

    Object.defineProperty(document, "fullscreenElement", {
      configurable: true,
      get: () => docFsEl,
    });
    Object.defineProperty(el.shadowRoot!, "fullscreenElement", {
      configurable: true,
      get: () => shadowFsEl,
    });

    const exitFsSpy = jest.fn(() => {
      docFsEl = null;
      shadowFsEl = null;
      return Promise.resolve();
    });
    (document as any).exitFullscreen = exitFsSpy;

    try {
      const server = createFakeServer();
      el.attachServer(server);
      await new Promise((r) => setTimeout(r, 30));

      const dialog = el.shadowRoot?.querySelector(
        "dialog.x11-dialog",
      ) as HTMLDialogElement;
      const canvas = dialog.querySelector("canvas") as HTMLCanvasElement;
      const closeBtn = dialog.querySelector(
        '[data-action="close"]',
      ) as HTMLButtonElement;
      const fsBtn = dialog.querySelector(
        '[data-action="fullscreen"]',
      ) as HTMLButtonElement;

      const surface = dialog.querySelector(
        ".x11-dialog__surface",
      ) as HTMLElement;
      expect(surface).not.toBeNull();
      expect(surface.tagName).toBe("DIV");

      const dialogReqFsSpy = jest.fn();
      (dialog as any).requestFullscreen = dialogReqFsSpy;
      const reqFsSpy = jest.fn(() => {
        docFsEl = el;
        shadowFsEl = surface;
        Object.defineProperty(window, "innerWidth", {
          configurable: true,
          value: 1920,
        });
        Object.defineProperty(window, "innerHeight", {
          configurable: true,
          value: 1080,
        });
        return Promise.resolve();
      });
      (surface as any).requestFullscreen = reqFsSpy;

      // 1. Enter true Fullscreen API on the inner .x11-dialog__surface (not the <dialog popover>)
      fsBtn.click();
      await new Promise((r) => setTimeout(r, 10));
      expect(dialogReqFsSpy).not.toHaveBeenCalled();
      expect(reqFsSpy).toHaveBeenCalledTimes(1);
      expect(dialog.classList.contains("x11-dialog--fullscreen")).toBe(true);
      expect(fsBtn.getAttribute("aria-pressed")).toBe("true");
      expect(fsBtn.dataset.icon).toBe("exit-fullscreen");
      expect(fsBtn.textContent?.trim()).not.toBe("✕");
      expect(fsBtn.innerHTML).not.toBe(closeBtn.innerHTML);
      expect(canvas.width).toBe(1920);
      expect(canvas.height).toBeGreaterThanOrEqual(1000);

      // 2. External Esc / OS exit via fullscreenchange restores normal size
      docFsEl = null;
      shadowFsEl = null;
      Object.defineProperty(window, "innerWidth", {
        configurable: true,
        value: origInnerW,
      });
      Object.defineProperty(window, "innerHeight", {
        configurable: true,
        value: origInnerH,
      });
      document.dispatchEvent(new Event("fullscreenchange"));
      expect(dialog.classList.contains("x11-dialog--fullscreen")).toBe(false);
      expect(fsBtn.getAttribute("aria-pressed")).toBe("false");
      expect(fsBtn.dataset.icon).toBe("fullscreen");
      expect(canvas.width).toBe(150);
      expect(canvas.height).toBe(100);

      // 3. CSS fallback when requestFullscreen rejects -> Escape exits fullscreen
      (surface as any).requestFullscreen = jest.fn(() =>
        Promise.reject(new Error("blocked")),
      );
      fsBtn.click();
      await new Promise((r) => setTimeout(r, 10));
      expect(dialog.classList.contains("x11-dialog--fullscreen")).toBe(true);
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      expect(dialog.classList.contains("x11-dialog--fullscreen")).toBe(false);

      // 4. 8-direction resize handles: SE grow and NW anchor-preserving resize
      const seHandle = dialog.querySelector(
        '[data-resize="se"]',
      ) as HTMLElement;
      seHandle.dispatchEvent(
        pointerEvent("pointerdown", { clientX: 200, clientY: 200 }),
      );
      seHandle.dispatchEvent(
        pointerEvent("pointermove", { clientX: 350, clientY: 320 }),
      );
      seHandle.dispatchEvent(
        pointerEvent("pointerup", { clientX: 350, clientY: 320 }),
      );
      expect(canvas.width).toBe(300);
      expect(canvas.height).toBe(220);

      dialog.style.left = "100px";
      dialog.style.top = "100px";
      const nwHandle = dialog.querySelector(
        '[data-resize="nw"]',
      ) as HTMLElement;
      nwHandle.dispatchEvent(
        pointerEvent("pointerdown", { clientX: 100, clientY: 100 }),
      );
      nwHandle.dispatchEvent(
        pointerEvent("pointermove", { clientX: 60, clientY: 70 }),
      );
      nwHandle.dispatchEvent(
        pointerEvent("pointerup", { clientX: 60, clientY: 70 }),
      );
      expect(dialog.style.left).toBe("60px");
      expect(dialog.style.top).toBe("70px");
      expect(canvas.width).toBe(340);
      expect(canvas.height).toBe(250);

      el.remove();
    } finally {
      Object.defineProperty(window, "innerWidth", {
        configurable: true,
        value: origInnerW,
      });
      Object.defineProperty(window, "innerHeight", {
        configurable: true,
        value: origInnerH,
      });
      if (origFsDesc) {
        Object.defineProperty(document, "fullscreenElement", origFsDesc);
      } else {
        delete (document as any).fullscreenElement;
      }
      if (origShadowFsDesc) {
        Object.defineProperty(
          el.shadowRoot!,
          "fullscreenElement",
          origShadowFsDesc,
        );
      } else {
        delete (el.shadowRoot as any).fullscreenElement;
      }
      (document as any).exitFullscreen = origExitFs;
      HTMLCanvasElement.prototype.getContext = origGetContext;
    }
  });

  it("disables desktop backdrop by default and toggles the host backdrop attribute via setBackdropEnabled", () => {
    const el = document.createElement("shadow-claw-x11-window") as InstanceType<
      typeof ShadowClawX11Window
    > & {
      setBackdropEnabled: (enabled: boolean) => void;
      isBackdropEnabled: () => boolean;
    };
    document.body.appendChild(el);

    expect(el.isBackdropEnabled()).toBe(false);
    expect(el.hasAttribute("backdrop")).toBe(false);

    el.setBackdropEnabled(true);
    expect(el.isBackdropEnabled()).toBe(true);
    expect(el.hasAttribute("backdrop")).toBe(true);

    el.setBackdropEnabled(false);
    expect(el.isBackdropEnabled()).toBe(false);
    expect(el.hasAttribute("backdrop")).toBe(false);

    el.remove();
  });
});
