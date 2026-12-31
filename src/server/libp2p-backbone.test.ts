import { jest } from "@jest/globals";
import { Libp2pBackbone } from "./libp2p-backbone.js";

describe("Libp2pBackbone", () => {
  it("reports clean unavailable error when optional libp2p dependency is missing", async () => {
    const backbone = new Libp2pBackbone({
      moduleLoader: async () => {
        throw new Error("ERR_MODULE_NOT_FOUND");
      },
    });
    await expect(backbone.start()).rejects.toThrow(/libp2p|--dht/i);
    expect(backbone.getStatus().available).toBe(false);
    expect(backbone.getStatus().running).toBe(false);
  });

  it("starts injected node, implements ContentResolver provide/findProviders, and stops cleanly", async () => {
    const provideSpy = jest.fn(async () => {});
    const stopSpy = jest.fn(async () => {});
    const hash = "a".repeat(64);

    const backbone = new Libp2pBackbone({
      enableRelay: true,
      enableAutoNat: true,
      createNode: async () => ({
        peerId: { toString: () => "12D3KooWHomeNode" },
        getMultiaddrs: () => [{ toString: () => "/ip4/192.168.1.5/tcp/4001" }],
        start: async () => {},
        stop: stopSpy,
        contentRouting: {
          provide: provideSpy,
          findProviders: async function* () {
            yield { id: { toString: () => "12D3KooWRemoteSeeder" } };
          },
        },
      }),
    });

    const status = await backbone.start();
    expect(status.running).toBe(true);
    expect(status.peerId).toBe("12D3KooWHomeNode");
    expect(status.multiaddrs).toHaveLength(1);
    expect(status.relayEnabled).toBe(true);

    await backbone.provide(hash, { size: 512 });
    expect(provideSpy).toHaveBeenCalledTimes(1);

    const providers = await backbone.findProviders(hash);
    expect(providers.map((p) => p.peerId)).toEqual([
      "12D3KooWHomeNode",
      "12D3KooWRemoteSeeder",
    ]);

    await backbone.stop();
    expect(stopSpy).toHaveBeenCalledTimes(1);
    expect(backbone.getStatus().running).toBe(false);
  });
});
