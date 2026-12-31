/**
 * ARIA-compliant native `<dialog>` prompt for entering an optional room passphrase.
 *
 * Uses `showModal()` for native focus trapping and Escape handling, explicit
 * `<label for>` association, `autocomplete="current-password"`, and an accessible
 * Show/Hide toggle button with `aria-pressed`. Degrades gracefully to `null`
 * when `<dialog>` / DOM APIs are unavailable.
 */

export interface PassphraseDialogOptions {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
}

export async function requestPassphraseDialog(
  doc: Document | undefined,
  shadow: ShadowRoot | null,
  options: PassphraseDialogOptions,
): Promise<string | null> {
  if (!doc || !shadow || typeof doc.createElement !== "function") {
    return null;
  }

  const dialog = doc.createElement("dialog");
  dialog.className = "app-dialog app-dialog--passphrase";
  dialog.setAttribute("aria-labelledby", "sc-pw-dialog-title");
  dialog.setAttribute("aria-describedby", "sc-pw-dialog-msg");

  const form = doc.createElement("form");
  form.method = "dialog";
  form.style.display = "flex";
  form.style.flexDirection = "column";
  form.style.gap = "0.75rem";

  const titleEl = doc.createElement("h2");
  titleEl.id = "sc-pw-dialog-title";
  titleEl.className = "app-dialog__title";
  titleEl.textContent = options.title;

  const msgEl = doc.createElement("p");
  msgEl.id = "sc-pw-dialog-msg";
  msgEl.className = "app-dialog__message";
  msgEl.textContent = options.message;

  const label = doc.createElement("label");
  label.setAttribute("for", "sc-pw-dialog-input");
  label.textContent = "Room password";

  const row = doc.createElement("div");
  row.style.display = "flex";
  row.style.gap = "0.5rem";
  row.style.alignItems = "center";

  const input = doc.createElement("input");
  input.id = "sc-pw-dialog-input";
  input.type = "password";
  input.autocomplete = "current-password";
  input.required = true;
  input.style.flex = "1";
  input.style.minHeight = "44px";
  input.style.padding = "0.5rem 0.75rem";

  const toggleBtn = doc.createElement("button");
  toggleBtn.type = "button";
  toggleBtn.setAttribute("aria-pressed", "false");
  toggleBtn.setAttribute("aria-label", "Show password");
  toggleBtn.style.minHeight = "44px";
  toggleBtn.style.padding = "0.5rem 0.75rem";
  toggleBtn.textContent = "Show";
  toggleBtn.addEventListener("click", () => {
    const showing = input.type === "text";
    input.type = showing ? "password" : "text";
    toggleBtn.setAttribute("aria-pressed", String(!showing));
    toggleBtn.setAttribute(
      "aria-label",
      showing ? "Show password" : "Hide password",
    );
    toggleBtn.textContent = showing ? "Show" : "Hide";
  });

  row.appendChild(input);
  row.appendChild(toggleBtn);

  const actions = doc.createElement("div");
  actions.className = "app-dialog__actions";
  actions.style.display = "flex";
  actions.style.gap = "0.5rem";
  actions.style.justifyContent = "flex-end";

  const cancelBtn = doc.createElement("button");
  cancelBtn.type = "button";
  cancelBtn.className = "app-dialog__btn app-dialog__btn--cancel";
  cancelBtn.style.minHeight = "44px";
  cancelBtn.textContent = options.cancelLabel || "Cancel";

  const confirmBtn = doc.createElement("button");
  confirmBtn.type = "submit";
  confirmBtn.className = "app-dialog__btn app-dialog__btn--confirm";
  confirmBtn.style.minHeight = "44px";
  confirmBtn.textContent = options.confirmLabel || "Unlock & Join";

  actions.appendChild(cancelBtn);
  actions.appendChild(confirmBtn);

  form.appendChild(titleEl);
  form.appendChild(msgEl);
  form.appendChild(label);
  form.appendChild(row);
  form.appendChild(actions);
  dialog.appendChild(form);
  shadow.appendChild(dialog);

  return new Promise<string | null>((resolve) => {
    let settled = false;
    const finish = (value: string | null) => {
      if (settled) {
        return;
      }
      settled = true;
      if (dialog.open && typeof dialog.close === "function") {
        dialog.close();
      }
      dialog.remove();
      resolve(value);
    };

    cancelBtn.addEventListener("click", () => finish(null));
    dialog.addEventListener("cancel", () => finish(null));
    form.addEventListener("submit", (ev) => {
      ev.preventDefault();
      finish(input.value);
    });

    if (typeof dialog.showModal === "function") {
      dialog.showModal();
      input.focus();
    } else {
      finish(null);
    }
  });
}
