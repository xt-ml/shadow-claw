import type {
  DesktopAppIcon,
  DesktopAppLaunchResult,
  DesktopAppSummary,
} from "../../../shell/desktop-apps.js";
import { xpmToPng } from "../../../utils/xpm.js";

export interface X11LauncherHandler {
  list: () => Promise<DesktopAppSummary[]>;
  launch: (id: string) => Promise<DesktopAppLaunchResult>;
  icon: (icon: string) => Promise<DesktopAppIcon | null>;
}

export interface X11LauncherPanelOptions {
  doc: Document;
  handler: X11LauncherHandler;
  showIcons?: boolean;
  onLaunchStarted?: (app: DesktopAppSummary) => void;
  onLaunched?: (result: DesktopAppLaunchResult, app: DesktopAppSummary) => void;
  onError?: (result: DesktopAppLaunchResult, app: DesktopAppSummary) => void;
  onNeedTerminal?: (
    result: DesktopAppLaunchResult,
    app: DesktopAppSummary,
  ) => void;
  onAnnounce?: (message: string) => void;
}

const DEFAULT_ICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" fill="none" stroke="#9aa0b4" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">' +
  '<rect x="6" y="10" width="36" height="28" rx="4"/><path d="M6 18h36"/><circle cx="11" cy="14" r="1" fill="#9aa0b4"/><circle cx="16" cy="14" r="1" fill="#9aa0b4"/></svg>';

export const DEFAULT_APP_ICON_URL = `data:image/svg+xml;base64,${btoa(DEFAULT_ICON_SVG)}`;

/**
 * Convert a guest icon file into something an `<img>` can display. PNG and SVG
 * are used directly; XPM is rasterized to PNG. Returns `null` when the icon
 * cannot be displayed.
 */
export function iconToDataUrl(
  icon: DesktopAppIcon,
  doc: Document,
): string | null {
  try {
    if (icon.mime === "image/x-xpixmap") {
      return xpmToPng(atob(icon.base64), { doc });
    }
    if (icon.mime.startsWith("image/")) {
      return `data:${icon.mime};base64,${icon.base64}`;
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Popover grid of installed `.desktop` applications for the X11 window host.
 */
export class X11LauncherPanel {
  readonly element: HTMLElement;

  private readonly doc: Document;
  private readonly handler: X11LauncherHandler;
  private readonly options: X11LauncherPanelOptions;
  private showIcons: boolean;
  private apps: DesktopAppSummary[] | null = null;
  private readonly iconCache = new Map<string, Promise<string | null>>();
  private readonly grid: HTMLUListElement;
  private readonly status: HTMLParagraphElement;
  private readonly refreshBtn: HTMLButtonElement;
  private opened = false;
  private busy = false;
  private generation = 0;
  private readonly onDocPointerDown: (ev: Event) => void;

  constructor(options: X11LauncherPanelOptions) {
    this.options = options;
    this.doc = options.doc;
    this.handler = options.handler;
    this.showIcons = options.showIcons !== false;

    const el = this.doc.createElement("div");
    el.className = "x11-launcher";
    el.setAttribute("popover", "manual");
    el.setAttribute("role", "dialog");
    el.setAttribute("aria-label", "Applications");
    el.hidden = true;

    const header = this.doc.createElement("div");
    header.className = "x11-launcher__header";
    const title = this.doc.createElement("h2");
    title.className = "x11-launcher__title";
    title.textContent = "Applications";

    this.refreshBtn = this.doc.createElement("button");
    this.refreshBtn.type = "button";
    this.refreshBtn.className = "x11-launcher__btn";
    this.refreshBtn.dataset.action = "refresh";
    this.refreshBtn.textContent = "Refresh";
    this.refreshBtn.setAttribute("aria-label", "Refresh application list");

    const closeBtn = this.doc.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "x11-launcher__btn";
    closeBtn.dataset.action = "close-launcher";
    closeBtn.textContent = "Close";
    closeBtn.setAttribute("aria-label", "Close application launcher");

    header.append(title, this.refreshBtn, closeBtn);

    this.status = this.doc.createElement("p");
    this.status.className = "x11-launcher__status";
    this.status.setAttribute("role", "status");
    this.status.setAttribute("aria-live", "polite");

    this.grid = this.doc.createElement("ul");
    this.grid.className = "x11-launcher__grid";

    el.append(header, this.status, this.grid);
    this.element = el;

    this.refreshBtn.addEventListener("click", () => {
      void this.refresh();
    });
    closeBtn.addEventListener("click", () => {
      this.close();
    });
    el.addEventListener("keydown", (ev) => {
      if ((ev as KeyboardEvent).key === "Escape") {
        ev.stopPropagation();
        this.close();
      }
    });

    this.onDocPointerDown = (ev: Event) => {
      if (!this.opened) {
        return;
      }
      const path = ev.composedPath?.() ?? [];
      if (path.includes(this.element)) {
        return;
      }
      const target = ev.target as HTMLElement | null;
      if (
        target?.closest?.(
          '[data-action="open-apps"], [data-action="kiosk-apps"]',
        )
      ) {
        return;
      }
      this.close();
    };
  }

  isOpen(): boolean {
    return this.opened;
  }

  setShowIcons(show: boolean): void {
    if (this.showIcons === show) {
      return;
    }
    this.showIcons = show;
    if (this.apps) {
      this.render();
    }
  }

  async toggle(): Promise<void> {
    if (this.opened) {
      this.close();
    } else {
      await this.open();
    }
  }

  async open(): Promise<void> {
    if (!this.opened) {
      this.opened = true;
      this.element.hidden = false;
      const anyEl = this.element as any;
      if (typeof anyEl.showPopover === "function") {
        try {
          if (!this.element.matches?.(":popover-open")) {
            anyEl.showPopover();
          }
        } catch {
          /* fall back to plain visibility */
        }
      }
      this.doc.addEventListener("pointerdown", this.onDocPointerDown, true);
    }
    if (!this.apps) {
      await this.load();
    } else {
      this.render();
    }
    this.focusFirst();
  }

  close(): void {
    if (!this.opened) {
      return;
    }
    this.opened = false;
    this.doc.removeEventListener("pointerdown", this.onDocPointerDown, true);
    const anyEl = this.element as any;
    if (typeof anyEl.hidePopover === "function") {
      try {
        if (this.element.matches?.(":popover-open")) {
          anyEl.hidePopover();
        }
      } catch {
        /* ignore */
      }
    }
    this.element.hidden = true;
  }

  /** Manual refresh: re-enumerates apps and rebuilds the icon cache. */
  async refresh(): Promise<void> {
    this.iconCache.clear();
    this.apps = null;
    await this.load();
  }

  dispose(): void {
    this.close();
    this.element.remove();
  }

  private async load(): Promise<void> {
    const gen = ++this.generation;
    this.refreshBtn.disabled = true;
    this.setStatus("Loading applications…");
    this.grid.replaceChildren();
    try {
      const apps = await this.handler.list();
      if (gen !== this.generation) {
        return;
      }
      this.apps = apps;
      this.render();
    } catch (err) {
      if (gen !== this.generation) {
        return;
      }
      this.apps = null;
      this.setStatus(
        err instanceof Error ? err.message : "Failed to load applications.",
        true,
      );
    } finally {
      if (gen === this.generation) {
        this.refreshBtn.disabled = false;
      }
    }
  }

  private render(): void {
    this.grid.replaceChildren();
    const apps = this.apps ?? [];
    if (apps.length === 0) {
      this.setStatus("No applications found in the WebVM.");
      return;
    }
    this.setStatus("");

    for (const app of apps) {
      const li = this.doc.createElement("li");
      li.className = "x11-launcher__item";

      const btn = this.doc.createElement("button");
      btn.type = "button";
      btn.className = "x11-launcher__app";
      btn.dataset.appId = app.id;
      btn.title = app.comment || app.genericName || app.name;
      btn.setAttribute("aria-label", `Launch ${app.name}`);

      if (this.showIcons) {
        const img = this.doc.createElement("img");
        img.className = "x11-launcher__icon";
        img.alt = "";
        img.width = 48;
        img.height = 48;
        img.setAttribute("src", DEFAULT_APP_ICON_URL);
        btn.appendChild(img);
        if (app.icon) {
          void this.getIconUrl(app.icon).then((url) => {
            if (url && img.isConnected !== false) {
              img.setAttribute("src", url);
            }
          });
        }
      }

      const label = this.doc.createElement("span");
      label.className = "x11-launcher__label";
      label.textContent = app.name;
      btn.appendChild(label);

      btn.addEventListener("click", () => {
        void this.launch(app);
      });
      li.appendChild(btn);
      this.grid.appendChild(li);
    }
  }

  private getIconUrl(icon: string): Promise<string | null> {
    let cached = this.iconCache.get(icon);
    if (!cached) {
      cached = this.handler
        .icon(icon)
        .then((data) => (data ? iconToDataUrl(data, this.doc) : null))
        .catch(() => null);
      this.iconCache.set(icon, cached);
    }
    return cached;
  }

  private async launch(app: DesktopAppSummary): Promise<void> {
    if (this.busy) {
      return;
    }
    this.busy = true;
    this.setStatus(`Launching ${app.name}…`);
    this.options.onAnnounce?.(`Launching ${app.name}`);
    try {
      this.options.onLaunchStarted?.(app);
      const result = await this.handler.launch(app.id);
      if (!result.ok) {
        this.close();
        this.options.onError?.(result, app);
        return;
      }
      if (result.mode === "terminal" && !result.terminalSent) {
        this.close();
        this.options.onNeedTerminal?.(result, app);
        return;
      }
      this.close();
      if (result.mode !== "terminal") {
        this.options.onLaunched?.(result, app);
      }
    } catch (err) {
      this.close();
      this.options.onError?.(
        {
          ok: false,
          id: app.id,
          name: app.name,
          error: err instanceof Error ? err.message : String(err),
        },
        app,
      );
    } finally {
      this.busy = false;
      this.setStatus("");
    }
  }

  private setStatus(message: string, isError = false): void {
    this.status.textContent = message;
    this.status.hidden = message.length === 0;
    this.status.classList.toggle("x11-launcher__status--error", isError);
  }

  private focusFirst(): void {
    const first = this.grid.querySelector<HTMLButtonElement>("button");
    first?.focus?.({ preventScroll: true });
  }
}
