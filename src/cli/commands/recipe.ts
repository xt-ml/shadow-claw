import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  hasCustomApkRepositories,
  normalizeWebVMRecipe,
  validateWebVMRecipe,
  type NormalizedWebVMRecipe,
  type WebVMRecipe,
  type WebVMRecipeFile,
} from "../../utils/webvm-config.js";

export type RecipeExportFormat =
  "dockerfile" | "cloud-init" | "devcontainer" | "shell";

export interface RecipeCommandOptions {
  format?: string;
  output?: string;
  dir?: string;
  quiet?: boolean;
}

function shellEscape(value: string): string {
  if (/^[A-Za-z0-9_./:-]+$/.test(value)) {
    return value;
  }
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

const ALPINE_DEFAULT_BASE_URL = "https://dl-cdn.alpinelinux.org/alpine";

function isApkKeyFile(file: WebVMRecipeFile): boolean {
  return file.dest.startsWith("/etc/apk/keys/");
}

function resolveExportedApkRepositories(repositories: string[]): {
  replace: boolean;
  lines: string[];
} {
  const cleaned = repositories.map((r) => r.trim()).filter(Boolean);
  const replace = cleaned.some((entry) =>
    /(?:^|\s)https?:\/\/\S+\/main\/?$/i.test(entry),
  );
  const lines: string[] = [];
  for (const entry of cleaned) {
    let resolved: string | null = null;
    if (entry === "main" || entry === "community") {
      if (replace) {
        resolved = `${ALPINE_DEFAULT_BASE_URL}/latest-stable/${entry}`;
      }
    } else if (entry === "testing") {
      resolved = `${ALPINE_DEFAULT_BASE_URL}/edge/testing`;
    } else if (entry === "@testing") {
      resolved = `@testing ${ALPINE_DEFAULT_BASE_URL}/edge/testing`;
    } else {
      resolved = entry;
    }
    if (resolved && !lines.includes(resolved)) {
      lines.push(resolved);
    }
  }
  return { replace, lines };
}

function buildApkRepoShellStatements(repositories: string[]): string[] {
  const { replace, lines } = resolveExportedApkRepositories(repositories);
  if (lines.length === 0) {
    return [];
  }
  if (replace) {
    const body = lines.map(shellEscape).join(" ");
    return [`printf '%s\\n' ${body} > /etc/apk/repositories`];
  }
  return lines.map(
    (line) =>
      `grep -qxF ${shellEscape(line)} /etc/apk/repositories 2>/dev/null || printf '%s\\n' ${shellEscape(line)} >> /etc/apk/repositories`,
  );
}

function emitShellFileWriteLines(file: WebVMRecipeFile, indent = ""): string[] {
  const out: string[] = [];
  const destQ = shellEscape(file.dest);
  out.push(`${indent}mkdir -p "$(dirname ${destQ})"`);
  if (file.contentBase64 || file.content !== undefined) {
    const b64 =
      file.contentBase64 ||
      Buffer.from(file.content || "", "utf8").toString("base64");
    out.push(`${indent}printf '%s' ${shellEscape(b64)} | base64 -d > ${destQ}`);
  }
  if (file.mode) {
    out.push(`${indent}chmod ${file.mode} ${destQ}`);
  }
  return out;
}

function emitDockerfileFileLines(file: WebVMRecipeFile): string[] {
  const out: string[] = [];
  if (file.src) {
    out.push(`COPY ${file.src} ${file.dest}`);
  } else if (file.contentBase64 || file.content !== undefined) {
    const b64 =
      file.contentBase64 ||
      Buffer.from(file.content || "", "utf8").toString("base64");
    out.push(
      `RUN mkdir -p "$(dirname ${shellEscape(file.dest)})" && printf '%s' ${shellEscape(b64)} | base64 -d > ${shellEscape(file.dest)}`,
    );
  }
  if (file.mode) {
    out.push(`RUN chmod ${file.mode} ${shellEscape(file.dest)}`);
  }
  return out;
}

export function exportRecipeToDockerfile(
  recipe: NormalizedWebVMRecipe,
): string {
  const distro =
    recipe.target.distro === "debian"
      ? "debian:bookworm-slim"
      : recipe.target.distro === "ubuntu"
        ? "ubuntu:24.04"
        : "alpine:latest";
  const lines: string[] = [`FROM ${distro}`];
  const isAlpine = distro.startsWith("alpine");
  const apkKeyFiles = isAlpine ? recipe.files.filter(isApkKeyFile) : [];
  const remainingFiles = isAlpine
    ? recipe.files.filter((f) => !isApkKeyFile(f))
    : recipe.files;

  for (const file of apkKeyFiles) {
    lines.push(...emitDockerfileFileLines(file));
  }

  if (isAlpine && hasCustomApkRepositories(recipe.repositories)) {
    const repoStmts = buildApkRepoShellStatements(recipe.repositories);
    if (repoStmts.length > 0) {
      lines.push(`RUN ${repoStmts.join(" && ")}`);
    }
  }

  if (recipe.packages.apk.length > 0 && isAlpine) {
    lines.push(
      `RUN apk add --no-cache ${recipe.packages.apk.map(shellEscape).join(" ")}`,
    );
  } else if (recipe.packages.apt.length > 0 && !isAlpine) {
    lines.push(
      `RUN apt-get update && apt-get install -y --no-install-recommends ${recipe.packages.apt.map(shellEscape).join(" ")} && rm -rf /var/lib/apt/lists/*`,
    );
  }

  for (const file of remainingFiles) {
    lines.push(...emitDockerfileFileLines(file));
  }

  for (const [key, val] of Object.entries(recipe.env)) {
    lines.push(`ENV ${key}=${JSON.stringify(val)}`);
  }

  if (recipe.workdir) {
    lines.push(`WORKDIR ${recipe.workdir}`);
  }

  for (const cmd of recipe.setup) {
    lines.push(`RUN ${cmd}`);
  }

  if (recipe.entrypoint.length > 0) {
    lines.push(`ENTRYPOINT ${JSON.stringify(recipe.entrypoint)}`);
  }

  if (recipe.healthcheck?.type === "command" && recipe.healthcheck.command) {
    lines.push(`HEALTHCHECK CMD ${recipe.healthcheck.command}`);
  }

  return lines.join("\n") + "\n";
}

export function exportRecipeToCloudInit(recipe: NormalizedWebVMRecipe): string {
  const lines: string[] = ["#cloud-config"];
  const isAlpine =
    recipe.target.distro === "alpine" || recipe.target.distro === "any";
  const hasCustomRepos =
    isAlpine && hasCustomApkRepositories(recipe.repositories);
  const resolvedRepos = hasCustomRepos
    ? resolveExportedApkRepositories(recipe.repositories)
    : null;

  if (
    resolvedRepos &&
    !resolvedRepos.replace &&
    resolvedRepos.lines.length > 0
  ) {
    lines.push("bootcmd:");
    for (const stmt of buildApkRepoShellStatements(recipe.repositories)) {
      lines.push(`  - ${JSON.stringify(["sh", "-c", stmt])}`);
    }
  }

  const pkgs =
    recipe.packages.apk.length > 0 ? recipe.packages.apk : recipe.packages.apt;
  if (pkgs.length > 0) {
    lines.push("packages:");
    for (const pkg of pkgs) {
      lines.push(`  - ${pkg}`);
    }
  }

  const writeFiles: WebVMRecipeFile[] = [...recipe.files];
  if (
    resolvedRepos &&
    resolvedRepos.replace &&
    resolvedRepos.lines.length > 0
  ) {
    writeFiles.unshift({
      dest: "/etc/apk/repositories",
      permissions: "0644",
      content: `${resolvedRepos.lines.join("\n")}\n`,
    } as WebVMRecipeFile);
  }

  if (writeFiles.length > 0) {
    lines.push("write_files:");
    for (const file of writeFiles) {
      lines.push(`  - path: ${file.dest}`);
      if (file.mode) {
        lines.push(`    permissions: "${file.mode}"`);
      }
      if (file.contentBase64) {
        lines.push("    encoding: b64");
        lines.push(`    content: ${file.contentBase64}`);
      } else if (file.content !== undefined) {
        lines.push("    content: |");
        for (const line of file.content.split(/\r?\n/)) {
          lines.push(`      ${line}`);
        }
      }
    }
  }

  const runCmds = [...recipe.setup];
  if (recipe.entrypoint.length > 0) {
    runCmds.push(
      recipe.entrypoint.length === 1
        ? recipe.entrypoint[0]!
        : recipe.entrypoint.map(shellEscape).join(" "),
    );
  }
  if (runCmds.length > 0) {
    lines.push("runcmd:");
    for (const cmd of runCmds) {
      lines.push(`  - ${JSON.stringify(cmd)}`);
    }
  }

  return lines.join("\n") + "\n";
}

export function exportRecipeToDevContainer(
  recipe: NormalizedWebVMRecipe,
): string {
  const pkgs =
    recipe.packages.apk.length > 0 ? recipe.packages.apk : recipe.packages.apt;
  const installPrefix =
    recipe.packages.apk.length > 0
      ? `apk add --no-cache ${pkgs.map(shellEscape).join(" ")}`
      : pkgs.length > 0
        ? `apt-get update && apt-get install -y ${pkgs.map(shellEscape).join(" ")}`
        : "";
  const postCreate = [installPrefix, ...recipe.setup]
    .filter(Boolean)
    .join(" && ");

  const devcontainer = {
    name: recipe.name,
    image:
      recipe.target.distro === "debian"
        ? "mcr.microsoft.com/devcontainers/base:bookworm"
        : recipe.target.distro === "ubuntu"
          ? "mcr.microsoft.com/devcontainers/base:ubuntu"
          : "mcr.microsoft.com/devcontainers/base:alpine",
    workspaceFolder: recipe.workdir || "/home/user",
    containerEnv: recipe.env,
    ...(postCreate ? { postCreateCommand: postCreate } : {}),
  };
  return JSON.stringify(devcontainer, null, 2) + "\n";
}

export function exportRecipeToShell(recipe: NormalizedWebVMRecipe): string {
  const lines: string[] = ["#!/bin/sh", "set -e", ""];

  for (const [k, v] of Object.entries(recipe.env)) {
    lines.push(`export ${k}=${shellEscape(v)}`);
  }

  const installBlock: string[] = [];
  const isAlpine =
    recipe.target.distro === "alpine" || recipe.target.distro === "any";
  const apkKeyFiles = isAlpine ? recipe.files.filter(isApkKeyFile) : [];
  const remainingFiles = isAlpine
    ? recipe.files.filter((f) => !isApkKeyFile(f))
    : recipe.files;

  for (const file of apkKeyFiles) {
    installBlock.push(...emitShellFileWriteLines(file, "  "));
  }

  if (isAlpine && hasCustomApkRepositories(recipe.repositories)) {
    for (const stmt of buildApkRepoShellStatements(recipe.repositories)) {
      installBlock.push(`  ${stmt}`);
    }
  }

  if (recipe.packages.apk.length > 0) {
    installBlock.push(
      `  apk add --no-cache ${recipe.packages.apk.map(shellEscape).join(" ")}`,
    );
  } else if (recipe.packages.apt.length > 0) {
    installBlock.push(
      `  apt-get update && apt-get install -y ${recipe.packages.apt.map(shellEscape).join(" ")}`,
    );
  }

  for (const file of remainingFiles) {
    installBlock.push(...emitShellFileWriteLines(file, "  "));
  }

  for (const step of recipe.setup) {
    installBlock.push(`  ${step}`);
  }

  if (installBlock.length > 0) {
    if (recipe.check) {
      lines.push(`if ! (${recipe.check}); then`);
      lines.push(...installBlock);
      lines.push("fi");
    } else {
      lines.push(...installBlock.map((l) => l.replace(/^ {2}/, "")));
    }
    lines.push("");
  }

  if (recipe.workdir) {
    lines.push(`cd ${shellEscape(recipe.workdir)}`);
  }
  if (recipe.entrypoint.length > 0) {
    const entryCmd =
      recipe.entrypoint.length === 1
        ? recipe.entrypoint[0]!
        : recipe.entrypoint.map(shellEscape).join(" ");
    lines.push(`exec ${entryCmd}`);
  }

  return lines.join("\n") + "\n";
}

export async function runRecipeCommand(
  action: string,
  target: string | undefined,
  options: RecipeCommandOptions = {},
): Promise<number> {
  const log = (...args: unknown[]) => {
    if (!options.quiet) {
      console.log(...args);
    }
  };

  if (!target) {
    console.error(`Usage: shadow-claw recipe ${action} <file-or-url>`);
    return 1;
  }

  const normalizedAction = action.trim().toLowerCase();

  if (normalizedAction === "validate") {
    const raw = JSON.parse(await readFile(path.resolve(target), "utf8"));
    const result = validateWebVMRecipe(raw);
    if (!result.valid) {
      if (!options.quiet) {
        console.error("Recipe validation failed:");
        for (const err of result.errors) {
          console.error(`  - ${err}`);
        }
      }
      return 1;
    }
    log(`Recipe valid: ${path.resolve(target)}`);
    return 0;
  }

  if (normalizedAction === "export") {
    const raw = JSON.parse(
      await readFile(path.resolve(target), "utf8"),
    ) as WebVMRecipe;
    const validation = validateWebVMRecipe(raw);
    if (!validation.valid) {
      console.error(`Invalid recipe: ${validation.errors.join("; ")}`);
      return 1;
    }
    const recipe = normalizeWebVMRecipe(raw);
    const fmt = (options.format || "dockerfile").trim().toLowerCase();
    let outputText: string;
    if (fmt === "dockerfile" || fmt === "containerfile") {
      outputText = exportRecipeToDockerfile(recipe);
    } else if (fmt === "cloud-init" || fmt === "cloudinit") {
      outputText = exportRecipeToCloudInit(recipe);
    } else if (fmt === "devcontainer") {
      outputText = exportRecipeToDevContainer(recipe);
    } else if (fmt === "shell" || fmt === "sh") {
      outputText = exportRecipeToShell(recipe);
    } else {
      console.error(
        `Unsupported export format "${fmt}". Use dockerfile | cloud-init | devcontainer | shell.`,
      );
      return 1;
    }

    if (options.output) {
      const outPath = path.resolve(options.output);
      await mkdir(path.dirname(outPath), { recursive: true });
      await writeFile(outPath, outputText, "utf8");
      log(`Exported ${fmt} to ${outPath}`);
    } else {
      process.stdout.write(outputText);
    }
    return 0;
  }

  if (normalizedAction === "import") {
    let rawText: string;
    if (/^https?:\/\//i.test(target)) {
      const resp = await fetch(target);
      if (!resp.ok) {
        console.error(`Failed to fetch recipe: HTTP ${resp.status}`);
        return 1;
      }
      rawText = await resp.text();
    } else {
      rawText = await readFile(path.resolve(target), "utf8");
    }

    const raw = JSON.parse(rawText) as WebVMRecipe;
    const validation = validateWebVMRecipe(raw);
    if (!validation.valid) {
      console.error(`Invalid recipe: ${validation.errors.join("; ")}`);
      return 1;
    }
    const normalized = normalizeWebVMRecipe(raw);
    const destDir = path.resolve(
      options.dir || path.join(process.cwd(), ".well-known/recipes"),
    );
    await mkdir(destDir, { recursive: true });
    const destPath = path.join(destDir, `${normalized.id}.recipe.json`);
    await writeFile(destPath, JSON.stringify(raw, null, 2) + "\n", "utf8");
    log(`Imported recipe to ${destPath}`);
    return 0;
  }

  console.error(
    `Unknown recipe action "${action}". Expected validate | export | import.`,
  );
  return 1;
}
