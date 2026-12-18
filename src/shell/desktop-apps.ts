import { CONFIG_KEYS } from "../config/config.js";
import { getConfig } from "../db/get-config.js";
import type { ShadowClawDatabase } from "../db/types.js";
import {
  buildIconLookupScript,
  buildLaunchProbeScript,
  buildLaunchScript,
  buildListScript,
  iconMimeType,
  listDesktopEntries,
  parseLaunchProbe,
  pickBestIcon,
  stripExecFieldCodes,
  type DesktopEntry,
} from "../utils/desktop-entry.js";
import { ulid } from "../utils/ulid.js";
import {
  executeInVMRaw,
  isTerminalSessionActive,
  sendToActiveTerminalSession,
} from "./vm.js";

export interface DesktopAppSummary {
  id: string;
  name: string;
  genericName?: string;
  comment?: string;
  icon?: string;
  terminal: boolean;
  categories: string[];
  path: string;
  exec: string;
}

export interface DesktopAppLaunchResult {
  ok: boolean;
  id: string;
  name?: string;
  mode?: "gui" | "terminal";
  command?: string;
  exited?: boolean;
  exitCode?: number;
  stderr?: string;
  terminalSent?: boolean;
  error?: string;
}

export interface DesktopAppIcon {
  path: string;
  mime: string;
  base64: string;
}

export interface DesktopAppsExecResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  timedOut: boolean;
}

export interface DesktopAppsDeps {
  exec: (
    command: string,
    timeoutSec?: number,
  ) => Promise<DesktopAppsExecResult>;
  sleep?: (ms: number) => Promise<void>;
  newId?: () => string;
  getAllowList: () => Promise<string[]>;
  terminal: {
    isActive: () => boolean;
    send: (data: string) => boolean;
  };
}

export const DEFAULT_LAUNCH_PROBE_MS = 1500;
const EXEC_TIMEOUT_SEC = 20;
const MAX_ICON_BYTES = 512 * 1024;

function toSummary(entry: DesktopEntry): DesktopAppSummary {
  return {
    id: entry.id,
    name: entry.name,
    ...(entry.genericName ? { genericName: entry.genericName } : {}),
    ...(entry.comment ? { comment: entry.comment } : {}),
    ...(entry.icon ? { icon: entry.icon } : {}),
    terminal: entry.terminal,
    categories: entry.categories,
    path: entry.path,
    exec: entry.exec,
  };
}

async function loadEntries(deps: DesktopAppsDeps): Promise<DesktopEntry[]> {
  const [allowList, result] = await Promise.all([
    deps.getAllowList(),
    deps.exec(buildListScript(), EXEC_TIMEOUT_SEC),
  ]);
  if (result.exitCode !== 0 && !result.stdout) {
    throw new Error(
      result.stderr || "Failed to enumerate .desktop files in the VM.",
    );
  }
  return listDesktopEntries(result.stdout, { allowList });
}

/** Enumerate visible, allow-listed `.desktop` applications in the guest. */
export async function listDesktopApps(
  deps: DesktopAppsDeps,
): Promise<DesktopAppSummary[]> {
  return (await loadEntries(deps)).map(toSummary);
}

/** Launch an application by `.desktop` id (e.g. `freecell.desktop`). */
export async function launchDesktopApp(
  deps: DesktopAppsDeps,
  id: string,
  options: { probeMs?: number } = {},
): Promise<DesktopAppLaunchResult> {
  const requested = String(id ?? "").trim();
  if (!requested) {
    return { ok: false, id: "", error: "An application id is required." };
  }

  let entries: DesktopEntry[];
  try {
    entries = await loadEntries(deps);
  } catch (err) {
    return {
      ok: false,
      id: requested,
      error: err instanceof Error ? err.message : String(err),
    };
  }

  const wanted = requested.endsWith(".desktop")
    ? requested
    : `${requested}.desktop`;
  const entry = entries.find((e) => e.id === wanted);
  if (!entry) {
    return {
      ok: false,
      id: requested,
      error: `Application "${requested}" was not found or is not launchable.`,
    };
  }

  const command = stripExecFieldCodes(entry.exec);
  if (!command) {
    return {
      ok: false,
      id: entry.id,
      name: entry.name,
      error: `Application "${entry.name}" has no usable Exec command.`,
    };
  }

  if (entry.terminal) {
    const sent = deps.terminal.isActive()
      ? deps.terminal.send(`${command}\r`)
      : false;
    return {
      ok: true,
      id: entry.id,
      name: entry.name,
      mode: "terminal",
      command,
      terminalSent: sent,
    };
  }

  const launchId = (deps.newId ?? (() => ulid()))().replace(
    /[^A-Za-z0-9_-]/g,
    "",
  );
  const launch = await deps.exec(
    buildLaunchScript({
      command,
      workingDir: entry.workingDir,
      launchId,
    }),
    EXEC_TIMEOUT_SEC,
  );
  if (launch.exitCode !== 0) {
    return {
      ok: false,
      id: entry.id,
      name: entry.name,
      mode: "gui",
      command,
      error: launch.stderr || "Failed to start the application.",
    };
  }

  const probeMs =
    typeof options.probeMs === "number" && options.probeMs >= 0
      ? options.probeMs
      : DEFAULT_LAUNCH_PROBE_MS;
  await (deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))))(
    probeMs,
  );

  const probe = await deps.exec(
    buildLaunchProbeScript(launchId),
    EXEC_TIMEOUT_SEC,
  );
  const state = parseLaunchProbe(probe.stdout);

  const base: DesktopAppLaunchResult = {
    ok: true,
    id: entry.id,
    name: entry.name,
    mode: "gui",
    command,
    exited: state.exited,
    ...(state.stderr ? { stderr: state.stderr } : {}),
  };
  if (state.exited) {
    base.exitCode = state.exitCode;
    if (state.exitCode !== 0) {
      return {
        ...base,
        ok: false,
        error: `${entry.name} exited with code ${state.exitCode}.`,
      };
    }
  }
  return base;
}

/** Read the best icon file for an `Icon=` value as base64. */
export async function readDesktopAppIcon(
  deps: DesktopAppsDeps,
  icon: string,
): Promise<DesktopAppIcon | null> {
  const script = buildIconLookupScript(icon);
  if (!script) {
    return null;
  }

  const lookup = await deps.exec(script, EXEC_TIMEOUT_SEC);
  const candidates = lookup.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const best = pickBestIcon(candidates);
  const mime = best ? iconMimeType(best) : null;
  if (!best || !mime) {
    return null;
  }

  const quoted = `'${best.replace(/'/g, `'\\''`)}'`;
  const read = await deps.exec(
    `[ "$(wc -c < ${quoted})" -le ${MAX_ICON_BYTES} ] && base64 ${quoted} | tr -d '\\n'`,
    EXEC_TIMEOUT_SEC,
  );
  const base64 = read.stdout.replace(/\s+/g, "");
  if (read.exitCode !== 0 || !base64) {
    return null;
  }
  return { path: best, mime, base64 };
}

// ── Real-VM wiring ──────────────────────────────────────────────────────

export function parseAllowListConfig(raw: unknown): string[] {
  if (typeof raw !== "string" || !raw.trim()) {
    return [];
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error("Stored VM launcher allowList is invalid JSON.", {
      cause: err,
    });
  }
  if (
    !Array.isArray(parsed) ||
    parsed.some((value) => typeof value !== "string")
  ) {
    throw new Error("Stored VM launcher allowList must be a string array.");
  }
  return parsed.map((value) => value.trim()).filter(Boolean);
}

export async function createVMDesktopAppsDeps(
  db: ShadowClawDatabase,
): Promise<DesktopAppsDeps> {
  return {
    exec: (command, timeoutSec) => executeInVMRaw(command, timeoutSec),
    getAllowList: async () =>
      parseAllowListConfig(
        await getConfig(db, CONFIG_KEYS.VM_LAUNCHER_ALLOW_LIST),
      ),
    terminal: {
      isActive: () => isTerminalSessionActive(),
      send: (data) => sendToActiveTerminalSession(data),
    },
  };
}
