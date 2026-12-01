import {
  closeTerminalSession,
  openTerminalSession,
  sendTerminalInput,
} from "../../core/orchestrator/utils/operations/vm.js";

import { orchestratorStore } from "../../stores/orchestrator.js";
import { VMStatusPayload } from "../../subsystems/worker/types.js";

import { extractLastPromptLine } from "./utils/extract-last-prompt-line.js";
import { isNearBottom } from "./utils/is-near-bottom.js";
import { normalizeTerminalText } from "./utils/normalize-terminal-text.js";

import ShadowClawElement, { defineElement } from "../shadow-claw-element.js";
import shadowClawTerminalStyles from "./shadow-claw-terminal.css" with { type: "css" };
import shadowClawTerminalTemplate from "./shadow-claw-terminal.html" with { type: "html" };

const MAX_OUTPUT_LENGTH = 80_000;

export const AUTO_SCROLL_BOTTOM_THRESHOLD_PX = 12;
export class ShadowClawTerminal extends ShadowClawElement {
  static styles = shadowClawTerminalStyles;
  static template = shadowClawTerminalTemplate;

  attachRequestedBeforeReady: boolean;
  autoScrollEnabled: boolean;
  bootRequested: boolean;
  connectedToWorkerTerminal: boolean;
  inOpenTerminalCall: boolean;
  isApplyingAutoScroll: boolean;
  orchestrator: any | null;
  orchestratorListenerCleanup: Array<() => void>;
  outputBuffer: string;
  pendingAutoScrollFrame: number | null;
  pendingEscape: string;
  screenResizeObserver: ResizeObserver | null;
  session: any | null;
  terminalAttachRequested: boolean;
  vmStatus: any;

  constructor() {
    super();

    this.session = null;
    this.outputBuffer = "";
    this.pendingEscape = "";
    this.bootRequested = false;
    this.orchestrator = orchestratorStore.orchestrator;
    this.vmStatus = {
      ready: false,
      booting: false,
      bootAttempted: false,
      error: null,
    };

    this.connectedToWorkerTerminal = false;
    this.terminalAttachRequested = false;
    this.attachRequestedBeforeReady = false;
    this.inOpenTerminalCall = false;
    this.orchestratorListenerCleanup = [];
    this.autoScrollEnabled = true;
    this.isApplyingAutoScroll = false;
    this.pendingAutoScrollFrame = null;
    this.screenResizeObserver = null;
  }

  async connectedCallback() {
    await this.render();
    if (!this.isConnected) {
      return;
    }

    this.renderOutput();

    this.bindEventListeners();
    this.bindResizeObserver();

    this.connectOrchestrator();
    if (!this.hidden) {
      this.startTerminal();
    }
  }

  disconnectedCallback() {
    if (this.pendingAutoScrollFrame !== null) {
      cancelAnimationFrame(this.pendingAutoScrollFrame);
      this.pendingAutoScrollFrame = null;
    }

    this.screenResizeObserver?.disconnect();
    this.screenResizeObserver = null;

    while (this.orchestratorListenerCleanup.length > 0) {
      this.orchestratorListenerCleanup.pop()?.();
    }

    super.disconnectedCallback();
    this.bootRequested = false;
    this.connectedToWorkerTerminal = false;
    this.terminalAttachRequested = false;
    this.attachRequestedBeforeReady = false;
    this.inOpenTerminalCall = false;
    if (this.orchestrator) {
      closeTerminalSession(this.orchestrator, orchestratorStore.activeGroupId);
    }
  }

  appendOutput(chunk) {
    const result = normalizeTerminalText(
      this.outputBuffer,
      chunk,
      this.pendingEscape,
      {
        // During boot we prefer a stable transcript over VT100 erase semantics.
        // Some boot paths clear the screen repeatedly, which otherwise leaves the
        // visible panel blank even though boot text was received.
        respectEraseSequences: this.vmStatus.ready,
      },
    );
    this.outputBuffer = result.text;
    this.pendingEscape = result.pending;

    if (this.outputBuffer.length > MAX_OUTPUT_LENGTH) {
      this.outputBuffer = this.outputBuffer.slice(-MAX_OUTPUT_LENGTH);
    }

    this.renderOutput();
  }

  attachSession() {
    if (this.connectedToWorkerTerminal || this.terminalAttachRequested) {
      return;
    }

    // Fresh boot attach should start with a clean terminal viewport.
    if (!this.vmStatus.ready) {
      this.clearOutput();
    }

    if (!this.orchestrator) {
      console.warn(
        "[ShadowClawTerminal] Cannot attach session: orchestrator not initialized.",
      );

      return;
    }

    this.terminalAttachRequested = true;
    this.attachRequestedBeforeReady = !this.vmStatus.ready;
    this.inOpenTerminalCall = true;
    try {
      openTerminalSession(this.orchestrator, orchestratorStore.activeGroupId);
    } finally {
      this.inOpenTerminalCall = false;
    }
  }

  ensureConnected() {
    if (!this.isConnected || this.hidden) {
      return;
    }

    if (this.orchestrator?.vmStatus) {
      this.vmStatus = this.orchestrator.vmStatus;
      this.updateStatus(this.vmStatus);
    }

    if (this.connectedToWorkerTerminal || this.vmStatus.error) {
      return;
    }

    if (
      !this.terminalAttachRequested ||
      (this.vmStatus.ready && this.attachRequestedBeforeReady)
    ) {
      this.bootRequested = false;
      this.terminalAttachRequested = false;
      this.attachRequestedBeforeReady = false;
      void this.startTerminal();
    }
  }

  bindEventListeners() {
    const root = this.shadowRoot;
    if (!root) {
      return;
    }

    root
      .querySelector('[data-role="composer"]')
      ?.addEventListener("submit", (event) => {
        event.preventDefault();
        this.runCommand();
      });

    root
      .querySelector('[data-action="clear"]')
      ?.addEventListener("click", () => this.clearOutput());

    root
      .querySelector('[data-action="interrupt"]')
      ?.addEventListener("click", () => this.interrupt());

    root
      .querySelector('[data-role="screen"]')
      ?.addEventListener("click", () => {
        const input = this.getInput();
        input?.focus();
      });

    root
      .querySelector('[data-role="screen"]')
      ?.addEventListener("scroll", () => this.handleScreenScroll());
  }

  bindResizeObserver() {
    if (typeof ResizeObserver === "undefined") {
      return;
    }

    const screen = this.getScreen();
    if (!screen) {
      return;
    }

    this.screenResizeObserver = new ResizeObserver(() => {
      if (this.autoScrollEnabled) {
        this.scheduleAutoScroll();
      }
    });

    this.screenResizeObserver.observe(screen);
  }

  clearOutput() {
    const preservedPrompt =
      this.vmStatus.ready && this.connectedToWorkerTerminal
        ? extractLastPromptLine(this.outputBuffer)
        : "";

    this.outputBuffer = "";
    this.pendingEscape = "";
    this.autoScrollEnabled = true;

    if (preservedPrompt) {
      this.outputBuffer = preservedPrompt;
    }

    this.renderOutput();
  }

  connectOrchestrator() {
    if (!this.orchestrator) {
      return;
    }

    while (this.orchestratorListenerCleanup.length > 0) {
      this.orchestratorListenerCleanup.pop()?.();
    }

    const statusListener = (status: VMStatusPayload) => {
      this.vmStatus = status;
      this.updateStatus(status);

      if (
        !this.hidden &&
        !status.error &&
        !this.connectedToWorkerTerminal &&
        !this.inOpenTerminalCall
      ) {
        if (!this.terminalAttachRequested) {
          this.attachSession();
        } else if (status.ready && this.attachRequestedBeforeReady) {
          this.attachRequestedBeforeReady = false;
          this.inOpenTerminalCall = true;
          try {
            openTerminalSession(
              this.orchestrator,
              orchestratorStore.activeGroupId,
            );
          } finally {
            this.inOpenTerminalCall = false;
          }
        }
      }
    };

    const outputListener = ({ chunk }: { chunk: string }) => {
      this.appendOutput(chunk);
    };

    const openedListener = () => {
      this.connectedToWorkerTerminal = true;
      this.terminalAttachRequested = false;
      this.attachRequestedBeforeReady = false;
      this.updateStatus(this.vmStatus);

      this.getInput()?.focus();
    };

    const closedListener = () => {
      this.bootRequested = false;
      this.connectedToWorkerTerminal = false;
      this.terminalAttachRequested = false;
      this.attachRequestedBeforeReady = false;

      this.updateStatus(this.vmStatus);
    };

    const errorListener = ({ error }: { error: string }) => {
      this.bootRequested = false;
      this.connectedToWorkerTerminal = false;
      this.terminalAttachRequested = false;
      this.attachRequestedBeforeReady = false;
      this.vmStatus = {
        ...this.vmStatus,
        error: typeof error === "string" ? error : "WebVM terminal error",
      };

      this.updateStatus(this.vmStatus);
    };

    this.orchestrator.events.on("vm-status", statusListener);
    this.orchestrator.events.on("vm-terminal-output", outputListener);
    this.orchestrator.events.on("vm-terminal-opened", openedListener);
    this.orchestrator.events.on("vm-terminal-closed", closedListener);
    this.orchestrator.events.on("vm-terminal-error", errorListener);

    const registerCleanup = (fn: () => void) => {
      this.orchestratorListenerCleanup.push(fn);
      this.addCleanup(fn);
    };

    registerCleanup(() =>
      this.orchestrator?.events?.off?.("vm-status", statusListener),
    );
    registerCleanup(() =>
      this.orchestrator?.events?.off?.("vm-terminal-output", outputListener),
    );
    registerCleanup(() =>
      this.orchestrator?.events?.off?.("vm-terminal-opened", openedListener),
    );
    registerCleanup(() =>
      this.orchestrator?.events?.off?.("vm-terminal-closed", closedListener),
    );
    registerCleanup(() =>
      this.orchestrator?.events?.off?.("vm-terminal-error", errorListener),
    );

    this.vmStatus = this.orchestrator.vmStatus || this.vmStatus;
    this.updateStatus(this.vmStatus);
  }

  getInput() {
    const input = this.shadowRoot?.querySelector('[data-role="input"]');

    return input instanceof HTMLInputElement ? input : null;
  }

  getScreen() {
    const screen = this.shadowRoot?.querySelector('[data-role="screen"]');

    return screen instanceof HTMLElement ? screen : null;
  }

  handleScreenScroll() {
    if (this.isApplyingAutoScroll) {
      return;
    }

    const screen = this.getScreen();
    if (!screen) {
      return;
    }

    this.autoScrollEnabled = isNearBottom(screen);
  }

  interrupt() {
    if (this.orchestrator) {
      sendTerminalInput(this.orchestrator, "\u0003");
    }
  }

  renderOutput() {
    const root = this.shadowRoot;
    if (!root) {
      return;
    }

    const output = root.querySelector('[data-role="output"]');
    const screen = root.querySelector('[data-role="screen"]');

    if (!(output instanceof HTMLElement) || !(screen instanceof HTMLElement)) {
      return;
    }

    output.textContent = this.outputBuffer;

    if (this.autoScrollEnabled) {
      this.scheduleAutoScroll();
    }
  }

  runCommand() {
    const input = this.getInput();
    if (!input || !this.connectedToWorkerTerminal) {
      return;
    }

    const command = input.value;

    if (!command.trim()) {
      return;
    }

    if (this.orchestrator) {
      sendTerminalInput(this.orchestrator, `${command}\n`);
    }
    input.value = "";
  }

  scheduleAutoScroll() {
    if (this.pendingAutoScrollFrame !== null) {
      cancelAnimationFrame(this.pendingAutoScrollFrame);
    }

    this.pendingAutoScrollFrame = requestAnimationFrame(() => {
      this.pendingAutoScrollFrame = null;
      this.scrollScreenToBottom();
    });
  }

  scrollScreenToBottom() {
    const screen = this.getScreen();
    if (!screen) {
      return;
    }

    this.isApplyingAutoScroll = true;
    screen.scrollTop = screen.scrollHeight;
    this.isApplyingAutoScroll = false;
    this.autoScrollEnabled = isNearBottom(screen);
  }

  updateStatus(status: VMStatusPayload) {
    const root = this.shadowRoot;
    if (!root) {
      return;
    }

    const statusEl = root.querySelector('[data-role="status"]');
    const input = this.getInput();
    const runButton = root.querySelector('[data-action="run"]');
    const interruptButton = root.querySelector('[data-action="interrupt"]');

    if (
      !(statusEl instanceof HTMLElement) ||
      !(runButton instanceof HTMLButtonElement) ||
      !(interruptButton instanceof HTMLButtonElement)
    ) {
      return;
    }

    const engineLabel =
      status.engine === "v86"
        ? "v86"
        : status.engine === "unkernel"
          ? "Unkernel"
          : "";

    if (status.ready) {
      statusEl.dataset.state = "ready";
      statusEl.textContent = this.connectedToWorkerTerminal
        ? engineLabel
          ? `Connected to Alpine WebVM (${engineLabel})`
          : "Connected to Alpine WebVM"
        : "WebVM ready. Connecting terminal...";
    } else if (status.error) {
      statusEl.dataset.state = "error";
      statusEl.textContent = engineLabel
        ? `WebVM (${engineLabel}) unavailable: ${status.error}`
        : `WebVM unavailable: ${status.error}`;
    } else {
      statusEl.dataset.state = "booting";
      statusEl.textContent = status.booting
        ? engineLabel
          ? `Booting WebVM (${engineLabel})...`
          : "Booting WebVM..."
        : "Waiting for WebVM...";
    }

    if (input instanceof HTMLInputElement) {
      input.disabled = !(status.ready && this.connectedToWorkerTerminal);
      input.placeholder =
        status.ready && this.connectedToWorkerTerminal
          ? "Type a shell command"
          : status.ready
            ? "Connecting to WebVM terminal..."
            : status.error
              ? "WebVM unavailable"
              : "Booting WebVM...";
    }

    runButton.disabled = !(status.ready && this.connectedToWorkerTerminal);
    interruptButton.disabled = !(
      status.ready && this.connectedToWorkerTerminal
    );
  }

  async startTerminal() {
    const status = this.vmStatus;

    if (!this.orchestrator) {
      this.updateStatus({
        ready: false,
        booting: false,
        bootAttempted: false,
        error: "Terminal bridge is unavailable.",
      });

      return;
    }

    if (status.ready) {
      this.attachSession();

      return;
    }

    if (status.error) {
      this.updateStatus(status);

      return;
    }

    if (!this.bootRequested) {
      this.bootRequested = true;
      this.attachSession();
    }

    if (!this.isConnected || !this.connectedToWorkerTerminal) {
      this.updateStatus(this.vmStatus);

      return;
    }

    this.attachSession();
  }
}

defineElement("shadow-claw-terminal", ShadowClawTerminal);
