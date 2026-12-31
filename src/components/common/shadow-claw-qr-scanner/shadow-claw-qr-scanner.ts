/**
 * ShadowClaw — Mobile-First Accessible QR Code Scanner Component
 *
 * - Uses native `BarcodeDetector` when available
 * - Supports a pluggable lazy `fallbackDecoder` callback
 * - Always exposes image-upload and manual-paste fallbacks
 * - Reassembles multi-frame `SCQR1:` animated QR codes via `QrFrameAssembler`
 * - Emits `shadow-claw-qr-scan` (`{ rawValue }`) and `shadow-claw-qr-close`
 */

import { QrFrameAssembler } from "../../../subsystems/channels/serverless-sdp.js";
import ShadowClawElement, { defineElement } from "../../shadow-claw-element.js";
import qrScannerStyles from "./shadow-claw-qr-scanner.css" with { type: "css" };
import qrScannerTemplate from "./shadow-claw-qr-scanner.html" with { type: "html" };

export type QrFallbackDecoder = (
  source: HTMLVideoElement | Blob,
) => Promise<string | null>;

interface BarcodeDetectorLike {
  detect(source: ImageBitmapSource): Promise<Array<{ rawValue?: string }>>;
}

export class ShadowClawQrScanner extends ShadowClawElement {
  static styles = qrScannerStyles;
  static template = qrScannerTemplate;

  fallbackDecoder: QrFallbackDecoder | null = null;

  private _assembler = new QrFrameAssembler();
  private _stream: MediaStream | null = null;
  private _scanRaf: number | null = null;
  private _scanning = false;
  private _keyHandler = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      this.close();
    }
  };

  connectedCallback(): void {
    const root = this.shadowRoot;
    if (!root) {
      return;
    }

    this.addEventListener("keydown", this._keyHandler);

    root
      .querySelector('[data-action="close"]')
      ?.addEventListener("click", () => this.close());

    root
      .querySelector('[data-action="start-camera"]')
      ?.addEventListener("click", () => void this.startCamera());

    root
      .querySelector('[data-action="submit-manual"]')
      ?.addEventListener("click", () => this.submitManualInput());

    root
      .querySelector('[data-input="image-file"]')
      ?.addEventListener("change", (ev) => {
        const input = ev.currentTarget as HTMLInputElement;
        const file = input.files?.[0];
        if (file) {
          void this.decodeImageFile(file);
        }
      });
  }

  disconnectedCallback(): void {
    this.removeEventListener("keydown", this._keyHandler);
    this.stopCamera();
    super.disconnectedCallback();
  }

  setStatus(message: string): void {
    const statusEl = this.shadowRoot?.querySelector('[data-info="status"]');
    if (statusEl) {
      statusEl.textContent = message;
    }
  }

  resetFrames(): void {
    this._assembler.reset();
    this.setStatus("Ready to scan or paste an invite link.");
  }

  handleDecodedFrame(rawValue: string): void {
    try {
      const result = this._assembler.addFrame(rawValue);
      if (!result.complete) {
        this.setStatus(
          `Scanned frame ${result.received} of ${result.total}...`,
        );
        return;
      }

      const finalValue = result.data ?? rawValue.trim();
      this._assembler.reset();
      this.setStatus("QR code scanned.");
      this.stopCamera();
      this.dispatchEvent(
        new CustomEvent("shadow-claw-qr-scan", {
          detail: { rawValue: finalValue },
          bubbles: true,
          composed: true,
        }),
      );
    } catch (err) {
      this.setStatus(
        err instanceof Error ? err.message : "Could not parse QR frame.",
      );
    }
  }

  submitManualInput(): void {
    const textarea = this.shadowRoot?.querySelector(
      '[data-input="manual-qr"]',
    ) as HTMLTextAreaElement | null;
    const raw = (textarea?.value || "").trim();
    if (!raw) {
      this.setStatus("Paste an invite URL or QR frame first.");
      return;
    }
    this.handleDecodedFrame(raw);
    if (textarea) {
      textarea.value = "";
    }
  }

  private _createBarcodeDetector(): BarcodeDetectorLike | null {
    const Ctor = (
      globalThis as {
        BarcodeDetector?: new (opts: {
          formats: string[];
        }) => BarcodeDetectorLike;
      }
    ).BarcodeDetector;
    if (typeof Ctor !== "function") {
      return null;
    }
    try {
      return new Ctor({ formats: ["qr_code"] });
    } catch {
      return null;
    }
  }

  async decodeImageFile(file: File): Promise<void> {
    const detector = this._createBarcodeDetector();
    if (detector && typeof createImageBitmap === "function") {
      try {
        const bitmap = await createImageBitmap(file);
        const results = await detector.detect(bitmap);
        bitmap.close?.();
        const hit = results.find((r) => Boolean(r.rawValue))?.rawValue;
        if (hit) {
          this.handleDecodedFrame(hit);
          return;
        }
      } catch {
        // fall through to fallbackDecoder
      }
    }

    if (this.fallbackDecoder) {
      try {
        const decoded = await this.fallbackDecoder(file);
        if (decoded) {
          this.handleDecodedFrame(decoded);
          return;
        }
      } catch (err) {
        this.setStatus(
          `Image decode failed: ${err instanceof Error ? err.message : String(err)}`,
        );
        return;
      }
    }

    this.setStatus(
      "Could not detect a QR code in this image. Try pasting the invite text below.",
    );
  }

  async startCamera(): Promise<boolean> {
    if (!navigator.mediaDevices?.getUserMedia) {
      this.setStatus(
        "Camera access is unavailable. Upload an image or paste the invite below.",
      );
      return false;
    }

    try {
      this._stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "environment" },
        audio: false,
      });
      const video = this.shadowRoot?.querySelector(
        '[data-info="video"]',
      ) as HTMLVideoElement | null;
      if (video) {
        video.srcObject = this._stream;
        await video.play?.();
      }
      this._scanning = true;
      this.setStatus("Scanning for QR code...");
      this._scheduleScanLoop();
      return true;
    } catch {
      this.setStatus(
        "Camera permission denied or unavailable. Use image upload or manual paste.",
      );
      return false;
    }
  }

  stopCamera(): void {
    this._scanning = false;
    if (this._scanRaf !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(this._scanRaf);
      this._scanRaf = null;
    }
    if (this._stream) {
      for (const track of this._stream.getTracks?.() ?? []) {
        try {
          track.stop();
        } catch {
          // ignore
        }
      }
      this._stream = null;
    }
  }

  close(): void {
    this.stopCamera();
    this.dispatchEvent(
      new CustomEvent("shadow-claw-qr-close", {
        bubbles: true,
        composed: true,
      }),
    );
  }

  private _scheduleScanLoop(): void {
    if (!this._scanning || typeof requestAnimationFrame !== "function") {
      return;
    }
    const detector = this._createBarcodeDetector();
    const tick = async () => {
      if (!this._scanning) {
        return;
      }
      const video = this.shadowRoot?.querySelector(
        '[data-info="video"]',
      ) as HTMLVideoElement | null;
      if (video && video.readyState >= 2) {
        try {
          let hit: string | null = null;
          if (detector) {
            const results = await detector.detect(video);
            hit = results.find((r) => Boolean(r.rawValue))?.rawValue ?? null;
          } else if (this.fallbackDecoder) {
            hit = await this.fallbackDecoder(video);
          }
          if (hit) {
            this.handleDecodedFrame(hit);
          }
        } catch {
          // keep scanning on transient frame errors
        }
      }
      if (this._scanning) {
        this._scanRaf = requestAnimationFrame(() => {
          void tick();
        });
      }
    };
    this._scanRaf = requestAnimationFrame(() => {
      void tick();
    });
  }
}

defineElement("shadow-claw-qr-scanner", ShadowClawQrScanner);
