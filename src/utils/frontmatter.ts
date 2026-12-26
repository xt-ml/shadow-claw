export interface PostFrontmatter {
  title?: string;
  created?: string;
  updated?: string;
  slug?: string;
  [key: string]: any;
}

export { dedentLeadingWhitespace } from "./dedent.js";
import { dedentLeadingWhitespace } from "./dedent.js";

function stripInlineComment(raw: string): string {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === "\\" && inDouble) {
      i++;
      continue;
    }
    if (ch === "'" && !inDouble) {
      if (inSingle && raw[i + 1] === "'") {
        i++;
        continue;
      }
      inSingle = !inSingle;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      continue;
    }
    if (ch === "#" && !inSingle && !inDouble) {
      if (i === 0 || raw[i - 1] === " " || raw[i - 1] === "\t") {
        return raw.slice(0, i).trimEnd();
      }
    }
  }
  return raw;
}

function unescapeDoubleQuoted(inner: string): string {
  return inner.replace(
    /\\(?:(["\\/bfnrt])|u([0-9a-fA-F]{4}))/g,
    (_m, esc: string | undefined, hex: string | undefined) => {
      if (hex) {
        return String.fromCharCode(parseInt(hex, 16));
      }
      switch (esc) {
        case '"':
          return '"';
        case "\\":
          return "\\";
        case "/":
          return "/";
        case "b":
          return "\b";
        case "f":
          return "\f";
        case "n":
          return "\n";
        case "r":
          return "\r";
        case "t":
          return "\t";
        default:
          return esc ?? "";
      }
    },
  );
}

function splitFlowItems(inner: string): string[] {
  const items: string[] = [];
  let current = "";
  let inSingle = false;
  let inDouble = false;
  let depth = 0;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (ch === "\\" && inDouble) {
      current += ch + (inner[i + 1] ?? "");
      i++;
      continue;
    }
    if (ch === "'" && !inDouble) {
      if (inSingle && inner[i + 1] === "'") {
        current += "''";
        i++;
        continue;
      }
      inSingle = !inSingle;
      current += ch;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      current += ch;
      continue;
    }
    if (!inSingle && !inDouble) {
      if (ch === "[" || ch === "{") {
        depth++;
      } else if (ch === "]" || ch === "}") {
        depth = Math.max(0, depth - 1);
      } else if (ch === "," && depth === 0) {
        const trimmed = current.trim();
        if (trimmed.length > 0) {
          items.push(trimmed);
        }
        current = "";
        continue;
      }
    }
    current += ch;
  }
  const trailing = current.trim();
  if (trailing.length > 0) {
    items.push(trailing);
  }
  return items;
}

function findUnquotedColon(line: string): number {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === "\\" && inDouble) {
      i++;
      continue;
    }
    if (ch === "'" && !inDouble) {
      if (inSingle && line[i + 1] === "'") {
        i++;
        continue;
      }
      inSingle = !inSingle;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      continue;
    }
    if (ch === ":" && !inSingle && !inDouble) {
      const next = line[i + 1];
      if (next === undefined || next === " " || next === "\t") {
        return i;
      }
    }
  }
  return -1;
}

function unquoteKey(rawKey: string): string {
  const trimmed = rawKey.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    return unescapeDoubleQuoted(trimmed.slice(1, -1));
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) {
    return trimmed.slice(1, -1).replace(/''/g, "'");
  }
  return trimmed;
}

function parseScalar(raw: string): any {
  const value = stripInlineComment(raw).trim();
  if (value === "" || value === "~" || /^(?:null|Null|NULL)$/.test(value)) {
    return null;
  }
  if (/^(?:true|True|TRUE)$/.test(value)) {
    return true;
  }
  if (/^(?:false|False|FALSE)$/.test(value)) {
    return false;
  }
  if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
    return unescapeDoubleQuoted(value.slice(1, -1));
  }
  if (value.startsWith("'") && value.endsWith("'") && value.length >= 2) {
    return value.slice(1, -1).replace(/''/g, "'");
  }
  if (value.startsWith("[") && value.endsWith("]")) {
    const inner = value.slice(1, -1).trim();
    if (!inner) {
      return [];
    }
    return splitFlowItems(inner).map((item) => parseScalar(item));
  }
  if (value.startsWith("{") && value.endsWith("}")) {
    const inner = value.slice(1, -1).trim();
    const obj: Record<string, any> = {};
    if (!inner) {
      return obj;
    }
    for (const pair of splitFlowItems(inner)) {
      const colonIdx = findUnquotedColon(pair);
      if (colonIdx !== -1) {
        const k = unquoteKey(pair.slice(0, colonIdx));
        const v = pair.slice(colonIdx + 1).trim();
        obj[k] = v === "" ? null : parseScalar(v);
      }
    }
    return obj;
  }
  if (/^[+-]?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(value)) {
    const num = Number(value);
    if (Number.isFinite(num)) {
      return num;
    }
  }
  return value;
}

function getIndent(line: string): number {
  let i = 0;
  while (i < line.length && line[i] === " ") {
    i++;
  }
  return i;
}

function parseBlockScalar(
  lines: string[],
  startIdx: number,
  parentIndent: number,
  indicator: string,
): { value: string; nextIdx: number } {
  const isFolded = indicator.startsWith(">");
  const chomp = indicator.endsWith("-")
    ? "strip"
    : indicator.endsWith("+")
      ? "keep"
      : "clip";

  const collected: string[] = [];
  let blockIndent: number | null = null;
  let i = startIdx;

  while (i < lines.length) {
    const line = lines[i];
    if (line.trim() === "") {
      collected.push("");
      i++;
      continue;
    }
    const indent = getIndent(line);
    if (indent <= parentIndent) {
      break;
    }
    if (blockIndent === null) {
      blockIndent = indent;
    }
    collected.push(line.slice(blockIndent));
    i++;
  }

  let trailingNewlines = 0;
  while (
    collected.length > 0 &&
    collected[collected.length - 1].trim() === ""
  ) {
    collected.pop();
    trailingNewlines++;
  }

  let text = "";
  if (isFolded) {
    for (let j = 0; j < collected.length; j++) {
      const part = collected[j];
      if (j === 0) {
        text = part;
      } else if (part === "") {
        text += "\n";
      } else if (collected[j - 1] === "") {
        text += part;
      } else {
        text += " " + part;
      }
    }
  } else {
    text = collected.join("\n");
  }

  if (chomp === "clip") {
    text += collected.length > 0 || trailingNewlines > 0 ? "\n" : "";
  } else if (chomp === "keep") {
    text += "\n".repeat((collected.length > 0 ? 1 : 0) + trailingNewlines);
  }

  return { value: text, nextIdx: i };
}

function parseBlock(
  lines: string[],
  startIdx: number,
  minIndent: number,
): { value: any; nextIdx: number } {
  let i = startIdx;
  while (i < lines.length) {
    const trimmed = lines[i].trim();
    if (trimmed === "" || trimmed.startsWith("#")) {
      i++;
      continue;
    }
    break;
  }

  if (i >= lines.length || getIndent(lines[i]) < minIndent) {
    return { value: null, nextIdx: i };
  }

  const baseIndent = getIndent(lines[i]);
  const firstTrimmed = lines[i].slice(baseIndent);
  const isSequence =
    firstTrimmed === "-" ||
    firstTrimmed.startsWith("- ") ||
    firstTrimmed.startsWith("-\t");

  if (isSequence) {
    const arr: any[] = [];
    while (i < lines.length) {
      const trimmed = lines[i].trim();
      if (trimmed === "" || trimmed.startsWith("#")) {
        i++;
        continue;
      }
      const indent = getIndent(lines[i]);
      if (indent < baseIndent) {
        break;
      }
      if (indent > baseIndent) {
        break;
      }
      const content = lines[i].slice(indent);
      if (!(
        content === "-" ||
        content.startsWith("- ") ||
        content.startsWith("-\t")
      )) {
        break;
      }
      const afterDash = content.slice(1).trimStart();
      if (afterDash === "" || stripInlineComment(afterDash).trim() === "") {
        const nested = parseBlock(lines, i + 1, baseIndent + 1);
        arr.push(nested.value);
        i = nested.nextIdx;
        continue;
      }
      const indicatorMatch = stripInlineComment(afterDash)
        .trim()
        .match(/^([|>][+-]?)$/);
      if (indicatorMatch) {
        const scalar = parseBlockScalar(
          lines,
          i + 1,
          baseIndent,
          indicatorMatch[1],
        );
        arr.push(scalar.value);
        i = scalar.nextIdx;
        continue;
      }
      const colonIdx = findUnquotedColon(afterDash);
      if (colonIdx !== -1) {
        // Inline mapping starting on the sequence dash line
        const dashOffset = indent + content.length - afterDash.length;
        const syntheticLines = lines.slice();
        syntheticLines[i] = " ".repeat(dashOffset) + afterDash;
        const nested = parseBlock(syntheticLines, i, dashOffset);
        arr.push(nested.value);
        i = nested.nextIdx;
        continue;
      }
      arr.push(parseScalar(afterDash));
      i++;
    }
    return { value: arr, nextIdx: i };
  }

  const obj: Record<string, any> = {};
  while (i < lines.length) {
    const trimmed = lines[i].trim();
    if (trimmed === "" || trimmed.startsWith("#")) {
      i++;
      continue;
    }
    const indent = getIndent(lines[i]);
    if (indent < baseIndent) {
      break;
    }
    if (indent > baseIndent) {
      break;
    }
    const content = lines[i].slice(indent);
    const colonIdx = findUnquotedColon(content);
    if (colonIdx === -1) {
      i++;
      continue;
    }
    const key = unquoteKey(content.slice(0, colonIdx));
    const rawVal = stripInlineComment(content.slice(colonIdx + 1)).trim();
    if (rawVal === "") {
      const next = parseBlock(lines, i + 1, baseIndent + 1);
      // Allow same-indent sequences right under a mapping key (common YAML style)
      if (next.value === null) {
        let j = i + 1;
        while (
          j < lines.length &&
          (lines[j].trim() === "" || lines[j].trim().startsWith("#"))
        ) {
          j++;
        }
        if (j < lines.length && getIndent(lines[j]) === baseIndent) {
          const maybeSeq = lines[j].slice(baseIndent);
          if (
            maybeSeq === "-" ||
            maybeSeq.startsWith("- ") ||
            maybeSeq.startsWith("-\t")
          ) {
            const seqRes = parseBlock(lines, j, baseIndent);
            obj[key] = seqRes.value;
            i = seqRes.nextIdx;
            continue;
          }
        }
      }
      obj[key] = next.value;
      i = next.nextIdx;
      continue;
    }
    const indicatorMatch = rawVal.match(/^([|>][+-]?)$/);
    if (indicatorMatch) {
      const scalar = parseBlockScalar(
        lines,
        i + 1,
        baseIndent,
        indicatorMatch[1],
      );
      obj[key] = scalar.value;
      i = scalar.nextIdx;
      continue;
    }
    obj[key] = parseScalar(rawVal);
    i++;
  }
  return { value: obj, nextIdx: i };
}

function parseYamlFrontmatterBlock(yaml: string): PostFrontmatter {
  if (!yaml || yaml.trim() === "") {
    return {};
  }
  const lines = yaml.split(/\r?\n/);
  const { value } = parseBlock(lines, 0, 0);
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as PostFrontmatter;
  }
  return {};
}

function extractFrontmatter(
  src: string,
): { yaml: string; content: string } | null {
  const openMatch = src.match(/^---[ \t]*\r?\n/);
  if (!openMatch) {
    return null;
  }
  const rest = src.slice(openMatch[0].length);
  const closeMatch = rest.match(/^(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/);
  if (closeMatch) {
    return { yaml: "", content: rest.slice(closeMatch[0].length) };
  }
  const bodyCloseRegex = /\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/;
  const bodyClose = bodyCloseRegex.exec(rest);
  if (!bodyClose) {
    return null;
  }
  const yaml = rest.slice(0, bodyClose.index);
  const content = rest.slice(bodyClose.index + bodyClose[0].length);
  return { yaml, content };
}

/**
 * Parse YAML frontmatter from markdown text.
 */
export function splitFrontmatter(src: string): {
  data: PostFrontmatter;
  content: string;
} {
  let extracted = extractFrontmatter(src);

  // If frontmatter was not detected at byte 0 but content starts with '---'
  // after leading whitespace/newlines, retry after dedenting/trimming.
  if (!extracted && src.trimStart().startsWith("---")) {
    const dedented = dedentLeadingWhitespace(src).trimStart();
    extracted = extractFrontmatter(dedented);
  }

  if (!extracted) {
    return {
      data: {} as PostFrontmatter,
      content: src || "",
    };
  }

  return {
    data: parseYamlFrontmatterBlock(extracted.yaml),
    content: extracted.content || "",
  };
}

/**
 * Build the frontmatter container element using DOM APIs.
 */
export function createFrontmatterElement(
  data: PostFrontmatter,
  documentInstance: Document,
): Element {
  // Create the main semantic header container
  const header = documentInstance.createElement("header");
  header.setAttribute("class", "markdown-frontmatter");

  // Create and append the title
  if (data.title) {
    const titleElement = documentInstance.createElement("h1");
    titleElement.setAttribute("class", "markdown-frontmatter__title");
    titleElement.appendChild(documentInstance.createTextNode(data.title));
    header.appendChild(titleElement);
  }

  // Determine the best timestamp (prefer updated, fallback to created)
  const timestamp = data.updated || data.created;

  // Create and append the time element
  if (timestamp) {
    const timeElement = documentInstance.createElement("time");
    timeElement.setAttribute("class", "markdown-frontmatter__date");
    timeElement.setAttribute("datetime", timestamp);

    // Format the date into a human-readable string
    const dateString = new Date(timestamp).toLocaleDateString(undefined, {
      year: "numeric",
      month: "long",
      day: "numeric",
    });

    timeElement.appendChild(documentInstance.createTextNode(dateString));
    header.appendChild(timeElement);
  }

  return header;
}

/**
 * Build the frontmatter details container element using DOM APIs.
 */
export function createFrontmatterDetailsElement(
  data: PostFrontmatter,
  documentInstance: Document,
): Element {
  if (
    !documentInstance ||
    typeof documentInstance.createElement !== "function"
  ) {
    throw new Error(
      "A valid documentInstance is required to build frontmatter DOM.",
    );
  }

  const json = JSON.stringify(data, null, 2) || "{}";

  const section = documentInstance.createElement("section");
  section.setAttribute("class", "markdown-frontmatter");
  section.setAttribute("data-markdown-frontmatter", "");
  section.setAttribute("data-frontmatter", json);

  const details = documentInstance.createElement("details");
  details.setAttribute("class", "markdown-frontmatter__details");
  details.setAttribute("hidden", "hidden");

  const summary = documentInstance.createElement("summary");
  summary.setAttribute("class", "markdown-frontmatter__summary");
  summary.appendChild(documentInstance.createTextNode("Frontmatter"));

  const pre = documentInstance.createElement("pre");
  pre.setAttribute("class", "markdown-frontmatter__pre");

  const code = documentInstance.createElement("code");
  code.setAttribute("class", "language-json");
  code.appendChild(documentInstance.createTextNode(json));

  pre.appendChild(code);
  details.appendChild(summary);
  details.appendChild(pre);
  section.appendChild(details);

  return section;
}

function resolveSerializer(
  documentInstance: Document | null,
  serializeNode?: (node: Element) => string,
): ((node: Element) => string) | null {
  if (typeof serializeNode === "function") {
    return serializeNode;
  }

  const serializerCtor =
    (documentInstance as any)?.defaultView?.XMLSerializer ||
    globalThis.XMLSerializer;

  if (typeof serializerCtor === "function") {
    return (node: Element) => new serializerCtor().serializeToString(node);
  }

  return null;
}

export interface RenderFrontmatterOptions {
  documentInstance?: Document;
  serializeNode?: (node: Element) => string;
}

/**
 * Render frontmatter payload as visible HTML + machine-readable data attribute.
 */
export function renderFrontmatterMarkup(
  data: PostFrontmatter,
  frontMatterRenderer: (
    data: PostFrontmatter,
    documentInstance: Document,
  ) => Element,
  options: RenderFrontmatterOptions = {},
): string {
  const documentInstance =
    options.documentInstance ||
    (typeof document !== "undefined" ? document : null);

  if (!documentInstance) {
    throw new Error(
      "No document instance available for frontmatter rendering.",
    );
  }

  const element = frontMatterRenderer(data, documentInstance);

  if (typeof element.outerHTML === "string") {
    return element.outerHTML;
  }

  const serializer = resolveSerializer(documentInstance, options.serializeNode);

  if (serializer) {
    return serializer(element);
  }

  throw new Error("No serializer available for frontmatter DOM element.");
}
