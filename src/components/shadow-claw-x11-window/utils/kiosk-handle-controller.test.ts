import { jest } from "@jest/globals";
import {
  attachKioskHandleController,
  computePopoverCoords,
  detectPullInwardGesture,
  snapPointToEdge,
} from "./kiosk-handle-controller.js";

function makeDomFixture(style: "notch" | "floating" = "notch") {
  const container = document.createElement("div");
  Object.defineProperty(container, "getBoundingClientRect", {
    value: () => ({
      left: 0,
      top: 0,
      right: 1000,
      bottom: 800,
      width: 1000,
      height: 800,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }),
  });

  const handleBtn = document.createElement("button");
  handleBtn.type = "button";
  Object.defineProperty(handleBtn, "getBoundingClientRect", {
    value: () => {
      const edge = handleBtn.dataset.edge ?? "top";
      if (edge === "bottom") {
        return {
          left: 472,
          top: 776,
          right: 528,
          bottom: 796,
          width: 56,
          height: 20,
          x: 472,
          y: 776,
          toJSON: () => ({}),
        };
      }
      if (edge === "left") {
        return {
          left: 4,
          top: 372,
          right: 24,
          bottom: 428,
          width: 20,
          height: 56,
          x: 4,
          y: 372,
          toJSON: () => ({}),
        };
      }
      if (edge === "right") {
        return {
          left: 976,
          top: 372,
          right: 996,
          bottom: 428,
          width: 20,
          height: 56,
          x: 976,
          y: 372,
          toJSON: () => ({}),
        };
      }
      return {
        left: 472,
        top: 4,
        right: 528,
        bottom: 24,
        width: 56,
        height: 20,
        x: 472,
        y: 4,
        toJSON: () => ({}),
      };
    },
  });

  const popoverEl = document.createElement("div");
  popoverEl.id = "test-kiosk-popover";
  Object.defineProperty(popoverEl, "getBoundingClientRect", {
    value: () => ({
      left: 0,
      top: 0,
      right: 200,
      bottom: 140,
      width: 200,
      height: 140,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }),
  });

  const btn1 = document.createElement("button");
  btn1.type = "button";
  btn1.textContent = "Keyboard";
  const btn2 = document.createElement("button");
  btn2.type = "button";
  btn2.textContent = "Full Screen";
  const btn3 = document.createElement("button");
  btn3.type = "button";
  btn3.textContent = "Open ShadowClaw";
  popoverEl.append(btn1, btn2, btn3);

  container.append(handleBtn, popoverEl);
  document.body.appendChild(container);

  return { container, handleBtn, popoverEl, btn1, btn2, btn3, style };
}

describe("kiosk-handle-controller", () => {
  afterEach(() => {
    document.body.innerHTML = "";
    sessionStorage.clear();
  });

  it("snaps points to the nearest viewport edge and clamps ratios", () => {
    expect(snapPointToEdge(500, 12, 1000, 800)).toEqual({
      edge: "top",
      ratio: 0.5,
    });
    expect(snapPointToEdge(500, 790, 1000, 800)).toEqual({
      edge: "bottom",
      ratio: 0.5,
    });
    expect(snapPointToEdge(10, 400, 1000, 800)).toEqual({
      edge: "left",
      ratio: 0.5,
    });
    expect(snapPointToEdge(990, 400, 1000, 800)).toEqual({
      edge: "right",
      ratio: 0.5,
    });
    // Clamps extreme corner ratios to [0.08, 0.92]
    expect(snapPointToEdge(2, 1, 1000, 800).ratio).toBe(0.08);
    expect(snapPointToEdge(999, 1, 1000, 800).ratio).toBe(0.92);
  });

  it("detects inward pull gestures per docked edge", () => {
    expect(detectPullInwardGesture("top", 2, 24)).toBe(true);
    expect(detectPullInwardGesture("top", 25, 20)).toBe(false); // diagonal/along
    expect(detectPullInwardGesture("bottom", 0, -22)).toBe(true);
    expect(detectPullInwardGesture("left", 22, 0)).toBe(true);
    expect(detectPullInwardGesture("right", -22, 0)).toBe(true);
    expect(detectPullInwardGesture("top", 0, 10)).toBe(false); // under threshold
  });

  it("computes viewport-clamped popover coordinates for every edge", () => {
    const containerRect = { left: 0, top: 0, width: 1000, height: 800 };
    const topPos = computePopoverCoords(
      "top",
      { left: 472, top: 4, width: 56, height: 20 },
      200,
      140,
      containerRect,
    );
    expect(topPos.top).toBe(32);
    expect(topPos.left).toBe(400);

    const bottomPos = computePopoverCoords(
      "bottom",
      { left: 472, top: 776, width: 56, height: 20 },
      200,
      140,
      containerRect,
    );
    expect(bottomPos.top).toBe(628);
    expect(bottomPos.left).toBe(400);

    const rightPos = computePopoverCoords(
      "right",
      { left: 976, top: 372, width: 20, height: 56 },
      200,
      140,
      containerRect,
    );
    expect(rightPos.left).toBe(768);
    expect(rightPos.top).toBe(330);

    // Clamps near edge
    const cornerPos = computePopoverCoords(
      "top",
      { left: 2, top: 4, width: 56, height: 20 },
      200,
      140,
      containerRect,
    );
    expect(cornerPos.left).toBe(8);
  });

  it("initializes ARIA attributes, toggles on click, supports inward pull gesture, and stays open without auto-hide", () => {
    jest.useFakeTimers();
    try {
      const { container, handleBtn, popoverEl } = makeDomFixture("notch");
      const onOpenChange = jest.fn();
      const ctrl = attachKioskHandleController({
        handleBtn,
        popoverEl,
        containerEl: container,
        style: "notch",
        onOpenChange,
      });

      expect(handleBtn.getAttribute("aria-expanded")).toBe("false");
      expect(handleBtn.getAttribute("aria-controls")).toBe(popoverEl.id);
      expect(handleBtn.getAttribute("aria-haspopup")).toBeNull();
      expect(handleBtn.dataset.edge).toBe("top");
      expect(popoverEl.dataset.open).toBe("false");
      expect(popoverEl.hasAttribute("inert")).toBe(true);

      // Click toggles open
      handleBtn.click();
      expect(ctrl.isOpen()).toBe(true);
      expect(handleBtn.getAttribute("aria-expanded")).toBe("true");
      expect(popoverEl.dataset.open).toBe("true");
      expect(popoverEl.hasAttribute("inert")).toBe(false);
      expect(onOpenChange).toHaveBeenLastCalledWith(true);

      // Does NOT auto-hide after 5 seconds
      jest.advanceTimersByTime(5000);
      expect(ctrl.isOpen()).toBe(true);

      // Click again toggles closed
      handleBtn.click();
      expect(ctrl.isOpen()).toBe(false);
      expect(handleBtn.getAttribute("aria-expanded")).toBe("false");
      expect(popoverEl.hasAttribute("inert")).toBe(true);

      // Pull-inward swipe opens on release without click double-toggling
      handleBtn.dispatchEvent(
        new MouseEvent("pointerdown", {
          clientX: 500,
          clientY: 14,
          button: 0,
        }) as any,
      );
      handleBtn.dispatchEvent(
        new MouseEvent("pointermove", { clientX: 502, clientY: 42 }) as any,
      );
      handleBtn.dispatchEvent(
        new MouseEvent("pointerup", { clientX: 502, clientY: 42 }) as any,
      );
      expect(ctrl.isOpen()).toBe(true);
      // Browser click following the gesture is suppressed
      handleBtn.click();
      expect(ctrl.isOpen()).toBe(true);

      ctrl.dispose();
    } finally {
      jest.useRealTimers();
    }
  });

  it("drags to snap to nearest edge, persists to sessionStorage, and announces move", () => {
    const { container, handleBtn, popoverEl } = makeDomFixture("floating");
    const onAnnounce = jest.fn();
    const ctrl = attachKioskHandleController({
      handleBtn,
      popoverEl,
      containerEl: container,
      style: "floating",
      storageKey: "test-handle-pos",
      onAnnounce,
    });

    expect(ctrl.getPosition().edge).toBe("right");

    // Drag from right edge (986, 400) across to left edge (14, 200)
    handleBtn.dispatchEvent(
      new MouseEvent("pointerdown", {
        clientX: 986,
        clientY: 400,
        button: 0,
      }) as any,
    );
    handleBtn.dispatchEvent(
      new MouseEvent("pointermove", { clientX: 14, clientY: 200 }) as any,
    );
    expect(handleBtn.dataset.dragging).toBe("true");
    handleBtn.dispatchEvent(
      new MouseEvent("pointerup", { clientX: 14, clientY: 200 }) as any,
    );

    expect(handleBtn.dataset.dragging).toBeUndefined();
    expect(ctrl.getPosition().edge).toBe("left");
    expect(handleBtn.dataset.edge).toBe("left");
    expect(popoverEl.dataset.edge).toBe("left");
    expect(onAnnounce).toHaveBeenCalledWith(
      "Window controls moved to left edge",
    );
    expect(
      JSON.parse(sessionStorage.getItem("test-handle-pos") || "{}").edge,
    ).toBe("left");

    // Click right after drag is suppressed so popover stays closed
    handleBtn.click();
    expect(ctrl.isOpen()).toBe(false);

    ctrl.dispose();
  });

  it("supports keyboard navigation, Escape focus restoration, and Alt+Arrow edge snapping", () => {
    const { container, handleBtn, popoverEl, btn1, btn2, btn3 } =
      makeDomFixture("notch");
    const onAnnounce = jest.fn();
    const ctrl = attachKioskHandleController({
      handleBtn,
      popoverEl,
      containerEl: container,
      style: "notch",
      onAnnounce,
    });

    handleBtn.focus();
    // Inward arrow (ArrowDown on top edge) opens and focuses first item
    handleBtn.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
    );
    expect(ctrl.isOpen()).toBe(true);
    expect(document.activeElement).toBe(btn1);

    // ArrowDown / End / ArrowUp navigate popover items
    popoverEl.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
    );
    expect(document.activeElement).toBe(btn2);

    popoverEl.dispatchEvent(
      new KeyboardEvent("keydown", { key: "End", bubbles: true }),
    );
    expect(document.activeElement).toBe(btn3);

    popoverEl.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Home", bubbles: true }),
    );
    expect(document.activeElement).toBe(btn1);

    // Escape closes and restores focus to handle
    popoverEl.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    expect(ctrl.isOpen()).toBe(false);
    expect(document.activeElement).toBe(handleBtn);

    // Alt+ArrowBottom moves handle to bottom edge
    handleBtn.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "ArrowDown",
        altKey: true,
        bubbles: true,
      }),
    );
    expect(ctrl.getPosition().edge).toBe("bottom");
    expect(onAnnounce).toHaveBeenCalledWith(
      "Window controls moved to bottom edge",
    );

    ctrl.dispose();
  });
});
