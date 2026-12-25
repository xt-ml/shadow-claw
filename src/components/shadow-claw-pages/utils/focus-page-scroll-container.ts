/**
 * Moves focus to the scrollable page container (without scrolling) so
 * keyboard vertical scrolling (ArrowDown/ArrowUp/PageDown/PageUp/Space)
 * continues working immediately after page-to-page navigation.
 */
export function focusPageScrollContainer(
  host: HTMLElement,
  shadowRoot: ShadowRoot | null,
): HTMLElement | null {
  let target: HTMLElement | null = null;
  let ancestor: HTMLElement | null = host.parentElement;

  while (ancestor) {
    if (ancestor.classList.contains("page")) {
      target = ancestor;
      break;
    }
    if (typeof getComputedStyle === "function") {
      const { overflowY } = getComputedStyle(ancestor);
      if (overflowY === "auto" || overflowY === "scroll") {
        target = ancestor;
        break;
      }
    }
    ancestor = ancestor.parentElement;
  }

  if (!target) {
    const viewerScroll = shadowRoot?.querySelector(".pages__viewer-scroll");
    target = viewerScroll instanceof HTMLElement ? viewerScroll : host;
  }

  if (!target.hasAttribute("tabindex")) {
    target.setAttribute("tabindex", "-1");
  }
  if (typeof target.focus === "function") {
    target.focus({ preventScroll: true });
  }

  return target;
}
