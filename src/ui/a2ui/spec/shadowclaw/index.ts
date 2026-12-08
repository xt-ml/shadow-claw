import shadowClawCatalog from "./catalog.json" with { type: "json" };
import type { CatalogDefinition } from "../../registries/catalog-registry.js";

export const SHADOWCLAW_CATALOG_DEFINITION =
  shadowClawCatalog as unknown as CatalogDefinition;
