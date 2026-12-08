import { evaluateCheckRuleDetailed } from "../../../../ui/a2ui/utils/evaluate-check-rule.js";
import { resolveDynamicBoolean } from "../../../../ui/a2ui/utils/resolve-dynamic-boolean.js";
import {
  resolveDynamicString,
  type DynamicResolveOptions,
} from "../../../../ui/a2ui/utils/resolve-dynamic-string.js";
import { resolveScopedPointer } from "../../../../ui/a2ui/utils/resolve-json-pointer.js";

import type {
  A2UIAccessibilityAttributes,
  A2UICheckRule,
  A2UIValidationResult,
  ChildList,
  TextVariant,
} from "../../../../ui/a2ui/types.js";
import type {
  RenderContext,
  ScopeContext,
  SurfaceState,
} from "../../../types.js";

export { resolveChildIds } from "../../../../ui/a2ui/utils/resolve-child-ids.js";

export function toDynamicResolveOptions(
  surface: Pick<SurfaceState, "catalogId" | "strictV1">,
  ctx?: Pick<RenderContext, "scopeContext" | "strictV1" | "surfaceCatalogId">,
): DynamicResolveOptions {
  return {
    scopeContext: ctx?.scopeContext,
    strictV1: ctx?.strictV1 ?? surface.strictV1 ?? false,
    surfaceCatalogId: ctx?.surfaceCatalogId ?? surface.catalogId,
  };
}

/**
 * Extract a bound JSON Pointer from a dynamic input `value` property.
 * On strict v1.0 surfaces, only `{ "@path": "..." }` is recognized.
 */
export function extractBoundPointer(
  value: unknown,
  strictV1 = false,
): string | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  const obj = value as Record<string, unknown>;
  if ("@path" in obj && typeof obj["@path"] === "string") {
    return obj["@path"];
  }
  if (!strictV1) {
    if ("path" in obj && typeof obj["path"] === "string") {
      return obj["path"];
    }
    if ("$dataModel" in obj && typeof obj["$dataModel"] === "string") {
      return obj["$dataModel"];
    }
  }
  return null;
}

/**
 * Resolve a component's bound value (supporting `@path`, legacy `path`/`$dataModel`,
 * relative collection-scope paths, or static fallback).
 */
export function resolveBoundValue(
  value: unknown,
  surface: Pick<SurfaceState, "dataModel" | "strictV1" | "catalogId">,
  ctx?: Pick<RenderContext, "scopeContext" | "strictV1">,
): unknown {
  const strictV1 = ctx?.strictV1 ?? surface.strictV1 ?? false;
  const pointer = extractBoundPointer(value, strictV1);
  if (pointer !== null) {
    return resolveScopedPointer(surface.dataModel, pointer, ctx?.scopeContext);
  }
  return value;
}

let a11yIdCounter = 0;

/**
 * Map A2UI v1.0 `@accessibility` (and legacy `accessibility`) attributes to
 * WAI-ARIA attributes, overriding inferred visual defaults (spec MUST).
 */
export function applyAccessibility(
  el: HTMLElement,
  spec: Record<string, unknown>,
  dataModel: Record<string, unknown>,
  options: DynamicResolveOptions = {},
): void {
  const rawA11y = (spec["@accessibility"] ?? spec["accessibility"]) as
    A2UIAccessibilityAttributes | undefined;
  if (!rawA11y || typeof rawA11y !== "object") {
    return;
  }

  if (rawA11y.label !== undefined) {
    const labelText = resolveDynamicString(
      rawA11y.label as any,
      dataModel,
      options,
    ).trim();
    if (labelText) {
      el.setAttribute("aria-label", labelText);
    }
  }

  if (rawA11y.description !== undefined) {
    const descText = resolveDynamicString(
      rawA11y.description as any,
      dataModel,
      options,
    ).trim();
    if (descText) {
      const descId = `a2ui-desc-${++a11yIdCounter}`;
      const srSpan = document.createElement("span");
      srSpan.id = descId;
      srSpan.className = "a2ui__sr-only";
      srSpan.textContent = descText;
      el.appendChild(srSpan);
      el.setAttribute("aria-describedby", descId);
    }
  }

  if (
    rawA11y.live === "off" ||
    rawA11y.live === "polite" ||
    rawA11y.live === "assertive"
  ) {
    el.setAttribute("aria-live", rawA11y.live);
  }

  if (rawA11y.hidden !== undefined) {
    const isHidden = resolveDynamicBoolean(
      rawA11y.hidden as any,
      dataModel,
      options,
    );
    el.setAttribute("aria-hidden", isHidden ? "true" : "false");
  }
}

/**
 * Evaluate `@checks` (and legacy `checks`) rules on a component.
 */
export function evaluateComponentChecks(
  spec: Record<string, unknown>,
  surface: Pick<SurfaceState, "dataModel" | "strictV1" | "catalogId">,
  ctx?: Pick<RenderContext, "scopeContext" | "strictV1" | "surfaceCatalogId">,
): A2UIValidationResult[] {
  const rawChecks = (spec["@checks"] ?? spec["checks"]) as
    A2UICheckRule[] | undefined;
  if (!Array.isArray(rawChecks) || rawChecks.length === 0) {
    return [];
  }
  const opts = toDynamicResolveOptions(surface, ctx);
  const failures: A2UIValidationResult[] = [];
  for (const rule of rawChecks) {
    const res = evaluateCheckRuleDetailed(rule as any, surface.dataModel, opts);
    if (!res.valid) {
      failures.push(res);
    }
  }
  return failures;
}

/**
 * Append inline validation messages to a field wrapper and mark control invalid.
 */
export function renderValidationMessages(
  wrapper: HTMLElement,
  controlEl: HTMLElement | null,
  failures: A2UIValidationResult[],
): boolean {
  const hasError = failures.some((f) => (f.severity ?? "error") === "error");
  if (controlEl && hasError) {
    controlEl.setAttribute("aria-invalid", "true");
  }
  for (const f of failures) {
    const severity = f.severity ?? "error";
    const msg = document.createElement("div");
    msg.className = `a2ui__validation a2ui__validation--${severity}`;
    msg.setAttribute("role", severity === "error" ? "alert" : "status");
    msg.textContent = f.message ?? "Validation failed";
    wrapper.appendChild(msg);
  }
  return hasError;
}

/**
 * Synchronous, DOM-only safe Markdown fragment builder (zero `innerHTML`,
 * Trusted-Types-safe, works in Jest without external markdown mocks).
 *
 * Supports: `#`–`#####` headings, `**bold**`, `*italic*`, `` `code` ``,
 * `[label](https://...)` safe links, and `-` / `*` bullet lists.
 */
function appendInlineMarkdown(parent: Node, text: string): void {
  const tokenRegex = /(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`|\[[^\]]+\]\([^)]+\))/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = tokenRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parent.appendChild(
        document.createTextNode(text.slice(lastIndex, match.index)),
      );
    }
    const token = match[0];
    if (token.startsWith("**") && token.endsWith("**")) {
      const strong = document.createElement("strong");
      strong.textContent = token.slice(2, -2);
      parent.appendChild(strong);
    } else if (token.startsWith("*") && token.endsWith("*")) {
      const em = document.createElement("em");
      em.textContent = token.slice(1, -1);
      parent.appendChild(em);
    } else if (token.startsWith("`") && token.endsWith("`")) {
      const code = document.createElement("code");
      code.className = "a2ui__text-code";
      code.textContent = token.slice(1, -1);
      parent.appendChild(code);
    } else if (token.startsWith("[")) {
      const linkMatch = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token);
      if (linkMatch && /^https?:\/\//i.test(linkMatch[2].trim())) {
        const a = document.createElement("a");
        a.className = "a2ui__text-link";
        a.href = linkMatch[2].trim();
        a.target = "_blank";
        a.rel = "noopener noreferrer";
        a.textContent = linkMatch[1];
        parent.appendChild(a);
      } else {
        parent.appendChild(document.createTextNode(linkMatch?.[1] ?? token));
      }
    }
    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) {
    parent.appendChild(document.createTextNode(text.slice(lastIndex)));
  }
}

export function renderSafeMarkdownToFragment(
  markdown: string,
): DocumentFragment {
  const frag = document.createDocumentFragment();
  const lines = markdown.split(/\r?\n/);
  let currentList: HTMLUListElement | null = null;

  const flushList = () => {
    if (currentList) {
      frag.appendChild(currentList);
      currentList = null;
    }
  };

  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    const headingMatch = /^(#{1,5})\s+(.*)$/.exec(line);
    if (headingMatch) {
      flushList();
      const level = headingMatch[1].length;
      const h = document.createElement(`h${level}`);
      h.className = `a2ui__text a2ui__text--h${level}`;
      appendInlineMarkdown(h, headingMatch[2]);
      frag.appendChild(h);
      continue;
    }

    const listMatch = /^[-*]\s+(.*)$/.exec(line);
    if (listMatch) {
      if (!currentList) {
        currentList = document.createElement("ul");
        currentList.className = "a2ui__text-list";
      }
      const li = document.createElement("li");
      appendInlineMarkdown(li, listMatch[1]);
      currentList.appendChild(li);
      continue;
    }

    flushList();
    if (line.trim().length === 0) {
      continue;
    }
    const p = document.createElement("p");
    p.className = "a2ui__text-paragraph";
    appendInlineMarkdown(p, line);
    frag.appendChild(p);
  }

  flushList();
  return frag;
}

export function hasMarkdownSyntax(text: string): boolean {
  return (
    /^(?:#{1,5}|[-*])\s+/m.test(text) ||
    /\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`|\[[^\]]+\]\([^)]+\)/.test(text)
  );
}

export function renderChildrenList(
  children: ChildList,
  surface: SurfaceState,
  ctx: Pick<RenderContext, "renderComponent" | "scopeContext">,
  appendFn: (childEl: HTMLElement) => void,
): void {
  let tmpl: { path: string; componentId: string };

  if (Array.isArray(children)) {
    if (
      children.length > 0 &&
      typeof children[0] === "object" &&
      children[0] !== null
    ) {
      const first = children[0] as any;
      if ("path" in first && "componentId" in first) {
        tmpl = first;
      } else if ("id" in first) {
        for (const c of children) {
          const el = ctx.renderComponent(String((c as any).id));
          if (el) appendFn(el);
        }
        return;
      } else {
        return;
      }
    } else {
      for (const id of children) {
        const el = ctx.renderComponent(String(id));
        if (el) appendFn(el);
      }
      return;
    }
  } else if (children && typeof children === "object") {
    tmpl = children;
  } else {
    return;
  }

  const items = resolveScopedPointer(
    surface.dataModel,
    tmpl.path,
    ctx.scopeContext,
  );
  if (!Array.isArray(items)) {
    return;
  }

  const absArrayPath =
    ctx.scopeContext && !tmpl.path.startsWith("/")
      ? `${ctx.scopeContext.arrayPath}/${ctx.scopeContext.index}/${tmpl.path}`
      : tmpl.path;

  for (let i = 0; i < items.length; i++) {
    const scope: ScopeContext = {
      arrayPath: absArrayPath,
      index: i,
      itemValue: items[i],
      ...(ctx.scopeContext ? { parentScope: ctx.scopeContext } : {}),
    };
    const el = ctx.renderComponent(tmpl.componentId, scope);
    if (el) appendFn(el);
  }
}

export function variantToTag(variant: TextVariant): string {
  switch (variant) {
    case "h1":
    case "h2":
    case "h3":
    case "h4":
    case "h5":
      return variant;
    default:
      return "span";
  }
}

export function applyWeight(el: HTMLElement, weight: number | undefined): void {
  if (weight !== undefined) {
    el.style.flexGrow = String(weight);
  }
}
