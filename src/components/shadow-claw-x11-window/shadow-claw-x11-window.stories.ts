import type { Meta, StoryObj } from "@storybook/web-components";
import { ShadowClawX11Window } from "./shadow-claw-x11-window.js";
import type { XServerLike } from "./utils/rootless-x11-presenter.js";

function drawMockEyes(
  data: Uint32Array,
  width: number,
  height: number,
  lookX: number,
  lookY: number,
) {
  data.fill(0x181a20);
  const drawEye = (cx: number, cy: number, rx: number, ry: number) => {
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const dx = (x - cx) / rx;
        const dy = (y - cy) / ry;
        const d = dx * dx + dy * dy;
        if (d <= 1.0) {
          data[y * width + x] = d >= 0.78 ? 0x000000 : 0xffffff;
        }
      }
    }
    const angle = Math.atan2(lookY - cy, lookX - cx);
    const px = cx + Math.cos(angle) * (rx * 0.42);
    const py = cy + Math.sin(angle) * (ry * 0.42);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const dx = (x - px) / 8;
        const dy = (y - py) / 11;
        if (dx * dx + dy * dy <= 1.0) {
          data[y * width + x] = 0x111111;
        }
      }
    }
  };
  drawEye(width * 0.3, height * 0.5, 32, 42);
  drawEye(width * 0.7, height * 0.5, 32, 42);
}

const meta: Meta = {
  title: "Components/X11 Window",
  component: "shadow-claw-x11-window",
  tags: ["autodocs"],
  render: () => {
    const wrapper = document.createElement("div");
    wrapper.style.minHeight = "260px";
    wrapper.style.fontFamily = "var(--shadow-claw-font-sans)";

    const el = document.createElement(
      "shadow-claw-x11-window",
    ) as ShadowClawX11Window;
    if (
      typeof customElements !== "undefined" &&
      typeof customElements.upgrade === "function"
    ) {
      customElements.upgrade(el);
    }

    const listeners = new Map<string, Set<(...args: any[]) => void>>();
    const width = 200;
    const height = 120;
    const data = new Uint32Array(width * height);
    drawMockEyes(data, width, height, 150, 75);

    const fakeWin = {
      id: 2097162,
      x: 0,
      y: 0,
      width,
      height,
      mapped: true,
      raster: { width, height, data },
      children: [],
      properties: new Map([
        [39, { type: 31, format: 8, data: new TextEncoder().encode("xeyes") }],
      ]),
      owner: {
        destroy: () => {
          fakeWin.mapped = false;
          for (const fn of listeners.get("damage") ?? []) {
            fn({ x: 0, y: 0, width, height });
          }
        },
      },
    };

    const fakeServer: XServerLike = {
      width: 1280,
      height: 800,
      root: {
        id: 1,
        x: 0,
        y: 0,
        width: 1280,
        height: 800,
        mapped: true,
        children: [fakeWin],
      },
      atomsByName: new Map([["WM_NAME", 39]]),
      atomsById: new Map([[39, "WM_NAME"]]),
      on(event, fn) {
        let set = listeners.get(event);
        if (!set) {
          set = new Set();
          listeners.set(event, set);
        }
        set.add(fn);
      },
      off(event, fn) {
        listeners.get(event)?.delete(fn);
      },
      injectPointerMove(x, y) {
        drawMockEyes(data, width, height, x, y);
        for (const fn of listeners.get("damage") ?? []) {
          fn({ x: 0, y: 0, width, height });
        }
      },
      injectButton() {},
      injectKey() {},
    };

    wrapper.appendChild(el);
    queueMicrotask(() => el.attachServer(fakeServer));
    return wrapper;
  },
};

export default meta;
type Story = StoryObj;

export const XEyesPreview: Story = {};
