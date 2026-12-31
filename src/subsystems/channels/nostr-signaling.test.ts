import { generatePeerIdentityKeyPair } from "../../security/peer-identity.js";
import { generateInviteSecret } from "../../utils/peer-invite.js";
import { NostrSignaling } from "./nostr-signaling.js";

class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  readyState = 1;
  sent: any[] = [];
  private listeners = new Map<string, Array<(ev: any) => void>>();

  constructor(public url: string) {
    FakeWebSocket.instances.push(this);
    queueMicrotask(() => this.emit("open", {}));
  }
  addEventListener(evt: string, cb: (ev: any) => void) {
    const list = this.listeners.get(evt) ?? [];
    list.push(cb);
    this.listeners.set(evt, list);
  }
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    this.readyState = 3;
    this.emit("close", {});
  }
  emit(evt: string, ev: any) {
    for (const cb of this.listeners.get(evt) ?? []) {
      cb(ev);
    }
  }
}

describe("NostrSignaling", () => {
  beforeEach(() => {
    FakeWebSocket.instances = [];
  });

  it("subscribes by opaque topic tag, publishes signed E2E-encrypted envelopes, and delivers mailbox messages", async () => {
    const identity = await generatePeerIdentityKeyPair("ecdsa-p384");
    const secretK = generateInviteSecret();

    const nostr = new NostrSignaling({
      relayUrls: ["wss://relay.example.org"],
      localPeerId: "peer-a",
      identity,
      WebSocketCtor: FakeWebSocket as any,
    });

    const received: any[] = [];
    nostr.onSignal((msg) => received.push(msg));

    await nostr.start();
    await nostr.connect("topic-home", secretK);

    const ws = FakeWebSocket.instances[0];
    expect(ws.sent[0][0]).toBe("REQ");
    expect(ws.sent[0][2]["#t"][0]).toMatch(/^[0-9a-f]{40}$/);

    const ok = await nostr.sendSignal("peer-home", {
      type: "offer",
      sdp: "v=0 nostr-sdp",
    });
    expect(ok).toBe(true);
    expect(ws.sent[1][0]).toBe("EVENT");
    const publishedEvent = ws.sent[1][1];
    expect(publishedEvent.content).not.toContain("nostr-sdp");

    // Loop back the relay EVENT frame to verify decryption + signature check
    ws.emit("message", {
      data: JSON.stringify(["EVENT", ws.sent[0][1], publishedEvent]),
    });
    await new Promise((r) => setTimeout(r, 20));

    expect(received).toHaveLength(1);
    expect(received[0].adapter).toBe("nostr");
    expect(received[0].fromFingerprint).toBe(identity.fingerprint);
    expect(received[0].payload).toEqual({
      type: "offer",
      sdp: "v=0 nostr-sdp",
    });

    await nostr.stop();
    expect(ws.sent.some((frame) => frame[0] === "CLOSE")).toBe(true);
    expect(nostr.getStatus()).toBe("disconnected");
  });

  it("rejects non-wss relay URLs", async () => {
    const identity = await generatePeerIdentityKeyPair("ecdsa-p384");
    expect(
      () =>
        new NostrSignaling({
          relayUrls: ["ws://plain.example.org"],
          localPeerId: "peer-a",
          identity,
          WebSocketCtor: FakeWebSocket as any,
        }),
    ).toThrow(/wss:\/\//i);
  });
});
