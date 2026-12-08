/**
 * Zero-dependency in-house A2UI v1.0 TTY Renderer.
 *
 * Built directly on the DOM-free `A2UIMessageProcessor` and standard Node built-ins
 * (no React, no Ink). Gracefully degrades when `NO_COLOR=1` or non-TTY streams
 * are used, and stacks narrow layouts cleanly for small terminals.
 */

import * as readline from "node:readline";
import type {
  A2UIComponentCommon,
  A2UIRendererDataModel,
  A2UIScopeContext,
  ActionMessage,
} from "../../ui/a2ui/protocol/types.js";
import {
  A2UIMessageProcessor,
  type ManagedSurfaceState,
  type ProcessMessageResult,
} from "../../ui/a2ui/protocol/message-processor.js";
import { evaluateCheckRuleDetailed } from "../../ui/a2ui/utils/evaluate-check-rule.js";
import { resolveDynamicBoolean } from "../../ui/a2ui/utils/resolve-dynamic-boolean.js";
import { resolveDynamicNumber } from "../../ui/a2ui/utils/resolve-dynamic-number.js";
import {
  resolveDynamicString,
  resolveDynamicValue,
} from "../../ui/a2ui/utils/resolve-dynamic-string.js";
import { resolveScopedPointer } from "../../ui/a2ui/utils/resolve-json-pointer.js";

export interface A2UITtyRendererOptions {
  color?: boolean;
  columns?: number;
  processor?: A2UIMessageProcessor;
}

export interface TtyInteractiveControl {
  index: number;
  kind: "button" | "input";
  componentType: string;
  componentId: string;
  label: string;
  action?: Record<string, unknown>;
  valuePath?: string;
  min?: number;
  max?: number;
  scopeContext?: A2UIScopeContext;
}

export interface TtyInteractiveLoopOptions {
  surfaceId?: string;
  input?: NodeJS.ReadableStream;
  output?: NodeJS.WritableStream;
  onAction?: (
    actionMessage: ActionMessage,
    rendererDataModel?: A2UIRendererDataModel,
  ) => void | Promise<void>;
}

const ANSI = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  dim: "\x1b[2m",
  cyan: "\x1b[36m",
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  red: "\x1b[31m",
} as const;

function extractPointer(raw: unknown): string | undefined {
  if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) {
    const obj = raw as Record<string, unknown>;
    if (typeof obj["@path"] === "string") return obj["@path"];
    if (typeof obj["path"] === "string") return obj["path"];
  }
  return undefined;
}

export class A2UITtyRenderer {
  readonly processor: A2UIMessageProcessor;
  readonly color: boolean;
  readonly columns: number;

  constructor(options: A2UITtyRendererOptions = {}) {
    this.processor = options.processor ?? new A2UIMessageProcessor();
    this.color =
      options.color !== undefined
        ? Boolean(options.color)
        : Boolean(process.stdout.isTTY && !process.env.NO_COLOR);
    this.columns = Math.max(
      40,
      Math.min(options.columns ?? process.stdout.columns ?? 80, 120),
    );
  }

  processMessage(raw: unknown): ProcessMessageResult {
    return this.processor.processMessage(raw);
  }

  processMessages(raws: unknown[]): ProcessMessageResult[] {
    return this.processor.processMessages(raws);
  }

  private style(text: string, code: keyof typeof ANSI): string {
    if (!this.color || !text) return text;
    return `${ANSI[code]}${text}${ANSI.reset}`;
  }

  renderToString(surfaceId?: string): string {
    const { lines } = this.renderSurfaceInternal(surfaceId);
    return lines.join("\n");
  }

  getInteractiveControls(surfaceId?: string): TtyInteractiveControl[] {
    return this.renderSurfaceInternal(surfaceId).controls;
  }

  triggerAction(
    surfaceId: string,
    controlIndexOrId: number | string,
    newValue?: unknown,
  ): {
    actionMessage?: ActionMessage;
    rendererDataModel?: A2UIRendererDataModel;
    updatedPath?: string;
    value?: unknown;
  } | null {
    const { surface, controls } = this.renderSurfaceInternal(surfaceId);
    if (!surface) return null;

    const control =
      typeof controlIndexOrId === "number"
        ? controls.find((c) => c.index === controlIndexOrId)
        : controls.find((c) => c.componentId === controlIndexOrId);
    if (!control) return null;

    if (control.kind === "input") {
      if (!control.valuePath) return null;
      let valToWrite = newValue;
      if (control.componentType === "CheckBox") {
        if (valToWrite === undefined) {
          const cur = resolveScopedPointer(
            surface.dataModel,
            control.valuePath,
            control.scopeContext,
          );
          valToWrite = !Boolean(cur);
        } else if (typeof valToWrite === "string") {
          valToWrite = ["true", "1", "yes", "on"].includes(
            valToWrite.trim().toLowerCase(),
          );
        }
      } else if (
        control.componentType === "Slider" &&
        typeof valToWrite === "string"
      ) {
        const parsed = Number(valToWrite);
        if (!Number.isNaN(parsed)) {
          valToWrite = parsed;
        }
      } else if (
        control.componentType === "ChoicePicker" &&
        typeof valToWrite === "string"
      ) {
        valToWrite = valToWrite
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
      }

      if (
        control.componentType === "Slider" &&
        typeof valToWrite === "number"
      ) {
        const min = control.min ?? 0;
        const max = control.max ?? 100;
        valToWrite = Math.max(min, Math.min(max, valToWrite));
      }

      this.processor.updateDataModelLocal(
        surface.surfaceId,
        control.valuePath,
        valToWrite,
        control.scopeContext,
      );
      return { updatedPath: control.valuePath, value: valToWrite };
    }

    const actionSpec = (control.action ?? {}) as Record<string, unknown>;
    const eventObj =
      (actionSpec["event"] as Record<string, unknown> | undefined) ??
      actionSpec;
    const eventName =
      typeof eventObj["name"] === "string" ? eventObj["name"] : control.label;

    const built = this.processor.buildActionMessage(
      surface.surfaceId,
      control.componentId,
      {
        name: eventName,
        context:
          typeof eventObj["context"] === "object" &&
          eventObj["context"] !== null
            ? (eventObj["context"] as Record<string, unknown>)
            : undefined,
        userMessage: actionSpec["userMessage"],
      },
      control.scopeContext,
    );
    return built;
  }

  async runInteractiveLoop(
    options: TtyInteractiveLoopOptions = {},
  ): Promise<void> {
    const input = options.input ?? process.stdin;
    const output = options.output ?? process.stdout;

    const renderCurrent = () => {
      const text = this.renderToString(options.surfaceId);
      if (text) {
        output.write(`${text}\n`);
      }
      const targetId =
        options.surfaceId ?? this.processor.getActiveSurfaceId() ?? undefined;
      if (targetId && this.getInteractiveControls(targetId).length > 0) {
        output.write(
          this.style(
            'Enter control # (or "<#>=<value>" for inputs, "q" to quit): ',
            "dim",
          ),
        );
      }
    };

    renderCurrent();

    const rl = readline.createInterface({
      input: input as NodeJS.ReadableStream,
      crlfDelay: Infinity,
      terminal: false,
    });

    try {
      for await (const rawLine of rl) {
        const line = rawLine.trim();
        if (!line) continue;
        const lower = line.toLowerCase();
        if (lower === "q" || lower === "quit" || lower === "exit") {
          break;
        }

        const targetId =
          options.surfaceId ?? this.processor.getActiveSurfaceId();
        if (!targetId) continue;

        const eqIdx = line.indexOf("=");
        if (eqIdx > 0) {
          const idxNum = Number(line.slice(0, eqIdx).trim());
          const valStr = line.slice(eqIdx + 1).trim();
          if (!Number.isNaN(idxNum)) {
            this.triggerAction(targetId, idxNum, valStr);
            renderCurrent();
            continue;
          }
        }

        const idxNum = Number(line);
        const result = !Number.isNaN(idxNum)
          ? this.triggerAction(targetId, idxNum)
          : this.triggerAction(targetId, line);

        if (result?.actionMessage) {
          if (options.onAction) {
            await options.onAction(
              result.actionMessage,
              result.rendererDataModel,
            );
          } else {
            output.write(`${JSON.stringify(result.actionMessage)}\n`);
          }
        } else if (result?.updatedPath) {
          renderCurrent();
        }
      }
    } finally {
      rl.close();
    }
  }

  private renderSurfaceInternal(surfaceId?: string): {
    surface?: ManagedSurfaceState;
    lines: string[];
    controls: TtyInteractiveControl[];
  } {
    const surface = surfaceId
      ? this.processor.getSurface(surfaceId)
      : this.processor.getActiveSurface();
    if (!surface || !surface.components[surface.rootComponentId]) {
      return { surface, lines: [], controls: [] };
    }

    const controls: TtyInteractiveControl[] = [];
    const lines = this.renderComponent(
      surface,
      surface.rootComponentId,
      0,
      controls,
    );
    return { surface, lines, controls };
  }

  private renderComponent(
    surface: ManagedSurfaceState,
    componentId: string,
    depth: number,
    controls: TtyInteractiveControl[],
    scopeContext?: A2UIScopeContext,
  ): string[] {
    if (depth > 32) return [`[Depth limit: ${componentId}]`];
    const comp = surface.components[componentId];
    if (!comp) return [];
    const props = comp as Record<string, any>;

    const resolveOpts = {
      scopeContext,
      strictV1: surface.sourceVersion === "1.0",
      surfaceCatalogId: comp["@catalogId"] ?? surface.catalogId,
    };

    const indent = "  ".repeat(depth);
    const out: string[] = [];

    const checkWarnings: string[] = [];
    const checks = comp["@checks"] ?? props.checks;
    if (Array.isArray(checks)) {
      for (const rule of checks) {
        const res = evaluateCheckRuleDetailed(
          rule,
          surface.dataModel,
          resolveOpts,
        );
        if (!res.valid && res.message) {
          checkWarnings.push(this.style(`! ${res.message}`, "red"));
        }
      }
    }

    const type = comp.component;
    switch (type) {
      case "Text": {
        const rawText = resolveDynamicString(
          props.text,
          surface.dataModel,
          resolveOpts,
        );
        const variant = String(props.variant ?? "body");
        if (variant === "h1" || rawText.startsWith("# ")) {
          out.push(`${indent}${this.style(rawText, "bold")}`);
        } else if (variant === "caption") {
          out.push(`${indent}${this.style(rawText, "dim")}`);
        } else {
          out.push(`${indent}${rawText}`);
        }
        break;
      }

      case "Image": {
        const url = resolveDynamicString(
          props.url,
          surface.dataModel,
          resolveOpts,
        );
        const alt = resolveDynamicString(
          props.alt ?? props.label,
          surface.dataModel,
          resolveOpts,
        );
        out.push(
          `${indent}[Image${alt ? `: ${alt}` : ""}]${url ? ` (${url})` : ""}`,
        );
        break;
      }

      case "Icon": {
        const name = resolveDynamicString(
          props.name,
          surface.dataModel,
          resolveOpts,
        );
        out.push(`${indent}[Icon: ${name || "icon"}]`);
        break;
      }

      case "Video": {
        const url = resolveDynamicString(
          props.url,
          surface.dataModel,
          resolveOpts,
        );
        out.push(`${indent}[Video: ${url || "stream"}]`);
        break;
      }

      case "AudioPlayer": {
        const url = resolveDynamicString(
          props.url,
          surface.dataModel,
          resolveOpts,
        );
        const desc = resolveDynamicString(
          props.description,
          surface.dataModel,
          resolveOpts,
        );
        out.push(
          `${indent}[Audio${desc ? `: ${desc}` : ""}]${url ? ` (${url})` : ""}`,
        );
        break;
      }

      case "Divider": {
        const width = Math.max(20, Math.min(this.columns - indent.length, 60));
        out.push(`${indent}${"-".repeat(width)}`);
        break;
      }

      case "Column": {
        const children = this.resolveChildIds(props.children);
        for (const cid of children) {
          out.push(
            ...this.renderComponent(
              surface,
              cid,
              depth,
              controls,
              scopeContext,
            ),
          );
        }
        break;
      }

      case "Row": {
        const children = this.resolveChildIds(props.children);
        const childBlocks = children.map((cid) =>
          this.renderComponent(surface, cid, 0, controls, scopeContext),
        );
        const allSingleLine = childBlocks.every((b) => b.length <= 1);
        const joined = childBlocks.flat().join(" | ");
        if (allSingleLine && joined.length + indent.length <= this.columns) {
          out.push(`${indent}${joined}`);
        } else {
          for (const block of childBlocks) {
            for (const line of block) {
              out.push(`${indent}${line}`);
            }
          }
        }
        break;
      }

      case "List": {
        out.push(
          ...this.renderList(surface, comp, depth, controls, scopeContext),
        );
        break;
      }

      case "Card": {
        const boxWidth = Math.max(
          24,
          Math.min(this.columns - indent.length, 64),
        );
        const border = `+${"-".repeat(boxWidth - 2)}+`;
        out.push(`${indent}${border}`);
        const childIds =
          typeof props.child === "string"
            ? [props.child]
            : this.resolveChildIds(props.children);
        for (const cid of childIds) {
          const childLines = this.renderComponent(
            surface,
            cid,
            depth,
            controls,
            scopeContext,
          );
          for (const l of childLines) {
            out.push(`${indent}| ${l.slice(indent.length)}`);
          }
        }
        out.push(`${indent}${border}`);
        break;
      }

      case "Tabs": {
        const tabItems = Array.isArray(props.tabItems) ? props.tabItems : [];
        if (tabItems.length > 0) {
          const titles = tabItems
            .map((t: any, idx: number) => {
              const title = resolveDynamicString(
                t?.title,
                surface.dataModel,
                resolveOpts,
              );
              return idx === 0
                ? this.style(`[${title || "Tab"}]`, "cyan")
                : ` ${title || "Tab"} `;
            })
            .join(" ");
          out.push(`${indent}Tabs: ${titles}`);
          const activeChild = tabItems[0]?.child;
          if (typeof activeChild === "string") {
            out.push(
              ...this.renderComponent(
                surface,
                activeChild,
                depth + 1,
                controls,
                scopeContext,
              ),
            );
          }
        }
        break;
      }

      case "Modal": {
        const entry =
          typeof props.entryPointChild === "string"
            ? this.renderComponent(
                surface,
                props.entryPointChild,
                0,
                controls,
                scopeContext,
              ).join(" ")
            : "Open";
        out.push(`${indent}[Modal: ${entry.trim()}]`);
        if (typeof props.contentChild === "string") {
          out.push(
            ...this.renderComponent(
              surface,
              props.contentChild,
              depth + 1,
              controls,
              scopeContext,
            ),
          );
        }
        break;
      }

      case "Button": {
        const idx = controls.length + 1;
        const label =
          typeof props.child === "string"
            ? this.extractPlainText(surface, props.child, scopeContext)
            : resolveDynamicString(
                props.label,
                surface.dataModel,
                resolveOpts,
              ) || "Button";
        controls.push({
          index: idx,
          kind: "button",
          componentType: "Button",
          componentId: comp.id,
          label,
          action: props.action as Record<string, unknown> | undefined,
          scopeContext,
        });
        out.push(`${indent}${this.style(`[${idx}] ${label}`, "cyan")}`);
        break;
      }

      case "TextField": {
        const idx = controls.length + 1;
        const label =
          resolveDynamicString(props.label, surface.dataModel, resolveOpts) ||
          comp.id;
        const val = resolveDynamicString(
          props.value,
          surface.dataModel,
          resolveOpts,
        );
        const valuePath = extractPointer(props.value);
        controls.push({
          index: idx,
          kind: "input",
          componentType: "TextField",
          componentId: comp.id,
          label,
          valuePath,
          scopeContext,
        });
        out.push(`${indent}[${idx}] ${label}: ${val || "___"}`);
        break;
      }

      case "CheckBox": {
        const idx = controls.length + 1;
        const label =
          resolveDynamicString(props.label, surface.dataModel, resolveOpts) ||
          comp.id;
        const checked = resolveDynamicBoolean(
          props.value,
          surface.dataModel,
          resolveOpts,
        );
        controls.push({
          index: idx,
          kind: "input",
          componentType: "CheckBox",
          componentId: comp.id,
          label,
          valuePath: extractPointer(props.value),
          scopeContext,
        });
        out.push(`${indent}[${idx}] [${checked ? "x" : " "}] ${label}`);
        break;
      }

      case "ChoicePicker": {
        const idx = controls.length + 1;
        const label =
          resolveDynamicString(props.label, surface.dataModel, resolveOpts) ||
          comp.id;
        const selectedRaw = resolveDynamicValue(
          props.value,
          surface.dataModel,
          resolveOpts,
        );
        const selected = Array.isArray(selectedRaw)
          ? selectedRaw.map(String)
          : selectedRaw != null
            ? [String(selectedRaw)]
            : [];
        controls.push({
          index: idx,
          kind: "input",
          componentType: "ChoicePicker",
          componentId: comp.id,
          label,
          valuePath: extractPointer(props.value),
          scopeContext,
        });
        const options = Array.isArray(props.options) ? props.options : [];
        const renderedOpts = options
          .map((opt: any) => {
            const optLabel = resolveDynamicString(
              opt?.label,
              surface.dataModel,
              resolveOpts,
            );
            const active = selected.includes(String(opt?.value ?? ""));
            return `${active ? "(*)" : "( )"} ${optLabel || opt?.value}`;
          })
          .join("  ");
        out.push(`${indent}[${idx}] ${label}: ${renderedOpts}`);
        break;
      }

      case "Slider": {
        const idx = controls.length + 1;
        const label =
          resolveDynamicString(props.label, surface.dataModel, resolveOpts) ||
          comp.id;
        const min = typeof props.min === "number" ? props.min : 0;
        const max = typeof props.max === "number" ? props.max : 100;
        const val = resolveDynamicNumber(
          props.value,
          surface.dataModel,
          resolveOpts,
        );
        const pct =
          max > min ? Math.max(0, Math.min(1, (val - min) / (max - min))) : 0;
        const barLen = 10;
        const pos = Math.round(pct * (barLen - 1));
        const bar =
          "=".repeat(pos) + "o" + "-".repeat(Math.max(0, barLen - pos - 1));
        controls.push({
          index: idx,
          kind: "input",
          componentType: "Slider",
          componentId: comp.id,
          label,
          valuePath: extractPointer(props.value),
          min,
          max,
          scopeContext,
        });
        out.push(
          `${indent}[${idx}] ${label}: [${bar}] ${val} (${min}..${max})`,
        );
        break;
      }

      case "DateTimeInput": {
        const idx = controls.length + 1;
        const label =
          resolveDynamicString(props.label, surface.dataModel, resolveOpts) ||
          comp.id;
        const val = resolveDynamicString(
          props.value,
          surface.dataModel,
          resolveOpts,
        );
        controls.push({
          index: idx,
          kind: "input",
          componentType: "DateTimeInput",
          componentId: comp.id,
          label,
          valuePath: extractPointer(props.value),
          scopeContext,
        });
        out.push(`${indent}[${idx}] ${label}: ${val || "YYYY-MM-DD"}`);
        break;
      }

      default: {
        // Graceful fallback for custom or unrecognized components
        out.push(`${indent}[${type}: ${comp.id}]`);
        break;
      }
    }

    for (const warning of checkWarnings) {
      out.push(`${indent}${warning}`);
    }
    return out;
  }

  private renderList(
    surface: ManagedSurfaceState,
    comp: A2UIComponentCommon,
    depth: number,
    controls: TtyInteractiveControl[],
    scopeContext?: A2UIScopeContext,
  ): string[] {
    const out: string[] = [];
    if (Array.isArray(comp.children)) {
      for (const cid of comp.children) {
        if (typeof cid === "string") {
          out.push(
            ...this.renderComponent(
              surface,
              cid,
              depth,
              controls,
              scopeContext,
            ),
          );
        }
      }
      return out;
    }

    if (
      comp.children &&
      typeof comp.children === "object" &&
      !Array.isArray(comp.children)
    ) {
      const tpl = comp.children as { path?: string; componentId?: string };
      if (tpl.path && tpl.componentId) {
        const listData = resolveScopedPointer(
          surface.dataModel,
          tpl.path,
          scopeContext,
        );
        if (Array.isArray(listData)) {
          for (let i = 0; i < listData.length; i++) {
            const nextScope: A2UIScopeContext = {
              arrayPath: tpl.path,
              index: i,
              itemValue: listData[i],
              parentScope: scopeContext,
            };
            const itemLines = this.renderComponent(
              surface,
              tpl.componentId,
              depth,
              controls,
              nextScope,
            );
            for (const line of itemLines) {
              out.push(`- ${line}`);
            }
          }
        }
      }
    }
    return out;
  }

  private resolveChildIds(children: unknown): string[] {
    if (!Array.isArray(children)) return [];
    return children.filter((c): c is string => typeof c === "string");
  }

  private extractPlainText(
    surface: ManagedSurfaceState,
    componentId: string,
    scopeContext?: A2UIScopeContext,
  ): string {
    const comp = surface.components[componentId];
    if (!comp) return componentId;
    if (comp.component === "Text") {
      return resolveDynamicString(
        (comp as Record<string, any>).text,
        surface.dataModel,
        {
          scopeContext,
          strictV1: surface.sourceVersion === "1.0",
          surfaceCatalogId: comp["@catalogId"] ?? surface.catalogId,
        },
      );
    }
    return comp.component;
  }
}
