import type { ShadowClawDatabase } from "../../../../db/types.js";
import { decryptValue } from "../../../../security/crypto.js";
import {
  getBlueskyConnection,
  listBlueskyConnections,
  type BlueskyConnectionRecord,
} from "../../../../subsystems/bluesky/connections.js";
import {
  DEFAULT_BLUESKY_APPVIEW_URL,
  DEFAULT_BLUESKY_PDS_URL,
  normalizeBlueskyServiceUrl,
} from "../../../../utils/bluesky-config.js";

export interface ResolvedBlueskyAuth {
  pdsUrl: string;
  appViewUrl: string;
  identifier: string;
  password: string;
  did?: string;
  connectionId?: string;
}

export interface ResolveBlueskyAuthDeps {
  decryptValueImpl?: (value: string) => Promise<string>;
  getConnectionImpl?: typeof getBlueskyConnection;
  listConnectionsImpl?: typeof listBlueskyConnections;
  env?: Record<string, string | undefined>;
}

function readEnv(
  deps: ResolveBlueskyAuthDeps | undefined,
): Record<string, string | undefined> {
  if (deps?.env) {
    return deps.env;
  }
  if (typeof process !== "undefined" && process.env) {
    return process.env;
  }
  return {};
}

function strField(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * Resolves AT Protocol authentication settings from:
 * 1. Explicit tool input (`handle`/`identifier` + `app_password`/`password`)
 * 2. Stored `atproto` connection in `INTEGRATION_CONNECTIONS` (decrypting stored secret)
 * 3. Headless/Node environment variables (`BLUESKY_*` / `BSKY_*`)
 */
export async function resolveBlueskyAuth(
  db: ShadowClawDatabase,
  input: Record<string, unknown>,
  deps?: ResolveBlueskyAuthDeps,
): Promise<ResolvedBlueskyAuth | string> {
  const decryptFn = deps?.decryptValueImpl || decryptValue;
  const getConn = deps?.getConnectionImpl || getBlueskyConnection;
  const listConns = deps?.listConnectionsImpl || listBlueskyConnections;
  const env = readEnv(deps);

  const envHandle = strField(env.BLUESKY_HANDLE) || strField(env.BSKY_HANDLE);
  const envPassword =
    strField(env.BLUESKY_APP_PASSWORD) || strField(env.BSKY_APP_PASSWORD);
  const envPdsUrl = strField(env.BLUESKY_PDS_URL) || strField(env.BSKY_PDS_URL);
  const envAppViewUrl =
    strField(env.BLUESKY_APPVIEW_URL) || strField(env.BSKY_APPVIEW_URL);
  const envDid = strField(env.BLUESKY_DID) || strField(env.BSKY_DID);

  const explicitIdentifier = (
    strField(input.identifier) || strField(input.handle)
  ).replace(/^@+/, "");
  const explicitPassword =
    strField(input.app_password) || strField(input.password);
  const explicitPdsUrl = strField(input.pds_url) || strField(input.pdsUrl);
  const explicitAppViewUrl =
    strField(input.app_view_url) || strField(input.appViewUrl);
  const explicitDid = strField(input.did);
  const connectionId = strField(input.connection_id);

  // 1. Explicit input overrides everything when both identifier and password are provided.
  if (explicitIdentifier && explicitPassword) {
    return {
      pdsUrl: normalizeBlueskyServiceUrl(
        explicitPdsUrl || envPdsUrl,
        DEFAULT_BLUESKY_PDS_URL,
      ),
      appViewUrl: normalizeBlueskyServiceUrl(
        explicitAppViewUrl || envAppViewUrl,
        DEFAULT_BLUESKY_APPVIEW_URL,
      ),
      identifier: explicitIdentifier,
      password: explicitPassword,
      did: explicitDid || envDid || undefined,
    };
  }

  // 2. Stored integration connection
  let connection: BlueskyConnectionRecord | null = null;
  if (connectionId) {
    connection = await getConn(db, connectionId);
    if (!connection) {
      return `Error: Bluesky connection "${connectionId}" not found.`;
    }
    if (!connection.enabled) {
      return `Error: Bluesky connection "${connection.label}" is disabled.`;
    }
  } else {
    const enabled = (await listConns(db)).filter((c) => c.enabled);
    if (enabled.length === 1) {
      connection = enabled[0];
    } else if (enabled.length > 1) {
      return "Error: Multiple enabled Bluesky connections exist. Specify connection_id.";
    }
  }

  if (connection) {
    const identifier = (
      explicitIdentifier ||
      strField(connection.credentialRef?.username) ||
      strField(connection.config.handle) ||
      strField(connection.config.did) ||
      envHandle
    ).replace(/^@+/, "");

    let password = explicitPassword;
    if (!password && connection.credentialRef?.encryptedSecret) {
      password =
        (await decryptFn(connection.credentialRef.encryptedSecret)) || "";
    }
    if (!password) {
      password = envPassword;
    }

    if (!identifier || !password) {
      return `Error: Bluesky connection "${connection.label}" is missing handle or app password credentials.`;
    }

    return {
      pdsUrl: normalizeBlueskyServiceUrl(
        explicitPdsUrl || strField(connection.config.pdsUrl) || envPdsUrl,
        DEFAULT_BLUESKY_PDS_URL,
      ),
      appViewUrl: normalizeBlueskyServiceUrl(
        explicitAppViewUrl ||
          strField(connection.config.appViewUrl) ||
          envAppViewUrl,
        DEFAULT_BLUESKY_APPVIEW_URL,
      ),
      identifier,
      password,
      did:
        explicitDid || strField(connection.config.did) || envDid || undefined,
      connectionId: connection.id,
    };
  }

  // 3. Headless/Node environment fallback
  const fallbackIdentifier = (explicitIdentifier || envHandle).replace(
    /^@+/,
    "",
  );
  const fallbackPassword = explicitPassword || envPassword;
  if (fallbackIdentifier && fallbackPassword) {
    return {
      pdsUrl: normalizeBlueskyServiceUrl(
        explicitPdsUrl || envPdsUrl,
        DEFAULT_BLUESKY_PDS_URL,
      ),
      appViewUrl: normalizeBlueskyServiceUrl(
        explicitAppViewUrl || envAppViewUrl,
        DEFAULT_BLUESKY_APPVIEW_URL,
      ),
      identifier: fallbackIdentifier,
      password: fallbackPassword,
      did: explicitDid || envDid || undefined,
    };
  }

  return "Error: Bluesky credentials not configured. Add an account in Settings → Integrations → Bluesky, pass handle/app_password, or set BLUESKY_HANDLE and BLUESKY_APP_PASSWORD.";
}
