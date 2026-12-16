import type { VMKioskStagePayload } from "../../../shell/vm-recipe-runner.js";
import type { VMStatus } from "../../../shell/vm.js";
import { getSharedAudioHost } from "../../../utils/audio.js";
import { effect } from "../../../utils/signals.js";
import type { NormalizedSiteConfigWebVM } from "../../../utils/webvm-config.js";
import type { ShadowClawTerminal } from "../../shadow-claw-terminal/shadow-claw-terminal.js";
import type { X11KioskConfig } from "../../shadow-claw-x11-window/shadow-claw-x11-window.js";
import type { X11WindowSnapshot } from "../../../subsystems/worker/types.js";

export interface KioskControllerOptions {
  host: HTMLElement;
  shadowRoot: ShadowRoot;
  orchestrator: {
    events?: {
      on?: (event: string, cb: (payload: any) => void) => void;
      off?: (event: string, cb: (payload: any) => void) => void;
    };
  } | null;
  orchestratorStore: {
    kioskActive: boolean;
    webvmConfig: NormalizedSiteConfigWebVM | null;
    startWebVMKiosk: (options?: {
      forceReprovision?: boolean;
      groupId?: string;
    }) => Promise<void>;
    relaunchWebVMKiosk: (groupId?: string) => Promise<void>;
    setKioskActive: (active: boolean) => void;
  };
  getTerminalElement?: () => ShadowClawTerminal | null;
  openTerminal?: () => void;
  closeTerminal?: () => void;
  resetDataDisk?: () => Promise<void>;
}

const MAX_BOOT_LOG_LINES = 150;

export function buildX11KioskConfig(
  webvmConfig: NormalizedSiteConfigWebVM | null | undefined,
  kioskActive: boolean,
): X11KioskConfig | null {
  if (!kioskActive || !webvmConfig?.enabled || webvmConfig.mode !== "kiosk") {
    return null;
  }
  return {
    enabled: true,
    frameless: webvmConfig.kiosk.chrome === "frameless",
    allowFullscreen: webvmConfig.kiosk.allowFullscreen,
    allowExit: webvmConfig.kiosk.allowExit,
    titlebar: webvmConfig.kiosk.titlebar,
    ...(webvmConfig.kiosk.windowMatch
      ? { windowMatch: webvmConfig.kiosk.windowMatch }
      : {}),
  };
}

export function setupKioskController(
  options: KioskControllerOptions,
): () => void {
  const { host, shadowRoot, orchestrator, orchestratorStore } = options;
  const webvmConfig = orchestratorStore.webvmConfig;
  if (!webvmConfig?.enabled || webvmConfig.mode !== "kiosk") {
    return () => {};
  }

  const appEl = shadowRoot.querySelector(".app") as
    (HTMLElement & { inert?: boolean }) | null;
  const overlay = shadowRoot.querySelector(
    ".kiosk-boot-overlay",
  ) as HTMLElement | null;
  const titleEl = shadowRoot.querySelector(
    ".kiosk-boot-title",
  ) as HTMLElement | null;
  const subtitleEl = shadowRoot.querySelector(
    ".kiosk-boot-subtitle",
  ) as HTMLElement | null;
  const statusEl = shadowRoot.querySelector(
    ".kiosk-boot-status",
  ) as HTMLElement | null;
  const elapsedEl = shadowRoot.querySelector(
    ".kiosk-boot-elapsed",
  ) as HTMLElement | null;
  const errorPanel = shadowRoot.querySelector(
    ".kiosk-boot-error",
  ) as HTMLElement | null;
  const errorMsgEl = shadowRoot.querySelector(
    ".kiosk-boot-error-message",
  ) as HTMLElement | null;
  const retryBtn = shadowRoot.querySelector(
    '[data-action="kiosk-retry"]',
  ) as HTMLButtonElement | null;
  const resetDiskBtn = shadowRoot.querySelector(
    '[data-action="kiosk-reset-disk"]',
  ) as HTMLButtonElement | null;
  const exitBtn = shadowRoot.querySelector(
    '[data-action="kiosk-exit"]',
  ) as HTMLButtonElement | null;
  const audioWrap = shadowRoot.querySelector(
    ".kiosk-boot-audio",
  ) as HTMLElement | null;
  const audioUnlockBtn = shadowRoot.querySelector(
    '[data-action="kiosk-unlock-audio"]',
  ) as HTMLButtonElement | null;
  const logsDetails = shadowRoot.querySelector(
    ".kiosk-boot-logs",
  ) as HTMLDetailsElement | null;
  const logsPre = shadowRoot.querySelector(
    ".kiosk-boot-log-output",
  ) as HTMLElement | null;

  let disposed = false;
  let active = orchestratorStore.kioskActive;
  let kioskStarted = false;
  let bootPending = false;
  let waitingForSurface = false;
  let readyDismissed = false;
  let readyTimer: ReturnType<typeof setTimeout> | null = null;
  let elapsedTimer: ReturnType<typeof setInterval> | null = null;
  let exitTimer: ReturnType<typeof setTimeout> | null = null;
  let exitDelayMs: number | null = null;
  let startedAt = 0;
  let currentStage: VMKioskStagePayload["stage"] = "checking";
  let currentStageMessage = "";
  let logText = "";

  const stopElapsedTimer = () => {
    if (elapsedTimer !== null) {
      clearInterval(elapsedTimer);
      elapsedTimer = null;
    }
  };

  const clearExitTimer = () => {
    if (exitTimer !== null) {
      clearTimeout(exitTimer);
      exitTimer = null;
    }
  };

  const updateExitButton = () => {
    clearExitTimer();
    if (!exitBtn) return;
    exitBtn.hidden = true;
    if (!active || !webvmConfig.kiosk.allowExit || exitDelayMs === null) return;
    const remaining = exitDelayMs - (Date.now() - startedAt);
    if (remaining <= 0) {
      exitBtn.hidden = false;
    } else {
      exitTimer = setTimeout(
        updateExitButton,
        Math.min(remaining, 2_147_483_647),
      );
    }
  };

  const startElapsedTimer = (reset = true) => {
    stopElapsedTimer();
    if (reset) {
      startedAt = Date.now();
    }
    const update = () => {
      if (elapsedEl) {
        const seconds = Math.floor((Date.now() - startedAt) / 1000);
        elapsedEl.textContent = `Elapsed: ${Math.floor(seconds / 60)}m ${seconds % 60}s`;
      }
    };
    update();
    elapsedTimer = setInterval(update, 1000);
    updateExitButton();
  };

  const clearReadyTimer = () => {
    if (readyTimer !== null) {
      clearTimeout(readyTimer);
      readyTimer = null;
    }
  };

  const appendLogChunk = (chunk: string) => {
    logText = (logText + chunk).slice(-32_768);
    const lines = logText.split("\n");
    if (lines.length > MAX_BOOT_LOG_LINES) {
      logText = lines.slice(-MAX_BOOT_LOG_LINES).join("\n");
    }
    if (logsPre) {
      const follow =
        logsPre.scrollHeight - logsPre.scrollTop - logsPre.clientHeight <= 8;
      logsPre.textContent = logText
        .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
        .replace(/\r/g, "\n")
        .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "");
      if (follow) {
        logsPre.scrollTop = logsPre.scrollHeight;
      }
    }
  };

  const appendLog = (line: string) => {
    const trimmed = line.trim();
    if (trimmed) {
      appendLogChunk(
        `${logText && !logText.endsWith("\n") ? "\n" : ""}${trimmed}\n`,
      );
    }
  };

  const setStatus = (message: string, stage?: string) => {
    if (statusEl) {
      statusEl.textContent = message;
    }
    appendLog(stage ? `[${stage}] ${message}` : message);
  };

  const showError = (message: string) => {
    if (disposed || !active) {
      return;
    }
    clearReadyTimer();
    stopElapsedTimer();
    readyDismissed = false;
    if (overlay) {
      overlay.hidden = false;
    }
    if (errorPanel) {
      errorPanel.hidden = false;
    }
    if (errorMsgEl) {
      errorMsgEl.textContent = message;
    }
    if (resetDiskBtn) {
      resetDiskBtn.hidden = !options.resetDataDisk;
    }
    exitDelayMs ??= webvmConfig.kiosk.readyTimeoutMs;
    updateExitButton();
    appendLog(`[error] ${message}`);
  };

  const hideError = () => {
    if (errorPanel) {
      errorPanel.hidden = true;
    }
    if (errorMsgEl) {
      errorMsgEl.textContent = "";
    }
  };

  const dismissOverlay = () => {
    if (disposed || readyDismissed) {
      return;
    }
    readyDismissed = true;
    waitingForSurface = false;
    clearReadyTimer();
    stopElapsedTimer();
    clearExitTimer();
    hideError();
    if (overlay) {
      overlay.hidden = true;
    }
  };

  const startReadyTimeout = () => {
    clearReadyTimer();
    const timeoutMs = webvmConfig.kiosk.readyTimeoutMs || 120_000;
    readyTimer = setTimeout(() => {
      if (!disposed && !readyDismissed) {
        showError(
          `Timed out waiting for kiosk application (${Math.round(timeoutMs / 1000)}s).`,
        );
      }
    }, timeoutMs);
  };

  const applyInitialHostState = (opts?: { setInitialStatus?: boolean }) => {
    host.setAttribute("data-kiosk", "true");
    if (appEl) {
      appEl.inert = true;
    }
    if (titleEl) {
      titleEl.textContent = webvmConfig.kiosk.loadingTitle || "Starting WebVM";
    }
    if (subtitleEl) {
      subtitleEl.textContent = webvmConfig.kiosk.loadingSubtitle || "";
      subtitleEl.hidden = !webvmConfig.kiosk.loadingSubtitle;
    }
    if (logsDetails) {
      logsDetails.hidden = !webvmConfig.kiosk.showBootLogs;
    }
    if (exitBtn) {
      exitBtn.hidden = true;
    }
    if (overlay) {
      overlay.hidden = false;
    }
    hideError();
    if (opts?.setInitialStatus !== false) {
      setStatus("Initializing WebVM kiosk...", "checking");
    }
  };

  const exitKioskMode = () => {
    if (disposed || !active) {
      return;
    }
    active = false;
    clearReadyTimer();
    stopElapsedTimer();
    clearExitTimer();
    host.removeAttribute("data-kiosk");
    if (appEl) {
      appEl.inert = false;
    }
    if (typeof document !== "undefined") {
      document.documentElement.classList.remove("sc-kiosk-mode");
    }
    if (overlay) {
      overlay.hidden = true;
    }
    const x11Host = shadowRoot.querySelector("shadow-claw-x11-window") as {
      setKioskConfig?: (cfg: X11KioskConfig | null) => void;
    } | null;
    x11Host?.setKioskConfig?.(null);

    const terminalEl = options.getTerminalElement?.() as
      | (ShadowClawTerminal & {
          setKioskMode?: (enabled: boolean) => void;
        })
      | null;
    terminalEl?.setKioskMode?.(false);

    orchestratorStore.setKioskActive(false);
  };

  const triggerBoot = (forceReprovision = false) => {
    bootPending = true;
    waitingForSurface = false;
    readyDismissed = false;
    exitDelayMs = null;
    currentStage = "checking";
    currentStageMessage = "";
    hideError();
    if (overlay) {
      overlay.hidden = false;
    }
    setStatus("Starting WebVM kiosk...", "checking");
    startElapsedTimer();
    startReadyTimeout();
    void orchestratorStore
      .startWebVMKiosk({ forceReprovision })
      .catch((err) => {
        bootPending = false;
        showError(err instanceof Error ? err.message : String(err));
      });
  };

  const handlePrimaryClosedOrExit = () => {
    if (disposed || !active) {
      return;
    }
    const action = webvmConfig.kiosk.onExit;
    if (action === "exit-kiosk" && webvmConfig.kiosk.allowExit) {
      exitKioskMode();
      return;
    }
    if (action === "terminal") {
      const x11Host = shadowRoot.querySelector("shadow-claw-x11-window") as {
        setKioskConfig?: (cfg: X11KioskConfig | null) => void;
      } | null;
      x11Host?.setKioskConfig?.(null);
      const term = options.getTerminalElement?.() as
        | (ShadowClawTerminal & {
            setKioskMode?: (
              enabled: boolean,
              opts?: {
                frameless?: boolean;
                allowFullscreen?: boolean;
                allowExit?: boolean;
              },
            ) => void;
          })
        | null;
      term?.setKioskMode?.(true, {
        frameless: webvmConfig.kiosk.chrome === "frameless",
        allowFullscreen: webvmConfig.kiosk.allowFullscreen,
        allowExit: webvmConfig.kiosk.allowExit,
      });
      options.openTerminal?.();
      dismissOverlay();
      return;
    }
    if (action === "message") {
      showError("Application closed.");
      return;
    }
    // Default "restart"
    readyDismissed = false;
    waitingForSurface = true;
    exitDelayMs = null;
    if (overlay) {
      overlay.hidden = false;
    }
    setStatus("Restarting application...", "launching");
    startElapsedTimer();
    startReadyTimeout();
    void orchestratorStore.relaunchWebVMKiosk().catch((err) => {
      showError(err instanceof Error ? err.message : String(err));
    });
  };

  const onKioskStage = (payload: VMKioskStagePayload) => {
    if (disposed || !payload) {
      return;
    }
    if (payload.stage === "ready") {
      kioskStarted = true;
      waitingForSurface =
        !readyDismissed &&
        (webvmConfig.kiosk.readyWhen === "x11-window" ||
          webvmConfig.kiosk.readyWhen === "terminal");
    }
    if (payload.stage === "ready" || payload.stage === "error") {
      bootPending = false;
    }
    currentStage = payload.stage;
    if (
      typeof payload.exitDelayMs === "number" &&
      Number.isFinite(payload.exitDelayMs) &&
      payload.exitDelayMs >= 500
    ) {
      exitDelayMs = payload.exitDelayMs;
      updateExitButton();
    }
    if (payload.stage === "error") {
      waitingForSurface = false;
    }
    if (!payload.log && payload.logChunk === undefined) {
      currentStageMessage = payload.message;
    }
    if (payload.logChunk !== undefined) {
      appendLogChunk(payload.logChunk);
      return;
    }
    if (payload.log) {
      appendLog(payload.log);
      return;
    }
    if (!active) {
      return;
    }
    if (payload.stage === "error") {
      showError(payload.detail || payload.message || "WebVM kiosk failed.");
      return;
    }
    if (payload.stage === "provisioning") {
      clearReadyTimer();
    } else if (!readyDismissed) {
      startReadyTimeout();
    }
    setStatus(
      payload.stage === "ready" && webvmConfig.kiosk.readyWhen === "x11-window"
        ? "Waiting for the application window..."
        : payload.message,
      payload.stage,
    );
    if (payload.stage === "ready") {
      if (webvmConfig.kiosk.surface === "terminal") {
        const term = options.getTerminalElement?.() as
          | (ShadowClawTerminal & {
              setKioskMode?: (
                enabled: boolean,
                opts?: {
                  frameless?: boolean;
                  allowFullscreen?: boolean;
                  allowExit?: boolean;
                },
              ) => void;
            })
          | null;
        term?.setKioskMode?.(true, {
          frameless: webvmConfig.kiosk.chrome === "frameless",
          allowFullscreen: webvmConfig.kiosk.allowFullscreen,
          allowExit: webvmConfig.kiosk.allowExit,
          titlebar: webvmConfig.kiosk.titlebar,
        });
        options.openTerminal?.();
        if (webvmConfig.kiosk.readyWhen === "vm-ready") {
          dismissOverlay();
        }
        return;
      }
      if (
        webvmConfig.kiosk.readyWhen === "vm-ready" ||
        webvmConfig.kiosk.readyWhen === "http-port"
      ) {
        dismissOverlay();
        return;
      }
      if (webvmConfig.kiosk.readyWhen === "x11-window") {
        const x11Host = shadowRoot.querySelector("shadow-claw-x11-window") as {
          listWindows?: () => X11WindowSnapshot[];
          focusKioskWindow?: () => void;
        } | null;
        const windows =
          typeof x11Host?.listWindows === "function"
            ? x11Host.listWindows()
            : [];
        const hasTopLevel = Array.isArray(windows)
          ? windows.some((w) => w?.mode !== "popup")
          : false;
        if (hasTopLevel && !readyDismissed) {
          dismissOverlay();
          x11Host?.focusKioskWindow?.();
        }
      }
    }
  };

  const onVmStatus = (status: VMStatus) => {
    if (disposed || !active || !status) {
      return;
    }
    if (status.error && !readyDismissed) {
      showError(status.error);
    }
  };

  const onTerminalOpened = () => {
    if (disposed || !active) {
      return;
    }
    if (
      webvmConfig.kiosk.readyWhen === "terminal" ||
      webvmConfig.kiosk.surface === "terminal"
    ) {
      dismissOverlay();
    }
  };

  const onX11WindowsChange = (ev: Event) => {
    if (disposed || !active) {
      return;
    }
    const x11Host =
      (ev.target as any) ||
      (shadowRoot.querySelector("shadow-claw-x11-window") as any);
    const windows =
      typeof x11Host?.listWindows === "function" ? x11Host.listWindows() : [];
    const hasTopLevel = Array.isArray(windows)
      ? windows.some((w: any) => w?.mode !== "popup")
      : false;
    if (
      hasTopLevel &&
      !readyDismissed &&
      webvmConfig.kiosk.readyWhen === "x11-window"
    ) {
      dismissOverlay();
      x11Host?.focusKioskWindow?.();
    }
  };

  const onPrimaryClosed = () => {
    waitingForSurface = false;
    handlePrimaryClosedOrExit();
  };

  const onExitRequest = () => {
    if (webvmConfig.kiosk.allowExit) {
      exitKioskMode();
    }
  };

  const onEnterRequest = (event: Event) => {
    if (disposed) {
      return;
    }
    event.preventDefault();
    if (active) {
      return;
    }

    active = true;
    orchestratorStore.setKioskActive(true);
    if (typeof document !== "undefined") {
      document.documentElement.classList.add("sc-kiosk-mode");
    }
    if (typeof window !== "undefined") {
      const url = new URL(window.location.href);
      if (url.searchParams.has("kiosk")) {
        url.searchParams.delete("kiosk");
        window.history.replaceState(window.history.state, "", url);
      }
    }
    applyInitialHostState({ setInitialStatus: false });

    const x11Host = shadowRoot.querySelector("shadow-claw-x11-window") as {
      setKioskConfig?: (cfg: X11KioskConfig | null) => void;
      setDragAndDropConfig?: (
        cfg: NormalizedSiteConfigWebVM["display"]["dragAndDrop"],
      ) => void;
      setKeyboardConfig?: (
        cfg: NormalizedSiteConfigWebVM["display"]["keyboard"],
      ) => void;
      listWindows?: () => X11WindowSnapshot[];
      focusKioskWindow?: () => void;
    } | null;
    const match = webvmConfig.kiosk.windowMatch?.trim().toLowerCase();
    const hasWindow =
      webvmConfig.kiosk.surface === "x11" &&
      x11Host
        ?.listWindows?.()
        .some(
          (window) =>
            window.mode !== "popup" &&
            (!match || window.title.toLowerCase().includes(match)),
        );
    x11Host?.setKioskConfig?.(buildX11KioskConfig(webvmConfig, true));
    x11Host?.setDragAndDropConfig?.(webvmConfig.display.dragAndDrop);
    if (hasWindow) {
      readyDismissed = false;
      dismissOverlay();
      x11Host?.focusKioskWindow?.();
    } else if (bootPending || waitingForSurface) {
      readyDismissed = false;
      titleEl?.focus();
      if (statusEl) {
        statusEl.textContent =
          waitingForSurface &&
          currentStage === "ready" &&
          webvmConfig.kiosk.readyWhen === "x11-window"
            ? "Waiting for the application window..."
            : currentStageMessage || "Starting WebVM kiosk...";
      }
      startElapsedTimer(false);
      if (currentStage !== "provisioning") {
        startReadyTimeout();
      }
    } else if (kioskStarted) {
      readyDismissed = false;
      waitingForSurface = true;
      exitDelayMs = null;
      titleEl?.focus();
      setStatus("Restarting application...", "launching");
      startElapsedTimer();
      startReadyTimeout();
      void orchestratorStore.relaunchWebVMKiosk().catch((err) => {
        showError(err instanceof Error ? err.message : String(err));
      });
    } else {
      titleEl?.focus();
      triggerBoot(false);
    }
  };

  const onRetryClick = () => {
    triggerBoot(false);
  };

  const onResetDiskClick = () => {
    if (!options.resetDataDisk) {
      return;
    }
    hideError();
    setStatus("Resetting WebVM data disk...", "checking");
    void options
      .resetDataDisk()
      .then(() => {
        if (!disposed && active) {
          triggerBoot(true);
        }
      })
      .catch((err) => {
        showError(err instanceof Error ? err.message : String(err));
      });
  };

  const onExitClick = () => {
    if (webvmConfig.kiosk.allowExit && exitBtn && !exitBtn.hidden) {
      exitKioskMode();
    }
  };

  const onUnlockAudioClick = () => {
    const audioHost = getSharedAudioHost();
    void audioHost.resume({ create: true }).catch(() => {});
  };

  const onKeyDown = (ev: KeyboardEvent) => {
    if (
      active &&
      webvmConfig.kiosk.allowExit &&
      ev.ctrlKey &&
      ev.shiftKey &&
      ev.altKey &&
      ev.key.toLowerCase() === "k"
    ) {
      ev.preventDefault();
      exitKioskMode();
    }
  };

  let disposeAudioEffect: (() => void) | null = null;
  if (webvmConfig.audio.enabled && audioWrap) {
    const audioHost = getSharedAudioHost();
    disposeAudioEffect = effect(() => {
      const state = audioHost.state.get();
      audioWrap.hidden = state !== "waiting";
    });
  }

  if (active) {
    applyInitialHostState();
    const existingX11Host = shadowRoot.querySelector(
      "shadow-claw-x11-window",
    ) as {
      setKioskConfig?: (cfg: X11KioskConfig | null) => void;
      setDragAndDropConfig?: (
        cfg: NormalizedSiteConfigWebVM["display"]["dragAndDrop"],
      ) => void;
      setKeyboardConfig?: (
        cfg: NormalizedSiteConfigWebVM["display"]["keyboard"],
      ) => void;
    } | null;
    existingX11Host?.setKioskConfig?.(buildX11KioskConfig(webvmConfig, true));
    existingX11Host?.setDragAndDropConfig?.(webvmConfig.display.dragAndDrop);
  }

  orchestrator?.events?.on?.("vm-kiosk-stage", onKioskStage);
  orchestrator?.events?.on?.("vm-status", onVmStatus);
  orchestrator?.events?.on?.("vm-terminal-opened", onTerminalOpened);
  orchestrator?.events?.on?.("vm-kiosk-process-exit", onPrimaryClosed);

  shadowRoot.addEventListener(
    "shadow-claw-x11-windows-change",
    onX11WindowsChange,
  );
  shadowRoot.addEventListener(
    "shadow-claw-x11-kiosk-primary-closed",
    onPrimaryClosed,
  );
  shadowRoot.addEventListener("shadow-claw-kiosk-exit-request", onExitRequest);
  shadowRoot.addEventListener(
    "shadow-claw-kiosk-enter-request",
    onEnterRequest,
  );
  retryBtn?.addEventListener("click", onRetryClick);
  resetDiskBtn?.addEventListener("click", onResetDiskClick);
  exitBtn?.addEventListener("click", onExitClick);
  audioUnlockBtn?.addEventListener("click", onUnlockAudioClick);
  if (typeof window !== "undefined") {
    window.addEventListener("keydown", onKeyDown);
  }

  if (active) {
    triggerBoot(false);
  }

  const cleanup = () => {
    if (disposed) {
      return;
    }
    disposed = true;
    clearReadyTimer();
    stopElapsedTimer();
    clearExitTimer();
    disposeAudioEffect?.();
    disposeAudioEffect = null;

    orchestrator?.events?.off?.("vm-kiosk-stage", onKioskStage);
    orchestrator?.events?.off?.("vm-status", onVmStatus);
    orchestrator?.events?.off?.("vm-terminal-opened", onTerminalOpened);
    orchestrator?.events?.off?.("vm-kiosk-process-exit", onPrimaryClosed);

    shadowRoot.removeEventListener(
      "shadow-claw-x11-windows-change",
      onX11WindowsChange,
    );
    shadowRoot.removeEventListener(
      "shadow-claw-x11-kiosk-primary-closed",
      onPrimaryClosed,
    );
    shadowRoot.removeEventListener(
      "shadow-claw-kiosk-exit-request",
      onExitRequest,
    );
    shadowRoot.removeEventListener(
      "shadow-claw-kiosk-enter-request",
      onEnterRequest,
    );
    retryBtn?.removeEventListener("click", onRetryClick);
    resetDiskBtn?.removeEventListener("click", onResetDiskClick);
    exitBtn?.removeEventListener("click", onExitClick);
    audioUnlockBtn?.removeEventListener("click", onUnlockAudioClick);
    if (typeof window !== "undefined") {
      window.removeEventListener("keydown", onKeyDown);
    }
  };

  return cleanup;
}
