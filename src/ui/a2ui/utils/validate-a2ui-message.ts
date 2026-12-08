import { Validator } from "@cfworker/json-schema";
import type { OutputUnit } from "@cfworker/json-schema";

import { isValidUAX31Identifier } from "../registries/catalog-registry.js";
import {
  agentCapabilitiesSchema,
  agentToRendererListSchema,
  agentToRendererSchema,
  basicCatalogSchema,
  commonTypesSchema,
  rendererCapabilitiesSchema,
  rendererDataModelSchema,
  rendererToAgentListSchema,
  rendererToAgentSchema,
} from "../spec/v1_0/index.js";

export interface A2UIValidationError {
  code: "VALIDATION_FAILED";
  path: string;
  message: string;
}

export interface A2UIValidationResult {
  valid: boolean;
  errors: A2UIValidationError[];
}

const CATALOG_SCHEMA_ID = "https://a2ui.org/specification/v1_0/catalog.json";
const CATALOG_REQUIRED_FN_ID = `${CATALOG_SCHEMA_ID}#/functions/required`;

function createCatalogValidatorSchema(): Record<string, unknown> {
  return {
    ...basicCatalogSchema,
    $id: CATALOG_SCHEMA_ID,
  };
}

function registerSupportSchemas(
  validator: Validator,
  options: {
    includeAgentToRenderer?: boolean;
    includeRendererToAgent?: boolean;
  } = {},
): void {
  validator.addSchema(commonTypesSchema);
  validator.addSchema(createCatalogValidatorSchema());

  // @cfworker/json-schema treats properties named "required" inside object maps
  // (such as basic_catalog.json#/functions/required) as an ignored keyword.
  // Register it explicitly so $ref "#/functions/required" resolves cleanly.
  const functionsMap = basicCatalogSchema["functions"] as
    Record<string, Record<string, unknown>> | undefined;
  if (functionsMap?.["required"]) {
    validator.addSchema({
      ...functionsMap["required"],
      $id: CATALOG_REQUIRED_FN_ID,
    });
  }

  if (options.includeAgentToRenderer) {
    validator.addSchema(agentToRendererSchema);
  }
  if (options.includeRendererToAgent) {
    validator.addSchema(rendererToAgentSchema);
  }
}

let cachedAgentToRendererValidator: Validator | null = null;
let cachedAgentToRendererListValidator: Validator | null = null;
let cachedRendererToAgentValidator: Validator | null = null;
let cachedRendererToAgentListValidator: Validator | null = null;
let cachedRendererCapabilitiesValidator: Validator | null = null;
let cachedAgentCapabilitiesValidator: Validator | null = null;
let cachedRendererDataModelValidator: Validator | null = null;

function getAgentToRendererValidator(): Validator {
  if (!cachedAgentToRendererValidator) {
    const v = new Validator(agentToRendererSchema, "2020-12");
    registerSupportSchemas(v);
    cachedAgentToRendererValidator = v;
  }
  return cachedAgentToRendererValidator;
}

function getAgentToRendererListValidator(): Validator {
  if (!cachedAgentToRendererListValidator) {
    const v = new Validator(agentToRendererListSchema, "2020-12");
    registerSupportSchemas(v, { includeAgentToRenderer: true });
    cachedAgentToRendererListValidator = v;
  }
  return cachedAgentToRendererListValidator;
}

function getRendererToAgentValidator(): Validator {
  if (!cachedRendererToAgentValidator) {
    const v = new Validator(rendererToAgentSchema, "2020-12");
    registerSupportSchemas(v);
    cachedRendererToAgentValidator = v;
  }
  return cachedRendererToAgentValidator;
}

function getRendererToAgentListValidator(): Validator {
  if (!cachedRendererToAgentListValidator) {
    const v = new Validator(rendererToAgentListSchema, "2020-12");
    registerSupportSchemas(v, { includeRendererToAgent: true });
    cachedRendererToAgentListValidator = v;
  }
  return cachedRendererToAgentListValidator;
}

function getRendererCapabilitiesValidator(): Validator {
  if (!cachedRendererCapabilitiesValidator) {
    const v = new Validator(rendererCapabilitiesSchema, "2020-12");
    registerSupportSchemas(v);
    cachedRendererCapabilitiesValidator = v;
  }
  return cachedRendererCapabilitiesValidator;
}

function getAgentCapabilitiesValidator(): Validator {
  if (!cachedAgentCapabilitiesValidator) {
    const v = new Validator(agentCapabilitiesSchema, "2020-12");
    registerSupportSchemas(v);
    cachedAgentCapabilitiesValidator = v;
  }
  return cachedAgentCapabilitiesValidator;
}

function getRendererDataModelValidator(): Validator {
  if (!cachedRendererDataModelValidator) {
    const v = new Validator(rendererDataModelSchema, "2020-12");
    registerSupportSchemas(v);
    cachedRendererDataModelValidator = v;
  }
  return cachedRendererDataModelValidator;
}

function toJsonPointer(instanceLocation: string): string {
  if (!instanceLocation || instanceLocation === "#") {
    return "/";
  }
  return instanceLocation.startsWith("#")
    ? instanceLocation.slice(1) || "/"
    : instanceLocation;
}

function formatSchemaErrors(errors: OutputUnit[]): A2UIValidationError[] {
  return errors.map((err) => ({
    code: "VALIDATION_FAILED",
    path: toJsonPointer(err.instanceLocation),
    message: err.error,
  }));
}

function checkComponentIds(msg: unknown, prefix = ""): A2UIValidationError[] {
  if (!msg || typeof msg !== "object") {
    return [];
  }
  const obj = msg as Record<string, unknown>;
  const errors: A2UIValidationError[] = [];

  const checkComponentsArray = (
    components: unknown,
    basePath: string,
  ): void => {
    if (!Array.isArray(components)) return;
    components.forEach((comp, idx) => {
      if (comp && typeof comp === "object" && "id" in comp) {
        const id = (comp as Record<string, unknown>)["id"];
        if (typeof id === "string" && !isValidUAX31Identifier(id)) {
          errors.push({
            code: "VALIDATION_FAILED",
            path: `${basePath}/components/${idx}/id`,
            message: `Component id "${id}" does not conform to UAX #31 identifier rules.`,
          });
        }
      }
    });
  };

  if (obj["createSurface"] && typeof obj["createSurface"] === "object") {
    const cs = obj["createSurface"] as Record<string, unknown>;
    checkComponentsArray(cs["components"], `${prefix}/createSurface`);
  }
  if (obj["updateComponents"] && typeof obj["updateComponents"] === "object") {
    const uc = obj["updateComponents"] as Record<string, unknown>;
    checkComponentsArray(uc["components"], `${prefix}/updateComponents`);
  }

  return errors;
}

export function validateAgentToRendererMessage(
  message: unknown,
): A2UIValidationResult {
  const schemaResult = getAgentToRendererValidator().validate(message);
  const errors = [
    ...formatSchemaErrors(schemaResult.errors),
    ...checkComponentIds(message),
  ];
  return {
    valid: schemaResult.valid && errors.length === 0,
    errors,
  };
}

export function validateAgentToRendererMessageList(
  messages: unknown,
): A2UIValidationResult {
  const schemaResult = getAgentToRendererListValidator().validate(messages);
  const idErrors: A2UIValidationError[] = Array.isArray(messages)
    ? messages.flatMap((m, i) => checkComponentIds(m, `/${i}`))
    : [];
  const errors = [...formatSchemaErrors(schemaResult.errors), ...idErrors];
  return {
    valid: schemaResult.valid && errors.length === 0,
    errors,
  };
}

export function validateRendererToAgentMessage(
  message: unknown,
): A2UIValidationResult {
  const schemaResult = getRendererToAgentValidator().validate(message);
  return {
    valid: schemaResult.valid,
    errors: formatSchemaErrors(schemaResult.errors),
  };
}

export function validateRendererToAgentMessageList(
  messages: unknown,
): A2UIValidationResult {
  const schemaResult = getRendererToAgentListValidator().validate(messages);
  return {
    valid: schemaResult.valid,
    errors: formatSchemaErrors(schemaResult.errors),
  };
}

export function validateRendererCapabilities(
  capabilities: unknown,
): A2UIValidationResult {
  const schemaResult =
    getRendererCapabilitiesValidator().validate(capabilities);
  return {
    valid: schemaResult.valid,
    errors: formatSchemaErrors(schemaResult.errors),
  };
}

export function validateAgentCapabilities(
  capabilities: unknown,
): A2UIValidationResult {
  const schemaResult = getAgentCapabilitiesValidator().validate(capabilities);
  return {
    valid: schemaResult.valid,
    errors: formatSchemaErrors(schemaResult.errors),
  };
}

export function validateRendererDataModel(
  dataModel: unknown,
): A2UIValidationResult {
  const schemaResult = getRendererDataModelValidator().validate(dataModel);
  return {
    valid: schemaResult.valid,
    errors: formatSchemaErrors(schemaResult.errors),
  };
}
