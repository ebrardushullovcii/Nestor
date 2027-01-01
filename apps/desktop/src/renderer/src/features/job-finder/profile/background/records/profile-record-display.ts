import type { candidateLinkKindValues } from "@nestor/contracts";
import { formatStatusLabel } from "../../../shared/job-finder-utils";

export function joinProfileSummaryParts(
  parts: Array<string | null | undefined>,
) {
  return parts
    .map((part) => part?.trim())
    .filter(Boolean)
    .join(" · ");
}

/**
 * A record card's subtitle: what the title does not already say. Parts that
 * repeat the title (`Portfolio | Portfolio`) or each other are dropped.
 */
export function joinRecordSubtitle(
  title: string | null | undefined,
  parts: Array<string | null | undefined>,
): string {
  const seen = new Set<string>();
  const normalizedTitle = title?.trim().toLowerCase();
  if (normalizedTitle) seen.add(normalizedTitle);
  const kept: string[] = [];
  for (const part of parts) {
    const trimmed = part?.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push(trimmed);
  }
  return kept.join(" · ");
}

const LINK_KIND_LABEL: Record<
  (typeof candidateLinkKindValues)[number],
  string
> = {
  portfolio: "Portfolio",
  linkedin: "LinkedIn",
  github: "GitHub",
  website: "Website",
  repository: "Repository",
  case_study: "Case study",
  other: "Other",
};

/** A link type in the casing people know it by (`LinkedIn`, not `Linkedin`). */
export function formatLinkKindLabel(kind: string | null | undefined): string {
  if (!kind) return "";
  return (
    LINK_KIND_LABEL[kind as keyof typeof LINK_KIND_LABEL] ??
    formatStatusLabel(kind)
  );
}

/** A URL as people read it: host and path, no scheme, `www.` or end slash. */
export function formatDisplayUrl(url: string | null | undefined): string {
  const trimmed = url?.trim();
  if (!trimmed) return "";
  return trimmed
    .replace(/^[a-z][a-z0-9+.-]*:\/\//iu, "")
    .replace(/^www\./iu, "")
    .replace(/[?#].*$/u, "")
    .replace(/\/+$/u, "");
}
