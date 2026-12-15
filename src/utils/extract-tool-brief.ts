const BRIEF_ABBREVIATION_PATTERN =
  /(?:^|[\s([{"'])(?:e\.g|i\.e|etc|vs|fig|no|dr|mr|mrs|ms|st|prof)$/i;

/**
 * Extract the concise first-sentence brief from a tool description without
 * truncating on periods inside parentheses or common abbreviations like "e.g.".
 */
export function extractToolBrief(description: string): string {
  const trimmed = description.trim();
  if (!trimmed) return "";

  let parenDepth = 0;

  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === "(") {
      parenDepth++;
      continue;
    }
    if (ch === ")") {
      if (parenDepth > 0) parenDepth--;
      continue;
    }

    if (
      ch === "." &&
      parenDepth === 0 &&
      i + 1 < trimmed.length &&
      /\s/.test(trimmed[i + 1]) &&
      !BRIEF_ABBREVIATION_PATTERN.test(trimmed.slice(0, i))
    ) {
      return trimmed.slice(0, i);
    }
  }

  return trimmed.replace(/\.$/, "");
}
