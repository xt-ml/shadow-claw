import { generatePeerIdentityKeyPair } from "../../security/peer-identity.js";
import { generateInviteSecret } from "../../utils/peer-invite.js";
import { WebTorrentTrackerSignaling } from "./webtorrent-tracker-signaling.js";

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

describe("WebTorrentTrackerSignaling", () => {
  beforeEach(() => {
    FakeWebSocket.instances = [];
  });

  it("announces opaque 40-hex info_hash, encrypts offers with secret k, deduplicates, and cleans up", async () => {
    const secretK = generateInviteSecret();
    const clientA = new WebTorrentTrackerSignaling({
      trackerUrls: ["wss://tracker.example.org"],
      localPeerId: "peer-a",
      WebSocketCtor: FakeWebSocket as any,
    });
    const received: any[] = [];
    clientA.onSignal((msg) => received.push(msg));

    await clientA.start();
    await clientA.connect("room-xyz", secretK);

    expect(FakeWebSocket.instances).toHaveLength(1);
    const ws = FakeWebSocket.instances[0];
    expect(ws.sent[0].action).toBe("announce");
    expect(ws.sent[0].info_hash).toMatch(/^[0-9a-f]{40}$/);
    expect(ws.sent[0].info_hash).not.toContain("room-xyz");

    // Send encrypted offer from peer-b perspective
    const sentOffer = await clientA.sendSignal("peer-b", {
      type: "offer",
      sdp: "v=0 secret-sdp",
    });
    expect(sentOffer).toBe(true);
    const offerMsg = ws.sent[1];
    expect(offerMsg.offers[0].offer.scEnvelope).toBeDefined();
    expect(JSON.stringify(offerMsg)).not.toContain("secret-sdp");

    // Receive that encrypted envelope back on tracker message & verify deduplication
    const incomingFrame = JSON.stringify({
      action: "announce",
      info_hash: ws.sent[0].info_hash,
      peer_id: "peer-b",
      offer_id: offerMsg.offers[0].offer_id,
      offer: offerMsg.offers[0].offer,
    });
    ws.emit("message", { data: incomingFrame });
    ws.emit("message", { data: incomingFrame });
    await new Promise((r) => setTimeout(r, 20));

    expect(received).toHaveLength(1);
    expect(received[0].payload).toEqual({
      type: "offer",
      sdp: "v=0 secret-sdp",
    });

    await clientA.stop();
    expect(clientA.getStatus()).toBe("disconnected");
  });

  it("rejects non-wss tracker URLs", () => {
    expect(
      () =>
        new WebTorrentTrackerSignaling({
          trackerUrls: ["ws://insecure.example.org"],
          localPeerId: "peer-a",
          WebSocketCtor: FakeWebSocket as any,
        }),
    ).toThrow(/wss:\/\//i);
  });

  it("signs offers with identity key, exposes fromFingerprint, and drops forged signatures", async () => {
    const identity = await generatePeerIdentityKeyPair("ecdsa-p384");
    const secretK = generateInviteSecret();
    const client = new WebTorrentTrackerSignaling({
      trackerUrls: ["wss://tracker.example.org"],
      localPeerId: "peer-signed",
      identity,
      WebSocketCtor: FakeWebSocket as any,
    });
    const received: any[] = [];
    client.onSignal((msg) => received.push(msg));

    await client.start();
    await client.connect("room-sig", secretK);
    await client.sendSignal("peer-b", { type: "offer", sdp: "v=0" });

    const ws = FakeWebSocket.instances[0];
    const offerObj = ws.sent[1].offers[0].offer;
    expect(offerObj.scSig.fingerprint).toBe(identity.fingerprint);

    // Forged signature is dropped
    ws.emit("message", {
      data: JSON.stringify({
        info_hash: ws.sent[0].info_hash,
        peer_id: "peer-evil",
        offer_id: "forged-1",
        offer: {
          ...offerObj,
          scSig: {
            ...offerObj.scSig,
            signature:
              offerObj.scSig.signature.slice(0, -2) +
              (offerObj.scSig.signature.endsWith("AA") ? "BB" : "AA"),
          },
        },
      }),
    });

    // Valid signature passes with fromFingerprint
    ws.emit("message", {
      data: JSON.stringify({
        info_hash: ws.sent[0].info_hash,
        peer_id: "peer-good",
        offer_id: "valid-1",
        offer: offerObj,
      }),
    });
    await new Promise((r) => setTimeout(r, 20));

    expect(received).toHaveLength(1);
    expect(received[0].fromFingerprint).toBe(identity.fingerprint);
    await client.stop();
  });
});
