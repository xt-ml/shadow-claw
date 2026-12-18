import type { ShadowClawDatabase } from "../../db/types.js";
import {
  createVMDesktopAppsDeps,
  launchDesktopApp,
  listDesktopApps,
  readDesktopAppIcon,
  type DesktopAppsDeps,
} from "../../shell/desktop-apps.js";

export interface VMAppsRequestPayload {
  action?: unknown;
  id?: unknown;
  icon?: unknown;
}

/**
 * Serve a UI `vm-apps-request` (`list` | `launch` | `icon`) against the
 * running VM. Throws for unknown actions; resolves with the JSON-safe result.
 */
export async function handleVMAppsRequest(
  db: ShadowClawDatabase,
  payload: VMAppsRequestPayload | null | undefined,
  depsOverride?: DesktopAppsDeps,
): Promise<unknown> {
  const action = payload?.action;
  const deps = depsOverride ?? (await createVMDesktopAppsDeps(db));

  switch (action) {
    case "list":
      return await listDesktopApps(deps);
    case "launch":
      return await launchDesktopApp(
        deps,
        typeof payload?.id === "string" ? payload.id : "",
      );
    case "icon":
      return await readDesktopAppIcon(
        deps,
        typeof payload?.icon === "string" ? payload.icon : "",
      );
    default:
      throw new Error(`Unknown vm-apps action: ${String(action)}`);
  }
}
