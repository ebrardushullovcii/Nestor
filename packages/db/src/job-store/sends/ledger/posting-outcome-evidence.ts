import { sanitizeRecordedUrl } from "@nestor/core/run-trace";
import {
  isApiEndpointPath,
  isSpecificApplyUrl,
  normalizeUrl,
} from "../../postings/urls";

export interface RawParsedOutcome {
  outcome: "submitted" | "outcome_uncertain" | "not_submitted" | "failed";
  attemptedAt: string | null;
  verifiedAt: string | null;
  idempotencyKey: string | null;
  preflightId: string | null;
  applicationRecordId: string | null;
  rawEvidenceSummaries: string[];
  rawBrowserActionDetail: string | null;
  destinationUrls: string[];
}

export function parseRawFitOutcomeJson(
  raw: string | null,
): RawParsedOutcome | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as {
      outcome?: string;
      attemptedAt?: string;
      verifiedAt?: string | null;
      idempotencyKey?: string;
      preflightId?: string;
      applicationRecordId?: string;
      evidence?: Array<{
        summary?: string;
        destination?: { origin?: string; safePath?: string };
      }>;
      browserAction?: { detail?: string };
    };
    if (
      parsed.outcome !== "submitted" &&
      parsed.outcome !== "outcome_uncertain" &&
      parsed.outcome !== "not_submitted" &&
      parsed.outcome !== "failed"
    ) {
      return null;
    }
    const evidence = Array.isArray(parsed.evidence) ? parsed.evidence : [];
    const rawEvidenceSummaries: string[] = [];
    for (const entry of evidence) {
      if (typeof entry.summary === "string") {
        rawEvidenceSummaries.push(entry.summary);
      }
    }
    const destinationUrls: string[] = [];
    if (
      parsed.outcome === "submitted" ||
      parsed.outcome === "outcome_uncertain"
    ) {
      for (let i = evidence.length - 1; i >= 0; i -= 1) {
        const entry = evidence[i];
        const origin = entry?.destination?.origin?.trim();
        const safePath = entry?.destination?.safePath?.trim();
        if (origin && safePath) destinationUrls.push(`${origin}${safePath}`);
      }
    }
    return {
      outcome: parsed.outcome,
      attemptedAt:
        typeof parsed.attemptedAt === "string" ? parsed.attemptedAt : null,
      verifiedAt:
        typeof parsed.verifiedAt === "string" ? parsed.verifiedAt : null,
      idempotencyKey:
        typeof parsed.idempotencyKey === "string"
          ? parsed.idempotencyKey
          : null,
      preflightId:
        typeof parsed.preflightId === "string" ? parsed.preflightId : null,
      applicationRecordId:
        typeof parsed.applicationRecordId === "string"
          ? parsed.applicationRecordId
          : null,
      rawEvidenceSummaries,
      rawBrowserActionDetail:
        typeof parsed.browserAction?.detail === "string"
          ? parsed.browserAction.detail
          : null,
      destinationUrls,
    };
  } catch {
    return null;
  }
}

export function compactOutcomeSummaries(
  rawEvidenceSummaries: readonly string[],
  rawBrowserActionDetail: string | null,
  compactText: (value: string) => string,
): string[] {
  const evidenceSummaries = uniqueFitStrings(
    rawEvidenceSummaries.map((summary) => compactText(summary)).filter(Boolean),
  );
  if (evidenceSummaries.length > 0) return evidenceSummaries;
  if (rawBrowserActionDetail !== null) {
    const detail = compactText(rawBrowserActionDetail);
    if (detail) return [detail];
  }
  return [];
}

/**
 * Extracts only authoritative submission/review URLs (confirmed or uncertain
 * send_outcomes destinations, final stepReceipts, and review_json.pageUrl),
 * excluding intermediate navigation visits so visiting vacancy B during an
 * application for vacancy A never falsely marks vacancy B as submitted.
 */
export function extractAuthoritativeLedgerUrls(source: {
  executionJson?: string | null;
  reviewJson?: string | null;
  outcomeDestinationUrls?: readonly string[];
  outcomeJson?: string | null;
}): string[] {
  const candidates: string[] = [];
  if (source.outcomeDestinationUrls) {
    for (const url of source.outcomeDestinationUrls) candidates.push(url);
  } else if (source.outcomeJson) {
    const parsedOutcome = parseRawFitOutcomeJson(source.outcomeJson);
    if (parsedOutcome) {
      for (const url of parsedOutcome.destinationUrls) candidates.push(url);
    }
  }
  if (source.executionJson) {
    try {
      const execution = JSON.parse(source.executionJson) as {
        stepReceipts?: { kind?: string; url?: string | null }[];
        replay?: { lastUrl?: string | null } | null;
        blocker?: { url?: string | null } | null;
      };
      for (const step of [...(execution.stepReceipts ?? [])].reverse()) {
        if (step.kind === "final" && step.url) candidates.push(step.url);
      }
      if (
        typeof execution.replay?.lastUrl === "string" &&
        execution.replay.lastUrl
      ) {
        candidates.push(execution.replay.lastUrl);
      }
      if (typeof execution.blocker?.url === "string" && execution.blocker.url) {
        candidates.push(execution.blocker.url);
      }
    } catch {
      // Ignore malformed legacy execution JSON.
    }
  }
  if (source.reviewJson) {
    try {
      const review = JSON.parse(source.reviewJson) as {
        pageUrl?: string | null;
      };
      if (review.pageUrl) candidates.push(review.pageUrl);
    } catch {
      // Ignore malformed legacy review JSON.
    }
  }
  const seen = new Set<string>();
  const valid: string[] = [];
  for (const raw of candidates) {
    const sanitized = sanitizeRecordedUrl(raw);
    if (
      !sanitized ||
      !isSpecificApplyUrl(sanitized) ||
      isApiEndpointPath(sanitized)
    )
      continue;
    const norm = normalizeUrl(sanitized);
    if (seen.has(norm)) continue;
    seen.add(norm);
    valid.push(sanitized);
  }
  return valid;
}

export function uniqueFitStrings(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of values) {
    const clean = raw.trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    result.push(clean);
  }
  return result;
}

export function mergeRecordedUrls(
  existing: readonly string[] | undefined,
  extra: readonly string[],
  knownNormalized: ReadonlySet<string>,
): string[] | undefined {
  const seen = new Set<string>(knownNormalized);
  const merged: string[] = [];
  for (const url of [...(existing ?? []), ...extra]) {
    const norm = normalizeUrl(url);
    if (seen.has(norm)) continue;
    seen.add(norm);
    merged.push(url);
  }
  return merged.length ? merged : undefined;
}

export interface ParsedFitOutcome {
  outcome: "submitted" | "outcome_uncertain" | "not_submitted" | "failed";
  attemptedAt: string | null;
  verifiedAt: string | null;
  idempotencyKey: string | null;
  preflightId: string | null;
  applicationRecordId: string | null;
  summaries: string[];
}

export function parseFitOutcomeJson(
  raw: string | null,
  compactText: (value: string) => string,
): ParsedFitOutcome | null {
  const parsed = parseRawFitOutcomeJson(raw);
  if (!parsed) return null;
  return {
    outcome: parsed.outcome,
    attemptedAt: parsed.attemptedAt,
    verifiedAt: parsed.verifiedAt,
    idempotencyKey: parsed.idempotencyKey,
    preflightId: parsed.preflightId,
    applicationRecordId: parsed.applicationRecordId,
    summaries: compactOutcomeSummaries(
      parsed.rawEvidenceSummaries,
      parsed.rawBrowserActionDetail,
      compactText,
    ),
  };
}
