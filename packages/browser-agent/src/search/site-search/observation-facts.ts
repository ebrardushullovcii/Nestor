import type { ApplyFormObservation } from "../../page/page-types";

const PAGINATION_QUERY_KEYS = new Set([
  "page",
  "p",
  "pg",
  "pagenumber",
  "pagenum",
  "cursor",
  "nextcursor",
  "after",
  "before",
  "offset",
  "start",
  "from",
  "skip",
  "limit",
  "per_page",
  "pagesize",
  "sort",
  "order",
]);

const PAGINATION_LABEL_PATTERN =
  /^(?:next(?:\s+page)?|prev(?:ious)?(?:\s+page)?|load\s+more(?:\s+\w+)?|show\s+more(?:\s+\w+)?|more\s+(?:jobs|results|roles|listings)|older|newer|page\s+\d+(?:\s+of\s+\d+)?|\d{1,3})$/iu;

export function extractPaginationFacts(observation: ApplyFormObservation): {
  queryParams: Record<string, string>;
  controls: string[];
} {
  const queryParams: Record<string, string> = {};
  if (observation.url) {
    try {
      const parsed = new URL(observation.url);
      for (const [key, value] of parsed.searchParams.entries()) {
        if (PAGINATION_QUERY_KEYS.has(key.toLowerCase()) && value.trim()) {
          queryParams[key] = value.trim();
        }
      }
      if (parsed.hash && /page|cursor|offset/iu.test(parsed.hash)) {
        queryParams["#hash"] = parsed.hash;
      }
    } catch {
      // Ignore malformed URLs.
    }
  }
  const controls: string[] = [];
  const seen = new Set<string>();
  const maybeAdd = (rawLabel: string | undefined) => {
    const label = rawLabel?.replace(/\s+/gu, " ").trim();
    if (!label || label.length > 48) return;
    if (!PAGINATION_LABEL_PATTERN.test(label)) return;
    const key = label.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    if (controls.length < 12) controls.push(label);
  };
  for (const action of observation.actions ?? []) {
    maybeAdd(action.label);
  }
  for (const clickable of observation.clickables ?? []) {
    maybeAdd(clickable.label);
  }
  for (const link of observation.links ?? []) {
    maybeAdd(link.label);
  }
  return { queryParams, controls };
}

interface ParsedObservedDate {
  label: string;
  /** Comparable age in days (smaller = newer/more recent) when relative, or null. */
  ageDays: number | null;
  /** Comparable epoch ms (larger = newer/more recent) when calendar date, or null. */
  epochMs: number | null;
}

function parseRelativeAgeDays(text: string): number | null {
  const lower = text.toLowerCase().trim();
  if (lower === "just now" || lower === "today") return 0;
  if (lower === "yesterday") return 1;
  const match =
    /^(?:posted\s+)?(an?|\d+)\s*(m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days|w|wk|wks|week|weeks|mo|mos|month|months|y|yr|yrs|year|years)(?:\s+ago)?$/iu.exec(
      lower,
    );
  if (!match) return null;
  const [, rawAmount = "", rawUnit = ""] = match;
  const amount =
    rawAmount === "a" || rawAmount === "an" ? 1 : Number(rawAmount);
  if (!Number.isFinite(amount) || !rawUnit) return null;
  const unit = rawUnit.toLowerCase();
  if (unit.startsWith("m") && !unit.startsWith("mo")) return amount / 1440;
  if (unit.startsWith("h")) return amount / 24;
  if (unit.startsWith("d")) return amount;
  if (unit.startsWith("w")) return amount * 7;
  if (unit.startsWith("mo")) return amount * 30;
  if (unit.startsWith("y")) return amount * 365;
  return null;
}

const OBSERVED_DATE_PATTERN =
  /\b(?:20\d{2}-\d{2}-\d{2}|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\.?\s+\d{1,2},?\s+20\d{2}|\d{1,2}\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\.?\s+20\d{2}|just now|today|yesterday|(?:an?|\d+)\s*(?:min(?:ute)?s?|hrs?|hours?|days?|wks?|weeks?|mos?|months?|yrs?|years?)\s+ago|posted\s+\d+\s*[hdwm])\b/giu;

const MS_PER_DAY = 86_400_000;

export function extractObservedDateRange(
  text: string,
  observedAt?: string | null,
): {
  count: number;
  earliest: string | null;
  latest: string | null;
  samples: string[];
} {
  if (!text) return { count: 0, earliest: null, latest: null, samples: [] };
  const parsed: ParsedObservedDate[] = [];
  const seen = new Set<string>();
  let totalMatches = 0;
  for (const match of text.matchAll(OBSERVED_DATE_PATTERN)) {
    const label = match[0].replace(/\s+/gu, " ").trim();
    if (!label) continue;
    totalMatches += 1;
    const key = label.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const ageDays = parseRelativeAgeDays(label);
    const epochMs =
      ageDays === null && /\b20\d{2}\b/u.test(label) ? Date.parse(label) : NaN;
    parsed.push({
      label,
      ageDays,
      epochMs: Number.isFinite(epochMs) ? epochMs : null,
    });
  }
  if (parsed.length === 0) {
    return { count: 0, earliest: null, latest: null, samples: [] };
  }
  const observedMs = observedAt ? Date.parse(observedAt) : NaN;
  let earliest: string | null = null;
  let latest: string | null = null;
  if (Number.isFinite(observedMs)) {
    // Compare calendar dates and relative ages on one common timeline using observedAt.
    const timeline = parsed
      .map((entry) => ({
        label: entry.label,
        resolvedMs:
          entry.epochMs !== null
            ? entry.epochMs
            : entry.ageDays !== null
              ? observedMs - entry.ageDays * MS_PER_DAY
              : null,
      }))
      .filter(
        (entry): entry is { label: string; resolvedMs: number } =>
          entry.resolvedMs !== null,
      );
    if (timeline.length > 0) {
      const sorted = [...timeline].sort((a, b) => a.resolvedMs - b.resolvedMs);
      earliest = sorted[0]?.label ?? null;
      latest = sorted.at(-1)?.label ?? null;
    }
  }
  if (earliest === null || latest === null) {
    const relative = parsed.filter(
      (entry): entry is ParsedObservedDate & { ageDays: number } =>
        entry.ageDays !== null,
    );
    const calendar = parsed.filter(
      (entry): entry is ParsedObservedDate & { epochMs: number } =>
        entry.epochMs !== null,
    );
    if (calendar.length > 0 && calendar.length >= relative.length) {
      const sorted = [...calendar].sort((a, b) => a.epochMs - b.epochMs);
      earliest = sorted[0]?.label ?? null;
      latest = sorted.at(-1)?.label ?? null;
    } else if (relative.length > 0) {
      // Larger ageDays = older (earliest posted); smaller ageDays = newer (latest posted).
      const sorted = [...relative].sort((a, b) => b.ageDays - a.ageDays);
      earliest = sorted[0]?.label ?? null;
      latest = sorted.at(-1)?.label ?? null;
    } else {
      earliest = parsed[0]?.label ?? null;
      latest = parsed.at(-1)?.label ?? null;
    }
  }
  return {
    count: totalMatches,
    earliest,
    latest,
    samples: parsed.slice(0, 8).map((entry) => entry.label),
  };
}

export function estimateCardCount(observation: ApplyFormObservation): number {
  const body = observation.bodyTextExcerpt ?? "";
  const pageItems = body.match(/\[Page item \d+\]/gu);
  if (pageItems && pageItems.length > 0) return pageItems.length;
  const pageTargets = body.match(/\[Page target /gu);
  if (pageTargets && pageTargets.length > 0) return pageTargets.length;
  const links = observation.links ?? [];
  const seenUrls = new Set<string>();
  for (const link of links) {
    if (link.visible === false || !link.href) continue;
    if (!/^https?:\/\//iu.test(link.href)) continue;
    const label = link.label?.replace(/\s+/gu, " ").trim() ?? "";
    if (!label || PAGINATION_LABEL_PATTERN.test(label)) continue;
    seenUrls.add(link.href);
  }
  return seenUrls.size;
}
