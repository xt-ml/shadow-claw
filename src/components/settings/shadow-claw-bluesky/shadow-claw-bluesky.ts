import { getDb } from "../../../db/db.js";
import type { ShadowClawDatabase } from "../../../db/types.js";
import { decryptValue, encryptValue } from "../../../security/crypto.js";
import { createBlueskySession } from "../../../subsystems/bluesky/client.js";
import {
  bindBlueskyCredentialRef,
  deleteBlueskyConnection,
  listBlueskyConnections,
  upsertBlueskyConnection,
  type BlueskyConnectionRecord,
} from "../../../subsystems/bluesky/connections.js";
import { showError, showSuccess } from "../../../ui/toast.js";
import {
  DEFAULT_BLUESKY_APPVIEW_URL,
  DEFAULT_BLUESKY_PDS_URL,
  isBlueskySiteEnabled,
  normalizeBlueskyHandle,
  normalizeBlueskyServiceUrl,
  normalizeBlueskySiteConfig,
} from "../../../utils/bluesky-config.js";
import { getSiteConfig } from "../../../utils/site-config.js";

import ShadowClawElement, { defineElement } from "../../shadow-claw-element.js";
import shadowClawBlueskyStyles from "./shadow-claw-bluesky.css" with { type: "css" };
import shadowClawBlueskyTemplate from "./shadow-claw-bluesky.html" with { type: "html" };

const elementName = "shadow-claw-bluesky";

export class ShadowClawBluesky extends ShadowClawElement {
  static styles = shadowClawBlueskyStyles;
  static template = shadowClawBlueskyTemplate;

  connections: BlueskyConnectionRecord[] = [];
  db: ShadowClawDatabase | null = null;
  editingConnectionId: string | null = null;

  async connectedCallback(): Promise<void> {
    this.db = await getDb();
    this.bindEventListeners();
    await this.reload();
  }

  bindEventListeners(): void {
    const root = this.shadowRoot;
    if (!root) {
      return;
    }

    root
      .querySelector('[data-action="add-connection"]')
      ?.addEventListener("click", () => this.showForm(null));
  }

  async reload(): Promise<void> {
    this.renderSiteIdentity();
    if (!this.db) {
      return;
    }
    this.connections = await listBlueskyConnections(this.db);
    this.renderConnectionList();
  }

  renderSiteIdentity(): void {
    const card = this.shadowRoot?.querySelector(
      '[data-region="site-identity"]',
    );
    if (!card) {
      return;
    }
    card.replaceChildren();

    const siteConfig = getSiteConfig();
    const title = document.createElement("div");
    title.className = "site-identity-title";

    const meta = document.createElement("div");
    meta.className = "site-identity-meta";

    if (!isBlueskySiteEnabled(siteConfig)) {
      title.textContent = "Site-level Bluesky integration is disabled";
      const hint = document.createElement("span");
      hint.textContent =
        'Add "bluesky": { "enabled": true, "handle": "example.com" } to shadow-claw.config.json to opt in.';
      meta.appendChild(hint);
    } else {
      const normalized = normalizeBlueskySiteConfig(siteConfig?.bluesky);
      title.textContent = "Site Identity (from shadow-claw.config.json)";

      const handleLine = document.createElement("span");
      handleLine.textContent = `Handle: ${normalized.handle || "(not set)"}`;
      meta.appendChild(handleLine);

      const didLine = document.createElement("span");
      didLine.textContent = normalized.did
        ? `DID: ${normalized.did}`
        : "DID: not configured — set bluesky.did or BLUESKY_DID";
      meta.appendChild(didLine);

      const verifyLine = document.createElement("span");
      verifyLine.textContent = `/.well-known/atproto-did: ${
        !normalized.emitAtprotoDid
          ? "disabled"
          : normalized.did
            ? "ready to emit"
            : "waiting for DID"
      }`;
      meta.appendChild(verifyLine);

      const commentsLine = document.createElement("span");
      commentsLine.textContent = `Comments embed: ${
        normalized.comments.enabled
          ? normalized.comments.autoAppend
            ? "enabled (auto-append)"
            : "enabled (explicit tag)"
          : "disabled"
      }`;
      meta.appendChild(commentsLine);
    }

    card.append(title, meta);
  }

  renderConnectionList(): void {
    const list = this.shadowRoot?.querySelector(
      '[data-region="connection-list"]',
    );
    if (!list) {
      return;
    }
    list.replaceChildren();

    if (!this.connections.length) {
      const empty = document.createElement("div");
      empty.className = "empty";
      empty.textContent =
        "No Bluesky accounts configured. Click + Add Bluesky Account to start.";
      list.append(empty);
      return;
    }

    const fragment = document.createDocumentFragment();
    for (const connection of this.connections) {
      const card = document.createElement("article");
      card.className = "connection-card";

      const header = document.createElement("div");
      header.className = "connection-card__header";

      const title = document.createElement("span");
      title.className = "connection-card__title";
      title.textContent = connection.label;

      const badge = document.createElement("span");
      badge.className = "connection-card__badge";
      badge.textContent = connection.enabled ? "Enabled" : "Disabled";

      header.append(title, badge);

      const meta = document.createElement("div");
      meta.className = "connection-card__meta";
      const handle =
        String(connection.config.handle || "") ||
        connection.credentialRef?.username ||
        "(unset)";
      const did = String(connection.config.did || "") || "(unset)";
      const pds = String(connection.config.pdsUrl || DEFAULT_BLUESKY_PDS_URL);
      meta.textContent = `Handle: ${handle} · DID: ${did} · PDS: ${pds} · App password: ${connection.credentialRef?.encryptedSecret ? "saved" : "not set"}`;

      const actions = document.createElement("div");
      actions.className = "connection-card__actions";

      const testBtn = document.createElement("button");
      testBtn.type = "button";
      testBtn.textContent = "Test Connection";
      testBtn.addEventListener("click", () => {
        void this.testConnection(connection);
      });

      const editBtn = document.createElement("button");
      editBtn.type = "button";
      editBtn.textContent = "Edit";
      editBtn.addEventListener("click", () => this.showForm(connection));

      const toggleBtn = document.createElement("button");
      toggleBtn.type = "button";
      toggleBtn.textContent = connection.enabled ? "Disable" : "Enable";
      toggleBtn.addEventListener("click", () => {
        void this.toggleConnection(connection);
      });

      const deleteBtn = document.createElement("button");
      deleteBtn.type = "button";
      deleteBtn.className = "danger";
      deleteBtn.textContent = "Delete";
      deleteBtn.addEventListener("click", () => {
        void this.removeConnection(connection);
      });

      actions.append(testBtn, editBtn, toggleBtn, deleteBtn);
      card.append(header, meta, actions);
      fragment.appendChild(card);
    }

    list.append(fragment);
  }

  private createFormRow(
    id: string,
    labelText: string,
    options: {
      value?: string;
      placeholder?: string;
      type?: string;
      autocomplete?: AutoFill;
    } = {},
  ): { row: HTMLDivElement; input: HTMLInputElement } {
    const row = document.createElement("div");
    row.className = "form-row";
    const label = document.createElement("label");
    label.htmlFor = id;
    label.textContent = labelText;
    const input = document.createElement("input");
    input.id = id;
    input.type = options.type || "text";
    input.value = options.value || "";
    input.placeholder = options.placeholder || "";
    if (options.autocomplete) {
      input.autocomplete = options.autocomplete;
    }
    row.append(label, input);
    return { row, input };
  }

  showForm(existing: BlueskyConnectionRecord | null): void {
    const slot = this.shadowRoot?.querySelector(
      '[data-region="connection-form"]',
    ) as HTMLElement | null;
    if (!slot) {
      return;
    }

    this.editingConnectionId = existing?.id || null;
    slot.replaceChildren();
    slot.hidden = false;

    const heading = document.createElement("h4");
    heading.textContent = existing
      ? `Edit ${existing.label}`
      : "Add Bluesky Account";
    slot.appendChild(heading);

    const siteCfg = normalizeBlueskySiteConfig(getSiteConfig()?.bluesky);
    const labelField = this.createFormRow("bsky-label", "Label", {
      value: existing?.label || siteCfg.handle || "",
      placeholder: "infinitym.ca",
    });
    const handleField = this.createFormRow("bsky-handle", "Handle", {
      value:
        String(existing?.config.handle || "") ||
        existing?.credentialRef?.username ||
        siteCfg.handle ||
        "",
      placeholder: "infinitym.ca or alice.bsky.social",
    });
    const pdsField = this.createFormRow("bsky-pds-url", "PDS URL", {
      value: String(
        existing?.config.pdsUrl || siteCfg.pdsUrl || DEFAULT_BLUESKY_PDS_URL,
      ),
      placeholder: DEFAULT_BLUESKY_PDS_URL,
    });
    const appViewField = this.createFormRow("bsky-appview-url", "AppView URL", {
      value: String(
        existing?.config.appViewUrl ||
          siteCfg.appViewUrl ||
          DEFAULT_BLUESKY_APPVIEW_URL,
      ),
      placeholder: DEFAULT_BLUESKY_APPVIEW_URL,
    });
    const didField = this.createFormRow("bsky-did", "DID (optional)", {
      value: String(existing?.config.did || siteCfg.did || ""),
      placeholder: "did:plc:...",
    });
    const passwordField = this.createFormRow(
      "bsky-app-password",
      "App Password",
      {
        type: "password",
        placeholder: existing?.credentialRef?.encryptedSecret
          ? "Leave blank to keep saved password"
          : "xxxx-xxxx-xxxx-xxxx",
        autocomplete: "new-password",
      },
    );

    const actions = document.createElement("div");
    actions.className = "form-actions";

    const saveBtn = document.createElement("button");
    saveBtn.type = "button";
    saveBtn.dataset.action = "save-connection";
    saveBtn.textContent = existing ? "Save Changes" : "Save Account";
    saveBtn.addEventListener("click", () => {
      void this.saveForm({
        label: labelField.input.value,
        handle: handleField.input.value,
        pdsUrl: pdsField.input.value,
        appViewUrl: appViewField.input.value,
        did: didField.input.value,
        appPassword: passwordField.input.value,
      });
    });

    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.dataset.action = "cancel-form";
    cancelBtn.textContent = "Cancel";
    cancelBtn.addEventListener("click", () => this.hideForm());

    actions.append(saveBtn, cancelBtn);
    slot.append(
      labelField.row,
      handleField.row,
      pdsField.row,
      appViewField.row,
      didField.row,
      passwordField.row,
      actions,
    );
  }

  hideForm(): void {
    this.editingConnectionId = null;
    const slot = this.shadowRoot?.querySelector(
      '[data-region="connection-form"]',
    ) as HTMLElement | null;
    if (slot) {
      slot.hidden = true;
      slot.replaceChildren();
    }
  }

  async saveForm(values: {
    label: string;
    handle: string;
    pdsUrl: string;
    appViewUrl: string;
    did: string;
    appPassword: string;
  }): Promise<void> {
    if (!this.db) {
      return;
    }

    const label = values.label.trim() || values.handle.trim();
    if (!label) {
      showError("Please enter a label or handle.", 4000);
      return;
    }

    const handle = normalizeBlueskyHandle(values.handle);
    const pdsUrl = normalizeBlueskyServiceUrl(
      values.pdsUrl,
      DEFAULT_BLUESKY_PDS_URL,
    );
    const appViewUrl = normalizeBlueskyServiceUrl(
      values.appViewUrl,
      DEFAULT_BLUESKY_APPVIEW_URL,
    );
    const did = values.did.trim();

    try {
      const saved = await upsertBlueskyConnection(this.db, {
        id: this.editingConnectionId || undefined,
        label,
        pluginId: "atproto",
        config: {
          handle,
          pdsUrl,
          appViewUrl,
          ...(did ? { did } : {}),
        },
      });

      const appPassword = values.appPassword.trim();
      if (appPassword) {
        const encryptedSecret = await encryptValue(appPassword);
        if (!encryptedSecret) {
          throw new Error("Failed to encrypt app password.");
        }
        await bindBlueskyCredentialRef(this.db, saved.id, {
          serviceType: "http_api",
          authType: "basic_userpass",
          username: handle || saved.credentialRef?.username || undefined,
          encryptedSecret,
        });
      } else if (handle && saved.credentialRef) {
        await bindBlueskyCredentialRef(this.db, saved.id, {
          ...saved.credentialRef,
          username: handle,
        });
      }

      this.hideForm();
      await this.reload();
      showSuccess(`Saved Bluesky account "${saved.label}".`, 3000);
    } catch (err: any) {
      showError(err?.message || "Failed to save Bluesky account.", 5000);
    }
  }

  async toggleConnection(connection: BlueskyConnectionRecord): Promise<void> {
    if (!this.db) {
      return;
    }
    try {
      await upsertBlueskyConnection(this.db, {
        id: connection.id,
        label: connection.label,
        pluginId: connection.pluginId,
        enabled: !connection.enabled,
      });
      await this.reload();
    } catch (err: any) {
      showError(err?.message || "Failed to update connection.", 4000);
    }
  }

  async removeConnection(connection: BlueskyConnectionRecord): Promise<void> {
    if (!this.db) {
      return;
    }
    try {
      await deleteBlueskyConnection(this.db, connection.id);
      await this.reload();
      showSuccess(`Deleted Bluesky account "${connection.label}".`, 3000);
    } catch (err: any) {
      showError(err?.message || "Failed to delete connection.", 4000);
    }
  }

  async testConnection(connection: BlueskyConnectionRecord): Promise<void> {
    if (!this.db) {
      return;
    }
    const identifier =
      String(connection.config.handle || "") ||
      connection.credentialRef?.username ||
      "";
    const encrypted = connection.credentialRef?.encryptedSecret;
    if (!identifier || !encrypted) {
      showError(
        "Handle and saved app password are required to test the connection.",
        4500,
      );
      return;
    }

    try {
      const password = await decryptValue(encrypted);
      if (!password) {
        showError("Could not decrypt saved app password.", 4500);
        return;
      }
      const pdsUrl = normalizeBlueskyServiceUrl(
        String(connection.config.pdsUrl || ""),
        DEFAULT_BLUESKY_PDS_URL,
      );
      const session = await createBlueskySession({
        pdsUrl,
        identifier,
        password,
      });

      if (!connection.config.did && session.did) {
        await upsertBlueskyConnection(this.db, {
          id: connection.id,
          label: connection.label,
          pluginId: connection.pluginId,
          config: {
            ...connection.config,
            handle: session.handle || identifier,
            did: session.did,
          },
        });
        await this.reload();
      }

      showSuccess(`Verified @${session.handle} (${session.did})`, 4500);
    } catch (err: any) {
      showError(err?.message || "Bluesky connection test failed.", 5000);
    }
  }
}

defineElement(elementName, ShadowClawBluesky);
