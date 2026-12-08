import { registerBasicFunctions } from "../registries/basic-functions.js";
import {
  evaluateCheckRule,
  evaluateCheckRuleDetailed,
} from "./evaluate-check-rule.js";

import type { CheckRule } from "../types.js";

beforeAll(() => {
  registerBasicFunctions();
});

describe("evaluateCheckRule", () => {
  it("required — returns null for non-empty value", () => {
    const rule: CheckRule = {
      rule: { call: "required", args: { value: { path: "/name" } } },
      errorMessage: "Name is required",
    };
    expect(evaluateCheckRule(rule, { name: "Alice" })).toBeNull();
  });

  it("required — returns error message for empty value", () => {
    const rule: CheckRule = {
      rule: { call: "required", args: { value: { path: "/name" } } },
      errorMessage: "Name is required",
    };
    expect(evaluateCheckRule(rule, { name: "" })).toBe("Name is required");
  });

  it("email — returns null for valid email", () => {
    const rule: CheckRule = {
      rule: { call: "email", args: { value: { path: "/email" } } },
      errorMessage: "Invalid email",
    };
    expect(evaluateCheckRule(rule, { email: "user@example.com" })).toBeNull();
  });

  it("email — returns error message for invalid email", () => {
    const rule: CheckRule = {
      rule: { call: "email", args: { value: { path: "/email" } } },
      errorMessage: "Invalid email",
    };
    expect(evaluateCheckRule(rule, { email: "not-an-email" })).toBe(
      "Invalid email",
    );
  });

  it("regex — returns null for matching value", () => {
    const rule: CheckRule = {
      rule: {
        call: "regex",
        args: { value: { path: "/code" }, pattern: "^[A-Z]{3}$" },
      },
      errorMessage: "Invalid code",
    };
    expect(evaluateCheckRule(rule, { code: "ABC" })).toBeNull();
  });

  it("regex — returns error for non-matching value", () => {
    const rule: CheckRule = {
      rule: {
        call: "regex",
        args: { value: { path: "/code" }, pattern: "^[A-Z]{3}$" },
      },
      errorMessage: "Invalid code",
    };
    expect(evaluateCheckRule(rule, { code: "abc" })).toBe("Invalid code");
  });

  it("length — validates min length", () => {
    const rule: CheckRule = {
      rule: { call: "length", args: { value: { path: "/pw" }, min: 8 } },
      errorMessage: "Too short",
    };
    expect(evaluateCheckRule(rule, { pw: "short" })).toBe("Too short");
    expect(evaluateCheckRule(rule, { pw: "longenough" })).toBeNull();
  });

  it("numeric — validates range", () => {
    const rule: CheckRule = {
      rule: {
        call: "numeric",
        args: { value: { path: "/age" }, min: 18, max: 120 },
      },
      errorMessage: "Age out of range",
    };
    expect(evaluateCheckRule(rule, { age: 17 })).toBe("Age out of range");
    expect(evaluateCheckRule(rule, { age: 25 })).toBeNull();
  });

  it("evaluates v1.0 CheckRule { condition, message } and ValidationResult", () => {
    const v1Rule = {
      condition: {
        "@call": "required",
        args: { value: { "@path": "/email" } },
      },
      message: "Email required",
    };
    expect(evaluateCheckRule(v1Rule as any, { email: "" })).toBe(
      "Email required",
    );
    expect(evaluateCheckRule(v1Rule as any, { email: "a@b.com" })).toBeNull();

    const detailed = evaluateCheckRuleDetailed(v1Rule as any, { email: "" });
    expect(detailed).toEqual({
      valid: false,
      code: "REQUIRED",
      message: "Email required",
      severity: "error",
    });

    // Dynamic ValidationResult message fallback
    const dynamicRule = {
      condition: { "@path": "/checkState" },
      message: "Fallback warning",
    };
    expect(
      evaluateCheckRuleDetailed(dynamicRule as any, {
        checkState: {
          valid: false,
          message: "Server rule failed",
          severity: "warning",
        },
      }),
    ).toEqual({
      valid: false,
      message: "Server rule failed",
      severity: "warning",
    });
  });
});
