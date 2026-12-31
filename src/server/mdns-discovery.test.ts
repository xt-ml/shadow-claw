import { EventEmitter } from "node:events";
import { jest } from "@jest/globals";
import {
  MdnsDiscoveryService,
  decodeMdnsBeacon,
  encodeMdnsBeacon,
  type MdnsPeerRecord,
  type UdpSocketLike,
} from "./mdns-discovery.js";

class FakeUdpSocket extends EventEmitter implements UdpSocketLike {
  bind = jest.fn((_port: number, cb?: () => void) => cb?.());
  addMembership = jest.fn();
  setMulticastTTL = jest.fn();
  send = jest.fn();
  close = jest.fn();
}

describe("mdns-discovery", () => {
  it("encodes and decodes _shadowclaw._tcp.local TXT beacon payloads", () => {
    const record: MdnsPeerRecord = {
      peerId: "local-server-1",
      alias: "Local Box",
      port: 8888,
      path: "/peerjs",
      secure: false,
      fingerprint: "abcd1234",
      address: "192.168.1.50",
      lastSeenAt: 1000,
    };
    const buf = encodeMdnsBeacon(record);
    const decoded = decodeMdnsBeacon(buf, "192.168.1.50");
    expect(decoded).toEqual(
      expect.objectContaining({
        peerId: "local-server-1",
        alias: "Local Box",
        port: 8888,
        path: "/peerjs",
        secure: false,
        fingerprint: "abcd1234",
        address: "192.168.1.50",
      }),
    );

    expect(decodeMdnsBeacon(Buffer.from("not-a-beacon"), "1.2.3.4")).toBeNull();
  });

  it("announces local peer, discovers remote peers, ignores self, and cleans up on stop", async () => {
    const socket = new FakeUdpSocket();
    const svc = new MdnsDiscoveryService({
      peerId: "self-peer",
      alias: "Self",
      port: 8888,
      path: "/peerjs",
      secure: false,
      socketFactory: () => socket,
      announceIntervalMs: 60_000,
    });

    const discovered = jest.fn();
    svc.on("peer-discovered", discovered);

    const started = await svc.start();
    expect(started).toBe(true);
    expect(socket.bind).toHaveBeenCalled();
    expect(socket.addMembership).toHaveBeenCalled();
    expect(socket.send).toHaveBeenCalled();

    // Ignore self
    socket.emit(
      "message",
      encodeMdnsBeacon({
        peerId: "self-peer",
        port: 8888,
        path: "/peerjs",
        secure: false,
      }),
      { address: "127.0.0.1", port: 5353 },
    );
    expect(discovered).not.toHaveBeenCalled();

    // Discover remote LAN peer
    socket.emit(
      "message",
      encodeMdnsBeacon({
        peerId: "laptop-peer",
        alias: "Laptop",
        port: 8888,
        path: "/peerjs",
        secure: false,
      }),
      { address: "192.168.1.77", port: 5353 },
    );
    expect(discovered).toHaveBeenCalledWith(
      expect.objectContaining({
        peerId: "laptop-peer",
        alias: "Laptop",
        address: "192.168.1.77",
      }),
    );
    expect(svc.listPeers()).toHaveLength(1);

    svc.stop();
    expect(socket.close).toHaveBeenCalled();
  });

  it("degrades gracefully when UDP multicast bind fails", async () => {
    const socket = new FakeUdpSocket();
    socket.bind = jest.fn(() => {
      socket.emit(
        "error",
        Object.assign(new Error("EPERM"), { code: "EPERM" }),
      );
    });
    const svc = new MdnsDiscoveryService({
      peerId: "self-peer",
      port: 8888,
      socketFactory: () => socket,
    });

    await expect(svc.start()).resolves.toBe(false);
    expect(svc.listPeers()).toEqual([]);
  });
});
