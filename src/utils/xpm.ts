/**
 * X PixMap (XPM) → PNG data URL conversion with injected `document` and an
 * X11 color-name table. Used by the `.desktop` launcher to render legacy
 * `Icon=` assets (for example Ace of Penguins) that browsers cannot display.
 */

export const DEFAULT_X11_COLORS: Record<string, string> = {
  // Multi-word variants not in standard CSS
  navyblue: "#000080",
  royalblue: "#4169e1",
  skyblue: "#87ceeb",
  steelblue: "#4682b4",
  slategray: "#708090",
  slategrey: "#708090",
  darkslategray: "#2f4f4f",
  darkslategrey: "#2f4f4f",
  lightgray: "#d3d3d3",
  lightgrey: "#d3d3d3",
  dimgray: "#696969",
  dimgrey: "#696969",

  // Numbered X11 shades (1-4 scale)
  snow1: "#fffafa",
  snow2: "#eee9e9",
  snow3: "#cdc9c9",
  snow4: "#8b8989",
  antiquewhite1: "#ffefdb",
  antiquewhite2: "#eedfcc",
  antiquewhite3: "#cdc0b0",
  antiquewhite4: "#8b8378",
  ivory1: "#fffff0",
  ivory2: "#eeeee0",
  ivory3: "#cdcdc1",
  ivory4: "#8b8b83",
  slategray1: "#c6e2ff",
  slategray2: "#b9d3ee",
  slategray3: "#9fb6cd",
  slategray4: "#6c7b8b",
  steelblue1: "#63b8ff",
  steelblue2: "#5cacee",
  steelblue3: "#4f94cd",
  steelblue4: "#36648b",
  dodgerblue1: "#1e90ff",
  dodgerblue2: "#1c86ee",
  dodgerblue3: "#1874cd",
  dodgerblue4: "#104e8b",
  firebrick1: "#ff3030",
  firebrick2: "#ee2c2c",
  firebrick3: "#cd2626",
  firebrick4: "#8b1a1a",
};

// X11 gray scale: gray0..gray100 and grey0..grey100.
for (let i = 0; i <= 100; i++) {
  const hex = Math.round((i / 100) * 255)
    .toString(16)
    .padStart(2, "0");
  const color = `#${hex}${hex}${hex}`;
  DEFAULT_X11_COLORS[`gray${i}`] = color;
  DEFAULT_X11_COLORS[`grey${i}`] = color;
}

export interface XpmToPngOptions {
  /** Injected DOM Document (browser document or JSDOM). */
  doc?: Document;
  /** Lookup of lowercase, space-free X11 color names to CSS colors. */
  x11Colors?: Record<string, string>;
}

/**
 * Convert an XPM string into a base64-encoded PNG data URL.
 */
export function xpmToPng(
  xpmText: string,
  {
    doc = globalThis.document,
    x11Colors = DEFAULT_X11_COLORS,
  }: XpmToPngOptions = {},
): string {
  if (!doc || typeof doc.createElement !== "function") {
    throw new Error(
      "A valid 'document' object with createElement() must be provided.",
    );
  }

  const matches = [...xpmText.matchAll(/"((?:\\.|[^"\\])*)"/g)].map(
    (m) => m[1],
  );
  if (matches.length < 2) {
    throw new Error(
      "Invalid XPM format: Could not extract header and pixel data.",
    );
  }

  const [width, height, numColors, cpp] = matches[0]
    .trim()
    .split(/\s+/)
    .map(Number);

  if (
    ![width, height, numColors, cpp].every((n) => Number.isInteger(n) && n > 0)
  ) {
    throw new Error("Invalid XPM format: Malformed header.");
  }
  if (
    width > 2048 ||
    height > 2048 ||
    width * height > 1_048_576 ||
    numColors > 4096 ||
    cpp > 8
  ) {
    throw new Error("Invalid XPM format: dimensions exceed safe limits.");
  }

  const resolveColor = (rawColor: string): string => {
    const clean = rawColor.trim();
    const lower = clean.toLowerCase();

    if (lower === "none") {
      return "rgba(0,0,0,0)";
    }
    if (clean.startsWith("#")) {
      return clean;
    }

    const normalizedKey = lower.replace(/\s+/g, "");
    if (x11Colors[normalizedKey]) {
      return x11Colors[normalizedKey];
    }

    return clean;
  };

  const colorMap = new Map<string, string>();
  for (let i = 1; i <= numColors; i++) {
    const line = matches[i] ?? "";
    const key = line.slice(0, cpp);
    const rest = line.slice(cpp).trim();

    const colorMatch = rest.match(
      /(?:^|\s)[cgm]\s+([^\t]+?)(?=\s+[cgms]\s+|$)/i,
    );
    const rawColor = colorMatch ? colorMatch[1] : "None";

    colorMap.set(key, resolveColor(rawColor));
  }

  const canvas = doc.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("Unable to acquire a 2D canvas context.");
  }

  const pixelRows = matches.slice(1 + numColors, 1 + numColors + height);
  for (let y = 0; y < height; y++) {
    const row = pixelRows[y];
    if (!row) {
      continue;
    }

    for (let x = 0; x < width; x++) {
      const symbol = row.slice(x * cpp, (x + 1) * cpp);
      ctx.fillStyle = colorMap.get(symbol) || "rgba(0,0,0,0)";
      ctx.fillRect(x, y, 1, 1);
    }
  }

  return canvas.toDataURL("image/png");
}
