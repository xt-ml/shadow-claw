import { jest } from "@jest/globals";
import { splitIntoQrFrames } from "../../../subsystems/channels/serverless-sdp.js";
import { ShadowClawQrScanner } from "./shadow-claw-qr-scanner.js";

describe("shadow-claw-qr-scanner", () => {
  afterEach(() => {
    document.body.innerHTML = "";
    jest.restoreAllMocks();
  });

  it("submits manual paste payloads and emits shadow-claw-qr-scan", async () => {
    const el = new ShadowClawQrScanner();
    document.body.appendChild(el);

    const onScan = jest.fn();
    el.addEventListener("shadow-claw-qr-scan", onScan);

    const textarea = el.shadowRoot?.querySelector(
      '[data-input="manual-qr"]',
    ) as HTMLTextAreaElement;
    const submitBtn = el.shadowRoot?.querySelector(
      '[data-action="submit-manual"]',
    ) as HTMLButtonElement;

    expect(textarea).toBeTruthy();
    expect(submitBtn).toBeTruthy();

    textarea.value = "https://xt-ml.github.io/shadow-claw/?peer=abc";
    submitBtn.click();

    expect(onScan).toHaveBeenCalledTimes(1);
    expect((onScan.mock.calls[0][0] as CustomEvent).detail).toEqual({
      rawValue: "https://xt-ml.github.io/shadow-claw/?peer=abc",
    });
  });

  it("reassembles multi-frame SCQR1 animated QR scans and announces ARIA status", () => {
    const el = new ShadowClawQrScanner();
    document.body.appendChild(el);

    const onScan = jest.fn();
    el.addEventListener("shadow-claw-qr-scan", onScan);

    const payload = "Z".repeat(2000);
    const frames = splitIntoQrFrames(payload, 900);
    expect(frames.length).toBeGreaterThan(1);

    el.handleDecodedFrame(frames[0]);
    const statusEl = el.shadowRoot?.querySelector('[role="status"]');
    expect(statusEl?.textContent).toMatch(/1 of/i);
    expect(onScan).not.toHaveBeenCalled();

    for (let i = 1; i < frames.length; i++) {
      el.handleDecodedFrame(frames[i]);
    }
    expect(onScan).toHaveBeenCalledTimes(1);
    expect((onScan.mock.calls[0][0] as CustomEvent).detail.rawValue).toBe(
      payload,
    );
  });

  it("emits shadow-claw-qr-close and stops active camera tracks on Escape or close", async () => {
    const el = new ShadowClawQrScanner();
    document.body.appendChild(el);

    const stopTrack = jest.fn();
    (el as any)._stream = { getTracks: () => [{ stop: stopTrack }] };

    const onClose = jest.fn();
    el.addEventListener("shadow-claw-qr-close", onClose);

    el.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(stopTrack).toHaveBeenCalledTimes(1);
  });

  it("uses fallbackDecoder when decoding an uploaded image without BarcodeDetector", async () => {
    const el = new ShadowClawQrScanner();
    const decoder = jest.fn(async () => "gz.from-image");
    el.fallbackDecoder = decoder;
    document.body.appendChild(el);

    const onScan = jest.fn();
    el.addEventListener("shadow-claw-qr-scan", onScan);

    const file = new File(["fake-png"], "qr.png", { type: "image/png" });
    await el.decodeImageFile(file);

    expect(decoder).toHaveBeenCalledWith(file);
    expect((onScan.mock.calls[0][0] as CustomEvent).detail.rawValue).toBe(
      "gz.from-image",
    );
  });
});
