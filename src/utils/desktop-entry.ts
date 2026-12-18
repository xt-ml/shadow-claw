/**
 * Freedesktop `.desktop` entry parsing, filtering, icon selection, and the
 * guest shell-script builders used by the WebVM app launcher.
 *
 * The guest only returns raw file text; everything else is parsed here so it
 * can be unit tested without a VM.
 */

export const DESKTOP_DUMP_MARKER = "@@SCDESKTOP@@";

export const DEFAULT_DESKTOP_DIRS: readonly string[] = [
  "$HOME/.local/share/applications",
  "/usr/local/share/applications",
  "/usr/share/applications",
];

export const LAUNCH_STATE_DIR = "/tmp/.sc-launch";

/** Identifier advertised through `OnlyShowIn` / `NotShowIn`. */
export const DEFAULT_CURRENT_DESKTOP = "ShadowClaw";

export interface DesktopEntry {
  /** File basename, e.g. `freecell.desktop`. */
  id: string;
  path: string;
  name: string;
  genericName?: string;
  comment?: string;
  exec: string;
  icon?: string;
  terminal: boolean;
  type: string;
  categories: string[];
  noDisplay: boolean;
  hidden: boolean;
  onlyShowIn: string[];
  notShowIn: string[];
  workingDir?: string;
}

function parseBool(value: string | undefined): boolean {
  return typeof value === "string" && value.trim().toLowerCase() === "true";
}

function parseList(value: string | undefined): string[] {
  if (!value) {
    return [];
  }
  return value
    .split(";")
    .map((part) => part.trim())
    .filter(Boolean);
}

function unescapeValue(value: string): string {
  return value.replace(/\\(s|n|t|r|\\)/g, (_m, c: string) => {
    switch (c) {
      case "s":
        return " ";
      case "n":
        return "\n";
      case "t":
        return "\t";
      case "r":
        return "\r";
      default:
        return "\\";
    }
  });
}

function basename(path: string): string {
  const idx = path.lastIndexOf("/");
  return idx >= 0 ? path.slice(idx + 1) : path;
}

/**
 * Parse the `[Desktop Entry]` group of a `.desktop` file. Localized keys
 * (`Name[fr]`) are ignored in favor of the unlocalized value.
 */
export function parseDesktopEntry(
  text: string,
  path: string,
): DesktopEntry | null {
  const values: Record<string, string> = {};
  let inGroup = false;
  let sawGroup = false;

  for (const rawLine of String(text).split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) {
      continue;
    }
    if (line.startsWith("[")) {
      inGroup = line === "[Desktop Entry]";
      sawGroup = sawGroup || inGroup;
      continue;
    }
    if (!inGroup) {
      continue;
    }
    const eq = line.indexOf("=");
    if (eq <= 0) {
      continue;
    }
    const key = line.slice(0, eq).trim();
    if (key.includes("[")) {
      continue;
    }
    if (!(key in values)) {
      values[key] = line.slice(eq + 1).trim();
    }
  }

  if (!sawGroup) {
    return null;
  }

  const id = basename(path);
  const entry: DesktopEntry = {
    id,
    path,
    name: values.Name
      ? unescapeValue(values.Name)
      : id.replace(/\.desktop$/, ""),
    exec: values.Exec ? unescapeValue(values.Exec) : "",
    terminal: parseBool(values.Terminal),
    type: values.Type ?? "",
    categories: parseList(values.Categories),
    noDisplay: parseBool(values.NoDisplay),
    hidden: parseBool(values.Hidden),
    onlyShowIn: parseList(values.OnlyShowIn),
    notShowIn: parseList(values.NotShowIn),
  };
  if (values.GenericName) {
    entry.genericName = unescapeValue(values.GenericName);
  }
  if (values.Comment) {
    entry.comment = unescapeValue(values.Comment);
  }
  if (values.Icon) {
    entry.icon = values.Icon;
  }
  if (values.Path) {
    entry.workingDir = values.Path;
  }
  return entry;
}

export interface DesktopVisibilityOptions {
  /** Active desktop identifiers (XDG_CURRENT_DESKTOP split on `:`). */
  currentDesktop?: string[];
}

export function isDesktopEntryVisible(
  entry: DesktopEntry,
  options: DesktopVisibilityOptions = {},
): boolean {
  if (entry.type !== "Application" || !entry.exec.trim()) {
    return false;
  }
  if (entry.noDisplay || entry.hidden) {
    return false;
  }
  const current = options.currentDesktop ?? [];
  if (
    entry.onlyShowIn.length > 0 &&
    !entry.onlyShowIn.some((d) => current.includes(d))
  ) {
    return false;
  }
  if (entry.notShowIn.some((d) => current.includes(d))) {
    return false;
  }
  return true;
}

/**
 * Parse a freedesktop `Exec=` value into argv, removing launch-time field
 * codes. Quoting each resulting argument at the shell boundary prevents
 * shell metacharacters in a desktop file from being treated as operators.
 */
export function parseExecArguments(exec: string): string[] {
  const args: string[] = [];
  let current = "";
  let started = false;
  let quoted = false;
  const src = String(exec);
  const push = () => {
    if (started) {
      args.push(current);
    }
    current = "";
    started = false;
  };

  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (ch === "%" && i + 1 < src.length) {
      const next = src[i + 1];
      if (next === "%") {
        current += "%";
        started = true;
        i++;
      } else if ("fFuUick".includes(next)) {
        i++;
      } else {
        current += `%${next}`;
        started = true;
        i++;
      }
      continue;
    }
    if (ch === "\\" && i + 1 < src.length) {
      current += src[++i];
      started = true;
      continue;
    }
    if (ch === '"') {
      quoted = !quoted;
      started = true;
      continue;
    }
    if (!quoted && /\s/.test(ch)) {
      push();
      continue;
    }
    current += ch;
    started = true;
  }
  push();
  return args;
}

/** Remove field codes and return a safely quoted shell command. */
export function stripExecFieldCodes(exec: string): string {
  return parseExecArguments(exec).map(shellQuote).join(" ");
}

/** First argument (program) of an `Exec=` value. */
export function getExecProgram(exec: string): string {
  return parseExecArguments(exec)[0] ?? "";
}

/**
 * Evaluate the launcher allow-list. An empty/undefined list allows everything.
 * Entries match the `.desktop` file path, the Exec program (absolute path or
 * basename), or any path prefix ending in `/`.
 */
export function isLaunchAllowed(
  entry: Pick<DesktopEntry, "path" | "exec">,
  allowList: readonly string[] | undefined | null,
): boolean {
  const rules = (allowList ?? []).map((r) => String(r).trim()).filter(Boolean);
  if (rules.length === 0) {
    return true;
  }
  const program = getExecProgram(entry.exec);
  const programBase = basename(program);

  return rules.some((rule) => {
    if (rule.endsWith("/")) {
      return entry.path.startsWith(rule) || program.startsWith(rule);
    }
    if (rule === entry.path || rule === program) {
      return true;
    }
    return !rule.includes("/") && rule === programBase;
  });
}

export interface RawDesktopFile {
  path: string;
  text: string;
}

export function parseDesktopDump(stdout: string): RawDesktopFile[] {
  const files: RawDesktopFile[] = [];
  let current: { path: string; lines: string[] } | null = null;

  for (const line of String(stdout).split(/\r?\n/)) {
    if (line.startsWith(`${DESKTOP_DUMP_MARKER} `)) {
      if (current) {
        files.push({ path: current.path, text: current.lines.join("\n") });
      }
      current = {
        path: line.slice(DESKTOP_DUMP_MARKER.length + 1).trim(),
        lines: [],
      };
      continue;
    }
    current?.lines.push(line);
  }
  if (current) {
    files.push({ path: current.path, text: current.lines.join("\n") });
  }
  return files;
}

export interface ListDesktopEntriesOptions extends DesktopVisibilityOptions {
  allowList?: readonly string[] | null;
}

/**
 * Parse a raw dump into visible, allow-listed entries. The first occurrence of
 * an id wins (user directories override system ones), even when it hides the
 * entry.
 */
export function listDesktopEntries(
  stdout: string,
  options: ListDesktopEntriesOptions = {},
): DesktopEntry[] {
  const currentDesktop = options.currentDesktop ?? [DEFAULT_CURRENT_DESKTOP];
  const seen = new Set<string>();
  const entries: DesktopEntry[] = [];

  for (const file of parseDesktopDump(stdout)) {
    const entry = parseDesktopEntry(file.text, file.path);
    if (!entry || seen.has(entry.id)) {
      continue;
    }
    seen.add(entry.id);
    if (
      isDesktopEntryVisible(entry, { currentDesktop }) &&
      isLaunchAllowed(entry, options.allowList)
    ) {
      entries.push(entry);
    }
  }

  return entries.sort((a, b) =>
    a.name.localeCompare(b.name, undefined, { sensitivity: "base" }),
  );
}

// ── Icons ───────────────────────────────────────────────────────────────

export function iconMimeType(path: string): string | null {
  const lower = path.toLowerCase();
  const extensions: Record<string, string> = {
    ".avif": "image/avif",
    ".bmp": "image/bmp",
    ".gif": "image/gif",
    ".ico": "image/x-icon",
    ".jpeg": "image/jpeg",
    ".jpg": "image/jpeg",
    ".png": "image/png",
    ".svg": "image/svg+xml",
    ".webp": "image/webp",
    ".xpm": "image/x-xpixmap",
  };
  return (
    Object.entries(extensions).find(([extension]) =>
      lower.endsWith(extension),
    )?.[1] ?? null
  );
}

function iconSizeOf(path: string): number | "scalable" | null {
  if (/\/scalable\//.test(path) || path.toLowerCase().endsWith(".svg")) {
    return "scalable";
  }
  const m = /\/(\d+)x\d+\//.exec(path);
  return m ? Number(m[1]) : null;
}

/**
 * Choose the best icon file: exact target size, scalable, closest smaller
 * raster, an unsized pixmap, then the smallest larger raster.
 */
export function pickBestIcon(paths: string[], target = 64): string | null {
  let best: { path: string; rank: number } | null = null;

  for (const path of paths) {
    if (!iconMimeType(path)) {
      continue;
    }
    const size = iconSizeOf(path);
    let rank: number;
    if (size === target) {
      rank = 0;
    } else if (size === "scalable") {
      rank = 1_000;
    } else if (typeof size === "number" && size < target) {
      rank = 2_000 + (target - size);
    } else if (size === null) {
      rank = 3_000;
    } else {
      rank = 4_000 + size - target;
    }
    if (!best || rank < best.rank) {
      best = { path, rank };
    }
  }

  return best ? best.path : null;
}

// ── Guest shell builders ───────────────────────────────────────────────

export function shellQuote(value: string): string {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

export function buildListScript(
  dirs: readonly string[] = DEFAULT_DESKTOP_DIRS,
): string {
  const globs = dirs.map((d) => `${d}/*.desktop`).join(" ");
  return (
    `for f in ${globs}; do ` +
    `[ -f "$f" ] || continue; ` +
    `printf '%s %s\\n' '${DESKTOP_DUMP_MARKER}' "$f"; ` +
    `cat "$f"; printf '\\n'; ` +
    `done`
  );
}

const SAFE_ICON_NAME = /^[A-Za-z0-9._+-]+$/;
const ICON_EXTENSIONS = [
  "avif",
  "bmp",
  "gif",
  "ico",
  "jpeg",
  "jpg",
  "png",
  "svg",
  "webp",
  "xpm",
] as const;

/**
 * Script that prints candidate icon file paths (one per line) for an `Icon=`
 * value. Returns an empty string for unsafe names.
 */
export function buildIconLookupScript(icon: string): string {
  const value = String(icon ?? "").trim();
  if (!value) {
    return "";
  }
  if (value.startsWith("/")) {
    if (value.includes("..") || !iconMimeType(value)) {
      return "";
    }
    const q = shellQuote(value);
    return `[ -f ${q} ] && printf '%s\\n' ${q}`;
  }
  if (!SAFE_ICON_NAME.test(value) || value.includes("..")) {
    return "";
  }
  const extensionPattern = new RegExp(
    `\\.(${ICON_EXTENSIONS.join("|")})$`,
    "i",
  );
  const stripped = value.replace(extensionPattern, "");
  const names = ICON_EXTENSIONS.map(
    (extension, index) => `${index === 0 ? "" : "-o "}-iname "$n.${extension}"`,
  ).join(" ");
  return (
    `n=${shellQuote(stripped)}; ` +
    `find /usr/share/icons/hicolor /usr/local/share/icons/hicolor "$HOME/.local/share/icons/hicolor" /usr/share/pixmaps ` +
    `-type f \\( ${names} \\) 2>/dev/null`
  );
}

const SAFE_LAUNCH_ID = /^[A-Za-z0-9_-]+$/;

export interface LaunchScriptOptions {
  command: string;
  workingDir?: string;
  launchId: string;
}

/**
 * Detached launch: the app runs in its own session with stdout discarded,
 * stderr captured to a state file, and its exit status written to `<id>.rc`.
 */
export function buildLaunchScript(options: LaunchScriptOptions): string {
  const { command, workingDir, launchId } = options;
  if (!SAFE_LAUNCH_ID.test(launchId)) {
    throw new Error("Invalid launch id.");
  }
  const err = `${LAUNCH_STATE_DIR}/${launchId}.err`;
  const rc = `${LAUNCH_STATE_DIR}/${launchId}.rc`;
  const cd = workingDir
    ? `cd ${shellQuote(workingDir)} 2>'${err}' || { status=$?; echo "$status" >'${rc}'; exit "$status"; }; `
    : "";

  return (
    `mkdir -p ${LAUNCH_STATE_DIR}; ` +
    `find ${LAUNCH_STATE_DIR} -type f -mmin +60 -exec rm -f {} \\; 2>/dev/null; ` +
    `( ${cd}setsid sh -c ${shellQuote(command)} </dev/null >/dev/null 2>'${err}'; ` +
    `echo $? >'${rc}' ) </dev/null >/dev/null 2>&1 &`
  );
}

export function buildLaunchProbeScript(launchId: string): string {
  if (!SAFE_LAUNCH_ID.test(launchId)) {
    throw new Error("Invalid launch id.");
  }
  const err = `${LAUNCH_STATE_DIR}/${launchId}.err`;
  const rc = `${LAUNCH_STATE_DIR}/${launchId}.rc`;
  return (
    `if [ -f '${rc}' ]; then printf 'EXIT %s\\n' "$(cat '${rc}')"; ` +
    `else echo RUNNING; fi; ` +
    `head -c 4000 '${err}' 2>/dev/null`
  );
}

export interface LaunchProbeResult {
  exited: boolean;
  exitCode?: number;
  stderr: string;
}

export function parseLaunchProbe(stdout: string): LaunchProbeResult {
  const text = String(stdout ?? "");
  const newline = text.indexOf("\n");
  const head = (newline >= 0 ? text.slice(0, newline) : text).trim();
  const rest = newline >= 0 ? text.slice(newline + 1) : "";
  const stderr = rest.replace(/\s+$/, "");

  const m = /^EXIT\s+(-?\d+)$/.exec(head);
  if (m) {
    return { exited: true, exitCode: Number(m[1]), stderr };
  }
  return { exited: false, stderr };
}
