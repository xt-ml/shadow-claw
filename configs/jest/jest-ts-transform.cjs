const crypto = require("node:crypto");
const fs = require("node:fs");
const { transformSync, version: esbuildVersion } = require("esbuild");

const THIS_FILE = fs.readFileSync(__filename, "utf8");

module.exports = {
  getCacheKey(sourceText, sourcePath, options) {
    return crypto
      .createHash("sha256")
      .update(THIS_FILE)
      .update("\0")
      .update(esbuildVersion ?? "")
      .update("\0")
      .update(sourceText)
      .update("\0")
      .update(sourcePath)
      .update("\0")
      .update(options?.configString ?? "")
      .update("\0")
      .update(options?.instrument ? "instrument" : "")
      .digest("hex");
  },

  process(src, filename) {
    const cleanedSrc = src.replace(
      /\bwith\s*\{\s*type:\s*["'](?:css|html)["']\s*\}/g,
      "",
    );
    const result = transformSync(cleanedSrc, {
      loader: "ts",
      format: "esm",
      target: "esnext",
      sourcemap: "inline",
      sourcefile: filename,
    });

    return { code: result.code, map: result.map };
  },
};
