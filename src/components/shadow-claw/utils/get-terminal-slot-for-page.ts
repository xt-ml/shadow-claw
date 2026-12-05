export function getTerminalSlotForPage(
  shadow,
  page: string,
): HTMLElement | null {
  if (
    !shadow ||
    !["pages", "chat", "tasks", "files", "settings"].includes(page)
  ) {
    return null;
  }

  const pageEl = shadow.querySelector(`[data-page-id="${page}"]`);
  if (!(pageEl instanceof HTMLElement)) {
    return null;
  }

  const child = pageEl.querySelector(
    "shadow-claw-pages, shadow-claw-chat, shadow-claw-tasks, shadow-claw-files, shadow-claw-settings",
  );

  const slot =
    child instanceof HTMLElement
      ? child.shadowRoot?.querySelector("[data-terminal-slot]")
      : null;

  return slot instanceof HTMLElement ? slot : null;
}
