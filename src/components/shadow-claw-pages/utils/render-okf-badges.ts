import {
  isConceptStale,
  isValidRfc3339Timestamp,
} from "../../../subsystems/okf/parse-okf.js";

export interface OkfBadgeData {
  okfVersion?: string;
  type?: string;
  status?: string;
  verifiedCount: number;
  sourcesCount: number;
  staleAfter?: string;
  isStale: boolean;
}

export function extractOkfBadgeData(
  frontmatter: Record<string, any> | null | undefined,
  nowMs: number = Date.now(),
): OkfBadgeData | null {
  if (!frontmatter || typeof frontmatter !== "object") {
    return null;
  }

  const okfVersion =
    frontmatter.okf_version !== undefined &&
    frontmatter.okf_version !== null &&
    String(frontmatter.okf_version).trim()
      ? String(frontmatter.okf_version).trim()
      : undefined;
  const type =
    typeof frontmatter.type === "string" && frontmatter.type.trim()
      ? frontmatter.type.trim()
      : undefined;

  if (!okfVersion && !type) {
    return null;
  }

  const status =
    typeof frontmatter.status === "string" && frontmatter.status.trim()
      ? frontmatter.status.trim()
      : undefined;
  const verifiedCount = Array.isArray(frontmatter.verified)
    ? frontmatter.verified.length
    : 0;
  const sourcesCount = Array.isArray(frontmatter.sources)
    ? frontmatter.sources.length
    : 0;
  const staleAfter =
    typeof frontmatter.stale_after === "string" &&
    frontmatter.stale_after.trim() &&
    isValidRfc3339Timestamp(frontmatter.stale_after)
      ? frontmatter.stale_after.trim()
      : undefined;
  const isStale = staleAfter ? isConceptStale(staleAfter, nowMs) : false;

  return {
    okfVersion,
    type,
    status,
    verifiedCount,
    sourcesCount,
    staleAfter,
    isStale,
  };
}

function createBadge(text: string, modifierClass: string): HTMLSpanElement {
  const badge = document.createElement("span");
  badge.className = `okf-badge ${modifierClass}`;
  badge.textContent = text;
  return badge;
}

export function renderOkfBadgesElement(
  frontmatter: Record<string, any> | null | undefined,
  nowMs: number = Date.now(),
): HTMLElement | null {
  const data = extractOkfBadgeData(frontmatter, nowMs);
  if (!data) {
    return null;
  }

  const container = document.createElement("aside");
  container.className = "okf-badges";
  container.setAttribute("role", "note");
  container.setAttribute("aria-label", "Knowledge metadata");

  if (data.okfVersion) {
    container.appendChild(
      createBadge(`OKF v${data.okfVersion}`, "okf-badge--version"),
    );
  }
  if (data.type) {
    container.appendChild(createBadge(data.type, "okf-badge--type"));
  }
  if (data.status) {
    container.appendChild(createBadge(data.status, "okf-badge--status"));
  }
  if (data.verifiedCount > 0) {
    container.appendChild(
      createBadge(`Verified (${data.verifiedCount})`, "okf-badge--verified"),
    );
  }
  if (data.sourcesCount > 0) {
    container.appendChild(
      createBadge(`Sources (${data.sourcesCount})`, "okf-badge--sources"),
    );
  }
  if (data.staleAfter) {
    const dateLabel = data.staleAfter.slice(0, 10);
    if (data.isStale) {
      container.appendChild(
        createBadge(`Stale (expired ${dateLabel})`, "okf-badge--stale"),
      );
    } else {
      container.appendChild(
        createBadge(`Fresh until ${dateLabel}`, "okf-badge--fresh"),
      );
    }
  }

  return container;
}
