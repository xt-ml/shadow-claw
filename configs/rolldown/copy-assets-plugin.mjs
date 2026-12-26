import {
  copyFile,
  cp,
  glob,
  mkdir,
  readFile,
  stat,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join, parse } from "node:path";

function isGlobPattern(pattern) {
  return /[*?[\]{}!]/u.test(pattern);
}

async function copySingleFile(entry, destList, rename, transform) {
  const fullPath = entry.replaceAll("\\", "/");
  const parsed = parse(fullPath);
  const ext = parsed.ext.replace(/^\./, "");

  for (const destDir of destList) {
    const destRel =
      typeof rename === "string"
        ? rename
        : typeof rename === "function"
          ? rename(parsed.name, ext, fullPath)
          : basename(fullPath);
    const destPath = join(destDir, destRel);

    await mkdir(dirname(destPath), { recursive: true });

    if (typeof transform === "function") {
      const contents = await readFile(entry);
      const output = await transform(contents, fullPath);
      await writeFile(destPath, output);
    } else {
      await copyFile(entry, destPath);
    }
  }
}

export default function copy({ targets = [], copyOnce = false } = {}) {
  let copied = false;

  return {
    name: "copy",
    targets,
    async buildEnd() {
      if (copyOnce && copied) {
        return;
      }
      copied = true;

      for (const target of targets) {
        if (!target?.src || !target?.dest) {
          continue;
        }

        const srcList = Array.isArray(target.src) ? target.src : [target.src];
        const destList = Array.isArray(target.dest)
          ? target.dest
          : [target.dest];

        for (const srcPattern of srcList) {
          if (isGlobPattern(srcPattern)) {
            const entries = await Array.fromAsync(
              glob(srcPattern, {
                cwd: process.cwd(),
              }),
            );
            await Promise.all(
              entries.map(async (entry) => {
                const st = await stat(entry).catch(() => null);
                if (!st?.isFile()) {
                  return;
                }
                await copySingleFile(
                  entry,
                  destList,
                  target.rename,
                  target.transform,
                );
              }),
            );
            continue;
          }

          let st;
          try {
            st = await stat(srcPattern);
          } catch (err) {
            if (err && typeof err === "object" && err.code === "ENOENT") {
              continue;
            }
            throw err;
          }

          if (st.isDirectory()) {
            for (const destDir of destList) {
              const dirName =
                typeof target.rename === "string"
                  ? target.rename
                  : basename(srcPattern);
              const destPath = join(destDir, dirName);
              await mkdir(destDir, { recursive: true });
              await cp(srcPattern, destPath, { recursive: true, force: true });
            }
          } else if (st.isFile()) {
            await copySingleFile(
              srcPattern,
              destList,
              target.rename,
              target.transform,
            );
          }
        }
      }
    },
  };
}
