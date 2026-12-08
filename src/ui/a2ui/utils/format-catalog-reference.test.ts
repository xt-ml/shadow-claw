import { describe, expect, it } from "@jest/globals";
import { A2UI_BASIC_CATALOG_ID } from "../types.js";
import { formatCatalogReference } from "./format-catalog-reference.js";

describe("formatCatalogReference", () => {
  it("generates a canonical v1.0 Basic catalog reference from basic_catalog.json", () => {
    const ref = formatCatalogReference();
    expect(ref).toContain("A2UI Basic Catalog");
    expect(ref).toContain(A2UI_BASIC_CATALOG_ID);
    expect(ref).toContain("1.0");
    // All 18 Basic components
    for (const comp of [
      "Text",
      "Image",
      "Icon",
      "Video",
      "AudioPlayer",
      "Row",
      "Column",
      "List",
      "Card",
      "Tabs",
      "Modal",
      "Divider",
      "Button",
      "TextField",
      "CheckBox",
      "ChoicePicker",
      "Slider",
      "DateTimeInput",
    ]) {
      expect(ref).toContain(comp);
    }
    // Canonical v1.0 @path and @call syntax
    expect(ref).toContain('{"@path":"/');
    expect(ref).toContain('"@call":"formatString"');
    expect(ref).toContain('"version": "1.0"');
    expect(ref).not.toContain('"patches"');
  });
});
