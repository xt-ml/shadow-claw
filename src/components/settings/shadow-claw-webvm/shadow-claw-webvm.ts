import {
  BASH_DEFAULT_TIMEOUT_SEC,
  BASH_MAX_TIMEOUT_SEC,
  CONFIG_KEYS,
  DEFAULT_VM_BOOT_HOST,
  DEFAULT_VM_BOOT_MODE,
  DEFAULT_VM_ENGINE,
} from "../../../config/config.js";

import { effect } from "../../../core/effect.js";

import {
  resetVMUnkernelDataDisk,
  setVMBootHost,
  setVMBootMode,
  setVMEngine,
  setVMNetworkRelayURL,
  setVMUnkernelAlpineMirror,
  setVMUnkernelAssetBaseUrl,
  setVMUnkernelDataDiskMode,
  setVMUnkernelDataDiskSizeGiB,
  setVMUnkernelDebianMirror,
  setVMUnkernelGatewayUrl,
  setVMUnkernelImage,
  setVMUnkernelMemoryMiB,
  setVMUnkernelNetMode,
  setVMUnkernelWispUrl,
  setVMSoundEnabled,
  setVMUsbEnabled,
  setVMBluetoothEnabled,
  setVMBluetoothServices,
  setVMSerialEnabled,
  setVMX11Backdrop,
  setVMX11Enabled,
  setVMX11KeyboardConfig,
  setVMX11Transport,
  toggleVMX11Keyboard,
} from "../../../core/orchestrator/utils/operations/vm.js";

import { setVMBashTimeout } from "../../../core/orchestrator/utils/settings.js";
import { getDb } from "../../../db/db.js";
import { getConfig } from "../../../db/get-config.js";
import {
  formatVmUsbLabel,
  getSharedVmUsbHost,
  isWebUsbSupported,
} from "../../../utils/vm-usb-host.js";
import {
  getSharedVmBluetoothHost,
  isWebBluetoothSupported,
} from "../../../utils/vm-bluetooth-host.js";
import {
  formatVmSerialLabel,
  getSharedVmSerialHost,
  isWebSerialSupported,
} from "../../../utils/vm-serial-host.js";
import {
  DEFAULT_UNKERNEL_ASSET_BASE_URL,
  DEFAULT_UNKERNEL_DISTRO,
  UNKERNEL_RELEASE_TAG,
  compareUnkernelReleaseTags,
  fetchAvailableDistrosForKernel,
  fetchPublishedUnkernelReleases,
  normalizeUnkernelDistro,
  normalizeUnkernelReleaseTag,
  type PublishedUnkernelRelease,
  type UnkernelDistro,
} from "../../../shell/unkernel-assets.js";
import {
  clearUnkernelAssetCache,
  getUnkernelAssetCacheStatus,
  precacheUnkernelAssets,
  type UnkernelAssetCacheStatus,
} from "../../../shell/unkernel-asset-cache.js";
import { formatFileSize } from "../../../utils/workspace-fs.js";
import {
  normalizeUnkernelDataDiskMode,
  normalizeUnkernelDataDiskSizeGiB,
  normalizeUnkernelMemoryMiB,
  normalizeUnkernelNetMode,
  normalizeUnkernelPackageMirrorUrl,
} from "../../../shell/unkernel-vm.js";
import type { VMEngine, VMStatus } from "../../../shell/vm.js";
import { normalizeX11Transport } from "../../../shell/x11-guest-helper.js";
import { orchestratorStore } from "../../../stores/orchestrator.js";
import { showError, showSuccess, showWarning } from "../../../ui/toast.js";
import { parseBooleanConfig } from "../../../utils/parse-boolean-config.js";
import { resolveWebVMRecipesDistro } from "../../../utils/webvm-config.js";

import type { Orchestrator } from "../../../core/orchestrator/orchestrator.js";
import type { ShadowClawDatabase } from "../../../db/types.js";

import ShadowClawElement, { defineElement } from "../../shadow-claw-element.js";
import { renderWebVMError } from "../../common/webvm-status.js";
import shadowClawWebvmStyles from "./shadow-claw-webvm.css" with { type: "css" };
import shadowClawWebvmTemplate from "./shadow-claw-webvm.html" with { type: "html" };

const elementName = "shadow-claw-webvm";
const CUSTOM_MIRROR_OPTION = "__custom__";

function getPackageMirrorSelectors(distro: UnkernelDistro): {
  select: string;
  customInput: string;
} {
  return distro === "debian"
    ? {
        select: '[data-setting="vm-unkernel-debian-mirror-select"]',
        customInput: '[data-setting="vm-unkernel-debian-mirror-custom-input"]',
      }
    : {
        select: '[data-setting="vm-unkernel-alpine-mirror-select"]',
        customInput: '[data-setting="vm-unkernel-alpine-mirror-custom-input"]',
      };
}

function normalizeEngine(value: unknown): VMEngine {
  return value === "v86" ? "v86" : DEFAULT_VM_ENGINE;
}

function formatDistroLabel(distro: UnkernelDistro): string {
  return distro === "debian" ? "Debian Linux" : "Alpine Linux (Default)";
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
  usbEffectCleanup: (() => void) | null = null;
  bluetoothEffectCleanup: (() => void) | null = null;
  serialEffectCleanup: (() => void) | null = null;
  domListenersAbortController: AbortController | null = null;
  selectedUnkernelReleaseTag: string = UNKERNEL_RELEASE_TAG;
  selectedUnkernelDistro: UnkernelDistro = DEFAULT_UNKERNEL_DISTRO;
  savedUnkernelReleaseTag: string = UNKERNEL_RELEASE_TAG;
  savedUnkernelDistro: UnkernelDistro = DEFAULT_UNKERNEL_DISTRO;
  publishedUnkernelReleases: PublishedUnkernelRelease[] = [
    { tag: UNKERNEL_RELEASE_TAG },
  ];
  kernelDistrosCache = new Map<string, UnkernelDistro[]>();
  distroRequestSeq = 0;
  activeEngine: VMEngine = DEFAULT_VM_ENGINE;
  hasLoadedPublishedUnkernelReleases = false;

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
    this.domListenersAbortController?.abort();
    this.domListenersAbortController = null;
    this.statusListenerCleanup?.();
    this.statusListenerCleanup = null;
    this.usbEffectCleanup?.();
    this.usbEffectCleanup = null;
    this.bluetoothEffectCleanup?.();
    this.bluetoothEffectCleanup = null;
    this.serialEffectCleanup?.();
    this.serialEffectCleanup = null;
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

    this.domListenersAbortController?.abort();
    const controller = new AbortController();
    this.domListenersAbortController = controller;
    const { signal } = controller;

    root.querySelector('[data-setting="vm-engine-select"]')?.addEventListener(
      "change",
      (event) => {
        const target = event.target as HTMLSelectElement | null;
        const engine = normalizeEngine(target?.value);
        this.updateEngineVisibility(engine);
        if (engine === "unkernel" && !this.hasLoadedPublishedUnkernelReleases) {
          void this.refreshPublishedUnkernelReleases();
        }
      },
      { signal },
    );

    root
      .querySelector('[data-action="save-vm-engine"]')
      ?.addEventListener("click", () => this.saveVMEngine(), { signal });

    root
      .querySelector('[data-setting="vm-boot-mode-select"]')
      ?.addEventListener(
        "change",
        (event) => {
          const target = event.target as HTMLSelectElement;
          this.updateBootModeControls(target.value);
        },
        { signal },
      );

    root
      .querySelector('[data-action="save-vm-boot-mode"]')
      ?.addEventListener("click", () => this.saveVMBootMode(), { signal });

    root
      .querySelector('[data-action="save-vm-bash-timeout"]')
      ?.addEventListener("click", () => this.saveVMBashTimeout(), { signal });

    root
      .querySelector('[data-action="save-vm-unkernel-asset-base-url"]')
      ?.addEventListener("click", () => this.saveVMUnkernelAssetBaseUrl(), {
        signal,
      });

    root
      .querySelector('[data-action="refresh-vm-unkernel-releases"]')
      ?.addEventListener(
        "click",
        () => {
          if (this.isKioskModeLocked()) {
            return;
          }
          void this.refreshPublishedUnkernelReleases({ forceRefresh: true });
        },
        { signal },
      );

    root
      .querySelector('[data-role="vm-unkernel-kernel-list"]')
      ?.addEventListener(
        "change",
        (event) => {
          if (this.isKioskModeLocked()) {
            return;
          }
          const target = event.target as HTMLInputElement | null;
          if (
            target instanceof HTMLInputElement &&
            target.name === "vm-unkernel-release"
          ) {
            void this.handleKernelSelectionChange(target.value);
          }
        },
        { signal },
      );

    root
      .querySelector('[data-setting="vm-unkernel-distro-select"]')
      ?.addEventListener(
        "change",
        (event) => {
          if (this.isKioskModeLocked()) {
            return;
          }
          const target = event.target as HTMLSelectElement | null;
          this.selectedUnkernelDistro = normalizeUnkernelDistro(target?.value);
        },
        { signal },
      );

    root
      .querySelector('[data-action="save-vm-unkernel-image"]')
      ?.addEventListener("click", () => this.saveVMUnkernelImage(), { signal });

    root
      .querySelector('[data-action="cache-vm-unkernel-assets"]')
      ?.addEventListener("click", () => this.cacheVMUnkernelAssets(), {
        signal,
      });

    root
      .querySelector('[data-action="clear-vm-unkernel-cache"]')
      ?.addEventListener("click", () => this.clearVMUnkernelCache(), {
        signal,
      });

    root
      .querySelector('[data-action="save-vm-unkernel-net-mode"]')
      ?.addEventListener("click", () => this.saveVMUnkernelNetMode(), {
        signal,
      });

    for (const distro of ["alpine", "debian"] as const) {
      const selectors = getPackageMirrorSelectors(distro);
      root.querySelector(selectors.select)?.addEventListener(
        "change",
        () => {
          const select = root.querySelector(
            selectors.select,
          ) as HTMLSelectElement | null;
          const customInput = root.querySelector(
            selectors.customInput,
          ) as HTMLInputElement | null;
          if (!select || !customInput) {
            return;
          }
          const isCustom = select.value === CUSTOM_MIRROR_OPTION;
          customInput.hidden = !isCustom;
          if (isCustom) {
            customInput.focus();
          }
        },
        { signal },
      );
      root
        .querySelector(`[data-action="save-vm-unkernel-${distro}-mirror"]`)
        ?.addEventListener(
          "click",
          () => this.saveVMUnkernelPackageMirror(distro),
          { signal },
        );
    }

    root
      .querySelector('[data-action="save-vm-unkernel-wisp-url"]')
      ?.addEventListener("click", () => this.saveVMUnkernelWispUrl(), {
        signal,
      });

    root
      .querySelector('[data-action="save-vm-unkernel-gateway-url"]')
      ?.addEventListener("click", () => this.saveVMUnkernelGatewayUrl(), {
        signal,
      });

    root
      .querySelector('[data-action="save-vm-unkernel-memory-mib"]')
      ?.addEventListener("click", () => this.saveVMUnkernelMemoryMiB(), {
        signal,
      });

    root
      .querySelector('[data-action="save-vm-unkernel-data-disk-mode"]')
      ?.addEventListener("click", () => this.saveVMUnkernelDataDiskMode(), {
        signal,
      });

    root
      .querySelector('[data-action="save-vm-unkernel-data-disk-size"]')
      ?.addEventListener("click", () => this.saveVMUnkernelDataDiskSize(), {
        signal,
      });

    root
      .querySelector('[data-action="reset-vm-unkernel-data-disk"]')
      ?.addEventListener("click", () => this.resetVMUnkernelDataDisk(), {
        signal,
      });

    root
      .querySelector('[data-setting="vm-sound-enabled-toggle"]')
      ?.addEventListener(
        "change",
        (event) => {
          const target = event.target as HTMLInputElement | null;
          void this.saveVMSoundEnabled(Boolean(target?.checked));
        },
        { signal },
      );

    if (isWebUsbSupported()) {
      root
        .querySelector('[data-setting="vm-usb-enabled-toggle"]')
        ?.addEventListener(
          "change",
          (event) => {
            const target = event.target as HTMLInputElement | null;
            void this.saveVMUsbEnabled(Boolean(target?.checked));
          },
          { signal },
        );

      root
        .querySelector('[data-action="connect-vm-usb"]')
        ?.addEventListener("click", () => void this.connectVMUsbDevice(), {
          signal,
        });
    }

    if (isWebBluetoothSupported()) {
      root
        .querySelector('[data-setting="vm-bluetooth-enabled-toggle"]')
        ?.addEventListener(
          "change",
          (event) => {
            const target = event.target as HTMLInputElement | null;
            void this.saveVMBluetoothEnabled(Boolean(target?.checked));
          },
          { signal },
        );

      root
        .querySelector('[data-action="save-vm-bluetooth-services"]')
        ?.addEventListener("click", () => void this.saveVMBluetoothServices(), {
          signal,
        });

      root
        .querySelector('[data-action="connect-vm-bluetooth"]')
        ?.addEventListener(
          "click",
          () => void this.connectVMBluetoothDevice(),
          { signal },
        );
    }

    if (isWebSerialSupported()) {
      root
        .querySelector('[data-setting="vm-serial-enabled-toggle"]')
        ?.addEventListener(
          "change",
          (event) => {
            const target = event.target as HTMLInputElement | null;
            void this.saveVMSerialEnabled(Boolean(target?.checked));
          },
          { signal },
        );

      root
        .querySelector('[data-action="connect-vm-serial"]')
        ?.addEventListener("click", () => void this.connectVMSerialPort(), {
          signal,
        });
    }

    root
      .querySelector('[data-setting="vm-x11-enabled-toggle"]')
      ?.addEventListener(
        "change",
        (event) => {
          const target = event.target as HTMLInputElement | null;
          void this.saveVMX11Enabled(Boolean(target?.checked));
        },
        { signal },
      );

    root
      .querySelector('[data-setting="vm-x11-backdrop-toggle"]')
      ?.addEventListener(
        "change",
        (event) => {
          const target = event.target as HTMLInputElement | null;
          void this.saveVMX11Backdrop(Boolean(target?.checked));
        },
        { signal },
      );

    root
      .querySelector('[data-action="save-vm-x11-transport"]')
      ?.addEventListener("click", () => this.saveVMX11Transport(), { signal });

    root
      .querySelector('[data-action="save-vm-x11-keyboard"]')
      ?.addEventListener("click", () => this.saveVMX11Keyboard(), { signal });

    root
      .querySelector('[data-action="toggle-vm-x11-keyboard"]')
      ?.addEventListener("click", () => this.handleToggleVMX11Keyboard(), {
        signal,
      });

    root
      .querySelector('[data-action="save-vm-boot-host"]')
      ?.addEventListener("click", () => this.saveVMBootHost(), { signal });

    root
      .querySelector('[data-action="save-vm-network-relay-url"]')
      ?.addEventListener("click", () => this.saveVMNetworkRelayURL(), {
        signal,
      });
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
      if (status?.ready) {
        void this.refreshUnkernelOfflineCacheStatus();
      }
    };
    const terminalClosedListener = (payload?: {
      ok?: boolean;
      exited?: boolean;
      bootMode?: string;
    }) => {
      const nextMode = payload?.bootMode;
      if (
        nextMode !== "disabled" &&
        nextMode !== "auto" &&
        nextMode !== "9p" &&
        nextMode !== "ext2"
      ) {
        return;
      }

      const select = this.shadowRoot?.querySelector(
        '[data-setting="vm-boot-mode-select"]',
      ) as HTMLSelectElement | null;
      if (select) {
        select.value = nextMode;
      }
      this.updateBootModeControls(nextMode);
      this.updateStatusSummary();
    };
    events.on("vm-status", listener);
    events.on("vm-terminal-closed", terminalClosedListener);
    this.statusListenerCleanup = () => {
      events.off?.("vm-status", listener);
      events.off?.("vm-terminal-closed", terminalClosedListener);
    };
  }

  isUnkernelEngineSelected(): boolean {
    const select = this.shadowRoot?.querySelector(
      '[data-setting="vm-engine-select"]',
    ) as HTMLSelectElement | null;
    const engine = select ? normalizeEngine(select.value) : this.activeEngine;
    return engine === "unkernel";
  }

  updateEngineVisibility(engine: VMEngine) {
    this.activeEngine = engine;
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

  isKioskModeLocked(): boolean {
    return orchestratorStore.webvmConfig?.mode === "kiosk";
  }

  getEffectiveUiDistro(): UnkernelDistro {
    if (this.isKioskModeLocked()) {
      const recipes = orchestratorStore.webvmConfig?.recipes ?? [];
      try {
        return resolveWebVMRecipesDistro(recipes);
      } catch {
        return DEFAULT_UNKERNEL_DISTRO;
      }
    }
    return this.selectedUnkernelDistro;
  }

  updateKioskImageControlsLock() {
    const root = this.shadowRoot;
    if (!root) {
      return;
    }
    const locked = this.isKioskModeLocked();
    const fieldset = root.querySelector(
      '[data-role="vm-unkernel-image-settings"]',
    ) as HTMLFieldSetElement | null;
    if (fieldset) {
      fieldset.disabled = locked;
    }

    const lockNote = root.querySelector(
      '[data-role="vm-unkernel-kiosk-lock-note"]',
    ) as HTMLElement | null;
    if (lockNote) {
      lockNote.hidden = !locked;
    }

    const distroSelect = root.querySelector(
      '[data-setting="vm-unkernel-distro-select"]',
    ) as HTMLSelectElement | null;
    if (distroSelect) {
      distroSelect.disabled = locked;
      if (locked) {
        distroSelect.setAttribute("aria-disabled", "true");
      } else {
        distroSelect.removeAttribute("aria-disabled");
      }
    }

    for (const selector of [
      '[data-action="refresh-vm-unkernel-releases"]',
      '[data-action="save-vm-unkernel-image"]',
    ]) {
      const btn = root.querySelector(selector) as HTMLButtonElement | null;
      if (btn) {
        btn.disabled = locked;
        if (locked) {
          btn.setAttribute("aria-disabled", "true");
        } else {
          btn.removeAttribute("aria-disabled");
        }
      }
    }

    const radios = root.querySelectorAll<HTMLInputElement>(
      'input[name="vm-unkernel-release"]',
    );
    radios.forEach((radio) => {
      radio.disabled = locked;
    });
  }

  renderKernelReleaseList() {
    const root = this.shadowRoot;
    if (!root) {
      return;
    }
    const listEl = root.querySelector(
      '[data-role="vm-unkernel-kernel-list"]',
    ) as HTMLElement | null;
    if (!listEl) {
      return;
    }

    const locked = this.isKioskModeLocked();
    const tags = new Set<string>(
      this.publishedUnkernelReleases.map((r) => r.tag),
    );
    tags.add(this.selectedUnkernelReleaseTag);
    const sortedTags = Array.from(tags).sort((a, b) =>
      compareUnkernelReleaseTags(b, a),
    );

    listEl.replaceChildren();
    sortedTags.forEach((tag, index) => {
      const label = document.createElement("label");
      label.className = "vm-kernel-option";

      const radio = document.createElement("input");
      radio.type = "radio";
      radio.name = "vm-unkernel-release";
      radio.value = tag;
      radio.checked = tag === this.selectedUnkernelReleaseTag;
      radio.disabled = locked;

      const tagSpan = document.createElement("span");
      tagSpan.className = "vm-kernel-tag";
      tagSpan.textContent = tag;

      label.append(radio, tagSpan);

      if (index === 0) {
        const latestBadge = document.createElement("span");
        latestBadge.className = "vm-kernel-badge";
        latestBadge.textContent = "Latest";
        label.appendChild(latestBadge);
      }

      if (tag === UNKERNEL_RELEASE_TAG) {
        const defaultBadge = document.createElement("span");
        defaultBadge.className = "vm-kernel-badge";
        defaultBadge.textContent = "Default";
        label.appendChild(defaultBadge);
      }

      listEl.appendChild(label);
    });
  }

  renderDistroOptions(distros: readonly UnkernelDistro[]) {
    const root = this.shadowRoot;
    if (!root) {
      return;
    }
    const select = root.querySelector(
      '[data-setting="vm-unkernel-distro-select"]',
    ) as HTMLSelectElement | null;
    if (!select) {
      return;
    }

    const available: UnkernelDistro[] =
      distros.length > 0 ? [...distros] : [DEFAULT_UNKERNEL_DISTRO];
    const targetDistro = this.isKioskModeLocked()
      ? this.getEffectiveUiDistro()
      : available.includes(this.selectedUnkernelDistro)
        ? this.selectedUnkernelDistro
        : available[0]!;

    if (!this.isKioskModeLocked()) {
      this.selectedUnkernelDistro = targetDistro;
    }
    if (!available.includes(targetDistro)) {
      available.push(targetDistro);
    }

    select.replaceChildren();
    for (const distro of available) {
      const opt = document.createElement("option");
      opt.value = distro;
      opt.textContent = formatDistroLabel(distro);
      select.appendChild(opt);
    }
    select.value = targetDistro;
    this.updateKioskImageControlsLock();
  }

  getOfflineFallbackDistrosForTag(tag: string): UnkernelDistro[] {
    const normalizedTag = normalizeUnkernelReleaseTag(tag);
    if (
      normalizedTag === this.savedUnkernelReleaseTag &&
      this.savedUnkernelDistro !== DEFAULT_UNKERNEL_DISTRO
    ) {
      return [DEFAULT_UNKERNEL_DISTRO, this.savedUnkernelDistro];
    }
    return [DEFAULT_UNKERNEL_DISTRO];
  }

  async loadDistrosForSelectedKernel(tag: string) {
    if (!this.isUnkernelEngineSelected()) {
      return;
    }
    const normalizedTag = normalizeUnkernelReleaseTag(tag);
    const cached = this.kernelDistrosCache.get(normalizedTag);
    if (cached) {
      this.renderDistroOptions(cached);
      return;
    }

    const fallbackDistros = this.getOfflineFallbackDistrosForTag(normalizedTag);
    const reqId = ++this.distroRequestSeq;
    const statusEl = this.shadowRoot?.querySelector(
      '[data-role="vm-unkernel-releases-status"]',
    ) as HTMLElement | null;
    if (statusEl && !this.isKioskModeLocked()) {
      statusEl.textContent = `Checking distributions for ${normalizedTag}…`;
    }

    try {
      const distros = await fetchAvailableDistrosForKernel(normalizedTag, {
        assetBaseUrl: this.resolveActiveUnkernelAssetBaseUrl(),
        fallbackDistros,
      });
      if (reqId !== this.distroRequestSeq) {
        return;
      }
      this.kernelDistrosCache.set(normalizedTag, distros);
      this.renderDistroOptions(distros);
      if (statusEl && !this.isKioskModeLocked()) {
        statusEl.textContent = `${this.publishedUnkernelReleases.length} published kernel(s) — ${distros.join(", ")} available`;
      }
    } catch {
      if (reqId !== this.distroRequestSeq) {
        return;
      }
      this.renderDistroOptions(fallbackDistros);
    }
  }

  async handleKernelSelectionChange(rawTag: string) {
    if (this.isKioskModeLocked()) {
      return;
    }
    const nextTag = normalizeUnkernelReleaseTag(rawTag);
    this.selectedUnkernelReleaseTag = nextTag;
    await this.loadDistrosForSelectedKernel(nextTag);
  }

  async refreshPublishedUnkernelReleases(
    options: { forceRefresh?: boolean } = {},
  ) {
    const root = this.shadowRoot;
    if (!root) {
      return;
    }
    if (!this.isUnkernelEngineSelected()) {
      return;
    }
    this.hasLoadedPublishedUnkernelReleases = true;
    if (options.forceRefresh) {
      this.kernelDistrosCache.clear();
    }
    const statusEl = root.querySelector(
      '[data-role="vm-unkernel-releases-status"]',
    ) as HTMLElement | null;
    const refreshBtn = root.querySelector(
      '[data-action="refresh-vm-unkernel-releases"]',
    ) as HTMLButtonElement | null;

    if (refreshBtn && !this.isKioskModeLocked()) {
      refreshBtn.disabled = true;
    }
    if (statusEl) {
      statusEl.textContent = this.isKioskModeLocked()
        ? "Locked by kiosk recipe"
        : "Discovering published kernels…";
    }

    try {
      const releases = await fetchPublishedUnkernelReleases({
        assetBaseUrl: this.resolveActiveUnkernelAssetBaseUrl(),
      });
      if (releases.length > 0) {
        this.publishedUnkernelReleases = releases;
        if (statusEl && !this.isKioskModeLocked()) {
          statusEl.textContent = `${releases.length} published kernel(s) discovered`;
        }
      }
    } catch {
      const fallbackTags = Array.from(
        new Set([this.selectedUnkernelReleaseTag, UNKERNEL_RELEASE_TAG]),
      ).sort((a, b) => compareUnkernelReleaseTags(b, a));
      this.publishedUnkernelReleases = fallbackTags.map((tag) => ({ tag }));
      if (statusEl && !this.isKioskModeLocked()) {
        statusEl.textContent =
          "Showing default kernel (live discovery unavailable)";
      }
    } finally {
      if (refreshBtn) {
        refreshBtn.disabled = this.isKioskModeLocked();
      }
    }

    this.renderKernelReleaseList();
    if (this.isKioskModeLocked()) {
      this.renderDistroOptions([this.getEffectiveUiDistro()]);
    } else {
      await this.loadDistrosForSelectedKernel(this.selectedUnkernelReleaseTag);
    }
  }

  updateBootModeControls(mode: string) {
    const settings = this.shadowRoot?.querySelector(
      '[data-role="vm-dependent-settings"]',
    );
    if (settings instanceof HTMLFieldSetElement) {
      settings.disabled = mode !== "auto" && mode !== "9p" && mode !== "ext2";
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
      renderWebVMError(el, `Backend: ${engineLabel} — `, vmStatus.error);
      return;
    }

    if (vmStatus.ready) {
      el.dataset.state = "ready";
      const modeParts: string[] = [];
      if (vmStatus.mode) {
        modeParts.push(vmStatus.mode);
      }
      if (vmStatus.netMode) {
        modeParts.push(vmStatus.netMode);
      }
      if (vmStatus.diskMode) {
        modeParts.push(vmStatus.diskMode);
      }
      if (vmStatus.distro) {
        modeParts.push(vmStatus.distro);
      }
      const modeSuffix =
        modeParts.length > 0 ? ` (${modeParts.join(", ")})` : "";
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
          : DEFAULT_VM_BOOT_MODE;
      if (vmBootModeSelect) {
        vmBootModeSelect.value = normalizedVMBootMode;
      }
      this.updateBootModeControls(normalizedVMBootMode);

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

      // Unkernel published release tag & distro
      const [vmUnkernelReleaseTagRaw, vmUnkernelDistroRaw] = await Promise.all([
        CONFIG_KEYS.VM_UNKERNEL_RELEASE_TAG
          ? getConfig(this.db, CONFIG_KEYS.VM_UNKERNEL_RELEASE_TAG)
          : Promise.resolve(undefined),
        CONFIG_KEYS.VM_UNKERNEL_DISTRO
          ? getConfig(this.db, CONFIG_KEYS.VM_UNKERNEL_DISTRO)
          : Promise.resolve(undefined),
      ]);
      this.selectedUnkernelReleaseTag = normalizeUnkernelReleaseTag(
        vmUnkernelReleaseTagRaw,
      );
      this.selectedUnkernelDistro =
        normalizeUnkernelDistro(vmUnkernelDistroRaw);
      this.savedUnkernelReleaseTag = this.selectedUnkernelReleaseTag;
      this.savedUnkernelDistro = this.selectedUnkernelDistro;
      this.updateKioskImageControlsLock();
      this.renderKernelReleaseList();
      this.renderDistroOptions([this.getEffectiveUiDistro()]);
      if (normalizedVMEngine === "unkernel") {
        void this.refreshPublishedUnkernelReleases();
      } else {
        this.hasLoadedPublishedUnkernelReleases = false;
      }

      // Unkernel network mode
      const vmUnkernelNetModeSelect = root.querySelector(
        '[data-setting="vm-unkernel-net-mode-select"]',
      ) as HTMLSelectElement | null;
      const vmUnkernelNetModeRaw = await getConfig(
        this.db,
        CONFIG_KEYS.VM_UNKERNEL_NET_MODE,
      );
      if (vmUnkernelNetModeSelect) {
        vmUnkernelNetModeSelect.value =
          normalizeUnkernelNetMode(vmUnkernelNetModeRaw);
      }

      // Unkernel Alpine & Debian package mirror overrides
      const [vmUnkernelAlpineMirrorRaw, vmUnkernelDebianMirrorRaw] =
        await Promise.all([
          CONFIG_KEYS.VM_UNKERNEL_ALPINE_MIRROR
            ? getConfig(this.db, CONFIG_KEYS.VM_UNKERNEL_ALPINE_MIRROR)
            : Promise.resolve(undefined),
          CONFIG_KEYS.VM_UNKERNEL_DEBIAN_MIRROR
            ? getConfig(this.db, CONFIG_KEYS.VM_UNKERNEL_DEBIAN_MIRROR)
            : Promise.resolve(undefined),
        ]);
      this.hydratePackageMirrorControl(
        root,
        "alpine",
        vmUnkernelAlpineMirrorRaw,
      );
      this.hydratePackageMirrorControl(
        root,
        "debian",
        vmUnkernelDebianMirrorRaw,
      );

      // Unkernel Wisp server URL (unconfigured by default)
      const vmUnkernelWispInput = root.querySelector(
        '[data-setting="vm-unkernel-wisp-url-input"]',
      ) as HTMLInputElement | null;
      const vmUnkernelWispRaw = await getConfig(
        this.db,
        CONFIG_KEYS.VM_UNKERNEL_WISP_URL,
      );
      if (vmUnkernelWispInput) {
        vmUnkernelWispInput.value =
          typeof vmUnkernelWispRaw === "string" ? vmUnkernelWispRaw.trim() : "";
      }

      // Unkernel Gateway server URL (unconfigured by default)
      const vmUnkernelGatewayInput = root.querySelector(
        '[data-setting="vm-unkernel-gateway-url-input"]',
      ) as HTMLInputElement | null;
      const vmUnkernelGatewayRaw = await getConfig(
        this.db,
        CONFIG_KEYS.VM_UNKERNEL_GATEWAY_URL,
      );
      if (vmUnkernelGatewayInput) {
        vmUnkernelGatewayInput.value =
          typeof vmUnkernelGatewayRaw === "string"
            ? vmUnkernelGatewayRaw.trim()
            : "";
      }

      // Unkernel memory
      const vmUnkernelMemorySelect = root.querySelector(
        '[data-setting="vm-unkernel-memory-mib-select"]',
      ) as HTMLSelectElement | null;
      const vmUnkernelMemoryRaw = await getConfig(
        this.db,
        CONFIG_KEYS.VM_UNKERNEL_MEMORY_MIB,
      );
      if (vmUnkernelMemorySelect) {
        vmUnkernelMemorySelect.value = String(
          normalizeUnkernelMemoryMiB(vmUnkernelMemoryRaw),
        );
      }

      // Unkernel data disk mode
      const vmUnkernelDiskModeSelect = root.querySelector(
        '[data-setting="vm-unkernel-data-disk-mode-select"]',
      ) as HTMLSelectElement | null;
      const vmUnkernelDiskModeRaw = await getConfig(
        this.db,
        CONFIG_KEYS.VM_UNKERNEL_DATA_DISK_MODE,
      );
      if (vmUnkernelDiskModeSelect) {
        vmUnkernelDiskModeSelect.value = normalizeUnkernelDataDiskMode(
          vmUnkernelDiskModeRaw,
        );
      }

      // Unkernel data disk size
      const vmUnkernelDiskSizeSelect = root.querySelector(
        '[data-setting="vm-unkernel-data-disk-size-gib-select"]',
      ) as HTMLSelectElement | null;
      const vmUnkernelDiskSizeRaw = await getConfig(
        this.db,
        CONFIG_KEYS.VM_UNKERNEL_DATA_DISK_SIZE_GIB,
      );
      if (vmUnkernelDiskSizeSelect) {
        vmUnkernelDiskSizeSelect.value = String(
          normalizeUnkernelDataDiskSizeGiB(vmUnkernelDiskSizeRaw),
        );
      }

      // Sound Output (Web Audio)
      const vmSoundToggle = root.querySelector(
        '[data-setting="vm-sound-enabled-toggle"]',
      ) as HTMLInputElement | null;
      const vmSoundRaw = await getConfig(this.db, CONFIG_KEYS.VM_SOUND_ENABLED);
      if (vmSoundToggle) {
        vmSoundToggle.checked = parseBooleanConfig(vmSoundRaw) !== false;
      }

      // USB Passthrough (WebUSB) — strictly feature-detected
      const vmUsbGroup = root.querySelector(
        '[data-role="vm-usb-settings-group"]',
      ) as HTMLElement | null;
      const usbSupported = isWebUsbSupported();
      if (vmUsbGroup) {
        vmUsbGroup.hidden = !usbSupported;
      }
      if (usbSupported) {
        const vmUsbToggle = root.querySelector(
          '[data-setting="vm-usb-enabled-toggle"]',
        ) as HTMLInputElement | null;
        const vmUsbRaw = CONFIG_KEYS.VM_USB_ENABLED
          ? await getConfig(this.db, CONFIG_KEYS.VM_USB_ENABLED)
          : undefined;
        if (vmUsbToggle) {
          vmUsbToggle.checked = parseBooleanConfig(vmUsbRaw) !== false;
        }
        this.bindVMUsbStateEffect();
      } else {
        this.usbEffectCleanup?.();
        this.usbEffectCleanup = null;
      }

      // Bluetooth Passthrough (Web Bluetooth) — strictly feature-detected
      const vmBtGroup = root.querySelector(
        '[data-role="vm-bluetooth-settings-group"]',
      ) as HTMLElement | null;
      const btSupported = isWebBluetoothSupported();
      if (vmBtGroup) {
        vmBtGroup.hidden = !btSupported;
      }
      if (btSupported) {
        const vmBtToggle = root.querySelector(
          '[data-setting="vm-bluetooth-enabled-toggle"]',
        ) as HTMLInputElement | null;
        const vmBtRaw = CONFIG_KEYS.VM_BLUETOOTH_ENABLED
          ? await getConfig(this.db, CONFIG_KEYS.VM_BLUETOOTH_ENABLED)
          : undefined;
        if (vmBtToggle) {
          vmBtToggle.checked = parseBooleanConfig(vmBtRaw) !== false;
        }
        const vmBtServicesInput = root.querySelector(
          '[data-setting="vm-bluetooth-services-input"]',
        ) as HTMLInputElement | null;
        const vmBtServicesRaw = CONFIG_KEYS.VM_BLUETOOTH_SERVICES
          ? await getConfig(this.db, CONFIG_KEYS.VM_BLUETOOTH_SERVICES)
          : undefined;
        if (typeof vmBtServicesRaw === "string" && vmBtServicesRaw.trim()) {
          const parsed =
            getSharedVmBluetoothHost().setCustomServices(vmBtServicesRaw);
          if (vmBtServicesInput) {
            vmBtServicesInput.value = parsed.uuids.join(", ");
          }
        }
        this.bindVMBluetoothStateEffect();
      } else {
        this.bluetoothEffectCleanup?.();
        this.bluetoothEffectCleanup = null;
      }

      // Serial Ports (Web Serial) — strictly feature-detected
      const vmSerialGroup = root.querySelector(
        '[data-role="vm-serial-settings-group"]',
      ) as HTMLElement | null;
      const serialSupported = isWebSerialSupported();
      if (vmSerialGroup) {
        vmSerialGroup.hidden = !serialSupported;
      }
      if (serialSupported) {
        const vmSerialToggle = root.querySelector(
          '[data-setting="vm-serial-enabled-toggle"]',
        ) as HTMLInputElement | null;
        const vmSerialRaw = CONFIG_KEYS.VM_SERIAL_ENABLED
          ? await getConfig(this.db, CONFIG_KEYS.VM_SERIAL_ENABLED)
          : undefined;
        if (vmSerialToggle) {
          vmSerialToggle.checked = parseBooleanConfig(vmSerialRaw) !== false;
        }
        this.bindVMSerialStateEffect();
      } else {
        this.serialEffectCleanup?.();
        this.serialEffectCleanup = null;
      }

      // X11 Display Forwarding
      const vmX11Toggle = root.querySelector(
        '[data-setting="vm-x11-enabled-toggle"]',
      ) as HTMLInputElement | null;
      const vmX11Raw = await getConfig(this.db, CONFIG_KEYS.VM_X11_ENABLED);
      if (vmX11Toggle) {
        vmX11Toggle.checked = parseBooleanConfig(vmX11Raw) !== false;
      }

      // X11 Desktop Backdrop (off by default)
      const vmX11BackdropToggle = root.querySelector(
        '[data-setting="vm-x11-backdrop-toggle"]',
      ) as HTMLInputElement | null;
      const vmX11BackdropRaw = await getConfig(
        this.db,
        CONFIG_KEYS.VM_X11_BACKDROP,
      );
      if (vmX11BackdropToggle) {
        vmX11BackdropToggle.checked =
          parseBooleanConfig(vmX11BackdropRaw) === true;
      }

      // X11 Transport
      const vmX11TransportSelect = root.querySelector(
        '[data-setting="vm-x11-transport-select"]',
      ) as HTMLSelectElement | null;
      const vmX11TransportRaw = await getConfig(
        this.db,
        CONFIG_KEYS.VM_X11_TRANSPORT,
      );
      if (vmX11TransportSelect) {
        vmX11TransportSelect.value = normalizeX11Transport(vmX11TransportRaw);
      }

      // X11 Virtual Keyboard runtime overrides
      const siteKbd = orchestratorStore.webvmConfig?.display.keyboard;
      const updateDefaultOpt = (
        selectEl: HTMLSelectElement | null,
        siteVal: string | undefined,
      ) => {
        const defaultOpt = selectEl?.querySelector(
          'option[value=""]',
        ) as HTMLOptionElement | null;
        if (defaultOpt) {
          defaultOpt.textContent = siteVal
            ? `Site Default (${siteVal})`
            : "Site Default";
        }
      };
      const readStoredChoice = async (
        key: string,
        allowed: readonly string[],
      ) => {
        const raw = await getConfig(this.db!, key);
        return typeof raw === "string" && allowed.includes(raw) ? raw : "";
      };

      const kbdModeSelect = root.querySelector(
        '[data-setting="vm-x11-keyboard-mode-select"]',
      ) as HTMLSelectElement | null;
      if (kbdModeSelect) {
        updateDefaultOpt(kbdModeSelect, siteKbd?.virtualKeyboard ?? "auto");
        kbdModeSelect.value = await readStoredChoice(
          CONFIG_KEYS.VM_X11_KEYBOARD_MODE,
          ["auto", "system", "builtin", "off"],
        );
      }

      const kbdToggleSelect = root.querySelector(
        '[data-setting="vm-x11-keyboard-toggle-select"]',
      ) as HTMLSelectElement | null;
      if (kbdToggleSelect) {
        updateDefaultOpt(kbdToggleSelect, siteKbd?.showToggleButton ?? "auto");
        kbdToggleSelect.value = await readStoredChoice(
          CONFIG_KEYS.VM_X11_KEYBOARD_TOGGLE_BUTTON,
          ["auto", "always", "never"],
        );
      }

      const kbdToolbarSelect = root.querySelector(
        '[data-setting="vm-x11-keyboard-toolbar-select"]',
      ) as HTMLSelectElement | null;
      if (kbdToolbarSelect) {
        updateDefaultOpt(kbdToolbarSelect, siteKbd?.showToolbar ?? "auto");
        kbdToolbarSelect.value = await readStoredChoice(
          CONFIG_KEYS.VM_X11_KEYBOARD_TOOLBAR,
          ["auto", "always", "never"],
        );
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
      await this.refreshUnkernelOfflineCacheStatus();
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
    if (engine === "unkernel" && !this.hasLoadedPublishedUnkernelReleases) {
      void this.refreshPublishedUnkernelReleases();
    }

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
      this.kernelDistrosCache.clear();
      this.hasLoadedPublishedUnkernelReleases = false;
      if (!this.isKioskModeLocked()) {
        await this.refreshPublishedUnkernelReleases();
      }
      await this.refreshUnkernelOfflineCacheStatus();
      showSuccess("Unkernel asset URL saved", 3000);
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      showError("Error saving Unkernel asset URL: " + errorMsg, 6000);
    }
  }

  /**
   * Save selected Unkernel release tag and distribution.
   */
  async saveVMUnkernelImage() {
    if (this.isKioskModeLocked() || !this.orchestrator || !this.db) {
      return;
    }

    const root = this.shadowRoot;
    if (!root) {
      return;
    }

    const checkedRadio = root.querySelector(
      'input[name="vm-unkernel-release"]:checked',
    ) as HTMLInputElement | null;
    const distroSelect = root.querySelector(
      '[data-setting="vm-unkernel-distro-select"]',
    ) as HTMLSelectElement | null;

    const releaseTag = normalizeUnkernelReleaseTag(
      checkedRadio?.value ?? this.selectedUnkernelReleaseTag,
    );
    const distro = normalizeUnkernelDistro(
      distroSelect?.value ?? this.selectedUnkernelDistro,
    );

    this.selectedUnkernelReleaseTag = releaseTag;
    this.selectedUnkernelDistro = distro;

    try {
      await setVMUnkernelImage(this.orchestrator, this.db, {
        releaseTag,
        distro,
      });
      this.savedUnkernelReleaseTag = releaseTag;
      this.savedUnkernelDistro = distro;
      await this.refreshUnkernelOfflineCacheStatus();
      showSuccess(
        `Unkernel kernel (${releaseTag}) and distro (${distro}) saved`,
        3000,
      );
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      showError("Error saving Unkernel kernel & distro: " + errorMsg, 6000);
    }
  }

  /**
   * Save Unkernel network mode.
   */
  async saveVMUnkernelNetMode() {
    if (!this.orchestrator || !this.db) {
      return;
    }

    const root = this.shadowRoot;
    if (!root) {
      return;
    }

    const select = root.querySelector(
      '[data-setting="vm-unkernel-net-mode-select"]',
    ) as HTMLSelectElement | null;
    const mode = normalizeUnkernelNetMode(select?.value);

    try {
      await setVMUnkernelNetMode(this.orchestrator, this.db, mode);
      this.updateStatusSummary();
      showSuccess("Unkernel network mode saved", 3000);
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      showError("Error saving Unkernel network mode: " + errorMsg, 6000);
    }
  }

  /**
   * Save Unkernel Wisp server URL override.
   */
  async saveVMUnkernelWispUrl() {
    if (!this.orchestrator || !this.db) {
      return;
    }

    const root = this.shadowRoot;
    if (!root) {
      return;
    }

    const input = root.querySelector(
      '[data-setting="vm-unkernel-wisp-url-input"]',
    ) as HTMLInputElement | null;
    const value = input?.value?.trim() || "";

    if (value) {
      try {
        const parsed = new URL(value);
        if (parsed.protocol !== "ws:" && parsed.protocol !== "wss:") {
          throw new Error("Wisp URL must use ws:// or wss://");
        }
      } catch {
        showWarning("Please enter a valid ws:// or wss:// Wisp URL", 3500);

        return;
      }
    }

    if (input) {
      input.value = value;
    }

    try {
      await setVMUnkernelWispUrl(this.orchestrator, this.db, value);
      showSuccess("Unkernel Wisp URL saved", 3000);
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      showError("Error saving Unkernel Wisp URL: " + errorMsg, 6000);
    }
  }

  /**
   * Save Unkernel Gateway server URL override.
   */
  async saveVMUnkernelGatewayUrl() {
    if (!this.orchestrator || !this.db) {
      return;
    }

    const root = this.shadowRoot;
    if (!root) {
      return;
    }

    const input = root.querySelector(
      '[data-setting="vm-unkernel-gateway-url-input"]',
    ) as HTMLInputElement | null;
    const value = input?.value?.trim() || "";

    if (value) {
      try {
        const parsed = new URL(value);
        if (parsed.protocol !== "ws:" && parsed.protocol !== "wss:") {
          throw new Error("Gateway URL must use ws:// or wss://");
        }
      } catch {
        showWarning("Please enter a valid ws:// or wss:// Gateway URL", 3500);

        return;
      }
    }

    if (input) {
      input.value = value;
    }

    try {
      await setVMUnkernelGatewayUrl(this.orchestrator, this.db, value);
      showSuccess("Unkernel Gateway URL saved", 3000);
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      showError("Error saving Unkernel Gateway URL: " + errorMsg, 6000);
    }
  }

  hydratePackageMirrorControl(
    root: ShadowRoot,
    distro: UnkernelDistro,
    rawValue: unknown,
  ) {
    const selectors = getPackageMirrorSelectors(distro);
    const select = root.querySelector(
      selectors.select,
    ) as HTMLSelectElement | null;
    const customInput = root.querySelector(
      selectors.customInput,
    ) as HTMLInputElement | null;
    if (!select) {
      return;
    }
    const normalized = normalizeUnkernelPackageMirrorUrl(rawValue, distro);
    const hasBuiltInOption = Array.from(select.options).some(
      (opt) => opt.value !== CUSTOM_MIRROR_OPTION && opt.value === normalized,
    );
    if (hasBuiltInOption) {
      select.value = normalized;
      if (customInput) {
        customInput.value = "";
        customInput.hidden = true;
      }
      return;
    }
    select.value = CUSTOM_MIRROR_OPTION;
    if (customInput) {
      customInput.value = normalized;
      customInput.hidden = false;
    }
  }

  async saveVMUnkernelPackageMirror(distro: UnkernelDistro) {
    if (!this.orchestrator || !this.db) {
      return;
    }

    const root = this.shadowRoot;
    if (!root) {
      return;
    }

    const selectors = getPackageMirrorSelectors(distro);
    const select = root.querySelector(
      selectors.select,
    ) as HTMLSelectElement | null;
    const customInput = root.querySelector(
      selectors.customInput,
    ) as HTMLInputElement | null;
    if (!select) {
      return;
    }

    let value = "";
    if (select.value === CUSTOM_MIRROR_OPTION) {
      const rawCustom = customInput?.value?.trim() || "";
      value = normalizeUnkernelPackageMirrorUrl(rawCustom, distro);
      if (!value) {
        showWarning("Please enter a valid HTTP(S) mirror URL", 3500);
        return;
      }
    } else {
      value = normalizeUnkernelPackageMirrorUrl(select.value, distro);
    }

    this.hydratePackageMirrorControl(root, distro, value);

    const label = distro === "debian" ? "Debian" : "Alpine";
    try {
      if (distro === "debian") {
        await setVMUnkernelDebianMirror(this.orchestrator, this.db, value);
      } else {
        await setVMUnkernelAlpineMirror(this.orchestrator, this.db, value);
      }
      showSuccess(`${label} package mirror saved`, 3000);
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      showError(`Error saving ${label} package mirror: ` + errorMsg, 6000);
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
    const selected = select?.value || DEFAULT_VM_BOOT_MODE;
    const mode =
      selected === "disabled" ||
      selected === "9p" ||
      selected === "ext2" ||
      selected === "auto"
        ? selected
        : DEFAULT_VM_BOOT_MODE;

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
    const rawValue = input?.value?.trim() || "";
    const value = rawValue.toLowerCase() === "fetch" ? "fetch" : rawValue;

    if (value && value !== "fetch") {
      try {
        const parsed = new URL(value);
        if (
          parsed.protocol !== "ws:" &&
          parsed.protocol !== "wss:" &&
          parsed.protocol !== "wisp:" &&
          parsed.protocol !== "wisps:"
        ) {
          throw new Error(
            "Relay URL must use wisp://, wisps://, ws://, wss://, or fetch",
          );
        }
      } catch {
        showWarning(
          "Please enter a valid wisp://, wisps://, ws://, wss:// relay URL, or fetch",
          3500,
        );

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

  /**
   * Save Unkernel memory limit.
   */
  async saveVMUnkernelMemoryMiB() {
    if (!this.orchestrator || !this.db) {
      return;
    }

    const root = this.shadowRoot;
    if (!root) {
      return;
    }

    const select = root.querySelector(
      '[data-setting="vm-unkernel-memory-mib-select"]',
    ) as HTMLSelectElement | null;
    const memoryMiB = normalizeUnkernelMemoryMiB(select?.value);

    try {
      await setVMUnkernelMemoryMiB(this.orchestrator, this.db, memoryMiB);
      showSuccess("Unkernel memory saved", 3000);
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      showError("Error saving Unkernel memory: " + errorMsg, 6000);
    }
  }

  /**
   * Save Unkernel data disk persistence mode.
   */
  async saveVMUnkernelDataDiskMode() {
    if (!this.orchestrator || !this.db) {
      return;
    }

    const root = this.shadowRoot;
    if (!root) {
      return;
    }

    const select = root.querySelector(
      '[data-setting="vm-unkernel-data-disk-mode-select"]',
    ) as HTMLSelectElement | null;
    const mode = normalizeUnkernelDataDiskMode(select?.value);

    try {
      await setVMUnkernelDataDiskMode(this.orchestrator, this.db, mode);
      showSuccess("Unkernel data disk mode saved", 3000);
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      showError("Error saving Unkernel data disk mode: " + errorMsg, 6000);
    }
  }

  /**
   * Save Unkernel data disk size (GiB).
   */
  async saveVMUnkernelDataDiskSize() {
    if (!this.orchestrator || !this.db) {
      return;
    }

    const root = this.shadowRoot;
    if (!root) {
      return;
    }

    const select = root.querySelector(
      '[data-setting="vm-unkernel-data-disk-size-gib-select"]',
    ) as HTMLSelectElement | null;
    const sizeGiB = normalizeUnkernelDataDiskSizeGiB(select?.value);

    try {
      await setVMUnkernelDataDiskSizeGiB(this.orchestrator, this.db, sizeGiB);
      showSuccess("Unkernel data disk size saved", 3000);
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      showError("Error saving Unkernel data disk size: " + errorMsg, 6000);
    }
  }

  /**
   * Toggle X11 desktop backdrop behind floating/maximized X11 windows.
   */
  async saveVMX11Backdrop(enabled: boolean) {
    if (!this.orchestrator || !this.db) {
      return;
    }

    try {
      await setVMX11Backdrop(this.orchestrator, this.db, enabled);
      showSuccess(
        enabled
          ? "X11 desktop backdrop enabled"
          : "X11 desktop backdrop disabled",
        3000,
      );
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      showError("Error saving X11 desktop backdrop: " + errorMsg, 6000);
    }
  }

  /**
   * Persist runtime overrides for X11 virtual keyboard settings.
   */
  async saveVMX11Keyboard() {
    if (!this.orchestrator || !this.db) {
      return;
    }

    const root = this.shadowRoot;
    if (!root) {
      return;
    }

    const modeSelect = root.querySelector(
      '[data-setting="vm-x11-keyboard-mode-select"]',
    ) as HTMLSelectElement | null;
    const toggleSelect = root.querySelector(
      '[data-setting="vm-x11-keyboard-toggle-select"]',
    ) as HTMLSelectElement | null;
    const toolbarSelect = root.querySelector(
      '[data-setting="vm-x11-keyboard-toolbar-select"]',
    ) as HTMLSelectElement | null;

    try {
      const storedLayout = await getConfig(
        this.db,
        CONFIG_KEYS.VM_X11_KEYBOARD_LAYOUT,
      );
      await setVMX11KeyboardConfig(this.orchestrator, this.db, {
        virtualKeyboard: modeSelect?.value ?? "",
        showToggleButton: toggleSelect?.value ?? "",
        showToolbar: toolbarSelect?.value ?? "",
        layout: typeof storedLayout === "string" ? storedLayout : "",
      });
      showSuccess("X11 virtual keyboard settings saved", 3000);
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      showError("Error saving X11 keyboard settings: " + errorMsg, 6000);
    }
  }

  /**
   * Directly toggle the X11 on-screen keyboard on the active X11 window.
   */
  handleToggleVMX11Keyboard() {
    if (!this.orchestrator) {
      return;
    }

    const res = toggleVMX11Keyboard(this.orchestrator);
    if (!res.handled) {
      showWarning(
        "No X11 window is currently open. Launch an X11 app to toggle its keyboard.",
        4000,
      );
      return;
    }
    showSuccess(res.open ? "X11 keyboard shown" : "X11 keyboard hidden", 2500);
  }

  /**
   * Toggle WebVM Sound Output (Web Audio) for Unkernel and v86.
   */
  async saveVMSoundEnabled(enabled: boolean) {
    if (!this.orchestrator || !this.db) {
      return;
    }

    try {
      await setVMSoundEnabled(this.orchestrator, this.db, enabled);
      showSuccess(
        enabled ? "WebVM sound output enabled" : "WebVM sound output disabled",
        3000,
      );
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      showError("Error saving WebVM sound output: " + errorMsg, 6000);
    }
  }

  private bindVMUsbStateEffect(): void {
    this.usbEffectCleanup?.();
    this.usbEffectCleanup = null;
    if (!isWebUsbSupported()) {
      return;
    }
    const usbHost = getSharedVmUsbHost();
    this.usbEffectCleanup = effect(() => {
      usbHost.connected.get();
      usbHost.busy.get();
      usbHost.portsCount.get();
      usbHost.ports.get();
      usbHost.lastError.get();
      this.renderVMUsbState();
    });
    this.renderVMUsbState();
  }

  private renderVMUsbState(): void {
    const root = this.shadowRoot;
    if (!root || !isWebUsbSupported()) {
      return;
    }
    const host = getSharedVmUsbHost();
    const connected = host.connected.get();
    const busy = host.busy.get();
    const portsCount = host.portsCount.get();
    const lastError = host.lastError.get();
    const attached = host.ports.get().filter((p) => p.attached);

    const statusEl = root.querySelector(
      '[data-role="vm-usb-status-summary"]',
    ) as HTMLElement | null;
    if (statusEl) {
      if (lastError) {
        statusEl.textContent = lastError;
      } else if (!connected) {
        statusEl.textContent = "WebVM USB controller is not connected.";
      } else {
        const portWord = portsCount === 1 ? "port" : "ports";
        statusEl.textContent = `kwusb: ${portsCount} ${portWord} · ${attached.length} attached`;
      }
    }

    const connectBtn = root.querySelector(
      '[data-action="connect-vm-usb"]',
    ) as HTMLButtonElement | null;
    if (connectBtn) {
      connectBtn.disabled = !connected || busy;
    }

    const listEl = root.querySelector(
      '[data-role="vm-usb-device-list"]',
    ) as HTMLUListElement | null;
    if (!listEl) {
      return;
    }
    listEl.replaceChildren();
    for (const slotState of attached) {
      const li = document.createElement("li");
      li.className = "vm-usb-device-item";
      li.dataset.slot = String(slotState.slot);

      const label = document.createElement("span");
      label.className = "vm-usb-device-label";
      const hiddenNote =
        slotState.hidden.length > 0
          ? ` (hidden interfaces: ${slotState.hidden.join(", ")})`
          : "";
      label.textContent = `Port ${slotState.slot + 1}: ${formatVmUsbLabel(slotState.info)} [${slotState.runs === "worker" ? "worker" : "host proxy"}]${hiddenNote}`;

      const detachBtn = document.createElement("button");
      detachBtn.type = "button";
      detachBtn.className = "vm-secondary-btn";
      detachBtn.dataset.action = "detach-vm-usb";
      detachBtn.disabled = busy;
      detachBtn.textContent = "Detach";
      detachBtn.addEventListener("click", () => {
        void host.detachSlot(slotState.slot, { forget: false }).catch((err) => {
          showError(
            "Error detaching USB device: " +
              (err instanceof Error ? err.message : String(err)),
            6000,
          );
        });
      });

      const forgetBtn = document.createElement("button");
      forgetBtn.type = "button";
      forgetBtn.className = "vm-secondary-btn";
      forgetBtn.dataset.action = "forget-vm-usb";
      forgetBtn.disabled = busy;
      forgetBtn.textContent = "Forget";
      forgetBtn.addEventListener("click", () => {
        void host.detachSlot(slotState.slot, { forget: true }).catch((err) => {
          showError(
            "Error forgetting USB device: " +
              (err instanceof Error ? err.message : String(err)),
            6000,
          );
        });
      });

      li.append(label, detachBtn, forgetBtn);
      listEl.appendChild(li);
    }
  }

  async saveVMUsbEnabled(enabled: boolean) {
    if (!this.orchestrator || !this.db) {
      return;
    }

    try {
      await setVMUsbEnabled(this.orchestrator, this.db, enabled);
      showSuccess(
        enabled
          ? "WebVM USB passthrough enabled"
          : "WebVM USB passthrough disabled",
        3000,
      );
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      showError("Error saving WebVM USB passthrough: " + errorMsg, 6000);
    }
  }

  async connectVMUsbDevice() {
    if (!isWebUsbSupported()) {
      return;
    }
    try {
      const res = await getSharedVmUsbHost().requestAndAttachDevice();
      if (!res) {
        return;
      }
      if (res.alreadyAttached) {
        showSuccess(
          `${res.label} is already attached to USB port ${res.slot + 1}`,
          3000,
        );
        return;
      }
      showSuccess(`${res.label} attached to USB port ${res.slot + 1}`, 3000);
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      showError("Error connecting USB device: " + errorMsg, 6000);
    }
  }

  private bindVMBluetoothStateEffect(): void {
    this.bluetoothEffectCleanup?.();
    this.bluetoothEffectCleanup = null;
    if (!isWebBluetoothSupported()) {
      return;
    }
    const btHost = getSharedVmBluetoothHost();
    this.bluetoothEffectCleanup = effect(() => {
      btHost.connected.get();
      btHost.busy.get();
      btHost.address.get();
      btHost.scanning.get();
      btHost.connectedIds.get();
      btHost.devices.get();
      btHost.lastError.get();
      this.renderVMBluetoothState();
    });
    this.renderVMBluetoothState();
  }

  private renderVMBluetoothState(): void {
    const root = this.shadowRoot;
    if (!root || !isWebBluetoothSupported()) {
      return;
    }
    const host = getSharedVmBluetoothHost();
    const connected = host.connected.get();
    const busy = host.busy.get();
    const address = host.address.get();
    const scanning = host.scanning.get();
    const connectedIds = new Set(host.connectedIds.get());
    const devices = host.devices.get();
    const lastError = host.lastError.get();

    const statusEl = root.querySelector(
      '[data-role="vm-bluetooth-status-summary"]',
    ) as HTMLElement | null;
    if (statusEl) {
      if (lastError) {
        statusEl.textContent = lastError;
      } else if (!connected) {
        statusEl.textContent = "WebVM Bluetooth controller is not connected.";
      } else {
        const parts = [address ? `hci0 (${address})` : "hci0"];
        if (scanning) parts.push("Scanning…");
        parts.push(`${devices.length} added`);
        parts.push(`${connectedIds.size} connected`);
        statusEl.textContent = parts.join(" · ");
      }
    }

    const connectBtn = root.querySelector(
      '[data-action="connect-vm-bluetooth"]',
    ) as HTMLButtonElement | null;
    if (connectBtn) {
      connectBtn.disabled = !connected || busy;
    }

    const listEl = root.querySelector(
      '[data-role="vm-bluetooth-device-list"]',
    ) as HTMLUListElement | null;
    if (!listEl) {
      return;
    }
    listEl.replaceChildren();
    for (const dev of devices) {
      const li = document.createElement("li");
      li.className = "vm-usb-device-item";
      li.dataset.deviceId = dev.id;

      const label = document.createElement("span");
      label.className = "vm-usb-device-label";
      label.textContent = `${dev.name || dev.id}${connectedIds.has(dev.id) ? " (Connected)" : ""}`;

      const removeBtn = document.createElement("button");
      removeBtn.type = "button";
      removeBtn.className = "vm-secondary-btn";
      removeBtn.dataset.action = "remove-vm-bluetooth";
      removeBtn.disabled = busy;
      removeBtn.textContent = "Remove";
      removeBtn.addEventListener("click", () => {
        void host.removeDevice(dev.id, { forget: false }).catch((err) => {
          showError(
            "Error removing Bluetooth device: " +
              (err instanceof Error ? err.message : String(err)),
            6000,
          );
        });
      });

      const forgetBtn = document.createElement("button");
      forgetBtn.type = "button";
      forgetBtn.className = "vm-secondary-btn";
      forgetBtn.dataset.action = "forget-vm-bluetooth";
      forgetBtn.disabled = busy;
      forgetBtn.textContent = "Forget";
      forgetBtn.addEventListener("click", () => {
        void host.removeDevice(dev.id, { forget: true }).catch((err) => {
          showError(
            "Error forgetting Bluetooth device: " +
              (err instanceof Error ? err.message : String(err)),
            6000,
          );
        });
      });

      li.append(label, removeBtn, forgetBtn);
      listEl.appendChild(li);
    }
  }

  async saveVMBluetoothEnabled(enabled: boolean) {
    if (!this.orchestrator || !this.db) {
      return;
    }
    try {
      await setVMBluetoothEnabled(this.orchestrator, this.db, enabled);
      showSuccess(
        enabled
          ? "WebVM Bluetooth passthrough enabled"
          : "WebVM Bluetooth passthrough disabled",
        3000,
      );
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      showError("Error saving WebVM Bluetooth passthrough: " + errorMsg, 6000);
    }
  }

  async saveVMBluetoothServices() {
    if (!this.db || !this.shadowRoot) {
      return;
    }
    const input = this.shadowRoot.querySelector(
      '[data-setting="vm-bluetooth-services-input"]',
    ) as HTMLInputElement | null;
    const raw = input?.value ?? "";
    const parsed = getSharedVmBluetoothHost().setCustomServices(raw);
    if (input) {
      input.value = parsed.uuids.join(", ");
    }
    await setVMBluetoothServices(this.db, parsed.uuids.join(", "));
    if (parsed.invalid.length > 0) {
      showError(
        `Ignored invalid or blocked UUIDs: ${parsed.invalid.join(", ")}`,
        5000,
      );
    } else {
      showSuccess("Custom Bluetooth service UUIDs saved", 3000);
    }
  }

  async connectVMBluetoothDevice() {
    if (!isWebBluetoothSupported()) {
      return;
    }
    const input = this.shadowRoot?.querySelector(
      '[data-setting="vm-bluetooth-services-input"]',
    ) as HTMLInputElement | null;
    if (input) {
      getSharedVmBluetoothHost().setCustomServices(input.value);
    }
    try {
      const dev = await getSharedVmBluetoothHost().requestAndAddDevice();
      if (!dev) {
        return;
      }
      showSuccess(`${dev.name || dev.id} added to hci0`, 3000);
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      showError("Error adding Bluetooth device: " + errorMsg, 6000);
    }
  }

  private bindVMSerialStateEffect(): void {
    this.serialEffectCleanup?.();
    this.serialEffectCleanup = null;
    if (!isWebSerialSupported()) {
      return;
    }
    const serialHost = getSharedVmSerialHost();
    this.serialEffectCleanup = effect(() => {
      serialHost.connected.get();
      serialHost.busy.get();
      serialHost.portsCount.get();
      serialHost.ports.get();
      serialHost.lastError.get();
      this.renderVMSerialState();
    });
    this.renderVMSerialState();
  }

  private renderVMSerialState(): void {
    const root = this.shadowRoot;
    if (!root || !isWebSerialSupported()) {
      return;
    }
    const host = getSharedVmSerialHost();
    const connected = host.connected.get();
    const busy = host.busy.get();
    const portsCount = host.portsCount.get();
    const lastError = host.lastError.get();
    const attached = host.ports.get().filter((p) => p.attached);

    const statusEl = root.querySelector(
      '[data-role="vm-serial-status-summary"]',
    ) as HTMLElement | null;
    if (statusEl) {
      if (lastError) {
        statusEl.textContent = lastError;
      } else if (!connected) {
        statusEl.textContent = "WebVM serial controller is not connected.";
      } else {
        const portWord = portsCount === 1 ? "port" : "ports";
        statusEl.textContent = `kwserial: ${portsCount} ${portWord} · ${attached.length} attached`;
      }
    }

    const connectBtn = root.querySelector(
      '[data-action="connect-vm-serial"]',
    ) as HTMLButtonElement | null;
    if (connectBtn) {
      connectBtn.disabled = !connected || busy;
    }

    const listEl = root.querySelector(
      '[data-role="vm-serial-device-list"]',
    ) as HTMLUListElement | null;
    if (!listEl) {
      return;
    }
    listEl.replaceChildren();
    for (const slotState of attached) {
      const li = document.createElement("li");
      li.className = "vm-usb-device-item";
      li.dataset.slot = String(slotState.slot);

      const label = document.createElement("span");
      label.className = "vm-usb-device-label";
      const baud = slotState.config?.baudRate
        ? ` · ${slotState.config.baudRate} baud`
        : "";
      label.textContent = `${slotState.device}: ${formatVmSerialLabel(slotState.info)}${baud} (${slotState.guestOpen ? "open" : "idle"})`;

      const detachBtn = document.createElement("button");
      detachBtn.type = "button";
      detachBtn.className = "vm-secondary-btn";
      detachBtn.dataset.action = "detach-vm-serial";
      detachBtn.disabled = busy;
      detachBtn.textContent = "Detach";
      detachBtn.addEventListener("click", () => {
        void host.detachSlot(slotState.slot, { forget: false }).catch((err) => {
          showError(
            "Error detaching serial port: " +
              (err instanceof Error ? err.message : String(err)),
            6000,
          );
        });
      });

      const forgetBtn = document.createElement("button");
      forgetBtn.type = "button";
      forgetBtn.className = "vm-secondary-btn";
      forgetBtn.dataset.action = "forget-vm-serial";
      forgetBtn.disabled = busy;
      forgetBtn.textContent = "Forget";
      forgetBtn.addEventListener("click", () => {
        void host.detachSlot(slotState.slot, { forget: true }).catch((err) => {
          showError(
            "Error forgetting serial port: " +
              (err instanceof Error ? err.message : String(err)),
            6000,
          );
        });
      });

      li.append(label, detachBtn, forgetBtn);
      listEl.appendChild(li);
    }
  }

  async saveVMSerialEnabled(enabled: boolean) {
    if (!this.orchestrator || !this.db) {
      return;
    }
    try {
      await setVMSerialEnabled(this.orchestrator, this.db, enabled);
      showSuccess(
        enabled ? "WebVM serial ports enabled" : "WebVM serial ports disabled",
        3000,
      );
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      showError("Error saving WebVM serial ports: " + errorMsg, 6000);
    }
  }

  async connectVMSerialPort() {
    if (!isWebSerialSupported()) {
      return;
    }
    try {
      const res = await getSharedVmSerialHost().requestAndAttachPort();
      if (!res) {
        return;
      }
      if (res.alreadyAttached) {
        showSuccess(`${res.label} is already attached as ${res.device}`, 3000);
        return;
      }
      showSuccess(`${res.label} attached as ${res.device}`, 3000);
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      showError("Error connecting serial port: " + errorMsg, 6000);
    }
  }

  /**
   * Toggle Unkernel X11 display forwarding.
   */
  async saveVMX11Enabled(enabled: boolean) {
    if (!this.orchestrator || !this.db) {
      return;
    }

    try {
      await setVMX11Enabled(this.orchestrator, this.db, enabled);
      showSuccess(
        enabled
          ? "X11 display forwarding enabled"
          : "X11 display forwarding disabled",
        3000,
      );
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      showError("Error saving X11 display forwarding: " + errorMsg, 6000);
    }
  }

  /**
   * Save Unkernel X11 forwarding transport ("tcp" | "unix").
   */
  async saveVMX11Transport() {
    if (!this.orchestrator || !this.db) {
      return;
    }

    const root = this.shadowRoot;
    if (!root) {
      return;
    }

    const select = root.querySelector(
      '[data-setting="vm-x11-transport-select"]',
    ) as HTMLSelectElement | null;
    const transport = normalizeX11Transport(select?.value);

    try {
      await setVMX11Transport(this.orchestrator, this.db, transport);
      showSuccess("X11 transport saved", 3000);
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      showError("Error saving X11 transport: " + errorMsg, 6000);
    }
  }

  /**
   * Resolve the effective Unkernel asset base URL for offline cache checks.
   */
  resolveActiveUnkernelAssetBaseUrl(): string {
    const input = this.shadowRoot?.querySelector(
      '[data-setting="vm-unkernel-asset-base-url-input"]',
    ) as HTMLInputElement | null;
    const raw = input?.value?.trim() || "";
    if (raw) {
      return raw;
    }
    if (
      typeof window !== "undefined" &&
      (window.location?.origin?.startsWith("http://") ||
        window.location?.origin?.startsWith("https://"))
    ) {
      return `${window.location.origin}/`;
    }
    return DEFAULT_UNKERNEL_ASSET_BASE_URL;
  }

  /**
   * Render the Unkernel offline CacheStorage status text.
   */
  applyUnkernelOfflineCacheStatus(status: UnkernelAssetCacheStatus) {
    const el = this.shadowRoot?.querySelector(
      '[data-role="vm-unkernel-offline-cache-status"]',
    ) as HTMLElement | null;
    if (!el) {
      return;
    }

    if (!status.supported) {
      el.dataset.state = "unsupported";
      el.textContent =
        "Offline runtime caching is unavailable in this browser.";
      return;
    }

    if (status.cached) {
      el.dataset.state = "cached";
      const sizeText =
        status.totalBytes > 0 ? ` (${formatFileSize(status.totalBytes)})` : "";
      el.textContent = `Cached for offline use${sizeText} — ${status.cachedCount}/${status.totalCount} files (${status.releaseTag})`;
      return;
    }

    el.dataset.state = "uncached";
    el.textContent =
      status.cachedCount > 0
        ? `Partially cached (${status.cachedCount}/${status.totalCount} files) — online required until downloaded`
        : `Not cached — online required for first boot (${status.releaseTag})`;
  }

  /**
   * Query CacheStorage and update the Unkernel offline cache status line.
   */
  async refreshUnkernelOfflineCacheStatus() {
    try {
      const status = await getUnkernelAssetCacheStatus(
        this.resolveActiveUnkernelAssetBaseUrl(),
        {
          releaseTag: this.selectedUnkernelReleaseTag,
          distro: this.getEffectiveUiDistro(),
        },
      );
      this.applyUnkernelOfflineCacheStatus(status);
    } catch {
      /* ignore cache inspection failures */
    }
  }

  /**
   * Pre-download and cache all Unkernel runtime assets for offline use.
   */
  async cacheVMUnkernelAssets() {
    const btn = this.shadowRoot?.querySelector(
      '[data-action="cache-vm-unkernel-assets"]',
    ) as HTMLButtonElement | null;
    if (btn) {
      btn.disabled = true;
      btn.textContent = "Downloading...";
    }

    try {
      const status = await precacheUnkernelAssets(
        this.resolveActiveUnkernelAssetBaseUrl(),
        {
          releaseTag: this.selectedUnkernelReleaseTag,
          distro: this.getEffectiveUiDistro(),
        },
      );
      this.applyUnkernelOfflineCacheStatus(status);
      showSuccess("Unkernel runtime cached for offline use", 3000);
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      showError("Error caching Unkernel runtime: " + errorMsg, 6000);
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = "⬇️ Download for Offline";
      }
    }
  }

  /**
   * Clear the Unkernel offline runtime CacheStorage bucket.
   */
  async clearVMUnkernelCache() {
    try {
      await clearUnkernelAssetCache();
      await this.refreshUnkernelOfflineCacheStatus();
      showSuccess("Unkernel offline runtime cache cleared", 3000);
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      showError("Error clearing Unkernel runtime cache: " + errorMsg, 6000);
    }
  }

  /**
   * Request reset of Unkernel's persistent IndexedDB data disk.
   */
  async resetVMUnkernelDataDisk() {
    if (!this.orchestrator) {
      return;
    }

    try {
      await resetVMUnkernelDataDisk(this.orchestrator);
      showSuccess("Unkernel data disk reset requested", 3000);
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      showError("Error resetting Unkernel data disk: " + errorMsg, 6000);
    }
  }
}

defineElement(elementName, ShadowClawWebvm);
