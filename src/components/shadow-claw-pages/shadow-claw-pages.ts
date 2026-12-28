import { Signal } from "signal-polyfill";

import { effect } from "../../core/effect.js";

import { splitFrontmatter } from "../../utils/frontmatter.js";
import { resolvePageScriptDependencies } from "../../utils/resolve-page-script-dependencies.js";
import { formatSeoTitle } from "../../utils/seo.js";
import { getSiteConfigSeoSettings } from "../../storage/static-main-site.js";
import { CONFIG_KEYS } from "../../config/config.js";

import {
  applyBasePath,
  buildRoutePath,
  getFileRouteDirPath,
  isFeedRoute,
  isPossibleAppRoute,
  resolveHrefAgainstRoute,
} from "../../core/app-routes.js";

import { getDb } from "../../db/db.js";
import { getConfig } from "../../db/get-config.js";
import {
  getApprovedCustomElementScriptDescriptors,
  isAllowedCustomElement,
  isApprovedScript,
  loadApprovedCustomElementScript,
} from "../../security/custom-element-security.js";

import {
  setSanitizedHtml,
  setTrustedSrcdoc,
} from "../../security/trusted-types.js";

import { readGroupFile } from "../../storage/read-group-file.js";
import { getStaticPageContent } from "../../storage/static-main-site.js";
import { writeGroupFile } from "../../storage/write-group-file.js";
import { fileViewerStore } from "../../stores/file-viewer.js";
import { orchestratorStore } from "../../stores/orchestrator.js";
import { toolsStore } from "../../stores/tools.js";

import { showError, showSuccess } from "../../ui/toast.js";
import { getIframeThemeStylesheetLink } from "../../ui/iframe-theme.js";
import { getSiteConfig } from "../../utils/site-config.js";
import {
  extractBlueskyPostRefFromFrontmatter,
  isBlueskySiteEnabled,
  normalizeBlueskySiteConfig,
} from "../../utils/bluesky-config.js";
import { ensureComponentLoaded } from "../shadow-claw/utils/load-component.js";

import {
  getNamespacedItem,
  removeNamespacedItem,
  setNamespacedItem,
} from "../../utils/namespaced-storage.js";

import { announcePageChange } from "./utils/announce-page-change.js";
import { buildHtmlPageSrcdoc } from "./utils/build-html-page-srcdoc.js";
import { calculatePaginationDisabledState } from "./utils/calculate-pagination-disabled-state.js";
import { confirmRemoveAllPages } from "./utils/confirm-remove-all-pages.js";
import { handleStorageProxyMessage } from "./utils/dispatch-storage-proxy-command.js";
import { ensurePreviewIframe } from "./utils/ensure-preview-iframe.js";
import { fetchAutoRefreshInterval } from "./utils/fetch-auto-refresh-interval.js";
import { focusPageScrollContainer } from "./utils/focus-page-scroll-container.js";
import { getSelectedPageIndex } from "./utils/get-selected-page-index.js";
import { groupPagesByGroup } from "./utils/group-pages-by-group.js";
import { handleAnchorNavigation } from "./utils/handle-anchor-navigation.js";
import { handleAutoRefreshConfigEvent } from "./utils/handle-auto-refresh-config-event.js";
import { handleFileSavedEvent } from "./utils/handle-file-saved-event.js";
import {
  handleKeyDownNavigation,
  type KeyNavigationState,
} from "./utils/handle-key-down-navigation.js";
import { handleMouseDownGesture } from "./utils/handle-mouse-down-gesture.js";
import { handleMouseUpGesture } from "./utils/handle-mouse-up-gesture.js";
import { handlePageReorder } from "./utils/handle-page-reorder.js";
import { handleTouchEndGesture } from "./utils/handle-touch-end-gesture.js";
import { handleTouchStartGesture } from "./utils/handle-touch-start-gesture.js";
import { handleVisibilityStateChange } from "./utils/handle-visibility-state-change.js";
import { handleWindowFocusEvent } from "./utils/handle-window-focus-event.js";
import { IframeBroadcastProxy } from "./utils/iframe-broadcast-proxy.js";
import { isNavigationSuppressed } from "./utils/is-navigation-suppressed.js";
import { isHtmlPath, isMarkdownPath } from "./utils/page-file-types.js";
import { shouldPageRenderInIframe } from "./utils/should-page-render-in-iframe.js";
import { pageRefKey } from "./utils/page-ref-key.js";
import { parseIframeMessage } from "./utils/parse-iframe-message.js";
import { readImageAsDataUrl } from "./utils/read-image-as-data-url.js";
import { removePreviewIframe } from "./utils/remove-preview-iframe.js";
import { requestConfirmation } from "./utils/request-confirmation.js";
import { resolveFrontmatterToggle } from "./utils/resolve-frontmatter-toggle.js";
import { renderOkfBadgesElement } from "./utils/render-okf-badges.js";
import { resolveMarkdownImages } from "./utils/resolve-markdown-images.js";
import { resolveWorkspaceLinkPath } from "./utils/resolve-workspace-link-path.js";
import { rewriteWorkspacePreviewHtml } from "./utils/rewrite-workspace-preview-html.js";
import { shouldRunAutoRefresh } from "./utils/should-run-auto-refresh.js";
import { syncIframeTheme } from "./utils/sync-iframe-theme.js";
import { toggleSidebarState } from "./utils/toggle-sidebar-state.js";

import {
  navigateTopLevelPreviewLink,
  tryDispatchKioskEnterRequest as dispatchKioskEnterRequest,
} from "../common/navigate-preview-link.js";
import ShadowClawElement, { defineElement } from "../shadow-claw-element.js";

import type { Config } from "dompurify";

import type {
  GroupMeta,
  SavedPageRef,
  ShadowClawDatabase,
} from "../../db/types.js";

import "../common/shadow-claw-page-header-action-button/shadow-claw-page-header-action-button.js";
import "../shadow-claw-page-header/shadow-claw-page-header.js";

import shadowClawPagesStyles from "./shadow-claw-pages.css" with { type: "css" };
import shadowClawPagesTemplate from "./shadow-claw-pages.html" with { type: "html" };

const previewSanitizeOptions: Config = {
  // Allow blob URLs for locally resolved OPFS preview assets.
  ALLOWED_URI_REGEXP:
    /^(?:(?:https?|mailto|ftp|tel|file|blob|data):|[^a-z]|[a-z+.\-]+(?:[^a-z+.\-:]|$))/i,
  ADD_TAGS: ["iframe", "figure", "figcaption", "script"],
  CUSTOM_ELEMENT_HANDLING: {
    tagNameCheck: (tagName: string) => isAllowedCustomElement(tagName),
    attributeNameCheck: () => true,
    allowCustomizedBuiltInElements: false,
  },
  ADD_ATTR: [
    "allow",
    "allowfullscreen",
    "frameborder",
    "scrolling",
    "referrerpolicy",
    "loading",
    "src",
    "type",
    "async",
    "defer",
  ],
};

const elementName = "shadow-claw-pages";

function matchesPagePath(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  if (!a || !b) return false;
  if (a === b) return true;
  const cleanA = a.replace(/^\/+/, "").replace(/^pages\/[^/]+\//, "");
  const cleanB = b.replace(/^\/+/, "").replace(/^pages\/[^/]+\//, "");
  return cleanA === cleanB;
}

export class ShadowClawPages extends ShadowClawElement {
  static styles = shadowClawPagesStyles;
  static template = shadowClawPagesTemplate;

  autoRefreshIntervalSec: number = 0;
  autoRefreshTimer: ReturnType<typeof setInterval> | null = null;

  broadcastProxy: IframeBroadcastProxy | null = null;
  db: ShadowClawDatabase | null = null;
  draggedPageIndex: number | null = null;
  isMouseDown: boolean = false;
  keyNavState: KeyNavigationState = {
    lastNavigationTime: 0,
    lastDirection: null,
  };
  mouseStartTime: number = 0;
  mouseStartX: number = 0;
  mouseStartY: number = 0;
  navFadeTimer: ReturnType<typeof setTimeout> | null = null;
  pageFrontmatter = new Signal.State<Record<string, any> | null>(null);
  previewFrameWindow: Window | null = null;
  renderToken: number = 0;
  sidebarOpen: boolean = false;
  themeObserver: MutationObserver | null = null;
  touchStartTime: number = 0;
  touchStartX: number = 0;
  touchStartY: number = 0;

  private dsdInitialPath: string | null = null;
  private dsdInitialHtml: string | null = null;
  private isPageLoading: boolean = false;
  private pendingLoadKey: string | null = null;
  private pendingScrollContainerFocus: boolean = false;
  private renderedContent: string | null = null;
  private renderedFrontmatterToggle: boolean | null = null;
  private renderedKey: string | null = null;
  private routingReady: boolean = false;

  constructor() {
    super();
  }

  async connectedCallback() {
    const root = this.shadowRoot;
    if (!root) {
      throw new Error("shadowRoot not found");
    }
    this.ensureThemeStylesheet();
    this.ensureTerminalSlot();
    this.dispatchTerminalSlotReady();
    // Use the authoritative class set synchronously by theme-init.ts rather
    // than re-reading localStorage directly. theme-init.ts applies a
    // null → __PRERENDER_MAIN_MEMORY__ fallback that a plain
    // `localStorage.getItem(...) === "true"` check would miss (it would return
    // false when the key was never explicitly stored). The sc-prerender-override
    // class on <html> is the single canonical signal for whether SSR content
    // should be suppressed, so reading it here keeps the two in lockstep.
    const isOverride = document.documentElement.classList.contains(
      "sc-prerender-override",
    );

    if (isOverride) {
      const rendered = root.querySelector("[data-pages-rendered]");
      if (rendered instanceof HTMLElement) {
        rendered.hidden = true;
        rendered.textContent = "";
      }
    } else {
      const rendered = root.querySelector("[data-pages-rendered]");
      const initialPathAttr =
        rendered instanceof HTMLElement
          ? rendered.getAttribute("data-initial-path")?.trim()
          : null;
      const dsdSelected = root
        .querySelector("[data-pages-dropdown-selected]")
        ?.textContent?.trim();

      if (initialPathAttr) {
        this.dsdInitialPath = initialPathAttr;
      } else if (dsdSelected && dsdSelected !== "Select a page...") {
        this.dsdInitialPath = dsdSelected;
      }
      if (rendered instanceof HTMLElement && rendered.innerHTML.trim()) {
        this.dsdInitialHtml = rendered.innerHTML;
        if (
          isBlueskySiteEnabled(getSiteConfig()) &&
          rendered.querySelector("shadow-claw-bluesky-thread")
        ) {
          void ensureComponentLoaded("bluesky-thread");
        }
      }
    }

    this.db = await getDb();

    await orchestratorStore.whenInitialized;

    this.broadcastProxy = new IframeBroadcastProxy(
      () =>
        this.previewFrameWindow ||
        (
          this.shadowRoot?.querySelector(
            "[data-pages-iframe]",
          ) as HTMLIFrameElement
        )?.contentWindow ||
        null,
    );

    window.addEventListener("message", this.handleIframeMessage);
    document.addEventListener("visibilitychange", this.handleVisibilityChange);
    window.addEventListener("focus", this.handleWindowFocus);
    window.addEventListener(
      "shadow-claw-pages-auto-refresh-change",
      this.handleAutoRefreshConfigChange,
    );
    document.addEventListener("shadow-claw-file-saved", this.handleFileSaved);
    document.addEventListener("keydown", this.handleKeyDown);

    root.removeEventListener("click", this.handleRootClick);
    root.addEventListener("click", this.handleRootClick);

    const viewer = root.querySelector(".pages__viewer");
    const viewerScroll = root.querySelector(".pages__viewer-scroll");
    const handleViewerInteraction = () => {
      this.showNavButtonsTemporarily(2000);
    };

    if (viewer instanceof HTMLElement) {
      viewer.addEventListener("pointermove", handleViewerInteraction, {
        passive: true,
      });
      viewer.addEventListener("pointerdown", handleViewerInteraction, {
        passive: true,
      });
      viewer.addEventListener("touchstart", handleViewerInteraction, {
        passive: true,
      });
      viewer.addEventListener("touchstart", this.handleTouchStart, {
        passive: true,
      });
      viewer.addEventListener("touchend", this.handleTouchEnd, {
        passive: true,
      });
      viewer.addEventListener("mousedown", this.handleMouseDown, {
        passive: true,
      });
      viewer.addEventListener("mouseup", this.handleMouseUp, {
        passive: true,
      });
      viewer.addEventListener("click", handleViewerInteraction, {
        passive: true,
      });
      viewer.addEventListener("focusin", handleViewerInteraction, {
        passive: true,
      });
    }

    if (viewerScroll instanceof HTMLElement) {
      viewerScroll.addEventListener("scroll", handleViewerInteraction, {
        passive: true,
      });
    }

    const toggleBtn = root.querySelector("[data-pages-sidebar-toggle]");
    if (toggleBtn) {
      toggleBtn.addEventListener("click", () => {
        this.toggleSidebar();
      });
    }

    const removeAllBtn = root.querySelector(".pages__remove-all-btn");
    if (removeAllBtn) {
      removeAllBtn.addEventListener("click", () => {
        void this.handleRemoveAll();
      });
    }

    const prevBtn = root.querySelector("[data-pages-prev]");
    if (prevBtn) {
      prevBtn.addEventListener("click", () => {
        this.goToPreviousPage();
      });
    }

    const nextBtn = root.querySelector("[data-pages-next]");
    if (nextBtn) {
      nextBtn.addEventListener("click", () => {
        this.goToNextPage();
      });
    }

    this.toggleSidebar(this.sidebarOpen);

    this.setupEffects();

    this.themeObserver = new MutationObserver((mutations) => {
      for (const m of mutations) {
        if (m.type === "attributes" && m.attributeName === "class") {
          this.syncIframeTheme();
        }
      }
    });
    this.themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class"],
    });

    // Wait for the parent ShadowClaw to finish URL routing before allowing
    // the effect to trigger page renders. Without this gate the effect fires
    // immediately with the store's default (pre-rendered) pinned page, causing
    // a one-frame flash of SSR content before the URL-requested page loads.
    await orchestratorStore.whenReady;
    this.routingReady = true;
    void this.renderSelectedPage();
    void this.setupAutoRefreshTimer();
  }

  disconnectedCallback() {
    this.shadowRoot?.removeEventListener("click", this.handleRootClick);
    this.renderedKey = null;
    this.renderedContent = null;
    this.renderedFrontmatterToggle = null;
    this.dsdInitialPath = null;
    this.pendingLoadKey = null;
    this.pendingScrollContainerFocus = false;
    this.setLoadingState(false);

    if (this.themeObserver) {
      this.themeObserver.disconnect();
      this.themeObserver = null;
    }

    if (this.navFadeTimer !== null) {
      clearTimeout(this.navFadeTimer);
      this.navFadeTimer = null;
    }
    if (this.autoRefreshTimer !== null) {
      clearInterval(this.autoRefreshTimer);
      this.autoRefreshTimer = null;
    }
    window.removeEventListener("message", this.handleIframeMessage);
    document.removeEventListener(
      "visibilitychange",
      this.handleVisibilityChange,
    );
    window.removeEventListener("focus", this.handleWindowFocus);
    window.removeEventListener(
      "shadow-claw-pages-auto-refresh-change",
      this.handleAutoRefreshConfigChange,
    );
    document.removeEventListener(
      "shadow-claw-file-saved",
      this.handleFileSaved,
    );
    document.removeEventListener("keydown", this.handleKeyDown);
    this.keyNavState = { lastNavigationTime: 0, lastDirection: null };
    this.broadcastProxy?.dispose();
    this.broadcastProxy = null;
    this.previewFrameWindow = null;
    super.disconnectedCallback?.();
  }

  ensureTerminalSlot() {
    const root = this.shadowRoot;
    if (!root) {
      return;
    }

    if (root.querySelector("[data-terminal-slot]")) {
      return;
    }

    const slot = document.createElement("div");
    slot.className = "pages__terminal-slot";
    slot.setAttribute("data-terminal-slot", "");
    slot.setAttribute("hidden", "hidden");

    const content = root.querySelector(".pages__content");
    if (content?.parentNode) {
      content.parentNode.insertBefore(slot, content);
    } else {
      root.appendChild(slot);
    }
  }

  dispatchTerminalSlotReady() {
    this.dispatchEvent(
      new CustomEvent("shadow-claw-terminal-slot-ready", {
        bubbles: true,
        composed: true,
      }),
    );
  }

  announcePageChange(page: SavedPageRef) {
    const root = this.shadowRoot;
    if (!root) {
      return;
    }
    const announcer = root.querySelector("[data-pages-announcer]");
    if (announcer instanceof HTMLElement) {
      const fm = this.pageFrontmatter.get();
      announcePageChange(page, fm?.title, announcer);
    }
  }

  goToNextPage() {
    const pages = orchestratorStore.pages;
    const index = getSelectedPageIndex(this.selectedPage, pages);
    if (index >= 0 && index < pages.length - 1) {
      this.navigateToPage(pages[index + 1]);
    }
  }

  goToPreviousPage() {
    const pages = orchestratorStore.pages;
    const index = getSelectedPageIndex(this.selectedPage, pages);
    if (index > 0) {
      this.navigateToPage(pages[index - 1]);
    }
  }

  handleAnchorNavigation(anchor: string): boolean {
    const root = this.shadowRoot;
    if (!root) {
      return false;
    }

    const rendered = root.querySelector(
      "[data-pages-rendered]",
    ) as HTMLElement | null;
    const iframe = root.querySelector(
      "[data-pages-iframe]",
    ) as HTMLIFrameElement | null;
    return handleAnchorNavigation(anchor, rendered, iframe);
  }

  handleAutoRefreshConfigChange = (event: Event) => {
    const interval = handleAutoRefreshConfigEvent(event);
    if (interval !== null) {
      this.autoRefreshIntervalSec = interval;
    }
    void this.setupAutoRefreshTimer();
  };

  handleFileSaved = (event: Event) => {
    if (handleFileSavedEvent(event, this.selectedPage)) {
      void this.renderSelectedPage();
    }
  };

  private handleRootClick = (event: Event): void => {
    const root = this.shadowRoot;
    if (!root) {
      return;
    }

    const dropdown = root.querySelector("[data-pages-dropdown]");
    if (dropdown instanceof HTMLDetailsElement && dropdown.open) {
      const target = event.target as HTMLElement;
      const toggleBtn = root.querySelector("[data-pages-sidebar-toggle]");
      if (
        !dropdown.contains(target) &&
        (!toggleBtn || !toggleBtn.contains(target))
      ) {
        dropdown.removeAttribute("open");
      }
    }

    if (
      event instanceof MouseEvent &&
      (event.button !== 0 ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        event.altKey)
    ) {
      return;
    }

    const path =
      typeof event.composedPath === "function" ? event.composedPath() : [];
    const anchor = (path.find(
      (node): node is HTMLAnchorElement => node instanceof HTMLAnchorElement,
    ) ??
      (event.target instanceof Element
        ? event.target.closest("a[href]")
        : null)) as HTMLAnchorElement | null;
    if (!anchor) {
      return;
    }

    const href = anchor.getAttribute("href");
    if (!href) {
      return;
    }

    try {
      const resolved = new URL(href, window.location.href);
      if (
        this.tryDispatchKioskEnterRequest(resolved, href.trim().startsWith("?"))
      ) {
        event.preventDefault();
      }
    } catch {
      // Ignore invalid URLs
    }
  };

  private tryDispatchKioskEnterRequest(
    resolved: URL,
    queryOnly = false,
  ): boolean {
    return dispatchKioskEnterRequest(
      this,
      resolved,
      queryOnly,
      orchestratorStore.webvmConfig,
    );
  }

  handleIframeMessage = (event: MessageEvent) => {
    const msg = parseIframeMessage(event.data);
    if (!msg) {
      return;
    }

    if (msg.kind === "broadcast-result") {
      this.broadcastProxy?.handleResultFromIframe(
        event.source as WindowProxy,
        msg.channel,
        msg.payload,
      );
      return;
    }

    if (msg.kind === "storage-proxy") {
      if (this.previewFrameWindow && event.source !== this.previewFrameWindow) {
        return;
      }

      const pageKey = this.selectedPage?.path || "__default__";
      void handleStorageProxyMessage(
        event.source as WindowProxy,
        msg.requestId,
        msg.method,
        msg.args,
        pageKey,
      );
      return;
    }

    if (msg.kind === "swipe") {
      if (this.previewFrameWindow && event.source !== this.previewFrameWindow) {
        return;
      }
      this.showNavButtonsTemporarily(2000);
      if (msg.direction === "left") {
        this.goToNextPage();
      } else if (msg.direction === "right") {
        this.goToPreviousPage();
      }
      return;
    }

    if (msg.kind === "iframe-resize") {
      const root = this.shadowRoot;
      const iframe = root?.querySelector("[data-pages-iframe]");
      if (
        iframe instanceof HTMLIFrameElement &&
        (!this.previewFrameWindow ||
          event.source === this.previewFrameWindow ||
          (iframe.contentWindow && event.source === iframe.contentWindow))
      ) {
        this.previewFrameWindow = iframe.contentWindow;
        iframe.style.setProperty("height", `${msg.height}px`, "important");
      }
      return;
    }

    if (!this.db || msg.kind !== "file-viewer-link") {
      return;
    }

    const iframe = this.shadowRoot?.querySelector("[data-pages-iframe]");
    const iframeWindow =
      iframe instanceof HTMLIFrameElement ? iframe.contentWindow : null;
    const livePreviewWindow = this.previewFrameWindow || iframeWindow;
    if (livePreviewWindow && event.source !== livePreviewWindow) {
      return;
    }
    if (
      !this.previewFrameWindow &&
      iframeWindow &&
      event.source === iframeWindow
    ) {
      this.previewFrameWindow = iframeWindow;
    }

    const basePath = this.selectedPage?.path || "";
    const groupId =
      this.selectedPage?.groupId || orchestratorStore.activeGroupId;
    const routeDir = applyBasePath(getFileRouteDirPath(groupId, basePath));
    const resolved = resolveHrefAgainstRoute(
      msg.href,
      routeDir,
      window.location.origin,
    );
    if (!resolved) {
      return;
    }

    if (
      livePreviewWindow &&
      event.source === livePreviewWindow &&
      this.tryDispatchKioskEnterRequest(
        resolved,
        msg.href.trim().startsWith("?"),
      )
    ) {
      return;
    }

    if (
      navigateTopLevelPreviewLink(msg.target, resolved.href, window.location)
    ) {
      return;
    }

    const hasGameSave = resolved.searchParams.has("gameSave");

    if (hasGameSave) {
      this.reloadPreviewWithSearchParams(resolved.search);

      return;
    }

    const isInternal =
      resolved.origin === window.location.origin &&
      !isFeedRoute(resolved.pathname) &&
      (isPossibleAppRoute(resolved.pathname) ||
        Boolean(resolveWorkspaceLinkPath(msg.href, basePath, groupId)));

    if (!isInternal) {
      if (isFeedRoute(resolved.pathname)) {
        window.location.assign(resolved.href);
        return;
      }
      window.open(resolved.href, "_blank", "noopener,noreferrer");

      return;
    }

    const targetPath = `${resolved.pathname}${resolved.search}${resolved.hash}`;
    const nav = (window as any).navigation;
    if (nav && typeof nav.navigate === "function") {
      nav.navigate(targetPath);

      return;
    }

    window.history.pushState({}, "", targetPath);
    window.dispatchEvent(new PopStateEvent("popstate"));
  };

  handleKeyDown = (event: KeyboardEvent) => {
    handleKeyDownNavigation(
      event,
      this.isConnected,
      this.shadowRoot,
      (direction) => {
        this.showNavButtonsTemporarily(2000);
        if (direction === "previous") {
          this.goToPreviousPage();
        } else {
          this.goToNextPage();
        }
      },
      this.keyNavState,
    );
  };

  handleMouseDown = (event: MouseEvent) => {
    const state = handleMouseDownGesture(event, isNavigationSuppressed(event));
    this.mouseStartX = state.mouseStartX;
    this.mouseStartY = state.mouseStartY;
    this.mouseStartTime = state.mouseStartTime;
    this.isMouseDown = state.isMouseDown;
  };

  handleMouseUp = (event: MouseEvent) => {
    const selection = window.getSelection();
    const hasSelection = Boolean(selection && selection.toString().length > 0);
    const direction = handleMouseUpGesture(
      event,
      {
        mouseStartX: this.mouseStartX,
        mouseStartY: this.mouseStartY,
        mouseStartTime: this.mouseStartTime,
        isMouseDown: this.isMouseDown,
      },
      isNavigationSuppressed(event),
      hasSelection,
    );
    this.isMouseDown = false;
    if (direction) {
      this.showNavButtonsTemporarily(2000);
      if (direction === "next") {
        this.goToNextPage();
      } else {
        this.goToPreviousPage();
      }
    }
  };

  handleTouchEnd = (event: TouchEvent) => {
    const direction = handleTouchEndGesture(
      event,
      {
        touchStartX: this.touchStartX,
        touchStartY: this.touchStartY,
        touchStartTime: this.touchStartTime,
      },
      isNavigationSuppressed(event),
    );
    if (direction) {
      this.showNavButtonsTemporarily(2000);
      if (direction === "next") {
        this.goToNextPage();
      } else {
        this.goToPreviousPage();
      }
    }
    this.touchStartTime = 0;
  };

  handleTouchStart = (event: TouchEvent) => {
    const updated = handleTouchStartGesture(
      event,
      isNavigationSuppressed(event),
    );
    if (updated) {
      this.touchStartX = updated.touchStartX;
      this.touchStartY = updated.touchStartY;
      this.touchStartTime = updated.touchStartTime;
    }
  };

  handleVisibilityChange = () => {
    const action = handleVisibilityStateChange(
      document.hidden,
      this.isConnected,
      this.autoRefreshTimer !== null,
    );
    if (action === "render-and-timer") {
      void this.renderSelectedPage();
      void this.setupAutoRefreshTimer();
    } else if (action === "clear-timer" && this.autoRefreshTimer !== null) {
      clearInterval(this.autoRefreshTimer);
      this.autoRefreshTimer = null;
    }
  };

  handleWindowFocus = () => {
    if (handleWindowFocusEvent(document.hidden, this.isConnected)) {
      void this.renderSelectedPage();
    }
  };

  private ensureLoadingElement(root: ShadowRoot): HTMLElement | null {
    const existing = root.querySelector("[data-pages-loading]");
    if (existing instanceof HTMLElement) {
      return existing;
    }

    const container = root.querySelector(".pages__viewer-scroll");
    if (!container) {
      return null;
    }

    const wrapper = document.createElement("div");
    wrapper.className = "pages__loading";
    wrapper.setAttribute("data-pages-loading", "");
    wrapper.setAttribute("role", "status");
    wrapper.setAttribute("aria-live", "polite");
    wrapper.setAttribute("aria-label", "Loading page");
    wrapper.hidden = true;

    const svgNs = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(svgNs, "svg");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("class", "pages__loading-svg");
    svg.setAttribute("viewBox", "0 0 44 44");

    const group = document.createElementNS(svgNs, "g");
    group.setAttribute("fill", "none");
    group.setAttribute("fill-rule", "evenodd");
    group.setAttribute("stroke-width", "2");
    group.setAttribute("stroke", "currentColor");

    const ring1 = document.createElementNS(svgNs, "circle");
    ring1.setAttribute("class", "pages__loading-ring");
    ring1.setAttribute("cx", "22");
    ring1.setAttribute("cy", "22");
    ring1.setAttribute("r", "20");
    ring1.setAttribute("vector-effect", "non-scaling-stroke");

    const ring2 = document.createElementNS(svgNs, "circle");
    ring2.setAttribute(
      "class",
      "pages__loading-ring pages__loading-ring--delayed",
    );
    ring2.setAttribute("cx", "22");
    ring2.setAttribute("cy", "22");
    ring2.setAttribute("r", "20");
    ring2.setAttribute("vector-effect", "non-scaling-stroke");

    group.appendChild(ring1);
    group.appendChild(ring2);
    svg.appendChild(group);

    const text = document.createElement("div");
    text.className = "pages__loading-text";
    text.textContent = "Loading...";

    wrapper.appendChild(svg);
    wrapper.appendChild(text);

    const rendered = root.querySelector("[data-pages-rendered]");
    if (rendered && rendered.parentNode === container) {
      container.insertBefore(wrapper, rendered);
    } else {
      container.appendChild(wrapper);
    }

    return wrapper;
  }

  private isTargetAlreadyRendered(target: SavedPageRef): boolean {
    const root = this.shadowRoot;
    if (!root) {
      return false;
    }

    const targetKey = `${target.groupId}:${target.path}`;
    const rendered = root.querySelector("[data-pages-rendered]");
    const iframe = root.querySelector("[data-pages-iframe]");

    if (
      this.renderedKey === targetKey &&
      ((rendered instanceof HTMLElement &&
        rendered.children.length > 0 &&
        !rendered.hidden) ||
        (iframe instanceof HTMLIFrameElement && !iframe.hidden))
    ) {
      return true;
    }

    if (
      !this.renderedKey &&
      Boolean(
        this.dsdInitialPath &&
        matchesPagePath(this.dsdInitialPath, target.path),
      ) &&
      rendered instanceof HTMLElement &&
      rendered.children.length > 0 &&
      !rendered.hidden
    ) {
      return true;
    }

    return false;
  }

  private setLoadingState(loading: boolean): void {
    this.isPageLoading = loading;
    const root = this.shadowRoot;
    if (!root) {
      return;
    }

    const viewer = root.querySelector(".pages__viewer");
    const loadingEl = this.ensureLoadingElement(root);
    const rendered = root.querySelector("[data-pages-rendered]");
    const empty = root.querySelector("[data-pages-empty]");
    const iframe = root.querySelector("[data-pages-iframe]");

    if (loading) {
      if (loadingEl) {
        loadingEl.hidden = false;
      }
      if (rendered instanceof HTMLElement) {
        rendered.hidden = true;
      }
      if (empty instanceof HTMLElement) {
        empty.hidden = true;
      }
      if (iframe instanceof HTMLIFrameElement) {
        iframe.hidden = true;
      }
      if (viewer instanceof HTMLElement) {
        viewer.setAttribute("aria-busy", "true");
      }
    } else {
      if (loadingEl) {
        loadingEl.hidden = true;
      }
      if (viewer instanceof HTMLElement) {
        viewer.removeAttribute("aria-busy");
      }
    }
  }

  beginPageLoad(target: SavedPageRef | null | undefined): void {
    if (!target || this.isTargetAlreadyRendered(target)) {
      return;
    }
    this.pendingLoadKey = `${target.groupId}:${target.path}`;
    this.setLoadingState(true);
  }

  clearPendingPageLoad(target?: SavedPageRef | null): void {
    if (!this.pendingLoadKey) {
      return;
    }
    if (target && this.pendingLoadKey !== `${target.groupId}:${target.path}`) {
      return;
    }
    this.pendingLoadKey = null;
    if (this.isPageLoading) {
      this.setLoadingState(false);
      const root = this.shadowRoot;
      const rendered = root?.querySelector("[data-pages-rendered]");
      const iframe = root?.querySelector("[data-pages-iframe]");
      if (iframe instanceof HTMLIFrameElement) {
        iframe.hidden = false;
      } else if (
        rendered instanceof HTMLElement &&
        rendered.children.length > 0
      ) {
        rendered.hidden = false;
      }
    }
  }

  private resetScrollToTop(): void {
    if (typeof window !== "undefined" && window.location?.hash) {
      return;
    }
    const root = this.shadowRoot;
    const viewerScroll = root?.querySelector(".pages__viewer-scroll");
    if (viewerScroll instanceof HTMLElement) {
      if (typeof viewerScroll.scrollTo === "function") {
        viewerScroll.scrollTo(0, 0);
      } else {
        viewerScroll.scrollTop = 0;
      }
    }

    let ancestor: HTMLElement | null = this.parentElement;
    while (ancestor) {
      if (ancestor.classList.contains("page")) {
        if (typeof ancestor.scrollTo === "function") {
          ancestor.scrollTo(0, 0);
        } else {
          ancestor.scrollTop = 0;
        }
        break;
      }
      ancestor = ancestor.parentElement;
    }
  }

  private consumePendingScrollContainerFocus() {
    if (!this.pendingScrollContainerFocus) {
      return;
    }
    this.pendingScrollContainerFocus = false;
    focusPageScrollContainer(this, this.shadowRoot);
  }

  navigateToPage(page: SavedPageRef) {
    if (
      typeof orchestratorStore.isPageAllowed === "function" &&
      !orchestratorStore.isPageAllowed(page.path, page.groupId)
    ) {
      return;
    }
    this.pendingScrollContainerFocus = true;
    this.selectedPage = page;
    this.showNavButtonsTemporarily(2500);
    this.announcePageChange(page);
    focusPageScrollContainer(this, this.shadowRoot);
    document.dispatchEvent(
      new CustomEvent("shadow-claw-navigate", {
        detail: {
          page: "pages",
          groupId: page.groupId,
          path: page.path,
        },
        bubbles: true,
        composed: true,
      }),
    );
  }

  renderPageList(pages: SavedPageRef[], groups: GroupMeta[]) {
    const root = this.shadowRoot;
    if (!root) {
      return;
    }

    const status = root.querySelector("[data-pages-status]");
    if (status instanceof HTMLElement) {
      status.textContent =
        pages.length === 1 ? "1 saved page" : `${pages.length} saved pages`;
    }

    const clearBtn = root.querySelector(".pages__remove-all-btn");
    if (clearBtn) {
      clearBtn.toggleAttribute("disabled", pages.length === 0);
    }

    const dropdownSelected = root.querySelector(
      "[data-pages-dropdown-selected]",
    );
    if (dropdownSelected instanceof HTMLElement) {
      if (this.selectedPage) {
        dropdownSelected.textContent = this.selectedPage.path;
      } else {
        dropdownSelected.textContent = "Select a page...";
      }
    }

    const lists = root.querySelectorAll("[data-pages-list]");
    if (lists.length === 0) {
      return;
    }

    lists.forEach((list) => {
      if (list instanceof HTMLElement) {
        list.replaceChildren();
      }
    });

    const prevBtn = root.querySelector("[data-pages-prev]");
    const nextBtn = root.querySelector("[data-pages-next]");
    const header = root.querySelector("shadow-claw-page-header");

    const fm = this.pageFrontmatter.get();
    if (header) {
      if (fm && fm.title) {
        if (this.selectedPage) {
          const routeUrl = applyBasePath(
            buildRoutePath({
              page: "pages",
              groupId: this.selectedPage.groupId,
              path: this.selectedPage.path,
            }),
          );

          let absoluteUrl = routeUrl;
          if (typeof window !== "undefined" && window.location?.origin) {
            try {
              absoluteUrl = new URL(routeUrl, window.location.origin).href;
            } catch {
              // Fallback
            }
          }

          header.setAttribute(
            "page-title",
            `<a href="${absoluteUrl}">${fm.title}</a>`,
          );
          header.setAttribute("title", fm.title);
        } else {
          header.setAttribute("page-title", fm.title);
          header.setAttribute("title", fm.title);
        }
      } else {
        header.setAttribute("page-title", "Pages");
        header.setAttribute("title", "Pages");
      }
    }

    if (typeof document !== "undefined") {
      const seoSettings = getSiteConfigSeoSettings();
      const pageTitle = fm?.title || (this.selectedPage ? "" : undefined);
      document.title = formatSeoTitle({
        pageTitle,
        siteTitle: seoSettings.siteTitle,
        separator: seoSettings.separator,
        titleTemplate: seoSettings.titleTemplate,
        isHome: !this.selectedPage,
      });
    }

    if (
      prevBtn instanceof HTMLButtonElement &&
      nextBtn instanceof HTMLButtonElement
    ) {
      const idx = getSelectedPageIndex(this.selectedPage, pages);
      const { isPrevDisabled, isNextDisabled } =
        calculatePaginationDisabledState(idx, pages.length);
      prevBtn.disabled = isPrevDisabled;
      prevBtn.hidden = isPrevDisabled;
      nextBtn.disabled = isNextDisabled;
      nextBtn.hidden = isNextDisabled;
    }

    if (pages.length === 0) {
      return;
    }

    const groupNameById = new Map(
      groups.map((group) => [group.groupId, group.name]),
    );
    const pagesByGroup = groupPagesByGroup(pages);

    lists.forEach((list) => {
      if (!(list instanceof HTMLElement)) {
        return;
      }
      const fragment = document.createDocumentFragment();

      for (const [groupId, groupPages] of pagesByGroup) {
        const details = document.createElement("details");
        details.className = "pages__group-details";

        const stateKey = `shadow-claw-pages-group-collapsed-${groupId}`;
        let isCollapsed = false;
        try {
          isCollapsed = getNamespacedItem(stateKey) === "true";
        } catch {
          // Ignore
        }
        if (!isCollapsed) {
          details.open = true;
        }

        details.addEventListener("toggle", () => {
          try {
            if (details.open) {
              removeNamespacedItem(stateKey);
            } else {
              setNamespacedItem(stateKey, "true");
            }
          } catch {
            // Ignore
          }
        });

        const summary = document.createElement("summary");
        summary.className = "pages__group-label";

        const labelText = document.createElement("span");
        labelText.textContent = groupNameById.get(groupId) || groupId;

        const icon = document.createElement("span");
        icon.className = "pages__group-icon";
        icon.textContent = "▼";

        summary.appendChild(labelText);
        summary.appendChild(icon);
        details.appendChild(summary);

        const groupPagesContainer = document.createElement("div");
        groupPagesContainer.className = "pages__group-pages";

        groupPages.forEach((page) => {
          const path = page.path;
          const globalIndex = pages.findIndex(
            (p) => p.path === page.path && p.groupId === page.groupId,
          );

          const row = document.createElement("div");
          row.className = "pages__list-item";
          if (
            this.selectedPage &&
            pageRefKey(page) === pageRefKey(this.selectedPage)
          ) {
            row.classList.add("active");
          }

          const dragHandle = document.createElement("span");
          dragHandle.className = "pages__drag-handle";
          dragHandle.setAttribute("draggable", "true");
          dragHandle.title = "Drag to reorder";
          dragHandle.textContent = "⠿";

          dragHandle.addEventListener("dragstart", (e) => {
            this.draggedPageIndex = globalIndex;
            row.classList.add("dragging");
            if (e.dataTransfer) {
              e.dataTransfer.effectAllowed = "move";
            }
          });

          row.addEventListener("dragend", () => {
            this.draggedPageIndex = null;
            row.classList.remove("dragging");
          });

          row.addEventListener("dragover", (e) => {
            e.preventDefault();
            if (
              this.draggedPageIndex !== null &&
              this.draggedPageIndex !== globalIndex
            ) {
              row.classList.add("drag-over");
            }
          });

          row.addEventListener("dragleave", () => {
            row.classList.remove("drag-over");
          });

          row.addEventListener("drop", (e) => {
            e.preventDefault();
            row.classList.remove("drag-over");
            if (
              this.draggedPageIndex !== null &&
              this.draggedPageIndex !== globalIndex
            ) {
              void this.handleReorder(this.draggedPageIndex, globalIndex);
            }
          });

          const effectiveDefault = orchestratorStore.effectiveDefaultPage;
          const isDefault =
            effectiveDefault &&
            effectiveDefault.path === page.path &&
            effectiveDefault.groupId === page.groupId;

          const selectBtn = document.createElement("button");
          selectBtn.type = "button";
          selectBtn.className = "pages__select";
          selectBtn.title = `Open ${path}`;

          const pathSpan = document.createElement("span");
          pathSpan.className = "pages__list-path";
          pathSpan.textContent = path;
          selectBtn.appendChild(pathSpan);

          selectBtn.addEventListener("click", () => {
            this.selectedPage = page;
            this.renderPageList(
              orchestratorStore.pages,
              orchestratorStore.groups,
            );
            void this.renderSelectedPage();

            this.sidebarOpen = false;
            const details = list.closest("details");
            if (details) {
              details.removeAttribute("open");
            }

            document.dispatchEvent(
              new CustomEvent("shadow-claw-navigate", {
                detail: {
                  page: "pages",
                  groupId: page.groupId,
                  path: page.path,
                },
                bubbles: true,
                composed: true,
              }),
            );
          });

          const editBtn = document.createElement("button");
          editBtn.className = "pages__edit";
          editBtn.type = "button";
          editBtn.title = "Edit in file editor";
          editBtn.setAttribute("aria-label", `Edit ${path} in file editor`);
          editBtn.textContent = "✏️";

          editBtn.addEventListener("click", async (event) => {
            event.stopPropagation();
            if (!this.db) {
              return;
            }
            try {
              await fileViewerStore.openFile(this.db, path, groupId);
            } catch (error) {
              const message =
                error instanceof Error ? error.message : String(error);
              showError(`Failed to edit file: ${message}`, 4500);
            }
          });

          const removeBtn = document.createElement("button");
          removeBtn.className = "pages__remove";
          removeBtn.type = "button";
          removeBtn.title = "Remove from Pages";
          removeBtn.setAttribute(
            "aria-label",
            `Remove ${path} from Pages in ${(groupNameById.get(groupId) || groupId) as string}`,
          );
          removeBtn.textContent = "✕";

          removeBtn.addEventListener("click", async (event) => {
            event.stopPropagation();
            if (!this.db) {
              return;
            }

            const confirmed = await requestConfirmation({
              title: "Remove Page",
              message: `Are you sure you want to remove this page from Pages?\n\n${path}`,
              confirmLabel: "Remove",
              cancelLabel: "Cancel",
            });

            if (!confirmed) {
              return;
            }

            try {
              await orchestratorStore.removePage(this.db, path, groupId);
              showSuccess(`Removed ${path} from Pages`, 2400);
            } catch (error) {
              const message =
                error instanceof Error ? error.message : String(error);
              showError(`Failed to remove page: ${message}`, 4500);
            }
          });

          row.appendChild(dragHandle);
          if (isDefault) {
            const defaultSpan = document.createElement("span");
            defaultSpan.className = "pages__default-btn is-default";
            defaultSpan.title = "Default page";
            defaultSpan.textContent = "⭐";
            row.appendChild(defaultSpan);
          }
          row.appendChild(selectBtn);
          row.appendChild(editBtn);
          row.appendChild(removeBtn);
          groupPagesContainer.appendChild(row);
        });

        details.appendChild(groupPagesContainer);
        fragment.appendChild(details);
      }

      list.appendChild(fragment);
    });
  }

  rewriteWorkspacePreviewHtml(html: string, filePath: string): string {
    const groupId =
      this.selectedPage?.groupId || orchestratorStore.activeGroupId;
    const routeDir = applyBasePath(getFileRouteDirPath(groupId, filePath));
    return rewriteWorkspacePreviewHtml(
      html,
      filePath,
      routeDir,
      groupId,
      window.location.origin,
    );
  }

  get selectedPage(): SavedPageRef | null {
    return orchestratorStore.activePinnedPage;
  }

  set selectedPage(val: SavedPageRef | null) {
    if (pageRefKey(val) === pageRefKey(this.selectedPage)) {
      return;
    }

    if (this.db) {
      void orchestratorStore.setActivePinnedPage(this.db, val);
    } else {
      orchestratorStore._activePinnedPage.set(val);
    }

    if (val) {
      this.announcePageChange(val);
    }

    this.renderPageList(orchestratorStore.pages, orchestratorStore.groups);
    void this.renderSelectedPage();
  }

  setupEffects() {
    this.addCleanup(
      effect(() => {
        const declTools = toolsStore.declarativeTools;
        if (this.broadcastProxy && declTools.length > 0) {
          this.broadcastProxy.registerChannelsFromTools(declTools);
        }
      }),
    );

    // Effect 1: Render the sidebar list and header.
    // Depends on: pages, groups, activePinnedPage (via getSelectedPageIndex), and pageFrontmatter.
    this.addCleanup(
      effect(() => {
        const pages = orchestratorStore.pages;
        const groups = orchestratorStore.groups;
        this.renderPageList(pages, groups);
      }),
    );

    // Effect 2: Ensure valid active page selection and trigger content render.
    // Depends on: pages, activePinnedPage.
    // Does NOT depend on pageFrontmatter, preventing infinite render loops when frontmatter updates.
    this.addCleanup(
      effect(() => {
        const pages = orchestratorStore.pages;
        const activePinnedPage = orchestratorStore.activePinnedPage;

        if (pages.length === 0) {
          if (activePinnedPage !== null) {
            this.selectedPage = null;
          }
        } else if (!activePinnedPage) {
          this.selectedPage =
            orchestratorStore.effectiveDefaultPage || pages[0];
        } else if (
          !pages.some(
            (page) => pageRefKey(page) === pageRefKey(activePinnedPage),
          )
        ) {
          if (
            typeof orchestratorStore.isPageAllowed === "function" &&
            !orchestratorStore.isPageAllowed(
              activePinnedPage.path,
              activePinnedPage.groupId,
            )
          ) {
            this.selectedPage =
              orchestratorStore.effectiveDefaultPage || pages[0];
          }
        }

        // Guard: skip renders until URL routing has been applied by the parent
        // ShadowClaw. This prevents the effect from flashing the default
        // pre-rendered page before applyRouteFromCurrentLocation runs.
        if (!this.routingReady) {
          return;
        }

        void this.renderSelectedPage();
      }),
    );
  }

  showNavButtonsTemporarily(durationMs = 2500) {
    const root = this.shadowRoot;
    if (!root) {
      return;
    }

    const viewer = root.querySelector(".pages__viewer");
    if (viewer instanceof HTMLElement) {
      viewer.classList.add("pages__viewer--nav-visible");
    }

    if (this.navFadeTimer !== null) {
      clearTimeout(this.navFadeTimer);
    }

    this.navFadeTimer = setTimeout(() => {
      this.navFadeTimer = null;
      if (viewer instanceof HTMLElement) {
        viewer.classList.remove("pages__viewer--nav-visible");
      }
    }, durationMs);
  }

  toggleSidebar(force?: boolean) {
    this.sidebarOpen = toggleSidebarState({
      root: this.shadowRoot,
      currentOpen: this.sidebarOpen,
      force,
    });
  }

  async buildHtmlPageSrcdoc(
    content: string,
    filePath: string,
    searchParams: string = "",
  ): Promise<string> {
    const groupId =
      this.selectedPage?.groupId || orchestratorStore.activeGroupId;
    return await buildHtmlPageSrcdoc({
      content,
      filePath,
      searchParams,
      groupId,
      origin: typeof window !== "undefined" ? window.location?.origin : "",
      resolveRelativeImagesInHtmlFn: (c, p, g) =>
        this.resolveRelativeImagesInHtml(c, p, g),
    });
  }

  async handleRemoveAll() {
    const btn = this.shadowRoot?.querySelector(".pages__remove-all-btn");
    try {
      btn?.toggleAttribute("disabled", true);
      if (btn) {
        btn.textContent = "⏳";
      }

      const success = await confirmRemoveAllPages(this.db, (opts) =>
        requestConfirmation(opts),
      );
      if (success) {
        showSuccess("Removed all pages from Pages", 2400);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      showError(`Failed to remove all pages: ${message}`, 4500);
      console.error("Remove all pages error:", err);
    } finally {
      btn?.toggleAttribute("disabled", false);
      if (btn) {
        btn.textContent = "🗑️ Remove All";
      }
    }
  }

  async handleReorder(fromIndex: number, toIndex: number) {
    const result = await handlePageReorder({
      db: this.db,
      currentPages: orchestratorStore.pages,
      fromIndex,
      toIndex,
    });

    if (result.movedToFirst) {
      this.selectedPage = result.movedToFirst;
      void this.renderSelectedPage();

      document.dispatchEvent(
        new CustomEvent("shadow-claw-navigate", {
          detail: {
            page: "pages",
            groupId: result.movedToFirst.groupId,
            path: result.movedToFirst.path,
          },
          bubbles: true,
          composed: true,
        }),
      );
    }
  }

  async renderSelectedPage() {
    const root = this.shadowRoot;
    if (!root) {
      return;
    }
    this.ensureThemeStylesheet();

    if (!this.db) {
      this.db = await getDb();
    }

    const empty = root.querySelector("[data-pages-empty]");
    const rendered = root.querySelector("[data-pages-rendered]");

    if (!(empty instanceof HTMLElement) || !(rendered instanceof HTMLElement)) {
      return;
    }

    const selectedPage = this.selectedPage;
    if (
      !this.db ||
      !selectedPage ||
      (typeof orchestratorStore.isPageAllowed === "function" &&
        !orchestratorStore.isPageAllowed(
          selectedPage.path,
          selectedPage.groupId,
        ))
    ) {
      this.pendingLoadKey = null;
      this.setLoadingState(false);
      this.renderedKey = null;
      this.renderedContent = null;
      this.renderedFrontmatterToggle = null;
      empty.hidden = false;
      rendered.hidden = true;
      rendered.textContent = "";
      this.pageFrontmatter.set(null);
      removePreviewIframe(root);

      return;
    }

    const pageKey = `${selectedPage.groupId}:${selectedPage.path}`;
    if (this.pendingLoadKey && this.pendingLoadKey !== pageKey) {
      return;
    }
    if (this.pendingLoadKey === pageKey) {
      this.pendingLoadKey = null;
    }

    const token = ++this.renderToken;

    const useInitialIframe =
      isHtmlPath(selectedPage.path) &&
      shouldPageRenderInIframe(selectedPage.path, this.pageFrontmatter.get());
    const isDirectRenderable =
      isMarkdownPath(selectedPage.path) ||
      (isHtmlPath(selectedPage.path) && !useInitialIframe);

    // If this initial DSD page is already active and rendered, keep it!
    const isAlreadyDsdRendered =
      this.renderedKey === pageKey &&
      this.dsdInitialPath &&
      matchesPagePath(this.dsdInitialPath, selectedPage.path) &&
      isDirectRenderable &&
      rendered.children.length > 0 &&
      !rendered.hidden;

    if (isAlreadyDsdRendered) {
      this.setLoadingState(false);
      if (
        isBlueskySiteEnabled(getSiteConfig()) &&
        rendered.querySelector("shadow-claw-bluesky-thread")
      ) {
        void ensureComponentLoaded("bluesky-thread");
      }
      this.showNavButtonsTemporarily(2500);
      this.consumePendingScrollContainerFocus();

      return;
    }

    // Check if DSD SSR content is already present for this initial page
    const hasDsdSeed =
      !this.renderedKey &&
      this.dsdInitialPath &&
      matchesPagePath(this.dsdInitialPath, selectedPage.path) &&
      rendered.children.length > 0 &&
      !rendered.hidden;

    if (hasDsdSeed && isDirectRenderable) {
      this.setLoadingState(false);
      this.renderedKey = pageKey;
      empty.hidden = true;
      rendered.hidden = false;
      this.renderedFrontmatterToggle = null;
      removePreviewIframe(root);
      this.showNavButtonsTemporarily(2500);
      this.consumePendingScrollContainerFocus();
      if (
        isBlueskySiteEnabled(getSiteConfig()) &&
        rendered.querySelector("shadow-claw-bluesky-thread")
      ) {
        void ensureComponentLoaded("bluesky-thread");
      }

      // Lazily cache backing content in background without blocking initial SSR render
      void (async () => {
        try {
          let raw: string;
          try {
            raw = await readGroupFile(
              this.db!,
              selectedPage.groupId,
              selectedPage.path,
            );
          } catch {
            const sc = await getStaticPageContent(selectedPage.path);
            if (typeof sc === "string") {
              raw = sc;
            } else {
              return;
            }
          }
          if (token === this.renderToken) {
            this.renderedContent = raw;
            const parsedFm = splitFrontmatter(raw);
            if (Object.keys(parsedFm.data).length > 0) {
              this.pageFrontmatter.set(parsedFm.data);
            }
            if (isMarkdownPath(selectedPage.path)) {
              const renderFrontmatter = await resolveFrontmatterToggle(
                this.db!,
                CONFIG_KEYS.MARKDOWN_FRONTMATTER_PAGES,
              );
              this.renderedFrontmatterToggle = renderFrontmatter;
              await this.resolveMarkdownImages(
                rendered,
                selectedPage.groupId,
                selectedPage.path,
              );
            }
            await this.maybeHydrateBlueskyThread(rendered, parsedFm.data);
          }
        } catch {}
      })();

      return;
    }

    const isMatchingDsdSeed =
      !this.renderedKey &&
      Boolean(
        this.dsdInitialPath &&
        matchesPagePath(this.dsdInitialPath, selectedPage.path),
      ) &&
      rendered.children.length > 0 &&
      !rendered.hidden;
    const isPageTransition = this.renderedKey !== pageKey && !isMatchingDsdSeed;
    if (isPageTransition) {
      this.setLoadingState(true);
    }

    try {
      let content: string;
      try {
        content = await readGroupFile(
          this.db,
          selectedPage.groupId,
          selectedPage.path,
        );
      } catch (readErr) {
        try {
          const staticContent = await getStaticPageContent(selectedPage.path);
          if (typeof staticContent === "string") {
            content = staticContent;
            void Promise.resolve(
              writeGroupFile(
                this.db,
                selectedPage.groupId,
                selectedPage.path,
                content,
              ),
            ).catch(() => {});
          } else {
            throw readErr;
          }
        } catch {
          throw readErr;
        }
      }

      if (token !== this.renderToken) {
        return;
      }

      empty.hidden = true;

      const pageKey = `${selectedPage.groupId}:${selectedPage.path}`;

      const parsedFrontmatter = splitFrontmatter(content);
      const newData =
        Object.keys(parsedFrontmatter.data).length > 0
          ? parsedFrontmatter.data
          : null;
      const currentData = this.pageFrontmatter.get();
      if (JSON.stringify(currentData) !== JSON.stringify(newData)) {
        this.pageFrontmatter.set(newData);
      }

      const useIframe = shouldPageRenderInIframe(selectedPage.path, newData);

      // Check if DSD SSR content is already present for this initial page
      const hasDsdSeed =
        !this.renderedKey &&
        this.dsdInitialPath &&
        matchesPagePath(this.dsdInitialPath, selectedPage.path) &&
        rendered.children.length > 0 &&
        !rendered.hidden;

      if (
        hasDsdSeed &&
        (isMarkdownPath(selectedPage.path) ||
          (isHtmlPath(selectedPage.path) && !useIframe))
      ) {
        this.renderedKey = pageKey;
        this.renderedContent = content;
        if (isMarkdownPath(selectedPage.path)) {
          const renderFrontmatter = await resolveFrontmatterToggle(
            this.db,
            CONFIG_KEYS.MARKDOWN_FRONTMATTER_PAGES,
          );
          this.renderedFrontmatterToggle = renderFrontmatter;
          await this.resolveMarkdownImages(
            rendered,
            selectedPage.groupId,
            selectedPage.path,
          );
        }
        removePreviewIframe(root);
        this.showNavButtonsTemporarily(2500);
        this.consumePendingScrollContainerFocus();

        if (
          isBlueskySiteEnabled(getSiteConfig()) &&
          rendered.querySelector("shadow-claw-bluesky-thread")
        ) {
          void ensureComponentLoaded("bluesky-thread");
        }

        // Even when reusing the DSD pre-rendered shell, autoload scripts with
        // hasInit:true (e.g. block-garden-adapter.js) must still be loaded and
        // initialized so that their BroadcastChannel bridges are installed.
        // Without this, /fireworks and other slash commands time-out with
        // "Live 3D World Not Connected" because the BroadcastChannel listener
        // is never opened.
        if (isHtmlPath(selectedPage.path)) {
          const dsdScriptDescriptors =
            getApprovedCustomElementScriptDescriptors();
          const autoloadInitScripts = dsdScriptDescriptors.filter(
            (d) => (d.global === true || d.autoload === true) && d.hasInit,
          );
          await Promise.all(
            autoloadInitScripts.map(async (desc) => {
              const isExternal =
                desc.src.startsWith("http://") ||
                desc.src.startsWith("https://") ||
                desc.src.startsWith("//");
              const resolvedSrc = isExternal
                ? desc.src
                : applyBasePath(
                    desc.src.startsWith("/")
                      ? desc.src
                      : `/${desc.src.replace(/^pages\/main\//, "")}`,
                  );
              const importUrl = isExternal
                ? desc.src
                : new URL(resolvedSrc, window.location.origin).href;
              try {
                await loadApprovedCustomElementScript(resolvedSrc);
              } catch {}
              try {
                const mod = await import(/* @vite-ignore */ importUrl);
                if (typeof mod?.cleanup === "function") {
                  try {
                    await mod.cleanup();
                  } catch {}
                }
                if (typeof mod?.init === "function") {
                  await mod.init(rendered);
                }
              } catch (e) {
                console.error(
                  "[ShadowClaw] Error executing init for " + desc.src,
                  e,
                );
              }
            }),
          );
        }

        return;
      }

      if (isHtmlPath(selectedPage.path)) {
        if (!useIframe) {
          const isInitialDsdPage = Boolean(
            this.dsdInitialPath &&
            matchesPagePath(this.dsdInitialPath, selectedPage.path),
          );
          if (
            this.renderedKey === pageKey &&
            this.renderedContent === content &&
            rendered.children.length > 0 &&
            !rendered.hidden
          ) {
            this.showNavButtonsTemporarily(2500);
            this.consumePendingScrollContainerFocus();

            if (!window.location.hash) {
              const viewerScroll = root.querySelector(".pages__viewer-scroll");
              if (viewerScroll instanceof HTMLElement) {
                if (typeof viewerScroll.scrollTo === "function") {
                  viewerScroll.scrollTo({ top: 0, behavior: "smooth" });
                } else {
                  viewerScroll.scrollTop = 0;
                }
              }
            }

            return;
          }

          removePreviewIframe(root);

          const rawScriptSrcs: string[] = [];
          const scriptSrcRegex = /<script\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/gi;
          let scriptMatch: RegExpExecArray | null;
          while ((scriptMatch = scriptSrcRegex.exec(content)) !== null) {
            const src = scriptMatch[1];
            if (src && isApprovedScript(src)) {
              rawScriptSrcs.push(src);
            }
          }

          const scriptDescriptors = getApprovedCustomElementScriptDescriptors();
          const combinedFrontmatter = {
            ...(parsedFrontmatter?.data || {}),
            scripts: [
              ...(Array.isArray(parsedFrontmatter?.data?.scripts)
                ? parsedFrontmatter.data.scripts
                : parsedFrontmatter?.data?.scripts
                  ? [parsedFrontmatter.data.scripts]
                  : []),
              ...rawScriptSrcs,
            ],
          };
          const resolvedScripts = resolvePageScriptDependencies(
            scriptDescriptors,
            combinedFrontmatter,
            content,
          );

          await Promise.all(
            resolvedScripts.map(async (desc) => {
              // Normalize local paths (e.g. ".agents/...") to root-relative URLs
              // so loadApprovedCustomElementScript passes isSafeCustomElementSource
              // and the browser <script> src resolves correctly from any route.
              const isExternal =
                desc.src.startsWith("http://") ||
                desc.src.startsWith("https://") ||
                desc.src.startsWith("//");
              const resolvedSrc = isExternal
                ? desc.src
                : applyBasePath(
                    desc.src.startsWith("/")
                      ? desc.src
                      : `/${desc.src.replace(/^pages\/main\//, "")}`,
                  );
              try {
                await loadApprovedCustomElementScript(resolvedSrc);
              } catch (err) {
                console.warn(
                  `[ShadowClaw] Error loading custom element script ${desc.src}:`,
                  err,
                );
              }
            }),
          );
          if (token !== this.renderToken) {
            return;
          }

          const routeDir = applyBasePath(
            getFileRouteDirPath(selectedPage.groupId, selectedPage.path),
          );
          const resolvedHtml = rewriteWorkspacePreviewHtml(
            parsedFrontmatter.content,
            selectedPage.path,
            routeDir,
            selectedPage.groupId,
            window.location.origin,
          );
          if (token !== this.renderToken) {
            return;
          }

          if (isInitialDsdPage && this.dsdInitialHtml) {
            rendered.innerHTML = this.dsdInitialHtml;
          } else {
            setSanitizedHtml(rendered, resolvedHtml, previewSanitizeOptions);
          }
          await this.resolveMarkdownImages(
            rendered,
            selectedPage.groupId,
            selectedPage.path,
          );

          await this.maybeHydrateBlueskyThread(
            rendered,
            parsedFrontmatter?.data,
          );

          if (token !== this.renderToken) {
            return;
          }

          this.setLoadingState(false);
          rendered.hidden = false;
          this.resetScrollToTop();

          await Promise.all(
            resolvedScripts.map(async (desc) => {
              if (desc.hasInit) {
                // Build a proper absolute URL so the browser ESM dynamic import
                // can resolve .agents/... paths. A bare specifier like
                // ".agents/scripts/main/block-garden-adapter.js" is not a valid
                // module specifier and will throw TypeError in Chromium.
                const isExternal =
                  desc.src.startsWith("http://") ||
                  desc.src.startsWith("https://") ||
                  desc.src.startsWith("//");
                const resolvedSrc = isExternal
                  ? desc.src
                  : applyBasePath(
                      desc.src.startsWith("/")
                        ? desc.src
                        : `/${desc.src.replace(/^pages\/main\//, "")}`,
                    );
                const importUrl = isExternal
                  ? desc.src
                  : new URL(resolvedSrc, window.location.origin).href;
                try {
                  const mod = await import(/* @vite-ignore */ importUrl);
                  if (typeof mod?.cleanup === "function") {
                    try {
                      await mod.cleanup();
                    } catch {}
                  }
                  if (typeof mod?.init === "function") {
                    await mod.init(rendered);
                  }
                } catch (e) {
                  console.error(
                    "[ShadowClaw] Error executing init for " + desc.src,
                    e,
                  );
                }
              }
            }),
          );

          if (token !== this.renderToken) {
            return;
          }

          this.renderedKey = pageKey;
          this.renderedContent = content;
          this.renderedFrontmatterToggle = null;

          this.showNavButtonsTemporarily(2500);
          this.consumePendingScrollContainerFocus();

          return;
        }

        if (
          this.renderedKey === pageKey &&
          (this.renderedContent === content || this.renderedContent === null) &&
          root.querySelector("[data-pages-iframe]")
        ) {
          if (this.renderedContent === null) {
            this.renderedContent = content;
          }
          this.showNavButtonsTemporarily(2500);
          this.consumePendingScrollContainerFocus();

          return;
        }

        const iframe = this.ensurePreviewIframe(root, rendered);
        this.previewFrameWindow = null;
        const srcdoc = await this.buildHtmlPageSrcdoc(
          parsedFrontmatter.content,
          selectedPage.path,
        );
        if (token !== this.renderToken) {
          return;
        }
        setTrustedSrcdoc(iframe, srcdoc);
        // Any visible content in the rendered slot — DSD seed *or* a prior page
        // rendered by JS — should trigger the wait-for-iframe-load path so the
        // swap is seamless. The original Boolean(prevRenderedKey) guard was
        // incorrectly excluding DSD seeds whose renderedKey is null on first
        // hydration, causing a jarring wide-SSR → narrow-iframe FOUC.
        const hasExistingRendered =
          rendered.children.length > 0 && !rendered.hidden;
        if (hasExistingRendered && rendered.offsetHeight > 0) {
          iframe.style.height = `${rendered.offsetHeight}px`;
        }
        if (
          (hasExistingRendered || isPageTransition) &&
          (typeof process === "undefined" || process.env?.NODE_ENV !== "test")
        ) {
          await new Promise<void>((resolve) => {
            let done = false;
            const onDone = () => {
              if (done) return;
              done = true;
              iframe.removeEventListener("load", onDone);
              iframe.removeEventListener("error", onDone);
              if (token === this.renderToken) {
                this.setLoadingState(false);
                rendered.hidden = true;
                iframe.hidden = false;
              }
              resolve();
            };
            iframe.addEventListener("load", onDone, { once: true });
            iframe.addEventListener("error", onDone, { once: true });
            setTimeout(onDone, 3000);
          });
        } else {
          this.setLoadingState(false);
          rendered.hidden = true;
          iframe.hidden = false;
        }

        if (token !== this.renderToken) {
          return;
        }

        this.renderedKey = pageKey;
        this.renderedContent = content;
        this.renderedFrontmatterToggle = null;
        this.showNavButtonsTemporarily(2500);
        this.consumePendingScrollContainerFocus();

        return;
      }

      removePreviewIframe(root);

      if (isMarkdownPath(selectedPage.path)) {
        const parsedFrontmatter = splitFrontmatter(content);
        const newData =
          Object.keys(parsedFrontmatter.data).length > 0
            ? parsedFrontmatter.data
            : null;

        const currentData = this.pageFrontmatter.get();
        if (JSON.stringify(currentData) !== JSON.stringify(newData)) {
          this.pageFrontmatter.set(newData);
        }

        const renderFrontmatter = await resolveFrontmatterToggle(
          this.db,
          CONFIG_KEYS.MARKDOWN_FRONTMATTER_PAGES,
        );

        // Check if already rendered with matching content and settings
        if (
          this.renderedKey === pageKey &&
          this.renderedContent === content &&
          this.renderedFrontmatterToggle === renderFrontmatter &&
          rendered.children.length > 0 &&
          !rendered.hidden
        ) {
          this.showNavButtonsTemporarily(2500);
          this.consumePendingScrollContainerFocus();

          return;
        }

        const { renderMarkdown } = await import("../../content/markdown.js");
        const html = await renderMarkdown(content, {
          renderFrontmatter,
        });
        if (token !== this.renderToken) {
          return;
        }

        // Extract approved script srcs from the raw content *before* DOMPurify
        // strips <script> tags. DOMPurify removes scripts during sanitization,
        // so we must collect them here from the raw string, not from the DOM.
        const rawScriptSrcs: string[] = [];
        const scriptSrcRegex = /<script\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/gi;
        let scriptMatch: RegExpExecArray | null;
        while ((scriptMatch = scriptSrcRegex.exec(content)) !== null) {
          const src = scriptMatch[1];
          if (src && isApprovedScript(src)) {
            rawScriptSrcs.push(src);
          }
        }

        // Load approved scripts BEFORE injecting HTML into the DOM.
        // This ensures custom elements (e.g. x-postpress-code) are already
        // defined when setSanitizedHtml first creates their DOM nodes, so
        // connectedCallback fires correctly and slotchange is captured on
        // first connection rather than after a late upgrade.
        const scriptDescriptors = getApprovedCustomElementScriptDescriptors();
        const combinedFrontmatter = {
          ...(parsedFrontmatter?.data || {}),
          scripts: [
            ...(Array.isArray(parsedFrontmatter?.data?.scripts)
              ? parsedFrontmatter.data.scripts
              : parsedFrontmatter?.data?.scripts
                ? [parsedFrontmatter.data.scripts]
                : []),
            ...rawScriptSrcs,
          ],
        };
        const resolvedScripts = resolvePageScriptDependencies(
          scriptDescriptors,
          combinedFrontmatter,
          content,
        );

        await Promise.all(
          resolvedScripts.map(async (desc) => {
            try {
              await loadApprovedCustomElementScript(desc.src);
              if (desc.hasInit) {
                try {
                  const mod = await import(/* @vite-ignore */ desc.src);
                  if (typeof mod?.init === "function") {
                    await mod.init();
                  }
                } catch (e) {
                  console.error(
                    "[ShadowClaw] Error executing init for " + desc.src,
                    e,
                  );
                }
              }
            } catch (err) {
              console.warn(
                `[ShadowClaw] Error loading custom element script ${desc.src}:`,
                err,
              );
            }
          }),
        );
        if (token !== this.renderToken) {
          return;
        }

        const routeDir = applyBasePath(
          getFileRouteDirPath(selectedPage.groupId, selectedPage.path),
        );
        const resolvedHtml = rewriteWorkspacePreviewHtml(
          html,
          selectedPage.path,
          routeDir,
          selectedPage.groupId,
          window.location.origin,
        );
        if (token !== this.renderToken) {
          return;
        }

        setSanitizedHtml(rendered, resolvedHtml, previewSanitizeOptions);
        rendered.querySelector(".okf-badges")?.remove();
        const okfBadges = renderOkfBadgesElement(parsedFrontmatter?.data);
        if (okfBadges) {
          rendered.prepend(okfBadges);
        }
        await this.resolveMarkdownImages(
          rendered,
          selectedPage.groupId,
          selectedPage.path,
        );

        await this.maybeHydrateBlueskyThread(rendered, parsedFrontmatter?.data);

        if (token !== this.renderToken) {
          return;
        }

        this.setLoadingState(false);
        rendered.hidden = false;
        if (isPageTransition) {
          this.resetScrollToTop();
        }
        this.renderedKey = pageKey;
        this.renderedContent = content;
        this.renderedFrontmatterToggle = renderFrontmatter;
        this.showNavButtonsTemporarily(2500);
        this.consumePendingScrollContainerFocus();

        return;
      }

      if (
        this.renderedKey === pageKey &&
        this.renderedContent === content &&
        !rendered.hidden
      ) {
        this.showNavButtonsTemporarily(2500);
        this.consumePendingScrollContainerFocus();

        return;
      }

      if (token !== this.renderToken) {
        return;
      }

      rendered.textContent = content;
      this.setLoadingState(false);
      rendered.hidden = false;
      if (isPageTransition) {
        this.resetScrollToTop();
      }
      this.renderedKey = pageKey;
      this.renderedContent = content;
      this.renderedFrontmatterToggle = null;
      this.pageFrontmatter.set(null);
      this.showNavButtonsTemporarily(2500);
      this.consumePendingScrollContainerFocus();
    } catch (error) {
      if (token !== this.renderToken) {
        return;
      }
      this.setLoadingState(false);
      this.renderedKey = null;
      this.renderedContent = null;
      this.renderedFrontmatterToggle = null;
      empty.hidden = false;
      rendered.hidden = true;
      rendered.textContent = "";
      this.pageFrontmatter.set(null);
      removePreviewIframe(root);
      const message = error instanceof Error ? error.message : String(error);
      showError(`Failed to load page ${selectedPage.path}: ${message}`, 5000);
    }
  }

  async maybeHydrateBlueskyThread(
    rendered: Element,
    frontmatter?: Record<string, any> | null,
  ): Promise<void> {
    const siteConfig = getSiteConfig();
    if (!isBlueskySiteEnabled(siteConfig)) {
      return;
    }

    const normalized = normalizeBlueskySiteConfig(siteConfig?.bluesky);
    if (
      normalized.comments.enabled &&
      normalized.comments.autoAppend &&
      !rendered.querySelector("shadow-claw-bluesky-thread")
    ) {
      const ref = extractBlueskyPostRefFromFrontmatter(frontmatter);
      const target = ref.uri || ref.url;
      if (target && !ref.disabled) {
        const threadEl = document.createElement("shadow-claw-bluesky-thread");
        threadEl.setAttribute("uri", target);
        rendered.appendChild(threadEl);
      }
    }

    if (rendered.querySelector("shadow-claw-bluesky-thread")) {
      await ensureComponentLoaded("bluesky-thread");
    }
  }

  async resolveMarkdownImages(
    content: HTMLElement,
    groupId: string,
    filePath: string,
  ): Promise<void> {
    const groups = Array.isArray(orchestratorStore.groups)
      ? orchestratorStore.groups
      : [];
    await resolveMarkdownImages({
      container: content,
      groupId,
      filePath,
      groups,
      readImageAsDataUrlFn: (g, p) =>
        readImageAsDataUrl({
          db: this.db,
          groupId: g,
          workspacePath: p,
        }),
    });
  }

  async resolveRelativeImagesInHtml(
    html: string,
    filePath: string,
    groupId: string,
  ): Promise<string> {
    if (!html) {
      return html;
    }

    const parsed = new DOMParser().parseFromString(html, "text/html");
    await this.resolveMarkdownImages(parsed.body, groupId, filePath);
    return parsed.body.innerHTML;
  }

  async setupAutoRefreshTimer(): Promise<void> {
    if (this.autoRefreshTimer !== null) {
      clearInterval(this.autoRefreshTimer);
      this.autoRefreshTimer = null;
    }

    if (!this.db) {
      return;
    }

    const sec = await fetchAutoRefreshInterval(this.db, getConfig);
    this.autoRefreshIntervalSec = sec;

    if (shouldRunAutoRefresh(sec, document.hidden, this.isConnected)) {
      this.autoRefreshTimer = setInterval(() => {
        if (shouldRunAutoRefresh(sec, document.hidden, this.isConnected)) {
          void this.renderSelectedPage();
        }
      }, sec * 1000);
    }
  }

  private ensurePreviewIframe(
    root: ShadowRoot,
    rendered: HTMLElement,
  ): HTMLIFrameElement {
    return ensurePreviewIframe({
      root,
      rendered,
      selectedPath: this.selectedPage?.path,
      onIframeLoad: (win) => {
        this.previewFrameWindow = win;
        this.syncIframeTheme();
      },
    });
  }

  private syncIframeTheme(): void {
    syncIframeTheme(this.previewFrameWindow);
  }

  private ensureThemeStylesheet(): void {
    const root = this.shadowRoot;
    if (!root) {
      return;
    }

    if (
      !root.querySelector("style[data-theme-style]") &&
      typeof document !== "undefined"
    ) {
      const config = getSiteConfig(this);
      let styleElementId = "shadow-claw-theme";
      if (config && typeof config === "object") {
        const customId = (config as { theme?: { styleElement?: unknown } })
          .theme?.styleElement;
        if (typeof customId === "string" && customId.trim()) {
          styleElementId = customId.trim();
        }
      }
      const inlineStyle =
        document.getElementById(styleElementId) ||
        document.querySelector("style[data-shadow-claw-theme]");
      if (inlineStyle?.textContent) {
        const style = document.createElement("style");
        style.setAttribute("data-theme-style", "true");
        style.textContent = inlineStyle.textContent;
        root.appendChild(style);
      }
    }

    if (root.querySelector("link[data-theme-stylesheet]")) {
      return;
    }

    const themeStylesheetLink = getIframeThemeStylesheetLink();
    if (!themeStylesheetLink) {
      return;
    }

    const hrefMatch = /href="([^"]+)"/i.exec(themeStylesheetLink);
    if (hrefMatch && hrefMatch[1]) {
      const link = document.createElement("link");
      link.rel = "stylesheet";
      link.setAttribute("data-theme-stylesheet", "true");
      link.href = hrefMatch[1];
      root.appendChild(link);
    }
  }

  private async reloadPreviewWithSearchParams(
    searchParams: string,
  ): Promise<void> {
    if (!this.selectedPage || !this.renderedContent) {
      return;
    }

    const root = this.shadowRoot;
    const rendered = (root?.querySelector("[data-pages-rendered]") ||
      root?.querySelector("#rendered")) as HTMLElement;
    if (!root || !rendered) {
      return;
    }

    const parsedFrontmatter = splitFrontmatter(this.renderedContent);
    const iframe = this.ensurePreviewIframe(root, rendered);
    iframe.hidden = false;
    this.previewFrameWindow = null;
    setTrustedSrcdoc(
      iframe,
      await this.buildHtmlPageSrcdoc(
        parsedFrontmatter.content,
        this.selectedPage.path,
        searchParams,
      ),
    );
  }
}

defineElement(elementName, ShadowClawPages);
