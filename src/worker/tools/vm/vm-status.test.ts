import { jest } from "@jest/globals";

const mockIsHeadlessMode = jest.fn(() => false);
const mockGetAllowFullInternetAccess = jest.fn(async () => false);
const mockBootVM = jest.fn();
const mockGetVMBootModePreference = jest.fn(() => "auto");
const mockGetVMEnginePreference = jest.fn(() => "unkernel");
const mockGetVMStatus = jest.fn<any>(() => ({
  ready: false,
  booting: false,
  bootAttempted: false,
  engine: "unkernel",
  mode: null,
  netMode: null,
  diskMode: null,
  error: null,
}));
const mockGetEffectiveVMUnkernelDistro = jest.fn(() => "alpine");
const mockGetVMUnkernelDataDiskModePreference = jest.fn(() => "persistent");
const mockGetVMUnkernelNetModePreference = jest.fn(() => "auto");
const mockGetVMSoundEnabledPreference = jest.fn(() => true);
const mockGetVMX11EnabledPreference = jest.fn(() => true);
const mockGetVMX11TransportPreference = jest.fn(() => "tcp");
const mockIsVMBusy = jest.fn(() => false);

jest.unstable_mockModule("../../../config/headless.js", () => ({
  isHeadlessMode: mockIsHeadlessMode,
}));

jest.unstable_mockModule("../utils/get-allow-full-internet-access.js", () => ({
  getAllowFullInternetAccess: mockGetAllowFullInternetAccess,
}));

jest.unstable_mockModule("../../../shell/vm.js", () => ({
  bootVM: mockBootVM,
  getEffectiveVMUnkernelDistro: mockGetEffectiveVMUnkernelDistro,
  getVMBootModePreference: mockGetVMBootModePreference,
  getVMEnginePreference: mockGetVMEnginePreference,
  getVMStatus: mockGetVMStatus,
  getVMUnkernelDataDiskModePreference: mockGetVMUnkernelDataDiskModePreference,
  getVMUnkernelNetModePreference: mockGetVMUnkernelNetModePreference,
  getVMSoundEnabledPreference: mockGetVMSoundEnabledPreference,
  getVMX11EnabledPreference: mockGetVMX11EnabledPreference,
  getVMX11TransportPreference: mockGetVMX11TransportPreference,
  isVMBusy: mockIsVMBusy,
}));

const { executeVmStatus } = await import("./vm-status.js");
const { vm_status } = await import("../../../subsystems/tools/vm.js");
const { validateWebMcpOutput } =
  await import("../../../subsystems/mcp/webmcp.js");

function parseAndValidate(raw: string) {
  const parsed = JSON.parse(raw);
  validateWebMcpOutput(parsed, {
    name: vm_status.name,
    outputSchema: vm_status.output_schema,
  });
  return parsed;
}

describe("executeVmStatus", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockIsHeadlessMode.mockReturnValue(false);
    mockGetAllowFullInternetAccess.mockResolvedValue(false);
    mockGetVMBootModePreference.mockReturnValue("auto");
    mockGetVMEnginePreference.mockReturnValue("unkernel");
    mockGetVMStatus.mockReturnValue({
      ready: false,
      booting: false,
      bootAttempted: false,
      engine: "unkernel",
      mode: null,
      netMode: null,
      diskMode: null,
      error: null,
    });
    mockGetEffectiveVMUnkernelDistro.mockReturnValue("alpine");
    mockGetVMUnkernelDataDiskModePreference.mockReturnValue("persistent");
    mockGetVMUnkernelNetModePreference.mockReturnValue("auto");
    mockGetVMSoundEnabledPreference.mockReturnValue(true);
    mockGetVMX11EnabledPreference.mockReturnValue(true);
    mockGetVMX11TransportPreference.mockReturnValue("tcp");
    mockIsVMBusy.mockReturnValue(false);
  });

  it("reports ready Unkernel (aarch64) status with tcp X11 and never calls bootVM", async () => {
    mockGetAllowFullInternetAccess.mockResolvedValue(true);
    mockGetVMStatus.mockReturnValue({
      ready: true,
      booting: false,
      bootAttempted: true,
      engine: "unkernel",
      mode: "9p",
      netMode: "packages",
      diskMode: "persistent",
      error: null,
    });

    const parsed = parseAndValidate(await executeVmStatus({} as any));

    expect(parsed).toEqual({
      runtime: "unkernel",
      arch: "aarch64",
      distro: "alpine",
      bootMode: "auto",
      engine: "unkernel",
      ready: true,
      booting: false,
      bootAttempted: true,
      busy: false,
      workspacePath: "/home/user",
      allowFullInternetAccess: true,
      netMode: "packages",
      diskMode: "persistent",
      x11: {
        enabled: true,
        transport: "tcp",
        display: "127.0.0.1:0",
      },
      sound: {
        enabled: true,
        driver: "kwsnd",
        device: "hw:0,0 (/dev/snd/pcmC0D0p, /dev/snd/pcmC0D0c, /dev/dsp)",
      },
      error: null,
    });
    expect(mockBootVM).not.toHaveBeenCalled();
  });

  it("reports unbooted Unkernel with unix X11 and offline netMode", async () => {
    mockGetVMX11TransportPreference.mockReturnValue("unix");
    mockGetVMUnkernelDataDiskModePreference.mockReturnValue("ephemeral");

    const parsed = parseAndValidate(await executeVmStatus({} as any));

    expect(parsed).toEqual({
      runtime: "unkernel",
      arch: "aarch64",
      distro: "alpine",
      bootMode: "auto",
      engine: "unkernel",
      ready: false,
      booting: false,
      bootAttempted: false,
      busy: false,
      workspacePath: "/home/user",
      allowFullInternetAccess: false,
      netMode: "offline",
      diskMode: "ephemeral",
      x11: {
        enabled: true,
        transport: "unix",
        display: ":0",
      },
      sound: {
        enabled: true,
        driver: "kwsnd",
        device: "hw:0,0 (/dev/snd/pcmC0D0p, /dev/snd/pcmC0D0c, /dev/dsp)",
      },
      error: null,
    });
    expect(mockBootVM).not.toHaveBeenCalled();
  });

  it("reports x11 disabled cleanly when x11Enabled is false", async () => {
    mockGetVMX11EnabledPreference.mockReturnValue(false);

    const parsed = parseAndValidate(await executeVmStatus({} as any));
    expect(parsed.x11).toEqual({
      enabled: false,
      transport: null,
      display: null,
    });
  });

  it("reports sound disabled cleanly when soundEnabled is false", async () => {
    mockGetVMSoundEnabledPreference.mockReturnValue(false);

    const parsed = parseAndValidate(await executeVmStatus({} as any));
    expect(parsed.sound).toEqual({
      enabled: false,
      driver: null,
      device: null,
    });
  });

  it("reports v86 compatibility mode with x86 arch and disabled X11", async () => {
    mockGetVMBootModePreference.mockReturnValue("9p");
    mockGetVMEnginePreference.mockReturnValue("v86");
    mockGetVMStatus.mockReturnValue({
      ready: true,
      booting: false,
      bootAttempted: true,
      engine: "v86",
      mode: "9p",
      netMode: "relay",
      diskMode: null,
      error: null,
    });

    const parsed = parseAndValidate(await executeVmStatus({} as any));
    expect(parsed).toEqual({
      runtime: "v86",
      arch: "x86",
      distro: "alpine",
      bootMode: "9p",
      engine: "v86",
      ready: true,
      booting: false,
      bootAttempted: true,
      busy: false,
      workspacePath: "/home/user",
      allowFullInternetAccess: false,
      netMode: "relay",
      diskMode: null,
      x11: {
        enabled: false,
        transport: null,
        display: null,
      },
      sound: {
        enabled: true,
        driver: "sb16",
        device: "hw:0,0 (/dev/snd/pcmC0D0p)",
      },
      error: null,
    });
  });

  it("reports just-bash when WebVM bootMode is disabled (offline and fetch)", async () => {
    mockGetVMBootModePreference.mockReturnValue("disabled");
    mockGetVMStatus.mockReturnValue({
      ready: false,
      booting: false,
      bootAttempted: false,
      engine: "unkernel",
      mode: null,
      netMode: null,
      diskMode: null,
      error: "WebVM is disabled in Settings.",
    });

    const offlineParsed = parseAndValidate(await executeVmStatus({} as any));
    expect(offlineParsed).toEqual({
      runtime: "just-bash",
      arch: "js-sandbox",
      distro: null,
      bootMode: "disabled",
      engine: null,
      ready: false,
      booting: false,
      bootAttempted: false,
      busy: false,
      workspacePath: "/home/user",
      allowFullInternetAccess: false,
      netMode: "offline",
      diskMode: null,
      x11: {
        enabled: false,
        transport: null,
        display: null,
      },
      sound: {
        enabled: false,
        driver: null,
        device: null,
      },
      error: "WebVM is disabled in Settings.",
    });

    mockGetAllowFullInternetAccess.mockResolvedValue(true);
    const fetchParsed = parseAndValidate(await executeVmStatus({} as any));
    expect(fetchParsed.netMode).toBe("fetch");
    expect(fetchParsed.allowFullInternetAccess).toBe(true);
  });

  it("reports host-native headless mode cleanly", async () => {
    mockIsHeadlessMode.mockReturnValue(true);
    mockGetAllowFullInternetAccess.mockResolvedValue(true);

    const parsed = parseAndValidate(await executeVmStatus({} as any));
    expect(parsed).toEqual({
      runtime: "headless",
      arch: "host",
      distro: null,
      bootMode: "native",
      engine: null,
      ready: true,
      booting: false,
      bootAttempted: false,
      busy: false,
      workspacePath: null,
      allowFullInternetAccess: true,
      netMode: "host",
      diskMode: "host",
      x11: {
        enabled: false,
        transport: null,
        display: null,
      },
      sound: {
        enabled: false,
        driver: null,
        device: null,
      },
      error: null,
    });
    expect(mockBootVM).not.toHaveBeenCalled();
  });
});
