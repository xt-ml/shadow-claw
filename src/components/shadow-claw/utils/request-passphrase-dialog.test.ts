import { jest } from "@jest/globals";
import { requestPassphraseDialog } from "./request-passphrase-dialog.js";

function setupDialogDom() {
  const host = document.createElement("div");
  const shadow = host.attachShadow({ mode: "open" });

  // JSDOM does not implement HTMLDialogElement.showModal/close natively
  const proto = HTMLDialogElement.prototype as unknown as {
    showModal?: () => void;
    close?: (returnValue?: string) => void;
  };
  const origShowModal = proto.showModal;
  const origClose = proto.close;

  proto.showModal = jest.fn(function (this: HTMLDialogElement) {
    this.setAttribute("open", "");
  });
  proto.close = jest.fn(function (
    this: HTMLDialogElement,
    returnValue?: string,
  ) {
    if (returnValue !== undefined) {
      this.returnValue = returnValue;
    }
    this.removeAttribute("open");
    this.dispatchEvent(new Event("close"));
  });

  const restore = () => {
    proto.showModal = origShowModal;
    proto.close = origClose;
  };

  return { shadow, restore };
}

describe("requestPassphraseDialog", () => {
  it("renders default label, ARIA attributes, and ShadowClaw dialog classes with no inline overrides", async () => {
    const { shadow, restore } = setupDialogDom();
    try {
      const promise = requestPassphraseDialog(document, shadow, {
        title: "Unlock invite",
        message: "Enter the shared password.",
      });

      const dialog = shadow.querySelector(
        "dialog.app-dialog.app-dialog--passphrase",
      ) as HTMLDialogElement | null;
      expect(dialog).not.toBeNull();
      expect(dialog?.getAttribute("aria-labelledby")).toBe(
        "sc-pw-dialog-title",
      );
      expect(dialog?.getAttribute("aria-describedby")).toBe("sc-pw-dialog-msg");
      expect(dialog?.hasAttribute("role")).toBe(false);
      expect(dialog?.hasAttribute("aria-modal")).toBe(false);

      const form = dialog?.querySelector(
        "form.app-passphrase-dialog__form",
      ) as HTMLFormElement | null;
      expect(form).not.toBeNull();
      expect(form?.getAttribute("style")).toBeNull();

      const title = dialog?.querySelector(
        "#sc-pw-dialog-title.app-dialog__title",
      );
      expect(title?.textContent).toBe("Unlock invite");

      const msg = dialog?.querySelector(
        "#sc-pw-dialog-msg.app-dialog__message",
      );
      expect(msg?.textContent).toBe("Enter the shared password.");

      const field = dialog?.querySelector(".app-passphrase-dialog__field");
      expect(field).not.toBeNull();

      const label = field?.querySelector(
        "label.app-passphrase-dialog__label",
      ) as HTMLLabelElement | null;
      expect(label?.getAttribute("for")).toBe("sc-pw-dialog-input");
      expect(label?.textContent).toBe("Password");

      const row = field?.querySelector(".app-passphrase-dialog__input-row");
      expect(row).not.toBeNull();
      expect(row?.getAttribute("style")).toBeNull();

      const input = row?.querySelector(
        "input#sc-pw-dialog-input.app-prompt-dialog__input.app-passphrase-dialog__input",
      ) as HTMLInputElement | null;
      expect(input).not.toBeNull();
      expect(input?.type).toBe("password");
      expect(input?.autocomplete).toBe("current-password");
      expect(input?.required).toBe(true);
      expect(input?.autofocus).toBe(true);
      expect(input?.getAttribute("style")).toBeNull();

      const toggleBtn = row?.querySelector(
        "button.app-dialog__btn.app-dialog__btn--cancel.app-passphrase-dialog__toggle",
      ) as HTMLButtonElement | null;
      expect(toggleBtn?.textContent).toBe("Show");
      expect(toggleBtn?.getAttribute("aria-pressed")).toBe("false");
      expect(toggleBtn?.getAttribute("aria-label")).toBe("Show password");
      expect(toggleBtn?.getAttribute("style")).toBeNull();

      const actions = dialog?.querySelector(
        ".app-confirm-dialog__actions.app-passphrase-dialog__actions",
      );
      expect(actions).not.toBeNull();
      expect(actions?.getAttribute("style")).toBeNull();

      const cancelBtn = actions?.querySelector(
        "button.app-dialog__btn.app-dialog__btn--cancel",
      ) as HTMLButtonElement | null;
      expect(cancelBtn?.textContent).toBe("Cancel");
      expect(cancelBtn?.getAttribute("style")).toBeNull();

      const confirmBtn = actions?.querySelector(
        "button.app-dialog__btn.app-dialog__btn--confirm",
      ) as HTMLButtonElement | null;
      expect(confirmBtn?.textContent).toBe("Unlock & Join");
      expect(confirmBtn?.getAttribute("style")).toBeNull();

      cancelBtn?.click();
      await expect(promise).resolves.toBeNull();
      expect(shadow.querySelector("dialog")).toBeNull();
    } finally {
      restore();
    }
  });

  it("supports custom Connection password and Room password labels, placeholders, and button labels", async () => {
    const { shadow, restore } = setupDialogDom();
    try {
      const p1 = requestPassphraseDialog(document, shadow, {
        title: 'Enter connection password for "peer-1"',
        message: "Connection requires a password.",
        label: "Connection password",
        placeholder: "Enter connection password",
        confirmLabel: "Connect",
        cancelLabel: "Dismiss",
      });

      const label1 = shadow.querySelector(".app-passphrase-dialog__label");
      const input1 = shadow.querySelector(
        "#sc-pw-dialog-input",
      ) as HTMLInputElement;
      const cancel1 = shadow.querySelector(
        ".app-passphrase-dialog__actions .app-dialog__btn--cancel",
      ) as HTMLButtonElement;
      const confirm1 = shadow.querySelector(
        ".app-passphrase-dialog__actions .app-dialog__btn--confirm",
      ) as HTMLButtonElement;

      expect(label1?.textContent).toBe("Connection password");
      expect(input1.placeholder).toBe("Enter connection password");
      expect(cancel1.textContent).toBe("Dismiss");
      expect(confirm1.textContent).toBe("Connect");

      cancel1.click();
      await expect(p1).resolves.toBeNull();

      const p2 = requestPassphraseDialog(document, shadow, {
        title: 'Enter room password for "Standup"',
        message: "Room requires a password.",
        label: "Room password",
        placeholder: "Enter room password",
      });

      const label2 = shadow.querySelector(".app-passphrase-dialog__label");
      const input2 = shadow.querySelector(
        "#sc-pw-dialog-input",
      ) as HTMLInputElement;
      expect(label2?.textContent).toBe("Room password");
      expect(input2.placeholder).toBe("Enter room password");

      (
        shadow.querySelector(
          ".app-passphrase-dialog__actions .app-dialog__btn--cancel",
        ) as HTMLButtonElement
      ).click();
      await expect(p2).resolves.toBeNull();
    } finally {
      restore();
    }
  });

  it("toggles password visibility and updates aria-pressed, aria-label, and text", async () => {
    const { shadow, restore } = setupDialogDom();
    try {
      const promise = requestPassphraseDialog(document, shadow, {
        title: "Unlock",
        message: "Enter password.",
      });

      const input = shadow.querySelector(
        "#sc-pw-dialog-input",
      ) as HTMLInputElement;
      const toggleBtn = shadow.querySelector(
        ".app-passphrase-dialog__toggle",
      ) as HTMLButtonElement;

      expect(input.type).toBe("password");
      expect(toggleBtn.getAttribute("aria-pressed")).toBe("false");
      expect(toggleBtn.getAttribute("aria-label")).toBe("Show password");
      expect(toggleBtn.textContent).toBe("Show");

      toggleBtn.click();
      expect(input.type).toBe("text");
      expect(toggleBtn.getAttribute("aria-pressed")).toBe("true");
      expect(toggleBtn.getAttribute("aria-label")).toBe("Hide password");
      expect(toggleBtn.textContent).toBe("Hide");

      toggleBtn.click();
      expect(input.type).toBe("password");
      expect(toggleBtn.getAttribute("aria-pressed")).toBe("false");
      expect(toggleBtn.getAttribute("aria-label")).toBe("Show password");
      expect(toggleBtn.textContent).toBe("Show");

      (
        shadow.querySelector(
          ".app-passphrase-dialog__actions .app-dialog__btn--cancel",
        ) as HTMLButtonElement
      ).click();
      await expect(promise).resolves.toBeNull();
    } finally {
      restore();
    }
  });

  it("resolves entered password on submit, clears input value, closes, and removes dialog", async () => {
    const { shadow, restore } = setupDialogDom();
    try {
      const promise = requestPassphraseDialog(document, shadow, {
        title: "Unlock",
        message: "Enter password.",
      });

      const dialog = shadow.querySelector(
        ".app-dialog--passphrase",
      ) as HTMLDialogElement;
      const form = shadow.querySelector(
        ".app-passphrase-dialog__form",
      ) as HTMLFormElement;
      const input = shadow.querySelector(
        "#sc-pw-dialog-input",
      ) as HTMLInputElement;

      input.value = "s3cr3t-pass";
      form.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true }),
      );

      await expect(promise).resolves.toBe("s3cr3t-pass");
      expect(input.value).toBe("");
      expect(dialog.returnValue).toBe("");
      expect(dialog.close).toHaveBeenCalled();
      expect(shadow.querySelector(".app-dialog--passphrase")).toBeNull();
    } finally {
      restore();
    }
  });

  it("resolves null and removes dialog on cancel event (Escape) and close event", async () => {
    const { shadow, restore } = setupDialogDom();
    try {
      const p1 = requestPassphraseDialog(document, shadow, {
        title: "Unlock 1",
        message: "Enter password.",
      });
      const d1 = shadow.querySelector(
        ".app-dialog--passphrase",
      ) as HTMLDialogElement;
      const cancelEvent = new Event("cancel", { cancelable: true });
      d1.dispatchEvent(cancelEvent);
      expect(cancelEvent.defaultPrevented).toBe(true);
      await expect(p1).resolves.toBeNull();
      expect(shadow.querySelector(".app-dialog--passphrase")).toBeNull();

      const p2 = requestPassphraseDialog(document, shadow, {
        title: "Unlock 2",
        message: "Enter password.",
      });
      const d2 = shadow.querySelector(
        ".app-dialog--passphrase",
      ) as HTMLDialogElement;
      d2.dispatchEvent(new Event("close"));
      await expect(p2).resolves.toBeNull();
      expect(shadow.querySelector(".app-dialog--passphrase")).toBeNull();
    } finally {
      restore();
    }
  });

  it("degrades gracefully to null when shadow is null or showModal is unavailable", async () => {
    await expect(
      requestPassphraseDialog(document, null, {
        title: "Unlock",
        message: "Enter password.",
      }),
    ).resolves.toBeNull();

    const host = document.createElement("div");
    const shadow = host.attachShadow({ mode: "open" });
    const proto = HTMLDialogElement.prototype as unknown as {
      showModal?: () => void;
    };
    const origShowModal = proto.showModal;
    proto.showModal = undefined;
    try {
      await expect(
        requestPassphraseDialog(document, shadow, {
          title: "Unlock",
          message: "Enter password.",
        }),
      ).resolves.toBeNull();
      expect(shadow.querySelector(".app-dialog--passphrase")).toBeNull();
    } finally {
      proto.showModal = origShowModal;
    }
  });

  it("removes any stale passphrase dialog before appending a new one", async () => {
    const { shadow, restore } = setupDialogDom();
    try {
      const stale = document.createElement("dialog");
      stale.className = "app-dialog app-dialog--passphrase";
      stale.setAttribute("data-stale", "true");
      shadow.appendChild(stale);

      const promise = requestPassphraseDialog(document, shadow, {
        title: "Fresh",
        message: "Enter password.",
      });

      const dialogs = shadow.querySelectorAll(".app-dialog--passphrase");
      expect(dialogs.length).toBe(1);
      expect(dialogs[0].hasAttribute("data-stale")).toBe(false);

      (
        shadow.querySelector(
          ".app-passphrase-dialog__actions .app-dialog__btn--cancel",
        ) as HTMLButtonElement
      ).click();
      await expect(promise).resolves.toBeNull();
    } finally {
      restore();
    }
  });
});
