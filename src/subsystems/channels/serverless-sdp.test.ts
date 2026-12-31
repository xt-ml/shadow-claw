import { jest } from "@jest/globals";
import { generateInviteSecret } from "../../utils/peer-invite.js";
import {
  QrFrameAssembler,
  extractChannelSdpInvite,
  formatChannelSdpInvite,
  minifySdp,
  packServerlessSdp,
  splitIntoQrFrames,
  unpackServerlessSdp,
  waitForIceGatheringComplete,
} from "./serverless-sdp.js";

const SAMPLE_SDP = [
  "v=0",
  "o=- 4611731400430051336 2 IN IP4 127.0.0.1",
  "s=-",
  "t=0 0",
  "a=group:BUNDLE 0",
  "a=extmap-allow-mixed",
  "a=msid-semantic: WMS",
  "m=application 9 UDP/DTLS/SCTP webrtc-datachannel",
  "c=IN IP4 0.0.0.0",
  "a=ice-ufrag:AbCd",
  "a=ice-pwd:supersecretpassword123456",
  "a=ice-options:trickle",
  "a=fingerprint:sha-256 AA:BB:CC:DD",
  "a=setup:actpass",
  "a=mid:0",
  "a=sctp-port:5000",
  "a=max-message-size:262144",
  "a=candidate:1 1 UDP 2122260223 192.168.1.10 54321 typ host",
  "a=x-custom-unused:drop-me",
  "",
].join("\r\n");

describe("serverless-sdp", () => {
  describe("minifySdp", () => {
    it("strips redundant attributes while keeping required DataChannel SDP lines", () => {
      const minified = minifySdp(SAMPLE_SDP);
      expect(minified).toContain("v=0");
      expect(minified).toContain("a=ice-ufrag:AbCd");
      expect(minified).toContain("a=ice-pwd:supersecretpassword123456");
      expect(minified).toContain("a=fingerprint:sha-256 AA:BB:CC:DD");
      expect(minified).toContain("a=setup:actpass");
      expect(minified).toContain("a=sctp-port:5000");
      expect(minified).toContain("a=max-message-size:262144");
      expect(minified).toContain("a=candidate:1 1 UDP");
      expect(minified).not.toContain("a=extmap-allow-mixed");
      expect(minified).not.toContain("a=ice-options:trickle");
      expect(minified).not.toContain("a=x-custom-unused");
    });
  });

  describe("waitForIceGatheringComplete", () => {
    it("resolves immediately when gathering is already complete", async () => {
      const pc = {
        iceGatheringState: "complete",
        addEventListener: jest.fn(),
        removeEventListener: jest.fn(),
      };
      await expect(waitForIceGatheringComplete(pc, 500)).resolves.toBe(true);
      expect(pc.addEventListener).not.toHaveBeenCalled();
    });

    it("resolves when icegatheringstatechange reaches complete", async () => {
      let listener: (() => void) | undefined;
      const pc = {
        iceGatheringState: "gathering",
        addEventListener: jest.fn((_ev: string, cb: () => void) => {
          listener = cb;
        }),
        removeEventListener: jest.fn(),
      };
      const promise = waitForIceGatheringComplete(pc, 5000);
      pc.iceGatheringState = "complete";
      if (listener) {
        (listener as () => void)();
      }
      await expect(promise).resolves.toBe(true);
      expect(pc.removeEventListener).toHaveBeenCalled();
    });

    it("resolves cleanly with false on bounded timeout", async () => {
      jest.useFakeTimers();
      try {
        const pc = {
          iceGatheringState: "gathering",
          addEventListener: jest.fn(),
          removeEventListener: jest.fn(),
        };
        const promise = waitForIceGatheringComplete(pc, 250);
        await jest.advanceTimersByTimeAsync(300);
        await expect(promise).resolves.toBe(false);
        expect(pc.removeEventListener).toHaveBeenCalled();
      } finally {
        jest.useRealTimers();
      }
    });
  });

  describe("packServerlessSdp / unpackServerlessSdp", () => {
    it("round-trips plaintext SDP bundles via ?join= format", async () => {
      const encoded = await packServerlessSdp({
        role: "offer",
        id: "peer-local-1",
        sdp: SAMPLE_SDP,
      });
      const unpacked = await unpackServerlessSdp(encoded);
      expect(unpacked.role).toBe("offer");
      expect(unpacked.id).toBe("peer-local-1");
      expect(unpacked.encrypted).toBe(false);
      expect(unpacked.sdp).toContain("a=fingerprint:sha-256 AA:BB:CC:DD");
    });

    it("round-trips PQ-safe psk-256 encrypted SDP bundles and rejects wrong secret", async () => {
      const secret = generateInviteSecret();
      const encoded = await packServerlessSdp({
        role: "answer",
        id: "peer-local-2",
        sdp: SAMPLE_SDP,
        secretK: secret,
      });
      const unpacked = await unpackServerlessSdp(encoded, secret);
      expect(unpacked.role).toBe("answer");
      expect(unpacked.id).toBe("peer-local-2");
      expect(unpacked.encrypted).toBe(true);
      expect(unpacked.sdp).toContain("a=sctp-port:5000");

      await expect(unpackServerlessSdp(encoded)).rejects.toThrow(/secret/i);
      await expect(
        unpackServerlessSdp(encoded, generateInviteSecret()),
      ).rejects.toThrow();
    });
  });

  describe("splitIntoQrFrames / QrFrameAssembler", () => {
    it("keeps small payloads as a single raw frame", () => {
      const frames = splitIntoQrFrames("gz.small-payload", 1200);
      expect(frames).toEqual(["gz.small-payload"]);

      const assembler = new QrFrameAssembler();
      const status = assembler.addFrame(frames[0]);
      expect(status).toEqual({
        complete: true,
        received: 1,
        total: 1,
        data: "gz.small-payload",
      });
    });

    it("splits large payloads into numbered frames and reassembles out-of-order/duplicated frames", () => {
      const payload = "X".repeat(2500);
      const frames = splitIntoQrFrames(payload, 900);
      expect(frames.length).toBe(3);
      expect(frames[0]).toMatch(/^SCQR1:1\/3:/);

      const assembler = new QrFrameAssembler();
      expect(assembler.addFrame(frames[2])).toEqual({
        complete: false,
        received: 1,
        total: 3,
      });
      // Duplicate frame does not advance count
      expect(assembler.addFrame(frames[2])).toEqual({
        complete: false,
        received: 1,
        total: 3,
      });
      expect(assembler.addFrame(frames[0])).toEqual({
        complete: false,
        received: 2,
        total: 3,
      });
      const done = assembler.addFrame(frames[1]);
      expect(done.complete).toBe(true);
      expect(done.received).toBe(3);
      expect(done.data).toBe(payload);
    });

    it("rejects malformed frames and mismatched frame IDs", () => {
      const assembler = new QrFrameAssembler();
      expect(() => assembler.addFrame("SCQR1:bad")).toThrow(/frame/i);

      const f1 = splitIntoQrFrames("A".repeat(1500), 900)[0];
      const f2 = splitIntoQrFrames("B".repeat(1500), 900)[1];
      assembler.addFrame(f1);
      expect(() => assembler.addFrame(f2)).toThrow(/id|mismatch/i);
    });
  });

  describe("formatChannelSdpInvite / extractChannelSdpInvite", () => {
    it("wraps and extracts SDP invites from arbitrary chat/clipboard text", () => {
      const msg = formatChannelSdpInvite("gz.abc_123-XYZ", "Laptop Offer");
      expect(msg).toContain("Laptop Offer");
      expect(msg).toContain("SC-SDP-INVITE:gz.abc_123-XYZ");

      expect(extractChannelSdpInvite(`Hey check this!\n${msg}\nThanks!`)).toBe(
        "gz.abc_123-XYZ",
      );
      expect(extractChannelSdpInvite("no invite here")).toBeNull();
    });
  });
});
