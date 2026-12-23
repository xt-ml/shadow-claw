import { jest } from "@jest/globals";

jest.unstable_mockModule("../../../db/set-config.js", () => ({
  setConfig: jest.fn<any>().mockResolvedValue(undefined),
}));

jest.unstable_mockModule("../../../db/get-config.js", () => ({
  getConfig: jest.fn<any>().mockResolvedValue(undefined),
}));

jest.unstable_mockModule("../../../stores/orchestrator.js", () => ({
  orchestratorStore: {
    orchestrator: null,
    ready: false,
  },
}));

const mockSetVMBashTimeout = jest.fn<any>().mockResolvedValue(undefined);
jest.unstable_mockModule(
  "../../../core/orchestrator/utils/settings.js",
  () => ({
    setVMBashTimeout: mockSetVMBashTimeout,
  }),
);

const mockGetUnkernelAssetCacheStatus = jest.fn<any>().mockResolvedValue({
  supported: true,
  cached: false,
  cachedCount: 0,
  totalCount: 4,
  totalBytes: 0,
  releaseTag: "v0.3.0-261130-3ef745b",
});
const mockPrecacheUnkernelAssets = jest.fn<any>().mockResolvedValue({
  supported: true,
  cached: true,
  cachedCount: 4,
  totalCount: 4,
  totalBytes: 25 * 1024 * 1024,
  releaseTag: "v0.3.0-261130-3ef745b",
});
const mockClearUnkernelAssetCache = jest.fn<any>().mockResolvedValue(true);
jest.unstable_mockModule("../../../shell/unkernel-asset-cache.js", () => ({
  UNKERNEL_ASSET_CACHE_NAME: "shadow-claw-unkernel-assets-v1",
  isUnkernelAssetCacheAvailable: jest.fn(() => false),
  fetchCachedUnkernelResponse: jest.fn(),
  loadCachedUnkernelKernel: jest.fn(async (url: string) => url),
  loadCachedDistroBlockDevice: jest.fn(async (url: string) => url),
  loadCachedUnkernelSdk: jest.fn(),
  hasCachedUnkernelAssets: jest.fn(async () => false),
  getUnkernelAssetCacheStatus: mockGetUnkernelAssetCacheStatus,
  precacheUnkernelAssets: mockPrecacheUnkernelAssets,
  clearUnkernelAssetCache: mockClearUnkernelAssetCache,
}));

const mockSetVMBootMode = jest.fn<any>().mockResolvedValue(undefined);
const mockSetVMBootHost = jest.fn<any>().mockResolvedValue(undefined);
const mockSetVMEngine = jest.fn<any>().mockResolvedValue(undefined);
const mockSetVMNetworkRelayURL = jest.fn<any>().mockResolvedValue(undefined);
const mockSetVMUnkernelAssetBaseUrl = jest
  .fn<any>()
  .mockResolvedValue(undefined);
const mockSetVMUnkernelImage = jest
  .fn<any>()
  .mockResolvedValue({ releaseTag: "v0.3.0-261211-8c60aa6", distro: "alpine" });
const mockSetVMUnkernelNetMode = jest.fn<any>().mockResolvedValue(undefined);
const mockSetVMUnkernelAlpineMirror = jest
  .fn<any>()
  .mockResolvedValue(undefined);
const mockSetVMUnkernelDebianMirror = jest
  .fn<any>()
  .mockResolvedValue(undefined);
const mockSetVMUnkernelWispUrl = jest.fn<any>().mockResolvedValue(undefined);
const mockSetVMUnkernelGatewayUrl = jest.fn<any>().mockResolvedValue(undefined);
const mockSetVMUnkernelMemoryMiB = jest.fn<any>().mockResolvedValue(undefined);
const mockSetVMUnkernelDataDiskMode = jest
  .fn<any>()
  .mockResolvedValue(undefined);
const mockSetVMUnkernelDataDiskSizeGiB = jest
  .fn<any>()
  .mockResolvedValue(undefined);
const mockResetVMUnkernelDataDisk = jest.fn<any>().mockResolvedValue(undefined);
const mockSetVMX11Backdrop = jest.fn<any>().mockResolvedValue(undefined);
const mockSetVMSoundEnabled = jest.fn<any>().mockResolvedValue(undefined);
const mockSetVMUsbEnabled = jest.fn<any>().mockResolvedValue(undefined);
const mockSetVMBluetoothEnabled = jest.fn<any>().mockResolvedValue(undefined);
const mockSetVMBluetoothServices = jest.fn<any>().mockResolvedValue(undefined);
const mockSetVMSerialEnabled = jest.fn<any>().mockResolvedValue(undefined);
const mockSetVMX11Enabled = jest.fn<any>().mockResolvedValue(undefined);
const mockSetVMX11KeyboardConfig = jest.fn<any>().mockResolvedValue({
  virtualKeyboard: "",
  showToggleButton: "",
  showToolbar: "",
  layout: "",
});
const mockSetVMX11Transport = jest.fn<any>().mockResolvedValue(undefined);
const mockToggleVMX11Keyboard = jest.fn<any>(() => ({
  handled: true,
  open: true,
}));
jest.unstable_mockModule(
  "../../../core/orchestrator/utils/operations/vm.js",
  () => ({
    setVMBootMode: mockSetVMBootMode,
    setVMBootHost: mockSetVMBootHost,
    setVMEngine: mockSetVMEngine,
    setVMNetworkRelayURL: mockSetVMNetworkRelayURL,
    setVMUnkernelAssetBaseUrl: mockSetVMUnkernelAssetBaseUrl,
    setVMUnkernelImage: mockSetVMUnkernelImage,
    setVMUnkernelNetMode: mockSetVMUnkernelNetMode,
    setVMUnkernelAlpineMirror: mockSetVMUnkernelAlpineMirror,
    setVMUnkernelDebianMirror: mockSetVMUnkernelDebianMirror,
    setVMUnkernelWispUrl: mockSetVMUnkernelWispUrl,
    setVMUnkernelGatewayUrl: mockSetVMUnkernelGatewayUrl,
    setVMUnkernelMemoryMiB: mockSetVMUnkernelMemoryMiB,
    setVMUnkernelDataDiskMode: mockSetVMUnkernelDataDiskMode,
    setVMUnkernelDataDiskSizeGiB: mockSetVMUnkernelDataDiskSizeGiB,
    setVMX11Backdrop: mockSetVMX11Backdrop,
    setVMSoundEnabled: mockSetVMSoundEnabled,
    setVMUsbEnabled: mockSetVMUsbEnabled,
    setVMBluetoothEnabled: mockSetVMBluetoothEnabled,
    setVMBluetoothServices: mockSetVMBluetoothServices,
    setVMSerialEnabled: mockSetVMSerialEnabled,
    setVMX11Enabled: mockSetVMX11Enabled,
    setVMX11KeyboardConfig: mockSetVMX11KeyboardConfig,
    setVMX11Transport: mockSetVMX11Transport,
    toggleVMX11Keyboard: mockToggleVMX11Keyboard,
    resetVMUnkernelDataDisk: mockResetVMUnkernelDataDisk,
  }),
);

jest.unstable_mockModule("../../../ui/toast.js", () => ({
  showSuccess: jest.fn(),
  showError: jest.fn(),
  showWarning: jest.fn(),
}));

jest.unstable_mockModule("../../../db/db.js", () => ({
  getDb: jest.fn<any>().mockImplementation(() => {
    const request: any = {
      onsuccess: null as any,
      onerror: null as any,
      result: {
        transaction: jest.fn(() => ({
          objectStore: jest.fn(() => ({
            get: jest.fn(() => ({
              onsuccess: null,
              onerror: null,
            })),
          })),
        })),
      },
    };
    setTimeout(() => {
      if (request.onsuccess) {
        request.onsuccess();
      }
    }, 0);

    return Promise.resolve(request.result);
  }),
}));

const { orchestratorStore } = await import("../../../stores/orchestrator.js");
const { ShadowClawWebvm } = await import("./shadow-claw-webvm.js");
const { showSuccess } = await import("../../../ui/toast.js");

function createOrchestratorStub(overrides = {}) {
  return {
    ...overrides,
  };
}

describe("shadow-claw-webvm", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("registers custom element", () => {
    expect(customElements.get("shadow-claw-webvm")).toBe(ShadowClawWebvm);
  });

  it("links only the disabled status to WebVM settings", () => {
    const el = new ShadowClawWebvm();
    const status = {
      ready: false,
      booting: false,
      bootAttempted: false,
      error: "WebVM is disabled. Enable it in Settings to use WebVM.",
    };
    el.updateStatusSummary(status);
    const summary = el.shadowRoot?.querySelector(
      '[data-role="vm-status-summary"]',
    );
    const link = summary?.querySelector("a");
    expect(link?.textContent).toBe("Enable it in Settings to use WebVM");
    const onNavigate = jest.fn();
    document.addEventListener("shadow-claw-navigate", onNavigate);
    link?.click();
    expect(onNavigate).toHaveBeenCalledWith(
      expect.objectContaining({
        detail: { page: "settings", anchor: "webvm" },
      }),
    );
    document.removeEventListener("shadow-claw-navigate", onNavigate);
    el.updateStatusSummary({ ...status, error: "Assets not found" });
    expect(summary?.querySelector("a")).toBeNull();
    expect(summary?.textContent).toContain("Assets not found");
  });

  it("disables dependent controls until an enabled boot mode is selected", async () => {
    const { getConfig } = await import("../../../db/get-config.js");
    (getConfig as jest.Mock<any>).mockResolvedValue(undefined);
    const el = new ShadowClawWebvm();
    document.body.appendChild(el);
    await el.connectedCallback();
    el.db = {} as any;
    await el.render();

    const root = el.shadowRoot!;
    const mode = root.querySelector<HTMLSelectElement>(
      '[data-setting="vm-boot-mode-select"]',
    )!;
    const saveMode = root.querySelector<HTMLButtonElement>(
      '[data-action="save-vm-boot-mode"]',
    )!;
    const controls = Array.from(
      root.querySelectorAll<
        HTMLInputElement | HTMLSelectElement | HTMLButtonElement
      >(
        '[data-role="vm-dependent-settings"] input, [data-role="vm-dependent-settings"] select, [data-role="vm-dependent-settings"] button',
      ),
    );

    expect(controls.length).toBeGreaterThan(0);
    expect(mode.matches(":disabled")).toBe(false);
    expect(saveMode.matches(":disabled")).toBe(false);
    expect(controls.every((control) => control.matches(":disabled"))).toBe(
      true,
    );

    for (const value of ["auto", "ext2", "9p"]) {
      mode.value = value;
      mode.dispatchEvent(new Event("change"));
      expect(controls.every((control) => !control.matches(":disabled"))).toBe(
        true,
      );
    }

    expect(mockSetVMBootMode).not.toHaveBeenCalled();
    mode.value = "disabled";
    mode.dispatchEvent(new Event("change"));
    expect(controls.every((control) => control.matches(":disabled"))).toBe(
      true,
    );
    document.body.removeChild(el);
  });

  it("enables dependent controls for a saved WebVM boot mode", async () => {
    const { getConfig } = await import("../../../db/get-config.js");
    (getConfig as jest.Mock<any>).mockImplementation(
      async (_db: unknown, key: string) =>
        key === "vm_boot_mode" ? "auto" : undefined,
    );
    const el = new ShadowClawWebvm();
    document.body.appendChild(el);
    await el.connectedCallback();
    el.db = {} as any;
    await el.render();

    expect(
      el.shadowRoot
        ?.querySelector('[data-setting="vm-engine-select"]')
        ?.matches(":disabled"),
    ).toBe(false);
    document.body.removeChild(el);
    (getConfig as jest.Mock<any>).mockResolvedValue(undefined);
  });

  it("renders correctly after connectedCallback", async () => {
    (orchestratorStore as any).orchestrator = createOrchestratorStub();
    (orchestratorStore as any).ready = true;
    const el = new ShadowClawWebvm();
    document.body.appendChild(el);
    await new Promise((r) => setTimeout(r, 50));
    await el.render();

    expect(
      el.shadowRoot?.querySelector('[data-setting="vm-boot-mode-select"]'),
    ).not.toBeNull();
    const modeSelect = el.shadowRoot?.querySelector(
      '[data-setting="vm-boot-mode-select"]',
    ) as HTMLSelectElement;
    expect(modeSelect.value).toBe("disabled");
    expect(modeSelect.selectedOptions[0].textContent).toContain("Disabled");
    expect(
      modeSelect.querySelector('option[value="auto"]')?.textContent,
    ).toContain("Auto");
    expect(
      el.shadowRoot?.querySelector('[data-setting="vm-bash-timeout-input"]'),
    ).not.toBeNull();

    const unkernelUrlInput = el.shadowRoot?.querySelector(
      '[data-setting="vm-unkernel-asset-base-url-input"]',
    ) as HTMLInputElement;
    expect(unkernelUrlInput.value).toBe("https://xt-ml.github.io/unkernel/");
    expect(unkernelUrlInput.placeholder).toBe(
      "Auto (use current deployment host)",
    );

    document.body.removeChild(el);
  });

  it("saves VM boot mode on button click", async () => {
    const orch = createOrchestratorStub();
    (orchestratorStore as any).orchestrator = orch;
    (orchestratorStore as any).ready = true;

    const el = new ShadowClawWebvm();
    document.body.appendChild(el);
    await new Promise((r) => setTimeout(r, 50));
    await el.render();

    const btn = el.shadowRoot?.querySelector(
      '[data-action="save-vm-boot-mode"]',
    );
    btn?.dispatchEvent(new Event("click"));

    await new Promise((r) => setTimeout(r, 50));

    expect(mockSetVMBootMode).toHaveBeenCalled();
    expect(showSuccess).toHaveBeenCalledWith("WebVM boot mode saved", 3000);

    document.body.removeChild(el);
  });

  it("saves VM bash timeout on button click", async () => {
    const orch = createOrchestratorStub();
    (orchestratorStore as any).orchestrator = orch;
    (orchestratorStore as any).ready = true;

    const el = new ShadowClawWebvm();
    document.body.appendChild(el);
    await new Promise((r) => setTimeout(r, 50));
    await el.render();

    const input = el.shadowRoot?.querySelector(
      '[data-setting="vm-bash-timeout-input"]',
    ) as HTMLInputElement;
    if (input) input.value = "42";

    const btn = el.shadowRoot?.querySelector(
      '[data-action="save-vm-bash-timeout"]',
    );
    btn?.dispatchEvent(new Event("click"));

    await new Promise((r) => setTimeout(r, 50));

    expect(mockSetVMBashTimeout).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      42,
    );
    expect(showSuccess).toHaveBeenCalledWith("WebVM bash timeout saved", 3000);

    document.body.removeChild(el);
  });

  it("saves VM boot host on button click", async () => {
    const orch = createOrchestratorStub();
    (orchestratorStore as any).orchestrator = orch;
    (orchestratorStore as any).ready = true;

    const el = new ShadowClawWebvm();
    document.body.appendChild(el);
    await new Promise((r) => setTimeout(r, 50));
    await el.render();

    const input = el.shadowRoot?.querySelector(
      '[data-setting="vm-boot-host-input"]',
    ) as HTMLInputElement;
    if (input) input.value = "https://example.com/boot";

    const btn = el.shadowRoot?.querySelector(
      '[data-action="save-vm-boot-host"]',
    );
    btn?.dispatchEvent(new Event("click"));

    await new Promise((r) => setTimeout(r, 50));

    expect(mockSetVMBootHost).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      "https://example.com/boot",
    );
    expect(showSuccess).toHaveBeenCalledWith("WebVM boot host saved", 3000);

    document.body.removeChild(el);
  });

  it("saves VM network relay URL on button click", async () => {
    const orch = createOrchestratorStub();
    (orchestratorStore as any).orchestrator = orch;
    (orchestratorStore as any).ready = true;

    const el = new ShadowClawWebvm();
    document.body.appendChild(el);
    await new Promise((r) => setTimeout(r, 50));
    await el.render();

    const input = el.shadowRoot?.querySelector(
      '[data-setting="vm-network-relay-url-input"]',
    ) as HTMLInputElement;
    if (input) input.value = "wss://relay.example.com";

    const btn = el.shadowRoot?.querySelector(
      '[data-action="save-vm-network-relay-url"]',
    );
    btn?.dispatchEvent(new Event("click"));

    await new Promise((r) => setTimeout(r, 50));

    expect(mockSetVMNetworkRelayURL).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      "wss://relay.example.com",
    );

    if (input) input.value = "wisp://localhost:8888/ws/wisp";
    await el.saveVMNetworkRelayURL();
    expect(mockSetVMNetworkRelayURL).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      "wisp://localhost:8888/ws/wisp",
    );

    if (input) input.value = "wisps://wisp.example/ws/wisp";
    await el.saveVMNetworkRelayURL();
    expect(mockSetVMNetworkRelayURL).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      "wisps://wisp.example/ws/wisp",
    );

    if (input) input.value = "FETCH";
    await el.saveVMNetworkRelayURL();
    expect(mockSetVMNetworkRelayURL).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      "fetch",
    );
    expect(showSuccess).toHaveBeenCalledWith("WebVM relay URL saved", 3000);

    document.body.removeChild(el);
  });

  it("handles validation warnings for invalid inputs", async () => {
    const { showWarning } = await import("../../../ui/toast.js");
    const orch = createOrchestratorStub();
    (orchestratorStore as any).orchestrator = orch;
    (orchestratorStore as any).ready = true;

    const el = new ShadowClawWebvm();
    document.body.appendChild(el);
    await new Promise((r) => setTimeout(r, 50));
    await el.render();

    // 1. Invalid bash timeout
    const timeoutInput = el.shadowRoot?.querySelector(
      '[data-setting="vm-bash-timeout-input"]',
    ) as HTMLInputElement;
    if (timeoutInput) {
      Object.defineProperty(timeoutInput, "value", {
        value: "invalid",
        configurable: true,
      });
    }
    await el.saveVMBashTimeout();
    expect(showWarning).toHaveBeenCalledWith(
      "Please enter a valid timeout in seconds",
      3000,
    );

    // 2. Invalid boot host
    const bootHostInput = el.shadowRoot?.querySelector(
      '[data-setting="vm-boot-host-input"]',
    ) as HTMLInputElement;
    if (bootHostInput) bootHostInput.value = "ftp://invalid-protocol";
    await el.saveVMBootHost();
    expect(showWarning).toHaveBeenCalledWith(
      "Please enter a valid HTTP(S) boot host URL",
      3500,
    );

    // 3. Invalid relay URL
    const relayInput = el.shadowRoot?.querySelector(
      '[data-setting="vm-network-relay-url-input"]',
    ) as HTMLInputElement;
    if (relayInput) relayInput.value = "ftp://invalid-relay";
    await el.saveVMNetworkRelayURL();
    expect(showWarning).toHaveBeenCalledWith(
      "Please enter a valid wisp://, wisps://, ws://, wss:// relay URL, or fetch",
      3500,
    );

    document.body.removeChild(el);
  });

  it("handles errors during saving", async () => {
    const { showError } = await import("../../../ui/toast.js");
    const orch = createOrchestratorStub();
    (orchestratorStore as any).orchestrator = orch;
    (orchestratorStore as any).ready = true;

    const el = new ShadowClawWebvm();
    document.body.appendChild(el);
    await new Promise((r) => setTimeout(r, 50));
    await el.render();

    mockSetVMBashTimeout.mockRejectedValueOnce(
      new Error("Timeout save failed"),
    );
    const timeoutInput = el.shadowRoot?.querySelector(
      '[data-setting="vm-bash-timeout-input"]',
    ) as HTMLInputElement;
    if (timeoutInput) timeoutInput.value = "30";
    await el.saveVMBashTimeout();
    expect(showError).toHaveBeenCalledWith(
      expect.stringContaining("Timeout save failed"),
      6000,
    );

    mockSetVMBootHost.mockRejectedValueOnce(new Error("Boot host save failed"));
    await el.saveVMBootHost();
    expect(showError).toHaveBeenCalledWith(
      expect.stringContaining("Boot host save failed"),
      6000,
    );

    mockSetVMNetworkRelayURL.mockRejectedValueOnce(
      new Error("Relay URL save failed"),
    );
    await el.saveVMNetworkRelayURL();
    expect(showError).toHaveBeenCalledWith(
      expect.stringContaining("Relay URL save failed"),
      6000,
    );

    document.body.removeChild(el);
  });

  it("handles missing orchestrator early returns", async () => {
    const el = new ShadowClawWebvm();
    el.orchestrator = null;
    await el.saveVMBashTimeout();
    await el.saveVMBootHost();
    await el.saveVMBootMode();
    await el.saveVMNetworkRelayURL();
  });

  it("covers render variations for boot mode, timeout clamping, and render catch", async () => {
    const { getConfig } = await import("../../../db/get-config.js");
    const el = new ShadowClawWebvm();
    document.body.appendChild(el);
    await el.connectedCallback();
    el.db = {} as any;

    // 1. VM boot mode = "9p"
    (getConfig as any).mockImplementation((_db: any, key: string) => {
      if (key === "vm_boot_mode") return Promise.resolve("9p");
      if (key === "vm_bash_timeout_sec") return Promise.resolve("0"); // < 1 -> clamped to 1
      if (key === "vm_boot_host")
        return Promise.resolve("   http://custom-host.com   ");
      if (key === "vm_network_relay_url")
        return Promise.resolve("   wss://relay.com   ");
      return Promise.resolve(undefined);
    });
    await el.render();

    const modeSelect = el.shadowRoot?.querySelector(
      '[data-setting="vm-boot-mode-select"]',
    ) as HTMLSelectElement;
    const timeoutInput = el.shadowRoot?.querySelector(
      '[data-setting="vm-bash-timeout-input"]',
    ) as HTMLInputElement;
    expect(modeSelect.value).toBe("9p");
    expect(timeoutInput.value).toBe("1");

    // 2. VM boot mode = "ext2" and timeout > MAX
    (getConfig as any).mockImplementation((_db: any, key: string) => {
      if (key === "vm_boot_mode") return Promise.resolve("ext2");
      if (key === "vm_bash_timeout_sec") return Promise.resolve("999999");
      return Promise.resolve(undefined);
    });
    await el.render();
    expect(modeSelect.value).toBe("ext2");
    expect(Number(timeoutInput.value)).toBe(1800);

    // 3. VM boot mode = "auto"
    (getConfig as any).mockImplementation((_db: any, key: string) => {
      if (key === "vm_boot_mode") return Promise.resolve("auto");
      return Promise.resolve(undefined);
    });
    await el.render();
    expect(modeSelect.value).toBe("auto");

    // 4. Render catch block
    (getConfig as any).mockRejectedValueOnce(new Error("Config load failure"));
    await el.render();

    document.body.removeChild(el);
  });

  it("covers saveVMBootMode variations (9p, ext2, auto, invalid) and non-Error catches", async () => {
    const { showError } = await import("../../../ui/toast.js");
    const orch = createOrchestratorStub();
    (orchestratorStore as any).orchestrator = orch;
    (orchestratorStore as any).ready = true;

    const el = new ShadowClawWebvm();
    document.body.appendChild(el);
    await el.connectedCallback();
    el.db = {} as any;
    el.orchestrator = orch as any;

    const select = el.shadowRoot?.querySelector(
      '[data-setting="vm-boot-mode-select"]',
    ) as HTMLSelectElement;

    // "9p"
    select.value = "9p";
    await el.saveVMBootMode();
    expect(mockSetVMBootMode).toHaveBeenCalledWith(orch, el.db, "9p");

    // "ext2"
    select.value = "ext2";
    await el.saveVMBootMode();
    expect(mockSetVMBootMode).toHaveBeenCalledWith(orch, el.db, "ext2");

    // "auto"
    select.value = "auto";
    await el.saveVMBootMode();
    expect(mockSetVMBootMode).toHaveBeenCalledWith(orch, el.db, "auto");

    // "invalid" -> falls back to "disabled"
    select.value = "unknown-mode";
    await el.saveVMBootMode();
    expect(mockSetVMBootMode).toHaveBeenCalledWith(orch, el.db, "disabled");

    // Non-Error exception in saveVMBootMode
    mockSetVMBootMode.mockRejectedValueOnce("raw boot mode error");
    await el.saveVMBootMode();
    expect(showError).toHaveBeenCalledWith(
      "Error saving WebVM mode: raw boot mode error",
      6000,
    );

    // Non-Error exception in saveVMBashTimeout
    mockSetVMBashTimeout.mockRejectedValueOnce("raw timeout error");
    const timeoutInput = el.shadowRoot?.querySelector(
      '[data-setting="vm-bash-timeout-input"]',
    ) as HTMLInputElement;
    timeoutInput.value = "10";
    await el.saveVMBashTimeout();
    expect(showError).toHaveBeenCalledWith(
      "Error saving WebVM bash timeout: raw timeout error",
      6000,
    );

    // Non-Error exception in saveVMBootHost
    mockSetVMBootHost.mockRejectedValueOnce("raw boot host error");
    const bootHostInput = el.shadowRoot?.querySelector(
      '[data-setting="vm-boot-host-input"]',
    ) as HTMLInputElement;
    bootHostInput.value = "";
    await el.saveVMBootHost();
    expect(showError).toHaveBeenCalledWith(
      "Error saving WebVM boot host: raw boot host error",
      6000,
    );

    // Non-Error exception in saveVMNetworkRelayURL
    mockSetVMNetworkRelayURL.mockRejectedValueOnce("raw relay error");
    const relayInput = el.shadowRoot?.querySelector(
      '[data-setting="vm-network-relay-url-input"]',
    ) as HTMLInputElement;
    relayInput.value = "";
    await el.saveVMNetworkRelayURL();
    expect(showError).toHaveBeenCalledWith(
      "Error saving WebVM relay URL: raw relay error",
      6000,
    );

    document.body.removeChild(el);
  });

  it("guards against null shadowRoot across connectedCallback, bindEventListeners, and save methods", async () => {
    const el = new ShadowClawWebvm();

    // connectedCallback throws if no shadowRoot
    Object.defineProperty(el, "shadowRoot", {
      value: null,
      configurable: true,
    });
    await expect(el.connectedCallback()).rejects.toThrow(
      "shadowRoot not found",
    );

    el.bindEventListeners();
    el.db = {} as any;
    el.orchestrator = createOrchestratorStub() as any;
    await el.render();
    await el.saveVMBashTimeout();
    await el.saveVMBootHost();
    await el.saveVMBootMode();
    await el.saveVMNetworkRelayURL();
  });

  it("renders, saves, and restores unkernel and v86 backend choices and status", async () => {
    const { getConfig } = await import("../../../db/get-config.js");
    const orch = createOrchestratorStub({
      vmEngine: "unkernel",
      vmStatus: {
        ready: false,
        booting: false,
        bootAttempted: true,
        engine: "unkernel",
        error: "Unkernel requires WebAssembly JSPI",
      },
    });
    (orchestratorStore as any).orchestrator = orch;
    (orchestratorStore as any).ready = true;

    (getConfig as any).mockImplementation((_db: any, key: string) => {
      if (key === "vm_engine") return Promise.resolve("v86");
      if (key === "vm_unkernel_asset_base_url")
        return Promise.resolve("https://cdn.example.com/uk/");
      if (key === "vm_x11_transport") return Promise.resolve("unix");
      return Promise.resolve(undefined);
    });

    const el = new ShadowClawWebvm();
    document.body.appendChild(el);
    await el.connectedCallback();
    el.db = {} as any;
    el.orchestrator = orch as any;
    await el.render();

    const engineSelect = el.shadowRoot?.querySelector(
      '[data-setting="vm-engine-select"]',
    ) as HTMLSelectElement;
    const unkernelUrlInput = el.shadowRoot?.querySelector(
      '[data-setting="vm-unkernel-asset-base-url-input"]',
    ) as HTMLInputElement;
    const statusSummary = el.shadowRoot?.querySelector(
      '[data-role="vm-status-summary"]',
    ) as HTMLElement;

    expect(engineSelect.value).toBe("v86");
    expect(unkernelUrlInput.value).toBe("https://cdn.example.com/uk/");
    expect(
      (
        el.shadowRoot?.querySelector(
          '[data-setting="vm-x11-transport-select"]',
        ) as HTMLSelectElement
      )?.value,
    ).toBe("unix");
    expect(statusSummary.dataset.state).toBe("error");
    expect(statusSummary.textContent).toContain(
      "Unkernel requires WebAssembly JSPI",
    );

    engineSelect.value = "unkernel";
    await el.saveVMEngine();
    expect(mockSetVMEngine).toHaveBeenCalledWith(orch, el.db, "unkernel");

    unkernelUrlInput.value = "https://mirror.example.com/assets/";
    await el.saveVMUnkernelAssetBaseUrl();
    expect(mockSetVMUnkernelAssetBaseUrl).toHaveBeenCalledWith(
      orch,
      el.db,
      "https://mirror.example.com/assets/",
    );

    document.body.removeChild(el);
    (getConfig as any).mockResolvedValue(undefined);
  });

  it("renders empty unkernel Wisp/Gateway inputs with DOM comments and validates/saves unkernel net settings", async () => {
    const { showWarning, showError } = await import("../../../ui/toast.js");
    const orch = createOrchestratorStub({
      vmEngine: "unkernel",
      vmStatus: {
        ready: true,
        booting: false,
        bootAttempted: true,
        engine: "unkernel",
        mode: "9p",
        netMode: "gateway",
        error: null,
      },
    });
    (orchestratorStore as any).orchestrator = orch;
    (orchestratorStore as any).ready = true;

    const el = new ShadowClawWebvm();
    document.body.appendChild(el);
    await el.connectedCallback();
    el.db = {} as any;
    el.orchestrator = orch as any;
    await el.render();

    const wispInput = el.shadowRoot?.querySelector(
      '[data-setting="vm-unkernel-wisp-url-input"]',
    ) as HTMLInputElement;
    const gatewayInput = el.shadowRoot?.querySelector(
      '[data-setting="vm-unkernel-gateway-url-input"]',
    ) as HTMLInputElement;
    const netModeSelect = el.shadowRoot?.querySelector(
      '[data-setting="vm-unkernel-net-mode-select"]',
    ) as HTMLSelectElement;
    const statusSummary = el.shadowRoot?.querySelector(
      '[data-role="vm-status-summary"]',
    ) as HTMLElement;

    // Must remain unconfigured by default while keeping reference URLs commented in the DOM
    expect(wispInput.value).toBe("");
    expect(gatewayInput.value).toBe("");
    expect(netModeSelect.value).toBe("auto");
    expect(el.shadowRoot?.innerHTML).toContain(
      "<!-- wss://wisp.unkernel.dev:6680/ | ws://localhost:8888/ws/wisp -->",
    );
    expect(el.shadowRoot?.innerHTML).toContain(
      "<!-- ws://localhost:8888/ws/gateway -->",
    );
    expect(statusSummary.textContent).toContain("(9p, gateway) — Running");

    netModeSelect.value = "packages";
    await el.saveVMUnkernelNetMode();
    expect(mockSetVMUnkernelNetMode).toHaveBeenCalledWith(
      orch,
      el.db,
      "packages",
    );

    wispInput.value = "http://invalid-wisp";
    await el.saveVMUnkernelWispUrl();
    expect(showWarning).toHaveBeenCalledWith(
      "Please enter a valid ws:// or wss:// Wisp URL",
      3500,
    );

    wispInput.value = "wss://wisp.example/";
    await el.saveVMUnkernelWispUrl();
    expect(mockSetVMUnkernelWispUrl).toHaveBeenCalledWith(
      orch,
      el.db,
      "wss://wisp.example/",
    );

    gatewayInput.value = "ftp://invalid-gw";
    await el.saveVMUnkernelGatewayUrl();
    expect(showWarning).toHaveBeenCalledWith(
      "Please enter a valid ws:// or wss:// Gateway URL",
      3500,
    );

    gatewayInput.value = "ws://localhost:8888/ws/gateway";
    await el.saveVMUnkernelGatewayUrl();
    expect(mockSetVMUnkernelGatewayUrl).toHaveBeenCalledWith(
      orch,
      el.db,
      "ws://localhost:8888/ws/gateway",
    );

    mockSetVMUnkernelWispUrl.mockRejectedValueOnce(
      new Error("Wisp save failed"),
    );
    await el.saveVMUnkernelWispUrl();
    expect(showError).toHaveBeenCalledWith(
      expect.stringContaining("Wisp save failed"),
      6000,
    );

    document.body.removeChild(el);
  });

  it("renders, saves, and resets Unkernel memory and data disk settings and shows diskMode in status", async () => {
    const { showSuccess, showError } = await import("../../../ui/toast.js");
    const orch = createOrchestratorStub({
      vmEngine: "unkernel",
      vmStatus: {
        ready: true,
        booting: false,
        bootAttempted: true,
        engine: "unkernel",
        mode: "9p",
        netMode: "gateway",
        diskMode: "persistent",
        error: null,
      },
    });
    (orchestratorStore as any).orchestrator = orch;
    (orchestratorStore as any).ready = true;

    const el = new ShadowClawWebvm();
    document.body.appendChild(el);
    await el.connectedCallback();
    el.db = {} as any;
    el.orchestrator = orch as any;
    await el.render();

    const memorySelect = el.shadowRoot?.querySelector(
      '[data-setting="vm-unkernel-memory-mib-select"]',
    ) as HTMLSelectElement;
    const diskModeSelect = el.shadowRoot?.querySelector(
      '[data-setting="vm-unkernel-data-disk-mode-select"]',
    ) as HTMLSelectElement;
    const diskSizeSelect = el.shadowRoot?.querySelector(
      '[data-setting="vm-unkernel-data-disk-size-gib-select"]',
    ) as HTMLSelectElement;
    const statusSummary = el.shadowRoot?.querySelector(
      '[data-role="vm-status-summary"]',
    ) as HTMLElement;

    expect(memorySelect.value).toBe("auto");
    expect(diskModeSelect.value).toBe("persistent");
    expect(diskSizeSelect.value).toBe("4");
    expect(statusSummary.textContent).toContain(
      "(9p, gateway, persistent) — Running",
    );

    el.updateStatusSummary({
      ready: true,
      booting: false,
      bootAttempted: true,
      engine: "unkernel",
      mode: "9p",
      netMode: "gateway",
      diskMode: "persistent",
      distro: "debian",
      error: null,
    });
    expect(statusSummary.textContent).toContain(
      "(9p, gateway, persistent, debian) — Running",
    );

    memorySelect.value = "1024";
    el.shadowRoot
      ?.querySelector('[data-action="save-vm-unkernel-memory-mib"]')
      ?.dispatchEvent(new Event("click"));
    await new Promise((r) => setTimeout(r, 20));
    expect(mockSetVMUnkernelMemoryMiB).toHaveBeenCalledWith(orch, el.db, 1024);
    expect(showSuccess).toHaveBeenCalledWith("Unkernel memory saved", 3000);

    diskModeSelect.value = "ephemeral";
    el.shadowRoot
      ?.querySelector('[data-action="save-vm-unkernel-data-disk-mode"]')
      ?.dispatchEvent(new Event("click"));
    await new Promise((r) => setTimeout(r, 20));
    expect(mockSetVMUnkernelDataDiskMode).toHaveBeenCalledWith(
      orch,
      el.db,
      "ephemeral",
    );
    expect(showSuccess).toHaveBeenCalledWith(
      "Unkernel data disk mode saved",
      3000,
    );

    diskSizeSelect.value = "16";
    el.shadowRoot
      ?.querySelector('[data-action="save-vm-unkernel-data-disk-size"]')
      ?.dispatchEvent(new Event("click"));
    await new Promise((r) => setTimeout(r, 20));
    expect(mockSetVMUnkernelDataDiskSizeGiB).toHaveBeenCalledWith(
      orch,
      el.db,
      16,
    );
    expect(showSuccess).toHaveBeenCalledWith(
      "Unkernel data disk size saved",
      3000,
    );

    el.shadowRoot
      ?.querySelector('[data-action="reset-vm-unkernel-data-disk"]')
      ?.dispatchEvent(new Event("click"));
    await new Promise((r) => setTimeout(r, 20));
    expect(mockResetVMUnkernelDataDisk).toHaveBeenCalledWith(orch);
    expect(showSuccess).toHaveBeenCalledWith(
      "Unkernel data disk reset requested",
      3000,
    );

    mockResetVMUnkernelDataDisk.mockRejectedValueOnce(
      new Error("Reset failed"),
    );
    await (el as any).resetVMUnkernelDataDisk();
    expect(showError).toHaveBeenCalledWith(
      expect.stringContaining("Reset failed"),
      6000,
    );

    const x11Toggle = el.shadowRoot?.querySelector(
      '[data-setting="vm-x11-enabled-toggle"]',
    ) as HTMLInputElement;
    expect(x11Toggle).not.toBeNull();
    expect(x11Toggle.checked).toBe(true);
    expect(el.shadowRoot?.textContent?.replace(/\s+/g, " ")).toContain(
      "Enable Internet Access once in Settings → Networking, open the WebVM Console, and run xeyes, xclock, or xcalc.",
    );

    const x11TransportSelect = el.shadowRoot?.querySelector(
      '[data-setting="vm-x11-transport-select"]',
    ) as HTMLSelectElement;
    expect(x11TransportSelect).not.toBeNull();
    expect(x11TransportSelect.value).toBe("tcp");

    x11TransportSelect.value = "unix";
    el.shadowRoot
      ?.querySelector('[data-action="save-vm-x11-transport"]')
      ?.dispatchEvent(new Event("click"));
    await new Promise((r) => setTimeout(r, 20));
    expect(mockSetVMX11Transport).toHaveBeenCalledWith(orch, el.db, "unix");
    expect(showSuccess).toHaveBeenCalledWith("X11 transport saved", 3000);

    mockSetVMX11Transport.mockRejectedValueOnce(new Error("Transport failed"));
    await (el as any).saveVMX11Transport();
    expect(showError).toHaveBeenCalledWith(
      expect.stringContaining("Transport failed"),
      6000,
    );

    x11Toggle.checked = false;
    x11Toggle.dispatchEvent(new Event("change"));
    await new Promise((r) => setTimeout(r, 20));
    expect(mockSetVMX11Enabled).toHaveBeenCalledWith(orch, el.db, false);
    expect(showSuccess).toHaveBeenCalledWith(
      "X11 display forwarding disabled",
      3000,
    );

    const x11BackdropToggle = el.shadowRoot?.querySelector(
      '[data-setting="vm-x11-backdrop-toggle"]',
    ) as HTMLInputElement;
    expect(x11BackdropToggle).not.toBeNull();
    expect(x11BackdropToggle.checked).toBe(false);

    x11BackdropToggle.checked = true;
    x11BackdropToggle.dispatchEvent(new Event("change"));
    await new Promise((r) => setTimeout(r, 20));
    expect(mockSetVMX11Backdrop).toHaveBeenCalledWith(orch, el.db, true);
    expect(showSuccess).toHaveBeenCalledWith(
      "X11 desktop backdrop enabled",
      3000,
    );

    const { getConfig } = await import("../../../db/get-config.js");
    (getConfig as any).mockImplementation(async (_db: any, key: string) =>
      key === "vm_x11_backdrop" ? "true" : undefined,
    );
    await el.render();
    expect(
      (
        el.shadowRoot?.querySelector(
          '[data-setting="vm-x11-backdrop-toggle"]',
        ) as HTMLInputElement
      ).checked,
    ).toBe(true);

    document.body.removeChild(el);
  });

  it("updates boot mode select to disabled when vm-terminal-closed reports process exit", async () => {
    const { getConfig } = await import("../../../db/get-config.js");
    (getConfig as any).mockImplementation(async (_db: any, key: string) =>
      key === "vm_boot_mode" ? "auto" : undefined,
    );

    const listeners = new Map<string, Set<(payload: any) => void>>();
    const orch: any = createOrchestratorStub({
      vmEngine: "unkernel",
      vmStatus: {
        ready: true,
        booting: false,
        bootAttempted: true,
        engine: "unkernel",
        mode: "9p",
        error: null,
      },
      events: {
        on: jest.fn((event: string, cb: (payload: any) => void) => {
          if (!listeners.has(event)) listeners.set(event, new Set());
          listeners.get(event)!.add(cb);
        }),
        off: jest.fn((event: string, cb: (payload: any) => void) => {
          listeners.get(event)?.delete(cb);
        }),
        emit(event: string, payload: any) {
          for (const cb of listeners.get(event) ?? []) {
            cb(payload);
          }
        },
      },
    });
    (orchestratorStore as any).orchestrator = orch;
    (orchestratorStore as any).ready = true;

    const el = new ShadowClawWebvm();
    document.body.appendChild(el);
    await el.connectedCallback();
    el.db = {} as any;
    el.orchestrator = orch as any;
    el.subscribeToVMStatus();
    await el.render();

    const modeSelect = el.shadowRoot?.querySelector(
      '[data-setting="vm-boot-mode-select"]',
    ) as HTMLSelectElement;
    const dependentFieldset = el.shadowRoot?.querySelector(
      '[data-role="vm-dependent-settings"]',
    ) as HTMLFieldSetElement;

    expect(modeSelect.value).toBe("auto");
    expect(dependentFieldset.disabled).toBe(false);

    orch.events.emit("vm-terminal-closed", {
      ok: true,
      exited: true,
      bootMode: "disabled",
    });

    expect(modeSelect.value).toBe("disabled");
    expect(dependentFieldset.disabled).toBe(true);

    document.body.removeChild(el);
    (getConfig as any).mockResolvedValue(undefined);
  });

  it("displays Unkernel offline runtime cache status and handles download and clear actions", async () => {
    const { showError } = await import("../../../ui/toast.js");
    const { getConfig } = await import("../../../db/get-config.js");
    (getConfig as any).mockImplementation(async (_db: any, key: string) =>
      key === "vm_boot_mode" ? "auto" : undefined,
    );
    const orch = createOrchestratorStub({
      vmEngine: "unkernel",
      vmStatus: {
        ready: false,
        booting: false,
        bootAttempted: false,
        engine: "unkernel",
        error: null,
      },
    });
    (orchestratorStore as any).orchestrator = orch;
    (orchestratorStore as any).ready = true;

    const el = new ShadowClawWebvm();
    document.body.appendChild(el);
    await el.connectedCallback();
    el.db = {} as any;
    el.orchestrator = orch as any;
    await el.render();

    const cacheStatusEl = el.shadowRoot?.querySelector(
      '[data-role="vm-unkernel-offline-cache-status"]',
    ) as HTMLElement | null;
    const downloadBtn = el.shadowRoot?.querySelector(
      '[data-action="cache-vm-unkernel-assets"]',
    ) as HTMLButtonElement | null;
    const clearBtn = el.shadowRoot?.querySelector(
      '[data-action="clear-vm-unkernel-cache"]',
    ) as HTMLButtonElement | null;

    expect(cacheStatusEl).not.toBeNull();
    expect(downloadBtn).not.toBeNull();
    expect(clearBtn).not.toBeNull();
    expect(cacheStatusEl?.textContent).toContain("Not cached");

    downloadBtn?.click();
    await new Promise((r) => setTimeout(r, 20));
    expect(mockPrecacheUnkernelAssets).toHaveBeenCalledTimes(1);
    expect(cacheStatusEl?.textContent).toContain("Cached for offline use");
    expect(showSuccess).toHaveBeenCalledWith(
      expect.stringContaining("offline"),
      3000,
    );

    mockGetUnkernelAssetCacheStatus.mockResolvedValueOnce({
      supported: true,
      cached: false,
      cachedCount: 0,
      totalCount: 4,
      totalBytes: 0,
      releaseTag: "v0.3.0-261130-3ef745b",
    });

    clearBtn?.click();
    await new Promise((r) => setTimeout(r, 20));
    expect(mockClearUnkernelAssetCache).toHaveBeenCalledTimes(1);
    expect(cacheStatusEl?.textContent).toContain("Not cached");
    expect(showSuccess).toHaveBeenCalledWith(
      "Unkernel offline runtime cache cleared",
      3000,
    );

    mockPrecacheUnkernelAssets.mockRejectedValueOnce(new Error("Offline"));
    await (el as any).cacheVMUnkernelAssets();
    expect(showError).toHaveBeenCalledWith(
      expect.stringContaining("Offline"),
      6000,
    );

    document.body.removeChild(el);
    (getConfig as any).mockResolvedValue(undefined);
  });

  it("loads and toggles WebVM sound output setting", async () => {
    const { getConfig } = await import("../../../db/get-config.js");
    const { showSuccess } = await import("../../../ui/toast.js");
    const orch = createOrchestratorStub();
    (orchestratorStore as any).orchestrator = orch;
    (orchestratorStore as any).ready = true;
    (getConfig as any).mockImplementation((_db: any, key: string) => {
      if (key === "vm_boot_mode") return Promise.resolve("auto");
      if (key === "vm_sound_enabled") return Promise.resolve("false");
      return Promise.resolve(undefined);
    });

    const el = new ShadowClawWebvm();
    document.body.appendChild(el);
    await el.connectedCallback();
    el.db = {} as any;
    el.orchestrator = orch as any;
    await el.render();

    const soundToggle = el.shadowRoot?.querySelector(
      '[data-setting="vm-sound-enabled-toggle"]',
    ) as HTMLInputElement;
    expect(soundToggle).not.toBeNull();
    expect(soundToggle.checked).toBe(false);

    soundToggle.checked = true;
    soundToggle.dispatchEvent(new Event("change"));
    await new Promise((r) => setTimeout(r, 10));

    expect(mockSetVMSoundEnabled).toHaveBeenCalledWith(orch, el.db, true);
    expect(showSuccess).toHaveBeenCalledWith(
      "WebVM sound output enabled",
      3000,
    );

    document.body.removeChild(el);
    (getConfig as any).mockResolvedValue(undefined);
  });

  it("loads, saves, and directly triggers X11 virtual keyboard overrides", async () => {
    const { getConfig } = await import("../../../db/get-config.js");
    const { showSuccess, showWarning } = await import("../../../ui/toast.js");
    const orch = createOrchestratorStub();
    (orchestratorStore as any).orchestrator = orch;
    (orchestratorStore as any).ready = true;
    (getConfig as any).mockImplementation((_db: any, key: string) => {
      if (key === "vm_boot_mode") return Promise.resolve("auto");
      if (key === "vm_x11_keyboard_mode") return Promise.resolve("builtin");
      if (key === "vm_x11_keyboard_toggle_button")
        return Promise.resolve("always");
      if (key === "vm_x11_keyboard_toolbar") return Promise.resolve("never");
      if (key === "vm_x11_keyboard_layout") return Promise.resolve("en-GB");
      return Promise.resolve(undefined);
    });

    const el = new ShadowClawWebvm();
    document.body.appendChild(el);
    await el.connectedCallback();
    el.db = {} as any;
    el.orchestrator = orch as any;
    await el.render();

    const modeSelect = el.shadowRoot?.querySelector(
      '[data-setting="vm-x11-keyboard-mode-select"]',
    ) as HTMLSelectElement;
    const toggleSelect = el.shadowRoot?.querySelector(
      '[data-setting="vm-x11-keyboard-toggle-select"]',
    ) as HTMLSelectElement;
    const toolbarSelect = el.shadowRoot?.querySelector(
      '[data-setting="vm-x11-keyboard-toolbar-select"]',
    ) as HTMLSelectElement;
    expect(modeSelect.value).toBe("builtin");
    expect(toggleSelect.value).toBe("always");
    expect(toolbarSelect.value).toBe("never");

    modeSelect.value = "auto";
    toggleSelect.value = "always";
    toolbarSelect.value = "always";
    const saveBtn = el.shadowRoot?.querySelector(
      '[data-action="save-vm-x11-keyboard"]',
    ) as HTMLButtonElement;
    saveBtn.click();
    await new Promise((r) => setTimeout(r, 15));

    expect(mockSetVMX11KeyboardConfig).toHaveBeenCalledWith(orch, el.db, {
      virtualKeyboard: "auto",
      showToggleButton: "always",
      showToolbar: "always",
      layout: "en-GB",
    });
    expect(showSuccess).toHaveBeenCalledWith(
      "X11 virtual keyboard settings saved",
      3000,
    );

    // Direct toggle when handled
    mockToggleVMX11Keyboard.mockReturnValueOnce({ handled: true, open: true });
    const triggerBtn = el.shadowRoot?.querySelector(
      '[data-action="toggle-vm-x11-keyboard"]',
    ) as HTMLButtonElement;
    triggerBtn.click();
    expect(mockToggleVMX11Keyboard).toHaveBeenCalledWith(orch);
    expect(showSuccess).toHaveBeenCalledWith("X11 keyboard shown", 2500);

    // Direct toggle when no X11 window is open
    mockToggleVMX11Keyboard.mockReturnValueOnce({
      handled: false,
      open: false,
    });
    triggerBtn.click();
    expect(showWarning).toHaveBeenCalledWith(
      expect.stringContaining("No X11 window"),
      4000,
    );

    document.body.removeChild(el);
    (getConfig as any).mockResolvedValue(undefined);
  });

  it("discovers published unkernels, filters distros per selected kernel, and saves kernel & distro", async () => {
    const { getConfig } = await import("../../../db/get-config.js");
    const { showSuccess } = await import("../../../ui/toast.js");
    const orch = createOrchestratorStub();
    (orchestratorStore as any).orchestrator = orch;
    (orchestratorStore as any).ready = true;
    delete (orchestratorStore as any).webvmConfig;
    (getConfig as any).mockImplementation((_db: any, key: string) => {
      if (key === "vm_boot_mode") return Promise.resolve("auto");
      return Promise.resolve(undefined);
    });

    const originalFetch = globalThis.fetch;
    globalThis.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/contents/assets?")) {
        return {
          ok: true,
          status: 200,
          json: async () => [
            { type: "dir", name: "v0.3.0-261130-3ef745b" },
            { type: "dir", name: "v0.3.0-261211-8c60aa6" },
          ],
        } as unknown as Response;
      }
      if (url.includes("/contents/assets/v0.3.0-261211-8c60aa6?")) {
        return {
          ok: true,
          status: 200,
          json: async () => [
            { type: "file", name: "alpine.erofs" },
            { type: "file", name: "debian.erofs" },
          ],
        } as unknown as Response;
      }
      if (url.includes("/contents/assets/v0.3.0-261130-3ef745b?")) {
        return {
          ok: true,
          status: 200,
          json: async () => [{ type: "file", name: "alpine.erofs" }],
        } as unknown as Response;
      }
      return { ok: false, status: 404 } as unknown as Response;
    }) as any;

    const el = new ShadowClawWebvm();
    document.body.appendChild(el);
    try {
      await el.connectedCallback();
      el.db = {} as any;
      el.orchestrator = orch as any;
      await el.render();
      await new Promise((r) => setTimeout(r, 25));

      const radios = Array.from(
        el.shadowRoot?.querySelectorAll<HTMLInputElement>(
          'input[name="vm-unkernel-release"]',
        ) ?? [],
      );
      expect(radios.map((r) => r.value)).toEqual([
        "v0.3.0-261211-8c60aa6",
        "v0.3.0-261130-3ef745b",
      ]);

      const distroSelect = el.shadowRoot?.querySelector(
        '[data-setting="vm-unkernel-distro-select"]',
      ) as HTMLSelectElement;
      expect(Array.from(distroSelect.options).map((o) => o.value)).toEqual([
        "alpine",
        "debian",
      ]);
      expect(distroSelect.value).toBe("alpine");

      // Select Debian and save
      distroSelect.value = "debian";
      distroSelect.dispatchEvent(new Event("change"));
      const saveBtn = el.shadowRoot?.querySelector(
        '[data-action="save-vm-unkernel-image"]',
      ) as HTMLButtonElement;
      saveBtn.click();
      await new Promise((r) => setTimeout(r, 20));
      expect(mockSetVMUnkernelImage).toHaveBeenCalledWith(orch, el.db, {
        releaseTag: "v0.3.0-261211-8c60aa6",
        distro: "debian",
      });
      expect(showSuccess).toHaveBeenCalledWith(
        expect.stringContaining("debian"),
        3000,
      );

      // Switch to older kernel that only has alpine -> distro select resets to alpine only
      const oldRadio = radios.find((r) => r.value === "v0.3.0-261130-3ef745b")!;
      oldRadio.checked = true;
      oldRadio.dispatchEvent(new Event("change", { bubbles: true }));
      await new Promise((r) => setTimeout(r, 25));
      expect(Array.from(distroSelect.options).map((o) => o.value)).toEqual([
        "alpine",
      ]);
      expect(distroSelect.value).toBe("alpine");
    } finally {
      globalThis.fetch = originalFetch;
      document.body.removeChild(el);
      (getConfig as any).mockResolvedValue(undefined);
    }
  });

  it("disables kernel and distro controls and blocks mutation in kiosk mode", async () => {
    const { getConfig } = await import("../../../db/get-config.js");
    const orch = createOrchestratorStub();
    (orchestratorStore as any).orchestrator = orch;
    (orchestratorStore as any).ready = true;
    (orchestratorStore as any).webvmConfig = {
      enabled: true,
      mode: "kiosk",
      recipes: [
        {
          id: "kiosk-app",
          name: "Kiosk App",
          target: { os: "linux", distro: "alpine", arch: ["aarch64"] },
        },
      ],
    };
    (getConfig as any).mockImplementation((_db: any, key: string) => {
      if (key === "vm_boot_mode") return Promise.resolve("auto");
      if (key === "vm_unkernel_distro") return Promise.resolve("debian");
      return Promise.resolve(undefined);
    });

    const el = new ShadowClawWebvm();
    document.body.appendChild(el);
    try {
      await el.connectedCallback();
      el.db = {} as any;
      el.orchestrator = orch as any;
      await el.render();
      await new Promise((r) => setTimeout(r, 20));

      const fieldset = el.shadowRoot?.querySelector(
        '[data-role="vm-unkernel-image-settings"]',
      ) as HTMLFieldSetElement;
      const distroSelect = el.shadowRoot?.querySelector(
        '[data-setting="vm-unkernel-distro-select"]',
      ) as HTMLSelectElement;
      const saveBtn = el.shadowRoot?.querySelector(
        '[data-action="save-vm-unkernel-image"]',
      ) as HTMLButtonElement;
      const refreshBtn = el.shadowRoot?.querySelector(
        '[data-action="refresh-vm-unkernel-releases"]',
      ) as HTMLButtonElement;
      const lockNote = el.shadowRoot?.querySelector(
        '[data-role="vm-unkernel-kiosk-lock-note"]',
      ) as HTMLElement;

      expect(fieldset.disabled).toBe(true);
      expect(distroSelect.disabled).toBe(true);
      expect(distroSelect.value).toBe("alpine");
      expect(saveBtn.disabled).toBe(true);
      expect(refreshBtn.disabled).toBe(true);
      expect(lockNote.hidden).toBe(false);

      saveBtn.click();
      await (el as any).saveVMUnkernelImage();
      expect(mockSetVMUnkernelImage).not.toHaveBeenCalled();
    } finally {
      delete (orchestratorStore as any).webvmConfig;
      document.body.removeChild(el);
      (getConfig as any).mockResolvedValue(undefined);
    }
  });

  it("preserves saved kernel and debian distro across offline reload", async () => {
    const { getConfig } = await import("../../../db/get-config.js");
    const orch = createOrchestratorStub();
    (orchestratorStore as any).orchestrator = orch;
    (orchestratorStore as any).ready = true;
    delete (orchestratorStore as any).webvmConfig;
    (getConfig as any).mockImplementation((_db: any, key: string) => {
      if (key === "vm_boot_mode") return Promise.resolve("auto");
      if (key === "vm_unkernel_release_tag") {
        return Promise.resolve("v0.3.0-261211-8c60aa6");
      }
      if (key === "vm_unkernel_distro") return Promise.resolve("debian");
      return Promise.resolve(undefined);
    });

    const originalFetch = globalThis.fetch;
    globalThis.fetch = jest.fn(async () => {
      throw new Error("Network offline");
    }) as any;

    const el = new ShadowClawWebvm();
    document.body.appendChild(el);
    try {
      await el.connectedCallback();
      el.db = {} as any;
      el.orchestrator = orch as any;
      await el.render();
      await new Promise((r) => setTimeout(r, 25));

      const checkedRadio = el.shadowRoot?.querySelector(
        'input[name="vm-unkernel-release"]:checked',
      ) as HTMLInputElement | null;
      const distroSelect = el.shadowRoot?.querySelector(
        '[data-setting="vm-unkernel-distro-select"]',
      ) as HTMLSelectElement;

      expect(checkedRadio?.value).toBe("v0.3.0-261211-8c60aa6");
      expect(distroSelect.value).toBe("debian");
      expect(Array.from(distroSelect.options).map((o) => o.value)).toEqual([
        "alpine",
        "debian",
      ]);
    } finally {
      globalThis.fetch = originalFetch;
      document.body.removeChild(el);
      (getConfig as any).mockResolvedValue(undefined);
    }
  });

  it("skips published kernel fetches while v86 is active and loads them when switching to unkernel", async () => {
    const { getConfig } = await import("../../../db/get-config.js");
    const orch = createOrchestratorStub();
    (orchestratorStore as any).orchestrator = orch;
    (orchestratorStore as any).ready = true;
    delete (orchestratorStore as any).webvmConfig;
    (getConfig as any).mockImplementation((_db: any, key: string) => {
      if (key === "vm_boot_mode") return Promise.resolve("auto");
      if (key === "vm_engine") return Promise.resolve("v86");
      return Promise.resolve(undefined);
    });

    const originalFetch = globalThis.fetch;
    const fetchSpy = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/contents/assets?")) {
        return {
          ok: true,
          status: 200,
          json: async () => [
            { type: "dir", name: "v0.3.0-261130-3ef745b" },
            { type: "dir", name: "v0.3.0-261211-8c60aa6" },
          ],
        } as unknown as Response;
      }
      if (url.includes("/contents/assets/v0.3.0-261211-8c60aa6?")) {
        return {
          ok: true,
          status: 200,
          json: async () => [
            { type: "file", name: "alpine.erofs" },
            { type: "file", name: "debian.erofs" },
          ],
        } as unknown as Response;
      }
      return { ok: false, status: 404 } as unknown as Response;
    });
    globalThis.fetch = fetchSpy as any;

    const el = new ShadowClawWebvm();
    document.body.appendChild(el);
    try {
      await el.connectedCallback();
      el.db = {} as any;
      el.orchestrator = orch as any;
      await el.render();
      await new Promise((r) => setTimeout(r, 25));

      const unkernelGroup = el.shadowRoot?.querySelector(
        '[data-engine-group="unkernel"]',
      );
      expect(unkernelGroup?.classList.contains("hidden")).toBe(true);
      expect(fetchSpy).toHaveBeenCalledTimes(0);

      const engineSelect = el.shadowRoot?.querySelector(
        '[data-setting="vm-engine-select"]',
      ) as HTMLSelectElement;
      engineSelect.value = "unkernel";
      engineSelect.dispatchEvent(new Event("change"));
      await new Promise((r) => setTimeout(r, 25));

      expect(unkernelGroup?.classList.contains("hidden")).toBe(false);
      expect(fetchSpy).toHaveBeenCalled();

      const radios = Array.from(
        el.shadowRoot?.querySelectorAll<HTMLInputElement>(
          'input[name="vm-unkernel-release"]',
        ) ?? [],
      );
      expect(radios.map((r) => r.value)).toEqual([
        "v0.3.0-261211-8c60aa6",
        "v0.3.0-261130-3ef745b",
      ]);

      const distroSelect = el.shadowRoot?.querySelector(
        '[data-setting="vm-unkernel-distro-select"]',
      ) as HTMLSelectElement;
      expect(Array.from(distroSelect.options).map((o) => o.value)).toEqual([
        "alpine",
        "debian",
      ]);
    } finally {
      globalThis.fetch = originalFetch;
      document.body.removeChild(el);
      (getConfig as any).mockResolvedValue(undefined);
    }
  });

  it("hydrates and saves Alpine and Debian package mirror presets and custom URLs", async () => {
    const { getConfig } = await import("../../../db/get-config.js");
    const { showWarning } = await import("../../../ui/toast.js");
    (getConfig as any).mockImplementation(async (_db: any, key: string) => {
      if (key === "vm_engine") return "unkernel";
      if (key === "vm_unkernel_alpine_mirror") return "https://repo.c48.uk";
      if (key === "vm_unkernel_debian_mirror") {
        return "https://custom-deb.example/mirror";
      }
      return undefined;
    });

    const orch = {
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
      agentWorker: { postMessage: jest.fn() },
    };

    const el = new ShadowClawWebvm();
    document.body.appendChild(el);
    try {
      await el.connectedCallback();
      el.db = {} as any;
      el.orchestrator = orch as any;
      await el.render();

      const alpineSelect = el.shadowRoot?.querySelector(
        '[data-setting="vm-unkernel-alpine-mirror-select"]',
      ) as HTMLSelectElement;
      const alpineCustom = el.shadowRoot?.querySelector(
        '[data-setting="vm-unkernel-alpine-mirror-custom-input"]',
      ) as HTMLInputElement;
      const debianSelect = el.shadowRoot?.querySelector(
        '[data-setting="vm-unkernel-debian-mirror-select"]',
      ) as HTMLSelectElement;
      const debianCustom = el.shadowRoot?.querySelector(
        '[data-setting="vm-unkernel-debian-mirror-custom-input"]',
      ) as HTMLInputElement;

      expect(alpineSelect.value).toBe("https://repo.c48.uk");
      expect(alpineCustom.hidden).toBe(true);
      expect(debianSelect.value).toBe("__custom__");
      expect(debianCustom.hidden).toBe(false);
      expect(debianCustom.value).toBe("https://custom-deb.example/mirror");

      // Selecting custom URL shows input, rejects invalid URL, and normalizes valid URL on save
      alpineSelect.value = "__custom__";
      alpineSelect.dispatchEvent(new Event("change"));
      expect(alpineCustom.hidden).toBe(false);

      alpineCustom.value = "javascript:alert(1)";
      await el.saveVMUnkernelPackageMirror("alpine");
      expect(showWarning).toHaveBeenCalledWith(
        "Please enter a valid HTTP(S) mirror URL",
        3500,
      );
      expect(mockSetVMUnkernelAlpineMirror).not.toHaveBeenCalled();

      alpineCustom.value = "https://mirrors.example.org/alpine/";
      await el.saveVMUnkernelPackageMirror("alpine");
      expect(mockSetVMUnkernelAlpineMirror).toHaveBeenCalledWith(
        orch,
        el.db,
        "https://mirrors.example.org",
      );
      expect(alpineCustom.value).toBe("https://mirrors.example.org");

      // Selecting built-in Debian mirror hides custom input and saves
      debianSelect.value = "https://mirrors.sustech.edu.cn";
      debianSelect.dispatchEvent(new Event("change"));
      expect(debianCustom.hidden).toBe(true);
      await el.saveVMUnkernelPackageMirror("debian");
      expect(mockSetVMUnkernelDebianMirror).toHaveBeenCalledWith(
        orch,
        el.db,
        "https://mirrors.sustech.edu.cn",
      );
    } finally {
      document.body.removeChild(el);
      (getConfig as any).mockResolvedValue(undefined);
    }
  });

  it("hides WebUSB settings group when navigator.usb is unavailable and shows it when supported", async () => {
    const origUsbDesc = Object.getOwnPropertyDescriptor(navigator, "usb");
    const origSecureDesc = Object.getOwnPropertyDescriptor(
      globalThis,
      "isSecureContext",
    );

    // 1. Unsupported client (no navigator.usb)
    Object.defineProperty(navigator, "usb", {
      configurable: true,
      value: undefined,
    });
    const elUnsupported = document.createElement(
      "shadow-claw-webvm",
    ) as unknown as InstanceType<typeof ShadowClawWebvm>;
    elUnsupported.orchestrator = {
      vmStatus: {
        ready: false,
        booting: false,
        bootAttempted: false,
        error: null,
      },
      events: { on: jest.fn(), off: jest.fn() },
    } as any;
    document.body.appendChild(elUnsupported);
    await elUnsupported.connectedCallback();
    await elUnsupported.render();
    const unsupportedGroup = elUnsupported.shadowRoot?.querySelector(
      '[data-role="vm-usb-settings-group"]',
    ) as HTMLElement | null;
    expect(unsupportedGroup?.hidden).toBe(true);
    document.body.removeChild(elUnsupported);

    // 2. Supported client (mocked navigator.usb + secure context)
    Object.defineProperty(globalThis, "isSecureContext", {
      configurable: true,
      value: true,
    });
    Object.defineProperty(navigator, "usb", {
      configurable: true,
      value: {
        requestDevice: jest.fn(),
        getDevices: jest.fn(async () => []),
        addEventListener: jest.fn(),
        removeEventListener: jest.fn(),
      },
    });
    const elSupported = document.createElement(
      "shadow-claw-webvm",
    ) as unknown as InstanceType<typeof ShadowClawWebvm>;
    elSupported.orchestrator = {
      vmStatus: {
        ready: false,
        booting: false,
        bootAttempted: false,
        error: null,
      },
      events: { on: jest.fn(), off: jest.fn() },
    } as any;
    document.body.appendChild(elSupported);
    await elSupported.connectedCallback();
    await elSupported.render();
    const supportedGroup = elSupported.shadowRoot?.querySelector(
      '[data-role="vm-usb-settings-group"]',
    ) as HTMLElement | null;
    expect(supportedGroup?.hidden).toBe(false);
    document.body.removeChild(elSupported);

    if (origUsbDesc) {
      Object.defineProperty(navigator, "usb", origUsbDesc);
    } else {
      delete (navigator as any).usb;
    }
    if (origSecureDesc) {
      Object.defineProperty(globalThis, "isSecureContext", origSecureDesc);
    } else {
      delete (globalThis as any).isSecureContext;
    }
  });

  it("hides Web Bluetooth settings group when navigator.bluetooth is unavailable and shows it when supported", async () => {
    const origBtDesc = Object.getOwnPropertyDescriptor(navigator, "bluetooth");
    const origSecureDesc = Object.getOwnPropertyDescriptor(
      globalThis,
      "isSecureContext",
    );

    Object.defineProperty(navigator, "bluetooth", {
      configurable: true,
      value: undefined,
    });
    const elUnsupported = document.createElement(
      "shadow-claw-webvm",
    ) as unknown as InstanceType<typeof ShadowClawWebvm>;
    elUnsupported.orchestrator = {
      vmStatus: {
        ready: false,
        booting: false,
        bootAttempted: false,
        error: null,
      },
      events: { on: jest.fn(), off: jest.fn() },
    } as any;
    document.body.appendChild(elUnsupported);
    await elUnsupported.connectedCallback();
    await elUnsupported.render();
    const unsupportedGroup = elUnsupported.shadowRoot?.querySelector(
      '[data-role="vm-bluetooth-settings-group"]',
    ) as HTMLElement | null;
    expect(unsupportedGroup?.hidden).toBe(true);
    document.body.removeChild(elUnsupported);

    Object.defineProperty(globalThis, "isSecureContext", {
      configurable: true,
      value: true,
    });
    Object.defineProperty(navigator, "bluetooth", {
      configurable: true,
      value: {
        requestDevice: jest.fn(),
        addEventListener: jest.fn(),
        removeEventListener: jest.fn(),
      },
    });
    const elSupported = document.createElement(
      "shadow-claw-webvm",
    ) as unknown as InstanceType<typeof ShadowClawWebvm>;
    elSupported.orchestrator = {
      vmStatus: {
        ready: false,
        booting: false,
        bootAttempted: false,
        error: null,
      },
      events: { on: jest.fn(), off: jest.fn() },
    } as any;
    document.body.appendChild(elSupported);
    await elSupported.connectedCallback();
    await elSupported.render();
    const supportedGroup = elSupported.shadowRoot?.querySelector(
      '[data-role="vm-bluetooth-settings-group"]',
    ) as HTMLElement | null;
    expect(supportedGroup?.hidden).toBe(false);
    document.body.removeChild(elSupported);

    if (origBtDesc) {
      Object.defineProperty(navigator, "bluetooth", origBtDesc);
    } else {
      delete (navigator as any).bluetooth;
    }
    if (origSecureDesc) {
      Object.defineProperty(globalThis, "isSecureContext", origSecureDesc);
    } else {
      delete (globalThis as any).isSecureContext;
    }
  });

  it("hides Web Serial settings group when navigator.serial is unavailable and shows it when supported", async () => {
    const origSerialDesc = Object.getOwnPropertyDescriptor(navigator, "serial");
    const origSecureDesc = Object.getOwnPropertyDescriptor(
      globalThis,
      "isSecureContext",
    );

    Object.defineProperty(navigator, "serial", {
      configurable: true,
      value: undefined,
    });
    const elUnsupported = document.createElement(
      "shadow-claw-webvm",
    ) as unknown as InstanceType<typeof ShadowClawWebvm>;
    elUnsupported.orchestrator = {
      vmStatus: {
        ready: false,
        booting: false,
        bootAttempted: false,
        error: null,
      },
      events: { on: jest.fn(), off: jest.fn() },
    } as any;
    document.body.appendChild(elUnsupported);
    await elUnsupported.connectedCallback();
    await elUnsupported.render();
    const unsupportedGroup = elUnsupported.shadowRoot?.querySelector(
      '[data-role="vm-serial-settings-group"]',
    ) as HTMLElement | null;
    expect(unsupportedGroup?.hidden).toBe(true);
    document.body.removeChild(elUnsupported);

    Object.defineProperty(globalThis, "isSecureContext", {
      configurable: true,
      value: true,
    });
    Object.defineProperty(navigator, "serial", {
      configurable: true,
      value: {
        requestPort: jest.fn(),
        addEventListener: jest.fn(),
        removeEventListener: jest.fn(),
      },
    });
    const elSupported = document.createElement(
      "shadow-claw-webvm",
    ) as unknown as InstanceType<typeof ShadowClawWebvm>;
    elSupported.orchestrator = {
      vmStatus: {
        ready: false,
        booting: false,
        bootAttempted: false,
        error: null,
      },
      events: { on: jest.fn(), off: jest.fn() },
    } as any;
    document.body.appendChild(elSupported);
    await elSupported.connectedCallback();
    await elSupported.render();
    const supportedGroup = elSupported.shadowRoot?.querySelector(
      '[data-role="vm-serial-settings-group"]',
    ) as HTMLElement | null;
    expect(supportedGroup?.hidden).toBe(false);
    document.body.removeChild(elSupported);

    if (origSerialDesc) {
      Object.defineProperty(navigator, "serial", origSerialDesc);
    } else {
      delete (navigator as any).serial;
    }
    if (origSecureDesc) {
      Object.defineProperty(globalThis, "isSecureContext", origSecureDesc);
    } else {
      delete (globalThis as any).isSecureContext;
    }
  });

  it("hides USB, Bluetooth, and Serial settings groups under v86 even when browser supports them", async () => {
    const origUsbDesc = Object.getOwnPropertyDescriptor(navigator, "usb");
    const origBtDesc = Object.getOwnPropertyDescriptor(navigator, "bluetooth");
    const origSerialDesc = Object.getOwnPropertyDescriptor(navigator, "serial");
    const origSecureDesc = Object.getOwnPropertyDescriptor(
      globalThis,
      "isSecureContext",
    );

    const el = document.createElement(
      "shadow-claw-webvm",
    ) as unknown as InstanceType<typeof ShadowClawWebvm>;
    el.db = {} as any;
    el.orchestrator = {
      vmStatus: {
        ready: false,
        booting: false,
        bootAttempted: false,
        error: null,
        engine: "v86",
      },
      events: { on: jest.fn(), off: jest.fn() },
    } as any;

    try {
      Object.defineProperty(globalThis, "isSecureContext", {
        configurable: true,
        value: true,
      });
      Object.defineProperty(navigator, "usb", {
        configurable: true,
        value: {
          requestDevice: jest.fn(),
          getDevices: jest.fn(async () => []),
          addEventListener: jest.fn(),
          removeEventListener: jest.fn(),
        },
      });
      Object.defineProperty(navigator, "bluetooth", {
        configurable: true,
        value: {
          requestDevice: jest.fn(),
          addEventListener: jest.fn(),
          removeEventListener: jest.fn(),
        },
      });
      Object.defineProperty(navigator, "serial", {
        configurable: true,
        value: {
          requestPort: jest.fn(),
          addEventListener: jest.fn(),
          removeEventListener: jest.fn(),
        },
      });

      document.body.appendChild(el);
      await el.connectedCallback();
      await el.render();
      el.updateEngineVisibility("v86");

      const unkernelGroup = el.shadowRoot?.querySelector(
        '[data-engine-group="unkernel"]',
      ) as HTMLElement | null;
      const v86Group = el.shadowRoot?.querySelector(
        '[data-engine-group="v86"]',
      ) as HTMLElement | null;

      expect(unkernelGroup?.classList.contains("hidden")).toBe(true);
      expect(v86Group?.classList.contains("hidden")).toBe(false);
      expect(
        unkernelGroup?.querySelector('[data-role="vm-usb-settings-group"]'),
      ).not.toBeNull();
      expect(
        unkernelGroup?.querySelector(
          '[data-role="vm-bluetooth-settings-group"]',
        ),
      ).not.toBeNull();
      expect(
        unkernelGroup?.querySelector('[data-role="vm-serial-settings-group"]'),
      ).not.toBeNull();
    } finally {
      if (el.parentNode) {
        el.parentNode.removeChild(el);
      }
      if (origUsbDesc) {
        Object.defineProperty(navigator, "usb", origUsbDesc);
      } else {
        delete (navigator as any).usb;
      }
      if (origBtDesc) {
        Object.defineProperty(navigator, "bluetooth", origBtDesc);
      } else {
        delete (navigator as any).bluetooth;
      }
      if (origSerialDesc) {
        Object.defineProperty(navigator, "serial", origSerialDesc);
      } else {
        delete (navigator as any).serial;
      }
      if (origSecureDesc) {
        Object.defineProperty(globalThis, "isSecureContext", origSecureDesc);
      } else {
        delete (globalThis as any).isSecureContext;
      }
    }
  });
});
