import { jest } from "@jest/globals";
import { readFile } from "node:fs/promises";
import path from "node:path";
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
      await new Promise((r) => setTimeout(r, 50));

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

      const makePointerEv = (
        type: string,
        opts: {
          clientX?: number;
          clientY?: number;
          button?: number;
          pointerId?: number;
          pointerType?: string;
          isPrimary?: boolean;
        } = {},
      ) => {
        const Ctor =
          typeof PointerEvent === "function" ? PointerEvent : MouseEvent;
        const ev = new Ctor(type, {
          bubbles: true,
          cancelable: true,
          clientX: opts.clientX ?? 0,
          clientY: opts.clientY ?? 0,
          button: opts.button ?? 0,
        }) as any;
        Object.defineProperty(ev, "pointerId", {
          configurable: true,
          value: opts.pointerId ?? 1,
        });
        Object.defineProperty(ev, "pointerType", {
          configurable: true,
          value: opts.pointerType ?? "mouse",
        });
        Object.defineProperty(ev, "isPrimary", {
          configurable: true,
          value: opts.isPrimary ?? true,
        });
        return ev;
      };

      canvas.dispatchEvent(
        makePointerEv("pointermove", { clientX: 120, clientY: 75 }),
      );
      expect(server.injectPointerMove).toHaveBeenCalledWith(68, 113);

      canvas.dispatchEvent(
        makePointerEv("pointerdown", {
          clientX: 120,
          clientY: 75,
          button: 0,
        }),
      );
      expect(server.injectButton).toHaveBeenCalledWith(1, true);

      canvas.dispatchEvent(
        makePointerEv("pointerup", {
          clientX: 120,
          clientY: 75,
          button: 0,
        }),
      );
      expect(server.injectButton).toHaveBeenCalledWith(1, false);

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
      await new Promise((r) => setTimeout(r, 50));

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

      // Minimized window must skip putImageData on damage; restoring must trigger a full repaint
      fakeCtx.putImageData.mockClear();
      server.emitEvent("damage", { x: 0, y: 0, width: 150, height: 100 });
      await new Promise((r) => setTimeout(r, 30));
      const d1MinCalls = fakeCtx.putImageData.mock.calls.filter(
        (c) => (c[0] as ImageData).width === 150,
      );
      expect(d1MinCalls).toHaveLength(0);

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
      fakeCtx.putImageData.mockClear();
      const header1 = d1.querySelector(".x11-dialog__header") as HTMLElement;
      header1.click();
      expect(d1.classList.contains("x11-dialog--minimized")).toBe(false);
      await new Promise((r) => setTimeout(r, 30));
      const d1RestoreCalls = fakeCtx.putImageData.mock.calls.filter(
        (c) => (c[0] as ImageData).width === 150,
      );
      expect(d1RestoreCalls.length).toBeGreaterThanOrEqual(1);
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
      await new Promise((r) => setTimeout(r, 50));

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

  it("lists open windows and captures PNG/JPEG screenshots with optional downscaling", async () => {
    const el = document.createElement("shadow-claw-x11-window") as InstanceType<
      typeof ShadowClawX11Window
    > & {
      listWindows: () => any[];
      captureWindowScreenshot: (opts?: any) => any;
    };
    document.body.appendChild(el);
    await new Promise((r) => setTimeout(r, 10));

    expect(el.listWindows()).toEqual([]);
    expect(() => el.captureWindowScreenshot()).toThrow(
      /No X11 windows are currently open/i,
    );

    const fakeCtx = {
      createImageData: jest.fn((w: number, h: number) => ({
        width: w,
        height: h,
        data: new Uint8ClampedArray(w * h * 4),
      })),
      putImageData: jest.fn(),
      drawImage: jest.fn(),
    };
    const origGetContext = HTMLCanvasElement.prototype.getContext;
    const origToDataUrl = HTMLCanvasElement.prototype.toDataURL;
    HTMLCanvasElement.prototype.getContext = jest.fn(() => fakeCtx as any);
    const pngBase64 = btoa("small-png");
    const jpegBase64 = btoa("small-jpg");
    HTMLCanvasElement.prototype.toDataURL = jest.fn(function (
      this: HTMLCanvasElement,
      type?: string,
    ) {
      if (type === "image/jpeg") {
        return `data:image/jpeg;base64,${jpegBase64}`;
      }
      return `data:image/png;base64,${pngBase64}`;
    }) as any;

    try {
      const server = createFakeServer();
      el.attachServer(server);
      await new Promise((r) => setTimeout(r, 50));

      expect(el.listWindows()).toEqual([
        {
          windowId: 101,
          title: "xeyes",
          width: 150,
          height: 100,
          mode: "normal",
          active: true,
        },
      ]);

      const shot = el.captureWindowScreenshot({ windowId: 101 });
      expect(shot).toEqual({
        windowId: 101,
        title: "xeyes",
        width: 150,
        height: 100,
        capturedWidth: 150,
        capturedHeight: 100,
        mediaType: "image/png",
        data: pngBase64,
      });

      const scaled = el.captureWindowScreenshot({
        windowId: 101,
        maxWidth: 75,
        maxHeight: 100,
      });
      expect(scaled.capturedWidth).toBe(75);
      expect(scaled.capturedHeight).toBe(50);
      expect(fakeCtx.drawImage).toHaveBeenCalled();

      // Auto-fallback to JPEG when PNG exceeds maxBytes
      const hugePng = btoa("x".repeat(64));
      HTMLCanvasElement.prototype.toDataURL = jest.fn((type?: string) =>
        type === "image/jpeg"
          ? `data:image/jpeg;base64,${jpegBase64}`
          : `data:image/png;base64,${hugePng}`,
      ) as any;

      const fallbackShot = el.captureWindowScreenshot({
        windowId: 101,
        maxBytes: 20,
      });
      expect(fallbackShot.mediaType).toBe("image/jpeg");
      expect(fallbackShot.data).toBe(jpegBase64);

      expect(() => el.captureWindowScreenshot({ windowId: 999 })).toThrow(
        /999/,
      );
    } finally {
      HTMLCanvasElement.prototype.getContext = origGetContext;
      HTMLCanvasElement.prototype.toDataURL = origToDataUrl;
      el.remove();
    }
  });

  it("interacts with X11 windows, emits window-change events, and updates ARIA status", async () => {
    const el = document.createElement("shadow-claw-x11-window") as InstanceType<
      typeof ShadowClawX11Window
    > & {
      interactWithWindow: (params: any) => any;
    };
    document.body.appendChild(el);
    await new Promise((r) => setTimeout(r, 10));

    const statusEl = el.shadowRoot?.querySelector(
      '[data-role="a11y-status"]',
    ) as HTMLElement | null;
    expect(statusEl).not.toBeNull();
    expect(statusEl?.getAttribute("role")).toBe("status");
    expect(statusEl?.getAttribute("aria-live")).toBe("polite");
    expect(statusEl?.getAttribute("aria-atomic")).toBe("true");

    const changeEvents: Event[] = [];
    el.addEventListener("shadow-claw-x11-windows-change", (ev) =>
      changeEvents.push(ev),
    );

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
      const keycodeMap = new Map<number, number>([
        [0xffe3, 37],
        [0x61, 38],
        [0x62, 56],
        [0x63, 54],
      ]);
      server.keymap = {
        keycodeForKeysym: (sym: number) => keycodeMap.get(sym) ?? 0,
      };
      el.attachServer(server);
      await new Promise((r) => setTimeout(r, 50));

      expect(changeEvents.length).toBeGreaterThanOrEqual(1);
      expect(statusEl?.textContent).toContain("xeyes");

      const clickRes = el.interactWithWindow({
        action: "click",
        windowId: 101,
        x: 75,
        y: 50,
        button: "left",
      });
      expect(clickRes).toEqual({
        ok: true,
        windowId: 101,
        title: "xeyes",
        action: "click",
        detail: expect.stringContaining("75, 50"),
      });
      expect(server.injectPointerMove).toHaveBeenCalledWith(123, 138);
      expect(server.injectButton).toHaveBeenNthCalledWith(1, 1, true);
      expect(server.injectButton).toHaveBeenNthCalledWith(2, 1, false);
      expect(statusEl?.textContent).toContain("click");

      (server.injectButton as jest.Mock).mockClear();
      el.interactWithWindow({
        action: "double_click",
        windowId: 101,
        x: 20,
        y: 30,
      });
      expect(server.injectButton).toHaveBeenCalledTimes(4);

      (server.injectPointerMove as jest.Mock).mockClear();
      el.interactWithWindow({ action: "move", windowId: 101, x: 40, y: 45 });
      expect(server.injectPointerMove).toHaveBeenCalledWith(88, 133);

      (server.injectButton as jest.Mock).mockClear();
      el.interactWithWindow({
        action: "scroll",
        windowId: 101,
        x: 40,
        y: 45,
        deltaY: 120,
      });
      expect(server.injectButton).toHaveBeenNthCalledWith(1, 5, true);
      expect(server.injectButton).toHaveBeenNthCalledWith(2, 5, false);

      (server.injectKey as jest.Mock).mockClear();
      el.interactWithWindow({
        action: "type_text",
        windowId: 101,
        text: "ab",
      });
      expect((server.injectKey as jest.Mock).mock.calls).toEqual([
        [38, true],
        [38, false],
        [56, true],
        [56, false],
      ]);

      (server.injectKey as jest.Mock).mockClear();
      el.interactWithWindow({
        action: "key_combo",
        windowId: 101,
        keys: "Ctrl+c",
      });
      expect((server.injectKey as jest.Mock).mock.calls).toEqual([
        [37, true],
        [54, true],
        [54, false],
        [37, false],
      ]);

      expect(() =>
        el.interactWithWindow({ action: "click", windowId: 999, x: 1, y: 1 }),
      ).toThrow(/999/);
      expect(() =>
        el.interactWithWindow({
          action: "click",
          windowId: 101,
          x: 500,
          y: 10,
        }),
      ).toThrow(/out of bounds/i);

      el.interactWithWindow({ action: "close", windowId: 101 });
      expect(server.win.owner.destroy).toHaveBeenCalled();
    } finally {
      HTMLCanvasElement.prototype.getContext = origGetContext;
      el.remove();
    }
  });

  it("supports touch Pointer Events, pointer capture, pointercancel release, and canvas ARIA labels", async () => {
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

    const makePointerEv = (
      type: string,
      opts: {
        clientX?: number;
        clientY?: number;
        button?: number;
        pointerId?: number;
        pointerType?: string;
        isPrimary?: boolean;
      } = {},
    ) => {
      const Ctor =
        typeof PointerEvent === "function" ? PointerEvent : MouseEvent;
      const ev = new Ctor(type, {
        bubbles: true,
        cancelable: true,
        clientX: opts.clientX ?? 0,
        clientY: opts.clientY ?? 0,
        button: opts.button ?? 0,
      }) as any;
      Object.defineProperty(ev, "pointerId", {
        configurable: true,
        value: opts.pointerId ?? 1,
      });
      Object.defineProperty(ev, "pointerType", {
        configurable: true,
        value: opts.pointerType ?? "touch",
      });
      Object.defineProperty(ev, "isPrimary", {
        configurable: true,
        value: opts.isPrimary ?? true,
      });
      return ev;
    };

    try {
      const server = createFakeServer();
      el.attachServer(server);
      await new Promise((r) => setTimeout(r, 50));

      const dialog = el.shadowRoot?.querySelector(
        "dialog.x11-dialog",
      ) as HTMLDialogElement;
      const canvas = dialog.querySelector(
        "canvas.x11-dialog__canvas",
      ) as HTMLCanvasElement;

      expect(canvas.getAttribute("role")).toBe("application");
      expect(canvas.getAttribute("aria-label")).toContain("xeyes");

      canvas.getBoundingClientRect = () =>
        ({
          left: 100,
          top: 50,
          width: 150,
          height: 100,
          right: 250,
          bottom: 150,
        }) as DOMRect;
      const setCaptureSpy = jest.fn();
      const releaseCaptureSpy = jest.fn();
      (canvas as any).setPointerCapture = setCaptureSpy;
      (canvas as any).releasePointerCapture = releaseCaptureSpy;
      const focusSpy = jest.spyOn(canvas, "focus");

      // Touch pointerdown captures pointer and presses left button
      canvas.dispatchEvent(
        makePointerEv("pointerdown", {
          clientX: 125,
          clientY: 70,
          button: 0,
          pointerId: 7,
          pointerType: "touch",
          isPrimary: true,
        }),
      );
      expect(focusSpy).toHaveBeenCalled();
      expect(
        canvas.classList.contains("x11-dialog__canvas--pointer-focused"),
      ).toBe(true);
      expect(setCaptureSpy).toHaveBeenCalledWith(7);
      expect(server.injectPointerMove).toHaveBeenCalledWith(73, 108);
      expect(server.injectButton).toHaveBeenCalledWith(1, true);

      // Active touch pointermove updates coordinates
      (server.injectPointerMove as jest.Mock).mockClear();
      canvas.dispatchEvent(
        makePointerEv("pointermove", {
          clientX: 140,
          clientY: 85,
          pointerId: 7,
          pointerType: "touch",
          isPrimary: true,
        }),
      );
      expect(server.injectPointerMove).toHaveBeenCalledWith(88, 123);

      // Secondary non-primary finger does not clobber active pointer
      (server.injectPointerMove as jest.Mock).mockClear();
      (server.injectButton as jest.Mock).mockClear();
      canvas.dispatchEvent(
        makePointerEv("pointerdown", {
          clientX: 190,
          clientY: 90,
          button: 0,
          pointerId: 8,
          pointerType: "touch",
          isPrimary: false,
        }),
      );
      canvas.dispatchEvent(
        makePointerEv("pointermove", {
          clientX: 195,
          clientY: 95,
          pointerId: 8,
          pointerType: "touch",
          isPrimary: false,
        }),
      );
      expect(server.injectButton).not.toHaveBeenCalled();
      expect(server.injectPointerMove).not.toHaveBeenCalled();

      // pointercancel releases capture and tracked button even with button=-1
      canvas.dispatchEvent(
        makePointerEv("pointercancel", {
          clientX: 140,
          clientY: 85,
          button: -1,
          pointerId: 7,
          pointerType: "touch",
          isPrimary: true,
        }),
      );
      expect(releaseCaptureSpy).toHaveBeenCalledWith(7);
      expect(server.injectButton).toHaveBeenCalledWith(1, false);

      canvas.dispatchEvent(new KeyboardEvent("keydown", { key: "a" }));
      expect(
        canvas.classList.contains("x11-dialog__canvas--pointer-focused"),
      ).toBe(true);

      canvas.dispatchEvent(new FocusEvent("blur"));
      expect(
        canvas.classList.contains("x11-dialog__canvas--pointer-focused"),
      ).toBe(false);

      // Updating WM_NAME updates canvas aria-label
      server.win.properties.set(39, {
        type: 31,
        format: 8,
        data: new TextEncoder().encode("xclock"),
      });
      server.emitEvent("damage", { x: 0, y: 0, width: 150, height: 100 });
      await new Promise((r) => setTimeout(r, 30));
      expect(canvas.getAttribute("aria-label")).toContain("xclock");
    } finally {
      HTMLCanvasElement.prototype.getContext = origGetContext;
      el.remove();
    }
  });

  it("clamps initial and resized window bounds on narrow mobile viewports", async () => {
    const origInnerW = window.innerWidth;
    const origInnerH = window.innerHeight;
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: 360,
    });
    Object.defineProperty(window, "innerHeight", {
      configurable: true,
      value: 640,
    });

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
      server.win.width = 320;
      server.win.height = 480;
      const win2 = {
        ...server.win,
        id: 102,
        width: 320,
        height: 480,
      };
      server.root.children = [server.win, win2];
      el.attachServer(server);
      await new Promise((r) => setTimeout(r, 50));

      const dialogs = Array.from(
        el.shadowRoot?.querySelectorAll("dialog.x11-dialog") ?? [],
      ) as HTMLDialogElement[];
      expect(dialogs).toHaveLength(2);
      for (const dialog of dialogs) {
        const left = parseFloat(dialog.style.left);
        const top = parseFloat(dialog.style.top);
        expect(left).toBeGreaterThanOrEqual(8);
        expect(top).toBeGreaterThanOrEqual(8);
        expect(left).toBeLessThanOrEqual(360 - 320 - 8 + 1);
      }

      // Move a normal dialog out to (240, 500), shrink viewport, and fire resize
      dialogs[0].style.left = "240px";
      dialogs[0].style.top = "500px";
      Object.defineProperty(window, "innerWidth", {
        configurable: true,
        value: 320,
      });
      Object.defineProperty(window, "innerHeight", {
        configurable: true,
        value: 480,
      });
      window.dispatchEvent(new Event("resize"));
      expect(parseFloat(dialogs[0].style.left)).toBeLessThanOrEqual(16);
      expect(parseFloat(dialogs[0].style.top)).toBeLessThanOrEqual(8);
    } finally {
      Object.defineProperty(window, "innerWidth", {
        configurable: true,
        value: origInnerW,
      });
      Object.defineProperty(window, "innerHeight", {
        configurable: true,
        value: origInnerH,
      });
      HTMLCanvasElement.prototype.getContext = origGetContext;
      el.remove();
    }
  });

  it("defines touch-action, focus-visible, coarse-pointer target sizes, and safe-area CSS", async () => {
    const css = await readFile(
      path.resolve(
        process.cwd(),
        "src/components/shadow-claw-x11-window/shadow-claw-x11-window.css",
      ),
      "utf8",
    );

    expect(css).toContain(".x11-dialog__canvas");
    expect(css).toMatch(/\.x11-dialog__canvas[\s\S]*touch-action:\s*none/);
    expect(css).toContain(
      ".x11-dialog__canvas:focus-visible:not(.x11-dialog__canvas--pointer-focused)",
    );
    expect(css).toMatch(/-webkit-tap-highlight-color:\s*transparent/);
    expect(css).toMatch(
      /\.x11-dialog__body\s*\{[^}]*background:\s*var\(--shadow-claw-x11-background,\s*#000\)/,
    );
    expect(css).toMatch(
      /\.x11-dialog--maximized\s*\{[^}]*background:\s*var\(--shadow-claw-x11-background,\s*#000\)[^}]*border:\s*none[^}]*box-shadow:\s*none/,
    );
    expect(css).toContain("@media (pointer: coarse)");
    expect(css).toContain("2.75rem");
    expect(css).toContain("env(safe-area-inset-");
  });

  it("renders overrideRedirect and typed popup windows as chromeless popovers without titlebars, with ARIA roles and server coordinates", async () => {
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
      server.atomsByName!.set("_NET_WM_WINDOW_TYPE", 300);
      server.atomsByName!.set("_NET_WM_WINDOW_TYPE_COMBO", 306);
      server.atomsByName!.set("_NET_WM_WINDOW_TYPE_TOOLTIP", 307);
      server.atomsById!.set(300, "_NET_WM_WINDOW_TYPE");
      server.atomsById!.set(306, "_NET_WM_WINDOW_TYPE_COMBO");
      server.atomsById!.set(307, "_NET_WM_WINDOW_TYPE_TOOLTIP");

      const makeTypeProps = (atomId: number) => {
        const data = new Uint8Array(4);
        new DataView(data.buffer).setUint32(0, atomId, true);
        return new Map([[300, { type: 4, format: 32, data }]]);
      };

      const menuWin = {
        ...server.win,
        id: 201,
        x: 240,
        y: 180,
        width: 160,
        height: 90,
        overrideRedirect: true,
        properties: new Map(),
      };
      const comboWin = {
        ...server.win,
        id: 202,
        x: 310,
        y: 220,
        width: 180,
        height: 110,
        overrideRedirect: true,
        properties: makeTypeProps(306),
      };
      const tooltipWin = {
        ...server.win,
        id: 203,
        x: 360,
        y: 260,
        width: 120,
        height: 32,
        overrideRedirect: true,
        properties: makeTypeProps(307),
      };

      server.root.children!.push(menuWin, comboWin, tooltipWin);
      el.attachServer(server);
      await new Promise((r) => setTimeout(r, 50));

      // Only the normal window gets a decorated <dialog>
      expect(el.shadowRoot?.querySelectorAll("dialog.x11-dialog")).toHaveLength(
        1,
      );

      const popups = Array.from(
        el.shadowRoot?.querySelectorAll("div.x11-popup") ?? [],
      ) as HTMLDivElement[];
      expect(popups).toHaveLength(3);

      const [menuEl, comboEl, tooltipEl] = popups;
      for (const popup of popups) {
        expect(popup.getAttribute("popover")).toBe("manual");
        expect(
          popup.hasAttribute("open") || popup.matches?.(":popover-open"),
        ).toBe(true);
        expect(popup.querySelector(".x11-dialog__header")).toBeNull();
        expect(popup.querySelector(".x11-dialog__title")).toBeNull();
        expect(popup.querySelector(".x11-dialog__btn")).toBeNull();
        expect(popup.querySelector(".x11-dialog__resize")).toBeNull();
        expect(popup.getAttribute("aria-label")?.trim().length).toBeGreaterThan(
          0,
        );
      }

      expect(menuEl.getAttribute("role")).toBe("menu");
      expect(menuEl.style.left).toBe("240px");
      expect(menuEl.style.top).toBe("180px");
      const menuCanvas = menuEl.querySelector(
        "canvas.x11-dialog__canvas",
      ) as HTMLCanvasElement;
      expect(menuCanvas.width).toBe(160);
      expect(menuCanvas.height).toBe(90);
      expect(menuCanvas.getAttribute("role")).toBe("application");
      expect(menuCanvas.getAttribute("aria-label")).toBeTruthy();

      expect(comboEl.getAttribute("role")).toBe("listbox");
      expect(comboEl.style.left).toBe("310px");
      expect(comboEl.style.top).toBe("220px");

      expect(tooltipEl.getAttribute("role")).toBe("tooltip");
      expect(tooltipEl.style.left).toBe("360px");
      expect(tooltipEl.style.top).toBe("260px");
    } finally {
      HTMLCanvasElement.prototype.getContext = origGetContext;
      el.remove();
    }
  });

  it("clamps popup coordinates to mobile viewports and syncs clamped coordinates back to XServer", async () => {
    const origInnerW = window.innerWidth;
    const origInnerH = window.innerHeight;
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: 360,
    });
    Object.defineProperty(window, "innerHeight", {
      configurable: true,
      value: 640,
    });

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
      const popupWin = {
        ...server.win,
        id: 210,
        x: 310,
        y: 590,
        width: 200,
        height: 180,
        overrideRedirect: true,
      };
      const widePopup = {
        ...server.win,
        id: 211,
        x: 20,
        y: 20,
        width: 420,
        height: 100,
        overrideRedirect: true,
      };
      server.root.children = [server.win, popupWin, widePopup];
      el.attachServer(server);
      await new Promise((r) => setTimeout(r, 50));

      const popups = Array.from(
        el.shadowRoot?.querySelectorAll("div.x11-popup") ?? [],
      ) as HTMLDivElement[];
      expect(popups).toHaveLength(2);

      // 200x180 popup clamped inside 360x640 with 4px margin -> left <= 156, top <= 456
      const left0 = parseFloat(popups[0].style.left);
      const top0 = parseFloat(popups[0].style.top);
      expect(left0).toBeGreaterThanOrEqual(4);
      expect(left0).toBeLessThanOrEqual(360 - 200 - 4);
      expect(top0).toBeGreaterThanOrEqual(4);
      expect(top0).toBeLessThanOrEqual(640 - 180 - 4);
      expect(popupWin.x).toBe(left0);
      expect(popupWin.y).toBe(top0);

      // Wide 420px popup on 360px viewport stays >= 4px margin (never negative)
      const left1 = parseFloat(popups[1].style.left);
      expect(left1).toBe(4);
      expect(widePopup.x).toBe(4);
    } finally {
      Object.defineProperty(window, "innerWidth", {
        configurable: true,
        value: origInnerW,
      });
      Object.defineProperty(window, "innerHeight", {
        configurable: true,
        value: origInnerH,
      });
      HTMLCanvasElement.prototype.getContext = origGetContext;
      el.remove();
    }
  });

  it("syncs normal window canvas viewport coordinates to XServer on open, drag, maximize/restore, and updates popup positions", async () => {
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
      server.win.x = 0;
      server.win.y = 0;
      el.attachServer(server);
      await new Promise((r) => setTimeout(r, 50));

      const dialog = el.shadowRoot?.querySelector(
        "dialog.x11-dialog",
      ) as HTMLDialogElement;
      const header = dialog.querySelector(".x11-dialog__header") as HTMLElement;
      const maxBtn = dialog.querySelector(
        '[data-action="maximize"]',
      ) as HTMLButtonElement;

      // Initial open synced win.x/win.y away from (0, 0) to canvas viewport position
      expect(server.win.x).toBe(48);
      expect(server.win.y).toBe(88);

      // Drag header by (+120, +60) -> syncs win.x/win.y to (168, 148)
      const makePointerEv = (
        type: string,
        opts: { clientX?: number; clientY?: number; pointerId?: number },
      ) => {
        const Ctor =
          typeof PointerEvent === "function" ? PointerEvent : MouseEvent;
        const ev = new Ctor(type, {
          bubbles: true,
          cancelable: true,
          clientX: opts.clientX ?? 0,
          clientY: opts.clientY ?? 0,
        }) as any;
        Object.defineProperty(ev, "pointerId", { value: opts.pointerId ?? 1 });
        return ev;
      };

      header.dispatchEvent(
        makePointerEv("pointerdown", {
          clientX: 60,
          clientY: 60,
          pointerId: 3,
        }),
      );
      header.dispatchEvent(
        makePointerEv("pointermove", {
          clientX: 180,
          clientY: 120,
          pointerId: 3,
        }),
      );
      header.dispatchEvent(
        makePointerEv("pointerup", {
          clientX: 180,
          clientY: 120,
          pointerId: 3,
        }),
      );
      expect(server.win.x).toBe(168);
      expect(server.win.y).toBe(148);

      // Maximize -> dialog at (0, 0), canvas synced to (0, 40); Restore -> back to (168, 148)
      maxBtn.click();
      expect(server.win.x).toBe(0);
      expect(server.win.y).toBe(40);
      maxBtn.click();
      expect(server.win.x).toBe(168);
      expect(server.win.y).toBe(148);

      // Open popup and verify server-driven x/y update moves the popup element
      const popupWin = {
        ...server.win,
        id: 220,
        x: 190,
        y: 165,
        width: 140,
        height: 80,
        overrideRedirect: true,
        properties: new Map(),
      };
      server.root.children!.push(popupWin);
      server.emitEvent("damage", { x: 0, y: 0, width: 140, height: 80 });
      await new Promise((r) => setTimeout(r, 30));

      const popup = el.shadowRoot?.querySelector(
        'div.x11-popup[data-x11-window-id="220"]',
      ) as HTMLDivElement;
      expect(popup).not.toBeNull();
      expect(popup.style.left).toBe("190px");
      expect(popup.style.top).toBe("165px");

      popupWin.x = 300;
      popupWin.y = 220;
      server.emitEvent("damage", { x: 0, y: 0, width: 140, height: 80 });
      await new Promise((r) => setTimeout(r, 30));
      expect(popup.style.left).toBe("300px");
      expect(popup.style.top).toBe("220px");
    } finally {
      HTMLCanvasElement.prototype.getContext = origGetContext;
      el.remove();
    }
  });

  it("preserves parent activeWindowId, stacks popups above parent, restores focus on close, and forwards outside clicks", async () => {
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
      await new Promise((r) => setTimeout(r, 50));

      const parentDialog = el.shadowRoot?.querySelector(
        "dialog.x11-dialog",
      ) as HTMLDialogElement;
      const parentCanvas = parentDialog.querySelector(
        "canvas.x11-dialog__canvas",
      ) as HTMLCanvasElement;
      parentCanvas.getBoundingClientRect = () =>
        ({
          left: 48,
          top: 88,
          width: 150,
          height: 100,
          right: 198,
          bottom: 188,
        }) as DOMRect;

      // Open popup menu + nested submenu
      const menu1 = {
        ...server.win,
        id: 301,
        x: 120,
        y: 140,
        width: 140,
        height: 90,
        overrideRedirect: true,
        properties: new Map(),
      };
      const menu2 = {
        ...server.win,
        id: 302,
        x: 250,
        y: 160,
        width: 130,
        height: 70,
        overrideRedirect: true,
        properties: new Map(),
      };
      server.root.children!.push(menu1, menu2);
      server.emitEvent("damage", { x: 0, y: 0, width: 100, height: 100 });
      await new Promise((r) => setTimeout(r, 30));

      const windows = el.listWindows();
      expect(windows).toContainEqual(
        expect.objectContaining({
          windowId: 101,
          mode: "normal",
          active: true,
        }),
      );
      expect(windows).toContainEqual(
        expect.objectContaining({
          windowId: 301,
          mode: "popup",
          active: false,
        }),
      );
      expect(windows).toContainEqual(
        expect.objectContaining({
          windowId: 302,
          mode: "popup",
          active: false,
        }),
      );

      const popup1 = el.shadowRoot?.querySelector(
        'div.x11-popup[data-x11-window-id="301"]',
      ) as HTMLDivElement;
      const popup2 = el.shadowRoot?.querySelector(
        'div.x11-popup[data-x11-window-id="302"]',
      ) as HTMLDivElement;
      const zParent = Number(parentDialog.style.zIndex);
      const zMenu1 = Number(popup1.style.zIndex);
      const zMenu2 = Number(popup2.style.zIndex);
      expect(zMenu1).toBeGreaterThan(zParent);
      expect(zMenu2).toBeGreaterThan(zMenu1);

      const menu1Canvas = popup1.querySelector(
        "canvas.x11-dialog__canvas",
      ) as HTMLCanvasElement;
      menu1Canvas.getBoundingClientRect = () =>
        ({
          left: 120,
          top: 140,
          width: 140,
          height: 90,
          right: 260,
          bottom: 230,
        }) as DOMRect;

      const makePointerEv = (
        type: string,
        opts: { clientX: number; clientY: number; button?: number },
      ) => {
        const Ctor =
          typeof PointerEvent === "function" ? PointerEvent : MouseEvent;
        const ev = new Ctor(type, {
          bubbles: true,
          cancelable: true,
          clientX: opts.clientX,
          clientY: opts.clientY,
          button: opts.button ?? 0,
        }) as any;
        Object.defineProperty(ev, "pointerId", { value: 1 });
        Object.defineProperty(ev, "isPrimary", { value: true });
        return ev;
      };

      // Pointermove over popup canvas should fire once (not duplicated by document listener)
      (server.injectPointerMove as jest.Mock).mockClear();
      menu1Canvas.dispatchEvent(
        makePointerEv("pointermove", { clientX: 150, clientY: 170 }),
      );
      expect(server.injectPointerMove).toHaveBeenCalledTimes(1);
      expect(server.injectPointerMove).toHaveBeenCalledWith(150, 170);

      // Clicking popup canvas routes click to popup window without stealing activeWindowId
      (server.injectButton as jest.Mock).mockClear();
      menu1Canvas.dispatchEvent(
        makePointerEv("pointerdown", { clientX: 150, clientY: 170, button: 0 }),
      );
      expect(server.injectButton).toHaveBeenCalledWith(1, true);
      expect(el.listWindows().find((w) => w.windowId === 101)?.active).toBe(
        true,
      );

      // Focus popup canvas, then close popup -> focus restores to parent canvas
      menu1Canvas.focus();
      const parentFocusSpy = jest.spyOn(parentCanvas, "focus");
      menu1.mapped = false;
      server.emitEvent("damage", { x: 0, y: 0, width: 100, height: 100 });
      await new Promise((r) => setTimeout(r, 30));
      expect(parentFocusSpy).toHaveBeenCalled();

      // Outside click while popup 302 is still open forwards root pointer click
      (server.injectPointerMove as jest.Mock).mockClear();
      (server.injectButton as jest.Mock).mockClear();
      document.body.dispatchEvent(
        makePointerEv("pointerdown", { clientX: 15, clientY: 25, button: 0 }),
      );
      document.body.dispatchEvent(
        makePointerEv("pointerup", { clientX: 15, clientY: 25, button: 0 }),
      );
      expect(server.injectPointerMove).toHaveBeenCalledWith(15, 25);
      expect(server.injectButton).toHaveBeenNthCalledWith(1, 1, true);
      expect(server.injectButton).toHaveBeenNthCalledWith(2, 1, false);
    } finally {
      HTMLCanvasElement.prototype.getContext = origGetContext;
      el.remove();
    }
  });

  it("defines chromeless, mobile-first responsive CSS for .x11-popup", async () => {
    const css = await readFile(
      path.resolve(
        process.cwd(),
        "src/components/shadow-claw-x11-window/shadow-claw-x11-window.css",
      ),
      "utf8",
    );

    expect(css).toContain(".x11-popup");
    expect(css).toMatch(/\.x11-popup\s*\{[\s\S]*position:\s*fixed/);
    expect(css).toMatch(
      /\.x11-popup\s*\{[\s\S]*overscroll-behavior:\s*contain/,
    );
    expect(css).toMatch(/\.x11-popup\s*\{[\s\S]*env\(safe-area-inset-/);
    expect(css).toContain(".x11-popup:is([open], :popover-open)");
  });

  it("locks primary top-level window maximized and non-closable in kiosk mode while keeping secondary dialogs floating", async () => {
    const el = document.createElement("shadow-claw-x11-window") as InstanceType<
      typeof ShadowClawX11Window
    > & {
      setKioskConfig: (config: any) => void;
    };
    el.setKioskConfig({
      enabled: true,
      frameless: false,
      allowFullscreen: true,
      allowExit: true,
    });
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

    const closedEvents: Event[] = [];
    el.addEventListener("shadow-claw-x11-kiosk-primary-closed", (ev) =>
      closedEvents.push(ev),
    );

    try {
      const server = createFakeServer();
      el.attachServer(server as any);

      server.emitEvent("MapWindow", { id: 101 });
      await new Promise((r) => setTimeout(r, 20));

      const primaryDialog = el.shadowRoot?.querySelector(
        'dialog[data-x11-window-id="101"]',
      ) as HTMLElement | null;
      expect(primaryDialog).not.toBeNull();
      expect(primaryDialog?.dataset.kioskPrimary).toBe("true");
      expect(primaryDialog?.classList.contains("x11-dialog--maximized")).toBe(
        true,
      );

      const closeBtn = primaryDialog?.querySelector(
        '[data-action="close"]',
      ) as HTMLElement | null;
      const minBtn = primaryDialog?.querySelector(
        '[data-action="minimize"]',
      ) as HTMLElement | null;
      const maxBtn = primaryDialog?.querySelector(
        '[data-action="maximize"]',
      ) as HTMLElement | null;
      expect(closeBtn?.hidden).toBe(true);
      expect(minBtn?.hidden).toBe(true);
      expect(maxBtn?.hidden).toBe(true);

      // Double-click header must not unmaximize primary kiosk window
      const header = primaryDialog?.querySelector(
        ".x11-dialog__header",
      ) as HTMLElement | null;
      header?.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
      expect(primaryDialog?.classList.contains("x11-dialog--maximized")).toBe(
        true,
      );

      // Secondary window remains normal floating & closable
      const win2 = {
        id: 202,
        x: 40,
        y: 40,
        width: 240,
        height: 160,
        mapped: true,
        raster: {
          width: 240,
          height: 160,
          data: new Uint32Array(240 * 160).fill(0xffffff),
        },
        children: [],
        properties: new Map([
          [
            39,
            {
              type: 31,
              format: 8,
              data: new TextEncoder().encode("Preferences"),
            },
          ],
        ]),
        owner: { destroy: jest.fn(), sendEvent: jest.fn() },
      };
      server.root.children!.push(win2 as any);
      server.emitEvent("damage", { x: 0, y: 0, width: 100, height: 100 });
      await new Promise((r) => setTimeout(r, 30));

      const secondaryDialog = el.shadowRoot?.querySelector(
        'dialog[data-x11-window-id="202"]',
      ) as HTMLElement | null;
      expect(secondaryDialog?.dataset.kioskPrimary).toBeUndefined();
      expect(secondaryDialog?.classList.contains("x11-dialog--maximized")).toBe(
        false,
      );
      expect(
        (
          secondaryDialog?.querySelector(
            '[data-action="close"]',
          ) as HTMLElement | null
        )?.hidden,
      ).toBe(false);

      // Frameless mode renders accessible corner pill and exit event
      el.setKioskConfig({
        enabled: true,
        frameless: true,
        allowFullscreen: true,
        allowExit: true,
      });
      const pill = primaryDialog?.querySelector(
        ".x11-kiosk-pill",
      ) as HTMLElement | null;
      expect(pill).not.toBeNull();
      expect(pill?.hidden).toBe(false);

      const exitEvents: Event[] = [];
      el.addEventListener("shadow-claw-kiosk-exit-request", (ev) =>
        exitEvents.push(ev),
      );
      const exitBtn = pill?.querySelector(
        '[data-action="kiosk-exit"]',
      ) as HTMLButtonElement | null;
      expect(exitBtn?.getAttribute("aria-label")).toBeTruthy();
      exitBtn?.click();
      expect(exitEvents).toHaveLength(1);

      // Closing primary window dispatches kiosk-primary-closed
      server.win.mapped = false;
      server.emitEvent("damage", { x: 0, y: 0, width: 100, height: 100 });
      await new Promise((r) => setTimeout(r, 20));
      expect(closedEvents).toHaveLength(1);
    } finally {
      HTMLCanvasElement.prototype.getContext = origGetContext;
      el.remove();
    }
  });

  it("supports configurable titlebar hidden with buttons=[], custom buttons, title override, and auto-hide", async () => {
    const el = document.createElement("shadow-claw-x11-window") as any;
    document.body.appendChild(el);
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
      el.attachServer(server as any);
      server.emitEvent("MapWindow", { id: 101 });
      await new Promise((r) => setTimeout(r, 20));

      const dialog = el.shadowRoot?.querySelector(
        'dialog[data-x11-window-id="101"]',
      ) as HTMLElement;
      const header = dialog.querySelector(".x11-dialog__header") as HTMLElement;
      const titleEl = dialog.querySelector(".x11-dialog__title") as HTMLElement;
      const pill = dialog.querySelector(".x11-kiosk-pill") as HTMLElement;
      const audioBtn = dialog.querySelector(
        '[data-action="toggle-audio"]',
      ) as HTMLButtonElement;
      const minBtn = dialog.querySelector(
        '[data-action="minimize"]',
      ) as HTMLButtonElement;
      const maxBtn = dialog.querySelector(
        '[data-action="maximize"]',
      ) as HTMLButtonElement;
      const fsBtn = dialog.querySelector(
        '[data-action="fullscreen"]',
      ) as HTMLButtonElement;
      const closeBtn = dialog.querySelector(
        '[data-action="close"]',
      ) as HTMLButtonElement;
      const exitBtn = header.querySelector(
        '[data-action="kiosk-exit"]',
      ) as HTMLButtonElement;
      const revealZone = dialog.querySelector(
        ".x11-titlebar-reveal-zone",
      ) as HTMLElement;

      // 1. Hidden with zero buttons omits floating corner pill too
      el.setKioskConfig({
        enabled: true,
        titlebar: {
          mode: "hidden",
          autoHide: false,
          autoHideDelayMs: 3000,
          revealOn: "edge",
          revealOnEdge: true,
          buttons: {
            audio: false,
            minimize: false,
            maximize: false,
            fullscreen: false,
            close: false,
            exit: false,
          },
        },
      });
      expect(dialog.classList.contains("x11-dialog--kiosk-frameless")).toBe(
        true,
      );
      expect(pill.hidden).toBe(true);

      // 2. Visible with custom button selection and title override
      const exitEvents: Event[] = [];
      el.addEventListener("shadow-claw-kiosk-exit-request", (ev: Event) =>
        exitEvents.push(ev),
      );
      el.setKioskConfig({
        enabled: true,
        titlebar: {
          mode: "visible",
          autoHide: false,
          autoHideDelayMs: 3000,
          revealOn: "edge",
          revealOnEdge: true,
          title: "Custom Kiosk Title",
          buttons: {
            audio: true,
            minimize: false,
            maximize: false,
            fullscreen: true,
            close: true,
            exit: true,
          },
        },
      });
      expect(dialog.classList.contains("x11-dialog--kiosk-frameless")).toBe(
        false,
      );
      expect(titleEl.textContent).toBe("Custom Kiosk Title");
      expect(audioBtn.hidden).toBe(false);
      expect(minBtn.hidden).toBe(true);
      expect(maxBtn.hidden).toBe(true);
      expect(fsBtn.hidden).toBe(false);
      expect(closeBtn.hidden).toBe(false);
      expect(exitBtn.hidden).toBe(false);
      exitBtn.click();
      expect(exitEvents).toHaveLength(1);

      // 3. Auto-hide hides after delay, reveals on edge trigger, pauses while focused
      jest.useFakeTimers();
      try {
        el.setKioskConfig({
          enabled: true,
          titlebar: {
            mode: "auto-hide",
            autoHide: true,
            autoHideDelayMs: 1200,
            revealOn: "edge",
            revealOnEdge: true,
            buttons: {
              audio: false,
              minimize: false,
              maximize: false,
              fullscreen: true,
              close: false,
              exit: true,
            },
          },
        });
        expect(
          dialog.classList.contains("x11-dialog--kiosk-titlebar-autohide"),
        ).toBe(true);
        expect(revealZone.hidden).toBe(false);
        expect(dialog.classList.contains("x11-dialog--titlebar-hidden")).toBe(
          false,
        );

        jest.advanceTimersByTime(1250);
        expect(dialog.classList.contains("x11-dialog--titlebar-hidden")).toBe(
          true,
        );

        revealZone.dispatchEvent(new Event("pointerenter"));
        expect(dialog.classList.contains("x11-dialog--titlebar-hidden")).toBe(
          false,
        );

        // Stays visible while header has focus
        header.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
        jest.advanceTimersByTime(2000);
        expect(dialog.classList.contains("x11-dialog--titlebar-hidden")).toBe(
          false,
        );

        header.dispatchEvent(
          new FocusEvent("focusout", { bubbles: true, relatedTarget: null }),
        );
        jest.advanceTimersByTime(1250);
        expect(dialog.classList.contains("x11-dialog--titlebar-hidden")).toBe(
          true,
        );
      } finally {
        jest.useRealTimers();
      }
    } finally {
      HTMLCanvasElement.prototype.getContext = origGetContext;
      el.remove();
    }
  });

  it("supports frameless auto-hide corner pill with maximize + fullscreen and revealOn=click", async () => {
    const el = document.createElement("shadow-claw-x11-window") as any;
    document.body.appendChild(el);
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
      el.attachServer(server as any);
      server.emitEvent("MapWindow", { id: 101 });
      await new Promise((r) => setTimeout(r, 20));

      const dialog = el.shadowRoot?.querySelector(
        'dialog[data-x11-window-id="101"]',
      ) as HTMLElement;
      const pill = dialog.querySelector(".x11-kiosk-pill") as HTMLElement;
      const pillReveal = dialog.querySelector(
        ".x11-kiosk-pill-reveal",
      ) as HTMLButtonElement;
      const pillMaxBtn = pill.querySelector(
        '[data-action="kiosk-maximize"]',
      ) as HTMLButtonElement;
      const pillFsBtn = pill.querySelector(
        '[data-action="kiosk-fullscreen"]',
      ) as HTMLButtonElement;
      const pillExitBtn = pill.querySelector(
        '[data-action="kiosk-exit"]',
      ) as HTMLButtonElement;
      const pillMinBtn = pill.querySelector(
        '[data-action="kiosk-minimize"]',
      ) as HTMLButtonElement;
      const pillCloseBtn = pill.querySelector(
        '[data-action="kiosk-close"]',
      ) as HTMLButtonElement;

      jest.useFakeTimers();
      try {
        el.setKioskConfig({
          enabled: true,
          titlebar: {
            mode: "hidden",
            autoHide: true,
            autoHideDelayMs: 1200,
            revealOn: "click",
            revealOnEdge: false,
            handle: "pill",
            buttons: {
              audio: false,
              minimize: false,
              maximize: true,
              fullscreen: true,
              close: false,
              exit: false,
            },
          },
        });

        expect(dialog.classList.contains("x11-dialog--kiosk-frameless")).toBe(
          true,
        );
        expect(pill.hidden).toBe(false);
        expect(pill.classList.contains("x11-kiosk-pill--autohidden")).toBe(
          false,
        );
        expect(pillReveal.hidden).toBe(true);
        expect(pillMaxBtn.hidden).toBe(false);
        expect(pillFsBtn.hidden).toBe(false);
        expect(pillExitBtn.hidden).toBe(true);
        expect(pillMinBtn.hidden).toBe(true);
        expect(pillCloseBtn.hidden).toBe(true);

        // Maximize/restore toggles cleanly between maximized and normal
        pillMaxBtn.click();
        expect(dialog.classList.contains("x11-dialog--maximized")).toBe(false);
        expect(pillMaxBtn.getAttribute("aria-pressed")).toBe("false");
        pillMaxBtn.click();
        expect(dialog.classList.contains("x11-dialog--maximized")).toBe(true);
        expect(pillMaxBtn.getAttribute("aria-pressed")).toBe("true");

        // Auto-hides after 1200ms of inactivity
        jest.advanceTimersByTime(1250);
        expect(pill.classList.contains("x11-kiosk-pill--autohidden")).toBe(
          true,
        );
        expect(pillReveal.hidden).toBe(false);

        // Hover alone does NOT reveal when revealOn === "click"
        pillReveal.dispatchEvent(new Event("pointerenter"));
        expect(pill.classList.contains("x11-kiosk-pill--autohidden")).toBe(
          true,
        );

        // Clicking or tapping the corner area reveals the pill cleanly
        pillReveal.dispatchEvent(
          new Event("pointerdown", { bubbles: true, cancelable: true }),
        );
        expect(pill.classList.contains("x11-kiosk-pill--autohidden")).toBe(
          false,
        );
        expect(pillReveal.hidden).toBe(true);

        // Auto-hides again after another delay
        jest.advanceTimersByTime(1250);
        expect(pill.classList.contains("x11-kiosk-pill--autohidden")).toBe(
          true,
        );
        expect(pillReveal.hidden).toBe(false);
      } finally {
        jest.useRealTimers();
      }
    } finally {
      HTMLCanvasElement.prototype.getContext = origGetContext;
      el.remove();
    }
  });

  it("isolates drag-and-drop from host uploader, delivers XDND to aware apps, falls back to guest-path notice, and supports text drops & import picker", async () => {
    const el = document.createElement("shadow-claw-x11-window") as any;
    document.body.appendChild(el);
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

    const parentDropSpy = jest.fn();
    document.body.addEventListener("drop", parentDropSpy);

    try {
      const server = createFakeServer() as any;
      server.resources = new Map([[101, server.win]]);
      server.selections = new Map();
      server.getWindow = (id: number) => server.resources.get(id);

      const stagedFiles = [
        {
          originalName: "photo.png",
          name: "photo.png",
          guestPath: "/home/user/drops/photo.png",
          uri: "file:///home/user/drops/photo.png",
          bytes: 4,
        },
      ];
      const stageFilesHandler = jest.fn(async () => stagedFiles);
      el.setStageFilesHandler(stageFilesHandler);
      el.attachServer(server);
      server.emitEvent("MapWindow", { id: 101 });
      await new Promise((r) => setTimeout(r, 20));

      const dialog = el.shadowRoot?.querySelector(
        'dialog[data-x11-window-id="101"]',
      ) as HTMLElement;
      const overlay = dialog.querySelector(
        ".x11-dialog__drop-overlay",
      ) as HTMLElement;
      const notice = dialog.querySelector(
        ".x11-dialog__drop-notice",
      ) as HTMLElement;

      // 1. Non-XDND drop: stops propagation, stages files, shows guest-path notice
      const file = new File(["PNG!"], "photo.png", { type: "image/png" });
      const enterEv = new Event("dragenter", {
        bubbles: true,
        cancelable: true,
      }) as any;
      enterEv.dataTransfer = { types: ["Files"], files: [file] };
      dialog.dispatchEvent(enterEv);
      expect(enterEv.defaultPrevented).toBe(true);
      expect(overlay.hidden).toBe(false);

      const dropEv = new Event("drop", {
        bubbles: true,
        cancelable: true,
      }) as any;
      dropEv.dataTransfer = {
        types: ["Files"],
        files: [file],
        getData: () => "",
      };
      dialog.dispatchEvent(dropEv);
      expect(dropEv.defaultPrevented).toBe(true);
      expect(parentDropSpy).not.toHaveBeenCalled();

      await new Promise((r) => setTimeout(r, 25));
      expect(stageFilesHandler).toHaveBeenCalledTimes(1);
      expect(notice.hidden).toBe(false);
      expect(notice.textContent).toContain("/home/user/drops/photo.png");

      // Dismiss notice
      const dismissBtn = notice.querySelector(
        '[data-action="dismiss-drop-notice"]',
      ) as HTMLButtonElement;
      dismissBtn.click();
      expect(notice.hidden).toBe(true);

      // 2. Plain text drop onto non-XDND window falls back to injectText
      (server.injectKey as jest.Mock).mockClear();
      const textDropEv = new Event("drop", {
        bubbles: true,
        cancelable: true,
      }) as any;
      textDropEv.dataTransfer = {
        types: ["text/plain"],
        files: [],
        getData: (t: string) => (t === "text/plain" ? "Hi" : ""),
      };
      dialog.dispatchEvent(textDropEv);
      await new Promise((r) => setTimeout(r, 25));
      expect(server.injectKey).toHaveBeenCalled();

      // 3. XDND-aware window receives XdndDrop clientMessage
      server.atomsByName.set("XdndAware", 200);
      server.atomsById.set(200, "XdndAware");
      server.win.properties.set(200, {
        type: 4,
        format: 32,
        data: new Uint8Array([5, 0, 0, 0]),
      });

      const fileInput = dialog.querySelector(
        ".x11-dialog__file-input",
      ) as HTMLInputElement;
      Object.defineProperty(fileInput, "files", {
        value: [file],
        configurable: true,
      });
      fileInput.dispatchEvent(new Event("change"));
      await new Promise((r) => setTimeout(r, 25));

      expect(stageFilesHandler).toHaveBeenCalledTimes(2);
      expect(server.win.owner.sendEvent).toHaveBeenCalled();
    } finally {
      document.body.removeEventListener("drop", parentDropSpy);
      HTMLCanvasElement.prototype.getContext = origGetContext;
      el.remove();
    }
  });

  it("toggles X11 keyboard proxy + OSK, preserves proxy focus on canvas tap, auto-falls back to built-in OSK, and releases stuck keys on blur", async () => {
    const el = document.createElement("shadow-claw-x11-window") as any;
    document.body.appendChild(el);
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
      const server = createFakeServer() as any;
      server.pressedKeys = new Uint8Array(32);
      el.setKeyboardConfig({
        virtualKeyboard: "auto",
        showToolbar: "always",
        showToggleButton: "always",
        captureShortcuts: true,
      });
      el.attachServer(server);
      server.emitEvent("MapWindow", { id: 101 });
      await new Promise((r) => setTimeout(r, 20));

      const dialog = el.shadowRoot?.querySelector(
        'dialog[data-x11-window-id="101"]',
      ) as HTMLElement;
      const kbdBtn = dialog.querySelector(
        '[data-action="toggle-keyboard"]',
      ) as HTMLButtonElement;
      const canvas = dialog.querySelector(
        ".x11-dialog__canvas",
      ) as HTMLCanvasElement;
      const proxy = dialog.querySelector(
        ".x11-ime-proxy",
      ) as HTMLTextAreaElement;
      const toolbar = dialog.querySelector(".x11-dialog__keys") as HTMLElement;
      const osk = dialog.querySelector(".x11-osk") as HTMLElement;

      expect(kbdBtn.hidden).toBe(false);
      expect(proxy.style.fontSize).toBe("16px");
      expect(toolbar.hidden).toBe(true);
      expect(osk.hidden).toBe(true);

      jest.useFakeTimers();
      try {
        kbdBtn.click();
        expect(dialog.classList.contains("x11-dialog--osk-open")).toBe(true);
        expect(toolbar.hidden).toBe(false);
        expect(el.shadowRoot?.activeElement).toBe(proxy);

        // Tapping canvas while OSK armed forwards pointer click WITHOUT stealing focus from proxy
        const canvasFocusSpy = jest.spyOn(canvas, "focus");
        canvas.dispatchEvent(
          new MouseEvent("pointerdown", {
            bubbles: true,
            cancelable: true,
            clientX: 30,
            clientY: 40,
          }),
        );
        expect(canvasFocusSpy).not.toHaveBeenCalled();
        expect(server.injectButton).toHaveBeenCalledWith(1, true);
        canvasFocusSpy.mockRestore();

        // Advance past 400ms with no native visualViewport shrink -> built-in OSK opens
        jest.advanceTimersByTime(420);
        expect(osk.hidden).toBe(false);

        // Built-in OSK key press sends X11 key
        (server.injectKey as jest.Mock).mockClear();
        const aKey = osk.querySelector('[data-osk-char="a"]')!;
        aKey.dispatchEvent(
          new Event("pointerdown", { bubbles: true, cancelable: true }),
        );
        aKey.dispatchEvent(new Event("pointerup", { bubbles: true }));
        expect(server.injectKey).toHaveBeenCalledWith(38, true);
        expect(server.injectKey).toHaveBeenCalledWith(38, false);

        // Simulate a stuck pressed key in server.pressedKeys -> window blur releases it
        server.pressedKeys[50 >> 3] |= 1 << (50 & 7);
        (server.injectKey as jest.Mock).mockClear();
        window.dispatchEvent(new Event("blur"));
        expect(server.injectKey).toHaveBeenCalledWith(50, false);

        // Done hides toolbar & built-in OSK
        const doneBtn = toolbar.querySelector(
          '[data-key-action="done"]',
        ) as HTMLButtonElement;
        doneBtn.dispatchEvent(
          new Event("pointerdown", { bubbles: true, cancelable: true }),
        );
        doneBtn.dispatchEvent(new Event("pointerup", { bubbles: true }));
        expect(toolbar.hidden).toBe(true);
        expect(osk.hidden).toBe(true);
        expect(dialog.classList.contains("x11-dialog--osk-open")).toBe(false);
      } finally {
        jest.useRealTimers();
      }
    } finally {
      HTMLCanvasElement.prototype.getContext = origGetContext;
      el.remove();
    }
  });

  it("shows keyboard button by default on standard X11 windows, honors runtime overrides on kiosk windows, and restores minimized windows on toggleVirtualKeyboard()", async () => {
    const el = document.createElement("shadow-claw-x11-window") as any;
    document.body.appendChild(el);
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
      const server = createFakeServer() as any;
      el.attachServer(server);
      server.emitEvent("MapWindow", { id: 101 });
      await new Promise((r) => setTimeout(r, 20));

      const dialog = el.shadowRoot?.querySelector(
        'dialog[data-x11-window-id="101"]',
      ) as HTMLElement;
      const kbdBtn = dialog.querySelector(
        '[data-action="toggle-keyboard"]',
      ) as HTMLButtonElement;
      const pill = dialog.querySelector(".x11-kiosk-pill") as HTMLElement;
      const pillKbdBtn = dialog.querySelector(
        '[data-action="kiosk-keyboard"]',
      ) as HTMLButtonElement;

      // Default `showToggleButton: "auto"` on standard window shows keyboard button
      expect(kbdBtn.hidden).toBe(false);
      expect(el.hasOpenNormalWindow()).toBe(true);

      // Kiosk with zero buttons hides pill, until runtime override `showToggleButton: "always"` turns it on
      el.setKioskConfig({
        enabled: true,
        titlebar: {
          mode: "hidden",
          autoHide: false,
          autoHideDelayMs: 3000,
          revealOn: "click",
          revealOnEdge: false,
          buttons: {
            audio: false,
            minimize: false,
            maximize: false,
            fullscreen: false,
            close: false,
            exit: false,
          },
        },
      });
      expect(pill.hidden).toBe(true);

      el.setKeyboardConfig({ showToggleButton: "always" });
      expect(pill.hidden).toBe(false);
      expect(pillKbdBtn.hidden).toBe(false);

      // Runtime override `showToggleButton: "never"` hides even when kiosk explicitly enabled keyboard button
      el.setKioskConfig({
        enabled: true,
        titlebar: {
          mode: "hidden",
          autoHide: false,
          autoHideDelayMs: 3000,
          revealOn: "click",
          revealOnEdge: false,
          buttons: {
            audio: false,
            minimize: false,
            maximize: false,
            fullscreen: false,
            close: false,
            exit: false,
            keyboard: true,
          },
        },
      });
      el.setKeyboardConfig({ showToggleButton: "never" });
      expect(pillKbdBtn.hidden).toBe(true);

      // toggleVirtualKeyboard() restores a minimized window and arms the keyboard
      el.setKioskConfig(null);
      el.setKeyboardConfig({
        virtualKeyboard: "builtin",
        showToggleButton: "auto",
      });
      const minBtn = dialog.querySelector(
        '[data-action="minimize"]',
      ) as HTMLButtonElement;
      minBtn.click();
      expect(dialog.classList.contains("x11-dialog--minimized")).toBe(true);

      const open = el.toggleVirtualKeyboard();
      expect(open).toBe(true);
      expect(dialog.classList.contains("x11-dialog--minimized")).toBe(false);
      expect(dialog.classList.contains("x11-dialog--osk-open")).toBe(true);
    } finally {
      HTMLCanvasElement.prototype.getContext = origGetContext;
      el.remove();
    }
  });

  it("transfers X11 input focus between floating windows/dialogs, prevents OSK chrome pointermove from leaving the window, and restores focus on close", async () => {
    const el = document.createElement("shadow-claw-x11-window") as any;
    document.body.appendChild(el);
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
      const server = createFakeServer() as any;
      server.focus = { wid: 1, revertTo: 1 };
      server.handlers = [];
      server.handlers[42] = jest.fn(
        (_client: any, revertTo: number, body: Uint8Array) => {
          const dv = new DataView(
            body.buffer,
            body.byteOffset,
            body.byteLength,
          );
          server.focus = { wid: dv.getUint32(0, true), revertTo };
        },
      );
      const win2 = {
        id: 202,
        x: 40,
        y: 50,
        width: 240,
        height: 180,
        mapped: true,
        raster: {
          width: 240,
          height: 180,
          data: new Uint32Array(240 * 180).fill(0xeeeeee),
        },
        children: [],
        properties: new Map([
          [
            39,
            {
              type: 31,
              format: 8,
              data: new TextEncoder().encode("Create a New Image"),
            },
          ],
        ]),
        owner: { destroy: jest.fn(), sendEvent: jest.fn() },
      };

      el.setKeyboardConfig({
        virtualKeyboard: "builtin",
        showToolbar: "always",
        showToggleButton: "always",
      });
      el.attachServer(server);
      server.emitEvent("MapWindow", { id: 101 });
      await new Promise((r) => setTimeout(r, 20));
      expect(server.focus.wid).toBe(101);

      // Map secondary floating dialog (like GIMP "Create a New Image") -> focus moves to 202
      server.root.children.push(win2);
      server.emitEvent("damage", { x: 0, y: 0, width: 240, height: 180 });
      await new Promise((r) => setTimeout(r, 25));
      expect(server.focus.wid).toBe(202);

      const dialog1 = el.shadowRoot?.querySelector(
        'dialog[data-x11-window-id="101"]',
      ) as HTMLElement;
      const dialog2 = el.shadowRoot?.querySelector(
        'dialog[data-x11-window-id="202"]',
      ) as HTMLElement;
      const canvas1 = dialog1.querySelector(
        ".x11-dialog__canvas",
      ) as HTMLCanvasElement;
      const kbdBtn2 = dialog2.querySelector(
        '[data-action="toggle-keyboard"]',
      ) as HTMLButtonElement;
      const toolbar2 = dialog2.querySelector(
        ".x11-dialog__keys",
      ) as HTMLElement;
      const osk2 = dialog2.querySelector(".x11-osk") as HTMLElement;

      // Click back on window 101 -> focus switches to 101
      canvas1.dispatchEvent(
        new MouseEvent("pointerdown", {
          bubbles: true,
          cancelable: true,
          clientX: 15,
          clientY: 15,
        }),
      );
      expect(server.focus.wid).toBe(101);

      // Arm OSK on dialog 202 -> focus returns to 202
      kbdBtn2.click();
      expect(server.focus.wid).toBe(202);
      expect(osk2.hidden).toBe(false);

      // Moving pointer over OSK / toolbar chrome must NOT fire handlePointerMove outside window
      (server.injectPointerMove as jest.Mock).mockClear();
      const aKey =
        osk2.querySelector('[data-osk-char="1"]') ??
        osk2.querySelector('[data-osk-char="a"]')!;
      aKey.dispatchEvent(
        new MouseEvent("pointermove", {
          bubbles: true,
          cancelable: true,
          clientX: 80,
          clientY: 400,
        }),
      );
      toolbar2.dispatchEvent(
        new MouseEvent("pointermove", {
          bubbles: true,
          cancelable: true,
          clientX: 80,
          clientY: 360,
        }),
      );
      expect(server.injectPointerMove).not.toHaveBeenCalled();

      // Clicking OSK key while focus was temporarily elsewhere re-focuses 202 before injecting key
      server.focus.wid = 101;
      aKey.dispatchEvent(
        new Event("pointerdown", { bubbles: true, cancelable: true }),
      );
      aKey.dispatchEvent(new Event("pointerup", { bubbles: true }));
      expect(server.focus.wid).toBe(202);
      expect(server.injectKey).toHaveBeenCalled();

      // Closing dialog 202 restores focus to dialog 101
      server.root.children = server.root.children.filter(
        (w: any) => w.id !== 202,
      );
      server.emitEvent("damage", { x: 0, y: 0, width: 150, height: 100 });
      await new Promise((r) => setTimeout(r, 25));
      expect(server.focus.wid).toBe(101);

      // Closing last window 101 resets focus to PointerRoot (1)
      server.root.children = [];
      server.emitEvent("damage", { x: 0, y: 0, width: 150, height: 100 });
      await new Promise((r) => setTimeout(r, 25));
      expect(server.focus.wid).toBe(1);
    } finally {
      HTMLCanvasElement.prototype.getContext = origGetContext;
      el.remove();
    }
  });

  it("installs both XKEYBOARD and XInputExtension on attached XServer", async () => {
    const xserverPkg = await import("x11/lib/xserver");
    const { XServer } = (xserverPkg as any).default ?? xserverPkg;
    const server = new XServer({ width: 640, height: 480 });
    const el = new ShadowClawX11Window();
    document.body.appendChild(el);
    try {
      el.attachServer(server);
      expect(server.extensions.has("XKEYBOARD")).toBe(true);
      expect(server.extensions.has("XInputExtension")).toBe(true);
      expect(server.extensions.has("Generic Event Extension")).toBe(true);
    } finally {
      el.remove();
    }
  });

  it("constrains OSK width, avoids flex aspect distortion, uses safe centering for non-maximized OSK dialogs, and sizes maximized dialogs cleanly", async () => {
    const css = await readFile(
      path.resolve(
        process.cwd(),
        "src/components/shadow-claw-x11-window/shadow-claw-x11-window.css",
      ),
      "utf8",
    );
    expect(css).toContain("width: 0;");
    expect(css).toContain("min-width: min(22rem, calc(100vw - 1rem));");
    expect(css).toContain("align-items: flex-start;");
    expect(css).toContain("align-self: flex-start;");
    expect(css).toContain("flex: 0 0 auto;");
    expect(css).toContain(".x11-dialog__canvas--scaled");
    expect(css).toContain("image-rendering: auto;");
    expect(css).toMatch(
      /\.x11-dialog--osk-open:not\(\.x11-dialog--maximized\):not\(\s*\.x11-dialog--fullscreen\s*\)\s*\.x11-dialog__body/,
    );
    expect(css).toContain("justify-content: flex-start;");
    expect(css).toContain("justify-content: safe center;");
    expect(css).toMatch(
      /\.x11-dialog--maximized\s*\{[\s\S]*height:\s*100%;[\s\S]*width:\s*100%;/,
    );
    expect(css).toContain("env(safe-area-inset-top, 0px)");
  });

  it("re-syncs maximized kiosk window size on visualViewport resize (Stage Manager) without window.resize", async () => {
    const el = document.createElement("shadow-claw-x11-window") as any;
    document.body.appendChild(el);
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

    const origVvDescriptor = Object.getOwnPropertyDescriptor(
      window,
      "visualViewport",
    );
    const vvListeners = new Map<string, Set<() => void>>();
    const mockVv = {
      width: 1024,
      height: 768,
      offsetTop: 0,
      addEventListener: (type: string, fn: () => void) => {
        let set = vvListeners.get(type);
        if (!set) {
          set = new Set();
          vvListeners.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener: (type: string, fn: () => void) => {
        vvListeners.get(type)?.delete(fn);
      },
      dispatchEvent: (ev: Event) => {
        for (const fn of vvListeners.get(ev.type) ?? []) fn();
        return true;
      },
    };
    Object.defineProperty(window, "visualViewport", {
      configurable: true,
      value: mockVv,
    });

    try {
      const server = createFakeServer();
      el.setKioskConfig({ enabled: true, frameless: true });
      el.attachServer(server);
      await new Promise((r) => setTimeout(r, 50));

      const dialog = el.shadowRoot?.querySelector(
        'dialog[data-x11-window-id="101"]',
      ) as HTMLElement;
      const body = dialog.querySelector(".x11-dialog__body") as HTMLElement;

      let bodyW = 1024;
      let bodyH = 768;
      body.getBoundingClientRect = () =>
        ({
          left: 0,
          top: 0,
          width: bodyW,
          height: bodyH,
          right: bodyW,
          bottom: bodyH,
        }) as DOMRect;

      // Shrink visualViewport to simulate iPadOS Stage Manager resize without firing window.resize
      bodyW = 700;
      bodyH = 520;
      mockVv.width = 700;
      mockVv.height = 520;
      mockVv.dispatchEvent(new Event("resize"));
      await new Promise((r) => setTimeout(r, 40));

      expect(server.win.width).toBe(700);
      expect(server.win.height).toBe(520);
    } finally {
      if (origVvDescriptor) {
        Object.defineProperty(window, "visualViewport", origVvDescriptor);
      } else {
        delete (window as any).visualViewport;
      }
      HTMLCanvasElement.prototype.getContext = origGetContext;
      el.remove();
    }
  });

  it("scales oversized maximized X11 canvas uniformly while preserving aspect ratio, maps pointer coords, and clears scale on grow or restore", async () => {
    const el = document.createElement("shadow-claw-x11-window") as any;
    document.body.appendChild(el);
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
      server.win.width = 1200;
      server.win.height = 600;
      server.win.raster = {
        width: 1200,
        height: 600,
        data: new Uint32Array(1200 * 600).fill(0xffffff),
      };

      el.setKioskConfig({
        enabled: true,
        titlebar: {
          mode: "hidden",
          buttons: { maximize: true, fullscreen: true },
        },
      });
      el.attachServer(server);
      await new Promise((r) => setTimeout(r, 50));

      const dialog = el.shadowRoot?.querySelector(
        'dialog[data-x11-window-id="101"]',
      ) as HTMLElement;
      const body = dialog.querySelector(".x11-dialog__body") as HTMLElement;
      const canvas = dialog.querySelector(
        ".x11-dialog__canvas",
      ) as HTMLCanvasElement;
      const maxBtn = dialog.querySelector(
        '[data-action="kiosk-maximize"]',
      ) as HTMLButtonElement;

      let bodyW = 600;
      let bodyH = 400;
      body.getBoundingClientRect = () =>
        ({
          left: 0,
          top: 0,
          width: bodyW,
          height: bodyH,
          right: bodyW,
          bottom: bodyH,
        }) as DOMRect;

      // App updates/refuses resize and stays at 1200x600 while body is 600x400
      server.win.width = 1200;
      server.win.height = 600;
      server.win.x = 0;
      server.win.y = 0;
      server.emitEvent("damage", { x: 0, y: 0, width: 1200, height: 600 });
      await new Promise((r) => setTimeout(r, 30));

      expect(canvas.width).toBe(1200);
      expect(canvas.height).toBe(600);
      expect(canvas.style.width).toBe("600px");
      expect(canvas.style.height).toBe("300px");
      expect(canvas.classList.contains("x11-dialog__canvas--scaled")).toBe(
        true,
      );

      // Pointer coordinates map proportionally from scaled CSS rect (600x300) into X11 buffer (1200x600)
      canvas.getBoundingClientRect = () =>
        ({
          left: 0,
          top: 0,
          width: 600,
          height: 300,
          right: 600,
          bottom: 300,
        }) as DOMRect;
      (server.injectPointerMove as jest.Mock).mockClear();
      canvas.dispatchEvent(
        new MouseEvent("pointerdown", {
          bubbles: true,
          cancelable: true,
          clientX: 150,
          clientY: 75,
        }),
      );
      expect(server.injectPointerMove).toHaveBeenCalledWith(300, 150);

      // Grow body back to >= 1200x600 -> inline scale and --scaled class cleared
      bodyW = 1280;
      bodyH = 800;
      window.dispatchEvent(new Event("resize"));
      await new Promise((r) => setTimeout(r, 20));
      expect(canvas.style.width).toBe("");
      expect(canvas.style.height).toBe("");
      expect(canvas.classList.contains("x11-dialog__canvas--scaled")).toBe(
        false,
      );

      // Re-shrink to force scaling, then restore to normal mode -> inline scale cleared
      bodyW = 600;
      bodyH = 400;
      window.dispatchEvent(new Event("resize"));
      server.win.width = 1200;
      server.win.height = 600;
      server.emitEvent("damage", { x: 0, y: 0, width: 1200, height: 600 });
      await new Promise((r) => setTimeout(r, 30));
      expect(canvas.classList.contains("x11-dialog__canvas--scaled")).toBe(
        true,
      );

      maxBtn.click();
      expect(dialog.classList.contains("x11-dialog--maximized")).toBe(false);
      expect(canvas.style.width).toBe("");
      expect(canvas.style.height).toBe("");
      expect(canvas.classList.contains("x11-dialog__canvas--scaled")).toBe(
        false,
      );
    } finally {
      HTMLCanvasElement.prototype.getContext = origGetContext;
      el.remove();
    }
  });

  it("dismisses native iPadOS/mobile OSK state on hide-keyboard close without breaking desktop 400ms built-in OSK fallback", async () => {
    const el = document.createElement("shadow-claw-x11-window") as any;
    document.body.appendChild(el);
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

    const origVvDescriptor = Object.getOwnPropertyDescriptor(
      window,
      "visualViewport",
    );
    const origInnerHeight = window.innerHeight;
    const vvListeners = new Map<string, Set<() => void>>();
    const mockVv = {
      width: 1024,
      height: origInnerHeight,
      offsetTop: 0,
      addEventListener: (type: string, fn: () => void) => {
        let set = vvListeners.get(type);
        if (!set) {
          set = new Set();
          vvListeners.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener: (type: string, fn: () => void) => {
        vvListeners.get(type)?.delete(fn);
      },
      dispatchEvent: (ev: Event) => {
        for (const fn of vvListeners.get(ev.type) ?? []) fn();
        return true;
      },
    };
    Object.defineProperty(window, "visualViewport", {
      configurable: true,
      value: mockVv,
    });

    try {
      const server = createFakeServer();
      el.setKeyboardConfig({
        virtualKeyboard: "auto",
        showToolbar: "always",
        showToggleButton: "always",
      });
      el.attachServer(server);
      await new Promise((r) => setTimeout(r, 25));

      const dialog = el.shadowRoot?.querySelector(
        'dialog[data-x11-window-id="101"]',
      ) as HTMLElement;
      const kbdBtn = dialog.querySelector(
        '[data-action="toggle-keyboard"]',
      ) as HTMLButtonElement;
      const proxy = dialog.querySelector(
        ".x11-ime-proxy",
      ) as HTMLTextAreaElement;
      const osk = dialog.querySelector(".x11-osk") as HTMLElement;

      // 1. Mobile/iPadOS path: arm keyboard, native keyboard opens (visualViewport shrinks by 300px)
      kbdBtn.click();
      expect(dialog.classList.contains("x11-dialog--osk-open")).toBe(true);
      expect(kbdBtn.getAttribute("aria-checked")).toBe("true");

      mockVv.height = Math.max(100, origInnerHeight - 300);
      mockVv.dispatchEvent(new Event("resize"));
      expect(el.style.getPropertyValue("--x11-keyboard-inset")).toBe("300px");

      // Native hide-keyboard closes viewport and blurs proxy -> osk-open + inset cleared
      mockVv.height = origInnerHeight;
      mockVv.dispatchEvent(new Event("resize"));
      proxy.dispatchEvent(new Event("blur"));
      expect(el.style.getPropertyValue("--x11-keyboard-inset")).toBe("");
      expect(dialog.classList.contains("x11-dialog--osk-open")).toBe(false);
      expect(kbdBtn.getAttribute("aria-checked")).toBe("false");

      // 2. Desktop path: re-arm without native keyboard shrink -> 400ms built-in OSK still opens
      jest.useFakeTimers();
      try {
        kbdBtn.click();
        expect(dialog.classList.contains("x11-dialog--osk-open")).toBe(true);
        proxy.dispatchEvent(new Event("blur"));
        jest.advanceTimersByTime(420);
        expect(osk.hidden).toBe(false);
        expect(dialog.classList.contains("x11-dialog--osk-open")).toBe(true);
      } finally {
        jest.useRealTimers();
      }
    } finally {
      if (origVvDescriptor) {
        Object.defineProperty(window, "visualViewport", origVvDescriptor);
      } else {
        delete (window as any).visualViewport;
      }
      HTMLCanvasElement.prototype.getContext = origGetContext;
      el.remove();
    }
  });

  it("renders default frameless notch handle + labeled popover with drag-to-snap, pull-inward, canvas tap dismissal, and floating mode", async () => {
    sessionStorage.clear();
    const el = document.createElement("shadow-claw-x11-window") as any;
    document.body.appendChild(el);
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
      el.attachServer(server as any);
      server.emitEvent("MapWindow", { id: 101 });
      await new Promise((r) => setTimeout(r, 20));

      const dialog = el.shadowRoot?.querySelector(
        'dialog[data-x11-window-id="101"]',
      ) as HTMLElement;
      const stage = dialog.querySelector(".x11-dialog__stage") as HTMLElement;
      const body = dialog.querySelector(".x11-dialog__body") as HTMLElement;
      expect(stage).toBeTruthy();
      Object.defineProperty(stage, "getBoundingClientRect", {
        configurable: true,
        value: () => ({
          left: 0,
          top: 0,
          right: 1000,
          bottom: 800,
          width: 1000,
          height: 800,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        }),
      });
      const canvas = dialog.querySelector(
        ".x11-dialog__canvas",
      ) as HTMLCanvasElement;
      const handleBtn = dialog.querySelector(
        ".x11-kiosk-handle",
      ) as HTMLButtonElement;
      const popover = dialog.querySelector(".x11-kiosk-pill") as HTMLElement;
      expect(handleBtn.parentElement).toBe(stage);
      expect(popover.parentElement).toBe(stage);
      expect(body.contains(handleBtn)).toBe(false);
      expect(body.contains(popover)).toBe(false);
      const statusEl = el.shadowRoot?.querySelector(
        '[data-role="a11y-status"]',
      ) as HTMLElement;
      const pillMaxBtn = popover.querySelector(
        '[data-action="kiosk-maximize"]',
      ) as HTMLButtonElement;
      const pillExitBtn = popover.querySelector(
        '[data-action="kiosk-exit"]',
      ) as HTMLButtonElement;
      const pillKbdBtn = popover.querySelector(
        '[data-action="kiosk-keyboard"]',
      ) as HTMLButtonElement;

      jest.useFakeTimers();
      try {
        el.setKioskConfig({
          enabled: true,
          titlebar: {
            mode: "hidden",
            autoHide: false,
            autoHideDelayMs: 3000,
            revealOn: "click",
            revealOnEdge: false,
            buttons: {
              audio: false,
              minimize: false,
              maximize: false,
              fullscreen: true,
              close: false,
              exit: true,
              keyboard: true,
            },
          },
        });

        expect(handleBtn.hidden).toBe(false);
        expect(handleBtn.getAttribute("aria-expanded")).toBe("false");
        expect(handleBtn.getAttribute("aria-controls")).toBe(popover.id);
        expect(handleBtn.dataset.handleStyle).toBe("notch");
        expect(handleBtn.dataset.edge).toBe("top");
        expect(popover.hidden).toBe(false);
        expect(popover.dataset.open).toBe("false");
        expect(popover.hasAttribute("inert")).toBe(true);
        expect(pillMaxBtn.dataset.icon).toBe("restore");
        expect(pillExitBtn.dataset.icon).toBe("kiosk-exit");
        expect(
          pillKbdBtn.querySelector(".x11-kiosk-pill__label")?.textContent,
        ).toBe("Keyboard");
        expect(
          pillExitBtn.querySelector(".x11-kiosk-pill__label")?.textContent,
        ).toBe("Open ShadowClaw");

        // Click opens labeled popover and keeps it open past 3s
        handleBtn.click();
        expect(handleBtn.getAttribute("aria-expanded")).toBe("true");
        expect(popover.dataset.open).toBe("true");
        expect(popover.hasAttribute("inert")).toBe(false);
        jest.advanceTimersByTime(5000);
        expect(popover.dataset.open).toBe("true");

        // Tapping canvas while popover is open dismisses popover WITHOUT forwarding click to X11
        (server.injectButton as jest.Mock).mockClear();
        canvas.dispatchEvent(
          new MouseEvent("pointerdown", {
            clientX: 200,
            clientY: 200,
            button: 0,
            bubbles: true,
            cancelable: true,
          }) as any,
        );
        expect(popover.dataset.open).toBe("false");
        expect(server.injectButton).not.toHaveBeenCalled();

        // Pull-inward swipe from top edge opens popover cleanly
        handleBtn.dispatchEvent(
          new MouseEvent("pointerdown", {
            clientX: 500,
            clientY: 10,
            button: 0,
          }) as any,
        );
        handleBtn.dispatchEvent(
          new MouseEvent("pointermove", { clientX: 500, clientY: 38 }) as any,
        );
        handleBtn.dispatchEvent(
          new MouseEvent("pointerup", { clientX: 500, clientY: 38 }) as any,
        );
        expect(popover.dataset.open).toBe("true");

        // Escape closes popover and restores focus to handle
        popover.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
        );
        expect(popover.dataset.open).toBe("false");
        expect(el.shadowRoot?.activeElement).toBe(handleBtn);

        // Dragging handle across to bottom edge snaps and announces
        handleBtn.dispatchEvent(
          new MouseEvent("pointerdown", {
            clientX: 500,
            clientY: 10,
            button: 0,
          }) as any,
        );
        handleBtn.dispatchEvent(
          new MouseEvent("pointermove", { clientX: 400, clientY: 790 }) as any,
        );
        handleBtn.dispatchEvent(
          new MouseEvent("pointerup", { clientX: 400, clientY: 790 }) as any,
        );
        expect(handleBtn.dataset.edge).toBe("bottom");
        expect(statusEl.textContent).toBe(
          "Window controls moved to bottom edge",
        );

        // Alt+ArrowLeft moves handle to left edge
        handleBtn.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "ArrowLeft",
            altKey: true,
            bubbles: true,
          }),
        );
        expect(handleBtn.dataset.edge).toBe("left");

        // Switch to floating style with buttons: [] hides handle & popover
        el.setKioskConfig({
          enabled: true,
          titlebar: {
            mode: "hidden",
            autoHide: false,
            autoHideDelayMs: 3000,
            revealOn: "click",
            revealOnEdge: false,
            handle: "floating",
            handleEdge: "right",
            buttons: {
              audio: false,
              minimize: false,
              maximize: false,
              fullscreen: false,
              close: false,
              exit: false,
            },
          },
        });
        expect(handleBtn.hidden).toBe(true);
        expect(popover.hidden).toBe(true);
      } finally {
        jest.useRealTimers();
      }
    } finally {
      sessionStorage.clear();
      HTMLCanvasElement.prototype.getContext = origGetContext;
      el.remove();
    }
  });

  it("isolates kiosk handle in a non-scrolling stage and keeps ::after hit targets inward-only per edge", async () => {
    const css = await readFile(
      path.resolve(
        process.cwd(),
        "src/components/shadow-claw-x11-window/shadow-claw-x11-window.css",
      ),
      "utf8",
    );

    expect(css).toMatch(
      /\.x11-dialog__stage\s*\{[^}]*overflow:\s*hidden;[^}]*overflow:\s*clip;[^}]*position:\s*relative;/,
    );
    expect(css).toMatch(
      /\.x11-dialog--minimized\s+\.x11-dialog__stage[\s\S]*?display:\s*none;/,
    );
    expect(css).toMatch(
      /\.x11-kiosk-handle\[data-handle-style\]\[data-edge="top"\]::after\s*\{[^}]*inset:\s*0\s+-0\.5rem\s+-1\.5rem\s+-0\.5rem;/,
    );
    expect(css).toMatch(
      /\.x11-kiosk-handle\[data-handle-style\]\[data-edge="bottom"\]::after\s*\{[^}]*inset:\s*-1\.5rem\s+-0\.5rem\s+0\s+-0\.5rem;/,
    );
    expect(css).toMatch(
      /\.x11-kiosk-handle\[data-handle-style\]\[data-edge="left"\]::after\s*\{[^}]*inset:\s*-0\.5rem\s+-1\.5rem\s+-0\.5rem\s+0;/,
    );
    expect(css).toMatch(
      /\.x11-kiosk-handle\[data-handle-style\]\[data-edge="right"\]::after\s*\{[^}]*inset:\s*-0\.5rem\s+0\s+-0\.5rem\s+-1\.5rem;/,
    );
    expect(css).toMatch(
      /\.x11-kiosk-handle\[data-handle-style="floating"\]\[data-edge\]::after\s*\{[^}]*inset:\s*0;/,
    );
  });

  it("applies resolved X11 window cursor to canvas.style.cursor", async () => {
    const el = document.createElement("shadow-claw-x11-window") as any;
    document.body.appendChild(el);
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
      const server = createFakeServer() as any;
      server.resources = new Map([
        [101, server.win],
        [0x200010, { type: "cursor", id: 0x200010, sourceChar: 152 }],
      ]);
      server.win.cursor = 0x200010;
      server.pointerWindow = () => server.win;

      el.attachServer(server);
      server.emitEvent("MapWindow", { id: 101 });
      await new Promise((r) => setTimeout(r, 20));

      const canvas = el.shadowRoot?.querySelector(
        'dialog[data-x11-window-id="101"] .x11-dialog__canvas',
      ) as HTMLCanvasElement;
      canvas.dispatchEvent(
        new MouseEvent("pointermove", { clientX: 50, clientY: 50 }) as any,
      );
      expect(canvas.style.cursor).toBe("text");
    } finally {
      HTMLCanvasElement.prototype.getContext = origGetContext;
      el.remove();
    }
  });

  it("focuses kiosk canvas programmatically without showing a focus-visible ring, while restoring focus-visible eligibility on blur", async () => {
    const el = document.createElement("shadow-claw-x11-window") as any;
    document.body.appendChild(el);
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
      el.setKioskConfig({
        enabled: true,
        titlebar: {
          mode: "hidden",
          autoHide: false,
          autoHideDelayMs: 3000,
          revealOn: "click",
          revealOnEdge: false,
          buttons: {
            audio: false,
            minimize: false,
            maximize: false,
            fullscreen: true,
            close: false,
            exit: true,
            keyboard: true,
          },
        },
      });
      el.attachServer(server as any);
      server.emitEvent("MapWindow", { id: 101 });
      await new Promise((r) => setTimeout(r, 20));

      const canvas = el.shadowRoot?.querySelector(
        'dialog[data-x11-window-id="101"] .x11-dialog__canvas',
      ) as HTMLCanvasElement;
      const focusSpy = jest.spyOn(canvas, "focus");

      el.focusKioskWindow();
      expect(focusSpy).toHaveBeenCalledWith({ preventScroll: true });
      expect(
        canvas.classList.contains("x11-dialog__canvas--pointer-focused"),
      ).toBe(true);

      canvas.dispatchEvent(new FocusEvent("blur"));
      expect(
        canvas.classList.contains("x11-dialog__canvas--pointer-focused"),
      ).toBe(false);
    } finally {
      HTMLCanvasElement.prototype.getContext = origGetContext;
      el.remove();
    }
  });

  it("requests opaque 2d contexts ({ alpha: false }) for windows and popups, supports screenshot parity, and coalesces pointermove bursts with pre-click flush", async () => {
    const el = document.createElement("shadow-claw-x11-window") as any;
    document.body.appendChild(el);

    const fakeCtx = {
      createImageData: (w: number, h: number) => ({
        width: w,
        height: h,
        data: new Uint8ClampedArray(w * h * 4),
      }),
      putImageData: jest.fn(),
    };
    const origGetContext = HTMLCanvasElement.prototype.getContext;
    const getContextSpy = jest.fn(() => fakeCtx as any);
    HTMLCanvasElement.prototype.getContext = getContextSpy;

    const origRAF = globalThis.requestAnimationFrame;
    const origCAF = globalThis.cancelAnimationFrame;
    const rafQueue: Array<{ id: number; cb: FrameRequestCallback }> = [];
    let nextRafId = 1;
    globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      const id = nextRafId++;
      rafQueue.push({ id, cb });
      return id;
    }) as any;
    globalThis.cancelAnimationFrame = ((id: number) => {
      const idx = rafQueue.findIndex((item) => item.id === id);
      if (idx !== -1) rafQueue.splice(idx, 1);
    }) as any;
    const flushAllRaf = () => {
      const pending = rafQueue.splice(0);
      for (const item of pending) {
        item.cb(16);
      }
    };

    try {
      const server = createFakeServer();
      const popup = {
        id: 202,
        x: 50,
        y: 60,
        width: 120,
        height: 80,
        mapped: true,
        overrideRedirect: true,
        raster: {
          width: 120,
          height: 80,
          data: new Uint32Array(120 * 80).fill(0x223344),
        },
        children: [],
        properties: new Map(),
        owner: { sendEvent: jest.fn(), destroy: jest.fn() },
      };
      server.root.children!.push(popup);

      el.attachServer(server as any);
      flushAllRaf();

      // Both normal window and popup canvas requested { alpha: false }
      const calls = getContextSpy.mock.calls as unknown as Array<
        [string, ...unknown[]]
      >;
      expect(calls.length).toBeGreaterThanOrEqual(2);
      for (const call of calls) {
        expect(call).toEqual(["2d", { alpha: false }]);
      }

      const canvas = el.shadowRoot?.querySelector(
        'dialog[data-x11-window-id="101"] .x11-dialog__canvas',
      ) as HTMLCanvasElement;
      const origToDataURL = canvas.toDataURL;
      canvas.toDataURL = jest.fn(() => "data:image/png;base64,iVBORw0KGgo=");
      try {
        const shot = el.captureWindowScreenshot({ windowId: 101 });
        expect(shot.mediaType).toBe("image/png");
        expect(shot.data).toBe("iVBORw0KGgo=");
      } finally {
        canvas.toDataURL = origToDataURL;
      }

      canvas.getBoundingClientRect = () =>
        ({
          left: 0,
          top: 0,
          width: 150,
          height: 100,
          right: 150,
          bottom: 100,
        }) as DOMRect;

      const makeMove = (x: number, y: number) => {
        const Ctor =
          typeof PointerEvent === "function" ? PointerEvent : MouseEvent;
        const ev = new Ctor("pointermove", {
          bubbles: true,
          cancelable: true,
          clientX: x,
          clientY: y,
        }) as any;
        Object.defineProperty(ev, "pointerId", { value: 1 });
        Object.defineProperty(ev, "isPrimary", { value: true });
        return ev;
      };

      (server.injectPointerMove as jest.Mock).mockClear();
      // Burst of 5 pointermoves in the same frame: 1st fires immediately (leading),
      // 2..5 coalesce into 1 trailing dispatch with the 5th coordinate
      canvas.dispatchEvent(makeMove(10, 10));
      canvas.dispatchEvent(makeMove(20, 20));
      canvas.dispatchEvent(makeMove(30, 30));
      canvas.dispatchEvent(makeMove(40, 40));
      canvas.dispatchEvent(makeMove(50, 50));

      expect(server.injectPointerMove).toHaveBeenCalledTimes(1);
      expect(server.injectPointerMove).toHaveBeenLastCalledWith(
        server.win.x + 10,
        server.win.y + 10,
      );

      flushAllRaf();
      expect(server.injectPointerMove).toHaveBeenCalledTimes(2);
      expect(server.injectPointerMove).toHaveBeenLastCalledWith(
        server.win.x + 50,
        server.win.y + 50,
      );

      // Allow trailing-move cooldown frame to finish before starting a new burst
      flushAllRaf();

      // Flush pending trailing pointermove synchronously before pointerdown
      (server.injectPointerMove as jest.Mock).mockClear();
      canvas.dispatchEvent(makeMove(11, 12)); // leading
      canvas.dispatchEvent(makeMove(77, 88)); // queued trailing
      expect(server.injectPointerMove).toHaveBeenCalledTimes(1);

      const Ctor =
        typeof PointerEvent === "function" ? PointerEvent : MouseEvent;
      const down = new Ctor("pointerdown", {
        bubbles: true,
        cancelable: true,
        clientX: 77,
        clientY: 88,
        button: 0,
      }) as any;
      Object.defineProperty(down, "pointerId", { value: 1 });
      Object.defineProperty(down, "isPrimary", { value: 1 === 1 });
      canvas.dispatchEvent(down);
      expect((server.injectPointerMove as jest.Mock).mock.calls.at(-1)).toEqual(
        [server.win.x + 77, server.win.y + 88],
      );
    } finally {
      globalThis.requestAnimationFrame = origRAF;
      globalThis.cancelAnimationFrame = origCAF;
      HTMLCanvasElement.prototype.getContext = origGetContext;
      el.remove();
    }
  });

  it("hides USB button in X11 titlebar and kiosk pill when WebUSB is unsupported and shows it when supported and connected", async () => {
    const { getSharedVmUsbHost, resetSharedVmUsbHostForTests } =
      await import("../../utils/vm-usb-host.js");
    const origUsbDesc = Object.getOwnPropertyDescriptor(navigator, "usb");
    const origSecureDesc = Object.getOwnPropertyDescriptor(
      globalThis,
      "isSecureContext",
    );
    const origGetContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = (() => ({
      imageSmoothingEnabled: false,
      clearRect: jest.fn(),
      fillRect: jest.fn(),
      createImageData: jest.fn((w: number, h: number) => ({
        width: w,
        height: h,
        data: new Uint8ClampedArray(w * h * 4),
      })),
      putImageData: jest.fn(),
    })) as any;

    const el = document.createElement("shadow-claw-x11-window") as InstanceType<
      typeof ShadowClawX11Window
    >;
    document.body.appendChild(el);
    const server = createFakeServer();
    (el as any).server = server;
    el.setKioskConfig({
      enabled: true,
      frameless: true,
      allowFullscreen: true,
      allowExit: true,
      titlebar: {
        mode: "hidden",
        autoHide: false,
        autoHideDelayMs: 1500,
        revealOn: "click",
        revealOnEdge: false,
        handle: "pill",
        handleEdge: "top",
        buttons: {
          audio: true,
          minimize: true,
          maximize: true,
          fullscreen: true,
          close: true,
          exit: true,
        },
      },
    });

    try {
      Object.defineProperty(navigator, "usb", {
        configurable: true,
        value: undefined,
      });

      (el as any).handleWindowOpen({
        id: 777,
        title: "Test USB Window",
        x: 0,
        y: 0,
        width: 400,
        height: 300,
        overrideRedirect: false,
        isPopup: false,
      });
      const entry = (el as any).dialogs.get(777);
      expect(entry).toBeDefined();
      (el as any).applyKioskStateToEntry(entry, true);

      expect(entry.usbBtn?.hidden).toBe(true);
      expect(entry.pillUsbBtn?.hidden).toBe(true);
      expect(el.toggleUsbPopover()).toBe(false);

      // Enable mocked WebUSB and connect kwusb MessagePort
      Object.defineProperty(globalThis, "isSecureContext", {
        configurable: true,
        value: true,
      });
      Object.defineProperty(navigator, "usb", {
        configurable: true,
        value: {
          requestDevice: jest.fn(),
          getDevices: jest.fn(async () => []),
          addEventListener: jest.fn(),
          removeEventListener: jest.fn(),
        },
      });
      const host = getSharedVmUsbHost();
      host.attachMessagePort(
        {
          onmessage: null,
          postMessage: jest.fn(),
          start: jest.fn(),
          close: jest.fn(),
        } as any,
        { connectionId: "c1", engine: "unkernel", ports: 4 },
      );
      await new Promise((r) => setTimeout(r, 0));
      (el as any).applyKioskStateToEntry(entry, true);

      expect(entry.usbBtn?.hidden).toBe(false);
      expect(entry.pillUsbBtn?.hidden).toBe(false);
      expect(el.toggleUsbPopover()).toBe(true);
      expect(el.toggleUsbPopover()).toBe(false);
    } finally {
      resetSharedVmUsbHostForTests(null);
      if (origUsbDesc) {
        Object.defineProperty(navigator, "usb", origUsbDesc);
      } else {
        delete (navigator as any).usb;
      }
      if (origSecureDesc) {
        Object.defineProperty(globalThis, "isSecureContext", origSecureDesc);
      } else {
        delete (globalThis as any).isSecureContext;
      }
      HTMLCanvasElement.prototype.getContext = origGetContext;
      el.remove();
    }
  });

  it("hides Bluetooth button in X11 titlebar and kiosk pill when Web Bluetooth is unsupported and shows it when supported and connected", async () => {
    const { getSharedVmBluetoothHost, resetSharedVmBluetoothHostForTests } =
      await import("../../utils/vm-bluetooth-host.js");
    const origBtDesc = Object.getOwnPropertyDescriptor(navigator, "bluetooth");
    const origSecureDesc = Object.getOwnPropertyDescriptor(
      globalThis,
      "isSecureContext",
    );
    const origGetContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = (() => ({
      imageSmoothingEnabled: false,
      clearRect: jest.fn(),
      fillRect: jest.fn(),
      createImageData: jest.fn((w: number, h: number) => ({
        width: w,
        height: h,
        data: new Uint8ClampedArray(w * h * 4),
      })),
      putImageData: jest.fn(),
    })) as any;

    const el = document.createElement("shadow-claw-x11-window") as InstanceType<
      typeof ShadowClawX11Window
    >;
    document.body.appendChild(el);
    (el as any).server = createFakeServer();
    el.setKioskConfig({
      enabled: true,
      frameless: true,
      allowFullscreen: true,
      allowExit: true,
      titlebar: {
        mode: "hidden",
        autoHide: false,
        autoHideDelayMs: 1500,
        revealOn: "click",
        revealOnEdge: false,
        handle: "pill",
        handleEdge: "top",
        buttons: {
          audio: true,
          minimize: true,
          maximize: true,
          fullscreen: true,
          close: true,
          exit: true,
        },
      },
    });

    try {
      Object.defineProperty(navigator, "bluetooth", {
        configurable: true,
        value: undefined,
      });

      (el as any).handleWindowOpen({
        id: 888,
        title: "Test BT Window",
        x: 0,
        y: 0,
        width: 400,
        height: 300,
        overrideRedirect: false,
        isPopup: false,
      });
      const entry = (el as any).dialogs.get(888);
      expect(entry).toBeDefined();
      (el as any).applyKioskStateToEntry(entry, true);

      expect(entry.bluetoothBtn?.hidden).toBe(true);
      expect(entry.pillBluetoothBtn?.hidden).toBe(true);
      expect(el.toggleBluetoothPopover()).toBe(false);

      Object.defineProperty(globalThis, "isSecureContext", {
        configurable: true,
        value: true,
      });
      Object.defineProperty(navigator, "bluetooth", {
        configurable: true,
        value: {
          requestDevice: jest.fn(),
          addEventListener: jest.fn(),
          removeEventListener: jest.fn(),
        },
      });
      const host = getSharedVmBluetoothHost();
      host.attachMessagePort(
        {
          onmessage: null,
          postMessage: jest.fn(),
          start: jest.fn(),
          close: jest.fn(),
        } as any,
        {
          connectionId: "bt1",
          engine: "unkernel",
          address: "AA:BB:CC:DD:EE:01",
        },
      );
      await new Promise((r) => setTimeout(r, 0));
      (el as any).applyKioskStateToEntry(entry, true);

      expect(entry.bluetoothBtn?.hidden).toBe(false);
      expect(entry.pillBluetoothBtn?.hidden).toBe(false);
      expect(el.toggleBluetoothPopover()).toBe(true);
      expect(el.toggleBluetoothPopover()).toBe(false);
    } finally {
      resetSharedVmBluetoothHostForTests(null);
      if (origBtDesc) {
        Object.defineProperty(navigator, "bluetooth", origBtDesc);
      } else {
        delete (navigator as any).bluetooth;
      }
      if (origSecureDesc) {
        Object.defineProperty(globalThis, "isSecureContext", origSecureDesc);
      } else {
        delete (globalThis as any).isSecureContext;
      }
      HTMLCanvasElement.prototype.getContext = origGetContext;
      el.remove();
    }
  });

  it("hides Serial button in X11 titlebar and kiosk pill when Web Serial is unsupported and shows it when supported and connected", async () => {
    const { getSharedVmSerialHost, resetSharedVmSerialHostForTests } =
      await import("../../utils/vm-serial-host.js");
    const origSerialDesc = Object.getOwnPropertyDescriptor(navigator, "serial");
    const origSecureDesc = Object.getOwnPropertyDescriptor(
      globalThis,
      "isSecureContext",
    );
    const origGetContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = (() => ({
      imageSmoothingEnabled: false,
      clearRect: jest.fn(),
      fillRect: jest.fn(),
      createImageData: jest.fn((w: number, h: number) => ({
        width: w,
        height: h,
        data: new Uint8ClampedArray(w * h * 4),
      })),
      putImageData: jest.fn(),
    })) as any;

    const el = document.createElement("shadow-claw-x11-window") as InstanceType<
      typeof ShadowClawX11Window
    >;
    document.body.appendChild(el);
    (el as any).server = createFakeServer();
    el.setKioskConfig({
      enabled: true,
      frameless: true,
      allowFullscreen: true,
      allowExit: true,
      titlebar: {
        mode: "hidden",
        autoHide: false,
        autoHideDelayMs: 1500,
        revealOn: "click",
        revealOnEdge: false,
        handle: "pill",
        handleEdge: "top",
        buttons: {
          audio: true,
          minimize: true,
          maximize: true,
          fullscreen: true,
          close: true,
          exit: true,
        },
      },
    });

    try {
      Object.defineProperty(navigator, "serial", {
        configurable: true,
        value: undefined,
      });

      (el as any).handleWindowOpen({
        id: 999,
        title: "Test Serial Window",
        x: 0,
        y: 0,
        width: 400,
        height: 300,
        overrideRedirect: false,
        isPopup: false,
      });
      const entry = (el as any).dialogs.get(999);
      expect(entry).toBeDefined();
      (el as any).applyKioskStateToEntry(entry, true);

      expect(entry.serialBtn?.hidden).toBe(true);
      expect(entry.pillSerialBtn?.hidden).toBe(true);
      expect(el.toggleSerialPopover()).toBe(false);

      Object.defineProperty(globalThis, "isSecureContext", {
        configurable: true,
        value: true,
      });
      Object.defineProperty(navigator, "serial", {
        configurable: true,
        value: {
          requestPort: jest.fn(),
          addEventListener: jest.fn(),
          removeEventListener: jest.fn(),
        },
      });
      const host = getSharedVmSerialHost();
      host.attachMessagePort(
        {
          onmessage: null,
          postMessage: jest.fn(),
          start: jest.fn(),
          close: jest.fn(),
        } as any,
        { connectionId: "s1", engine: "unkernel", ports: 4 },
      );
      await new Promise((r) => setTimeout(r, 0));
      (el as any).applyKioskStateToEntry(entry, true);

      expect(entry.serialBtn?.hidden).toBe(false);
      expect(entry.pillSerialBtn?.hidden).toBe(false);
      expect(el.toggleSerialPopover()).toBe(true);
      expect(el.toggleSerialPopover()).toBe(false);
    } finally {
      resetSharedVmSerialHostForTests(null);
      if (origSerialDesc) {
        Object.defineProperty(navigator, "serial", origSerialDesc);
      } else {
        delete (navigator as any).serial;
      }
      if (origSecureDesc) {
        Object.defineProperty(globalThis, "isSecureContext", origSecureDesc);
      } else {
        delete (globalThis as any).isSecureContext;
      }
      HTMLCanvasElement.prototype.getContext = origGetContext;
      el.remove();
    }
  });

  it("places secondary actions inside the more_vert overflow menu popover while keeping primary window controls in the titlebar", async () => {
    const el = document.createElement("shadow-claw-x11-window") as any;
    document.body.appendChild(el);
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
      el.attachServer(server as any);
      server.emitEvent("MapWindow", { id: 101 });
      await new Promise((r) => setTimeout(r, 20));

      const dialog = el.shadowRoot?.querySelector(
        'dialog[data-x11-window-id="101"]',
      ) as HTMLElement;
      const controls = dialog.querySelector(
        ".x11-dialog__controls",
      ) as HTMLElement;
      const directButtons = Array.from(controls.children).filter(
        (node): node is HTMLButtonElement => node.tagName === "BUTTON",
      );
      expect(directButtons.map((b) => b.dataset.action)).toEqual([
        "more-actions",
        "toggle-audio",
        "minimize",
        "maximize",
        "fullscreen",
        "close",
        "kiosk-exit",
      ]);

      const moreBtn = controls.querySelector(
        '[data-action="more-actions"]',
      ) as HTMLButtonElement;
      const moreMenu = controls.querySelector(
        ".x11-dialog__more-menu",
      ) as HTMLElement;
      // Popover must immediately follow trigger so browsers add no implicit aria-details
      expect(moreBtn.nextElementSibling).toBe(moreMenu);
      expect(moreBtn.dataset.icon).toBe("more-vert");
      const morePath = moreBtn.querySelector("svg path")?.getAttribute("d");
      expect(morePath).toBe(
        "M12,20q-0.82,0-1.41-0.59T10,18t0.59-1.41T12,16t1.41,0.59Q14,17.18 14,18t-0.59,1.41T12,20Zm0-6q-0.82,0-1.41-0.59T10,12t0.59-1.41T12,10t1.41,0.59Q14,11.18 14,12t-0.59,1.41T12,14Zm0-6q-0.82,0-1.41-0.59T10,6t0.59-1.41T12,4t1.41,0.59Q14,5.18 14,6T13.41,7.41T12,8Z",
      );

      for (const action of [
        "open-apps",
        "import-file",
        "toggle-keyboard",
        "open-usb",
        "open-bluetooth",
        "open-serial",
      ]) {
        const item = moreMenu.querySelector(
          `[data-action="${action}"]`,
        ) as HTMLButtonElement | null;
        expect(item).not.toBeNull();
        expect(
          item?.parentElement?.classList.contains("x11-dialog__more-list"),
        ).toBe(true);
      }
      expect(
        moreMenu
          .querySelector('[data-action="toggle-keyboard"]')
          ?.getAttribute("role"),
      ).toBe("menuitemcheckbox");
    } finally {
      HTMLCanvasElement.prototype.getContext = origGetContext;
      el.remove();
    }
  });

  it("handles overflow menu actions, Space toggle on keyboard checkbox without closing, and Escape without exiting fullscreen", async () => {
    const el = document.createElement("shadow-claw-x11-window") as any;
    document.body.appendChild(el);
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
      el.setKeyboardConfig({
        virtualKeyboard: "builtin",
        showToggleButton: "always",
      });
      el.setLauncherHandler({
        list: async () => [],
        launch: async (id: string) => ({ ok: true, id, mode: "gui" }),
        icon: async () => null,
      });
      el.attachServer(server as any);
      server.emitEvent("MapWindow", { id: 101 });
      await new Promise((r) => setTimeout(r, 20));

      const dialog = el.shadowRoot?.querySelector(
        'dialog[data-x11-window-id="101"]',
      ) as HTMLElement;
      const entry = el.dialogs.get(101);
      const moreBtn = dialog.querySelector(
        '[data-action="more-actions"]',
      ) as HTMLButtonElement;
      const moreMenu = dialog.querySelector(
        ".x11-dialog__more-menu",
      ) as HTMLElement;
      const kbdBtn = moreMenu.querySelector(
        '[data-action="toggle-keyboard"]',
      ) as HTMLButtonElement;
      const appsBtn = moreMenu.querySelector(
        '[data-action="open-apps"]',
      ) as HTMLButtonElement;
      const fsBtn = dialog.querySelector(
        '[data-action="fullscreen"]',
      ) as HTMLButtonElement;

      // Open overflow menu
      moreBtn.click();
      expect(entry.moreMenuController.isOpen()).toBe(true);
      expect(moreBtn.getAttribute("aria-expanded")).toBe("true");

      // Pressing Space on Keyboard toggles aria-checked while keeping menu open
      kbdBtn.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: " ",
          bubbles: true,
          cancelable: true,
        }),
      );
      expect(kbdBtn.getAttribute("aria-checked")).toBe("true");
      expect(entry.moreMenuController.isOpen()).toBe(true);
      expect(moreBtn.dataset.hasActive).toBe("true");

      // Pressing Space again toggles off
      kbdBtn.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: " ",
          bubbles: true,
          cancelable: true,
        }),
      );
      expect(kbdBtn.getAttribute("aria-checked")).toBe("false");
      expect(entry.moreMenuController.isOpen()).toBe(true);

      // Clicking Applications closes menu and opens launcher
      appsBtn.click();
      expect(entry.moreMenuController.isOpen()).toBe(false);
      expect(el.isLauncherOpen()).toBe(true);

      // Escape inside menu while fullscreen closes menu & restores focus WITHOUT exiting fullscreen
      fsBtn.click();
      expect(entry.mode).toBe("fullscreen");
      moreBtn.click();
      expect(entry.moreMenuController.isOpen()).toBe(true);
      moreMenu.querySelector(".x11-dialog__more-list")!.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          cancelable: true,
        }),
      );
      expect(entry.moreMenuController.isOpen()).toBe(false);
      expect(entry.mode).toBe("fullscreen");
      expect(el.shadowRoot?.activeElement).toBe(moreBtn);
    } finally {
      HTMLCanvasElement.prototype.getContext = origGetContext;
      el.remove();
    }
  });

  it("hides more_vert button when all overflow actions are disabled and hides separator when hardware group is empty", async () => {
    const el = document.createElement("shadow-claw-x11-window") as any;
    document.body.appendChild(el);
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
      el.attachServer(server as any);
      server.emitEvent("MapWindow", { id: 101 });
      await new Promise((r) => setTimeout(r, 20));

      const dialog = el.shadowRoot?.querySelector(
        'dialog[data-x11-window-id="101"]',
      ) as HTMLElement;
      const moreBtn = dialog.querySelector(
        '[data-action="more-actions"]',
      ) as HTMLButtonElement;
      const sep = dialog.querySelector(".x11-dialog__more-sep") as HTMLElement;

      // By default no hardware passthrough is connected -> separator hidden, moreBtn visible
      expect(sep.hidden).toBe(true);
      expect(moreBtn.hidden).toBe(false);

      // Kiosk visible titlebar with all 6 overflow buttons disabled hides moreBtn
      el.setKioskConfig({
        enabled: true,
        titlebar: {
          mode: "visible",
          autoHide: false,
          autoHideDelayMs: 3000,
          revealOn: "click",
          revealOnEdge: false,
          buttons: {
            audio: false,
            minimize: false,
            maximize: false,
            fullscreen: true,
            close: true,
            exit: false,
            import: false,
            keyboard: false,
            apps: false,
            usb: false,
            bluetooth: false,
            serial: false,
          },
        },
      });
      expect(moreBtn.hidden).toBe(true);

      // Enabling keyboard brings moreBtn back
      el.setKioskConfig({
        enabled: true,
        titlebar: {
          mode: "visible",
          autoHide: false,
          autoHideDelayMs: 3000,
          revealOn: "click",
          revealOnEdge: false,
          buttons: {
            audio: false,
            minimize: false,
            maximize: false,
            fullscreen: true,
            close: true,
            exit: false,
            import: false,
            keyboard: true,
            apps: false,
            usb: false,
            bluetooth: false,
            serial: false,
          },
        },
      });
      expect(moreBtn.hidden).toBe(false);
    } finally {
      HTMLCanvasElement.prototype.getContext = origGetContext;
      el.remove();
    }
  });

  it("auto-resizes normal-mode X11 window to match wider dialog body without looping if client shrinks back", async () => {
    const el = document.createElement("shadow-claw-x11-window") as any;
    document.body.appendChild(el);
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
      const server = createFakeServer() as any;
      el.attachServer(server);
      server.emitEvent("MapWindow", { id: 101 });
      await new Promise((r) => setTimeout(r, 20));

      const dialog = el.shadowRoot?.querySelector(
        'dialog[data-x11-window-id="101"]',
      ) as HTMLElement;
      const body = dialog.querySelector(".x11-dialog__body") as HTMLElement;
      const canvas = dialog.querySelector(
        ".x11-dialog__canvas",
      ) as HTMLCanvasElement;
      const entry = el.dialogs.get(101);
      expect(canvas.width).toBe(150);

      // Simulate dialog body stretched wider than the X11 window (e.g. header wider than canvas)
      Object.defineProperty(body, "getBoundingClientRect", {
        configurable: true,
        value: () => ({
          left: 0,
          top: 40,
          right: 320,
          bottom: 140,
          width: 320,
          height: 100,
          x: 0,
          y: 40,
          toJSON: () => ({}),
        }),
      });

      const resizeSpy = jest.spyOn(el.presenter, "resizeWindow");
      el.syncNormalBodyWidth(entry);
      expect(resizeSpy).toHaveBeenCalledTimes(1);
      expect(resizeSpy).toHaveBeenCalledWith(101, 320, 100);
      expect(canvas.width).toBe(320);

      // Simulate uncooperative fixed-size X11 client reverting canvas width back to 150px
      server.win.width = 150;
      canvas.width = 150;
      resizeSpy.mockClear();
      el.syncNormalBodyWidth(entry);
      expect(resizeSpy).not.toHaveBeenCalled();
    } finally {
      HTMLCanvasElement.prototype.getContext = origGetContext;
      el.remove();
    }
  });

  it("truncates X11 dialog title without inflating dialog width and gates anchor positioning for overflow menu", async () => {
    const css = await readFile(
      path.resolve(
        process.cwd(),
        "src/components/shadow-claw-x11-window/shadow-claw-x11-window.css",
      ),
      "utf8",
    );

    expect(css).toMatch(
      /\.x11-dialog__title\s*\{[^}]*flex:\s*1 1 0%;[^}]*width:\s*0;/,
    );
    expect(css).toMatch(
      /@supports\s*\(position-area:\s*block-end\)\s*\{[\s\S]*?\.x11-dialog__more-menu/,
    );
    expect(css).toMatch(
      /@supports\s+not\s*\(position-area:\s*block-end\)\s*\{[\s\S]*?\.x11-dialog__more-menu/,
    );
  });
});
