import { jest } from "@jest/globals";
import { initializeThemeAndBootState } from "./theme-init.js";

describe("theme-init initializeThemeAndBootState", () => {
  let shadowClawEl: HTMLElement;

  beforeEach(() => {
    localStorage.clear();
    document.documentElement.className = "";
    document.body.innerHTML = "";

    shadowClawEl = document.createElement("shadow-claw");
    document.body.appendChild(shadowClawEl);
  });

  afterEach(() => {
    document.body.innerHTML = "";
    localStorage.clear();
  });

  it("sets data-prerender-no-seed and pending attributes when override-prerender-skeleton is enabled in localStorage", () => {
    localStorage.setItem("shadow-claw-override-prerender-skeleton", "true");

    initializeThemeAndBootState();

    expect(shadowClawEl.getAttribute("data-prerender-no-seed")).toBe("true");
    expect(shadowClawEl.getAttribute("data-js-boot-pending")).toBe("true");
    expect(shadowClawEl.getAttribute("data-hydration-pending")).toBe("true");
  });

  it("uses the site-config meta default when localStorage has no value", () => {
    const meta = document.createElement("meta");
    meta.setAttribute("name", "shadow-claw-override-prerender-skeleton");
    meta.setAttribute("content", "true");
    document.head.appendChild(meta);

    try {
      initializeThemeAndBootState();

      expect(shadowClawEl.getAttribute("data-js-boot-pending")).toBe("true");
    } finally {
      meta.remove();
    }
  });

  it("localStorage false beats a site-config meta default of true", () => {
    const meta = document.createElement("meta");
    meta.setAttribute("name", "shadow-claw-override-prerender-skeleton");
    meta.setAttribute("content", "true");
    document.head.appendChild(meta);
    localStorage.setItem("shadow-claw-override-prerender-skeleton", "false");

    try {
      initializeThemeAndBootState();

      expect(shadowClawEl.hasAttribute("data-js-boot-pending")).toBe(false);
    } finally {
      meta.remove();
    }
  });

  it("does not set data-prerender-no-seed if override is false and element lacks no-seed attribute", () => {
    localStorage.setItem("shadow-claw-override-prerender-skeleton", "false");

    initializeThemeAndBootState();

    expect(shadowClawEl.hasAttribute("data-prerender-no-seed")).toBe(false);
    expect(shadowClawEl.hasAttribute("data-js-boot-pending")).toBe(false);
    expect(shadowClawEl.hasAttribute("data-hydration-pending")).toBe(false);
  });

  it("does NOT set pending attributes if element has data-prerender-no-seed='true' but override is disabled", () => {
    // The prerender script always bakes data-prerender-no-seed="true" into the
    // HTML, but if the user has the override setting disabled the skeleton
    // should not appear. Pending attributes must not be set in this case.
    shadowClawEl.setAttribute("data-prerender-no-seed", "true");
    // __PRERENDER_MAIN_MEMORY__ is false in jest-setup; no localStorage override
    initializeThemeAndBootState();

    // data-prerender-no-seed was already on the element — should stay
    expect(shadowClawEl.getAttribute("data-prerender-no-seed")).toBe("true");
    // but the skeleton-driving pending attrs must NOT be set
    expect(shadowClawEl.hasAttribute("data-js-boot-pending")).toBe(false);
    expect(shadowClawEl.hasAttribute("data-hydration-pending")).toBe(false);
  });

  it("sets pending attributes if element has data-prerender-no-seed='true' AND override is enabled", () => {
    shadowClawEl.setAttribute("data-prerender-no-seed", "true");
    localStorage.setItem("shadow-claw-override-prerender-skeleton", "true");

    initializeThemeAndBootState();

    expect(shadowClawEl.getAttribute("data-prerender-no-seed")).toBe("true");
    expect(shadowClawEl.getAttribute("data-js-boot-pending")).toBe("true");
    expect(shadowClawEl.getAttribute("data-hydration-pending")).toBe("true");
  });

  it("adds sc-prerender-override class to <html> when override setting is enabled", () => {
    localStorage.setItem("shadow-claw-override-prerender-skeleton", "true");

    initializeThemeAndBootState();

    expect(
      document.documentElement.classList.contains("sc-prerender-override"),
    ).toBe(true);
  });

  it("does not add sc-prerender-override class to <html> when override setting is disabled", () => {
    localStorage.setItem("shadow-claw-override-prerender-skeleton", "false");

    initializeThemeAndBootState();

    expect(
      document.documentElement.classList.contains("sc-prerender-override"),
    ).toBe(false);
  });

  it("handles GitHub Pages 404 redirect and updates history", async () => {
    const { handleGithubPages404Redirects } = await import("./theme-init.js");
    const replaceSpy = jest
      .spyOn(history, "replaceState")
      .mockImplementation(() => {});

    sessionStorage.setItem(
      "shadow-claw-github-pages-404-redirect",
      "/different/path",
    );

    try {
      handleGithubPages404Redirects();
      expect(
        sessionStorage.getItem("shadow-claw-github-pages-404-redirect"),
      ).toBeNull();
      expect(replaceSpy).toHaveBeenCalledWith(null, "", "/different/path");
    } finally {
      replaceSpy.mockRestore();
    }
  });

  it("resolves stored theme and prefers-color-scheme dark/light", () => {
    localStorage.setItem("shadow-claw-theme", "dark");
    initializeThemeAndBootState();
    expect(document.documentElement.classList.contains("dark-mode")).toBe(true);

    localStorage.setItem("shadow-claw-theme", "light");
    initializeThemeAndBootState();
    expect(document.documentElement.classList.contains("light-mode")).toBe(
      true,
    );
  });

  it("switches font link media to all on window load event", () => {
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.media = "print";
    link.href =
      "https://fonts.googleapis.com/css2?family=Material+Symbols+Outlined";
    document.head.appendChild(link);

    try {
      const loadEvent = new Event("load");
      Object.defineProperty(loadEvent, "target", { value: link });
      window.dispatchEvent(loadEvent);
      expect(link.media).toBe("all");
    } finally {
      link.remove();
    }
  });

  it("uses MutationObserver when shadow-claw element appears dynamically", async () => {
    document.body.innerHTML = "";
    localStorage.setItem("shadow-claw-override-prerender-skeleton", "true");

    initializeThemeAndBootState();

    const dynamicHost = document.createElement("shadow-claw");
    document.body.appendChild(dynamicHost);

    // Allow MutationObserver callback to run
    await new Promise((r) => setTimeout(r, 20));

    expect(dynamicHost.getAttribute("data-js-boot-pending")).toBe("true");
  });

  it("adds sc-kiosk-mode class and data-kiosk attribute when shadow-claw-kiosk-mode meta is true", () => {
    const meta = document.createElement("meta");
    meta.name = "shadow-claw-kiosk-mode";
    meta.content = "true";
    document.head.appendChild(meta);

    try {
      initializeThemeAndBootState();
      expect(document.documentElement.classList.contains("sc-kiosk-mode")).toBe(
        true,
      );
      expect(shadowClawEl.getAttribute("data-kiosk")).toBe("true");
    } finally {
      meta.remove();
      document.documentElement.classList.remove("sc-kiosk-mode");
      shadowClawEl.removeAttribute("data-kiosk");
    }
  });

  it("does not enable sc-kiosk-mode when ?kiosk=0 is present in URL", () => {
    const meta = document.createElement("meta");
    meta.name = "shadow-claw-kiosk-mode";
    meta.content = "true";
    document.head.appendChild(meta);
    const origUrl = window.location.href;
    history.replaceState(null, "", "?kiosk=0");

    try {
      initializeThemeAndBootState();
      expect(document.documentElement.classList.contains("sc-kiosk-mode")).toBe(
        false,
      );
      expect(shadowClawEl.hasAttribute("data-kiosk")).toBe(false);
    } finally {
      history.replaceState(null, "", origUrl);
      meta.remove();
    }
  });
});
