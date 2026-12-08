import { jest } from "@jest/globals";
import { A2UI_BASIC_CATALOG_ID } from "../../../ui/a2ui/types.js";

jest.unstable_mockModule("../../utils/post.js", () => ({
  post: jest.fn(),
}));

const { post } = await import("../../utils/post.js");
const { setHeadlessMode, setHeadlessA2UISink } =
  await import("../../../config/headless.js");
const { executeCallRendererFunction } =
  await import("./call-renderer-function.js");

describe("executeCallRendererFunction", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    setHeadlessMode(false);
    setHeadlessA2UISink(null);
  });

  it("validates and posts canonical v1.0 callRendererFunction message", () => {
    const res = executeCallRendererFunction(
      {
        surfaceId: "s1",
        functionCallId: "fn_123",
        functionName: "formatDate",
        catalogId: A2UI_BASIC_CATALOG_ID,
        args: { value: "2026-01-15T12:00:00Z", format: "yyyy-MM-dd" },
      },
      "group-1",
    );

    expect(res).toContain("fn_123");
    expect(post).toHaveBeenCalledWith({
      type: "render-component",
      payload: {
        groupId: "group-1",
        envelope: {
          version: "1.0",
          callRendererFunction: {
            surfaceId: "s1",
            functionCallId: "fn_123",
            callFunction: {
              "@call": "formatDate",
              catalogId: A2UI_BASIC_CATALOG_ID,
              args: { value: "2026-01-15T12:00:00Z", format: "yyyy-MM-dd" },
            },
          },
        },
      },
    });
  });

  it("returns an error when functionName is missing", () => {
    const res = executeCallRendererFunction({}, "group-1");
    expect(res).toContain("Error:");
    expect(post).not.toHaveBeenCalled();
  });

  it("delivers callRendererFunction to headless sink when headless and attached", () => {
    const sink = jest.fn();
    setHeadlessMode(true);
    setHeadlessA2UISink(sink);

    const res = executeCallRendererFunction(
      {
        surfaceId: "s1",
        functionName: "formatDate",
        functionCallId: "fn_h1",
        args: { value: "2026-01-15T12:00:00Z", format: "yyyy-MM-dd" },
      },
      "server:main",
    );

    expect(res).toContain("fn_h1");
    expect(post).not.toHaveBeenCalled();
    expect(sink).toHaveBeenCalledWith({
      groupId: "server:main",
      messages: [
        expect.objectContaining({
          version: "1.0",
          callRendererFunction: expect.objectContaining({
            functionCallId: "fn_h1",
          }),
        }),
      ],
    });
  });

  it("returns a clear error in headless mode when no renderer sink is attached", () => {
    setHeadlessMode(true);
    setHeadlessA2UISink(null);

    const res = executeCallRendererFunction(
      {
        functionName: "formatDate",
        args: { value: "2026-01-15T12:00:00Z", format: "yyyy-MM-dd" },
      },
      "server:main",
    );

    expect(res).toContain("Error:");
    expect(res).toContain("sink");
    expect(post).not.toHaveBeenCalled();
  });
});
