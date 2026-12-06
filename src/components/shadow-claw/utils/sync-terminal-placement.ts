import type { ShadowClawTerminal } from "../../shadow-claw-terminal/shadow-claw-terminal.js";

/**
 * Mounts the shared `<shadow-claw-terminal>` directly into the host shadow root
 * once and toggles its floating `<dialog popover="manual">` window visibility.
 */
export function syncTerminalPlacement(
  shadow: ShadowRoot | null,
  _currentPage: string,
  terminalElement: ShadowClawTerminal | null,
  terminalVisible: boolean,
) {
  if (!shadow || !terminalElement) {
    return;
  }

  const wasMounted = terminalElement.parentNode === shadow;
  const wasVisible = wasMounted && !terminalElement.hidden;

  if (!wasMounted) {
    if (!terminalVisible) {
      terminalElement.hidden = true;
      terminalElement.setAttribute("hidden", "hidden");
    } else {
      terminalElement.hidden = false;
      terminalElement.removeAttribute("hidden");
    }
    shadow.appendChild(terminalElement);
  }

  if (terminalVisible) {
    const maybeFloatingTerminal = terminalElement as ShadowClawTerminal & {
      isMinimized?: () => boolean;
      isWindowOpen?: () => boolean;
      showWindow?: () => void;
      ensureConnected?: () => void;
    };

    if (
      wasVisible &&
      (maybeFloatingTerminal.isMinimized?.() ||
        maybeFloatingTerminal.isWindowOpen?.())
    ) {
      return;
    }

    terminalElement.hidden = false;
    terminalElement.removeAttribute("hidden");

    if (typeof maybeFloatingTerminal.showWindow === "function") {
      maybeFloatingTerminal.showWindow();
    } else if (typeof maybeFloatingTerminal.ensureConnected === "function") {
      maybeFloatingTerminal.ensureConnected();
    }
    return;
  }

  terminalElement.hidden = true;
  terminalElement.setAttribute("hidden", "hidden");

  const maybeFloatingTerminal = terminalElement as ShadowClawTerminal & {
    hideWindow?: () => void;
  };
  if (typeof maybeFloatingTerminal.hideWindow === "function") {
    maybeFloatingTerminal.hideWindow();
  }
}
