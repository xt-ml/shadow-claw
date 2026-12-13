import { jest } from "@jest/globals";

import { navigateTopLevelPreviewLink } from "./navigate-preview-link.js";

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
