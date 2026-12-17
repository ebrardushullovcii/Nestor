import type { JobStore } from "./job-store";
import {
  isApiEndpointPath,
  isSpecificApplyUrl,
  normalizeUrl,
  sanitizeRecordedUrl,
} from "./found-jobs";
import { toIso } from "./job-list";
import { effectiveLedgerOutcomes, parseCanonicalJobId } from "./sent-postings";

/**
 * Extracts only authoritative submission/review URLs (confirmed or uncertain
 * send_outcomes destinations, final stepReceipts, and review_json.pageUrl),
 * excluding intermediate navigation visits so visiting vacancy B during an
 * application for vacancy A never falsely marks vacancy B as submitted.
 */
function extractAuthoritativeLedgerUrls(source: {
  executionJson?: string | null;
  reviewJson?: string | null;
  outcomeJson?: string | null;
}): string[] {
  const candidates: string[] = [];
  if (source.outcomeJson) {
    try {
      const outcome = JSON.parse(source.outcomeJson) as {
        outcome?: string;
        evidence?: { destination?: { origin?: string; safePath?: string } }[];
      };
      if (
        outcome.outcome === "submitted" ||
        outcome.outcome === "outcome_uncertain"
      ) {
        for (const entry of [...(outcome.evidence ?? [])].reverse()) {
          const origin = entry.destination?.origin?.trim();
          const safePath = entry.destination?.safePath?.trim();
          if (origin && safePath) candidates.push(`${origin}${safePath}`);
        }
      }
    } catch {
      // Ignore malformed legacy outcome JSON.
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
      if (
        typeof execution.blocker?.url === "string" &&
        execution.blocker.url
      ) {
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
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as {
      outcome?: string;
      attemptedAt?: string;
      verifiedAt?: string | null;
      idempotencyKey?: string;
      preflightId?: string;
      applicationRecordId?: string;
      evidence?: Array<{ summary?: string }>;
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
    const evidenceSummaries = uniqueFitStrings(
      (parsed.evidence ?? [])
        .map((entry) =>
          typeof entry.summary === "string" ? compactText(entry.summary) : "",
        )
        .filter(Boolean),
    );
    const detail =
      evidenceSummaries.length === 0 &&
      typeof parsed.browserAction?.detail === "string"
        ? compactText(parsed.browserAction.detail)
        : "";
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
      summaries: detail ? [detail] : evidenceSummaries,
    };
  } catch {
    return null;
  }
}

/** Confirmed or unresolved-uncertain prior send matching one of a posting's specific URLs. */
export interface PriorPostingSendMatch {
  applicationId: number | null;
  jobId: number | null;
  company: string;
  title: string;
  state: "submitted" | "uncertain";
  url?: string;
  applyUrl: string | null;
  recordedUrls?: readonly string[];
  submittedAt: string | null;
  evidence?: readonly string[];
}

/**
 * Finds prior confirmed submissions or unresolved uncertain sends across
 * `applications`, effective `send_outcomes` ledger rows, and `tracker` whose
 * posting URL, specific apply URL, sighting URL, or recorded form URL matches
 * any specific URL of the candidate posting. Supplies complete send-ledger
 * facts to pre-resume vetting even when company names vary across boards.
 */
export function querySameUrlSendLedgerMatches(
  store: JobStore,
  input: {
    urls: readonly (string | null | undefined)[];
    excludeApplicationId?: number;
  },
  compactText: (value: string) => string,
): PriorPostingSendMatch[] {
  const targetKeys = new Set<string>();
  for (const raw of input.urls) {
    const trimmed = raw?.trim();
    if (!trimmed || !isSpecificApplyUrl(trimmed)) continue;
    targetKeys.add(normalizeUrl(trimmed));
  }
  if (targetKeys.size === 0) return [];

  const safePostingUrl = (url: string): string | undefined =>
    sanitizeRecordedUrl(url) ?? undefined;
  const safeApplyPostingUrl = (url: string | null): string | null =>
    url ? (sanitizeRecordedUrl(url) ?? null) : null;

  const matchesTargetUrl = (
    candidates: readonly (string | null | undefined)[],
  ): boolean =>
    candidates.some((candidate) => {
      const trimmed = candidate?.trim();
      if (!trimmed || !isSpecificApplyUrl(trimmed)) return false;
      return targetKeys.has(normalizeUrl(trimmed));
    });

  const sightingsByJobId = new Map<number, string[]>();
  const sightingUrlsFor = (jobId: number): readonly string[] => {
    let cached = sightingsByJobId.get(jobId);
    if (!cached) {
      const rows = store
        .sql("SELECT url, apply_url FROM job_sightings WHERE job_id = ?")
        .all(jobId) as Array<{ url: string; apply_url: string | null }>;
      cached = [];
      for (const row of rows) {
        if (row.url) cached.push(row.url);
        if (row.apply_url) cached.push(row.apply_url);
      }
      sightingsByJobId.set(jobId, cached);
    }
    return cached;
  };

  const results: PriorPostingSendMatch[] = [];
  const seenKey = new Set<string>();
  const settledIdempotencyKeys = new Set<string>();
  const settledPreflightIds = new Set<string>();
  const sentJobIds = new Set<number>();

  const appRows = store
    .sql(
      `SELECT a.id, a.job_id, j.company, j.title, j.url, j.apply_url,
              a.state, a.submitted_at, a.submission_outcome_json,
              d.execution_json, d.review_json
       FROM applications a
       JOIN jobs j ON j.id = a.job_id
       LEFT JOIN application_details d ON d.application_id = a.id
       WHERE a.state IN ('submitted', 'uncertain')
          OR a.submitted_at IS NOT NULL
          OR a.submission_outcome_json IS NOT NULL
       ORDER BY a.updated_at DESC, a.id DESC`,
    )
    .all() as Array<{
    id: number;
    job_id: number;
    company: string;
    title: string;
    url: string;
    apply_url: string | null;
    state: string;
    submitted_at: number | null;
    submission_outcome_json: string | null;
    execution_json: string | null;
    review_json: string | null;
  }>;

  for (const row of appRows) {
    if (
      input.excludeApplicationId !== undefined &&
      row.id === input.excludeApplicationId
    ) {
      continue;
    }
    const parsedOutcome = parseFitOutcomeJson(
      row.submission_outcome_json,
      compactText,
    );
    if (parsedOutcome && parsedOutcome.outcome !== "outcome_uncertain") {
      if (parsedOutcome.idempotencyKey) {
        settledIdempotencyKeys.add(parsedOutcome.idempotencyKey);
      } else if (parsedOutcome.preflightId) {
        settledPreflightIds.add(parsedOutcome.preflightId);
      }
    }
    const isSubmitted =
      row.state === "submitted" ||
      row.submitted_at !== null ||
      parsedOutcome?.outcome === "submitted";
    const isUncertain =
      !isSubmitted &&
      (row.state === "uncertain" ||
        parsedOutcome?.outcome === "outcome_uncertain");
    if (!isSubmitted && !isUncertain) continue;

    const extractedUrls = extractAuthoritativeLedgerUrls({
      executionJson: row.execution_json,
      reviewJson: row.review_json,
      outcomeJson: row.submission_outcome_json,
    });
    if (
      !matchesTargetUrl([
        row.url,
        row.apply_url,
        ...extractedUrls,
        ...sightingUrlsFor(row.job_id),
      ])
    ) {
      continue;
    }
    const state: "submitted" | "uncertain" = isSubmitted
      ? "submitted"
      : "uncertain";
    const dedup = `app:${row.id}:${state}`;
    if (seenKey.has(dedup)) continue;
    seenKey.add(dedup);
    if (isSubmitted) sentJobIds.add(row.job_id);
    const safeUrl = safePostingUrl(row.url);
    const safeApplyUrl = safeApplyPostingUrl(row.apply_url);
    const known = new Set(
      [safeUrl, safeApplyUrl]
        .filter((value): value is string => Boolean(value))
        .map(normalizeUrl),
    );
    const recordedUrls = mergeRecordedUrls(undefined, extractedUrls, known);
    results.push({
      applicationId: row.id,
      jobId: row.job_id,
      company: row.company,
      title: row.title,
      state,
      ...(safeUrl ? { url: safeUrl } : {}),
      applyUrl: safeApplyUrl,
      ...(recordedUrls ? { recordedUrls } : {}),
      submittedAt:
        row.submitted_at !== null
          ? toIso(row.submitted_at)
          : (parsedOutcome?.verifiedAt ?? parsedOutcome?.attemptedAt ?? null),
      ...(parsedOutcome?.summaries.length
        ? { evidence: parsedOutcome.summaries }
        : {}),
    });
  }

  const readLedgerJob = store.sql(
    "SELECT id, company, title, url, apply_url FROM jobs WHERE id = ?",
  );
  const parsedLedgerEntries = effectiveLedgerOutcomes(store.sql).flatMap(
    (entry) => {
      const parsed = parseFitOutcomeJson(entry.value, compactText);
      if (!parsed) return [];
      if (parsed.outcome !== "outcome_uncertain") {
        if (parsed.idempotencyKey) {
          settledIdempotencyKeys.add(parsed.idempotencyKey);
        } else if (parsed.preflightId) {
          settledPreflightIds.add(parsed.preflightId);
        }
      }
      if (
        parsed.outcome !== "submitted" &&
        parsed.outcome !== "outcome_uncertain"
      ) {
        return [];
      }
      return [{ entry, parsed }];
    },
  );
  for (const { entry, parsed } of parsedLedgerEntries) {
    if (
      parsed.outcome === "outcome_uncertain" &&
      ((parsed.idempotencyKey &&
        settledIdempotencyKeys.has(parsed.idempotencyKey)) ||
        (!parsed.idempotencyKey &&
          parsed.preflightId &&
          settledPreflightIds.has(parsed.preflightId)))
    ) {
      continue;
    }
    const jobId = parseCanonicalJobId(entry.jobId);
    if (jobId === null) continue;
    if (parsed.outcome === "submitted" && sentJobIds.has(jobId)) continue;
    const job = readLedgerJob.get(jobId) as
      | {
          id: number;
          company: string;
          title: string;
          url: string;
          apply_url: string | null;
        }
      | undefined;
    if (!job) continue;
    const extraUrls = extractAuthoritativeLedgerUrls({
      outcomeJson: entry.value,
    });
    if (
      !matchesTargetUrl([
        job.url,
        job.apply_url,
        ...extraUrls,
        ...sightingUrlsFor(job.id),
      ])
    ) {
      continue;
    }
    const state: "submitted" | "uncertain" =
      parsed.outcome === "submitted" ? "submitted" : "uncertain";
    const dedup = `ledger:${job.id}:${state}:${parsed.idempotencyKey ?? parsed.preflightId ?? ""}`;
    if (seenKey.has(dedup)) continue;
    seenKey.add(dedup);
    if (state === "submitted") sentJobIds.add(job.id);
    const safeUrl = safePostingUrl(job.url);
    const safeApplyUrl = safeApplyPostingUrl(job.apply_url);
    const known = new Set(
      [safeUrl, safeApplyUrl]
        .filter((value): value is string => Boolean(value))
        .map(normalizeUrl),
    );
    const recordedUrls = mergeRecordedUrls(undefined, extraUrls, known);
    results.push({
      applicationId: null,
      jobId: job.id,
      company: job.company,
      title: job.title,
      state,
      ...(safeUrl ? { url: safeUrl } : {}),
      applyUrl: safeApplyUrl,
      ...(recordedUrls ? { recordedUrls } : {}),
      submittedAt: parsed.verifiedAt ?? parsed.attemptedAt ?? null,
      ...(parsed.summaries.length ? { evidence: parsed.summaries } : {}),
    });
  }

  const trackerRows = store
    .sql(
      `SELECT t.job_id, j.company, j.title, j.url, j.apply_url, t.applied_at
       FROM tracker t
       JOIN jobs j ON j.id = t.job_id
       WHERE t.status = 'applied'
       ORDER BY t.status_at DESC, t.job_id DESC`,
    )
    .all() as Array<{
    job_id: number;
    company: string;
    title: string;
    url: string;
    apply_url: string | null;
    applied_at: number | null;
  }>;

  for (const row of trackerRows) {
    if (sentJobIds.has(row.job_id)) continue;
    if (
      !matchesTargetUrl([
        row.url,
        row.apply_url,
        ...sightingUrlsFor(row.job_id),
      ])
    ) {
      continue;
    }
    sentJobIds.add(row.job_id);
    const safeUrl = safePostingUrl(row.url);
    const safeApplyUrl = safeApplyPostingUrl(row.apply_url);
    results.push({
      applicationId: null,
      jobId: row.job_id,
      company: row.company,
      title: row.title,
      state: "submitted",
      ...(safeUrl ? { url: safeUrl } : {}),
      applyUrl: safeApplyUrl,
      submittedAt: row.applied_at === null ? null : toIso(row.applied_at),
    });
  }

  return results;
}
