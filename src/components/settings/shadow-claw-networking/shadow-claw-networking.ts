import { effect } from "../../../core/effect.js";

import {
  setProxyUrl,
  setUseProxy,
  setVMBashFullInternetAccess,
} from "../../../core/orchestrator/utils/settings.js";

import { getDb } from "../../../db/db.js";
import { orchestratorStore } from "../../../stores/orchestrator.js";
import { showError, showSuccess, showWarning } from "../../../ui/toast.js";

import type { Orchestrator } from "../../../core/orchestrator/orchestrator.js";
import type { ShadowClawDatabase } from "../../../db/types.js";

import ShadowClawElement, { defineElement } from "../../shadow-claw-element.js";
import shadowClawNetworkingStyles from "./shadow-claw-networking.css" with { type: "css" };
import shadowClawNetworkingTemplate from "./shadow-claw-networking.html" with { type: "html" };

const elementName = "shadow-claw-networking";

/**
 * Settings sub-component for network proxy configuration.
 */
export class ShadowClawNetworking extends ShadowClawElement {
  static styles = shadowClawNetworkingStyles;
  static template = shadowClawNetworkingTemplate;

  db: ShadowClawDatabase | null;
  orchestrator: Orchestrator | null;

  constructor() {
    super();

    this.db = null;
    this.orchestrator = null;
  }

  async connectedCallback() {
    const root = this.shadowRoot;
    if (!root) {
      throw new Error("shadowRoot not found");
    }

    this.db = await getDb();
    this.orchestrator = orchestratorStore.orchestrator;

    this.bindEventListeners();
    this.setupEffects();
    await this.render();
  }

  bindEventListeners() {
    const root = this.shadowRoot;
    if (!root) {
      return;
    }

    root
      .querySelector('[data-setting="internet-access-toggle"]')
      ?.addEventListener("change", (e) => {
        if (e.target instanceof HTMLInputElement) {
          void this.onInternetAccessToggle(e.target.checked);
        }
      });

    root
      .querySelector('[data-setting="proxy-toggle"]')
      ?.addEventListener("change", (e) => {
        if (e.target instanceof HTMLInputElement) {
          void this.onProxyToggle(e.target.checked);
        }
      });

    root
      .querySelector('[data-action="save-proxy-url"]')
      ?.addEventListener("click", () => {
        void this.saveProxyUrl();
      });
  }

  setupEffects() {
    effect(() => {
      void orchestratorStore.vmBashFullInternetAccess;
      if (orchestratorStore.ready) {
        this.orchestrator = orchestratorStore.orchestrator;
        this.render();
      }
    });
  }

  async onInternetAccessToggle(enabled: boolean) {
    if (!this.orchestrator || !this.db) {
      return;
    }

    try {
      await setVMBashFullInternetAccess(this.orchestrator, this.db, enabled);
      orchestratorStore._vmBashFullInternetAccess?.set(enabled);
      showSuccess(
        enabled
          ? "Full internet access enabled for WebVM, just-bash, and tools"
          : "Full internet access disabled for WebVM, just-bash, and tools",
        2500,
      );
    } catch (err) {
      const toggle = this.shadowRoot?.querySelector(
        '[data-setting="internet-access-toggle"]',
      ) as HTMLInputElement | null;
      if (toggle) {
        toggle.checked = !enabled;
      }
      const errorMsg = err instanceof Error ? err.message : String(err);
      showError("Error saving internet access setting: " + errorMsg, 6000);
    }
  }

  async onProxyToggle(enabled: boolean) {
    if (!this.orchestrator || !this.db) {
      return;
    }

    try {
      await setUseProxy(this.orchestrator, this.db, enabled);
      showSuccess(enabled ? "CORS Proxy enabled" : "CORS Proxy disabled", 2500);
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      showError("Error saving proxy setting: " + errorMsg, 6000);
    }
  }

  async render() {
    if (!this.orchestrator) {
      return;
    }

    const root = this.shadowRoot;
    if (!root) {
      return;
    }

    const internetAccessToggle = root.querySelector(
      '[data-setting="internet-access-toggle"]',
    ) as HTMLInputElement | null;
    if (internetAccessToggle) {
      internetAccessToggle.checked = Boolean(
        this.orchestrator.vmBashFullInternetAccess,
      );
    }

    const proxyToggle = root.querySelector(
      '[data-setting="proxy-toggle"]',
    ) as HTMLInputElement | null;
    if (proxyToggle) {
      proxyToggle.checked = this.orchestrator.useProxy;
    }

    const proxyUrlInput = root.querySelector(
      '[data-setting="proxy-url-input"]',
    ) as HTMLInputElement | null;
    if (proxyUrlInput) {
      proxyUrlInput.value = this.orchestrator.proxyUrl;
    }
  }

  async saveProxyUrl() {
    if (!this.orchestrator || !this.db) {
      return;
    }

    const root = this.shadowRoot;
    if (!root) {
      return;
    }

    const input = root.querySelector(
      '[data-setting="proxy-url-input"]',
    ) as HTMLInputElement | null;
    if (!input) {
      return;
    }

    const url = input.value.trim();
    if (!url) {
      showWarning("Please enter a proxy URL (e.g. /proxy)", 3000);

      return;
    }

    try {
      await setProxyUrl(this.orchestrator, this.db, url);
      showSuccess("Proxy URL saved", 3000);
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      showError("Error saving proxy URL: " + errorMsg, 6000);
    }
  }
}

defineElement(elementName, ShadowClawNetworking);
