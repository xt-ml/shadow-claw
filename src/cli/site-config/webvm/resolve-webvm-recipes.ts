import { createHash } from "node:crypto";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  normalizeWebVMRecipe,
  validateWebVMRecipe,
  type SiteConfigWebVM,
  type WebVMRecipe,
  type WebVMRecipeFile,
} from "../../../utils/webvm-config.js";

export interface ResolveSiteConfigWebVMRecipesOptions {
  contentRoot: string;
  distPublicDir: string;
  singleFile?: boolean;
}

const SINGLE_FILE_INLINE_WARN_BYTES = 2 * 1024 * 1024;

function isHttpUrl(value: string): boolean {
  return /^https?:\/\//iu.test(value.trim());
}

function resolveInsideRoot(rootDir: string, candidatePath: string): string {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedCandidate = path.resolve(candidatePath);
  const rel = path.relative(resolvedRoot, resolvedCandidate);
  if (rel.startsWith("..") || path.isAbsolute(rel) || rel === "..") {
    throw new Error(
      `Path traversal detected: "${candidatePath}" resolves outside "${resolvedRoot}".`,
    );
  }
  return resolvedCandidate;
}

async function resolveFirstInsideRoot(
  rootDir: string,
  candidates: string[],
): Promise<string | null> {
  for (const candidate of candidates) {
    const safe = resolveInsideRoot(rootDir, candidate);
    try {
      const s = await stat(safe);
      if (s.isFile()) {
        return safe;
      }
    } catch {
      /* continue */
    }
  }
  return null;
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export async function resolveSiteConfigWebVMRecipes<
  T extends Record<string, any>,
>(config: T, options: ResolveSiteConfigWebVMRecipesOptions): Promise<T> {
  const rawWebVM = config?.webvm as SiteConfigWebVM | undefined;
  if (
    !rawWebVM ||
    typeof rawWebVM !== "object" ||
    !Array.isArray(rawWebVM.recipes)
  ) {
    return config;
  }

  const contentRoot = path.resolve(options.contentRoot);
  const distPublicDir = path.resolve(options.distPublicDir);
  const singleFile = Boolean(options.singleFile);
  let totalInlinedBytes = 0;

  const resolvedRecipes: Array<string | WebVMRecipe> = [];

  for (let i = 0; i < rawWebVM.recipes.length; i++) {
    const entry = rawWebVM.recipes[i];
    let recipeObj: WebVMRecipe | null = null;
    let recipeBaseDir = contentRoot;

    if (typeof entry === "string") {
      const ref = entry.trim();
      if (!ref) {
        continue;
      }
      if (isHttpUrl(ref)) {
        resolvedRecipes.push(ref);
        continue;
      }

      const safePath = resolveInsideRoot(
        contentRoot,
        path.resolve(contentRoot, ref),
      );
      const rawJson = await readFile(safePath, "utf8");
      recipeObj = JSON.parse(rawJson) as WebVMRecipe;
      recipeBaseDir = path.dirname(safePath);
    } else if (entry && typeof entry === "object") {
      recipeObj = { ...entry };
    }

    if (!recipeObj) {
      continue;
    }

    const validation = validateWebVMRecipe(recipeObj);
    if (!validation.valid) {
      throw new Error(
        `Invalid WebVM recipe (${recipeObj.id || recipeObj.name || i}): ${validation.errors.join("; ")}`,
      );
    }

    const normalized = normalizeWebVMRecipe(recipeObj, i);
    const outFiles: WebVMRecipeFile[] = [];
    const usedNames = new Set<string>();

    for (const file of normalized.files) {
      if (
        typeof file.src !== "string" ||
        !file.src.trim() ||
        isHttpUrl(file.src) ||
        file.src.startsWith("webvm-recipes/")
      ) {
        outFiles.push(file);
        continue;
      }

      const srcTrimmed = file.src.trim();
      const sourcePath = await resolveFirstInsideRoot(contentRoot, [
        path.resolve(recipeBaseDir, srcTrimmed),
        path.resolve(contentRoot, srcTrimmed),
      ]);

      if (!sourcePath) {
        throw new Error(
          `WebVM recipe "${normalized.id}" references missing file "${srcTrimmed}" under "${contentRoot}".`,
        );
      }

      const bytes = await readFile(sourcePath);
      const digest = sha256Hex(bytes);
      if (file.sha256 && file.sha256.toLowerCase() !== digest) {
        throw new Error(
          `SHA-256 mismatch for "${srcTrimmed}" in recipe "${normalized.id}": expected ${file.sha256}, got ${digest}.`,
        );
      }

      if (singleFile) {
        totalInlinedBytes += bytes.byteLength;
        if (totalInlinedBytes > SINGLE_FILE_INLINE_WARN_BYTES) {
          console.warn(
            `[WebVM] Single-file recipe assets exceed 2 MiB (${totalInlinedBytes} bytes). Consider serving large binaries via HTTP URL.`,
          );
        }
        const { src: _ignoredSrc, ...rest } = file;
        outFiles.push({
          ...rest,
          contentBase64: bytes.toString("base64"),
          sha256: digest,
        });
      } else {
        const baseName = path.basename(sourcePath);
        let targetName = baseName;
        let counter = 1;
        while (usedNames.has(targetName)) {
          const ext = path.extname(baseName);
          const stem = baseName.slice(0, baseName.length - ext.length);
          targetName = `${stem}-${counter}${ext}`;
          counter += 1;
        }
        usedNames.add(targetName);

        const destRel = `webvm-recipes/${normalized.id}/${targetName}`;
        const destAbs = path.join(distPublicDir, destRel);
        await mkdir(path.dirname(destAbs), { recursive: true });
        await writeFile(destAbs, bytes);

        outFiles.push({
          ...file,
          src: destRel,
          sha256: digest,
        });
      }
    }

    resolvedRecipes.push({
      ...recipeObj,
      id: normalized.id,
      name: normalized.name,
      files: outFiles,
    });
  }

  return {
    ...config,
    webvm: {
      ...rawWebVM,
      recipes: resolvedRecipes,
    },
  };
}
