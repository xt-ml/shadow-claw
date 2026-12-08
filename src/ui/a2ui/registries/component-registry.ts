import { A2UI_BASIC_CATALOG_ID } from "../protocol/types.js";
import type { SurfaceState } from "../../../components/types.js";

// A render callback that returns an HTMLElement or null
export type ComponentRenderCallback = (
  spec: any,
  surface: SurfaceState,
  context: Record<string, any>,
) => HTMLElement | null;

export interface ComponentLookupOptions {
  strictCatalog?: boolean;
}

function makeComponentKey(catalogId: string, componentName: string): string {
  return `${catalogId}::${componentName}`;
}

export class ComponentRegistry {
  private renderers = new Map<string, ComponentRenderCallback>();
  private defaultRenderers = new Map<string, ComponentRenderCallback>();

  register(
    componentName: string,
    renderCallback: ComponentRenderCallback,
    catalogId: string = A2UI_BASIC_CATALOG_ID,
  ): void {
    this.renderers.set(
      makeComponentKey(catalogId, componentName),
      renderCallback,
    );
    if (
      catalogId === A2UI_BASIC_CATALOG_ID ||
      !this.defaultRenderers.has(componentName)
    ) {
      this.defaultRenderers.set(componentName, renderCallback);
    }
  }

  get(
    componentName: string,
    catalogId?: string,
    options: ComponentLookupOptions = {},
  ): ComponentRenderCallback | undefined {
    if (catalogId) {
      const scoped = this.renderers.get(
        makeComponentKey(catalogId, componentName),
      );
      if (scoped) return scoped;
      if (options.strictCatalog) return undefined;
    } else if (options.strictCatalog) {
      return undefined;
    }
    return this.defaultRenderers.get(componentName);
  }
}

// Global default registry
export const globalComponentRegistry = new ComponentRegistry();
