import {
  BASH_DEFAULT_TIMEOUT_SEC,
  BASH_MAX_TIMEOUT_SEC,
  CONFIG_KEYS,
  DEFAULT_VM_BOOT_HOST,
  DEFAULT_VM_ENGINE,
} from "../../../config/config.js";

import { effect } from "../../../core/effect.js";

import {
  setVMBootHost,
  setVMBootMode,
  setVMEngine,
  setVMNetworkRelayURL,
  setVMUnkernelAssetBaseUrl,
} from "../../../core/orchestrator/utils/operations/vm.js";

import { setVMBashTimeout } from "../../../core/orchestrator/utils/settings.js";
import { getDb } from "../../../db/db.js";
import { getConfig } from "../../../db/get-config.js";
import { DEFAULT_UNKERNEL_ASSET_BASE_URL } from "../../../shell/unkernel-assets.js";
import type { VMEngine, VMStatus } from "../../../shell/vm.js";
import { orchestratorStore } from "../../../stores/orchestrator.js";
import { showError, showSuccess, showWarning } from "../../../ui/toast.js";

import type { Orchestrator } from "../../../core/orchestrator/orchestrator.js";
import type { ShadowClawDatabase } from "../../../db/types.js";

import ShadowClawElement, { defineElement } from "../../shadow-claw-element.js";
import shadowClawWebvmStyles from "./shadow-claw-webvm.css" with { type: "css" };
import shadowClawWebvmTemplate from "./shadow-claw-webvm.html" with { type: "html" };

const elementName = "shadow-claw-webvm";

function normalizeEngine(value: unknown): VMEngine {
  return value === "v86" ? "v86" : DEFAULT_VM_ENGINE;
}

/**
 * Settings sub-component for WebVM configuration:
 * backend engine, boot mode, bash timeout, asset hosts, network relay URL.
 */
export class ShadowClawWebvm extends ShadowClawElement {
  static styles = shadowClawWebvmStyles;
  static template = shadowClawWebvmTemplate;

  db: ShadowClawDatabase | null = null;
  orchestrator: Orchestrator | null = null;
  statusListenerCleanup: (() => void) | null = null;

  constructor() {
    super();
  }

  async connectedCallback() {
    const root = this.shadowRoot;
    if (!root) {
      throw new Error("shadowRoot not found");
    }

    this.bindEventListeners();
    this.setupEffects();
  }

  disconnectedCallback() {
    this.statusListenerCleanup?.();
    this.statusListenerCleanup = null;
    super.disconnectedCallback();
  }

  /**
   * Bind all event listeners.
   */
  bindEventListeners() {
    const root = this.shadowRoot;
    if (!root) {
      return;
    }

    root
      .querySelector('[data-setting="vm-engine-select"]')
      ?.addEventListener("change", (event) => {
        const target = event.target as HTMLSelectElement | null;
        this.updateEngineVisibility(normalizeEngine(target?.value));
      });

    root
      .querySelector('[data-action="save-vm-engine"]')
      ?.addEventListener("click", () => this.saveVMEngine());

    root
      .querySelector('[data-action="save-vm-boot-mode"]')
      ?.addEventListener("click", () => this.saveVMBootMode());

    root
      .querySelector('[data-action="save-vm-bash-timeout"]')
      ?.addEventListener("click", () => this.saveVMBashTimeout());

    root
      .querySelector('[data-action="save-vm-unkernel-asset-base-url"]')
      ?.addEventListener("click", () => this.saveVMUnkernelAssetBaseUrl());

    root
      .querySelector('[data-action="save-vm-boot-host"]')
      ?.addEventListener("click", () => this.saveVMBootHost());

    root
      .querySelector('[data-action="save-vm-network-relay-url"]')
      ?.addEventListener("click", () => this.saveVMNetworkRelayURL());
  }

  /**
   * Set up reactive effects.
   */
  setupEffects() {
    effect(() => {
      if (orchestratorStore.ready) {
        void (async () => {
          this.db = await getDb();
          this.orchestrator = orchestratorStore.orchestrator;
          this.subscribeToVMStatus();
          await this.render();
        })();
      }
    });
  }

  subscribeToVMStatus() {
    this.statusListenerCleanup?.();
    this.statusListenerCleanup = null;

    const events = (this.orchestrator as any)?.events;
    if (!events?.on) {
      return;
    }

    const listener = (status: VMStatus) => {
      this.updateStatusSummary(status);
    };
    events.on("vm-status", listener);
    this.statusListenerCleanup = () => {
      events.off?.("vm-status", listener);
    };
  }

  updateEngineVisibility(engine: VMEngine) {
    const root = this.shadowRoot;
    if (!root) {
      return;
    }

    const unkernelGroup = root.querySelector('[data-engine-group="unkernel"]');
    const v86Group = root.querySelector('[data-engine-group="v86"]');

    if (unkernelGroup) {
      unkernelGroup.classList.toggle("hidden", engine !== "unkernel");
    }

    if (v86Group) {
      v86Group.classList.toggle("hidden", engine !== "v86");
    }
  }

  updateStatusSummary(status?: VMStatus) {
    const root = this.shadowRoot;
    if (!root) {
      return;
    }

    const el = root.querySelector(
      '[data-role="vm-status-summary"]',
    ) as HTMLElement | null;
    if (!el) {
      return;
    }

    const engineSelect = root.querySelector(
      '[data-setting="vm-engine-select"]',
    ) as HTMLSelectElement | null;
    const selectedEngine = normalizeEngine(
      status?.engine ?? engineSelect?.value ?? this.orchestrator?.vmEngine,
    );
    const engineLabel =
      selectedEngine === "v86" ? "v86 (compatibility)" : "Unkernel (default)";

    const vmStatus = status ?? this.orchestrator?.vmStatus;
    if (
      !vmStatus ||
      (!vmStatus.ready && !vmStatus.booting && !vmStatus.error)
    ) {
      el.dataset.state = "idle";
      el.textContent = `Backend: ${engineLabel} — Ready when enabled`;
      return;
    }

    if (vmStatus.error) {
      el.dataset.state = "error";
      el.textContent = `Backend: ${engineLabel} — ${vmStatus.error}`;
      return;
    }

    if (vmStatus.ready) {
      el.dataset.state = "ready";
      const modeSuffix = vmStatus.mode ? ` (${vmStatus.mode})` : "";
      el.textContent = `Backend: ${engineLabel}${modeSuffix} — Running`;
      return;
    }

    el.dataset.state = "booting";
    el.textContent = `Backend: ${engineLabel} — Booting...`;
  }

  /**
   * Load and populate all WebVM settings fields.
   */
  async render() {
    if (!this.db) {
      return;
    }

    const root = this.shadowRoot;
    if (!root) {
      return;
    }

    try {
      // Backend engine
      const vmEngineSelect = root.querySelector(
        '[data-setting="vm-engine-select"]',
      ) as HTMLSelectElement | null;
      const vmEngine = await getConfig(this.db, CONFIG_KEYS.VM_ENGINE);
      const normalizedVMEngine = normalizeEngine(vmEngine);
      if (vmEngineSelect) {
        vmEngineSelect.value = normalizedVMEngine;
      }
      this.updateEngineVisibility(normalizedVMEngine);

      // Boot mode
      const vmBootModeSelect = root.querySelector(
        '[data-setting="vm-boot-mode-select"]',
      ) as HTMLSelectElement | null;
      const vmBootMode = await getConfig(this.db, CONFIG_KEYS.VM_BOOT_MODE);
      const normalizedVMBootMode =
        vmBootMode === "disabled" ||
        vmBootMode === "9p" ||
        vmBootMode === "ext2" ||
        vmBootMode === "auto"
          ? vmBootMode
          : "disabled";
      if (vmBootModeSelect) {
        vmBootModeSelect.value = normalizedVMBootMode;
      }

      // Bash timeout
      const vmBashTimeoutInput = root.querySelector(
        '[data-setting="vm-bash-timeout-input"]',
      ) as HTMLInputElement | null;
      const vmBashTimeoutRaw = await getConfig(
        this.db,
        CONFIG_KEYS.VM_BASH_TIMEOUT_SEC,
      );
      const vmBashTimeoutParsed = Number(vmBashTimeoutRaw);
      const normalizedVMBashTimeout = Number.isFinite(vmBashTimeoutParsed)
        ? Math.min(
            Math.max(Math.floor(vmBashTimeoutParsed), 1),
            BASH_MAX_TIMEOUT_SEC,
          )
        : BASH_DEFAULT_TIMEOUT_SEC;
      if (vmBashTimeoutInput) {
        vmBashTimeoutInput.value = String(normalizedVMBashTimeout);
      }

      // Unkernel asset base URL
      const vmUnkernelAssetInput = root.querySelector(
        '[data-setting="vm-unkernel-asset-base-url-input"]',
      ) as HTMLInputElement | null;
      const vmUnkernelAssetRaw = await getConfig(
        this.db,
        CONFIG_KEYS.VM_UNKERNEL_ASSET_BASE_URL,
      );
      if (vmUnkernelAssetInput) {
        vmUnkernelAssetInput.value =
          typeof vmUnkernelAssetRaw === "string"
            ? vmUnkernelAssetRaw.trim()
            : DEFAULT_UNKERNEL_ASSET_BASE_URL;
      }

      // Boot host (v86)
      const vmBootHostInput = root.querySelector(
        '[data-setting="vm-boot-host-input"]',
      ) as HTMLInputElement | null;
      const vmBootHostRaw = await getConfig(this.db, CONFIG_KEYS.VM_BOOT_HOST);
      if (vmBootHostInput) {
        vmBootHostInput.value =
          typeof vmBootHostRaw === "string"
            ? vmBootHostRaw.trim()
            : DEFAULT_VM_BOOT_HOST;
      }

      // Network relay URL (v86)
      const vmNetworkRelayURLInput = root.querySelector(
        '[data-setting="vm-network-relay-url-input"]',
      ) as HTMLInputElement | null;
      const vmNetworkRelayURLRaw = await getConfig(
        this.db,
        CONFIG_KEYS.VM_NETWORK_RELAY_URL,
      );
      if (vmNetworkRelayURLInput && typeof vmNetworkRelayURLRaw === "string") {
        vmNetworkRelayURLInput.value = vmNetworkRelayURLRaw.trim();
      }

      this.updateStatusSummary();
    } catch (e) {
      console.warn("Could not load WebVM settings:", e);
    }
  }

  /**
   * Save VM backend engine.
   */
  async saveVMEngine() {
    if (!this.orchestrator || !this.db) {
      return;
    }

    const root = this.shadowRoot;
    if (!root) {
      return;
    }

    const select = root.querySelector(
      '[data-setting="vm-engine-select"]',
    ) as HTMLSelectElement | null;
    const engine = normalizeEngine(select?.value);
    this.updateEngineVisibility(engine);

    try {
      await setVMEngine(this.orchestrator, this.db, engine);
      this.updateStatusSummary();
      showSuccess("WebVM backend saved", 3000);
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      showError("Error saving WebVM backend: " + errorMsg, 6000);
    }
  }

  /**
   * Save default bash timeout.
   */
  async saveVMBashTimeout() {
    if (!this.orchestrator || !this.db) {
      return;
    }

    const root = this.shadowRoot;
    if (!root) {
      return;
    }

    const input = root.querySelector(
      '[data-setting="vm-bash-timeout-input"]',
    ) as HTMLInputElement | null;
    const parsed = Number(input?.value);

    if (!Number.isFinite(parsed)) {
      showWarning("Please enter a valid timeout in seconds", 3000);

      return;
    }

    const normalized = Math.min(
      Math.max(Math.floor(parsed), 1),
      BASH_MAX_TIMEOUT_SEC,
    );
    if (input) {
      input.value = String(normalized);
    }

    try {
      await setVMBashTimeout(this.orchestrator, this.db, normalized);
      showSuccess("WebVM bash timeout saved", 3000);
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      showError("Error saving WebVM bash timeout: " + errorMsg, 6000);
    }
  }

  /**
   * Save Unkernel asset base URL override.
   */
  async saveVMUnkernelAssetBaseUrl() {
    if (!this.orchestrator || !this.db) {
      return;
    }

    const root = this.shadowRoot;
    if (!root) {
      return;
    }

    const input = root.querySelector(
      '[data-setting="vm-unkernel-asset-base-url-input"]',
    ) as HTMLInputElement | null;
    const value = input?.value?.trim() || "";

    if (value) {
      try {
        const parsed = new URL(value);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
          throw new Error("Asset host must use http:// or https://");
        }
      } catch {
        showWarning("Please enter a valid HTTP(S) Unkernel asset URL", 3500);

        return;
      }
    }

    try {
      await setVMUnkernelAssetBaseUrl(this.orchestrator, this.db, value);
      showSuccess("Unkernel asset URL saved", 3000);
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      showError("Error saving Unkernel asset URL: " + errorMsg, 6000);
    }
  }

  /**
   * Save boot host URL (v86).
   */
  async saveVMBootHost() {
    if (!this.orchestrator || !this.db) {
      return;
    }

    const root = this.shadowRoot;
    if (!root) {
      return;
    }

    const input = root.querySelector(
      '[data-setting="vm-boot-host-input"]',
    ) as HTMLInputElement | null;
    const value = input?.value?.trim() || "";

    if (value) {
      try {
        const parsed = new URL(value);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
          throw new Error("Boot host must use http:// or https://");
        }
      } catch {
        showWarning("Please enter a valid HTTP(S) boot host URL", 3500);

        return;
      }
    }

    try {
      await setVMBootHost(this.orchestrator, this.db, value);
      showSuccess("WebVM boot host saved", 3000);
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      showError("Error saving WebVM boot host: " + errorMsg, 6000);
    }
  }

  /**
   * Save VM boot mode.
   */
  async saveVMBootMode() {
    if (!this.orchestrator || !this.db) {
      return;
    }

    const root = this.shadowRoot;
    if (!root) {
      return;
    }

    const select = root.querySelector(
      '[data-setting="vm-boot-mode-select"]',
    ) as HTMLSelectElement | null;
    const selected = select?.value || "disabled";
    const mode =
      selected === "disabled" ||
      selected === "9p" ||
      selected === "ext2" ||
      selected === "auto"
        ? selected
        : "disabled";

    try {
      await setVMBootMode(this.orchestrator, this.db, mode);
      this.updateStatusSummary();
      showSuccess("WebVM boot mode saved", 3000);
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      showError("Error saving WebVM mode: " + errorMsg, 6000);
    }
  }

  /**
   * Save network relay URL (v86).
   */
  async saveVMNetworkRelayURL() {
    if (!this.orchestrator || !this.db) {
      return;
    }

    const root = this.shadowRoot;
    if (!root) {
      return;
    }

    const input = root.querySelector(
      '[data-setting="vm-network-relay-url-input"]',
    ) as HTMLInputElement | null;
    const value = input?.value?.trim() || "";

    if (value) {
      try {
        const parsed = new URL(value);
        if (parsed.protocol !== "ws:" && parsed.protocol !== "wss:") {
          throw new Error("Relay URL must use ws:// or wss://");
        }
      } catch {
        showWarning("Please enter a valid ws:// or wss:// relay URL", 3500);

        return;
      }
    }

    if (input) {
      input.value = value;
    }

    try {
      await setVMNetworkRelayURL(this.orchestrator, this.db, value);
      showSuccess("WebVM relay URL saved", 3000);
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      showError("Error saving WebVM relay URL: " + errorMsg, 6000);
    }
  }
}

defineElement(elementName, ShadowClawWebvm);
