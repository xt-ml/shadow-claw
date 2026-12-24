import {
  CONFIG_KEYS,
  type AuthType,
  type ServiceType,
} from "../../config/config.js";
import { getConfig } from "../../db/get-config.js";
import { setConfig } from "../../db/set-config.js";
import { ulid } from "../../utils/ulid.js";

import { getBlueskyPluginManifest } from "./catalog.js";

import type { ShadowClawDatabase } from "../../db/types.js";

export interface BlueskyCredentialRef {
  serviceType: ServiceType;
  authType: AuthType;
  providerId?: string;
  accountId?: string;
  username?: string;
  headerName?: string;
  encryptedSecret?: string;
}

export interface BlueskyConnectionRecord {
  id: string;
  label: string;
  pluginId: string;
  enabled: boolean;
  config: Record<string, unknown>;
  credentialRef: BlueskyCredentialRef | null;
  createdAt: number;
  updatedAt: number;
}

export interface UpsertBlueskyConnectionInput {
  id?: string;
  label: string;
  pluginId?: string;
  enabled?: boolean;
  config?: Record<string, unknown>;
}

function normalizeCredentialRef(value: unknown): BlueskyCredentialRef | null {
  if (!value || typeof value !== "object") {
    return null;
  }

  const candidate = value as BlueskyCredentialRef;
  if (!candidate.serviceType || !candidate.authType) {
    return null;
  }

  return {
    serviceType: candidate.serviceType,
    authType: candidate.authType,
    providerId: candidate.providerId || undefined,
    accountId: candidate.accountId || undefined,
    username: candidate.username || undefined,
    headerName: candidate.headerName || undefined,
    encryptedSecret: candidate.encryptedSecret || undefined,
  };
}

function normalizeConnection(value: unknown): BlueskyConnectionRecord | null {
  if (!value || typeof value !== "object") {
    return null;
  }

  const candidate = value as Partial<BlueskyConnectionRecord>;
  if (
    !candidate.id ||
    !candidate.label ||
    !candidate.pluginId ||
    typeof candidate.enabled !== "boolean" ||
    typeof candidate.createdAt !== "number" ||
    typeof candidate.updatedAt !== "number"
  ) {
    return null;
  }

  if (!getBlueskyPluginManifest(candidate.pluginId)) {
    return null;
  }

  return {
    id: candidate.id,
    label: candidate.label,
    pluginId: candidate.pluginId,
    enabled: candidate.enabled,
    config:
      candidate.config && typeof candidate.config === "object"
        ? { ...candidate.config }
        : {},
    credentialRef: normalizeCredentialRef(candidate.credentialRef),
    createdAt: candidate.createdAt,
    updatedAt: candidate.updatedAt,
  };
}

async function loadConnections(
  db: ShadowClawDatabase,
): Promise<BlueskyConnectionRecord[]> {
  const raw = await getConfig(db, CONFIG_KEYS.INTEGRATION_CONNECTIONS);
  if (!Array.isArray(raw)) {
    return [];
  }

  const normalized: BlueskyConnectionRecord[] = [];
  for (const item of raw) {
    const record = normalizeConnection(item);
    if (record) {
      normalized.push(record);
    }
  }

  return normalized;
}

async function saveConnections(
  db: ShadowClawDatabase,
  records: BlueskyConnectionRecord[],
): Promise<void> {
  const raw = await getConfig(db, CONFIG_KEYS.INTEGRATION_CONNECTIONS);
  const preservedOtherRecords = Array.isArray(raw)
    ? raw.filter(
        (item) =>
          !item ||
          typeof item !== "object" ||
          !getBlueskyPluginManifest(String((item as any).pluginId || "")),
      )
    : [];

  await setConfig(db, CONFIG_KEYS.INTEGRATION_CONNECTIONS, [
    ...preservedOtherRecords,
    ...records,
  ]);
}

export async function listBlueskyConnections(
  db: ShadowClawDatabase,
): Promise<BlueskyConnectionRecord[]> {
  return loadConnections(db);
}

export async function getBlueskyConnection(
  db: ShadowClawDatabase,
  id: string,
): Promise<BlueskyConnectionRecord | null> {
  if (!id) {
    return null;
  }

  const records = await loadConnections(db);

  return (
    records.find((record) => record.id === id) ||
    records.find((record) => record.label.toLowerCase() === id.toLowerCase()) ||
    null
  );
}

export async function upsertBlueskyConnection(
  db: ShadowClawDatabase,
  input: UpsertBlueskyConnectionInput,
): Promise<BlueskyConnectionRecord> {
  if (!input.label?.trim()) {
    throw new Error("Bluesky connection label is required");
  }

  const pluginId = input.pluginId || "atproto";
  const plugin = getBlueskyPluginManifest(pluginId);
  if (!plugin) {
    throw new Error(`Unknown Bluesky plugin: ${pluginId}`);
  }

  const records = await loadConnections(db);
  const now = Date.now();

  if (input.id) {
    const idx = records.findIndex((record) => record.id === input.id);
    if (idx !== -1) {
      const existing = records[idx];
      const updated: BlueskyConnectionRecord = {
        ...existing,
        label: input.label.trim(),
        pluginId: plugin.id,
        enabled: input.enabled ?? existing.enabled,
        config: input.config ? { ...input.config } : existing.config,
        updatedAt: now,
      };
      records[idx] = updated;
      await saveConnections(db, records);

      return updated;
    }
  }

  const created: BlueskyConnectionRecord = {
    id: input.id || ulid(),
    label: input.label.trim(),
    pluginId: plugin.id,
    enabled: input.enabled ?? true,
    config: input.config ? { ...input.config } : {},
    credentialRef: null,
    createdAt: now,
    updatedAt: now,
  };
  records.push(created);
  await saveConnections(db, records);

  return created;
}

export async function bindBlueskyCredentialRef(
  db: ShadowClawDatabase,
  connectionId: string,
  credentialRef: BlueskyCredentialRef | null,
): Promise<BlueskyConnectionRecord | null> {
  if (!connectionId) {
    return null;
  }

  const records = await loadConnections(db);
  const idx = records.findIndex((record) => record.id === connectionId);
  if (idx === -1) {
    return null;
  }

  const current = records[idx];
  const updated: BlueskyConnectionRecord = {
    ...current,
    credentialRef: credentialRef ? normalizeCredentialRef(credentialRef) : null,
    updatedAt: Date.now(),
  };

  records[idx] = updated;
  await saveConnections(db, records);

  return updated;
}

export async function deleteBlueskyConnection(
  db: ShadowClawDatabase,
  id: string,
): Promise<boolean> {
  if (!id) {
    return false;
  }

  const records = await loadConnections(db);
  const next = records.filter((record) => record.id !== id);
  if (next.length === records.length) {
    return false;
  }

  await saveConnections(db, next);

  return true;
}
