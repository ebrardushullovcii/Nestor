import { sanitizeRecordedUrl } from "@nestor/core/run-trace";
import { normalizeUrl, isSpecificApplyUrl, isApiEndpointPath } from "./urls";

export interface RecordedApplicationUrlSource {
  executionJson?: string | null | undefined;
  reviewJson?: string | null | undefined;
  outcomeJson?: string | null | undefined;
}

type ParsedOutcomeJson = {
  outcome?: string;
  evidence?: { destination?: { origin?: string; safePath?: string } }[];
};

type ParsedExecutionJson = {
  stepReceipts?: { kind?: string; url?: string | null }[];
  replay?: { lastUrl?: string | null } | null;
  blocker?: { url?: string | null } | null;
};

type ParsedReviewJson = {
  pageUrl?: string | null;
};

function parseRecordedJsonObject<T>(raw: string | null | undefined): T | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as T) : null;
  } catch {
    // Ignore malformed legacy JSON.
    return null;
  }
}

function destinationUrl(
  entry: { destination?: { origin?: string; safePath?: string } } | undefined,
): string | null {
  const origin = entry?.destination?.origin?.trim();
  const safePath = entry?.destination?.safePath?.trim();
  return origin && safePath ? `${origin}${safePath}` : null;
}

/** Pages an attempt passed on its way, the last and the blocked one first. */
function stepUrls(execution: ParsedExecutionJson): string[] {
  const candidates: string[] = [];
  if (
    typeof execution.replay?.lastUrl === "string" &&
    execution.replay.lastUrl
  ) {
    candidates.push(execution.replay.lastUrl);
  }
  if (typeof execution.blocker?.url === "string" && execution.blocker.url) {
    candidates.push(execution.blocker.url);
  }
  if (Array.isArray(execution.stepReceipts)) {
    for (const step of execution.stepReceipts) {
      if (step?.kind !== "final" && step?.url) candidates.push(step.url);
    }
  }
  return candidates;
}

/** The specific apply addresses among these, without secrets or repeats. */
function distinctApplyUrls(urls: readonly string[]): string[] {
  const seen = new Set<string>();
  const valid: string[] = [];
  for (const raw of urls) {
    const sanitized = sanitizeRecordedUrl(raw);
    if (!sanitized || !isSpecificApplyUrl(sanitized)) continue;
    const norm = normalizeUrl(sanitized);
    if (seen.has(norm)) continue;
    seen.add(norm);
    valid.push(sanitized);
  }
  return valid;
}

function collectAuthoritativeSendUrlsFromParsed(
  outcome: ParsedOutcomeJson | null,
  execution: ParsedExecutionJson | null,
  review: ParsedReviewJson | null,
): string[] {
  const authoritative: string[] = [];
  if (outcome?.outcome === "submitted" && Array.isArray(outcome.evidence)) {
    for (let i = outcome.evidence.length - 1; i >= 0; i--) {
      const entry = outcome.evidence[i];
      const url = destinationUrl(entry);
      if (url) authoritative.push(url);
    }
  }
  if (Array.isArray(execution?.stepReceipts)) {
    for (let i = execution.stepReceipts.length - 1; i >= 0; i--) {
      const step = execution.stepReceipts[i];
      if (step?.kind === "final" && typeof step.url === "string")
        authoritative.push(step.url);
    }
  }
  if (typeof review?.pageUrl === "string") {
    authoritative.push(review.pageUrl);
  }
  return distinctApplyUrls(authoritative);
}

function pickAuthoritativeSendUrl(
  candidates: readonly string[],
): string | null {
  if (!candidates.length) return null;
  return candidates.find((url) => !isApiEndpointPath(url)) ?? candidates[0]!;
}

/**
 * Extracts the single authoritative send URL for a submitted application
 * (confirmed/submitted send_outcomes destination, final stepReceipt, or
 * review_json.pageUrl), ignoring earlier intermediate navigation receipts.
 * Strips userinfo and sensitive/credential query parameters.
 */
export function extractAuthoritativeSendUrl(
  source: RecordedApplicationUrlSource,
): string | null {
  const outcome = parseRecordedJsonObject<ParsedOutcomeJson>(
    source.outcomeJson,
  );
  const execution = parseRecordedJsonObject<ParsedExecutionJson>(
    source.executionJson,
  );
  const review = parseRecordedJsonObject<ParsedReviewJson>(source.reviewJson);
  return pickAuthoritativeSendUrl(
    collectAuthoritativeSendUrlsFromParsed(outcome, execution, review),
  );
}

/**
 * Extracts specific, non-junk, credential-stripped employer/form URLs recorded
 * during an application attempt (authoritative send URL first, followed by
 * additional observed step/outcome URLs), deduplicated by canonical URL.
 */
export function extractRecordedApplicationUrls(
  source: RecordedApplicationUrlSource,
): string[] {
  const outcome = parseRecordedJsonObject<ParsedOutcomeJson>(
    source.outcomeJson,
  );
  const execution = parseRecordedJsonObject<ParsedExecutionJson>(
    source.executionJson,
  );
  const review = parseRecordedJsonObject<ParsedReviewJson>(source.reviewJson);
  const authoritativeCandidates = collectAuthoritativeSendUrlsFromParsed(
    outcome,
    execution,
    review,
  );
  const authoritative = pickAuthoritativeSendUrl(authoritativeCandidates);
  const candidates: string[] = authoritative ? [authoritative] : [];
  candidates.push(...authoritativeCandidates);
  if (execution) candidates.push(...stepUrls(execution));
  if (Array.isArray(outcome?.evidence)) {
    for (const entry of outcome.evidence) {
      const url = destinationUrl(entry);
      if (url) candidates.push(url);
    }
  }
  return distinctApplyUrls(candidates);
}
