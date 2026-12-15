import {
  DEFAULT_X11_OSK_LAYOUT_ID,
  EN_X11_OSK_LAYOUT,
  collectLayoutPrintableChars,
  getX11OskLayout,
  listX11OskLayouts,
  registerX11OskLayout,
} from "./x11-osk-layouts.js";

describe("x11-osk-layouts", () => {
  it("covers all 95 printable ASCII characters (0x20..0x7E) for terminal use", () => {
    const chars = collectLayoutPrintableChars(EN_X11_OSK_LAYOUT);
    const missing: string[] = [];
    for (let code = 0x20; code <= 0x7e; code++) {
      const ch = String.fromCharCode(code);
      if (!chars.has(ch)) {
        missing.push(`${ch} (0x${code.toString(16)})`);
      }
    }
    expect(missing).toEqual([]);
  });

  it("includes regional currencies, symbols, NZ Māori macrons, and Canadian/European English accents", () => {
    const chars = collectLayoutPrintableChars(EN_X11_OSK_LAYOUT);
    const required = [
      // Regional currencies & common UK/EU/CA/AU/NZ/US symbols
      "£",
      "€",
      "¢",
      "¥",
      "$",
      "¬",
      "¦",
      "§",
      "°",
      "±",
      "×",
      "÷",
      "–",
      "—",
      "•",
      "…",
      "©",
      "®",
      "™",
      "«",
      "»",
      "‘",
      "’",
      "“",
      "”",
      "µ",
      "¶",
      "¿",
      "¡",
      "ß",
      // NZ Māori macrons (lowercase & uppercase via Shift)
      "ā",
      "Ā",
      "ē",
      "Ē",
      "ī",
      "Ī",
      "ō",
      "Ō",
      "ū",
      "Ū",
      // Canadian & European English loanwords & accents (lowercase & uppercase)
      "é",
      "É",
      "è",
      "È",
      "ê",
      "Ê",
      "ë",
      "Ë",
      "à",
      "À",
      "â",
      "Â",
      "ç",
      "Ç",
      "î",
      "Î",
      "ï",
      "Ï",
      "ô",
      "Ô",
      "ù",
      "Ù",
      "û",
      "Û",
      "ü",
      "Ü",
      "ñ",
      "Ñ",
      "œ",
      "Œ",
      "æ",
      "Æ",
    ];
    for (const ch of required) {
      expect(chars.has(ch)).toBe(true);
    }
  });

  it("enforces mobile-first row width bounds and accessible ARIA labels on every key", () => {
    for (const [layerName, layer] of Object.entries(EN_X11_OSK_LAYOUT.layers)) {
      expect(layer.announcement.length).toBeGreaterThan(0);
      for (const row of layer.rows) {
        if (!row.scrollable) {
          expect(row.keys.length).toBeLessThanOrEqual(10);
        }
        for (const key of row.keys) {
          const accessibleName =
            key.kind === "char"
              ? (key.ariaLabel ?? key.label ?? key.value)
              : key.ariaLabel;
          expect(accessibleName.trim().length).toBeGreaterThan(0);
          if (key.kind === "action" && key.action === "layer") {
            expect(Object.keys(EN_X11_OSK_LAYOUT.layers)).toContain(
              key.targetLayer,
            );
          }
          expect(layerName.length).toBeGreaterThan(0);
        }
      }
    }
  });

  it("resolves English regional locales cleanly, degrades gracefully, and supports custom layouts", () => {
    expect(getX11OskLayout().id).toBe(DEFAULT_X11_OSK_LAYOUT_ID);
    expect(getX11OskLayout("en-GB").id).toBe("en");
    expect(getX11OskLayout("en-NZ").id).toBe("en");
    expect(getX11OskLayout("en-CA").id).toBe("en");
    expect(getX11OskLayout("en-AU").id).toBe("en");
    expect(getX11OskLayout("en_US").id).toBe("en");
    // Unknown locale degrades cleanly to default English layout
    expect(getX11OskLayout("xx-ZZ").id).toBe("en");

    registerX11OskLayout({
      ...EN_X11_OSK_LAYOUT,
      id: "fr-test",
      label: "French (Test)",
      locale: "fr",
    });
    expect(getX11OskLayout("fr-test").id).toBe("fr-test");
    expect(getX11OskLayout("fr-CA").id).toBe("en");
    expect(listX11OskLayouts().some((l) => l.id === "fr-test")).toBe(true);
  });
});
