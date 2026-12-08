/**
 * A2UI v1.0 DOM-Free Message Processor
 *
 * Stateful protocol engine shared across Browser Web Components, Node CLI,
 * in-house TTY Renderer, and tests. Contains zero DOM or browser globals.
 */

import { ulid } from "../../../utils/ulid.js";
import { isValidUAX31Identifier } from "../registries/catalog-registry.js";
import { globalFunctionRegistry } from "../registries/function-registry.js";
import { applyDataModelUpdate } from "../utils/apply-data-model-update.js";
import { normaliseComponentsToMap } from "../utils/normalise-components-to-map.js";
import {
  extractFunctionCall,
  resolveDynamicString,
  resolveDynamicValue,
} from "../utils/resolve-dynamic-string.js";
import { resolveScopedPointer } from "../utils/resolve-json-pointer.js";
import { decodeAgentToRendererMessage } from "./codec.js";
import {
  A2UI_PROTOCOL_VERSION,
  type A2UIComponentCommon,
  type A2UIExtensions,
  type A2UIFunctionCall,
  type A2UIRendererDataModel,
  type A2UIScopeContext,
  type A2UISourceVersion,
  type ActionMessage,
  type CallAgentFunctionMessage,
  type ErrorMessage,
  type RendererFunctionResponseMessage,
} from "./types.js";

export interface ManagedSurfaceState {
  surfaceId: string;
  catalogId?: string;
  sendDataModel: boolean;
  metadata?: { extensions?: A2UIExtensions };
  components: Record<string, A2UIComponentCommon>;
  dataModel: Record<string, unknown>;
  rootComponentId: string;
  sourceVersion: A2UISourceVersion;
}

export interface ProcessMessageResult {
  ok: boolean;
  surfaceId?: string;
  changed: boolean;
  error?: ErrorMessage;
  functionResponse?: RendererFunctionResponseMessage;
}

interface PendingAgentCall {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}

function resolveContextEntry(
  val: unknown,
  dataModel: Record<string, unknown>,
  scopeContext?: A2UIScopeContext,
  surfaceCatalogId?: string,
  strictV1 = true,
): unknown {
  if (Array.isArray(val)) {
    return val.map((item) =>
      resolveContextEntry(
        item,
        dataModel,
        scopeContext,
        surfaceCatalogId,
        strictV1,
      ),
    );
  }
  if (!isPlainObject(val)) {
    return val;
  }

  if ("@path" in val && typeof val["@path"] === "string") {
    return resolveScopedPointer(dataModel, val["@path"], scopeContext);
  }
  if (!strictV1) {
    if (
      "path" in val &&
      typeof val["path"] === "string" &&
      Object.keys(val).length === 1
    ) {
      return resolveScopedPointer(dataModel, val["path"], scopeContext);
    }
    if ("$dataModel" in val && typeof val["$dataModel"] === "string") {
      return resolveScopedPointer(dataModel, val["$dataModel"], scopeContext);
    }
  }
  if (extractFunctionCall(val, strictV1)) {
    return resolveDynamicValue(val, dataModel, {
      scopeContext,
      strictV1,
      surfaceCatalogId,
      isUserActivation: false,
    });
  }

  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(val)) {
    out[k] = resolveContextEntry(
      v,
      dataModel,
      scopeContext,
      surfaceCatalogId,
      strictV1,
    );
  }
  return out;
}

export class A2UIMessageProcessor {
  private surfaces = new Map<string, ManagedSurfaceState>();
  private pendingAgentCalls = new Map<string, PendingAgentCall>();
  private activeSurfaceId: string | null = null;
  private listeners = new Set<(surfaceId: string | null) => void>();

  onChange(listener: (surfaceId: string | null) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notify(surfaceId: string | null): void {
    for (const listener of this.listeners) {
      listener(surfaceId);
    }
  }

  getSurface(surfaceId: string): ManagedSurfaceState | undefined {
    return this.surfaces.get(surfaceId);
  }

  getActiveSurfaceId(): string | null {
    return this.activeSurfaceId;
  }

  getActiveSurface(): ManagedSurfaceState | undefined {
    return this.activeSurfaceId
      ? this.surfaces.get(this.activeSurfaceId)
      : undefined;
  }

  listSurfaceIds(): string[] {
    return Array.from(this.surfaces.keys());
  }

  /**
   * Process a sequential batch of messages without repainting mid-batch.
   */
  processMessages(rawMessages: unknown[]): ProcessMessageResult[] {
    const results: ProcessMessageResult[] = [];
    let lastChangedSurfaceId: string | null = null;
    let anyChanged = false;

    for (const raw of rawMessages) {
      const res = this.processMessageInternal(raw);
      results.push(res);
      if (res.changed) {
        anyChanged = true;
        if (res.surfaceId) {
          lastChangedSurfaceId = res.surfaceId;
        }
      }
    }

    if (anyChanged) {
      this.notify(lastChangedSurfaceId ?? this.activeSurfaceId);
    }

    return results;
  }

  processMessage(raw: unknown): ProcessMessageResult {
    const res = this.processMessageInternal(raw);
    if (res.changed) {
      this.notify(res.surfaceId ?? this.activeSurfaceId);
    }
    return res;
  }

  private processMessageInternal(raw: unknown): ProcessMessageResult {
    const decoded = decodeAgentToRendererMessage(raw);
    if (!decoded) {
      return {
        ok: false,
        changed: false,
        error: {
          version: A2UI_PROTOCOL_VERSION,
          error: {
            code: "VALIDATION_FAILED",
            surfaceId: this.activeSurfaceId ?? "",
            path: "/",
            message: "Unrecognized A2UI agent-to-renderer message envelope.",
          },
        },
      };
    }

    const { message, sourceVersion } = decoded;

    if ("createSurface" in message) {
      const cs = message.createSurface;
      const existing = this.surfaces.get(cs.surfaceId);
      if (existing && sourceVersion === "1.0") {
        return {
          ok: false,
          surfaceId: cs.surfaceId,
          changed: false,
          error: {
            version: A2UI_PROTOCOL_VERSION,
            error: {
              code: "INTEGRITY_ERROR",
              surfaceId: cs.surfaceId,
              message: `Surface "${cs.surfaceId}" already exists; deleteSurface must precede re-creation.`,
            },
          },
        };
      }

      const { validMap, error } = this.validateAndNormaliseComponents(
        cs.surfaceId,
        cs.components ?? [],
        sourceVersion === "1.0",
      );

      this.surfaces.set(cs.surfaceId, {
        surfaceId: cs.surfaceId,
        catalogId: cs.catalogId,
        sendDataModel: cs.sendDataModel ?? false,
        metadata: cs.metadata,
        components: validMap,
        dataModel: { ...(cs.dataModel ?? {}) },
        rootComponentId: "root",
        sourceVersion,
      });
      this.activeSurfaceId = cs.surfaceId;

      return {
        ok: !error,
        surfaceId: cs.surfaceId,
        changed: true,
        ...(error ? { error } : {}),
      };
    }

    if ("updateComponents" in message) {
      const uc = message.updateComponents;
      const surface = this.surfaces.get(uc.surfaceId);
      if (!surface) {
        return {
          ok: false,
          surfaceId: uc.surfaceId,
          changed: false,
          error: {
            version: A2UI_PROTOCOL_VERSION,
            error: {
              code: "INTEGRITY_ERROR",
              surfaceId: uc.surfaceId,
              message: `Cannot updateComponents: surface "${uc.surfaceId}" does not exist.`,
            },
          },
        };
      }

      const { validMap, error } = this.validateAndNormaliseComponents(
        uc.surfaceId,
        uc.components ?? [],
        sourceVersion === "1.0",
      );

      this.surfaces.set(uc.surfaceId, {
        ...surface,
        components: {
          ...surface.components,
          ...validMap,
        },
      });
      this.activeSurfaceId = uc.surfaceId;

      return {
        ok: !error,
        surfaceId: uc.surfaceId,
        changed: Object.keys(validMap).length > 0,
        ...(error ? { error } : {}),
      };
    }

    if ("updateDataModel" in message) {
      const udm = message.updateDataModel;
      const surface = this.surfaces.get(udm.surfaceId);
      if (!surface) {
        return {
          ok: false,
          surfaceId: udm.surfaceId,
          changed: false,
          error: {
            version: A2UI_PROTOCOL_VERSION,
            error: {
              code: "INTEGRITY_ERROR",
              surfaceId: udm.surfaceId,
              message: `Cannot updateDataModel: surface "${udm.surfaceId}" does not exist.`,
            },
          },
        };
      }

      const nextDataModel = applyDataModelUpdate(
        surface.dataModel,
        udm.path,
        udm.value,
        "value" in udm,
      );

      this.surfaces.set(udm.surfaceId, {
        ...surface,
        dataModel: nextDataModel,
      });
      this.activeSurfaceId = udm.surfaceId;

      return { ok: true, surfaceId: udm.surfaceId, changed: true };
    }

    if ("deleteSurface" in message) {
      const ds = message.deleteSurface;
      const existed = this.surfaces.delete(ds.surfaceId);
      if (this.activeSurfaceId === ds.surfaceId) {
        const remaining = Array.from(this.surfaces.keys());
        this.activeSurfaceId =
          remaining.length > 0 ? remaining[remaining.length - 1] : null;
      }
      return { ok: true, surfaceId: ds.surfaceId, changed: existed };
    }

    if ("callRendererFunction" in message) {
      const crf = message.callRendererFunction;
      const surface = crf.surfaceId
        ? this.surfaces.get(crf.surfaceId)
        : undefined;

      if (crf.surfaceId && !surface) {
        return {
          ok: false,
          surfaceId: crf.surfaceId,
          changed: false,
          functionResponse: {
            version: A2UI_PROTOCOL_VERSION,
            rendererFunctionResponse: {
              functionCallId: crf.functionCallId,
              error: {
                code: "INVALID_FUNCTION_CALL",
                message: `Surface "${crf.surfaceId}" does not exist.`,
              },
            },
          },
        };
      }

      const resolvedCatalog = crf.callFunction.catalogId ?? surface?.catalogId;
      if (!resolvedCatalog && sourceVersion === "1.0") {
        return {
          ok: false,
          surfaceId: crf.surfaceId,
          changed: false,
          functionResponse: {
            version: A2UI_PROTOCOL_VERSION,
            rendererFunctionResponse: {
              functionCallId: crf.functionCallId,
              error: {
                code: "INVALID_FUNCTION_CALL",
                message:
                  "Missing catalogId on both callFunction and target surface.",
              },
            },
          },
        };
      }

      try {
        const value = globalFunctionRegistry.execute(
          crf.callFunction["@call"],
          crf.callFunction.args ?? {},
          {
            dataModel: surface?.dataModel ?? {},
            caller: "agent",
            isUserActivation: false,
            strictV1: sourceVersion === "1.0",
            catalogId: crf.callFunction.catalogId,
            surfaceCatalogId: surface?.catalogId,
          },
        );
        return {
          ok: true,
          surfaceId: crf.surfaceId,
          changed: false,
          functionResponse: {
            version: A2UI_PROTOCOL_VERSION,
            rendererFunctionResponse: {
              functionCallId: crf.functionCallId,
              value: value ?? null,
            },
          },
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const code = msg.includes("INVALID_FUNCTION_CALL")
          ? "INVALID_FUNCTION_CALL"
          : "EXECUTION_ERROR";
        return {
          ok: false,
          surfaceId: crf.surfaceId,
          changed: false,
          functionResponse: {
            version: A2UI_PROTOCOL_VERSION,
            rendererFunctionResponse: {
              functionCallId: crf.functionCallId,
              error: { code, message: msg },
            },
          },
        };
      }
    }

    if ("agentFunctionResponse" in message) {
      const afr = message.agentFunctionResponse;
      const pending = this.pendingAgentCalls.get(afr.functionCallId);
      if (pending) {
        this.pendingAgentCalls.delete(afr.functionCallId);
        if (afr.error) {
          pending.reject(new Error(`${afr.error.code}: ${afr.error.message}`));
        } else {
          pending.resolve(afr.value);
        }
      }
      return { ok: true, changed: false };
    }

    return { ok: false, changed: false };
  }

  private validateAndNormaliseComponents(
    surfaceId: string,
    components: A2UIComponentCommon[],
    enforceUax31: boolean,
  ): {
    validMap: Record<string, A2UIComponentCommon>;
    error?: ErrorMessage;
  } {
    const validList: A2UIComponentCommon[] = [];
    let firstError: ErrorMessage | undefined;

    for (let i = 0; i < components.length; i++) {
      const comp = components[i];
      if (!comp || typeof comp !== "object") continue;
      if (
        enforceUax31 &&
        typeof comp.id === "string" &&
        !isValidUAX31Identifier(comp.id)
      ) {
        if (!firstError) {
          firstError = {
            version: A2UI_PROTOCOL_VERSION,
            error: {
              code: "VALIDATION_FAILED",
              surfaceId,
              path: `/components/${i}/id`,
              message: `Component id "${comp.id}" does not conform to UAX #31 identifier rules.`,
            },
          };
        }
        continue;
      }
      validList.push(comp);
    }

    return {
      validMap: normaliseComponentsToMap(validList as any) as Record<
        string,
        A2UIComponentCommon
      >,
      error: firstError,
    };
  }

  /**
   * Apply a local two-way input binding update to a surface's dataModel.
   * Supports absolute pointers, relative pointers in collection scope, and
   * legacy `/@item/...` pointers.
   */
  updateDataModelLocal(
    surfaceId: string,
    pointer: string,
    value: unknown,
    scopeContext?: A2UIScopeContext,
  ): boolean {
    const surface = this.surfaces.get(surfaceId);
    if (!surface || !pointer) return false;

    let resolvedPointer = pointer;
    if (scopeContext) {
      if (pointer.startsWith("/@item/")) {
        resolvedPointer = `${scopeContext.arrayPath}/${scopeContext.index}/${pointer.slice("/@item/".length)}`;
      } else if (!pointer.startsWith("/")) {
        resolvedPointer = `${scopeContext.arrayPath}/${scopeContext.index}/${pointer}`;
      }
    } else if (!resolvedPointer.startsWith("/")) {
      resolvedPointer = `/${resolvedPointer}`;
    }

    this.surfaces.set(surfaceId, {
      ...surface,
      dataModel: applyDataModelUpdate(
        surface.dataModel,
        resolvedPointer,
        value,
        value !== undefined,
      ),
    });
    return true;
  }

  /**
   * Build `a2uiRendererDataModel` metadata for surfaces with `sendDataModel: true`.
   */
  getRendererDataModel(surfaceIds?: string[]): A2UIRendererDataModel | null {
    const surfaces: Record<string, Record<string, unknown>> = {};
    let count = 0;

    for (const [id, state] of this.surfaces.entries()) {
      if (surfaceIds && !surfaceIds.includes(id)) continue;
      if (!state.sendDataModel) continue;
      surfaces[id] = { ...state.dataModel };
      count++;
    }

    if (count === 0) return null;
    return {
      version: A2UI_PROTOCOL_VERSION,
      surfaces,
    };
  }

  /**
   * Build a canonical v1.0 `action` message (plus optional `a2uiRendererDataModel`
   * when `sendDataModel: true`).
   */
  buildActionMessage(
    surfaceId: string,
    sourceComponentId: string,
    eventSpec: {
      name: string;
      context?: Record<string, unknown>;
      userMessage?: unknown;
    },
    scopeContext?: A2UIScopeContext,
  ): {
    actionMessage: ActionMessage;
    rendererDataModel?: A2UIRendererDataModel;
  } {
    const surface = this.surfaces.get(surfaceId);
    const dataModel = surface?.dataModel ?? {};
    const strictV1 = surface ? surface.sourceVersion === "1.0" : false;

    const resolvedContext = eventSpec.context
      ? (resolveContextEntry(
          eventSpec.context,
          dataModel,
          scopeContext,
          surface?.catalogId,
          strictV1,
        ) as Record<string, unknown>)
      : {};

    const resolvedUserMessage =
      eventSpec.userMessage !== undefined
        ? resolveDynamicString(eventSpec.userMessage as any, dataModel, {
            scopeContext,
            strictV1,
            surfaceCatalogId: surface?.catalogId,
          })
        : undefined;

    const actionMessage: ActionMessage = {
      version: A2UI_PROTOCOL_VERSION,
      action: {
        name: eventSpec.name,
        surfaceId,
        sourceComponentId,
        timestamp: new Date().toISOString(),
        context: resolvedContext,
        ...(resolvedUserMessage ? { userMessage: resolvedUserMessage } : {}),
      },
    };

    const rendererDataModel = this.getRendererDataModel([surfaceId]);
    return {
      actionMessage,
      ...(rendererDataModel ? { rendererDataModel } : {}),
    };
  }

  /**
   * Create a `callAgentFunction` RPC message and return a promise that resolves
   * when the matching `agentFunctionResponse` arrives.
   */
  createAgentFunctionCall(
    surfaceId: string,
    callFunction: A2UIFunctionCall,
  ): {
    message: CallAgentFunctionMessage;
    promise: Promise<unknown>;
  } {
    const functionCallId = ulid();
    const promise = new Promise<unknown>((resolve, reject) => {
      this.pendingAgentCalls.set(functionCallId, { resolve, reject });
    });
    return {
      message: {
        version: A2UI_PROTOCOL_VERSION,
        callAgentFunction: {
          surfaceId,
          functionCallId,
          callFunction,
        },
      },
      promise,
    };
  }
}
