export function updateTerminalToggle(
  shadow: ShadowRoot | null,
  _currentPage: string,
  terminalVisible: boolean,
  vmStatus: { ready: boolean; booting: boolean; bootAttempted: boolean },
): void {
  if (!shadow) {
    return;
  }

  const button = shadow.querySelector(".webvm-toggle");
  if (!(button instanceof HTMLButtonElement)) {
    return;
  }

  button.hidden = false;
  button.classList.remove("hidden");
  button.classList.remove(
    "webvm-toggle--hidden",
    "webvm-toggle--visible",
    "webvm-toggle--booting",
    "webvm-toggle--ready",
    "webvm-toggle--error",
  );

  button.classList.add(
    terminalVisible ? "webvm-toggle--visible" : "webvm-toggle--hidden",
  );

  if (vmStatus.ready) {
    button.classList.add("webvm-toggle--ready");
  } else if (vmStatus.booting || vmStatus.bootAttempted) {
    button.classList.add("webvm-toggle--booting");
  }

  button.setAttribute(
    "aria-label",
    terminalVisible ? "Hide WebVM terminal" : "Show WebVM terminal",
  );

  button.setAttribute(
    "title",
    terminalVisible ? "Hide WebVM terminal" : "Show WebVM terminal",
  );

  button.setAttribute("aria-pressed", String(terminalVisible));
}
