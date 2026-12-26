import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

it("preserves HTML structure and quoted asset URLs without warnings for production build post-processing", () => {
  const configUrl = new URL(
    "../../../configs/rolldown/rolldown.config.mjs",
    import.meta.url,
  );
  const script = `
    import assert from "node:assert/strict";
    const warnings = [];
    const originalWarn = console.warn;
    console.warn = (...args) => warnings.push(args.join(" "));
    try {
      const { default: configs } = await import(${JSON.stringify(configUrl.href)});
      const frontend = configs.find((config) => config.input === "src/core/index.ts");
      const copy = frontend.plugins.find((plugin) => plugin.name === "copy");
      const html = '<!doctype html><html lang="en"><head><base href="/"><script src="theme-init.js"></script><link rel="stylesheet" href="index.css"></head><body><main>Hello<svg viewBox="0 0 24 24"><path d="M0 0h24v24H0z"/></svg><template><svg viewBox="0 0 24 24"></svg></template></main></body></html>';
      for (const source of ["index.html", "404.html", "src/**/*.html"]) {
        const target = copy.targets.find((entry) =>
          Array.isArray(entry.src) ? entry.src.includes(source) : entry.src === source,
        );
        assert.ok(target, \`Missing HTML transform: \${source}\`);
        const result = await target.transform(Buffer.from(html));
        assert.match(result, /^<!doctype html>/i);
        assert.match(result, /<head>/i);
        assert.match(result, /<\\/head>/i);
        assert.match(result, /<base href="\\/"/i);
        assert.match(result, /src="theme-init\\.js"/i);
        assert.match(result, /href="index\\.css"/i);
      }
      assert.deepEqual(warnings, []);
    } finally {
      console.warn = originalWarn;
    }
  `;

  const result = spawnSync(
    process.execPath,
    ["--input-type=module", "-e", script],
    {
      cwd: fileURLToPath(new URL("../../../", import.meta.url)),
      env: { ...process.env, NODE_ENV: "production" },
      encoding: "utf8",
    },
  );
  expect(result.error).toBeUndefined();
  expect(result.status).toBe(0);
  expect(result.stderr).toBe("");
});
