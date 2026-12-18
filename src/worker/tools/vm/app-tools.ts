import { isHeadlessMode } from "../../../config/headless.js";
import type { ShadowClawDatabase } from "../../../db/types.js";
import {
  createVMDesktopAppsDeps,
  launchDesktopApp,
  listDesktopApps,
} from "../../../shell/desktop-apps.js";

const HEADLESS_ERROR =
  "Error: desktop app launching requires a browser WebVM and is unavailable in headless mode.";

/**
 * `vm_list_apps`: enumerate `.desktop` applications installed in the WebVM.
 */
export async function executeVmListApps(
  db: ShadowClawDatabase,
): Promise<string> {
  if (isHeadlessMode()) {
    return HEADLESS_ERROR;
  }
  try {
    const apps = await listDesktopApps(await createVMDesktopAppsDeps(db));
    return JSON.stringify({ apps, count: apps.length }, null, 2);
  } catch (err) {
    return `Error: ${err instanceof Error ? err.message : String(err)}`;
  }
}

/**
 * `vm_launch_app`: launch a `.desktop` application by id in the WebVM.
 */
export async function executeVmLaunchApp(
  db: ShadowClawDatabase,
  input: Record<string, any>,
): Promise<string> {
  if (isHeadlessMode()) {
    return HEADLESS_ERROR;
  }
  const id = typeof input?.id === "string" ? input.id.trim() : "";
  if (!id) {
    return 'Error: id is required (a `.desktop` id from vm_list_apps, e.g. "freecell.desktop").';
  }
  try {
    const result = await launchDesktopApp(
      await createVMDesktopAppsDeps(db),
      id,
    );
    return JSON.stringify(result, null, 2);
  } catch (err) {
    return `Error: ${err instanceof Error ? err.message : String(err)}`;
  }
}
