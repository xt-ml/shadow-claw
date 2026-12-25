import { describe, expect, it, jest } from "@jest/globals";
import { focusPageScrollContainer } from "./focus-page-scroll-container.js";

describe("focusPageScrollContainer", () => {
  it("focuses the enclosing .page ancestor with tabindex=-1 and preventScroll", () => {
    const page = document.createElement("div");
    page.className = "page active";
    const host = document.createElement("div");
    page.appendChild(host);
    document.body.appendChild(page);

    const focusSpy = jest.spyOn(page, "focus");
    const target = focusPageScrollContainer(host, null);

    expect(target).toBe(page);
    expect(page.getAttribute("tabindex")).toBe("-1");
    expect(focusSpy).toHaveBeenCalledWith({ preventScroll: true });

    page.remove();
  });

  it("focuses the nearest scrollable ancestor when no .page ancestor exists", () => {
    const scroller = document.createElement("section");
    scroller.style.overflowY = "auto";
    const wrapper = document.createElement("div");
    const host = document.createElement("div");
    wrapper.appendChild(host);
    scroller.appendChild(wrapper);
    document.body.appendChild(scroller);

    const focusSpy = jest.spyOn(scroller, "focus");
    const target = focusPageScrollContainer(host, null);

    expect(target).toBe(scroller);
    expect(scroller.getAttribute("tabindex")).toBe("-1");
    expect(focusSpy).toHaveBeenCalledWith({ preventScroll: true });

    scroller.remove();
  });

  it("falls back to .pages__viewer-scroll inside shadowRoot, then host", () => {
    const host = document.createElement("div");
    const shadow = host.attachShadow({ mode: "open" });
    const viewerScroll = document.createElement("div");
    viewerScroll.className = "pages__viewer-scroll";
    shadow.appendChild(viewerScroll);
    document.body.appendChild(host);

    const viewerFocusSpy = jest.spyOn(viewerScroll, "focus");
    expect(focusPageScrollContainer(host, shadow)).toBe(viewerScroll);
    expect(viewerScroll.getAttribute("tabindex")).toBe("-1");
    expect(viewerFocusSpy).toHaveBeenCalledWith({ preventScroll: true });

    host.remove();

    const bareHost = document.createElement("div");
    document.body.appendChild(bareHost);
    const bareFocusSpy = jest.spyOn(bareHost, "focus");
    expect(focusPageScrollContainer(bareHost, null)).toBe(bareHost);
    expect(bareHost.getAttribute("tabindex")).toBe("-1");
    expect(bareFocusSpy).toHaveBeenCalledWith({ preventScroll: true });

    bareHost.remove();
  });

  it("preserves an existing tabindex attribute on the target container", () => {
    const page = document.createElement("div");
    page.className = "page active";
    page.setAttribute("tabindex", "0");
    const host = document.createElement("div");
    page.appendChild(host);
    document.body.appendChild(page);

    focusPageScrollContainer(host, null);

    expect(page.getAttribute("tabindex")).toBe("0");

    page.remove();
  });
});
