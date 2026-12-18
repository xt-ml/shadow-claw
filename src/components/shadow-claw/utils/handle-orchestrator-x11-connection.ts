import { ensureComponentLoaded } from "./load-component.js";
import type { VMX11ConnectionPayload } from "../../../subsystems/worker/types.js";
import type {
  ShadowClawX11Window,
  X11KioskConfig,
  X11LauncherOptions,
  X11StageFilesHandler,
} from "../../shadow-claw-x11-window/shadow-claw-x11-window.js";
import type { X11LauncherHandler } from "../../shadow-claw-x11-window/utils/x11-launcher-panel.js";
import type {
  NormalizedWebVMDragAndDrop,
  NormalizedWebVMKeyboard,
} from "../../../utils/webvm-config.js";

export interface OrchestratorX11ConnectionOptions {
  dragAndDropConfig?: NormalizedWebVMDragAndDrop | null;
  keyboardConfig?: NormalizedWebVMKeyboard | null;
  stageFilesHandler?: X11StageFilesHandler | null;
  launcher?: {
    handler: X11LauncherHandler | null;
    options?: X11LauncherOptions;
  };
}

export async function handleOrchestratorX11Connection(
  shadowRoot: ShadowRoot | null,
  payload: Partial<VMX11ConnectionPayload> | null | undefined,
  loadComponent: (name: string) => Promise<void> = ensureComponentLoaded,
  backdropEnabled?: boolean,
  kioskConfig?: X11KioskConfig | null,
  options?: OrchestratorX11ConnectionOptions,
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

  if (options?.dragAndDropConfig !== undefined) {
    x11Host.setDragAndDropConfig?.(options.dragAndDropConfig);
  }

  if (options?.keyboardConfig !== undefined) {
    x11Host.setKeyboardConfig?.(options.keyboardConfig);
  }

  if (options?.stageFilesHandler !== undefined) {
    x11Host.setStageFilesHandler?.(options.stageFilesHandler);
  }

  if (options?.launcher !== undefined) {
    x11Host.setLauncherHandler?.(
      options.launcher.handler,
      options.launcher.options,
    );
  }

  x11Host.attachConnection?.(port);
}
