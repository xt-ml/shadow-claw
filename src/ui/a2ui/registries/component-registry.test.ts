import {
  ComponentRegistry,
  globalComponentRegistry,
} from "./component-registry.js";

describe("component-registry", () => {
  it("registers and retrieves component renderers", () => {
    const registry = new ComponentRegistry();
    const renderer = () => document.createElement("div");

    registry.register("test-component", renderer);
    expect(registry.get("test-component")).toBe(renderer);
    expect(registry.get("non-existent")).toBeUndefined();
  });

  it("provides globalComponentRegistry instance", () => {
    expect(globalComponentRegistry).toBeInstanceOf(ComponentRegistry);
  });

  it("supports catalog-scoped component registration and strict resolution", () => {
    const registry = new ComponentRegistry();
    const basicBtn = () => document.createElement("button");
    const customBtn = () => document.createElement("a");

    registry.register("Button", basicBtn, "catalog:basic");
    registry.register("Button", customBtn, "catalog:custom");

    expect(registry.get("Button", "catalog:basic")).toBe(basicBtn);
    expect(registry.get("Button", "catalog:custom")).toBe(customBtn);
    expect(
      registry.get("Button", "catalog:unknown", { strictCatalog: true }),
    ).toBeUndefined();
  });
});
