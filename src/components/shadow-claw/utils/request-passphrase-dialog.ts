/**
 * ARIA-compliant native `<dialog>` prompt for entering an optional connection or room passphrase.
 *
 * Uses `showModal()` for native focus trapping and Escape handling, explicit
 * `<label for>` association, `autocomplete="current-password"`, `autofocus`, and an
 * accessible Show/Hide toggle button with `aria-pressed`. Degrades gracefully to `null`
 * when `<dialog>` / DOM APIs are unavailable.
 */

export interface PassphraseDialogOptions {
  title: string;
  message: string;
  label?: string;
  placeholder?: string;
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

  for (const existing of shadow.querySelectorAll(".app-dialog--passphrase")) {
    existing.remove();
  }

  const dialog = doc.createElement("dialog");
  dialog.className = "app-dialog app-dialog--passphrase";
  dialog.setAttribute("aria-labelledby", "sc-pw-dialog-title");
  dialog.setAttribute("aria-describedby", "sc-pw-dialog-msg");

  const form = doc.createElement("form");
  form.method = "dialog";
  form.className = "app-passphrase-dialog__form";

  const titleEl = doc.createElement("h2");
  titleEl.id = "sc-pw-dialog-title";
  titleEl.className = "app-dialog__title";
  titleEl.textContent = options.title;

  const msgEl = doc.createElement("p");
  msgEl.id = "sc-pw-dialog-msg";
  msgEl.className = "app-dialog__message";
  msgEl.textContent = options.message;

  const field = doc.createElement("div");
  field.className = "app-passphrase-dialog__field";

  const label = doc.createElement("label");
  label.className = "app-passphrase-dialog__label";
  label.setAttribute("for", "sc-pw-dialog-input");
  label.textContent = options.label || "Password";

  const row = doc.createElement("div");
  row.className = "app-passphrase-dialog__input-row";

  const input = doc.createElement("input");
  input.id = "sc-pw-dialog-input";
  input.className = "app-prompt-dialog__input app-passphrase-dialog__input";
  input.type = "password";
  input.autocomplete = "current-password";
  input.required = true;
  input.autofocus = true;
  if (options.placeholder) {
    input.placeholder = options.placeholder;
  }

  const toggleBtn = doc.createElement("button");
  toggleBtn.type = "button";
  toggleBtn.className =
    "app-dialog__btn app-dialog__btn--cancel app-passphrase-dialog__toggle";
  toggleBtn.setAttribute("aria-pressed", "false");
  toggleBtn.setAttribute("aria-label", "Show password");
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
  field.appendChild(label);
  field.appendChild(row);

  const actions = doc.createElement("div");
  actions.className =
    "app-confirm-dialog__actions app-passphrase-dialog__actions";

  const cancelBtn = doc.createElement("button");
  cancelBtn.type = "button";
  cancelBtn.className = "app-dialog__btn app-dialog__btn--cancel";
  cancelBtn.textContent = options.cancelLabel || "Cancel";

  const confirmBtn = doc.createElement("button");
  confirmBtn.type = "submit";
  confirmBtn.className = "app-dialog__btn app-dialog__btn--confirm";
  confirmBtn.textContent = options.confirmLabel || "Unlock & Join";

  actions.appendChild(cancelBtn);
  actions.appendChild(confirmBtn);

  form.appendChild(titleEl);
  form.appendChild(msgEl);
  form.appendChild(field);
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
      input.value = "";
      dialog.returnValue = "";
      if (dialog.open && typeof dialog.close === "function") {
        dialog.close();
      }
      dialog.remove();
      resolve(value);
    };

    cancelBtn.addEventListener("click", () => finish(null));
    dialog.addEventListener("cancel", (ev) => {
      ev.preventDefault();
      finish(null);
    });
    dialog.addEventListener("close", () => finish(null));
    form.addEventListener("submit", (ev) => {
      ev.preventDefault();
      const entered = input.value;
      finish(entered);
    });

    if (typeof dialog.showModal === "function") {
      dialog.showModal();
      input.focus();
    } else {
      finish(null);
    }
  });
}
