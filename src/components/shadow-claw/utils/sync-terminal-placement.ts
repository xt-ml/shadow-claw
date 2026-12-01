import { getTerminalSlotForPage } from "./get-terminal-slot-for-page.js";

import type { ShadowClawTerminal } from "../../shadow-claw-terminal/shadow-claw-terminal.js";

export function syncTerminalPlacement(
  shadow: ShadowRoot | null,
  currentPage: string,
  terminalElement: ShadowClawTerminal | null,
  terminalVisible: boolean,
) {
  const terminal = terminalElement;
  if (!terminal) {
    return;
  }

  const slot = getTerminalSlotForPage(shadow, currentPage);
  if (!slot) {
    return;
  }

  const shouldHide = !terminalVisible;
  terminal.hidden = shouldHide;

  if (terminal.parentElement !== slot) {
    slot.appendChild(terminal);
  }

  if (shouldHide) {
    slot.setAttribute("hidden", "hidden");
    shadow
      ?.querySelector("shadow-claw-terminal")
      ?.setAttribute("hidden", "hidden");
  } else {
    slot.removeAttribute("hidden");
    shadow?.querySelector("shadow-claw-terminal")?.removeAttribute("hidden");
    (terminal as any).ensureConnected?.();
  }
}
