import { jest } from "@jest/globals";

import {
  navigateTopLevelPreviewLink,
  tryDispatchKioskEnterRequest,
} from "./navigate-preview-link.js";

describe("navigateTopLevelPreviewLink", () => {
  it("performs a full navigation for target=_top", () => {
    const location = { assign: jest.fn() };

    expect(
      navigateTopLevelPreviewLink(
        "_TOP",
        "https://example.com/xcalc/",
        location,
      ),
    ).toBe(true);
    expect(location.assign).toHaveBeenCalledWith("https://example.com/xcalc/");
  });

  it("leaves ordinary preview links to client-side navigation", () => {
    const location = { assign: jest.fn() };

    expect(
      navigateTopLevelPreviewLink(
        "_blank",
        "https://example.com/xcalc/",
        location,
      ),
    ).toBe(false);
    expect(location.assign).not.toHaveBeenCalled();
  });
});

describe("tryDispatchKioskEnterRequest", () => {
  it("dispatches shadow-claw-kiosk-enter-request for matching local kiosk links and ignores others", () => {
    const target = new EventTarget();
    const onEnter = jest.fn((ev: Event) => ev.preventDefault());
    target.addEventListener("shadow-claw-kiosk-enter-request", onEnter);

    const kioskCfg = { enabled: true, mode: "kiosk" };
    const origin = window.location.origin;

    expect(
      tryDispatchKioskEnterRequest(
        target,
        new URL(`${origin}/?kiosk=1`),
        false,
        kioskCfg,
      ),
    ).toBe(true);
    expect(
      tryDispatchKioskEnterRequest(
        target,
        new URL(`${origin}/files/br:main/?kiosk=1`),
        true,
        kioskCfg,
      ),
    ).toBe(true);
    expect(onEnter).toHaveBeenCalledTimes(2);

    // Rejects non-kiosk, external origin, wrong path when queryOnly=false, or ?kiosk=0
    expect(
      tryDispatchKioskEnterRequest(
        target,
        new URL(`${origin}/?kiosk=1`),
        false,
        { enabled: true, mode: "standard" },
      ),
    ).toBe(false);
    expect(
      tryDispatchKioskEnterRequest(
        target,
        new URL("https://example.com/?kiosk=1"),
        true,
        kioskCfg,
      ),
    ).toBe(false);
    expect(
      tryDispatchKioskEnterRequest(
        target,
        new URL(`${origin}/other/?kiosk=1`),
        false,
        kioskCfg,
      ),
    ).toBe(false);
    expect(
      tryDispatchKioskEnterRequest(
        target,
        new URL(`${origin}/?kiosk=0`),
        true,
        kioskCfg,
      ),
    ).toBe(false);
    expect(onEnter).toHaveBeenCalledTimes(2);
  });
});
