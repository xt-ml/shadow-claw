import { getAppBasePath } from "../../core/app-routes.js";

export interface KioskModeConfigLike {
  enabled?: boolean;
  mode?: string;
}

export function navigateTopLevelPreviewLink(
  target: string | null | undefined,
  href: string,
  location: Pick<Location, "assign">,
): boolean {
  if (target?.trim().toLowerCase() !== "_top") {
    return false;
  }

  location.assign(href);
  return true;
}

/**
 * Intercepts local `?kiosk=1` (or base-path `?kiosk=1`) preview links when
 * the host site is configured in kiosk mode and dispatches
 * `shadow-claw-kiosk-enter-request` so the kiosk controller re-enters in place.
 */
export function tryDispatchKioskEnterRequest(
  target: EventTarget,
  resolved: URL,
  queryOnly = false,
  kioskConfig?: KioskModeConfigLike | null,
): boolean {
  if (
    !kioskConfig?.enabled ||
    kioskConfig.mode !== "kiosk" ||
    typeof window === "undefined" ||
    resolved.origin !== window.location.origin ||
    (!queryOnly && resolved.pathname !== getAppBasePath()) ||
    resolved.searchParams.get("kiosk") !== "1"
  ) {
    return false;
  }

  const request = new CustomEvent("shadow-claw-kiosk-enter-request", {
    bubbles: true,
    composed: true,
    cancelable: true,
  });
  return !target.dispatchEvent(request);
}
