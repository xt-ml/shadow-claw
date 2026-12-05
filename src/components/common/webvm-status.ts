import { WEBVM_DISABLED_MESSAGE } from "../../config/config.js";
import { applyBasePath } from "../../core/app-routes.js";

const SETTINGS_LINK_TEXT = "Enable it in Settings to use WebVM";

export function renderWebVMError(
  element: HTMLElement,
  prefix: string,
  error: string,
): void {
  if (error !== WEBVM_DISABLED_MESSAGE) {
    element.textContent = prefix + error;
    return;
  }

  const link = element.ownerDocument.createElement("a");
  link.href = applyBasePath("/settings#webvm");
  link.textContent = SETTINGS_LINK_TEXT;
  link.addEventListener("click", (event) => {
    if (
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }

    event.preventDefault();
    element.ownerDocument.dispatchEvent(
      new CustomEvent("shadow-claw-navigate", {
        detail: { page: "settings", anchor: "webvm" },
      }),
    );
  });
  element.replaceChildren(prefix + "WebVM is disabled. ", link, ".");
}
