import { ensureComponentLoaded } from "./load-component.js";
import type { VMX11ConnectionPayload } from "../../../subsystems/worker/types.js";
import type {
  ShadowClawX11Window,
  X11KioskConfig,
} from "../../shadow-claw-x11-window/shadow-claw-x11-window.js";

export async function handleOrchestratorX11Connection(
  shadowRoot: ShadowRoot | null,
  payload: Partial<VMX11ConnectionPayload> | null | undefined,
  loadComponent: (name: string) => Promise<void> = ensureComponentLoaded,
  backdropEnabled?: boolean,
  kioskConfig?: X11KioskConfig | null,
): Promise<void> {
  const port = payload?.port;
  if (!shadowRoot || !port) {
    return;
  }

  await loadComponent("x11-window");

  let x11Host = shadowRoot.querySelector(
    "shadow-claw-x11-window",
  ) as ShadowClawX11Window | null;

  if (!x11Host) {
    x11Host = document.createElement(
      "shadow-claw-x11-window",
    ) as ShadowClawX11Window;
    if (
      typeof customElements !== "undefined" &&
      typeof customElements.upgrade === "function"
    ) {
      customElements.upgrade(x11Host);
    }
    shadowRoot.appendChild(x11Host);
  }

  if (typeof backdropEnabled === "boolean") {
    x11Host.setBackdropEnabled?.(backdropEnabled);
  }

  if (kioskConfig !== undefined) {
    x11Host.setKioskConfig?.(kioskConfig);
  }

  x11Host.attachConnection?.(port);
}
