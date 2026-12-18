import { describe, it, expect, beforeEach, afterEach } from "@jest/globals";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { runInitCommand } from "./init.js";

describe("shadow-claw init command", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "sc-init-cmd-"));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it("preserves backward-compatible standard scaffolding with zero flags", async () => {
    const targetDir = path.join(tempDir, "standard-site");
    await runInitCommand(targetDir, {});

    const configRaw = await readFile(
      path.join(targetDir, "shadow-claw-config.json"),
      "utf8",
    );
    const config = JSON.parse(configRaw);
    expect(config.site.title).toBe("My ShadowClaw Site");
    expect(config.webvm).toBeUndefined();
    expect(config.security).toBeUndefined();
  });

  it("scaffolds kiosk-x11 template with apk recipe, entrypoint, network policies, and single-file option", async () => {
    const targetDir = path.join(tempDir, "xeyes-kiosk");
    const extraSrc = path.join(tempDir, "hello.sh");
    await writeFile(extraSrc, "#!/bin/sh\necho hi\n", "utf8");

    await runInitCommand(targetDir, {
      kiosk: true,
      title: "Xeyes Kiosk",
      description: "Alpine Xeyes appliance",
      siteUrl: "https://xt-ml.github.io/xeyes-kiosk/",
      apk: "xeyes,xterm",
      entrypoint: "xeyes",
      vmNetProvision: "packages",
      vmNetRuntime: "off",
      vmDisk: "persistent",
      vmDiskSize: "8",
      vmMemory: "512",
      kioskChrome: "frameless",
      allowExit: false,
      x11Transport: "tcp",
      audio: false,
      includeFile: [`${extraSrc}:/usr/local/bin/hello.sh:0755`],
      singleFile: true,
      yes: true,
    });

    const config = JSON.parse(
      await readFile(path.join(targetDir, "shadow-claw.config.json"), "utf8"),
    );
    expect(config.site.title).toBe("Xeyes Kiosk");
    expect(config.branding.siteUrl).toBe(
      "https://xt-ml.github.io/xeyes-kiosk/",
    );
    expect(config.webvm.enabled).toBe(true);
    expect(config.security).toEqual({
      workerScriptSrc: ["'wasm-unsafe-eval'", "blob:"],
    });
    expect(config.webvm.mode).toBe("kiosk");
    expect(config.webvm.runtime.memoryMiB).toBe(512);
    expect(config.webvm.storage.dataDiskMode).toBe("persistent");
    expect(config.webvm.storage.dataDiskSizeGiB).toBe(8);
    expect(config.webvm.network.provision).toEqual({
      internetAccess: true,
      netMode: "packages",
    });
    expect(config.webvm.network.runtime).toEqual({
      internetAccess: false,
      netMode: "off",
    });
    expect(config.webvm.kiosk.chrome).toBe("frameless");
    expect(config.webvm.kiosk.allowExit).toBe(false);
    expect(config.webvm.audio.enabled).toBe(false);
    expect(config.webvm.recipes).toEqual([
      "./.well-known/recipes/xeyes-kiosk.recipe.json",
    ]);

    const recipe = JSON.parse(
      await readFile(
        path.join(targetDir, ".well-known/recipes/xeyes-kiosk.recipe.json"),
        "utf8",
      ),
    );
    expect(recipe.packages.apk).toEqual(["xeyes", "xterm"]);
    expect(recipe.entrypoint).toEqual(["xeyes"]);
    expect(recipe.check).toBe("command -v xeyes >/dev/null 2>&1");
    expect(recipe.files[0].dest).toBe("/usr/local/bin/hello.sh");
    expect(recipe.files[0].mode).toBe("0755");

    const pkg = JSON.parse(
      await readFile(path.join(targetDir, "package.json"), "utf8"),
    );
    expect(pkg.scripts.build).toContain("--single-file");
  });

  it("supports built-in --recipe xeyes and kiosk-terminal preset", async () => {
    const targetDir = path.join(tempDir, "builtin-xeyes");
    await runInitCommand(targetDir, {
      preset: "kiosk-terminal",
      recipe: ["xeyes"],
      yes: true,
    });

    const config = JSON.parse(
      await readFile(path.join(targetDir, "shadow-claw.config.json"), "utf8"),
    );
    expect(config.webvm.mode).toBe("kiosk");
    expect(config.webvm.kiosk.surface).toBe("terminal");
    expect(config.webvm.recipes).toContain(
      "./.well-known/recipes/xeyes.recipe.json",
    );

    const copiedRecipe = JSON.parse(
      await readFile(
        path.join(targetDir, ".well-known/recipes/xeyes.recipe.json"),
        "utf8",
      ),
    );
    expect(copiedRecipe.id).toBe("xeyes-demo");
  });

  it("emits kiosk.titlebar configuration when --kiosk-titlebar flags are provided", async () => {
    const targetDir = path.join(tempDir, "titlebar-kiosk");
    await runInitCommand(targetDir, {
      kiosk: true,
      recipe: ["xeyes"],
      kioskTitlebar: "auto-hide",
      kioskTitlebarDelay: 4500,
      kioskButtons: "fullscreen,exit,apps",
      yes: true,
    });

    const config = JSON.parse(
      await readFile(path.join(targetDir, "shadow-claw.config.json"), "utf8"),
    );
    expect(config.webvm.kiosk.chrome).toBe("window");
    expect(config.webvm.kiosk.titlebar).toEqual({
      mode: "auto-hide",
      autoHideDelayMs: 4500,
      buttons: ["fullscreen", "exit", "apps"],
    });

    const hiddenDir = path.join(tempDir, "hidden-titlebar-kiosk");
    await runInitCommand(hiddenDir, {
      kiosk: true,
      recipe: ["xeyes"],
      kioskTitlebar: "hidden",
      kioskButtons: "none",
      yes: true,
    });
    const hiddenConfig = JSON.parse(
      await readFile(path.join(hiddenDir, "shadow-claw.config.json"), "utf8"),
    );
    expect(hiddenConfig.webvm.kiosk.chrome).toBe("frameless");
    expect(hiddenConfig.webvm.kiosk.titlebar).toEqual({
      mode: "hidden",
      buttons: [],
    });
  });
});
