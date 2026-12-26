import { getProjectRoot } from "../utils/resolve-project-root.js";
/**
 * ShadowClaw CLI — `skills:index` command
 * Generates and updates .well-known/agent-skills/index.json per the
 * Cloudflare Agent Skills Discovery RFC (v0.2.0).
 */

import crypto from "node:crypto";
import {
  cp,
  mkdir,
  readdir,
  readFile,
  realpath,
  stat,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { splitFrontmatter } from "../../utils/frontmatter.js";

/**
 * Computes a standardized sha256:{hex} digest from Buffer or string.
 */
export function computeSha256(content: Buffer | string): string {
  const hash = crypto.createHash("sha256").update(content).digest("hex");
  return `sha256:${hash.toLowerCase()}`;
}

async function pathExists(p: string): Promise<boolean> {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

/**
 * Checks whether a file path or directory represents test code.
 */
export function isTestFileOrDir(name: string, fullPath?: string): boolean {
  // Test filenames or test dirnames ending in .test or .spec:
  // e.g. foo.test.js, foo.test.mjs, foo.spec.ts, foo.test
  if (/\.(test|spec)(\.[^.]+)?$/i.test(name)) {
    return true;
  }
  // Standard test directories
  if (name === "__tests__" || name === "test" || name === "tests") {
    return true;
  }
  if (fullPath) {
    const segments = fullPath.split(/[/\\]/);
    if (
      segments.some(
        (seg) =>
          seg === "__tests__" ||
          seg === "test" ||
          seg === "tests" ||
          /\.(test|spec)(\.[^.]+)?$/i.test(seg),
      )
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Recursively find all files matching a filter under a root directory.
 */
async function findFilesRecursively(
  dir: string,
  filterFn?: (name: string, fullPath: string) => boolean,
): Promise<string[]> {
  const results: string[] = [];
  if (!(await pathExists(dir))) return results;
  const visitedRealDirs = new Set<string>();

  async function walk(currentDir: string): Promise<void> {
    try {
      const real = await realpath(currentDir);
      if (visitedRealDirs.has(real)) return;
      visitedRealDirs.add(real);
    } catch {
      return;
    }

    const entries = await readdir(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      let isDir = entry.isDirectory();
      let isFile = entry.isFile();
      if (entry.isSymbolicLink()) {
        try {
          const st = await stat(fullPath);
          isDir = st.isDirectory();
          isFile = st.isFile();
        } catch {
          continue;
        }
      }
      if (isDir) {
        if (!isTestFileOrDir(entry.name, fullPath)) {
          await walk(fullPath);
        }
      } else if (
        isFile &&
        !isTestFileOrDir(entry.name, fullPath) &&
        (!filterFn || filterFn(entry.name, fullPath))
      ) {
        results.push(fullPath);
      }
    }
  }

  await walk(dir);
  return results.sort();
}

export interface GenerateSkillsIndexOptions {
  outDir?: string;
  metadataRoot?: string;
  siteName?: string;
  siteDescription?: string;
  configPath?: string;
  bundledSkillsDir?: string;
  toolchainRoot?: string;
  includeBundled?: boolean;
  stdout?: boolean;
  write?: boolean;
  outFile?: string;
  [key: string]: any;
}

/**
 * Generates the Agent Skills Discovery index object.
 */
export async function generateSkillsIndex(
  contentRoot: string = process.cwd(),
  options: GenerateSkillsIndexOptions = {},
): Promise<Record<string, any>> {
  const resolvedRoot = path.resolve(contentRoot);
  const wellKnownDirRel = options.outDir || ".well-known/agent-skills";

  // 1. Read metadata from shadow-claw.config.json or package.json
  const metadataRoot = options.metadataRoot
    ? path.resolve(options.metadataRoot)
    : resolvedRoot;

  let siteName = options.siteName;
  let siteDescription = options.siteDescription;

  const parent1 = path.dirname(metadataRoot);
  const parent2 = path.dirname(parent1);

  const configCandidates = [
    options.configPath,
    path.join(metadataRoot, "shadow-claw.config.json"),
    path.join(metadataRoot, "shadow-claw-config.json"),
    path.join(metadataRoot, "site-config.json"),
    path.join(parent1, "shadow-claw.config.json"),
    path.join(parent1, "shadow-claw-config.json"),
    path.join(parent1, "site-config.json"),
    path.join(parent2, "shadow-claw.config.json"),
    path.join(parent2, "shadow-claw-config.json"),
    path.join(parent2, "site-config.json"),
  ].filter((c): c is string => Boolean(c));

  let loadedConfig: any = null;
  for (const candidate of configCandidates) {
    if (await pathExists(candidate)) {
      try {
        const configStr = await readFile(candidate, "utf8");
        loadedConfig = JSON.parse(configStr);
        break;
      } catch {}
    }
  }

  if (loadedConfig) {
    if (!siteName && loadedConfig.site?.title)
      siteName = loadedConfig.site.title;
    if (!siteDescription && loadedConfig.site?.description) {
      siteDescription = loadedConfig.site.description;
    }
  }

  if (!siteName || !siteDescription) {
    const pkgCandidates = [
      path.join(metadataRoot, "package.json"),
      path.join(parent1, "package.json"),
      path.join(parent2, "package.json"),
    ];
    for (const pkgPath of pkgCandidates) {
      if (await pathExists(pkgPath)) {
        try {
          const pkg = JSON.parse(await readFile(pkgPath, "utf8"));
          if (!siteName && pkg.name) siteName = pkg.name;
          if (!siteDescription && pkg.description) {
            siteDescription = pkg.description;
          }
          break;
        } catch {}
      }
    }
  }

  if (!siteName) {
    siteName = path.basename(metadataRoot);
    if (siteName === "public" || siteName === "dist") {
      siteName = path.basename(parent1);
      if (
        (siteName === "public" || siteName === "dist") &&
        path.basename(parent2)
      ) {
        siteName = path.basename(parent2);
      }
    }
  }

  if (!siteDescription) {
    siteDescription =
      "Agent skills and tools collection, powered by ShadowClaw.";
  }

  // 1b. Migrate any legacy workspace layout (.agents/skills/main/* -> .agents/skills/*)
  try {
    const { migrateLegacyWorkspaceLayout } =
      await import("../utils/migrate-skills.js");
    await migrateLegacyWorkspaceLayout(resolvedRoot);
  } catch {}

  // 2. Discover Tools (.agents/tools/**/*.json)
  const toolsDir = path.join(resolvedRoot, ".agents", "tools");
  const toolFiles = await findFilesRecursively(toolsDir, (name) =>
    name.endsWith(".json"),
  );
  const discoveredTools: {
    name: string;
    description: string;
    url: string;
    digest: string;
    relFromRoot: string;
  }[] = [];

  for (const fullToolPath of toolFiles) {
    const relFromRoot = path.relative(resolvedRoot, fullToolPath);
    const relUrl = path.posix.normalize(
      path.posix.relative(
        wellKnownDirRel,
        relFromRoot.split(path.sep).join(path.posix.sep),
      ),
    );
    const content = await readFile(fullToolPath);
    const digest = computeSha256(content);

    let name = path.basename(fullToolPath, ".json");
    let description = "";

    try {
      const parsed = JSON.parse(content.toString("utf8"));
      if (parsed.name) name = parsed.name;
      if (parsed.description) description = parsed.description;
    } catch {}

    discoveredTools.push({
      name,
      description,
      url: relUrl,
      digest,
      relFromRoot,
    });
  }

  // 3. Discover Scripts (.agents/scripts/**/*.{js,mjs})
  const scriptsDir = path.join(resolvedRoot, ".agents", "scripts");
  const scriptFiles = await findFilesRecursively(
    scriptsDir,
    (name) => name.endsWith(".js") || name.endsWith(".mjs"),
  );
  const discoveredScripts: {
    name: string;
    description: string;
    url: string;
    digest: string;
    relFromRoot: string;
  }[] = [];

  for (const fullScriptPath of scriptFiles) {
    const relFromRoot = path.relative(resolvedRoot, fullScriptPath);
    const relUrl = path.posix.normalize(
      path.posix.relative(
        wellKnownDirRel,
        relFromRoot.split(path.sep).join(path.posix.sep),
      ),
    );
    const content = await readFile(fullScriptPath);
    const digest = computeSha256(content);
    const baseName = path.basename(
      fullScriptPath,
      path.extname(fullScriptPath),
    );

    discoveredScripts.push({
      name: baseName,
      description: `Portable ESM engine logic and tool execution handler for ${baseName}.`,
      url: relUrl,
      digest,
      relFromRoot,
    });
  }

  // 4. Discover Skills (.agents/skills/**/SKILL.md)
  const skillsDir = path.join(resolvedRoot, ".agents", "skills");
  const rawSkillFiles = await findFilesRecursively(
    skillsDir,
    (name) => name === "SKILL.md",
  );
  // Prefer flat canonical .agents/skills/<name>/SKILL.md over legacy .agents/skills/main/<name>/SKILL.md when deduplicating
  const skillFiles = rawSkillFiles.sort((a, b) => {
    const relA = path.relative(skillsDir, a).split(path.sep).join("/");
    const relB = path.relative(skillsDir, b).split(path.sep).join("/");
    const aIsFlat = !relA.startsWith("main/");
    const bIsFlat = !relB.startsWith("main/");
    if (aIsFlat !== bIsFlat) return aIsFlat ? -1 : 1;
    return relA.localeCompare(relB);
  });
  const discoveredSkills: any[] = [];
  const seenSkillNames = new Set<string>();

  for (const fullSkillPath of skillFiles) {
    const relFromRoot = path.relative(resolvedRoot, fullSkillPath);
    const relUrl = path.posix.normalize(
      path.posix.relative(
        wellKnownDirRel,
        relFromRoot.split(path.sep).join(path.posix.sep),
      ),
    );
    const rawContent = await readFile(fullSkillPath);
    const digest = computeSha256(rawContent);

    let frontmatter: any = {};
    try {
      const parsed = splitFrontmatter(rawContent.toString("utf8"));
      frontmatter = parsed.data || {};
    } catch {}

    const skillDirPath = path.dirname(fullSkillPath);
    const parentDirName = path.basename(skillDirPath);
    const skillName = frontmatter.name || parentDirName;
    const skillDesc = frontmatter.description || "";

    if (seenSkillNames.has(skillName)) {
      continue;
    }
    seenSkillNames.add(skillName);

    // Discover companion files inside this skill directory (for npx skills WellKnownProvider compatibility)
    const allFilesInSkillDir = await findFilesRecursively(skillDirPath);
    const companionFiles = allFilesInSkillDir
      .map((f) =>
        path.relative(skillDirPath, f).split(path.sep).join(path.posix.sep),
      )
      .filter((rel) => rel !== "SKILL.md" && !rel.endsWith("/SKILL.md"))
      .sort();

    // Identify associated tools
    const associatedToolNames = new Set<string>();
    let hasExplicitTools = false;
    if (Array.isArray(frontmatter.metadata?.execution?.tools)) {
      for (const t of frontmatter.metadata.execution.tools) {
        if (t?.name) {
          associatedToolNames.add(t.name);
          hasExplicitTools = true;
        }
      }
    }
    const allowedToolsRaw =
      frontmatter.metadata?.["allowed-tools"] ||
      frontmatter.metadata?.allowedTools ||
      frontmatter["allowed-tools"];
    if (typeof allowedToolsRaw === "string") {
      allowedToolsRaw
        .split(/[,\s]+/)
        .filter(Boolean)
        .forEach((t) => {
          associatedToolNames.add(t);
          hasExplicitTools = true;
        });
    }
    // Only fallback if no explicit tools were declared in frontmatter
    if (!hasExplicitTools) {
      for (const tool of discoveredTools) {
        const normTool = tool.name.replace(/[-_]/g, "");
        const normSkill = skillName.replace(/[-_]/g, "");
        if (normTool === normSkill) {
          associatedToolNames.add(tool.name);
        }
      }
    }

    const matchingTools = discoveredTools
      .filter((t) => associatedToolNames.has(t.name))
      .map(({ name, url, digest }) => ({ name, url, digest }));

    // Identify associated scripts
    // Match by base name or if script base is a prefix/contains skill name base
    const matchingScripts = discoveredScripts
      .filter((s) => {
        const normScript = s.name.toLowerCase().replace(/[-_]/g, "");
        const normSkill = skillName.toLowerCase().replace(/[-_]/g, "");
        return (
          normSkill.startsWith(normScript) ||
          normScript.startsWith(normSkill) ||
          associatedToolNames.has(s.name)
        );
      })
      .map(({ name, url, digest }) => ({ name, url, digest }));

    discoveredSkills.push({
      name: skillName,
      type: "skill-md",
      description: skillDesc,
      url: relUrl,
      digest,
      ...(companionFiles.length > 0
        ? { files: ["SKILL.md", ...companionFiles] }
        : {}),
      ...(matchingTools.length ? { tools: matchingTools } : {}),
      ...(matchingScripts.length ? { scripts: matchingScripts } : {}),
    });
  }

  // 4b. Discover Bundled Skills from Toolchain (if requested or enabled)
  const defaultToolchainRoot = getProjectRoot(import.meta.url);
  const bundledSkillsDir = options.bundledSkillsDir
    ? path.resolve(options.bundledSkillsDir)
    : options.toolchainRoot
      ? path.join(path.resolve(options.toolchainRoot), ".agents", "skills")
      : options.includeBundled
        ? path.join(defaultToolchainRoot, ".agents", "skills")
        : null;

  if (
    bundledSkillsDir &&
    (await pathExists(bundledSkillsDir)) &&
    bundledSkillsDir !== skillsDir
  ) {
    const bundledSkillFiles = await findFilesRecursively(
      bundledSkillsDir,
      (name) => name === "SKILL.md",
    );
    for (const fullSkillPath of bundledSkillFiles) {
      const relFromBundled = path.relative(bundledSkillsDir, fullSkillPath);
      const relFromRoot = path.join(".agents", "skills", relFromBundled);
      const relUrl = path.posix.normalize(
        path.posix.relative(
          wellKnownDirRel,
          relFromRoot.split(path.sep).join(path.posix.sep),
        ),
      );
      const rawContent = await readFile(fullSkillPath);
      const digest = computeSha256(rawContent);

      let frontmatter: any = {};
      try {
        const parsed = splitFrontmatter(rawContent.toString("utf8"));
        frontmatter = parsed.data || {};
      } catch {}

      const parentDirName = path.basename(path.dirname(fullSkillPath));
      const skillName = frontmatter.name || parentDirName;
      const skillDesc = frontmatter.description || "";

      if (discoveredSkills.some((s) => s.name === skillName)) {
        continue;
      }

      // Materialize bundled skill files onto disk if writing is enabled and file does not yet exist
      if (options.write !== false) {
        const targetSkillFile = path.join(resolvedRoot, relFromRoot);
        if (!(await pathExists(targetSkillFile))) {
          const sourceSkillDir = path.dirname(fullSkillPath);
          const targetSkillDir = path.dirname(targetSkillFile);
          await mkdir(targetSkillDir, { recursive: true });
          await cp(sourceSkillDir, targetSkillDir, { recursive: true });
        }
      }

      discoveredSkills.push({
        name: skillName,
        type: "skill-md",
        description: skillDesc,
        url: relUrl,
        digest,
      });
    }
  }

  // 5. Construct Index Document
  const indexDoc: Record<string, any> = {
    $schema: "https://schemas.agentskills.io/discovery/0.2.0/schema.json",
    name: siteName,
    description: siteDescription,
    skills: discoveredSkills,
    ...(discoveredTools.length
      ? {
          tools: discoveredTools.map(({ name, description, url, digest }) => ({
            name,
            ...(description ? { description } : {}),
            url,
            digest,
          })),
        }
      : {}),
    ...(discoveredScripts.length
      ? {
          scripts: discoveredScripts.map(
            ({ name, description, url, digest }) => ({
              name,
              ...(description ? { description } : {}),
              url,
              digest,
            }),
          ),
        }
      : {}),
    ...(discoveredTools.length || discoveredScripts.length
      ? {
          dependencies: {
            ...(discoveredTools.length
              ? { tools: discoveredTools.map((t) => t.url) }
              : {}),
            ...(discoveredScripts.length
              ? { scripts: discoveredScripts.map((s) => s.url) }
              : {}),
          },
        }
      : {}),
  };

  // 6. Output Handling
  if (options.stdout) {
    console.log(JSON.stringify(indexDoc, null, 2));
  }

  if (options.write !== false) {
    const targetFile = options.outFile
      ? path.resolve(options.outFile)
      : path.join(resolvedRoot, wellKnownDirRel, "index.json");

    await mkdir(path.dirname(targetFile), { recursive: true });
    await writeFile(
      targetFile,
      JSON.stringify(indexDoc, null, 2) + "\n",
      "utf8",
    );
  }

  return indexDoc;
}

/**
 * CLI command runner for `shadow-claw skills:index [dir]`.
 */
export async function runSkillsIndexCommand(
  dir?: string,
  options: Record<string, any> = {},
): Promise<Record<string, any>> {
  const targetDir = dir ? path.resolve(dir) : process.cwd();
  console.log(`Generating Agent Skills Discovery index for ${targetDir}...`);

  const result = await generateSkillsIndex(targetDir, {
    includeBundled: Boolean(options.bundled),
    ...options,
    configPath: options.config || options.configPath,
  });
  const count = result.skills ? result.skills.length : 0;
  console.log(
    `Indexed ${count} skill(s) into .well-known/agent-skills/index.json`,
  );
  return result;
}
