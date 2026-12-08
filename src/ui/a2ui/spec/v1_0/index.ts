import agentCapabilitiesJson from "./agent_capabilities.json" with { type: "json" };
import agentToRendererJson from "./agent_to_renderer.json" with { type: "json" };
import agentToRendererListJson from "./agent_to_renderer_list.json" with { type: "json" };
import basicCatalogJson from "./basic_catalog.json" with { type: "json" };
import catalogDefinitionJson from "./catalog_definition.json" with { type: "json" };
import commonTypesJson from "./common_types.json" with { type: "json" };
import rendererCapabilitiesJson from "./renderer_capabilities.json" with { type: "json" };
import rendererDataModelJson from "./renderer_data_model.json" with { type: "json" };
import rendererToAgentJson from "./renderer_to_agent.json" with { type: "json" };
import rendererToAgentListJson from "./renderer_to_agent_list.json" with { type: "json" };

export const commonTypesSchema = commonTypesJson as Record<string, unknown>;
export const agentToRendererSchema = agentToRendererJson as Record<
  string,
  unknown
>;
export const rendererToAgentSchema = rendererToAgentJson as Record<
  string,
  unknown
>;
export const agentToRendererListSchema = agentToRendererListJson as Record<
  string,
  unknown
>;
export const rendererToAgentListSchema = rendererToAgentListJson as Record<
  string,
  unknown
>;
export const rendererCapabilitiesSchema = rendererCapabilitiesJson as Record<
  string,
  unknown
>;
export const agentCapabilitiesSchema = agentCapabilitiesJson as Record<
  string,
  unknown
>;
export const rendererDataModelSchema = rendererDataModelJson as Record<
  string,
  unknown
>;
export const catalogDefinitionSchema = catalogDefinitionJson as Record<
  string,
  unknown
>;
export const basicCatalogSchema = basicCatalogJson as Record<string, unknown>;
