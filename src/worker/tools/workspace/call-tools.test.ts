import { jest } from "@jest/globals";

const mockPost = jest.fn();
jest.unstable_mockModule("../../utils/post.js", () => ({
  post: mockPost,
}));

const {
  executeEndCall,
  executeGetCallStatus,
  executeProposeCall,
  executeShareCallInvite,
} = await import("./call-tools.js");
const { parseJoinUrl } = await import("../../../utils/peer-invite.js");

describe("call-tools", () => {
  beforeEach(() => {
    mockPost.mockClear();
  });

  it("get_call_status returns idle summary when no call manager is active", () => {
    const out = executeGetCallStatus({} as any, {}, "peer:alice");
    expect(out).toMatch(/idle|no active call/i);
  });

  it("propose_call posts a non-intrusive proposal and never claims silent media capture", () => {
    const out = executeProposeCall(
      {} as any,
      { kind: "video", reason: "Quick screen walk-through" },
      "peer:alice",
    );
    expect(mockPost).toHaveBeenCalledWith({
      type: "call-action",
      payload: expect.objectContaining({
        action: "propose",
        kind: "video",
        groupId: "peer:alice",
        requiresHumanConsent: true,
      }),
    });
    expect(out).toContain("human consent");
  });

  it("share_call_invite creates a valid ?join= call invite URL with 256-bit secret", async () => {
    const out = await executeShareCallInvite(
      {} as any,
      { kind: "audio", post_to_chat: true },
      "room:team-1",
    );
    const match = out.match(/https?:\/\/\S+/);
    expect(match).not.toBeNull();
    const bundle = await parseJoinUrl(match![0]);
    expect(bundle?.type).toBe("call");
    expect(bundle?.k?.length).toBeGreaterThanOrEqual(40);
    expect(mockPost).toHaveBeenCalledWith({
      type: "call-action",
      payload: expect.objectContaining({
        action: "share-invite",
        postToChat: true,
        url: match![0],
      }),
    });
  });

  it("end_call posts a confirmation-guarded end request", () => {
    const out = executeEndCall({} as any, { reason: "done" }, "peer:alice");
    expect(mockPost).toHaveBeenCalledWith({
      type: "call-action",
      payload: {
        action: "end",
        groupId: "peer:alice",
        reason: "done",
        requireConfirmation: true,
      },
    });
    expect(out).toMatch(/confirm|requested/i);
  });
});
