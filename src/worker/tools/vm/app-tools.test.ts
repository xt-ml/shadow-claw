import { jest } from "@jest/globals";

const mockIsHeadlessMode = jest.fn(() => false);
const mockList = jest.fn<any>();
const mockLaunch = jest.fn<any>();
const mockDeps = { tag: "deps" };

jest.unstable_mockModule("../../../config/headless.js", () => ({
  isHeadlessMode: mockIsHeadlessMode,
}));

jest.unstable_mockModule("../../../shell/desktop-apps.js", () => ({
  createVMDesktopAppsDeps: jest.fn(async () => mockDeps),
  listDesktopApps: mockList,
  launchDesktopApp: mockLaunch,
}));

const { executeVmListApps, executeVmLaunchApp } =
  await import("./app-tools.js");

describe("app-tools", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockIsHeadlessMode.mockReturnValue(false);
  });

  it("vm_list_apps returns apps and count", async () => {
    mockList.mockResolvedValue([{ id: "golf.desktop", name: "Golf" }]);
    const out = JSON.parse(await executeVmListApps({} as any));
    expect(out).toEqual({
      apps: [{ id: "golf.desktop", name: "Golf" }],
      count: 1,
    });
    expect(mockList).toHaveBeenCalledWith(mockDeps);
  });

  it("vm_list_apps reports errors", async () => {
    mockList.mockRejectedValue(new Error("WebVM is not ready."));
    expect(await executeVmListApps({} as any)).toBe(
      "Error: WebVM is not ready.",
    );
  });

  it("vm_launch_app validates input and returns the launch result", async () => {
    expect(await executeVmLaunchApp({} as any, {})).toMatch(/id is required/);

    mockLaunch.mockResolvedValue({ ok: true, id: "golf.desktop" });
    const out = JSON.parse(
      await executeVmLaunchApp({} as any, { id: "golf.desktop" }),
    );
    expect(out).toEqual({ ok: true, id: "golf.desktop" });
    expect(mockLaunch).toHaveBeenCalledWith(mockDeps, "golf.desktop");
  });

  it("is unavailable in headless mode", async () => {
    mockIsHeadlessMode.mockReturnValue(true);
    expect(await executeVmListApps({} as any)).toMatch(/headless/);
    expect(await executeVmLaunchApp({} as any, { id: "x" })).toMatch(
      /headless/,
    );
  });
});
