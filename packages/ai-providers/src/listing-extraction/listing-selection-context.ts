const DYNAMIC_SELECTION_CONTEXT_KEYS = new Set([
  "requestedListing",
  "pageDecisions",
  "pageUrl",
  "currentUrl",
  "cards",
  "pageText",
]);

const SITE_SCOPED_SELECTION_CONTEXT_KEYS = new Set([
  "request",
  "sourceInstructions",
  "siteLabel",
  "startingUrl",
  "sourceUrl",
]);

/**
 * Search-wide window/date fields that stay identical across sites within one
 * search (so they belong inside sharedPrefix), but vary across searches or
 * UTC day rollovers and therefore follow evergreen person/goals/rules fields.
 */
const SEARCH_WINDOW_SELECTION_CONTEXT_KEYS = new Set([
  "postingWindow",
  "today",
]);

function canonicalizeJsonValue(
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
      return value.map((entry) => canonicalizeJsonValue(entry, seen));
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
        .map(([key, entry]) => [key, canonicalizeJsonValue(entry, seen)]);
      return Object.fromEntries(entries);
    } finally {
      seen.delete(value);
    }
  }
  return value;
}

/**
 * Reorders structured JSON selectionContext so search-wide shared fields lead,
 * followed by site-scoped instructions, strictly ahead of per-listing or
 * per-page dynamic fields, and identifies the exact stable prefix inside the
 * serialized selectionContext string for prompt-cache breakpoints.
 */
export function prepareExtractionSelectionContext(
  selectionContext: string | undefined,
): {
  selectionContext?: string;
  /** Exact serialized prefix of search-wide shared fields ahead of site-scoped fields. */
  sharedPrefix?: string;
  stablePrefix?: string;
  wholeContextStable: boolean;
  /** True when the entire serialized selectionContext contains only search-wide shared fields. */
  wholeContextShared: boolean;
} {
  if (!selectionContext) {
    return { wholeContextStable: false, wholeContextShared: false };
  }
  try {
    const parsed: unknown = JSON.parse(selectionContext);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {
        selectionContext,
        wholeContextStable: false,
        wholeContextShared: false,
      };
    }
    const entries = Object.entries(parsed as Record<string, unknown>);
    const byKey = (a: [string, unknown], b: [string, unknown]) =>
      a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0;
    const evergreenSharedEntries = entries
      .filter(
        ([key]) =>
          !DYNAMIC_SELECTION_CONTEXT_KEYS.has(key) &&
          !SITE_SCOPED_SELECTION_CONTEXT_KEYS.has(key) &&
          !SEARCH_WINDOW_SELECTION_CONTEXT_KEYS.has(key),
      )
      .sort(byKey)
      .map(([key, value]) => [key, canonicalizeJsonValue(value)] as const);
    const windowSharedEntries = entries
      .filter(([key]) => SEARCH_WINDOW_SELECTION_CONTEXT_KEYS.has(key))
      .sort(byKey)
      .map(([key, value]) => [key, canonicalizeJsonValue(value)] as const);
    const sharedEntries = [...evergreenSharedEntries, ...windowSharedEntries];
    const siteEntries = entries
      .filter(([key]) => SITE_SCOPED_SELECTION_CONTEXT_KEYS.has(key))
      .sort(byKey)
      .map(([key, value]) => [key, canonicalizeJsonValue(value)] as const);
    const stableEntries = [...sharedEntries, ...siteEntries];
    const dynamicEntries = entries
      .filter(([key]) => DYNAMIC_SELECTION_CONTEXT_KEYS.has(key))
      .sort(byKey)
      .map(([key, value]) => [key, canonicalizeJsonValue(value)] as const);
    if (stableEntries.length === 0) {
      return {
        selectionContext,
        wholeContextStable: false,
        wholeContextShared: false,
      };
    }
    const orderedContext = JSON.stringify(
      Object.fromEntries([...stableEntries, ...dynamicEntries]),
    );
    const wholeContextStable = dynamicEntries.length === 0;
    const wholeContextShared = wholeContextStable && siteEntries.length === 0;
    const sharedPrefixCandidate =
      sharedEntries.length > 0 && !wholeContextShared
        ? JSON.stringify(Object.fromEntries(sharedEntries)).slice(0, -1)
        : undefined;
    const sharedPrefix =
      sharedPrefixCandidate && orderedContext.startsWith(sharedPrefixCandidate)
        ? sharedPrefixCandidate
        : undefined;
    if (wholeContextStable) {
      return {
        selectionContext: orderedContext,
        ...(sharedPrefix ? { sharedPrefix } : {}),
        wholeContextStable: true,
        wholeContextShared,
      };
    }
    const stablePrefix = JSON.stringify(
      Object.fromEntries(stableEntries),
    ).slice(0, -1);
    return {
      selectionContext: orderedContext,
      ...(sharedPrefix ? { sharedPrefix } : {}),
      ...(orderedContext.startsWith(stablePrefix) ? { stablePrefix } : {}),
      wholeContextStable: false,
      wholeContextShared: false,
    };
  } catch {
    return {
      selectionContext,
      wholeContextStable: false,
      wholeContextShared: false,
    };
  }
}
