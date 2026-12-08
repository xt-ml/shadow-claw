/**
 * <shadow-claw-a2ui>
 *
 * A2UI v1.0 Renderer Web Component — renders interactive UI surfaces delivered
 * from an agent using the DOM-free `A2UIMessageProcessor`.
 *
 * Accepts canonical A2UI v1.0 messages, v0.9/v0.9.1 messages, and legacy
 * ShadowClaw flat envelopes seamlessly via `applyEnvelope()` / `applyMessages()`.
 */
import { getDb } from "../../db/db.js";
import { readGroupFileBytes } from "../../storage/read-group-file-bytes.js";
import { chatUiStore } from "../../stores/chat-ui.js";
import { getDefaultRendererCapabilities } from "../../ui/a2ui/protocol/codec.js";
import {
  A2UIMessageProcessor,
  type ManagedSurfaceState,
} from "../../ui/a2ui/protocol/message-processor.js";
import {
  A2UI_BASIC_CATALOG_ID,
  A2UI_PROTOCOL_VERSION,
  A2UI_SHADOWCLAW_CATALOG_ID,
  type A2UIAnyAgentMessage,
  type A2UIFunctionCall,
  type A2UIAction,
  type ErrorMessage,
} from "../../ui/a2ui/types.js";
import { registerBasicFunctions } from "../../ui/a2ui/registries/basic-functions.js";
import { globalCatalogRegistry } from "../../ui/a2ui/registries/catalog-registry.js";
import { globalComponentRegistry } from "../../ui/a2ui/registries/component-registry.js";
import { globalFunctionRegistry } from "../../ui/a2ui/registries/function-registry.js";
import { SHADOWCLAW_CATALOG_DEFINITION } from "../../ui/a2ui/spec/shadowclaw/index.js";
import { resolveDynamicValue } from "../../ui/a2ui/utils/resolve-dynamic-string.js";

import { renderAudioPlayer } from "./catalog/basic/audio-player.js";
import { renderButton } from "./catalog/basic/button.js";
import { renderCard } from "./catalog/basic/card.js";
import { renderCheckBox } from "./catalog/basic/checkbox.js";
import { renderChoicePicker } from "./catalog/basic/choice-picker.js";
import { renderColumn } from "./catalog/basic/column.js";
import { renderDateTimeInput } from "./catalog/basic/date-time-input.js";
import { renderDivider } from "./catalog/basic/divider.js";
import { renderIcon } from "./catalog/basic/icon.js";
import { renderImage } from "./catalog/basic/image.js";
import { renderList } from "./catalog/basic/list.js";
import { renderModal } from "./catalog/basic/modal.js";
import { renderRow } from "./catalog/basic/row.js";
import {
  applyAccessibility,
  extractBoundPointer,
  toDynamicResolveOptions,
} from "./catalog/basic/shared.js";
import { renderSlider } from "./catalog/basic/slider.js";
import { renderTabs } from "./catalog/basic/tabs.js";
import { renderBadge } from "./catalog/shadowclaw/badge.js";
import { renderCodeBlock } from "./catalog/shadowclaw/code-block.js";
import { renderDataTable } from "./catalog/shadowclaw/data-table.js";
import { renderFileLink } from "./catalog/shadowclaw/file-link.js";
import { renderTextField } from "./catalog/basic/text-field.js";
import { renderText } from "./catalog/basic/text.js";
import { renderVideo } from "./catalog/basic/video.js";

import type { ScopeContext, SurfaceState } from "../types.js";

import ShadowClawElement, { defineElement } from "../shadow-claw-element.js";
import shadowClawA2uiStyles from "./shadow-claw-a2ui.css" with { type: "css" };
import shadowClawA2uiTemplate from "./shadow-claw-a2ui.html" with { type: "html" };

const elementName = "shadow-claw-a2ui";

function toRenderSurface(managed: ManagedSurfaceState): SurfaceState {
  return {
    surfaceId: managed.surfaceId,
    catalogId: managed.catalogId,
    strictV1: managed.sourceVersion === "1.0",
    components: managed.components as any,
    dataModel: managed.dataModel,
    rootComponentId: managed.rootComponentId,
  };
}

export class ShadowClawA2UI extends ShadowClawElement {
  static styles = shadowClawA2uiStyles;
  static template = shadowClawA2uiTemplate;

  /** groupId of the conversation this surface belongs to */
  groupId: string = "";

  #processor = new A2UIMessageProcessor();

  /**
   * Apply a single A2UI envelope (canonical v1.0, v0.9, or legacy flat).
   */
  applyEnvelope(envelope: A2UIAnyAgentMessage): void {
    this.applyMessages([envelope]);
  }

  /**
   * Apply a batch of A2UI messages sequentially before rendering once.
   */
  applyMessages(messages: unknown[]): void {
    const results = this.#processor.processMessages(messages);
    let rendered = false;

    for (const res of results) {
      if (res.functionResponse) {
        const resp = res.functionResponse.rendererFunctionResponse;
        this.dispatchEvent(
          new CustomEvent("shadow-claw-a2ui-function-response", {
            bubbles: true,
            composed: true,
            detail: {
              groupId: this.groupId,
              message: res.functionResponse,
              // Backward-compatible flat response wrapper
              response: {
                version: "v1.0",
                type: "functionResponse",
                surfaceId: res.surfaceId ?? this.getSurfaceId() ?? "",
                callId: resp.functionCallId,
                value: resp.value ?? null,
                ...(resp.error
                  ? { error: `${resp.error.code}: ${resp.error.message}` }
                  : {}),
              },
            },
          }),
        );
      }

      if (res.error) {
        this.#emitError(res.error);
      }

      if (res.changed) {
        rendered = true;
      }
    }

    if (rendered) {
      if (this.#processor.getActiveSurface()) {
        void this.#renderSurface();
      } else {
        this.#clearRoot();
      }
    }
  }

  getSurfaceId(): string | null {
    return this.#processor.getActiveSurfaceId();
  }

  getProcessor(): A2UIMessageProcessor {
    return this.#processor;
  }

  override async render(): Promise<void> {
    if (this.#processor.getActiveSurface()) {
      await this.#renderSurface();
    }
  }

  #emitError(errorMessage: ErrorMessage): void {
    this.dispatchEvent(
      new CustomEvent("shadow-claw-a2ui-error", {
        bubbles: true,
        composed: true,
        detail: { groupId: this.groupId, message: errorMessage },
      }),
    );
  }

  #attachModalOverlay(overlay: HTMLElement): void {
    const surface = this.shadowRoot?.querySelector(".a2ui__surface");
    if (surface) {
      surface.appendChild(overlay);
    }
  }

  #clearRoot(): void {
    const root = this.shadowRoot?.querySelector(".a2ui__root");
    if (root) {
      root.replaceChildren();
    }
  }

  #handleLocalMediaOrModalAction(actionId: string): boolean {
    if (actionId === "playTrack" || actionId === "play") {
      const mediaElements = this.shadowRoot?.querySelectorAll(
        "audio, video",
      ) as NodeListOf<HTMLMediaElement> | undefined;
      mediaElements?.forEach((media) => media.play().catch(console.error));
      return true;
    }

    if (actionId === "pauseTrack" || actionId === "pause") {
      const mediaElements = this.shadowRoot?.querySelectorAll(
        "audio, video",
      ) as NodeListOf<HTMLMediaElement> | undefined;
      mediaElements?.forEach((media) => media.pause());
      return true;
    }

    if (actionId === "closeModal" || actionId === "close") {
      const overlays = this.shadowRoot?.querySelectorAll(
        ".a2ui__modal-overlay",
      ) as NodeListOf<HTMLElement> | undefined;
      let handled = false;
      overlays?.forEach((overlay) => {
        if (overlay.style.display !== "none") {
          overlay.style.display = "none";
          const content = overlay.querySelector(".a2ui__modal-content");
          if (content) {
            content.replaceChildren();
          }
          handled = true;
        }
      });
      return handled;
    }

    return false;
  }

  #dispatchAction(
    eventSpec: {
      name: string;
      sourceComponentId?: string;
      context?: Record<string, unknown>;
      userMessage?: unknown;
    },
    surface: SurfaceState,
    scopeContext?: ScopeContext,
  ): void {
    if (this.#handleLocalMediaOrModalAction(eventSpec.name)) {
      return;
    }

    const managed = this.#processor.getSurface(surface.surfaceId);
    const activeDataModel = managed?.dataModel ?? surface.dataModel;

    const { actionMessage, rendererDataModel } = managed
      ? this.#processor.buildActionMessage(
          surface.surfaceId,
          eventSpec.sourceComponentId ?? "root",
          {
            name: eventSpec.name,
            context: eventSpec.context,
            userMessage: eventSpec.userMessage,
          },
          scopeContext,
        )
      : {
          actionMessage: {
            version: A2UI_PROTOCOL_VERSION,
            action: {
              name: eventSpec.name,
              surfaceId: surface.surfaceId,
              sourceComponentId: eventSpec.sourceComponentId ?? "root",
              timestamp: new Date().toISOString(),
              context: eventSpec.context ?? {},
            },
          },
          rendererDataModel: undefined,
        };

    const legacyAction: A2UIAction = {
      type: "a2ui-action",
      surfaceId: surface.surfaceId,
      actionId: eventSpec.name,
      dataModel: { ...activeDataModel },
      sourceComponentId: actionMessage.action.sourceComponentId,
      timestamp: actionMessage.action.timestamp,
      context: actionMessage.action.context,
      ...(actionMessage.action.userMessage
        ? { userMessage: actionMessage.action.userMessage }
        : {}),
    };

    const metadata: Record<string, unknown> = {
      a2uiRendererCapabilities: getDefaultRendererCapabilities(),
      ...(rendererDataModel
        ? { a2uiRendererDataModel: rendererDataModel }
        : {}),
    };

    this.dispatchEvent(
      new CustomEvent("shadow-claw-a2ui-action", {
        bubbles: true,
        composed: true,
        detail: {
          groupId: this.groupId,
          action: legacyAction,
          message: actionMessage,
          metadata,
        },
      }),
    );
  }

  #executeFunctionCall(
    call: A2UIFunctionCall,
    surface: SurfaceState,
    isUserActivation: boolean,
    scopeContext?: ScopeContext,
    hostEl?: HTMLElement,
  ): unknown {
    const fnName = call["@call"] ?? (call as any).call;
    const args = call.args ?? {};
    const catalogId = call.catalogId ?? surface.catalogId;
    const localFn = globalFunctionRegistry.get(fnName, catalogId);

    if (localFn) {
      try {
        return resolveDynamicValue(call, surface.dataModel, {
          scopeContext,
          strictV1: surface.strictV1,
          surfaceCatalogId: surface.catalogId,
          isUserActivation,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.#emitError({
          version: A2UI_PROTOCOL_VERSION,
          error: {
            code: msg.includes("EXPRESSION_ERROR")
              ? "EXPRESSION_ERROR"
              : "EXECUTION_ERROR",
            surfaceId: surface.surfaceId,
            message: msg,
          },
        });
        return undefined;
      }
    }

    // Remote agent function RPC
    if (hostEl) {
      hostEl.setAttribute("data-a2ui-pending", "true");
    }
    const { message, promise } = this.#processor.createAgentFunctionCall(
      surface.surfaceId,
      { "@call": fnName, ...(catalogId ? { catalogId } : {}), args },
    );
    this.dispatchEvent(
      new CustomEvent("shadow-claw-a2ui-call-agent-function", {
        bubbles: true,
        composed: true,
        detail: { groupId: this.groupId, message },
      }),
    );
    promise
      .then(() => {
        if (hostEl) hostEl.removeAttribute("data-a2ui-pending");
        void this.#renderSurface();
      })
      .catch((err) => {
        if (hostEl) hostEl.removeAttribute("data-a2ui-pending");
        this.#emitError({
          version: A2UI_PROTOCOL_VERSION,
          error: {
            code: "EXPRESSION_ERROR",
            functionCallId: message.callAgentFunction.functionCallId,
            message: err instanceof Error ? err.message : String(err),
          },
        });
      });

    return undefined;
  }

  #renderComponent(
    id: string,
    surface: SurfaceState,
    scopeContext?: ScopeContext,
  ): HTMLElement | null {
    const managed = this.#processor.getSurface(surface.surfaceId);
    const liveSurface = managed ? toRenderSurface(managed) : surface;
    const rawSpec = liveSurface.components[id];
    if (!rawSpec) {
      console.warn(`[shadow-claw-a2ui] Unknown component id: "${id}"`);
      return null;
    }

    const spec: any = rawSpec.id ? rawSpec : { ...rawSpec, id };
    const strictV1 = liveSurface.strictV1 ?? false;
    const resolvedCatalogId = spec["@catalogId"] ?? liveSurface.catalogId;

    // Spec v1.0: component catalog resolution is @catalogId -> surface.catalogId -> error (no fallback)
    if (strictV1 && !resolvedCatalogId) {
      const msg = `Component "${id}" (${spec.component}) has no @catalogId and surface "${liveSurface.surfaceId}" has no default catalogId.`;
      this.#emitError({
        version: A2UI_PROTOCOL_VERSION,
        error: {
          code: "VALIDATION_FAILED",
          surfaceId: liveSurface.surfaceId,
          path: `/components/${id}`,
          message: msg,
        },
      });
      const fallback = document.createElement("div");
      fallback.className = "a2ui__fallback";
      fallback.textContent = msg;
      return fallback;
    }

    const renderer = globalComponentRegistry.get(
      spec.component,
      resolvedCatalogId,
      { strictCatalog: strictV1 },
    );

    if (!renderer) {
      console.warn(
        `[shadow-claw-a2ui] Unknown component type: "${spec.component}"`,
      );
      if (strictV1) {
        this.#emitError({
          version: A2UI_PROTOCOL_VERSION,
          error: {
            code: "VALIDATION_FAILED",
            surfaceId: liveSurface.surfaceId,
            path: `/components/${id}/component`,
            message: `Unsupported component "${spec.component}" in catalog "${resolvedCatalogId}".`,
          },
        });
      }
      const fallback = document.createElement("div");
      fallback.className = "a2ui__fallback";
      fallback.textContent = `Unsupported component: ${spec.component}`;
      return fallback;
    }

    const el = renderer(spec, liveSurface, {
      scopeContext,
      strictV1,
      surfaceCatalogId: liveSurface.catalogId,
      renderComponent: (childId: string, childScope?: ScopeContext) =>
        this.#renderComponent(childId, liveSurface, childScope ?? scopeContext),
      dispatchAction: (actionId: string) =>
        this.#dispatchAction(
          { name: actionId, sourceComponentId: spec.id },
          liveSurface,
          scopeContext,
        ),
      dispatchActionMeta: (eventSpec: {
        name: string;
        sourceComponentId: string;
        context?: Record<string, unknown>;
        userMessage?: unknown;
      }) => this.#dispatchAction(eventSpec, liveSurface, scopeContext),
      executeFunctionCall: (call: A2UIFunctionCall, isUserActivation = false) =>
        this.#executeFunctionCall(
          call,
          liveSurface,
          isUserActivation,
          scopeContext,
        ),
      updateDataModelKey: (s: any, newValue: any) => {
        const ptr = extractBoundPointer(s.value, strictV1);
        if (ptr) {
          this.#processor.updateDataModelLocal(
            liveSurface.surfaceId,
            ptr,
            newValue,
            scopeContext,
          );
        }
      },
      resolveMediaUrl: (input: string) => this.#resolveMediaUrl(input),
      attachModalOverlay: (overlay: HTMLElement) =>
        this.#attachModalOverlay(overlay),
      updateDataModelPointer: (pointer: string, value: unknown) => {
        this.#processor.updateDataModelLocal(
          liveSurface.surfaceId,
          pointer,
          value,
          scopeContext,
        );
      },
    });

    if (el) {
      applyAccessibility(
        el,
        spec,
        liveSurface.dataModel,
        toDynamicResolveOptions(liveSurface, {
          scopeContext,
          strictV1,
          surfaceCatalogId: liveSurface.catalogId,
        }),
      );
    }

    return el;
  }

  /**
   * Resolve a potential workspace filename to a file URL.
   */
  #resolveMediaUrl(input: string): string {
    if (!input) {
      return "";
    }

    if (/^https?:\/\//.test(input)) {
      return input;
    }

    if (/^(file|data):/.test(input)) {
      return input;
    }

    if (/^\/files\/[a-zA-Z0-9_-]+\/.*$/.test(input)) {
      return input;
    }

    if (!this.groupId) {
      console.warn(
        "[shadow-claw-a2ui] groupId not set, cannot resolve workspace files",
      );
      return "";
    }

    const normalizedGroupId = this.groupId.replace(/:/g, "-");
    const cleanPath = input.replace(/^\.\/?/, "");
    const encodedPath = cleanPath
      .split("/")
      .map((segment) => encodeURIComponent(segment))
      .join("/");

    return `/files/${normalizedGroupId}/${encodedPath}`;
  }

  async #renderSurface(): Promise<void> {
    const managed = this.#processor.getActiveSurface();
    if (!managed) {
      return;
    }

    const root = this.shadowRoot?.querySelector(".a2ui__root");
    if (!(root instanceof HTMLElement)) {
      return;
    }

    root.replaceChildren();

    const surface = toRenderSurface(managed);
    const rootEl = this.#renderComponent(surface.rootComponentId, surface);
    if (rootEl) {
      root.appendChild(rootEl);
    }

    await this.#resolveWorkspaceImages();
  }

  async #resolveSingleMediaToBlobUrl(el: Element, db: any): Promise<void> {
    if (
      !(el instanceof HTMLImageElement) &&
      !(el instanceof HTMLVideoElement) &&
      !(el instanceof HTMLAudioElement)
    ) {
      return;
    }

    const workspacePath = el.getAttribute("data-a2ui-workspace-src");
    if (!workspacePath) {
      return;
    }

    const elementType =
      el instanceof HTMLImageElement
        ? "image"
        : el instanceof HTMLVideoElement
          ? "video"
          : "audio";

    try {
      const match = workspacePath.match(/^\/files\/([a-zA-Z0-9_-]+)\/(.+)$/);
      if (!match) {
        console.warn(
          `[shadow-claw-a2ui] Invalid workspace path: ${workspacePath}`,
        );
        return;
      }

      const [, groupId, encodedFilePath] = match;
      const filePath = decodeURIComponent(encodedFilePath);
      const canonicalGroupId = groupId.replace(/-/g, ":");

      const bytes = await readGroupFileBytes(db, canonicalGroupId, filePath);
      const blobBytes = new Uint8Array(bytes.byteLength);
      blobBytes.set(bytes);

      const lowerPath = filePath.toLowerCase();
      let mimeType = "application/octet-stream";
      if (lowerPath.endsWith(".jpg") || lowerPath.endsWith(".jpeg")) {
        mimeType = "image/jpeg";
      } else if (lowerPath.endsWith(".png")) {
        mimeType = "image/png";
      } else if (lowerPath.endsWith(".gif")) {
        mimeType = "image/gif";
      } else if (lowerPath.endsWith(".webp")) {
        mimeType = "image/webp";
      } else if (lowerPath.endsWith(".svg")) {
        mimeType = "image/svg+xml";
      } else if (lowerPath.endsWith(".mp4") || lowerPath.endsWith(".m4v")) {
        mimeType = "video/mp4";
      } else if (lowerPath.endsWith(".webm")) {
        mimeType = "video/webm";
      } else if (lowerPath.endsWith(".mkv")) {
        mimeType = "video/x-matroska";
      } else if (lowerPath.endsWith(".mov")) {
        mimeType = "video/mp4";
      } else if (lowerPath.endsWith(".mp3")) {
        mimeType = "audio/mpeg";
      } else if (lowerPath.endsWith(".wav")) {
        mimeType = "audio/wav";
      } else if (lowerPath.endsWith(".flac")) {
        mimeType = "audio/flac";
      } else if (lowerPath.endsWith(".aac")) {
        mimeType = "audio/aac";
      } else if (lowerPath.endsWith(".m4a")) {
        mimeType = "audio/mp4";
      }

      const blob = new Blob([blobBytes], { type: mimeType });
      const objectUrl = URL.createObjectURL(blob);
      chatUiStore.registerAttachmentObjectUrl(objectUrl);

      el.removeAttribute("data-a2ui-workspace-src");
      el.src = objectUrl;
    } catch (e) {
      console.error(
        `[shadow-claw-a2ui] Failed to load workspace ${elementType}: ${workspacePath}`,
        e,
      );
    }
  }

  async #resolveVideoPosterToBlobUrl(
    video: HTMLVideoElement,
    db: any,
  ): Promise<void> {
    const posterPath = video.getAttribute("data-a2ui-workspace-poster");
    if (!posterPath) {
      return;
    }

    try {
      const match = posterPath.match(/^\/files\/([a-zA-Z0-9_-]+)\/(.+)$/);
      if (!match) {
        return;
      }

      const [, groupId, filePath] = match;
      const canonicalGroupId = groupId.replace(/-/g, ":");

      const bytes = await readGroupFileBytes(db, canonicalGroupId, filePath);
      const blobBytes = new Uint8Array(bytes.byteLength);
      blobBytes.set(bytes);

      const lowerPath = filePath.toLowerCase();
      let mimeType = "image/jpeg";
      if (lowerPath.endsWith(".png")) {
        mimeType = "image/png";
      } else if (lowerPath.endsWith(".gif")) {
        mimeType = "image/gif";
      } else if (lowerPath.endsWith(".webp")) {
        mimeType = "image/webp";
      }

      const blob = new Blob([blobBytes], { type: mimeType });
      const objectUrl = URL.createObjectURL(blob);
      chatUiStore.registerAttachmentObjectUrl(objectUrl);

      video.removeAttribute("data-a2ui-workspace-poster");
      video.poster = objectUrl;
    } catch (e) {
      console.warn(
        `[shadow-claw-a2ui] Failed to load workspace poster: ${posterPath}`,
        e,
      );
    }
  }

  async #resolveWorkspaceImages(): Promise<void> {
    const root = this.shadowRoot?.querySelector(".a2ui__root");
    if (!(root instanceof HTMLElement)) {
      return;
    }

    const mediaElements = [
      ...Array.from(root.querySelectorAll("img[data-a2ui-workspace-src]")),
      ...Array.from(root.querySelectorAll("video[data-a2ui-workspace-src]")),
      ...Array.from(root.querySelectorAll("audio[data-a2ui-workspace-src]")),
    ];

    const videosWithPoster = Array.from(
      root.querySelectorAll("video[data-a2ui-workspace-poster]"),
    );

    if (mediaElements.length === 0 && videosWithPoster.length === 0) {
      return;
    }

    const db = await getDb();

    await Promise.all(
      mediaElements.map((el) => this.#resolveSingleMediaToBlobUrl(el, db)),
    );

    await Promise.all(
      videosWithPoster.map((el) =>
        this.#resolveVideoPosterToBlobUrl(el as HTMLVideoElement, db),
      ),
    );
  }
}

defineElement(elementName, ShadowClawA2UI);

// Register Basic catalog components under A2UI_BASIC_CATALOG_ID
globalComponentRegistry.register(
  "Text",
  (spec, surface, ctx) => renderText(spec, surface, ctx),
  A2UI_BASIC_CATALOG_ID,
);
globalComponentRegistry.register(
  "Row",
  (spec, surface, ctx) =>
    renderRow(spec, surface, {
      renderComponent: ctx.renderComponent,
      scopeContext: ctx.scopeContext,
    } as any),
  A2UI_BASIC_CATALOG_ID,
);
globalComponentRegistry.register(
  "Column",
  (spec, surface, ctx) =>
    renderColumn(spec, surface, {
      renderComponent: ctx.renderComponent,
      scopeContext: ctx.scopeContext,
    } as any),
  A2UI_BASIC_CATALOG_ID,
);
globalComponentRegistry.register(
  "Button",
  (spec, surface, ctx) =>
    renderButton(spec, surface, {
      renderComponent: ctx.renderComponent,
      dispatchAction: ctx.dispatchAction,
      dispatchActionMeta: ctx.dispatchActionMeta,
      executeFunctionCall: ctx.executeFunctionCall,
      scopeContext: ctx.scopeContext,
      strictV1: ctx.strictV1,
      surfaceCatalogId: ctx.surfaceCatalogId,
    }),
  A2UI_BASIC_CATALOG_ID,
);
globalComponentRegistry.register(
  "TextField",
  (spec, surface, ctx) =>
    renderTextField(spec, surface, {
      updateDataModelKey: ctx.updateDataModelKey,
      scopeContext: ctx.scopeContext,
      strictV1: ctx.strictV1,
      surfaceCatalogId: ctx.surfaceCatalogId,
    }),
  A2UI_BASIC_CATALOG_ID,
);
globalComponentRegistry.register(
  "Image",
  (spec, surface, ctx) =>
    renderImage(spec, surface, {
      resolveMediaUrl: ctx.resolveMediaUrl,
      scopeContext: ctx.scopeContext,
      strictV1: ctx.strictV1,
      surfaceCatalogId: ctx.surfaceCatalogId,
    }),
  A2UI_BASIC_CATALOG_ID,
);
globalComponentRegistry.register(
  "Icon",
  (spec, surface, ctx) => renderIcon(spec, surface, ctx),
  A2UI_BASIC_CATALOG_ID,
);
globalComponentRegistry.register(
  "Video",
  (spec, surface, ctx) =>
    renderVideo(spec, surface, {
      resolveMediaUrl: ctx.resolveMediaUrl,
      scopeContext: ctx.scopeContext,
      strictV1: ctx.strictV1,
      surfaceCatalogId: ctx.surfaceCatalogId,
    }),
  A2UI_BASIC_CATALOG_ID,
);
globalComponentRegistry.register(
  "AudioPlayer",
  (spec, surface, ctx) =>
    renderAudioPlayer(spec, surface, {
      resolveMediaUrl: ctx.resolveMediaUrl,
      scopeContext: ctx.scopeContext,
      strictV1: ctx.strictV1,
      surfaceCatalogId: ctx.surfaceCatalogId,
    }),
  A2UI_BASIC_CATALOG_ID,
);
globalComponentRegistry.register(
  "List",
  (spec, surface, ctx) =>
    renderList(spec, surface, {
      renderComponent: ctx.renderComponent,
      scopeContext: ctx.scopeContext,
    } as any),
  A2UI_BASIC_CATALOG_ID,
);
globalComponentRegistry.register(
  "Card",
  (spec, surface, ctx) =>
    renderCard(spec, surface, { renderComponent: ctx.renderComponent }),
  A2UI_BASIC_CATALOG_ID,
);
globalComponentRegistry.register(
  "Tabs",
  (spec, surface, ctx) =>
    renderTabs(spec, surface, {
      renderComponent: ctx.renderComponent,
      scopeContext: ctx.scopeContext,
      strictV1: ctx.strictV1,
      surfaceCatalogId: ctx.surfaceCatalogId,
    }),
  A2UI_BASIC_CATALOG_ID,
);
globalComponentRegistry.register(
  "Modal",
  (spec, surface, ctx) =>
    renderModal(spec, surface, {
      renderComponent: ctx.renderComponent,
      attachModalOverlay: ctx.attachModalOverlay,
    }),
  A2UI_BASIC_CATALOG_ID,
);
globalComponentRegistry.register(
  "Divider",
  (spec, surface) => renderDivider(spec, surface),
  A2UI_BASIC_CATALOG_ID,
);
globalComponentRegistry.register(
  "CheckBox",
  (spec, surface, ctx) =>
    renderCheckBox(spec, surface, {
      dispatchAction: ctx.dispatchAction,
      dispatchActionMeta: ctx.dispatchActionMeta,
      updateDataModelPointer: ctx.updateDataModelPointer,
      scopeContext: ctx.scopeContext,
      strictV1: ctx.strictV1,
      surfaceCatalogId: ctx.surfaceCatalogId,
    }),
  A2UI_BASIC_CATALOG_ID,
);
globalComponentRegistry.register(
  "ChoicePicker",
  (spec, surface, ctx) =>
    renderChoicePicker(spec, surface, {
      updateDataModelPointer: ctx.updateDataModelPointer,
      scopeContext: ctx.scopeContext,
      strictV1: ctx.strictV1,
      surfaceCatalogId: ctx.surfaceCatalogId,
    }),
  A2UI_BASIC_CATALOG_ID,
);
globalComponentRegistry.register(
  "Slider",
  (spec, surface, ctx) =>
    renderSlider(spec, surface, {
      updateDataModelPointer: ctx.updateDataModelPointer,
      scopeContext: ctx.scopeContext,
      strictV1: ctx.strictV1,
      surfaceCatalogId: ctx.surfaceCatalogId,
    }),
  A2UI_BASIC_CATALOG_ID,
);
globalComponentRegistry.register(
  "DateTimeInput",
  (spec, surface, ctx) =>
    renderDateTimeInput(spec, surface, {
      updateDataModelPointer: ctx.updateDataModelPointer,
      scopeContext: ctx.scopeContext,
      strictV1: ctx.strictV1,
      surfaceCatalogId: ctx.surfaceCatalogId,
    }),
  A2UI_BASIC_CATALOG_ID,
);

// Register ShadowClaw extension catalog components (mixed via @catalogId)
globalCatalogRegistry.register(
  A2UI_SHADOWCLAW_CATALOG_ID,
  SHADOWCLAW_CATALOG_DEFINITION,
);
globalComponentRegistry.register(
  "CodeBlock",
  (spec, surface, ctx) => renderCodeBlock(spec as any, surface, ctx),
  A2UI_SHADOWCLAW_CATALOG_ID,
);
globalComponentRegistry.register(
  "FileLink",
  (spec, surface, ctx) => renderFileLink(spec as any, surface, ctx),
  A2UI_SHADOWCLAW_CATALOG_ID,
);
globalComponentRegistry.register(
  "DataTable",
  (spec, surface, ctx) => renderDataTable(spec as any, surface, ctx),
  A2UI_SHADOWCLAW_CATALOG_ID,
);
globalComponentRegistry.register(
  "Badge",
  (spec, surface, ctx) => renderBadge(spec as any, surface, ctx),
  A2UI_SHADOWCLAW_CATALOG_ID,
);

// Register basic functions
registerBasicFunctions();
