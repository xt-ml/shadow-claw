import type { Meta, StoryObj } from "@storybook/web-components";
import { ShadowClawQrScanner } from "./shadow-claw-qr-scanner.js";

const meta: Meta = {
  title: "Components/QrScanner",
  component: "shadow-claw-qr-scanner",
  tags: ["autodocs"],
  render: () => {
    const container = document.createElement("div");
    container.style.maxWidth = "26rem";
    const el = document.createElement(
      "shadow-claw-qr-scanner",
    ) as ShadowClawQrScanner;
    if (
      typeof customElements !== "undefined" &&
      typeof customElements.upgrade === "function"
    ) {
      customElements.upgrade(el);
    }
    const log = document.createElement("pre");
    log.style.fontSize = "0.75rem";
    log.textContent = "Waiting for scan...";
    el.addEventListener("shadow-claw-qr-scan", (e: Event) => {
      log.textContent = `Scanned: ${(e as CustomEvent).detail.rawValue}`;
    });
    el.addEventListener("shadow-claw-qr-close", () => {
      log.textContent = "Scanner closed.";
    });
    container.appendChild(el);
    container.appendChild(log);
    return container;
  },
};

export default meta;
type Story = StoryObj;

export const Default: Story = {};
