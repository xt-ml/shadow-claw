// Lock critical globals early to prevent runtime monkey-patching and interception
if (typeof window !== "undefined") {
  // Skip locking in E2E tests to avoid interference with Playwright's network interception
  if (!(window as any).__SHADOWCLAW_E2E_ENABLE__) {
    try {
      Object.defineProperty(window, "fetch", {
        value: window.fetch,
        writable: false,
        configurable: false,
      });

      if (window.crypto && window.crypto.subtle) {
        Object.defineProperty(window.crypto, "subtle", {
          value: window.crypto.subtle,
          writable: false,
          configurable: false,
        });
      }
    } catch (e) {
      console.warn("[ShadowClaw] Security: Failed to lock globals:", e);
    }
  }
}

import {
  installCustomElementDomGuard,
  installCustomElementsRegistryGuard,
} from "../security/custom-element-security.js";

// Ensure custom element registry & DOM guards are active before any components or scripts run
installCustomElementsRegistryGuard();
installCustomElementDomGuard();

import { initializeApp } from "./utils/initialize-app.js";
import { loadAppShell } from "./utils/load-app-shell.js";
import { resumeAudioContext } from "../ui/audio.js";

export {
  BOOT_PENDING_CLASS,
  BOOT_PENDING_ATTR,
  HYDRATION_PENDING_ATTR,
  BOOT_STALLED_ATTR,
} from "./constants.js";

let isInitializing = false;

function notifyBootChunkError(error: unknown): void {
  if (
    typeof window !== "undefined" &&
    typeof window.dispatchEvent === "function" &&
    typeof CustomEvent === "function"
  ) {
    window.dispatchEvent(
      new CustomEvent("shadow-claw-chunk-load-error", {
        detail: { name: "app-shell", error },
      }),
    );
  }
}

async function bootstrapApp() {
  await loadAppShell();
  const result = await initializeApp(document, isInitializing);
  isInitializing = Boolean(result?.isInitializing);
}

// Initialize on DOM ready
if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", async () => {
    try {
      await bootstrapApp();
    } catch (e) {
      console.error("Fatal error during initialization:", e);
      isInitializing = false;
      notifyBootChunkError(e);
    }
  });
} else {
  bootstrapApp().catch((err) => {
    console.error("Fatal error during initialization:", err);
    isInitializing = false;
    notifyBootChunkError(err);
  });
}

// Register user gesture listeners for audio resumption
if (typeof window !== "undefined") {
  ["click", "keydown", "touchstart"].forEach((event) => {
    window.addEventListener(event, resumeAudioContext, { once: true });
  });
}
