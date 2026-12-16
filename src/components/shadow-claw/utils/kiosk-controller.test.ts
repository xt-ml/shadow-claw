import { jest } from "@jest/globals";
import { normalizeSiteConfigWebVM } from "../../../utils/webvm-config.js";
import {
  buildX11KioskConfig,
  setupKioskController,
} from "./kiosk-controller.js";

function createEventBus() {
  const map = new Map<string, Set<(payload: any) => void>>();
  return {
    on(event: string, fn: (payload: any) => void) {
      if (!map.has(event)) map.set(event, new Set());
      map.get(event)!.add(fn);
    },
    off(event: string, fn: (payload: any) => void) {
      map.get(event)?.delete(fn);
    },
    emit(event: string, payload?: any) {
      for (const fn of map.get(event) ?? []) {
        fn(payload);
      }
    },
  };
}

function buildShadowDom() {
  const host = document.createElement("shadow-claw");
  const shadow = host.attachShadow({ mode: "open" });
  shadow.innerHTML = `
    <div class="app">
      <main class="main-content"></main>
    </div>
    <section class="kiosk-boot-overlay" hidden aria-labelledby="kioskBootTitle">
      <div class="kiosk-boot-card">
        <h1 id="kioskBootTitle" class="kiosk-boot-title" tabindex="-1">Starting WebVM</h1>
        <p class="kiosk-boot-status" role="status" aria-live="polite"></p>
        <p class="kiosk-boot-elapsed"></p>
        <progress class="kiosk-boot-progress" aria-label="WebVM startup progress"></progress>
        <div class="kiosk-boot-error" role="alert" hidden>
          <p class="kiosk-boot-error-message"></p>
          <div class="kiosk-boot-actions">
            <button type="button" data-action="kiosk-retry">Retry</button>
            <button type="button" data-action="kiosk-reset-disk">Reset Data Disk</button>
          </div>
        </div>
        <button type="button" data-action="kiosk-exit" hidden>Open ShadowClaw</button>
        <div class="kiosk-boot-audio" hidden>
          <button type="button" data-action="kiosk-unlock-audio">Enable Audio</button>
        </div>
        <details class="kiosk-boot-logs">
          <summary>Boot Logs</summary>
          <pre class="kiosk-boot-log-output" tabindex="0" role="region" aria-label="WebVM boot log"></pre>
        </details>
      </div>
    </section>
  `;
  document.body.appendChild(host);
  return { host, shadow };
}

describe("kiosk-controller", () => {
  afterEach(() => {
    jest.useRealTimers();
    document.body.innerHTML = "";
    document.documentElement.classList.remove("sc-kiosk-mode");
  });

  it("waits for provisioning without applying the application readiness timeout", () => {
    jest.useFakeTimers();
    const { host, shadow } = buildShadowDom();
    const events = createEventBus();
    const cleanup = setupKioskController({
      host,
      shadowRoot: shadow,
      orchestrator: { events },
      orchestratorStore: {
        kioskActive: true,
        webvmConfig: normalizeSiteConfigWebVM({
          webvm: {
            enabled: true,
            mode: "kiosk",
            kiosk: { readyWhen: "x11-window", readyTimeoutMs: 5000 },
          },
        })!,
        startWebVMKiosk: jest.fn(async () => {}),
        relaunchWebVMKiosk: jest.fn(async () => {}),
        setKioskActive: jest.fn(),
      },
    });
    const error = shadow.querySelector(".kiosk-boot-error") as HTMLElement;
    events.emit("vm-kiosk-stage", {
      stage: "provisioning",
      message: "Downloading and installing packages...",
    });
    shadow.dispatchEvent(new CustomEvent("shadow-claw-kiosk-exit-request"));
    shadow.dispatchEvent(new CustomEvent("shadow-claw-kiosk-enter-request"));
    jest.advanceTimersByTime(600_000);
    expect(error.hidden).toBe(true);
    expect(shadow.querySelector(".kiosk-boot-elapsed")?.textContent).toBe(
      "Elapsed: 10m 0s",
    );
    events.emit("vm-kiosk-stage", {
      stage: "provisioning",
      message: "Installing",
      log: "(1/2) Installing package",
    });
    events.emit("vm-kiosk-stage", {
      stage: "provisioning",
      message: "Installing",
      logChunk: "Down",
    });
    events.emit("vm-kiosk-stage", {
      stage: "provisioning",
      message: "Installing",
      logChunk: "loading\n",
    });
    expect(shadow.querySelector(".kiosk-boot-status")?.textContent).toBe(
      "Downloading and installing packages...",
    );
    expect(
      shadow.querySelector(".kiosk-boot-log-output")?.textContent,
    ).toContain("(1/2) Installing package");
    expect(
      shadow.querySelector(".kiosk-boot-log-output")?.textContent,
    ).toContain("Downloading\n");
    events.emit("vm-kiosk-stage", { stage: "launching", message: "Launching" });
    jest.advanceTimersByTime(5000);
    expect(error.hidden).toBe(false);
    expect(
      shadow.querySelector(".kiosk-boot-error-message")?.textContent,
    ).toContain("Timed out waiting for kiosk application");
    cleanup();
  });

  it("offers a neutral escape during provisioning only when allowed", () => {
    jest.useFakeTimers();
    const { host, shadow } = buildShadowDom();
    const events = createEventBus();
    const setKioskActive = jest.fn();
    const config = normalizeSiteConfigWebVM({
      webvm: {
        enabled: true,
        mode: "kiosk",
        kiosk: { allowExit: true },
      },
    })!;
    const cleanup = setupKioskController({
      host,
      shadowRoot: shadow,
      orchestrator: { events },
      orchestratorStore: {
        kioskActive: true,
        webvmConfig: config,
        startWebVMKiosk: jest.fn(async () => {}),
        relaunchWebVMKiosk: jest.fn(async () => {}),
        setKioskActive,
      },
    });
    const exit = shadow.querySelector(
      '[data-action="kiosk-exit"]',
    ) as HTMLButtonElement;
    jest.advanceTimersByTime(30_000);
    expect(exit.hidden).toBe(true);
    events.emit("vm-kiosk-stage", {
      stage: "provisioning",
      message: "Installing",
      exitDelayMs: 60_000,
    });
    expect(exit.hidden).toBe(true);
    exit.click();
    expect(setKioskActive).not.toHaveBeenCalled();
    jest.advanceTimersByTime(29_999);
    expect(exit.hidden).toBe(true);
    jest.advanceTimersByTime(1);
    expect(exit.hidden).toBe(false);
    expect(exit.closest(".kiosk-boot-error")).toBeNull();
    expect(
      (shadow.querySelector(".kiosk-boot-error") as HTMLElement).hidden,
    ).toBe(true);
    exit.click();
    expect(setKioskActive).toHaveBeenCalledWith(false);
    expect(
      (shadow.querySelector(".kiosk-boot-overlay") as HTMLElement).hidden,
    ).toBe(true);
    cleanup();

    const second = buildShadowDom();
    config.kiosk.allowExit = false;
    const lockedEvents = createEventBus();
    const cleanupLocked = setupKioskController({
      host: second.host,
      shadowRoot: second.shadow,
      orchestrator: { events: lockedEvents },
      orchestratorStore: {
        kioskActive: true,
        webvmConfig: config,
        startWebVMKiosk: jest.fn(async () => {}),
        relaunchWebVMKiosk: jest.fn(async () => {}),
        setKioskActive: jest.fn(),
      },
    });
    lockedEvents.emit("vm-kiosk-stage", {
      stage: "provisioning",
      message: "Installing",
      exitDelayMs: 500,
    });
    jest.advanceTimersByTime(1000);
    expect(
      (second.shadow.querySelector('[data-action="kiosk-exit"]') as HTMLElement)
        .hidden,
    ).toBe(true);
    cleanupLocked();
  });

  it("mounts kiosk overlay, sets inert on .app, updates stage, and dismisses when x11 window maps", () => {
    const { host, shadow } = buildShadowDom();
    const events = createEventBus();
    const startWebVMKiosk = jest.fn(async () => {});
    const relaunchWebVMKiosk = jest.fn(async () => {});
    const setKioskActive = jest.fn();
    const webvmConfig = normalizeSiteConfigWebVM({
      webvm: {
        enabled: true,
        mode: "kiosk",
        kiosk: {
          loadingTitle: "Starting Xeyes",
          readyWhen: "x11-window",
          allowExit: true,
        },
        recipes: [
          {
            id: "xeyes",
            name: "Xeyes",
            packages: ["xeyes"],
            entrypoint: ["xeyes"],
          },
        ],
      },
    })!;

    const cleanup = setupKioskController({
      host,
      shadowRoot: shadow,
      orchestrator: { events },
      orchestratorStore: {
        kioskActive: true,
        webvmConfig,
        startWebVMKiosk,
        relaunchWebVMKiosk,
        setKioskActive,
      },
    });

    const appEl = shadow.querySelector(".app") as HTMLElement & {
      inert: boolean;
    };
    const overlay = shadow.querySelector(".kiosk-boot-overlay") as HTMLElement;
    const title = shadow.querySelector(".kiosk-boot-title") as HTMLElement;
    const status = shadow.querySelector(".kiosk-boot-status") as HTMLElement;

    expect(host.getAttribute("data-kiosk")).toBe("true");
    expect(appEl.inert).toBe(true);
    expect(overlay.hidden).toBe(false);
    expect(title.textContent).toBe("Starting Xeyes");
    expect(startWebVMKiosk).toHaveBeenCalledTimes(1);

    events.emit("vm-kiosk-stage", {
      stage: "provisioning",
      message: "Installing xeyes...",
    });
    expect(status.textContent).toBe("Installing xeyes...");

    // Mock an X11 window host reporting a mapped non-popup window
    const x11Host = document.createElement("shadow-claw-x11-window") as any;
    x11Host.listWindows = () => [
      { windowId: 1, title: "xeyes", mode: "maximized" },
    ];
    x11Host.focusKioskWindow = jest.fn();
    shadow.appendChild(x11Host);
    x11Host.dispatchEvent(
      new CustomEvent("shadow-claw-x11-windows-change", {
        bubbles: true,
        composed: true,
      }),
    );

    expect(overlay.hidden).toBe(true);
    expect(x11Host.focusKioskWindow).toHaveBeenCalledTimes(1);
    cleanup();
  });

  it("focuses the kiosk X11 window when ready stage arrives after window already mapped", () => {
    const { host, shadow } = buildShadowDom();
    const events = createEventBus();
    const webvmConfig = normalizeSiteConfigWebVM({
      webvm: {
        enabled: true,
        mode: "kiosk",
        kiosk: { readyWhen: "x11-window", allowExit: true },
      },
    })!;
    const x11Host = document.createElement("shadow-claw-x11-window") as any;
    x11Host.listWindows = () => [
      { windowId: 1, title: "LibreOffice", mode: "maximized" },
    ];
    x11Host.focusKioskWindow = jest.fn();
    shadow.appendChild(x11Host);

    const cleanup = setupKioskController({
      host,
      shadowRoot: shadow,
      orchestrator: { events },
      orchestratorStore: {
        kioskActive: true,
        webvmConfig,
        startWebVMKiosk: jest.fn(async () => {}),
        relaunchWebVMKiosk: jest.fn(async () => {}),
        setKioskActive: jest.fn(),
      },
    });

    events.emit("vm-kiosk-stage", {
      stage: "ready",
      message: "Ready",
    });

    expect(
      (shadow.querySelector(".kiosk-boot-overlay") as HTMLElement).hidden,
    ).toBe(true);
    expect(x11Host.focusKioskWindow).toHaveBeenCalledTimes(1);
    cleanup();
  });

  it("shows error alert with retry and escape hatch to restore ShadowClaw chrome", () => {
    jest.useFakeTimers();
    const { host, shadow } = buildShadowDom();
    document.documentElement.classList.add("sc-kiosk-mode");
    const events = createEventBus();
    const startWebVMKiosk = jest.fn(async () => {});
    const setKioskActive = jest.fn();
    const webvmConfig = normalizeSiteConfigWebVM({
      webvm: {
        enabled: true,
        mode: "kiosk",
        kiosk: { allowExit: true, readyWhen: "x11-window" },
      },
    })!;

    const cleanup = setupKioskController({
      host,
      shadowRoot: shadow,
      orchestrator: { events },
      orchestratorStore: {
        kioskActive: true,
        webvmConfig,
        startWebVMKiosk,
        relaunchWebVMKiosk: jest.fn(async () => {}),
        setKioskActive,
      },
    });

    const overlay = shadow.querySelector(".kiosk-boot-overlay") as HTMLElement;
    const errPanel = shadow.querySelector(".kiosk-boot-error") as HTMLElement;
    const errMsg = shadow.querySelector(
      ".kiosk-boot-error-message",
    ) as HTMLElement;

    events.emit("vm-kiosk-stage", {
      stage: "error",
      message: "WebAssembly JSPI is required.",
    });

    expect(errPanel.hidden).toBe(false);
    expect(errMsg.textContent).toBe("WebAssembly JSPI is required.");

    const retryBtn = shadow.querySelector(
      '[data-action="kiosk-retry"]',
    ) as HTMLButtonElement;
    retryBtn.click();
    expect(errPanel.hidden).toBe(true);
    expect(startWebVMKiosk).toHaveBeenCalledTimes(2);
    events.emit("vm-kiosk-stage", {
      stage: "provisioning",
      message: "Installing",
      exitDelayMs: 500,
    });
    jest.advanceTimersByTime(500);

    const exitBtn = shadow.querySelector(
      '[data-action="kiosk-exit"]',
    ) as HTMLButtonElement;
    exitBtn.click();

    const appEl = shadow.querySelector(".app") as HTMLElement & {
      inert: boolean;
    };
    expect(host.hasAttribute("data-kiosk")).toBe(false);
    expect(appEl.inert).toBe(false);
    expect(overlay.hidden).toBe(true);
    expect(document.documentElement.classList.contains("sc-kiosk-mode")).toBe(
      false,
    );
    expect(setKioskActive).toHaveBeenCalledWith(false);
    cleanup();
  });

  it("re-enters an existing X11 kiosk without launching a duplicate", () => {
    const { host, shadow } = buildShadowDom();
    const events = createEventBus();
    const startWebVMKiosk = jest.fn(async () => {});
    const relaunchWebVMKiosk = jest.fn(async () => {});
    const x11Host = document.createElement("shadow-claw-x11-window") as any;
    x11Host.setKioskConfig = jest.fn();
    x11Host.focusKioskWindow = jest.fn();
    x11Host.listWindows = () => [
      { windowId: 1, title: "xeyes", mode: "normal" },
    ];
    shadow.appendChild(x11Host);
    const webvmConfig = normalizeSiteConfigWebVM({
      webvm: {
        enabled: true,
        mode: "kiosk",
        kiosk: { readyWhen: "x11-window" },
      },
    })!;
    const store = {
      kioskActive: true,
      webvmConfig,
      startWebVMKiosk,
      relaunchWebVMKiosk,
      setKioskActive(active: boolean) {
        this.kioskActive = active;
      },
    };
    const cleanup = setupKioskController({
      host,
      shadowRoot: shadow,
      orchestrator: { events },
      orchestratorStore: store,
    });

    shadow.dispatchEvent(new CustomEvent("shadow-claw-kiosk-exit-request"));
    expect(store.kioskActive).toBe(false);
    shadow.dispatchEvent(new CustomEvent("shadow-claw-kiosk-enter-request"));

    expect(store.kioskActive).toBe(true);
    expect(host.getAttribute("data-kiosk")).toBe("true");
    expect((shadow.querySelector(".app") as HTMLElement).inert).toBe(true);
    expect(
      (shadow.querySelector(".kiosk-boot-overlay") as HTMLElement).hidden,
    ).toBe(true);
    expect(x11Host.setKioskConfig).toHaveBeenLastCalledWith(
      expect.objectContaining({ enabled: true }),
    );
    expect(x11Host.focusKioskWindow).toHaveBeenCalledTimes(1);
    expect(startWebVMKiosk).toHaveBeenCalledTimes(1);
    expect(relaunchWebVMKiosk).not.toHaveBeenCalled();
    cleanup();
  });

  it("starts a bypassed kiosk on request and ignores requests after cleanup", () => {
    const { host, shadow } = buildShadowDom();
    const originalUrl = window.location.href;
    window.history.replaceState(null, "", "/?kiosk=0&other=1#test");
    const startWebVMKiosk = jest.fn(async () => {});
    const store = {
      kioskActive: false,
      webvmConfig: normalizeSiteConfigWebVM({
        webvm: {
          enabled: true,
          mode: "kiosk",
          kiosk: { readyWhen: "x11-window" },
        },
      })!,
      startWebVMKiosk,
      relaunchWebVMKiosk: jest.fn(async () => {}),
      setKioskActive(active: boolean) {
        this.kioskActive = active;
      },
    };
    const cleanup = setupKioskController({
      host,
      shadowRoot: shadow,
      orchestrator: { events: createEventBus() },
      orchestratorStore: store,
    });
    expect(startWebVMKiosk).not.toHaveBeenCalled();
    shadow.dispatchEvent(new CustomEvent("shadow-claw-kiosk-enter-request"));
    expect(store.kioskActive).toBe(true);
    expect(startWebVMKiosk).toHaveBeenCalledTimes(1);
    expect(window.location.search).toBe("?other=1");
    expect(window.location.hash).toBe("#test");
    expect(shadow.activeElement).toBe(
      shadow.querySelector(".kiosk-boot-title"),
    );
    expect(
      (shadow.querySelector(".kiosk-boot-overlay") as HTMLElement).hidden,
    ).toBe(false);
    cleanup();
    shadow.dispatchEvent(new CustomEvent("shadow-claw-kiosk-enter-request"));
    expect(startWebVMKiosk).toHaveBeenCalledTimes(1);
    window.history.replaceState(null, "", originalUrl);
  });

  it("relaunches a closed kiosk after exit and ignores exit events while inactive", () => {
    const { host, shadow } = buildShadowDom();
    const events = createEventBus();
    const startWebVMKiosk = jest.fn(async () => {});
    const relaunchWebVMKiosk = jest.fn(async () => {});
    const store = {
      kioskActive: true,
      webvmConfig: normalizeSiteConfigWebVM({
        webvm: {
          enabled: true,
          mode: "kiosk",
          kiosk: { readyWhen: "x11-window" },
        },
      })!,
      startWebVMKiosk,
      relaunchWebVMKiosk,
      setKioskActive(active: boolean) {
        this.kioskActive = active;
      },
    };
    const cleanup = setupKioskController({
      host,
      shadowRoot: shadow,
      orchestrator: { events },
      orchestratorStore: store,
    });
    events.emit("vm-kiosk-stage", { stage: "ready", message: "Ready" });
    shadow.dispatchEvent(new CustomEvent("shadow-claw-kiosk-exit-request"));
    events.emit("vm-kiosk-process-exit");
    expect(relaunchWebVMKiosk).not.toHaveBeenCalled();
    shadow.dispatchEvent(new CustomEvent("shadow-claw-kiosk-enter-request"));
    expect(relaunchWebVMKiosk).toHaveBeenCalledTimes(1);
    expect(startWebVMKiosk).toHaveBeenCalledTimes(1);
    cleanup();
  });

  it("does not start a second application when re-entering during startup", () => {
    const { host, shadow } = buildShadowDom();
    const startWebVMKiosk = jest.fn(async () => {});
    const relaunchWebVMKiosk = jest.fn(async () => {});
    const store = {
      kioskActive: true,
      webvmConfig: normalizeSiteConfigWebVM({
        webvm: {
          enabled: true,
          mode: "kiosk",
          kiosk: { readyWhen: "x11-window" },
        },
      })!,
      startWebVMKiosk,
      relaunchWebVMKiosk,
      setKioskActive(active: boolean) {
        this.kioskActive = active;
      },
    };
    const cleanup = setupKioskController({
      host,
      shadowRoot: shadow,
      orchestrator: { events: createEventBus() },
      orchestratorStore: store,
    });
    shadow.dispatchEvent(new CustomEvent("shadow-claw-kiosk-exit-request"));
    shadow.dispatchEvent(new CustomEvent("shadow-claw-kiosk-enter-request"));
    expect(startWebVMKiosk).toHaveBeenCalledTimes(1);
    expect(relaunchWebVMKiosk).not.toHaveBeenCalled();
    cleanup();
  });

  it("returns to the waiting screen after launch without launching a duplicate", () => {
    jest.useFakeTimers();
    const { host, shadow } = buildShadowDom();
    const events = createEventBus();
    const startWebVMKiosk = jest.fn(async () => {});
    const relaunchWebVMKiosk = jest.fn(async () => {});
    const cleanup = setupKioskController({
      host,
      shadowRoot: shadow,
      orchestrator: { events },
      orchestratorStore: {
        kioskActive: true,
        webvmConfig: normalizeSiteConfigWebVM({
          webvm: {
            enabled: true,
            mode: "kiosk",
            kiosk: { readyWhen: "x11-window" },
          },
        })!,
        startWebVMKiosk,
        relaunchWebVMKiosk,
        setKioskActive: jest.fn(),
      },
    });
    events.emit("vm-kiosk-stage", {
      stage: "checking",
      message: "Checking",
      exitDelayMs: 60_000,
    });
    events.emit("vm-kiosk-stage", { stage: "ready", message: "Ready" });
    jest.advanceTimersByTime(60_000);
    (
      shadow.querySelector('[data-action="kiosk-exit"]') as HTMLButtonElement
    ).click();
    jest.advanceTimersByTime(10_000);
    shadow.dispatchEvent(new CustomEvent("shadow-claw-kiosk-enter-request"));

    expect(relaunchWebVMKiosk).not.toHaveBeenCalled();
    expect(startWebVMKiosk).toHaveBeenCalledTimes(1);
    expect(
      (shadow.querySelector(".kiosk-boot-overlay") as HTMLElement).hidden,
    ).toBe(false);
    expect(shadow.querySelector(".kiosk-boot-status")?.textContent).toBe(
      "Waiting for the application window...",
    );
    expect(shadow.querySelector(".kiosk-boot-elapsed")?.textContent).toBe(
      "Elapsed: 1m 10s",
    );
    expect(
      (shadow.querySelector('[data-action="kiosk-exit"]') as HTMLElement)
        .hidden,
    ).toBe(false);
    cleanup();
  });

  it("preserves live provisioning logs and status without logging duplicate initialization lines on kiosk re-entry", () => {
    jest.useFakeTimers();
    const { host, shadow } = buildShadowDom();
    const events = createEventBus();
    const startWebVMKiosk = jest.fn(async () => {});
    const relaunchWebVMKiosk = jest.fn(async () => {});
    const store = {
      kioskActive: true,
      webvmConfig: normalizeSiteConfigWebVM({
        webvm: {
          enabled: true,
          mode: "kiosk",
          kiosk: {
            readyWhen: "x11-window",
            showBootLogs: true,
            allowExit: true,
          },
        },
      })!,
      startWebVMKiosk,
      relaunchWebVMKiosk,
      setKioskActive(active: boolean) {
        this.kioskActive = active;
      },
    };
    const cleanup = setupKioskController({
      host,
      shadowRoot: shadow,
      orchestrator: { events },
      orchestratorStore: store,
    });

    events.emit("vm-kiosk-stage", {
      stage: "provisioning",
      message: "Downloading and installing packages for libreoffice...",
      exitDelayMs: 180_000,
    });
    events.emit("vm-kiosk-stage", {
      stage: "provisioning",
      message: "",
      logChunk: "(288/302) Installing libreoffice-calc (25.8.7.3-r5)\n",
    });

    jest.advanceTimersByTime(180_000);
    const exitBtn = shadow.querySelector(
      '[data-action="kiosk-exit"]',
    ) as HTMLButtonElement;
    expect(exitBtn.hidden).toBe(false);
    exitBtn.click();
    expect(store.kioskActive).toBe(false);

    events.emit("vm-kiosk-stage", {
      stage: "provisioning",
      message: "",
      logChunk: "(289/302) Installing libreoffice-writer (25.8.7.3-r5)\n",
    });
    jest.advanceTimersByTime(15_000);

    shadow.dispatchEvent(new CustomEvent("shadow-claw-kiosk-enter-request"));

    expect(startWebVMKiosk).toHaveBeenCalledTimes(1);
    expect(relaunchWebVMKiosk).not.toHaveBeenCalled();
    expect(host.getAttribute("data-kiosk")).toBe("true");
    expect(
      (shadow.querySelector(".kiosk-boot-overlay") as HTMLElement).hidden,
    ).toBe(false);
    expect(shadow.querySelector(".kiosk-boot-status")?.textContent).toBe(
      "Downloading and installing packages for libreoffice...",
    );
    expect(shadow.querySelector(".kiosk-boot-elapsed")?.textContent).toBe(
      "Elapsed: 3m 15s",
    );
    expect(exitBtn.hidden).toBe(false);

    const logOutput =
      shadow.querySelector(".kiosk-boot-log-output")?.textContent || "";
    expect(logOutput).toContain(
      "(288/302) Installing libreoffice-calc (25.8.7.3-r5)",
    );
    expect(logOutput).toContain(
      "(289/302) Installing libreoffice-writer (25.8.7.3-r5)",
    );
    const afterWriterLog = logOutput.split(
      "(289/302) Installing libreoffice-writer (25.8.7.3-r5)",
    )[1];
    expect(afterWriterLog).not.toContain(
      "[checking] Initializing WebVM kiosk...",
    );
    expect(afterWriterLog).not.toContain("[provisioning]");
    cleanup();
  });

  it("buildX11KioskConfig forwards normalized kiosk.titlebar configuration", () => {
    const webvmConfig = normalizeSiteConfigWebVM({
      webvm: {
        enabled: true,
        mode: "kiosk",
        kiosk: {
          titlebar: {
            mode: "auto-hide",
            autoHideDelayMs: 2500,
            title: "My App",
            buttons: ["fullscreen", "exit"],
          },
        },
      },
    })!;

    const cfg = buildX11KioskConfig(webvmConfig, true);
    expect(cfg?.titlebar).toEqual({
      mode: "auto-hide",
      autoHide: true,
      autoHideDelayMs: 2500,
      revealOn: "edge",
      revealOnEdge: true,
      title: "My App",
      buttons: {
        audio: false,
        minimize: false,
        maximize: false,
        fullscreen: true,
        close: false,
        exit: true,
      },
    });
    expect(buildX11KioskConfig(webvmConfig, false)).toBeNull();
  });

  it("buildX11KioskConfig preserves explicit keyboard and import titlebar buttons and syncs display configs", () => {
    const webvmConfig = normalizeSiteConfigWebVM({
      webvm: {
        enabled: true,
        mode: "kiosk",
        kiosk: {
          titlebar: {
            mode: "hidden",
            buttons: ["maximize", "fullscreen", "keyboard", "import"],
          },
        },
        display: {
          dragAndDrop: {
            stagingDir: "/tmp/drops",
            persistToWorkspace: false,
          },
          keyboard: {
            showToggleButton: "always",
          },
        },
      },
    })!;

    const cfg = buildX11KioskConfig(webvmConfig, true);
    expect(cfg?.titlebar?.buttons).toEqual({
      audio: false,
      minimize: false,
      maximize: true,
      fullscreen: true,
      close: false,
      exit: false,
      keyboard: true,
      import: true,
    });
  });

  it("does not re-focus or re-raise the primary kiosk window on subsequent popup or dialog window changes", () => {
    const { host, shadow } = buildShadowDom();
    const events = createEventBus();
    const webvmConfig = normalizeSiteConfigWebVM({
      webvm: {
        enabled: true,
        mode: "kiosk",
        kiosk: { readyWhen: "x11-window", allowExit: true },
      },
    })!;
    const x11Host = document.createElement("shadow-claw-x11-window") as any;
    let windows: Array<{
      windowId: number;
      title: string;
      mode: string;
      active: boolean;
    }> = [
      { windowId: 1, title: "LibreOffice", mode: "maximized", active: true },
    ];
    x11Host.listWindows = () => windows;
    x11Host.focusKioskWindow = jest.fn();
    shadow.appendChild(x11Host);

    const cleanup = setupKioskController({
      host,
      shadowRoot: shadow,
      orchestrator: { events },
      orchestratorStore: {
        kioskActive: true,
        webvmConfig,
        startWebVMKiosk: jest.fn(async () => {}),
        relaunchWebVMKiosk: jest.fn(async () => {}),
        setKioskActive: jest.fn(),
      },
    });

    x11Host.dispatchEvent(
      new CustomEvent("shadow-claw-x11-windows-change", {
        bubbles: true,
        composed: true,
      }),
    );
    expect(x11Host.focusKioskWindow).toHaveBeenCalledTimes(1);

    // Subsequent window changes (e.g. popup menu or secondary dialog opening) must not steal focus/stacking
    windows = [
      { windowId: 1, title: "LibreOffice", mode: "maximized", active: true },
      { windowId: 2, title: "File", mode: "popup", active: false },
    ];
    x11Host.dispatchEvent(
      new CustomEvent("shadow-claw-x11-windows-change", {
        bubbles: true,
        composed: true,
      }),
    );
    events.emit("vm-kiosk-stage", { stage: "ready", message: "Ready" });

    expect(x11Host.focusKioskWindow).toHaveBeenCalledTimes(1);
    cleanup();
  });
});
