import type { VMKioskStagePayload } from "../../../shell/vm-recipe-runner.js";
import type { VMStatus } from "../../../shell/vm.js";
import { getSharedAudioHost } from "../../../utils/audio.js";
import { effect } from "../../../utils/signals.js";
import type { NormalizedSiteConfigWebVM } from "../../../utils/webvm-config.js";
import type { ShadowClawTerminal } from "../../shadow-claw-terminal/shadow-claw-terminal.js";
import type { X11KioskConfig } from "../../shadow-claw-x11-window/shadow-claw-x11-window.js";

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

const STAGE_PROGRESS_PCT: Record<string, number> = {
  checking: 15,
  downloading: 30,
  booting: 45,
  provisioning: 65,
  syncing: 80,
  restarting: 85,
  launching: 92,
  ready: 100,
};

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
  if (
    !orchestratorStore.kioskActive ||
    !webvmConfig?.enabled ||
    webvmConfig.mode !== "kiosk"
  ) {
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
  const progressEl = shadowRoot.querySelector(
    ".kiosk-boot-progress",
  ) as HTMLProgressElement | null;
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
  let readyDismissed = false;
  let readyTimer: ReturnType<typeof setTimeout> | null = null;
  const logLines: string[] = [];

  const clearReadyTimer = () => {
    if (readyTimer !== null) {
      clearTimeout(readyTimer);
      readyTimer = null;
    }
  };

  const appendLog = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed) {
      return;
    }
    logLines.push(trimmed);
    if (logLines.length > MAX_BOOT_LOG_LINES) {
      logLines.splice(0, logLines.length - MAX_BOOT_LOG_LINES);
    }
    if (logsPre) {
      logsPre.textContent = logLines.join("\n");
    }
  };

  const setStatus = (message: string, stage?: string) => {
    if (statusEl) {
      statusEl.textContent = message;
    }
    if (progressEl && stage && STAGE_PROGRESS_PCT[stage] !== undefined) {
      progressEl.max = 100;
      progressEl.value = STAGE_PROGRESS_PCT[stage]!;
    }
    appendLog(stage ? `[${stage}] ${message}` : message);
  };

  const showError = (message: string) => {
    clearReadyTimer();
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
    if (exitBtn) {
      exitBtn.hidden = !webvmConfig.kiosk.allowExit;
    }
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
    clearReadyTimer();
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

  const applyInitialHostState = () => {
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
      exitBtn.hidden = !webvmConfig.kiosk.allowExit;
    }
    if (overlay) {
      overlay.hidden = false;
    }
    hideError();
    setStatus("Initializing WebVM kiosk...", "checking");
  };

  const exitKioskMode = () => {
    if (disposed) {
      return;
    }
    clearReadyTimer();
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
    cleanup();
  };

  const triggerBoot = (forceReprovision = false) => {
    readyDismissed = false;
    hideError();
    if (overlay) {
      overlay.hidden = false;
    }
    setStatus("Starting WebVM kiosk...", "checking");
    startReadyTimeout();
    void orchestratorStore
      .startWebVMKiosk({ forceReprovision })
      .catch((err) => {
        showError(err instanceof Error ? err.message : String(err));
      });
  };

  const handlePrimaryClosedOrExit = () => {
    if (disposed) {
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
    if (overlay) {
      overlay.hidden = false;
    }
    setStatus("Restarting application...", "launching");
    startReadyTimeout();
    void orchestratorStore.relaunchWebVMKiosk().catch((err) => {
      showError(err instanceof Error ? err.message : String(err));
    });
  };

  const onKioskStage = (payload: VMKioskStagePayload) => {
    if (disposed || !payload) {
      return;
    }
    if (payload.stage === "error") {
      showError(payload.detail || payload.message || "WebVM kiosk failed.");
      return;
    }
    setStatus(payload.message, payload.stage);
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
      }
    }
  };

  const onVmStatus = (status: VMStatus) => {
    if (disposed || !status) {
      return;
    }
    if (status.error && !readyDismissed) {
      showError(status.error);
    }
  };

  const onTerminalOpened = () => {
    if (disposed) {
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
    if (disposed) {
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
    if (hasTopLevel && webvmConfig.kiosk.readyWhen === "x11-window") {
      dismissOverlay();
    }
  };

  const onPrimaryClosed = () => {
    handlePrimaryClosedOrExit();
  };

  const onExitRequest = () => {
    if (webvmConfig.kiosk.allowExit) {
      exitKioskMode();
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
        if (!disposed) {
          triggerBoot(true);
        }
      })
      .catch((err) => {
        showError(err instanceof Error ? err.message : String(err));
      });
  };

  const onExitClick = () => {
    if (webvmConfig.kiosk.allowExit) {
      exitKioskMode();
    }
  };

  const onUnlockAudioClick = () => {
    const audioHost = getSharedAudioHost();
    void audioHost.resume({ create: true }).catch(() => {});
  };

  const onKeyDown = (ev: KeyboardEvent) => {
    if (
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

  applyInitialHostState();

  const existingX11Host = shadowRoot.querySelector(
    "shadow-claw-x11-window",
  ) as {
    setKioskConfig?: (cfg: X11KioskConfig | null) => void;
  } | null;
  existingX11Host?.setKioskConfig?.(buildX11KioskConfig(webvmConfig, true));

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
  retryBtn?.addEventListener("click", onRetryClick);
  resetDiskBtn?.addEventListener("click", onResetDiskClick);
  exitBtn?.addEventListener("click", onExitClick);
  audioUnlockBtn?.addEventListener("click", onUnlockAudioClick);
  if (typeof window !== "undefined") {
    window.addEventListener("keydown", onKeyDown);
  }

  triggerBoot(false);

  const cleanup = () => {
    if (disposed) {
      return;
    }
    disposed = true;
    clearReadyTimer();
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
