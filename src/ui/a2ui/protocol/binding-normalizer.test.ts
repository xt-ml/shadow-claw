import { describe, expect, it } from "@jest/globals";
import {
  normalizeBindingsInComponents,
  normalizeBindingsInDynamicValue,
  normalizeComponentMixins,
} from "./binding-normalizer.js";

describe("binding-normalizer", () => {
  it("upgrades { path } and { $dataModel } to { '@path' } in dynamic values", () => {
    expect(normalizeBindingsInDynamicValue({ path: "/user/name" })).toEqual({
      "@path": "/user/name",
    });
    expect(
      normalizeBindingsInDynamicValue({ $dataModel: "/user/email" }),
    ).toEqual({
      "@path": "/user/email",
    });
  });

  it("upgrades { call, args } to { '@call', args } recursively", () => {
    expect(
      normalizeBindingsInDynamicValue({
        call: "formatString",
        args: { value: "Hello ${/name}", extra: { path: "/other" } },
      }),
    ).toEqual({
      "@call": "formatString",
      args: { value: "Hello ${/name}", extra: { "@path": "/other" } },
    });
  });

  it("preserves already canonical @path and @call values", () => {
    const canonical = {
      "@call": "formatNumber",
      catalogId:
        "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json",
      args: { value: { "@path": "/price" }, decimals: 2 },
    };
    expect(normalizeBindingsInDynamicValue(canonical)).toEqual(canonical);
  });

  it("upgrades component root mixin keys without touching ChildList template path or catalogId on FunctionCall", () => {
    const legacyComponents = [
      {
        id: "list_1",
        component: "List",
        children: { path: "/items", componentId: "item_card" },
        accessibility: { label: { path: "/listLabel" }, live: "polite" },
        metadata: { extensions: { tag: "list" } },
        catalogId: "custom:catalog",
      },
      {
        id: "email_field",
        component: "TextField",
        label: "Email",
        value: { path: "/email" },
        checks: [
          {
            rule: {
              call: "email",
              args: { value: { $dataModel: "/email" } },
            },
            errorMessage: "Bad email",
          },
        ],
      },
      {
        id: "legacy_regex_field",
        component: "TextField",
        label: "Code",
        value: { path: "/code" },
        validationRegexp: "^[A-Z]{3}$",
      },
      {
        id: "submit_btn",
        component: "Button",
        child: "submit_lbl",
        action: {
          event: {
            name: "submit",
            userMessage: {
              call: "formatString",
              args: { value: "Submitting ${/email}" },
            },
            context: {
              email: { path: "/email" },
              nested: {
                call: "capitalize",
                args: { value: { path: "/name" } },
              },
            },
          },
        },
      },
    ];

    const normalized = normalizeBindingsInComponents(legacyComponents);

    // ChildList template MUST keep bare `path`!
    expect(normalized[0]["children"]).toEqual({
      path: "/items",
      componentId: "item_card",
    });
    expect(normalized[0]["@accessibility"]).toEqual({
      label: { "@path": "/listLabel" },
      live: "polite",
    });
    expect(normalized[0]["accessibility"]).toBeUndefined();
    expect(normalized[0]["@metadata"]).toEqual({ extensions: { tag: "list" } });
    expect(normalized[0]["@catalogId"]).toBe("custom:catalog");

    // Legacy checks -> @checks with condition + message
    expect(normalized[1]["@checks"]).toEqual([
      {
        condition: {
          "@call": "email",
          args: { value: { "@path": "/email" } },
        },
        message: "Bad email",
      },
    ]);
    expect(normalized[1]["checks"]).toBeUndefined();

    // Deprecated validationRegexp -> @checks regex rule
    expect(normalized[2]["@checks"]).toEqual([
      {
        condition: {
          "@call": "regex",
          args: { value: { "@path": "/code" }, pattern: "^[A-Z]{3}$" },
        },
        message: "Invalid value",
      },
    ]);
    expect(normalized[2]["validationRegexp"]).toBeUndefined();

    // action.event.context and userMessage normalized
    expect((normalized[3]["action"] as any).event).toEqual({
      name: "submit",
      userMessage: {
        "@call": "formatString",
        args: { value: "Submitting ${/email}" },
      },
      context: {
        email: { "@path": "/email" },
        nested: {
          "@call": "capitalize",
          args: { value: { "@path": "/name" } },
        },
      },
    });
  });

  it("does not overwrite existing @-prefixed mixin keys", () => {
    const input = {
      id: "btn",
      component: "Button",
      child: "lbl",
      "@accessibility": { label: "Canonical" },
      metadata: { extensions: { x: 1 } },
      action: { id: "legacy_id" },
    };
    const out = normalizeComponentMixins(input);
    expect(out["@accessibility"]).toEqual({ label: "Canonical" });
    expect(out["@metadata"]).toEqual({ extensions: { x: 1 } });
    expect(out["action"]).toEqual({ event: { name: "legacy_id" } });
  });
});
