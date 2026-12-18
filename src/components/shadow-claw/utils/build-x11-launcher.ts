import type { X11LauncherOptions } from "../../shadow-claw-x11-window/shadow-claw-x11-window.js";
import type { X11LauncherHandler } from "../../shadow-claw-x11-window/utils/x11-launcher-panel.js";
import type {
  DesktopAppIcon,
  DesktopAppLaunchResult,
  DesktopAppSummary,
} from "../../../shell/desktop-apps.js";
import type { AppDialogOptions } from "../../../ui/types.js";

export interface X11LauncherStoreLike {
  listDesktopApps: () => Promise<DesktopAppSummary[]>;
  launchDesktopApp: (id: string) => Promise<DesktopAppLaunchResult>;
  readDesktopAppIcon: (icon: string) => Promise<DesktopAppIcon | null>;
}

export interface BuildX11LauncherOptions {
  store: X11LauncherStoreLike;
  events?: {
    on?: (event: string, cb: (payload?: any) => void) => void;
    off?: (event: string, cb: (payload?: any) => void) => void;
  };
  requestDialog: (options: AppDialogOptions) => Promise<boolean>;
  openTerminal: () => void;
  sendTerminalInput: (data: string) => void;
  showIcons?: boolean;
  terminalWaitMs?: number;
}

/**
 * Adapt the orchestrator store to the `<shadow-claw-x11-window>` launcher
 * contract: list/launch/icon plus stderr dialogs and Terminal=true handling.
 */
export function buildX11Launcher(options: BuildX11LauncherOptions): {
  handler: X11LauncherHandler;
  options: X11LauncherOptions;
} {
  const { store } = options;

  const handler: X11LauncherHandler = {
    list: () => store.listDesktopApps(),
    launch: (id) => store.launchDesktopApp(id),
    icon: (icon) => store.readDesktopAppIcon(icon),
  };

  const waitForTerminal = (): Promise<boolean> =>
    new Promise((resolve) => {
      const events = options.events;
      let done = false;
      let onOpened: () => void;
      const finish = (ready: boolean) => {
        if (done) {
          return;
        }
        done = true;
        clearTimeout(timer);
        events?.off?.("vm-terminal-opened", onOpened);
        resolve(ready);
      };
      onOpened = () => finish(true);
      const timer = setTimeout(
        () => finish(false),
        options.terminalWaitMs ?? 8000,
      );
      events?.on?.("vm-terminal-opened", onOpened);
    });

  return {
    handler,
    options: {
      showIcons: options.showIcons,
      onError: async (result, app) => {
        const stderr = (result.stderr ?? "").trim();
        await options.requestDialog({
          title: `${result.name ?? app.name} failed to start`,
          message:
            result.error || `${result.name ?? app.name} could not be launched.`,
          details: stderr ? stderr.split(/\r?\n/).slice(0, 40) : [],
          mode: "info",
          confirmLabel: "OK",
        });
      },
      onNeedTerminal: async (result, app) => {
        if (!result.command) {
          return;
        }
        const ready = waitForTerminal();
        options.openTerminal();
        if (!(await ready)) {
          await options.requestDialog({
            title: "Terminal unavailable",
            message: `The terminal did not become ready, so ${app.name} was not started.`,
            details: [],
            mode: "info",
            confirmLabel: "OK",
          });
          return;
        }
        options.sendTerminalInput(`${result.command}\r`);
      },
    },
  };
}
