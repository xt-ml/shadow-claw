import type {
  A2UIScopeContext,
  A2UIValidationResult,
} from "../protocol/types.js";

export type CallableBoundary = "rendererOnly" | "agentOnly" | "rendererOrAgent";

export interface FunctionExecutionContext {
  dataModel: Record<string, unknown>;
  scopeContext?: A2UIScopeContext;
  caller?: "renderer" | "agent";
  isUserActivation?: boolean;
  strictV1?: boolean;
  catalogId?: string;
  surfaceCatalogId?: string;
}

export interface FunctionDefinition {
  name: string;
  catalogId?: string;
  callableFrom?: CallableBoundary;
  allowedCallers?: CallableBoundary;
  requiresUserActivation?: boolean;
  returnType?: string;
  evaluate: (
    args: Record<string, any>,
    context: FunctionExecutionContext,
  ) => any;
}

function makeKey(catalogId: string | undefined, name: string): string {
  return catalogId ? `${catalogId}::${name}` : name;
}

export class FunctionRegistry {
  private functions = new Map<string, FunctionDefinition>();

  register(definition: FunctionDefinition): void {
    if (definition.catalogId) {
      this.functions.set(
        makeKey(definition.catalogId, definition.name),
        definition,
      );
    }
    // Also index by unqualified name as default fallback when no catalog override exists
    if (!definition.catalogId || !this.functions.has(definition.name)) {
      this.functions.set(definition.name, definition);
    }
  }

  get(name: string, catalogId?: string): FunctionDefinition | undefined {
    if (catalogId) {
      const scoped = this.functions.get(makeKey(catalogId, name));
      if (scoped) return scoped;
    }
    return this.functions.get(name);
  }

  execute(
    name: string,
    args: Record<string, any>,
    context: FunctionExecutionContext,
  ): any {
    const resolvedCatalog = context.catalogId ?? context.surfaceCatalogId;
    const fn = this.get(name, resolvedCatalog);
    if (!fn) {
      throw new Error(`INVALID_FUNCTION_CALL: Unregistered function ${name}`);
    }

    const boundary = fn.allowedCallers ?? fn.callableFrom ?? "rendererOrAgent";
    if (context.caller === "agent" && boundary === "rendererOnly") {
      throw new Error(
        `INVALID_FUNCTION_CALL: Function ${name} is rendererOnly and cannot be invoked by the agent`,
      );
    }
    if (context.caller === "renderer" && boundary === "agentOnly") {
      throw new Error(
        `INVALID_FUNCTION_CALL: Function ${name} is agentOnly and must be routed via callAgentFunction`,
      );
    }

    if (fn.requiresUserActivation && context.isUserActivation === false) {
      throw new Error(
        `EXPRESSION_ERROR: Function ${name} requires user activation`,
      );
    }

    return fn.evaluate(args, context);
  }
}

export function coerceValidationResultToBoolean(value: unknown): boolean {
  if (typeof value === "boolean") return value;
  if (
    typeof value === "object" &&
    value !== null &&
    "valid" in value &&
    typeof (value as A2UIValidationResult).valid === "boolean"
  ) {
    return (value as A2UIValidationResult).valid;
  }
  if (typeof value === "string") {
    return value.trim().toLowerCase() === "true";
  }
  if (typeof value === "number") {
    return value !== 0 && !Number.isNaN(value);
  }
  return false;
}

// Global default registry
export const globalFunctionRegistry = new FunctionRegistry();
