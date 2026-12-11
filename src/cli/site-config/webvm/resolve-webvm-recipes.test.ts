import { describe, it, expect, beforeEach, afterEach } from "@jest/globals";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { resolveSiteConfigWebVMRecipes } from "./resolve-webvm-recipes.js";

describe("resolveSiteConfigWebVMRecipes", () => {
  let tempRoot: string;
  let contentRoot: string;
  let distPublicDir: string;

  beforeEach(async () => {
    tempRoot = await mkdir(
      path.join(os.tmpdir(), `sc-recipes-test-${Date.now()}-${Math.random()}`),
      { recursive: true },
    ).then(async () => {
      const p = await import("node:fs/promises").then((m) =>
        m.mkdtemp(path.join(os.tmpdir(), "sc-recipes-")),
      );
      return p;
    });
    contentRoot = path.join(tempRoot, "site");
    distPublicDir = path.join(tempRoot, "dist/public");
    await mkdir(path.join(contentRoot, ".well-known/recipes/files"), {
      recursive: true,
    });
    await mkdir(distPublicDir, { recursive: true });
  });

  afterEach(async () => {
    await rm(tempRoot, { recursive: true, force: true });
  });

  it("resolves local recipe JSON and copies referenced files into dist/public/webvm-recipes with sha256", async () => {
    await writeFile(
      path.join(contentRoot, ".well-known/recipes/files/launch.sh"),
      "#!/bin/sh\nexec xeyes\n",
      "utf8",
    );
    await writeFile(
      path.join(contentRoot, ".well-known/recipes/xeyes.recipe.json"),
      JSON.stringify({
        schemaVersion: "1.0",
        id: "xeyes-demo",
        name: "Xeyes",
        packages: { apk: ["xeyes"] },
        files: [
          {
            src: "./files/launch.sh",
            dest: "/usr/local/bin/kiosk-launch",
            mode: "755",
          },
        ],
        entrypoint: ["kiosk-launch"],
      }),
      "utf8",
    );

    const config = {
      webvm: {
        enabled: true,
        mode: "kiosk",
        recipes: ["./.well-known/recipes/xeyes.recipe.json"],
      },
    };

    const resolved = (await resolveSiteConfigWebVMRecipes(config, {
      contentRoot,
      distPublicDir,
    })) as any;

    expect(Array.isArray(resolved.webvm.recipes)).toBe(true);
    const recipe = resolved.webvm.recipes[0];
    expect(recipe.id).toBe("xeyes-demo");
    expect(recipe.files[0].src).toBe("webvm-recipes/xeyes-demo/launch.sh");
    expect(recipe.files[0].sha256).toMatch(/^[a-f0-9]{64}$/);

    const copied = await readFile(
      path.join(distPublicDir, "webvm-recipes/xeyes-demo/launch.sh"),
      "utf8",
    );
    expect(copied).toBe("#!/bin/sh\nexec xeyes\n");
  });

  it("inlines recipe file bytes as contentBase64 when singleFile is true", async () => {
    await writeFile(
      path.join(contentRoot, ".well-known/recipes/files/setup.sh"),
      "echo hi\n",
      "utf8",
    );
    const config = {
      webvm: {
        enabled: true,
        mode: "kiosk",
        recipes: [
          {
            id: "inline-demo",
            name: "Inline Demo",
            files: [
              {
                src: ".well-known/recipes/files/setup.sh",
                dest: "/home/user/setup.sh",
              },
            ],
            entrypoint: ["sh", "/home/user/setup.sh"],
          },
        ],
      },
    };

    const resolved = (await resolveSiteConfigWebVMRecipes(config, {
      contentRoot,
      distPublicDir,
      singleFile: true,
    })) as any;

    const file = resolved.webvm.recipes[0].files[0];
    expect(file.contentBase64).toBe(
      Buffer.from("echo hi\n", "utf8").toString("base64"),
    );
    expect(file.sha256).toMatch(/^[a-f0-9]{64}$/);
  });

  it("rejects path traversal escaping contentRoot", async () => {
    const config = {
      webvm: {
        enabled: true,
        mode: "kiosk",
        recipes: ["../../secret.json"],
      },
    };

    await expect(
      resolveSiteConfigWebVMRecipes(config, {
        contentRoot,
        distPublicDir,
      }),
    ).rejects.toThrow(/traversal|outside/i);
  });
});
