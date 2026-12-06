import { jest } from "@jest/globals";
import { syncTerminalPlacement } from "./sync-terminal-placement.js";

describe("syncTerminalPlacement", () => {
  let shadowRoot: ShadowRoot;
  let terminalElement: any;

  beforeEach(() => {
    jest.clearAllMocks();
    shadowRoot = document.createElement("div").attachShadow({ mode: "open" });
    terminalElement = document.createElement("shadow-claw-terminal");
  });

  it("returns early if shadow or terminalElement is missing", () => {
    syncTerminalPlacement(null, "chat", terminalElement, true);
    syncTerminalPlacement(shadowRoot, "chat", null, true);
    expect(shadowRoot.childElementCount).toBe(0);
  });

  it("mounts terminal directly into host shadowRoot once, calls showWindow() when visible, and does not move on page change", () => {
    terminalElement.showWindow = jest.fn();
    syncTerminalPlacement(shadowRoot, "chat", terminalElement, true);

    expect(terminalElement.parentNode).toBe(shadowRoot);
    expect(terminalElement.hidden).toBe(false);
    expect(terminalElement.hasAttribute("hidden")).toBe(false);
    expect(terminalElement.showWindow).toHaveBeenCalledTimes(1);

    const appendSpy = jest.spyOn(shadowRoot, "appendChild");
    syncTerminalPlacement(shadowRoot, "files", terminalElement, true);
    expect(appendSpy).not.toHaveBeenCalled();
    expect(terminalElement.parentNode).toBe(shadowRoot);
  });

  it("hides floating window via hideWindow() when terminalVisible is false", () => {
    shadowRoot.appendChild(terminalElement);
    terminalElement.hideWindow = jest.fn();
    terminalElement.showWindow = jest.fn();

    syncTerminalPlacement(shadowRoot, "chat", terminalElement, false);

    expect(terminalElement.hidden).toBe(true);
    expect(terminalElement.getAttribute("hidden")).toBe("hidden");
    expect(terminalElement.hideWindow).toHaveBeenCalledTimes(1);
    expect(terminalElement.showWindow).not.toHaveBeenCalled();
  });

  it("falls back to ensureConnected when showWindow is not defined on a stub element", () => {
    shadowRoot.appendChild(terminalElement);
    terminalElement.ensureConnected = jest.fn();

    syncTerminalPlacement(shadowRoot, "chat", terminalElement, true);

    expect(terminalElement.ensureConnected).toHaveBeenCalledTimes(1);
  });

  it("does not call showWindow when terminal is already mounted, visible, and minimized", () => {
    shadowRoot.appendChild(terminalElement);
    terminalElement.hidden = false;
    terminalElement.isMinimized = jest.fn(() => true);
    terminalElement.isWindowOpen = jest.fn(() => true);
    terminalElement.showWindow = jest.fn();

    syncTerminalPlacement(shadowRoot, "pages", terminalElement, true);

    expect(terminalElement.hidden).toBe(false);
    expect(terminalElement.showWindow).not.toHaveBeenCalled();
  });

  it("does not call showWindow when terminal is already open, but calls showWindow when unhiding", () => {
    shadowRoot.appendChild(terminalElement);
    terminalElement.hidden = false;
    terminalElement.isMinimized = jest.fn(() => false);
    terminalElement.isWindowOpen = jest.fn(() => true);
    terminalElement.showWindow = jest.fn();

    syncTerminalPlacement(shadowRoot, "tasks", terminalElement, true);
    expect(terminalElement.showWindow).not.toHaveBeenCalled();

    // Transitioning from hidden -> visible must still call showWindow
    terminalElement.hidden = true;
    terminalElement.isWindowOpen = jest.fn(() => false);
    syncTerminalPlacement(shadowRoot, "chat", terminalElement, true);
    expect(terminalElement.hidden).toBe(false);
    expect(terminalElement.showWindow).toHaveBeenCalledTimes(1);
  });
});
