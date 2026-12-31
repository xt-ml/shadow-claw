import type { Orchestrator } from "../../core/orchestrator/orchestrator.js";

import { CONFIG_KEYS } from "../../config/config.js";
import { effect } from "../../core/effect.js";
import { ShadowClawDatabase, setDB } from "../../db/db.js";
import { getConfig } from "../../db/get-config.js";
import { parseBooleanConfig } from "../../utils/parse-boolean-config.js";
import {
  resolveEffectiveX11KeyboardConfig,
  type NormalizedWebVMKeyboard,
  type X11KeyboardRuntimeOverrides,
} from "../../utils/webvm-config.js";

import { VMStatus } from "../../shell/vm.js";

import { fileViewerStore } from "../../stores/file-viewer.js";

import {
  OrchestratorDisplayState,
  orchestratorStore,
} from "../../stores/orchestrator.js";

import { themeStore } from "../../stores/theme.js";

import { yieldToMain } from "../../utils/delay.js";
import { applyRouteFromCurrentLocation } from "./utils/apply-route-from-current-location.js";
import { bindEventListeners } from "./utils/bind-event-listeners.js";
import { clearBootPendingClass } from "../../core/utils/clear-boot-pending-class.js";
import { getDefaultSidebarPage } from "./utils/get-default-sidebar-page.js";
import { getRoute } from "./utils/get-route.js";
import { getTargetPath } from "./utils/get-target-path.js";
import { handleOrchestratorAskUser } from "./utils/handle-orchestrator-ask-user.js";
import { handleOrchestratorOpenFile } from "./utils/handle-orchestrator-open-file.js";
import { handleOrchestratorProviderHelp } from "./utils/handle-orchestrator-provider-help.js";
import { handleOrchestratorRoomInvite } from "./utils/handle-orchestrator-room-invite.js";
import {
  disposeActiveVmAudioConnection,
  handleOrchestratorAudioConnection,
} from "./utils/handle-orchestrator-audio-connection.js";
import {
  disposeActiveVmUsbConnection,
  handleOrchestratorUsbConnection,
} from "./utils/handle-orchestrator-usb-connection.js";
import {
  disposeActiveVmBluetoothConnection,
  handleOrchestratorBluetoothConnection,
} from "./utils/handle-orchestrator-bluetooth-connection.js";
import {
  disposeActiveVmSerialConnection,
  handleOrchestratorSerialConnection,
} from "./utils/handle-orchestrator-serial-connection.js";
import { getSharedVmBluetoothHost } from "../../utils/vm-bluetooth-host.js";
import { handleOrchestratorX11Connection } from "./utils/handle-orchestrator-x11-connection.js";
import { handleOrchestratorX11Request } from "./utils/handle-orchestrator-x11-request.js";
import { buildX11Launcher } from "./utils/build-x11-launcher.js";
import {
  buildX11KioskConfig,
  setupKioskController,
} from "./utils/kiosk-controller.js";
import {
  resetVMUnkernelDataDisk,
  sendTerminalInput,
} from "../../core/orchestrator/utils/operations/vm.js";
import { handleShadowClawNavigate } from "./utils/handle-shadow-claw-navigate.js";
import { historyState } from "./utils/history-state.js";
import { loadPagesSidebarVisibilityPreference } from "./utils/load-pages-sidebar-visibility-preference.js";
import { requestDialog } from "./utils/request-dialog.js";
import { scheduleTerminalPlacement } from "./utils/schedule-terminal-placement.js";
import { setupEffects } from "./utils/setup-effects.js";
import { showPage } from "./utils/show-page.js";
import { syncPageHeaderMainVisibilityOverride } from "./utils/sync-page-header-main-visibility-override.js";
import { updateActivityLogToggleVisibility } from "./utils/update-activity-log-toggle-visibility.js";
import { updateHeaderMainToggle } from "./utils/update-header-main-toggle.js";
import { updateTerminalToggle } from "./utils/update-terminal-toggle.js";

import type { RoomInvitePayload } from "../../subsystems/channels/peer-protocol.js";
import type {
  OpenFilePayload,
  VMAudioConnectionPayload,
  VMBluetoothConnectionPayload,
  VMSerialConnectionPayload,
  VMUsbConnectionPayload,
  VMX11ConnectionPayload,
} from "../../subsystems/worker/types.js";
import type { AppDialogOptions } from "../../ui/types.js";
import type { ShadowClawTerminal } from "../shadow-claw-terminal/shadow-claw-terminal.js";
import "../shadow-claw-call-stage/shadow-claw-call-stage.js";
import type { ShadowClawCallStage } from "../shadow-claw-call-stage/shadow-claw-call-stage.js";
import {
  getPeerMediaManager,
  type PeerMediaManager,
} from "../../subsystems/channels/peer-media.js";
import { CallAlertController } from "../../subsystems/notifications/call-alerts.js";
import type { ProviderHelpType } from "../types.js";

import ShadowClawElement, { defineElement } from "../shadow-claw-element.js";

export {
  DEFAULT_SIDEBAR_WIDTH_PX,
  MIN_SIDEBAR_WIDTH_PX,
  MAX_SIDEBAR_WIDTH_PX,
  SIDEBAR_COLLAPSED_WIDTH_PX,
} from "./constants.js";

import shadowClawStyles from "./shadow-claw.css" with { type: "css" };
import shadowClawTemplate from "./shadow-claw.html" with { type: "html" };

const elementName = "shadow-claw";

export class ShadowClaw extends ShadowClawElement {
  static styles = shadowClawStyles;
  static template = shadowClawTemplate;

  activityLogCollapsedOverride: boolean | null = null;
  appLifecycleCleanup: (() => void) | null = null;
  chatSidebarHidden: boolean = false;
  chatSplitViewEnabled: boolean = false;
  currentPage: string = orchestratorStore.sidebarDefaultPage;
  db: ShadowClawDatabase | null = null;
  fallbackClickListenerAttached: boolean = false;
  filesSidebarHidden: boolean = false;
  headerMainCollapsedOverride: boolean | null = null;
  navigationListenerAttached: boolean = false;
  orchestrator!: Orchestrator;
  pagesSidebarHidden: boolean = false;
  popstateListener: (() => void) | null = null;
  previousOrchestratorState: OrchestratorDisplayState = "idle";
  tasksSidebarHidden: boolean = false;
  terminalElement: ShadowClawTerminal | null = null;
  terminalPlacementFrame: number | null = null;
  terminalVisible: boolean = false;

  vmStatus: VMStatus = {
    ready: false,
    booting: false,
    bootAttempted: false,
    error: null,
  };

  vmStatusCleanup: (() => void) | null = null;
  private _callManager: PeerMediaManager | null = null;
  private _callAlerts: CallAlertController | null = null;
  private _callStageEffectCleanup: (() => void) | null = null;
  vmAudioCleanup: (() => void) | null = null;
  vmUsbCleanup: (() => void) | null = null;
  vmBluetoothCleanup: (() => void) | null = null;
  vmSerialCleanup: (() => void) | null = null;
  vmX11Cleanup: (() => void) | null = null;
  kioskCleanup: (() => void) | null = null;

  constructor() {
    super();
  }

  async connectedCallback() {
    const root = this.shadowRoot;
    if (!root) {
      throw new Error("shadowRoot not found");
    }

    const initialLocationUrl =
      typeof window !== "undefined" && window.location?.href
        ? new URL(window.location.href)
        : null;

    await yieldToMain();

    try {
      const { Orchestrator } =
        await import("../../core/orchestrator/orchestrator.js");
      await yieldToMain();

      // Lazily load non-critical UI components when idle to reduce initial JS execution
      const loadDeferredComponents = () => {
        Promise.all([
          import("../shadow-claw-dialog/shadow-claw-dialog.js"),
          import("../shadow-claw-toast/shadow-claw-toast.js"),
        ]).catch(console.error);
      };
      if (typeof window !== "undefined" && "requestIdleCallback" in window) {
        (window as any).requestIdleCallback(loadDeferredComponents);
      } else {
        setTimeout(loadDeferredComponents, 200);
      }

      // Explicitly yield to the event loop to ensure Time to First Paint (TTFP)
      // fires before the heavy IndexedDB and Orchestrator init blocks the thread.
      await yieldToMain();

      if (!this.orchestrator) {
        this.orchestrator = new Orchestrator();
      }

      this.db = await this.orchestrator.init();
      await yieldToMain();

      // Initialize reactive app store wiring before child components rely on ready state.
      // We do this before setDB() so that components waiting on getDb() find a ready store.
      await orchestratorStore.init(this.db, this.orchestrator);
      setDB(this.db);
      await yieldToMain();

      await this.render();
      this.bindCallStageEvents();
      await yieldToMain();

      // Ensure initial route state matches persisted store state even when prerender
      // markup starts on a different page. On a fresh install (no persisted page),
      // trust the pre-rendered content instead of forcing to Chat — unless the
      // Pages sidebar is hidden, in which case we must redirect away from it.
      const hasAlternativeVisibleSidebar =
        !this.chatSidebarHidden ||
        !this.tasksSidebarHidden ||
        !this.filesSidebarHidden;

      const isCurrentPageHidden =
        (orchestratorStore.activePage === "pages" &&
          this.pagesSidebarHidden &&
          orchestratorStore.sidebarDefaultPage !== "pages" &&
          hasAlternativeVisibleSidebar) ||
        (orchestratorStore.activePage === "chat" && this.chatSidebarHidden) ||
        (orchestratorStore.activePage === "tasks" && this.tasksSidebarHidden) ||
        (orchestratorStore.activePage === "files" && this.filesSidebarHidden);

      if (orchestratorStore.hadPersistedActivePage && !isCurrentPageHidden) {
        showPage(
          this.shadowRoot,
          this,
          this.db,
          orchestratorStore,
          orchestratorStore.activePage,
          false,
        );
      } else if (isCurrentPageHidden) {
        showPage(
          this.shadowRoot,
          this,
          this.db,
          orchestratorStore,
          getDefaultSidebarPage(orchestratorStore, this),
          false,
        );
      } else {
        showPage(
          this.shadowRoot,
          this,
          this.db,
          orchestratorStore,
          orchestratorStore.activePage,
          false,
        );
      }

      await applyRouteFromCurrentLocation(
        this.shadowRoot,
        this,
        this.db,
        fileViewerStore,
        orchestratorStore,
        initialLocationUrl || new URL(window.location.href),
      );

      const currentUrl =
        initialLocationUrl ||
        (typeof window !== "undefined" && window.location?.href
          ? new URL(window.location.href)
          : null);

      if (currentUrl?.searchParams?.has("join")) {
        const { processJoinQueryParam } =
          await import("./utils/process-join-query-param.js");
        await processJoinQueryParam(
          window,
          this.shadowRoot,
          this,
          this.db,
          this.orchestrator,
          orchestratorStore,
        );
      }

      if (currentUrl?.searchParams?.has("peer")) {
        const { processPeerQueryParam } =
          await import("./utils/process-peer-query-param.js");
        await processPeerQueryParam(
          this.shadowRoot,
          this,
          this.db,
          this.orchestrator,
        );
      }

      if (
        currentUrl?.searchParams?.has("room") ||
        currentUrl?.searchParams?.has("host")
      ) {
        const { processRoomQueryParam } =
          await import("./utils/process-room-query-param.js");
        await processRoomQueryParam(
          window,
          this.shadowRoot,
          this,
          this.db,
          this.orchestrator,
          orchestratorStore,
        );
      }

      const runDeferredShares = async () => {
        if (!this.db) {
          return;
        }
        const { processPendingSharedPayloads } =
          await import("./utils/process-pending-shared-payloads.js");
        await processPendingSharedPayloads(
          window,
          this.shadowRoot,
          this,
          orchestratorStore,
          fileViewerStore,
          this.db,
          currentUrl || new URL(window.location.href),
        );
      };

      if (
        currentUrl?.searchParams?.has("share-target") ||
        (globalThis as any).__SHADOWCLAW_E2E_ENABLE__ === true
      ) {
        // In production, share-target URL param triggers immediate processing.
        // In E2E tests, always run eagerly so the conversation is visible before
        // waitForReady() resolves — requestIdleCallback fires too late for assertions.
        await runDeferredShares();
      } else if (
        typeof window !== "undefined" &&
        "requestIdleCallback" in window
      ) {
        (window as any).requestIdleCallback(() => {
          void runDeferredShares().catch(console.error);
        });
      } else {
        setTimeout(() => {
          void runDeferredShares().catch(console.error);
        }, 1000);
      }

      console.log("ShadowClaw UI initialized");

      // Ensure the active page's component is fully upgraded before revealing the host.
      // applyRouteFromCurrentLocation only awaits the component if the URL explicitly
      // matches its route. When the URL is `/`, the route parser returns null, so
      // applyRoute is skipped. Awaiting here guarantees we never reveal stale SSR
      // markup (like the default prerendered page) before the CSR component
      // takes over and clears it, even on root URL loads.
      if (typeof customElements !== "undefined") {
        await customElements.whenDefined(`shadow-claw-${this.currentPage}`);
      }

      if (this.currentPage === "pages") {
        const pagesComp = this.shadowRoot?.querySelector(
          "shadow-claw-pages",
        ) as any;
        if (
          pagesComp &&
          typeof pagesComp.renderSelectedPage === "function" &&
          !pagesComp.renderedKey
        ) {
          await pagesComp.renderSelectedPage();
        }
      }

      const { isMemoryStorageFallbackActive } =
        await import("../../storage/memory-storage.js");
      if (isMemoryStorageFallbackActive()) {
        const { showWarning } = await import("../../ui/toast.js");
        showWarning(
          "Private Browsing / Limited Storage: Operating in temporary in-memory mode. Files and changes will not persist across page reloads.",
          7000,
        );
      }

      // Signal that the UI and initial routing are fully ready.
      // clearBootPendingClass is called immediately after setReady() so that
      // sc-prerender-override is removed only AFTER applyRouteFromCurrentLocation
      // has fully completed (including any await pagesComp.renderSelectedPage())
      // — eliminating the race where initializeApp's finally block would remove
      // the class while CSR content was still async-loading.
      orchestratorStore.setReady();
    } finally {
      // Always clear the boot-pending class so the app is never permanently
      // hidden behind sc-prerender-override, even if init throws.
      clearBootPendingClass(document);
    }
  }

  disconnectedCallback() {
    super.disconnectedCallback();

    if (this.vmStatusCleanup) {
      this.vmStatusCleanup();
      this.vmStatusCleanup = null;
    }

    if (this.vmX11Cleanup) {
      this.vmX11Cleanup();
      this.vmX11Cleanup = null;
    }

    if (this.kioskCleanup) {
      this.kioskCleanup();
      this.kioskCleanup = null;
    }

    if (this._callAlerts) {
      this._callAlerts.dispose();
      this._callAlerts = null;
    }

    if (this.vmAudioCleanup) {
      this.vmAudioCleanup();
      this.vmAudioCleanup = null;
    }

    if (this.vmUsbCleanup) {
      this.vmUsbCleanup();
      this.vmUsbCleanup = null;
    }

    if (this.vmBluetoothCleanup) {
      this.vmBluetoothCleanup();
      this.vmBluetoothCleanup = null;
    }

    if (this.vmSerialCleanup) {
      this.vmSerialCleanup();
      this.vmSerialCleanup = null;
    }

    if (this.appLifecycleCleanup) {
      this.appLifecycleCleanup();
      this.appLifecycleCleanup = null;
    }

    if (this.terminalPlacementFrame !== null) {
      cancelAnimationFrame(this.terminalPlacementFrame);
      this.terminalPlacementFrame = null;
    }

    document.removeEventListener("shadow-claw-navigate", this.shadowClawNav);
    document.removeEventListener(
      "shadow-claw-call-start",
      this.handleCallStartEvent,
    );
    if (this._callStageEffectCleanup) {
      this._callStageEffectCleanup();
      this._callStageEffectCleanup = null;
    }

    if (this.popstateListener) {
      window.removeEventListener("popstate", this.popstateListener);
      window.removeEventListener("hashchange", this.popstateListener);
      this.popstateListener = null;
    }

    if (this.fallbackClickListenerAttached) {
      document.removeEventListener("click", this.fallbackClickListener);
      this.fallbackClickListenerAttached = false;
    }

    if (this.navigationListenerAttached) {
      const nav = (window as any).navigation;
      if (nav && typeof nav.removeEventListener === "function") {
        nav.removeEventListener("navigate", this.handleNavigationApiNavigate);
      }

      this.navigationListenerAttached = false;
    }
  }

  addCleanup(cb: () => void) {
    super.addCleanup(cb);
  }

  fallbackClickListener = (event: MouseEvent) => {
    if (typeof window === "undefined" || !window.location) {
      return;
    }

    const targetPath = getTargetPath(window.location, event);
    if (!targetPath) {
      return;
    }

    historyState(globalThis.history, targetPath, {
      replace: false,
      useTrailingSlash: false,
    });

    applyRouteFromCurrentLocation(
      this.shadowRoot,
      this,
      this.db,
      fileViewerStore,
      orchestratorStore,
      new URL(window.location.href),
    );
  };

  handleNavigationApiNavigate = (event: Event) => {
    const { parsedUrl, navigateEvent } = getRoute(this.db, event) ?? {};

    if (!parsedUrl || !navigateEvent) {
      return;
    }

    if (typeof navigateEvent.intercept === "function") {
      navigateEvent.intercept({
        scroll: "manual",
        focusReset: "manual",
        handler: async () => {
          await applyRouteFromCurrentLocation(
            this.shadowRoot,
            this,
            this.db,
            fileViewerStore,
            orchestratorStore,
            parsedUrl,
          );
        },
      });
    }
  };

  shadowClawNav = (event: Event): void => {
    if (!this.shadowRoot || !this.db) {
      return;
    }

    handleShadowClawNavigate(
      this.shadowRoot,
      this,
      this.db,
      fileViewerStore,
      orchestratorStore,
      event,
    );
  };

  async render() {
    bindEventListeners(
      window,
      document,
      this.shadowRoot,
      this,
      this.db,
      orchestratorStore,
      fileViewerStore,
      themeStore,
      new URL(window.location.href),
    );

    await loadPagesSidebarVisibilityPreference(
      this.shadowRoot,
      this,
      orchestratorStore,
      this.db,
    );

    if (this.db) {
      try {
        const { getConfig } = await import("../../db/get-config.js");
        const { isTruthyConfigValue } =
          await import("../../utils/parse-boolean-config.js");
        const { CONFIG_KEYS } = await import("../../config/config.js");
        const rawSplit = await getConfig(
          this.db,
          CONFIG_KEYS.CHAT_SPLIT_VIEW_ENABLED,
        );
        this.chatSplitViewEnabled = isTruthyConfigValue(rawSplit);
      } catch {
        this.chatSplitViewEnabled = false;
      }
    }

    const chatSplitHandle = this.shadowRoot?.querySelector(
      ".chat-split-resize-handle",
    );
    if (
      this.chatSplitViewEnabled &&
      !this.chatSidebarHidden &&
      this.shadowRoot &&
      chatSplitHandle instanceof HTMLElement
    ) {
      const { initChatSplitResize } =
        await import("./utils/init-chat-split-resize.js");
      await initChatSplitResize(
        this.shadowRoot,
        this,
        chatSplitHandle,
        this.db,
      );
    }

    this.terminalElement = document.createElement(
      "shadow-claw-terminal",
    ) as ShadowClawTerminal;
    if (this.terminalElement) {
      this.terminalElement.orchestrator = this.orchestrator;
    }

    updateTerminalToggle(
      this.shadowRoot,
      this.currentPage,
      this.terminalVisible,
      this.vmStatus,
    );

    scheduleTerminalPlacement(
      this.shadowRoot,
      this.currentPage,
      this.terminalElement,
      this.terminalVisible,
      this.terminalPlacementFrame,
    );

    syncPageHeaderMainVisibilityOverride(
      this.shadowRoot,
      this.headerMainCollapsedOverride,
    );

    updateHeaderMainToggle(this.shadowRoot, this.headerMainCollapsedOverride);

    updateActivityLogToggleVisibility(
      this.shadowRoot,
      this.currentPage,
      orchestratorStore.activityLog.length,
    );

    const vmStatusListener = (status: VMStatus) => {
      this.vmStatus = status;

      updateTerminalToggle(
        this.shadowRoot,
        this.currentPage,
        this.terminalVisible,
        this.vmStatus,
      );
    };

    this.vmStatus = this.orchestrator.vmStatus || this.vmStatus;

    updateTerminalToggle(
      this.shadowRoot,
      this.currentPage,
      this.terminalVisible,
      this.vmStatus,
    );

    this.orchestrator.events.on?.("vm-status", vmStatusListener);

    this.vmStatusCleanup = () => {
      this.orchestrator.events.off?.("vm-status", vmStatusListener);
    };

    const vmAudioListener = (payload: VMAudioConnectionPayload) => {
      handleOrchestratorAudioConnection(payload);
    };

    this.orchestrator.events.on?.("vm-audio-connection", vmAudioListener);
    this.vmAudioCleanup = () => {
      this.orchestrator.events.off?.("vm-audio-connection", vmAudioListener);
      disposeActiveVmAudioConnection();
    };

    const vmUsbListener = (payload: VMUsbConnectionPayload) => {
      handleOrchestratorUsbConnection(payload);
    };

    this.orchestrator.events.on?.("vm-usb-connection", vmUsbListener);
    this.vmUsbCleanup = () => {
      this.orchestrator.events.off?.("vm-usb-connection", vmUsbListener);
      disposeActiveVmUsbConnection();
    };

    const vmBluetoothListener = (payload: VMBluetoothConnectionPayload) => {
      const host = handleOrchestratorBluetoothConnection(payload);
      if (host && this.db && CONFIG_KEYS.VM_BLUETOOTH_SERVICES) {
        void getConfig(this.db, CONFIG_KEYS.VM_BLUETOOTH_SERVICES)
          .then((raw) => {
            if (typeof raw === "string" && raw.trim()) {
              getSharedVmBluetoothHost().setCustomServices(raw);
            }
          })
          .catch(() => {});
      }
    };

    this.orchestrator.events.on?.(
      "vm-bluetooth-connection",
      vmBluetoothListener,
    );
    this.vmBluetoothCleanup = () => {
      this.orchestrator.events.off?.(
        "vm-bluetooth-connection",
        vmBluetoothListener,
      );
      disposeActiveVmBluetoothConnection();
    };

    const vmSerialListener = (payload: VMSerialConnectionPayload) => {
      handleOrchestratorSerialConnection(payload);
    };

    this.orchestrator.events.on?.("vm-serial-connection", vmSerialListener);
    this.vmSerialCleanup = () => {
      this.orchestrator.events.off?.("vm-serial-connection", vmSerialListener);
      disposeActiveVmSerialConnection();
    };

    const readStoredKeyboardOverrides =
      async (): Promise<X11KeyboardRuntimeOverrides> => {
        if (!this.db) {
          return {};
        }
        const safeGet = (key: string) =>
          getConfig(this.db!, key).catch(() => undefined);
        const [virtualKeyboard, showToggleButton, showToolbar, layout] =
          await Promise.all([
            safeGet(CONFIG_KEYS.VM_X11_KEYBOARD_MODE),
            safeGet(CONFIG_KEYS.VM_X11_KEYBOARD_TOGGLE_BUTTON),
            safeGet(CONFIG_KEYS.VM_X11_KEYBOARD_TOOLBAR),
            safeGet(CONFIG_KEYS.VM_X11_KEYBOARD_LAYOUT),
          ]);
        return {
          virtualKeyboard:
            typeof virtualKeyboard === "string" ? virtualKeyboard : undefined,
          showToggleButton:
            typeof showToggleButton === "string" ? showToggleButton : undefined,
          showToolbar:
            typeof showToolbar === "string" ? showToolbar : undefined,
          layout: typeof layout === "string" ? layout : undefined,
        };
      };

    const vmX11Listener = (payload: VMX11ConnectionPayload) => {
      const launcher = buildX11Launcher({
        store: orchestratorStore,
        events: this.orchestrator.events,
        requestDialog: (options) =>
          requestDialog(document, this.shadowRoot, options),
        openTerminal: () => {
          this.terminalVisible = true;
          scheduleTerminalPlacement(
            this.shadowRoot,
            this.currentPage,
            this.terminalElement,
            this.terminalVisible,
            this.terminalPlacementFrame,
          );
          updateTerminalToggle(
            this.shadowRoot,
            this.currentPage,
            this.terminalVisible,
            this.vmStatus,
          );
        },
        sendTerminalInput: (data) => sendTerminalInput(this.orchestrator, data),
        showIcons:
          orchestratorStore.webvmConfig?.display.launcher.showIcons ?? true,
      });
      void Promise.all([
        this.db
          ? getConfig(this.db, CONFIG_KEYS.VM_X11_BACKDROP).catch(
              () => undefined,
            )
          : Promise.resolve(undefined),
        readStoredKeyboardOverrides(),
      ])
        .then(([backdropRaw, keyboardOverrides]) =>
          handleOrchestratorX11Connection(
            this.shadowRoot,
            payload,
            undefined,
            parseBooleanConfig(backdropRaw) === true,
            buildX11KioskConfig(
              orchestratorStore.webvmConfig,
              orchestratorStore.kioskActive,
            ),
            {
              dragAndDropConfig:
                orchestratorStore.webvmConfig?.display.dragAndDrop ?? null,
              keyboardConfig: resolveEffectiveX11KeyboardConfig(
                orchestratorStore.webvmConfig?.display.keyboard,
                keyboardOverrides,
              ),
              stageFilesHandler: (opts) =>
                orchestratorStore.stageFilesToVM(opts),
              launcher: {
                handler: launcher.handler,
                options: launcher.options,
              },
            },
          ),
        )
        .catch((err) => {
          console.warn("[WebVM] Failed to attach X11 connection:", err);
        });
    };

    const vmX11BackdropListener = (payload?: { enabled?: boolean }) => {
      const x11Host = this.shadowRoot?.querySelector(
        "shadow-claw-x11-window",
      ) as { setBackdropEnabled?: (enabled: boolean) => void } | null;
      x11Host?.setBackdropEnabled?.(Boolean(payload?.enabled));
    };

    const vmX11KeyboardListener = (payload?: {
      overrides?: X11KeyboardRuntimeOverrides;
    }) => {
      const x11Host = this.shadowRoot?.querySelector(
        "shadow-claw-x11-window",
      ) as {
        setKeyboardConfig?: (cfg: NormalizedWebVMKeyboard | null) => void;
      } | null;
      if (!x11Host) {
        return;
      }
      const effective = resolveEffectiveX11KeyboardConfig(
        orchestratorStore.webvmConfig?.display.keyboard,
        payload?.overrides,
      );
      x11Host.setKeyboardConfig?.(effective);
    };

    const vmX11KeyboardToggleListener = (payload?: {
      onResult?: (open: boolean) => void;
    }) => {
      const x11Host = this.shadowRoot?.querySelector(
        "shadow-claw-x11-window",
      ) as {
        hasOpenNormalWindow?: () => boolean;
        toggleVirtualKeyboard?: () => boolean;
      } | null;
      if (x11Host?.hasOpenNormalWindow?.()) {
        const open = Boolean(x11Host.toggleVirtualKeyboard?.());
        payload?.onResult?.(open);
      }
    };

    const vmX11RequestListener = (payload?: any) => {
      handleOrchestratorX11Request(this.shadowRoot, this.orchestrator, payload);
    };

    this.orchestrator.events.on?.("vm-x11-connection", vmX11Listener);
    this.orchestrator.events.on?.(
      "vm-x11-backdrop-change",
      vmX11BackdropListener,
    );
    this.orchestrator.events.on?.(
      "vm-x11-keyboard-change",
      vmX11KeyboardListener,
    );
    this.orchestrator.events.on?.(
      "vm-x11-keyboard-toggle",
      vmX11KeyboardToggleListener,
    );
    this.orchestrator.events.on?.("vm-x11-request", vmX11RequestListener);

    this.vmX11Cleanup = () => {
      this.orchestrator.events.off?.("vm-x11-connection", vmX11Listener);
      this.orchestrator.events.off?.(
        "vm-x11-backdrop-change",
        vmX11BackdropListener,
      );
      this.orchestrator.events.off?.(
        "vm-x11-keyboard-change",
        vmX11KeyboardListener,
      );
      this.orchestrator.events.off?.(
        "vm-x11-keyboard-toggle",
        vmX11KeyboardToggleListener,
      );
      this.orchestrator.events.off?.("vm-x11-request", vmX11RequestListener);
    };

    // Bridge worker tool events to UI actions.
    this.orchestrator.events.on("open-file", (payload: OpenFilePayload) =>
      handleOrchestratorOpenFile(
        this.db,
        orchestratorStore,
        fileViewerStore,
        payload,
      ),
    );

    this.orchestrator.events.on(
      "provider-help",
      (payload: {
        providerId: string;
        reason?: string;
        helpType?: ProviderHelpType;
      }) => handleOrchestratorProviderHelp(document, this.shadowRoot, payload),
    );

    this.orchestrator.events.on("room-invite", (invite: RoomInvitePayload) =>
      handleOrchestratorRoomInvite(
        document,
        this.shadowRoot,
        this,
        this.db,
        orchestratorStore,
        invite,
      ),
    );

    this.orchestrator.events.on(
      "ask-user",
      (payload: {
        id: string;
        groupId: string;
        question: string;
        options?: string[];
      }) => handleOrchestratorAskUser(document, this.shadowRoot, this, payload),
    );

    // React to store changes using effect()
    setupEffects(this.shadowRoot, this, this.db, orchestratorStore);

    if (orchestratorStore.webvmConfig?.enabled && this.shadowRoot) {
      this.kioskCleanup = setupKioskController({
        host: this,
        shadowRoot: this.shadowRoot,
        orchestrator: this.orchestrator,
        orchestratorStore,
        getTerminalElement: () => this.terminalElement,
        openTerminal: () => {
          this.terminalVisible = true;
          scheduleTerminalPlacement(
            this.shadowRoot,
            this.currentPage,
            this.terminalElement,
            this.terminalVisible,
            this.terminalPlacementFrame,
          );
          updateTerminalToggle(
            this.shadowRoot,
            this.currentPage,
            this.terminalVisible,
            this.vmStatus,
          );
        },
        closeTerminal: () => {
          this.terminalVisible = false;
          scheduleTerminalPlacement(
            this.shadowRoot,
            this.currentPage,
            this.terminalElement,
            this.terminalVisible,
            this.terminalPlacementFrame,
          );
        },
        resetDataDisk: () => resetVMUnkernelDataDisk(this.orchestrator),
      });
    }
  }

  async requestDialog(options: AppDialogOptions): Promise<boolean> {
    return requestDialog(document, this.shadowRoot, options);
  }

  private ensureCallManager(): PeerMediaManager | null {
    const peerChannel = this.orchestrator?.peerjs;
    if (!peerChannel) {
      return null;
    }
    if (
      this._callManager &&
      (this._callManager as any)._boundPeerChannel === peerChannel
    ) {
      return this._callManager;
    }

    const mgr = getPeerMediaManager({
      transport: {
        get localPeerId() {
          return peerChannel.myPeerId || "";
        },
        sendNotification: (peerId, method, params) =>
          peerChannel.sendCallNotification(peerId, method, params),
        callPeer: (peerId, stream, metadata) =>
          peerChannel.callPeerMedia(peerId, stream, metadata),
      },
    });
    if (!mgr) {
      return null;
    }
    (mgr as any)._boundPeerChannel = peerChannel;
    this._callManager = mgr;
    this._callAlerts ??= new CallAlertController();
    (this.orchestrator as any).peerMedia = mgr;

    peerChannel.setCallNotificationHandler?.((from, method, params) => {
      mgr.handleCallNotification(from, method, params);
      this.syncCallStageSnapshot(mgr.getSnapshot());
    });
    peerChannel.setIncomingMediaCallHandler?.((call) => {
      mgr.handleIncomingMediaConnection(call);
      this.syncCallStageSnapshot(mgr.getSnapshot());
    });

    this._callStageEffectCleanup?.();
    this._callStageEffectCleanup = effect(() => {
      this.syncCallStageSnapshot(mgr.stateSignal.get());
    });

    return mgr;
  }

  private handleCallStartEvent = async (event: Event) => {
    const detail = (event as CustomEvent).detail as {
      groupId?: string;
      kind?: "audio" | "video" | "screen";
    };
    const groupId = detail?.groupId || orchestratorStore.activeGroupId;
    const kind = detail?.kind || "audio";
    const peerChannel = this.orchestrator?.peerjs;
    if (!peerChannel || !groupId) {
      return;
    }

    const mgr = this.ensureCallManager();
    if (!mgr) {
      return;
    }

    let targetPeerIds: string[] = [];
    if (groupId.startsWith("peer:")) {
      targetPeerIds = [groupId.slice("peer:".length)];
    } else if (groupId.startsWith("room:")) {
      const roomId = groupId.slice("room:".length);
      const members =
        this.orchestrator.roomManager
          ?.get?.(roomId)
          ?.members?.map((m) => m.peerId)
          .filter((id) => id && id !== peerChannel.myPeerId) ?? [];
      targetPeerIds =
        members.length > 0
          ? members
          : (peerChannel.connectedPeersSignal?.get?.() ?? []);
    } else {
      targetPeerIds = peerChannel.connectedPeersSignal?.get?.() ?? [];
    }
    if (targetPeerIds.length === 0) {
      return;
    }

    await mgr.initiateCall({ scope: groupId, targetPeerIds, kind });
  };

  private bindCallStageEvents(): void {
    document.addEventListener(
      "shadow-claw-call-start",
      this.handleCallStartEvent,
    );
    this.ensureCallManager();
    const stage = this.shadowRoot?.querySelector(
      "shadow-claw-call-stage",
    ) as ShadowClawCallStage | null;
    if (!stage || (stage as any)._callStageBound) {
      return;
    }
    (stage as any)._callStageBound = true;

    const getMgr = () => this.ensureCallManager() ?? getPeerMediaManager();

    stage.addEventListener("call-accept", async (e) => {
      const { callId, kind } = (e as CustomEvent).detail;
      const mgr = getMgr();
      if (!mgr || mgr.getSnapshot().status === "idle") return;
      await mgr.acceptCall(callId, kind);
    });
    stage.addEventListener("call-decline", (e) => {
      const { callId } = (e as CustomEvent).detail;
      const mgr = getMgr();
      if (!mgr || mgr.getSnapshot().status === "idle") return;
      mgr.declineCall(callId);
    });
    stage.addEventListener("call-toggle-audio", () => {
      const mgr = getMgr();
      if (!mgr || mgr.getSnapshot().status === "idle") return;
      mgr.toggleAudioMute();
    });
    stage.addEventListener("call-toggle-video", () => {
      const mgr = getMgr();
      if (!mgr || mgr.getSnapshot().status === "idle") return;
      mgr.toggleVideoMute();
    });
    stage.addEventListener("call-toggle-screen", async () => {
      const mgr = getMgr();
      if (!mgr || mgr.getSnapshot().status === "idle") return;
      if (mgr.getSnapshot().screenSharing) {
        mgr.stopScreenShare();
      } else {
        await mgr.startScreenShare();
      }
    });
    stage.addEventListener("call-toggle-remote-audio", () => {
      const mgr = getMgr();
      if (!mgr || mgr.getSnapshot().status === "idle") return;
      mgr.setRemoteAudioMuted(!mgr.getSnapshot().remoteAudioMuted);
    });
    stage.addEventListener("call-hangup", () => {
      const mgr = getMgr();
      if (!mgr || mgr.getSnapshot().status === "idle") return;
      mgr.hangup();
    });
  }

  private syncCallStageSnapshot(
    snapshot: ReturnType<
      NonNullable<ReturnType<typeof getPeerMediaManager>>["getSnapshot"]
    >,
  ): void {
    this._callAlerts ??= new CallAlertController();
    this._callAlerts.handleSnapshot(snapshot);
    const stage = this.shadowRoot?.querySelector(
      "shadow-claw-call-stage",
    ) as ShadowClawCallStage | null;
    if (stage) {
      stage.snapshot = snapshot;
    }
  }
}

defineElement(elementName, ShadowClaw);
