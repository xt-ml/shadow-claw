import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import {
  DEFAULT_OKF_BUNDLE_PATH,
  OKF_SPEC_VERSION,
  appendOkfLogEntry,
  buildOkfConceptMarkdown,
  buildOkfStarterFiles,
  generateOkfIndexMarkdown,
  isHiddenBundleRelativePath,
  isReservedOkfFile,
  isSafeOkfConceptId,
  normalizePosixRelativePath,
  parseOkfBundleIndex,
  parseOkfConcept,
  validateOkfBundle,
} from "../../subsystems/okf/parse-okf.js";
import type {
  OkfBundleRecord,
  OkfConceptRecord,
  OkfDiagnostic,
} from "../../subsystems/okf/types.js";

const MAX_DIRECTORIES = 2000;

export interface OkfCommandOptions {
  dir?: string;
  id?: string;
  title?: string;
  description?: string;
  type?: string;
  tag?: string;
  tags?: string | string[];
  status?: string;
  resource?: string;
  staleAfter?: string;
  body?: string;
  index?: boolean;
  log?: boolean;
  stale?: boolean;
  strict?: boolean;
  force?: boolean;
  json?: boolean;
  stdout?: boolean;
  write?: boolean;
  quiet?: boolean;
}

async function pathExists(p: string): Promise<boolean> {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

export async function resolveOkfBundleDir(targetDir?: string): Promise<string> {
  if (!targetDir || !targetDir.trim()) {
    return path.resolve(process.cwd(), DEFAULT_OKF_BUNDLE_PATH);
  }
  const resolved = path.resolve(targetDir);
  const nestedDefault = path.join(resolved, DEFAULT_OKF_BUNDLE_PATH);
  if (await pathExists(nestedDefault)) {
    const rootIndexPath = path.join(resolved, "index.md");
    if (await pathExists(rootIndexPath)) {
      try {
        const raw = await readFile(rootIndexPath, "utf8");
        const parsed = parseOkfBundleIndex(raw);
        if (parsed.meta.okf_version) {
          return resolved;
        }
      } catch {}
    }
    return nestedDefault;
  }
  return resolved;
}

export async function loadOkfBundleFromFs(
  bundleDir: string,
  options: { bundleId?: string; nowMs?: number } = {},
): Promise<{
  bundle: OkfBundleRecord;
  allRelativeFiles: Set<string>;
  diagnostics: OkfDiagnostic[];
}> {
  const absDir = path.resolve(bundleDir);
  const nowMs = options.nowMs ?? Date.now();
  const bundleId = options.bundleId || path.basename(absDir) || "default";
  const allRelativeFiles = new Set<string>();
  const markdownFiles: string[] = [];
  const diagnostics: OkfDiagnostic[] = [];
  let visitedDirectories = 0;

  async function walk(currentDir: string, relDir: string): Promise<void> {
    visitedDirectories += 1;
    if (visitedDirectories > MAX_DIRECTORIES) {
      diagnostics.push({
        severity: "warning",
        code: "max-directories",
        path: relDir || ".",
        message: `OKF scan stopped after ${MAX_DIRECTORIES} directories.`,
      });
      return;
    }

    let entries;
    try {
      entries = await readdir(currentDir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (entry.name.startsWith(".")) {
        continue;
      }
      const childRel = relDir ? `${relDir}/${entry.name}` : entry.name;
      if (isHiddenBundleRelativePath(childRel)) {
        continue;
      }
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        await walk(fullPath, childRel);
      } else if (entry.isFile()) {
        const normRel = normalizePosixRelativePath(childRel);
        allRelativeFiles.add(normRel);
        if (/\.md$/i.test(entry.name)) {
          markdownFiles.push(normRel);
        }
      }
    }
  }

  await walk(absDir, "");
  markdownFiles.sort((a, b) => a.localeCompare(b));

  let hasIndex = false;
  let hasLog = false;
  let indexContent: string | undefined;
  let logContent: string | undefined;
  let okfVersion: string | undefined;
  let title: string | undefined;
  let description: string | undefined;
  let license: string | undefined;
  const concepts: OkfConceptRecord[] = [];

  for (const relPath of markdownFiles) {
    const absFile = path.join(absDir, relPath);
    let rawContent: string;
    try {
      rawContent = await readFile(absFile, "utf8");
    } catch {
      continue;
    }

    const lowerRel = relPath.toLowerCase();
    if (lowerRel === "index.md") {
      hasIndex = true;
      indexContent = rawContent;
      const parsed = parseOkfBundleIndex(rawContent);
      okfVersion = parsed.meta.okf_version;
      title = parsed.meta.title;
      description = parsed.meta.description;
      license = parsed.meta.license;
      continue;
    }

    if (lowerRel === "log.md") {
      hasLog = true;
      logContent = rawContent;
      continue;
    }

    if (isReservedOkfFile(relPath)) {
      continue;
    }

    const parsedConcept = parseOkfConcept(relPath, rawContent, {
      bundleId,
      rootPath: absDir,
      nowMs,
    });
    diagnostics.push(...parsedConcept.diagnostics);
    if (parsedConcept.concept) {
      concepts.push(parsedConcept.concept);
    }
  }

  const bundle: OkfBundleRecord = {
    id: bundleId,
    rootPath: absDir,
    ...(okfVersion !== undefined ? { okfVersion } : {}),
    ...(title !== undefined ? { title } : {}),
    ...(description !== undefined ? { description } : {}),
    ...(license !== undefined ? { license } : {}),
    hasIndex,
    hasLog,
    ...(indexContent !== undefined ? { indexContent } : {}),
    ...(logContent !== undefined ? { logContent } : {}),
    concepts,
  };

  return { bundle, allRelativeFiles, diagnostics };
}

async function handleInit(
  bundleDir: string,
  options: OkfCommandOptions,
): Promise<number> {
  await mkdir(bundleDir, { recursive: true });
  const files = buildOkfStarterFiles({
    title: options.title,
    description: options.description,
    generatedBy: "cli:shadow-claw-okf-init",
  });

  const written: string[] = [];
  const skipped: string[] = [];
  for (const file of files) {
    const dest = path.join(bundleDir, file.name);
    if (!options.force && (await pathExists(dest))) {
      skipped.push(file.name);
      continue;
    }
    await writeFile(dest, file.content, "utf8");
    written.push(file.name);
  }

  if (options.json) {
    console.log(
      JSON.stringify(
        {
          okfVersion: OKF_SPEC_VERSION,
          bundleDir,
          written,
          skipped,
        },
        null,
        2,
      ),
    );
  } else if (!options.quiet) {
    console.log(`Initialized OKF v${OKF_SPEC_VERSION} bundle at ${bundleDir}`);
    if (written.length > 0) {
      console.log(`  Created: ${written.join(", ")}`);
    }
    if (skipped.length > 0) {
      console.log(`  Skipped existing: ${skipped.join(", ")}`);
    }
  }
  return 0;
}

async function handleValidate(
  bundleDir: string,
  options: OkfCommandOptions,
): Promise<number> {
  if (!(await pathExists(bundleDir))) {
    const msg = `OKF bundle directory not found: ${bundleDir}`;
    if (options.json) {
      console.log(JSON.stringify({ valid: false, error: msg }, null, 2));
    } else {
      console.error(msg);
    }
    return 1;
  }

  const loaded = await loadOkfBundleFromFs(bundleDir);
  const result = validateOkfBundle(loaded.bundle, loaded.allRelativeFiles, {
    extraDiagnostics: loaded.diagnostics,
  });

  const errorCount = result.diagnostics.filter(
    (d) => d.severity === "error",
  ).length;
  const warningCount = result.diagnostics.filter(
    (d) => d.severity === "warning",
  ).length;
  const ok = result.valid && (!options.strict || warningCount === 0);

  if (options.json) {
    console.log(
      JSON.stringify(
        {
          valid: ok,
          bundleDir,
          okfVersion: result.bundle.okfVersion ?? null,
          conceptCount: result.bundle.concepts.length,
          staleCount: result.staleConcepts.length,
          errorCount,
          warningCount,
          diagnostics: result.diagnostics,
        },
        null,
        2,
      ),
    );
  } else if (!options.quiet) {
    console.log(
      `Validated OKF bundle at ${bundleDir}: ${result.bundle.concepts.length} concept(s), ${errorCount} error(s), ${warningCount} warning(s).`,
    );
    for (const diag of result.diagnostics) {
      const label = diag.severity === "error" ? "ERROR" : "WARN";
      console.log(`  [${label}] ${diag.path} (${diag.code}): ${diag.message}`);
    }
  }

  return ok ? 0 : 1;
}

async function handleIndex(
  bundleDir: string,
  options: OkfCommandOptions,
): Promise<number> {
  if (!(await pathExists(bundleDir))) {
    console.error(`OKF bundle directory not found: ${bundleDir}`);
    return 1;
  }

  const loaded = await loadOkfBundleFromFs(bundleDir);
  const markdown = generateOkfIndexMarkdown(loaded.bundle, {
    title: options.title,
    description: options.description,
  });

  const shouldWrite = options.write !== false;
  if (shouldWrite) {
    await writeFile(path.join(bundleDir, "index.md"), markdown, "utf8");
  }

  if (options.stdout) {
    process.stdout.write(markdown);
  } else if (!options.quiet) {
    console.log(
      `${shouldWrite ? "Wrote" : "Generated"} index.md for ${loaded.bundle.concepts.length} concept(s) in ${bundleDir}`,
    );
  }

  return 0;
}

async function handleList(
  bundleDir: string,
  options: OkfCommandOptions,
): Promise<number> {
  if (!(await pathExists(bundleDir))) {
    if (options.json) {
      console.log(JSON.stringify({ bundleDir, concepts: [] }, null, 2));
    } else if (!options.quiet) {
      console.log(`No OKF bundle found at ${bundleDir}`);
    }
    return 0;
  }

  const loaded = await loadOkfBundleFromFs(bundleDir);
  const typeFilter = options.type?.trim().toLowerCase();
  const tagFilter = options.tag?.trim().toLowerCase();
  const statusFilter = options.status?.trim().toLowerCase();

  const concepts = loaded.bundle.concepts.filter((c) => {
    if (typeFilter && c.type.toLowerCase() !== typeFilter) {
      return false;
    }
    if (tagFilter && !c.tags.some((t) => t.toLowerCase() === tagFilter)) {
      return false;
    }
    if (
      statusFilter &&
      (!c.status || c.status.toLowerCase() !== statusFilter)
    ) {
      return false;
    }
    if (options.stale && !c.isStale) {
      return false;
    }
    return true;
  });

  if (options.json) {
    console.log(
      JSON.stringify(
        {
          bundleDir,
          okfVersion: loaded.bundle.okfVersion ?? null,
          concepts: concepts.map((c) => ({
            id: c.id,
            type: c.type,
            title: c.title,
            description: c.description,
            tags: c.tags,
            status: c.status,
            staleAfter: c.staleAfter,
            isStale: c.isStale,
            relativePath: c.relativePath,
          })),
        },
        null,
        2,
      ),
    );
  } else if (!options.quiet) {
    if (concepts.length === 0) {
      console.log(`No OKF concepts found in ${bundleDir}`);
    } else {
      for (const c of concepts) {
        const meta = [`type: ${c.type}`];
        if (c.status) {
          meta.push(`status: ${c.status}`);
        }
        if (c.isStale) {
          meta.push("STALE");
        }
        const desc = c.description ? ` — ${c.description}` : "";
        console.log(`- ${c.id} (${meta.join(", ")}): ${c.title}${desc}`);
      }
    }
  }

  return 0;
}

async function handleAdd(
  rawConceptId: string | undefined,
  bundleDir: string,
  options: OkfCommandOptions,
): Promise<number> {
  const safeId = isSafeOkfConceptId(options.id || rawConceptId || "");
  if (!safeId) {
    const msg =
      'Invalid or missing concept id. Usage: shadow-claw okf add <id> [--dir <dir>] [--type <type>] [--title "..."] [--tags a,b] [--status <status>] [--body "..."]';
    if (options.json) {
      console.log(JSON.stringify({ ok: false, error: msg }, null, 2));
    } else {
      console.error(msg);
    }
    return 1;
  }

  const conceptPath = path.join(bundleDir, `${safeId}.md`);
  if (!options.force && (await pathExists(conceptPath))) {
    const msg = `OKF concept "${safeId}" already exists at ${conceptPath}. Pass --force to overwrite.`;
    if (options.json) {
      console.log(JSON.stringify({ ok: false, error: msg }, null, 2));
    } else {
      console.error(msg);
    }
    return 1;
  }

  const markdown = buildOkfConceptMarkdown({
    id: safeId,
    type: options.type,
    title: options.title,
    description: options.description,
    tags: options.tags,
    status: options.status,
    resource: options.resource,
    staleAfter: options.staleAfter,
    generatedBy: "cli:shadow-claw-okf-add",
    body: options.body,
  });

  await mkdir(path.dirname(conceptPath), { recursive: true });
  await writeFile(conceptPath, markdown, "utf8");

  const updated: string[] = [];
  if (options.log !== false) {
    const logPath = path.join(bundleDir, "log.md");
    let existingLog: string | null = null;
    try {
      existingLog = await readFile(logPath, "utf8");
    } catch {}
    const conceptType = options.type?.trim() || "concept";
    const updatedLog = appendOkfLogEntry(
      existingLog,
      `Added ${conceptType} concept \`${safeId}\`.`,
    );
    await writeFile(logPath, updatedLog, "utf8");
    updated.push("log.md");
  }

  if (options.index !== false) {
    const loaded = await loadOkfBundleFromFs(bundleDir);
    const updatedIndex = generateOkfIndexMarkdown(loaded.bundle);
    await writeFile(path.join(bundleDir, "index.md"), updatedIndex, "utf8");
    updated.push("index.md");
  }

  if (options.json) {
    console.log(
      JSON.stringify(
        {
          ok: true,
          id: safeId,
          path: conceptPath,
          updated,
        },
        null,
        2,
      ),
    );
  } else if (!options.quiet) {
    const suffix = updated.length > 0 ? ` (updated ${updated.join(", ")})` : "";
    console.log(`Added OKF concept "${safeId}" at ${conceptPath}${suffix}`);
  }

  return 0;
}

export async function runOkfCommand(
  action: string,
  target?: string,
  options: OkfCommandOptions = {},
): Promise<number> {
  const normalizedAction = (action || "").trim().toLowerCase();
  const bundleDir =
    normalizedAction === "add"
      ? await resolveOkfBundleDir(options.dir)
      : await resolveOkfBundleDir(target || options.dir);

  switch (normalizedAction) {
    case "init":
      return handleInit(bundleDir, options);
    case "add":
      return handleAdd(target, bundleDir, options);
    case "validate":
      return handleValidate(bundleDir, options);
    case "index":
      return handleIndex(bundleDir, options);
    case "list":
      return handleList(bundleDir, options);
    default:
      console.error(
        `Unknown okf action "${action}". Usage: shadow-claw okf <init|add|validate|index|list> [target]`,
      );
      return 1;
  }
}
