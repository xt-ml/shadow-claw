/**
 * Utilities for extracting dropped or picked files and directory trees safely
 * across browsers (`webkitGetAsEntry`, `getAsFileSystemHandle`,
 * `showDirectoryPicker`, and `webkitRelativePath`).
 */

export interface DroppedFileEntry {
  relativePath: string;
  file: File;
}

export interface DroppedFolderTree {
  name: string;
  subdirectories: string[];
  files: DroppedFileEntry[];
}

export interface ExtractedDropPayload {
  files: File[];
  folders: DroppedFolderTree[];
  skippedCount: number;
}

export interface DropSnapshot {
  hasDirectoryOrStructuredItems: boolean;
  entries: FileSystemEntry[];
  handlePromises: Promise<FileSystemHandle | null>[];
  fallbackFiles: File[];
}

type DataTransferItemWithHandles = DataTransferItem & {
  webkitGetAsEntry?: () => FileSystemEntry | null;
  getAsFileSystemHandle?: () => Promise<FileSystemHandle | null>;
};

type FileSystemDirectoryHandleWithEntries = FileSystemDirectoryHandle & {
  entries: () => AsyncIterableIterator<[string, FileSystemHandle]>;
};

export function isSafeEntryName(name: string): boolean {
  if (!name || name === "." || name === "..") {
    return false;
  }
  if (name.includes("/") || name.includes("\\") || name.includes("\0")) {
    return false;
  }
  return true;
}

export function suggestUniqueName(
  baseName: string,
  existingNames: Set<string>,
): string {
  let counter = 2;
  while (true) {
    const candidate = `${baseName} (${counter})`;
    if (!existingNames.has(candidate) && !existingNames.has(`${candidate}/`)) {
      return candidate;
    }
    counter++;
  }
}

/**
 * Synchronously captures DataTransfer entries/handles before any `await`,
 * because browsers clear `dataTransfer.items` after the drop event tick.
 */
export function snapshotDataTransfer(
  dataTransfer: DataTransfer | null | undefined,
): DropSnapshot {
  const entries: FileSystemEntry[] = [];
  const handlePromises: Promise<FileSystemHandle | null>[] = [];
  const fallbackFiles = Array.from(dataTransfer?.files ?? []);
  let hasDirectoryOrStructuredItems = false;

  const items = dataTransfer?.items ? Array.from(dataTransfer.items) : [];
  for (const rawItem of items) {
    const item = rawItem as DataTransferItemWithHandles;
    if (item.kind !== undefined && item.kind !== "file") {
      continue;
    }

    if (typeof item.webkitGetAsEntry === "function") {
      const entry = item.webkitGetAsEntry();
      if (entry) {
        entries.push(entry);
        if (entry.isDirectory) {
          hasDirectoryOrStructuredItems = true;
        }
      }
      continue;
    }

    if (typeof item.getAsFileSystemHandle === "function") {
      handlePromises.push(item.getAsFileSystemHandle());
      hasDirectoryOrStructuredItems = true;
    }
  }

  if (!hasDirectoryOrStructuredItems) {
    for (const file of fallbackFiles) {
      const rel = (file as File & { webkitRelativePath?: string })
        .webkitRelativePath;
      if (typeof rel === "string" && rel.includes("/")) {
        hasDirectoryOrStructuredItems = true;
        break;
      }
    }
  }

  return {
    hasDirectoryOrStructuredItems,
    entries,
    handlePromises,
    fallbackFiles,
  };
}

function readFileEntry(entry: FileSystemFileEntry): Promise<File> {
  return new Promise((resolve, reject) => {
    entry.file(resolve, reject);
  });
}

function readDirectoryBatch(
  reader: FileSystemDirectoryReader,
): Promise<FileSystemEntry[]> {
  return new Promise((resolve, reject) => {
    reader.readEntries(resolve, reject);
  });
}

async function readAllDirectoryEntries(
  dirEntry: FileSystemDirectoryEntry,
): Promise<FileSystemEntry[]> {
  const reader = dirEntry.createReader();
  const all: FileSystemEntry[] = [];
  while (true) {
    const batch = await readDirectoryBatch(reader);
    if (!batch || batch.length === 0) {
      break;
    }
    all.push(...batch);
  }
  return all;
}

async function walkDirectoryEntry(
  dirEntry: FileSystemDirectoryEntry,
  prefix: string,
  subdirectories: string[],
  files: DroppedFileEntry[],
  counters: { skippedCount: number },
): Promise<void> {
  const children = await readAllDirectoryEntries(dirEntry);
  for (const child of children) {
    if (!isSafeEntryName(child.name)) {
      counters.skippedCount++;
      continue;
    }
    const relPath = prefix ? `${prefix}/${child.name}` : child.name;
    if (child.isDirectory) {
      subdirectories.push(relPath);
      await walkDirectoryEntry(
        child as FileSystemDirectoryEntry,
        relPath,
        subdirectories,
        files,
        counters,
      );
    } else if (child.isFile) {
      const file = await readFileEntry(child as FileSystemFileEntry);
      files.push({ relativePath: relPath, file });
    }
  }
}

async function walkDirectoryHandle(
  dirHandle: FileSystemDirectoryHandle,
  prefix: string,
  subdirectories: string[],
  files: DroppedFileEntry[],
  counters: { skippedCount: number },
): Promise<void> {
  const iterable = dirHandle as FileSystemDirectoryHandleWithEntries;
  for await (const [, child] of iterable.entries()) {
    if (!isSafeEntryName(child.name)) {
      counters.skippedCount++;
      continue;
    }
    const relPath = prefix ? `${prefix}/${child.name}` : child.name;
    if (child.kind === "directory") {
      subdirectories.push(relPath);
      await walkDirectoryHandle(
        child as FileSystemDirectoryHandle,
        relPath,
        subdirectories,
        files,
        counters,
      );
    } else if (child.kind === "file") {
      const file = await (child as FileSystemFileHandle).getFile();
      files.push({ relativePath: relPath, file });
    }
  }
}

export async function resolveDropSnapshot(
  snapshot: DropSnapshot,
): Promise<ExtractedDropPayload> {
  if (snapshot.entries.length > 0) {
    const files: File[] = [];
    const folders: DroppedFolderTree[] = [];
    const counters = { skippedCount: 0 };

    for (const entry of snapshot.entries) {
      if (!isSafeEntryName(entry.name)) {
        counters.skippedCount++;
        continue;
      }
      if (entry.isDirectory) {
        const subdirectories: string[] = [];
        const folderFiles: DroppedFileEntry[] = [];
        await walkDirectoryEntry(
          entry as FileSystemDirectoryEntry,
          "",
          subdirectories,
          folderFiles,
          counters,
        );
        folders.push({
          name: entry.name,
          subdirectories,
          files: folderFiles,
        });
      } else if (entry.isFile) {
        files.push(await readFileEntry(entry as FileSystemFileEntry));
      }
    }

    return {
      files,
      folders,
      skippedCount: counters.skippedCount,
    };
  }

  if (snapshot.handlePromises.length > 0) {
    const files: File[] = [];
    const folders: DroppedFolderTree[] = [];
    const counters = { skippedCount: 0 };

    const handles = await Promise.all(snapshot.handlePromises);
    for (const handle of handles) {
      if (!handle) {
        continue;
      }
      if (!isSafeEntryName(handle.name)) {
        counters.skippedCount++;
        continue;
      }
      if (handle.kind === "directory") {
        const subdirectories: string[] = [];
        const folderFiles: DroppedFileEntry[] = [];
        await walkDirectoryHandle(
          handle as FileSystemDirectoryHandle,
          "",
          subdirectories,
          folderFiles,
          counters,
        );
        folders.push({
          name: handle.name,
          subdirectories,
          files: folderFiles,
        });
      } else if (handle.kind === "file") {
        files.push(await (handle as FileSystemFileHandle).getFile());
      }
    }

    return {
      files,
      folders,
      skippedCount: counters.skippedCount,
    };
  }

  return extractFromRelativeFiles(snapshot.fallbackFiles);
}

export async function extractFromDirectoryHandle(
  dirHandle: FileSystemDirectoryHandle,
): Promise<ExtractedDropPayload> {
  if (!isSafeEntryName(dirHandle.name)) {
    return { files: [], folders: [], skippedCount: 1 };
  }

  const subdirectories: string[] = [];
  const files: DroppedFileEntry[] = [];
  const counters = { skippedCount: 0 };

  await walkDirectoryHandle(dirHandle, "", subdirectories, files, counters);

  return {
    files: [],
    folders: [
      {
        name: dirHandle.name,
        subdirectories,
        files,
      },
    ],
    skippedCount: counters.skippedCount,
  };
}

export function extractFromRelativeFiles(
  files: FileList | File[],
): ExtractedDropPayload {
  const fileList = Array.from(files);
  const looseFiles: File[] = [];
  const folderMap = new Map<
    string,
    { subdirectories: Set<string>; files: DroppedFileEntry[] }
  >();
  let skippedCount = 0;

  for (const file of fileList) {
    const rawRel =
      (file as File & { webkitRelativePath?: string }).webkitRelativePath || "";
    if (!rawRel || !rawRel.includes("/")) {
      if (!isSafeEntryName(file.name)) {
        skippedCount++;
        continue;
      }
      looseFiles.push(file);
      continue;
    }

    const segments = rawRel.split("/");
    if (segments.some((seg) => !isSafeEntryName(seg))) {
      skippedCount++;
      continue;
    }

    const [rootName, ...rest] = segments;
    let bucket = folderMap.get(rootName);
    if (!bucket) {
      bucket = { subdirectories: new Set<string>(), files: [] };
      folderMap.set(rootName, bucket);
    }

    const dirSegments = rest.slice(0, -1);
    let current = "";
    for (const seg of dirSegments) {
      current = current ? `${current}/${seg}` : seg;
      bucket.subdirectories.add(current);
    }

    bucket.files.push({
      relativePath: rest.join("/"),
      file,
    });
  }

  const folders: DroppedFolderTree[] = Array.from(folderMap.entries()).map(
    ([name, bucket]) => ({
      name,
      subdirectories: Array.from(bucket.subdirectories),
      files: bucket.files,
    }),
  );

  return {
    files: looseFiles,
    folders,
    skippedCount,
  };
}
