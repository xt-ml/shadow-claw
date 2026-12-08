import {
  availableCatalogs,
  call_renderer_function,
  list_components,
  render_component,
} from "../tools/a2ui.js";

import {
  A2UI_BASIC_CATALOG_ID,
  BASIC_CATALOG_REFERENCE,
} from "../../ui/a2ui/types.js";

describe("availableCatalogs", () => {
  it("exposes only the Basic catalog", () => {
    expect(availableCatalogs.basic).toBe(A2UI_BASIC_CATALOG_ID);
    expect((availableCatalogs as any).minimal).toBeUndefined();
  });

  it("all array has Basic catalog entry", () => {
    expect(availableCatalogs.all).toContain(A2UI_BASIC_CATALOG_ID);
  });
});

describe("list_components tool definition", () => {
  it("has correct name and empty required array", () => {
    expect(list_components.name).toBe("list_components");
    expect((list_components.input_schema as any).required).toEqual([]);
    expect(list_components.description).toContain("Basic");
  });
});

describe("render_component tool definition", () => {
  it("supports action/surfaceId and batched messages array", () => {
    expect(render_component.name).toBe("render_component");
    const props = (render_component.input_schema as any).properties;
    const actionEnum = props.action.enum as string[];
    expect(actionEnum).toEqual([
      "createSurface",
      "updateComponents",
      "updateDataModel",
      "deleteSurface",
    ]);
    expect(props.components.type).toBe("array");
    expect(props.rootComponentId).toBeUndefined();
    expect(props.path).toBeDefined();
    expect(props.value).toBeDefined();
    // value must accept any JSON type (number, boolean, object, array, string, null)
    expect(props.value.type).toBeUndefined();
    expect(props.catalogId).toBeDefined();
    expect(props.sendDataModel).toBeDefined();
    expect(props.metadata).toBeDefined();
    expect(props.messages.type).toBe("array");
    expect(props.patches).toBeUndefined();
    expect(render_component.description.toLowerCase()).not.toContain("minimal");
  });
});

describe("call_renderer_function tool definition", () => {
  it("requires functionName and defines optional surfaceId, catalogId, args, functionCallId", () => {
    expect(call_renderer_function.name).toBe("call_renderer_function");
    expect((call_renderer_function.input_schema as any).required).toEqual([
      "functionName",
    ]);
    const props = (call_renderer_function.input_schema as any).properties;
    expect(props.surfaceId).toBeDefined();
    expect(props.functionName).toBeDefined();
    expect(props.catalogId).toBeDefined();
    expect(props.args).toBeDefined();
    expect(props.functionCallId).toBeDefined();
  });
});

describe("BASIC_CATALOG_REFERENCE", () => {
  it("mentions all Basic component types and v1.0 canonical syntax", () => {
    expect(BASIC_CATALOG_REFERENCE).toContain("Text");
    expect(BASIC_CATALOG_REFERENCE).toContain("Button");
    expect(BASIC_CATALOG_REFERENCE).toContain("TextField");
    expect(BASIC_CATALOG_REFERENCE).toContain("CheckBox");
    expect(BASIC_CATALOG_REFERENCE).toContain(A2UI_BASIC_CATALOG_ID);
    expect(BASIC_CATALOG_REFERENCE).toContain('{"@path":"/');
    expect(BASIC_CATALOG_REFERENCE).toContain('"id":"root"');
    expect(BASIC_CATALOG_REFERENCE).toContain('"event"');
    expect(BASIC_CATALOG_REFERENCE).toContain('"name"');
    expect(BASIC_CATALOG_REFERENCE).toContain("updateDataModel");
    expect(BASIC_CATALOG_REFERENCE).not.toContain('"patches"');
  });
});
