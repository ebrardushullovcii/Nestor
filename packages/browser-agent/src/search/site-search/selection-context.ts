import { toJobSearchGoals } from "@nestor/contracts";
import { buildSharedEligibilityGuidance } from "@nestor/core";
import { buildRequestedListingSelectionContextObject } from "./requested-listing-verification";
import type { AgentConfig } from "../../agent/types";
import { SEARCH_ELIGIBILITY_GUIDANCE } from "./prompts";
import {
  postingWindowInstruction,
  describeRemoteHandling,
  wherePersonCanWork,
  searchSelectivity,
} from "./prompt-parts";

const EXTRACTION_DYNAMIC_KEYS = new Set([
  "requestedListing",
  "pageDecisions",
  "pageUrl",
  "currentUrl",
  "cards",
  "pageText",
]);

const EXTRACTION_SITE_SCOPED_KEYS = new Set([
  "request",
  "sourceInstructions",
  "siteLabel",
  "startingUrl",
  "sourceUrl",
]);

function canonicalizeSelectionValue(
  value: unknown,
  seen: WeakSet<object> = new WeakSet(),
): unknown {
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value.toISOString() : null;
  }
  if (Array.isArray(value)) {
    if (seen.has(value)) return "[Circular]";
    seen.add(value);
    try {
      return value.map((entry) => canonicalizeSelectionValue(entry, seen));
    } finally {
      seen.delete(value);
    }
  }
  if (value && typeof value === "object") {
    if (seen.has(value)) return "[Circular]";
    seen.add(value);
    try {
      const entries = Object.entries(value as Record<string, unknown>)
        .filter(([, entry]) => entry !== undefined)
        .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
        .map(([key, entry]) => [key, canonicalizeSelectionValue(entry, seen)]);
      return Object.fromEntries(entries);
    } finally {
      seen.delete(value);
    }
  }
  return value;
}

function serializeOrderedSelectionContext(
  raw: Record<string, unknown>,
): string {
  const byKey = (a: [string, unknown], b: [string, unknown]) =>
    a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0;
  const entries = Object.entries(raw).filter(
    ([, value]) => value !== undefined,
  );
  const shared = entries
    .filter(
      ([key]) =>
        !EXTRACTION_DYNAMIC_KEYS.has(key) &&
        !EXTRACTION_SITE_SCOPED_KEYS.has(key),
    )
    .sort(byKey);
  const siteScoped = entries
    .filter(([key]) => EXTRACTION_SITE_SCOPED_KEYS.has(key))
    .sort(byKey);
  const dynamic = entries
    .filter(([key]) => EXTRACTION_DYNAMIC_KEYS.has(key))
    .sort(byKey);
  return JSON.stringify(
    Object.fromEntries(
      [...shared, ...siteScoped, ...dynamic].map(([key, value]) => [
        key,
        canonicalizeSelectionValue(value),
      ]),
    ),
  );
}

/**
 * What a page read needs to decide which postings to keep: the request, the
 * saved goals, work eligibility and source notes. Fit is judged afterwards
 * from the full profile, so the resume, contact details and
 * work history stay out of every page read.
 */
export function buildExtractionSelectionContext(
  config: AgentConfig,
  pageDecisions: ReadonlyArray<{
    url: string;
    category: string;
    reason: string;
  }>,
  today = new Date().toISOString().slice(0, 10),
): string {
  if (config.requestedListing) {
    return serializeOrderedSelectionContext(
      buildRequestedListingSelectionContextObject(config, pageDecisions, today),
    );
  }
  const postingWindow = postingWindowInstruction(config, today);
  if (config.inventoryOnly)
    return serializeOrderedSelectionContext({
      ...(postingWindow ? { postingWindow } : {}),
      purpose:
        "Collect genuine vacancy cards in the requested scope. Keep the real listing URL, not a login, account, error, or blog/article redirect; a login link may carry its intended listing destination. Full listing reads, role screening and fit scoring happen after this inventory.",
      person: wherePersonCanWork(config),
      locations: config.searchPreferences.locations,
      excludedLocations: config.searchPreferences.excludedLocations,
      workModes: config.searchPreferences.workModes,
      remoteRule: describeRemoteHandling(config),
      eligibilityGuidance: SEARCH_ELIGIBILITY_GUIDANCE,
      sharedEligibilityRules: buildSharedEligibilityGuidance(),
      sourceInstructions: config.promptContext.siteInstructions ?? [],
    });
  const { location: currentLocation, ...person } = wherePersonCanWork(config);
  return serializeOrderedSelectionContext({
    person: {
      headline: config.userProfile.headline,
      currentLocation,
      ...person,
      yearsExperience: config.userProfile.yearsExperience,
    },
    targetRoles: config.searchPreferences.targetRoles,
    locations: config.searchPreferences.locations,
    workModes: config.searchPreferences.workModes,
    goals: toJobSearchGoals(config.searchPreferences),
    request: config.promptContext.searchRequest,
    ...(postingWindow ? { postingWindow } : {}),
    searchGuidance: {
      ...config.promptContext.searchGuidance,
      selectivity: searchSelectivity(config),
    },
    remoteRule: describeRemoteHandling(config),
    eligibilityGuidance: SEARCH_ELIGIBILITY_GUIDANCE,
    sharedEligibilityRules: buildSharedEligibilityGuidance(),
    sourceInstructions: config.promptContext.siteInstructions ?? [],
    pageDecisions,
  });
}

/** The part of the selection facts that stays the same between pages, so parallel reads can share one warmed prefix. */
export function stableSelectionKey(
  selectionContext: string | null,
): string | undefined {
  if (!selectionContext) return undefined;
  try {
    const parsed: unknown = JSON.parse(selectionContext);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return selectionContext;
    }
    const byKey = (a: [string, unknown], b: [string, unknown]) =>
      a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0;
    const entries = Object.entries(parsed as Record<string, unknown>);
    const sharedEntries = entries
      .filter(
        ([key]) =>
          !EXTRACTION_DYNAMIC_KEYS.has(key) &&
          !EXTRACTION_SITE_SCOPED_KEYS.has(key),
      )
      .sort(byKey);
    const siteEntries = entries
      .filter(([key]) => EXTRACTION_SITE_SCOPED_KEYS.has(key))
      .sort(byKey);
    const stableEntries = [...sharedEntries, ...siteEntries].map(
      ([key, value]) => [key, canonicalizeSelectionValue(value)],
    );
    return stableEntries.length > 0
      ? JSON.stringify(Object.fromEntries(stableEntries))
      : undefined;
  } catch {
    return selectionContext;
  }
}
