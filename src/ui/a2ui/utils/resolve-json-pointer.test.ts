import {
  resolveJsonPointer,
  resolveScopedPointer,
} from "./resolve-json-pointer.js";

describe("resolveJsonPointer", () => {
  const obj = { a: { b: { c: 42 } }, arr: [1, 2, 3] };

  it("returns root object for empty pointer", () => {
    expect(resolveJsonPointer(obj, "")).toBe(obj);
  });

  it("returns root object for '/'", () => {
    expect(resolveJsonPointer(obj, "/")).toBe(obj);
  });

  it("resolves top-level key", () => {
    expect(resolveJsonPointer(obj, "/a")).toEqual({ b: { c: 42 } });
  });

  it("resolves nested key", () => {
    expect(resolveJsonPointer(obj, "/a/b/c")).toBe(42);
  });

  it("returns undefined for missing path", () => {
    expect(resolveJsonPointer(obj, "/x/y")).toBeUndefined();
  });
});

describe("resolveScopedPointer (collection scope & absolute paths)", () => {
  const dataModel = {
    title: "Users",
    users: [
      { firstName: "Alice", address: { city: "NYC" } },
      { firstName: "Bob", address: { city: "Berlin" } },
    ],
  };

  it("resolves absolute paths from root dataModel even inside scopeContext", () => {
    const scope = {
      arrayPath: "/users",
      index: 1,
      itemValue: dataModel.users[1],
    };
    expect(resolveScopedPointer(dataModel, "/title", scope)).toBe("Users");
    expect(resolveScopedPointer(dataModel, "/users/0/firstName", scope)).toBe(
      "Alice",
    );
  });

  it("resolves relative paths against itemValue in collection scope", () => {
    const scope = {
      arrayPath: "/users",
      index: 1,
      itemValue: dataModel.users[1],
    };
    expect(resolveScopedPointer(dataModel, "firstName", scope)).toBe("Bob");
    expect(resolveScopedPointer(dataModel, "address/city", scope)).toBe(
      "Berlin",
    );
  });

  it("falls back to legacy /@index and /@item inside scopeContext", () => {
    const scope = {
      arrayPath: "/users",
      index: 0,
      itemValue: dataModel.users[0],
    };
    expect(resolveScopedPointer(dataModel, "/@index", scope)).toBe(0);
    expect(resolveScopedPointer(dataModel, "/@item/firstName", scope)).toBe(
      "Alice",
    );
  });
});
