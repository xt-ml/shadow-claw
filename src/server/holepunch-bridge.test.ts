import { jest } from "@jest/globals";
import { HolepunchBridge } from "./holepunch-bridge.js";

describe("HolepunchBridge", () => {
  it("reports clean unavailable error when optional hyperswarm dependency is missing", async () => {
    const bridge = new HolepunchBridge({
      moduleLoader: async () => {
        throw new Error("ERR_MODULE_NOT_FOUND");
      },
    });
    await expect(bridge.start()).rejects.toThrow(/hyperswarm|--holepunch/i);
    expect(bridge.getStatus().available).toBe(false);
  });

  it("joins valid 64-hex topics, tracks connections, rejects bad topics, and destroys cleanly", async () => {
    let connCb: ((sock: any, info: unknown) => void) | null = null;
    const joinSpy = jest.fn();
    const destroySpy = jest.fn(async () => {});

    const bridge = new HolepunchBridge({
      createSwarm: async () => ({
        join: joinSpy,
        on: (evt, cb) => {
          if (evt === "connection") connCb = cb;
        },
        destroy: destroySpy,
      }),
    });

    const onConn = jest.fn();
    bridge.setConnectionHandler(onConn);

    await bridge.start();
    expect(() => bridge.joinTopic("not-hex")).toThrow(/64-character/i);

    const topic = "b".repeat(64);
    bridge.joinTopic(topic);
    expect(joinSpy).toHaveBeenCalledTimes(1);
    expect(bridge.getStatus().joinedTopics).toEqual([topic]);

    const fakeSocket = { once: jest.fn() };
    connCb!(fakeSocket, { client: true });
    expect(onConn).toHaveBeenCalledWith(fakeSocket, { client: true });
    expect(bridge.getStatus().connectedSockets).toBe(1);

    await bridge.stop();
    expect(destroySpy).toHaveBeenCalledTimes(1);
    expect(bridge.getStatus().running).toBe(false);
  });
});
