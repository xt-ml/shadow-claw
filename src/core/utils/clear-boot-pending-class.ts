import {
  BOOT_PENDING_ATTR,
  BOOT_PENDING_CLASS,
  BOOT_STALLED_ATTR,
  HYDRATION_PENDING_ATTR,
} from "../constants.js";

export function clearBootPendingClass(doc: Document): void {
  if (typeof doc === "undefined") {
    return;
  }

  doc.documentElement.classList.remove(
    BOOT_PENDING_CLASS,
    "sc-prerender-override",
  );
  const host = doc.querySelector("shadow-claw");
  host?.removeAttribute(BOOT_PENDING_ATTR);
  host?.removeAttribute(HYDRATION_PENDING_ATTR);
  host?.removeAttribute(BOOT_STALLED_ATTR);
}
