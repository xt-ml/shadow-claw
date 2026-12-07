import { jest } from "@jest/globals";

const mockPost = jest.fn();
const mockUlid = jest.fn(() => "mock-x11-id");

jest.unstable_mockModule("../../utils/post.js", () => ({
  post: mockPost,
}));

jest.unstable_mockModule("../../../utils/ulid.js", () => ({
  ulid: mockUlid,
}));

const { requestX11Action, resolveX11Request } = await import("./x11-rpc.js");

describe("x11-rpc", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    delete (globalThis as any).pendingX11RequestResolvers;
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("posts vm-x11-request and resolves when resolveX11Request receives a result", async () => {
    const pending = requestX11Action<{ windows: any[] }>("list_windows", {});

    expect(mockPost).toHaveBeenCalledWith({
      type: "vm-x11-request",
      payload: {
        id: "mock-x11-id",
        action: "list_windows",
        params: {},
      },
    });

    resolveX11Request({
      id: "mock-x11-id",
      result: { windows: [{ windowId: 101, title: "xeyes" }] },
    });

    await expect(pending).resolves.toEqual({
      windows: [{ windowId: 101, title: "xeyes" }],
    });
    expect((globalThis as any).pendingX11RequestResolvers).toEqual({});
  });

  it("rejects and cleans up resolver when resolveX11Request receives an error", async () => {
    const pending = requestX11Action("screenshot", { windowId: 999 });

    resolveX11Request({
      id: "mock-x11-id",
      error: "Window not found",
    });

    await expect(pending).rejects.toThrow("Window not found");
    expect((globalThis as any).pendingX11RequestResolvers).toEqual({});
  });

  it("rejects cleanly on timeout and cleans up resolver", async () => {
    jest.useFakeTimers();

    const pending = requestX11Action("screenshot", {}, { timeoutMs: 250 });

    jest.advanceTimersByTime(250);

    await expect(pending).rejects.toThrow(/timed out/i);
    expect((globalThis as any).pendingX11RequestResolvers).toEqual({});
  });

  it("rejects cleanly when aborted via AbortSignal and cleans up resolver", async () => {
    const controller = new AbortController();
    const pending = requestX11Action(
      "list_windows",
      {},
      { signal: controller.signal },
    );

    controller.abort();

    await expect(pending).rejects.toThrow(/aborted/i);
    expect((globalThis as any).pendingX11RequestResolvers).toEqual({});
  });
});
