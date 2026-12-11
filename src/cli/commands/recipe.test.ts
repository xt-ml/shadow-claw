import { describe, it, expect, beforeEach, afterEach } from "@jest/globals";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import {
  exportRecipeToCloudInit,
  exportRecipeToDevContainer,
  exportRecipeToDockerfile,
  exportRecipeToShell,
  runRecipeCommand,
} from "./recipe.js";
import { normalizeWebVMRecipe } from "../../utils/webvm-config.js";

describe("shadow-claw recipe command", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "sc-recipe-cmd-"));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it("exports portable recipe to Dockerfile, cloud-init, devcontainer, and POSIX shell", () => {
    const recipe = normalizeWebVMRecipe({
      schemaVersion: "1.0",
      id: "xeyes-demo",
      name: "Xeyes Kiosk",
      repositories: ["main", "community"],
      packages: { apk: ["xeyes"], apt: ["x11-apps"] },
      files: [
        {
          content: "#!/bin/sh\necho hi\n",
          dest: "/usr/local/bin/prep.sh",
          mode: "0755",
        },
      ],
      env: { APP_TITLE: "Xeyes" },
      workdir: "/home/user",
      check: "command -v xeyes >/dev/null 2>&1",
      setup: ["sh /usr/local/bin/prep.sh"],
      entrypoint: ["xeyes"],
    });

    const dockerfile = exportRecipeToDockerfile(recipe);
    expect(dockerfile).toContain("FROM alpine");
    expect(dockerfile).toContain("apk add --no-cache xeyes");
    expect(dockerfile).toContain("WORKDIR /home/user");
    expect(dockerfile).toContain('ENTRYPOINT ["xeyes"]');

    const cloudInit = exportRecipeToCloudInit(recipe);
    expect(cloudInit).toContain("#cloud-config");
    expect(cloudInit).toContain("packages:");
    expect(cloudInit).toContain("  - xeyes");
    expect(cloudInit).toContain("write_files:");
    expect(cloudInit).toContain("runcmd:");

    const devcontainer = JSON.parse(exportRecipeToDevContainer(recipe));
    expect(devcontainer.name).toBe("Xeyes Kiosk");
    expect(devcontainer.containerEnv.APP_TITLE).toBe("Xeyes");
    expect(devcontainer.workspaceFolder).toBe("/home/user");

    const shell = exportRecipeToShell(recipe);
    expect(shell).toContain("#!/bin/sh");
    expect(shell).toContain("command -v xeyes >/dev/null 2>&1");
    expect(shell).toContain("apk add --no-cache xeyes");
    expect(shell).toContain("exec xeyes");
  });

  it("validates, exports to file, and imports local recipes via runRecipeCommand", async () => {
    const srcRecipe = path.join(tempDir, "xeyes.recipe.json");
    await writeFile(
      srcRecipe,
      JSON.stringify({
        schemaVersion: "1.0",
        id: "xeyes-demo",
        name: "Xeyes",
        packages: { apk: ["xeyes"] },
        entrypoint: ["xeyes"],
      }),
      "utf8",
    );

    const validExit = await runRecipeCommand("validate", srcRecipe, {
      quiet: true,
    });
    expect(validExit).toBe(0);

    const badRecipe = path.join(tempDir, "bad.recipe.json");
    await writeFile(badRecipe, JSON.stringify({ id: "INVALID ID!" }), "utf8");
    const invalidExit = await runRecipeCommand("validate", badRecipe, {
      quiet: true,
    });
    expect(invalidExit).toBe(1);

    const dockerfileOut = path.join(tempDir, "Dockerfile");
    const exportExit = await runRecipeCommand("export", srcRecipe, {
      format: "dockerfile",
      output: dockerfileOut,
      quiet: true,
    });
    expect(exportExit).toBe(0);
    expect(await readFile(dockerfileOut, "utf8")).toContain(
      "apk add --no-cache xeyes",
    );

    const destDir = path.join(tempDir, "imported-recipes");
    const importExit = await runRecipeCommand("import", srcRecipe, {
      dir: destDir,
      quiet: true,
    });
    expect(importExit).toBe(0);
    const imported = JSON.parse(
      await readFile(path.join(destDir, "xeyes-demo.recipe.json"), "utf8"),
    );
    expect(imported.id).toBe("xeyes-demo");
  });

  it("exports custom Alpine repositories and /etc/apk/keys/* before apk add across targets", () => {
    const recipe = normalizeWebVMRecipe({
      schemaVersion: "1.0",
      id: "custom-alpine-repos",
      name: "Custom Alpine Repos",
      repositories: [
        "https://dl-cdn.alpinelinux.org/alpine/v3.25/main",
        "https://dl-cdn.alpinelinux.org/alpine/v3.25/community",
        "@testing https://dl-cdn.alpinelinux.org/alpine/edge/testing",
        "@personal https://apk.example.com/alpine/personal",
      ],
      packages: { apk: ["curl", "foo@testing", "bar@personal"] },
      files: [
        {
          content: "KEY",
          dest: "/etc/apk/keys/personal.rsa.pub",
          mode: "0644",
        },
        {
          content: "CFG",
          dest: "/etc/app.conf",
        },
      ],
      entrypoint: ["bar"],
    });

    const dockerfile = exportRecipeToDockerfile(recipe);
    const keyIdx = dockerfile.indexOf("/etc/apk/keys/personal.rsa.pub");
    const repoIdx = dockerfile.indexOf("/etc/apk/repositories");
    const apkIdx = dockerfile.indexOf("apk add --no-cache");
    const cfgIdx = dockerfile.indexOf("/etc/app.conf");
    expect(keyIdx).toBeGreaterThan(-1);
    expect(repoIdx).toBeGreaterThan(keyIdx);
    expect(apkIdx).toBeGreaterThan(repoIdx);
    expect(cfgIdx).toBeGreaterThan(apkIdx);
    expect(dockerfile).toContain(
      "https://dl-cdn.alpinelinux.org/alpine/v3.25/main",
    );
    expect(dockerfile).toContain(
      "@testing https://dl-cdn.alpinelinux.org/alpine/edge/testing",
    );

    const shell = exportRecipeToShell(recipe);
    expect(shell.indexOf("/etc/apk/keys/personal.rsa.pub")).toBeLessThan(
      shell.indexOf("/etc/apk/repositories"),
    );
    expect(shell.indexOf("/etc/apk/repositories")).toBeLessThan(
      shell.indexOf("apk add --no-cache"),
    );
    expect(shell).toContain(
      "'@testing https://dl-cdn.alpinelinux.org/alpine/edge/testing'",
    );
    expect(shell).toContain("'bar@personal'");

    const cloudInit = exportRecipeToCloudInit(recipe);
    expect(cloudInit).toContain("path: /etc/apk/repositories");
    expect(cloudInit).toContain(
      "https://dl-cdn.alpinelinux.org/alpine/v3.25/main",
    );
    expect(cloudInit).toContain(
      "@personal https://apk.example.com/alpine/personal",
    );
  });
});
