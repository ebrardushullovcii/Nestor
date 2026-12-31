import { sanitizeRecordedUrl } from "@nestor/core/run-trace";
import type { Statements } from "../shared/statements";
import { isApiEndpointPath, isSpecificApplyUrl, normalizeUrl } from "./urls";
import {
  extractAuthoritativeSendUrl,
  type RecordedApplicationUrlSource,
} from "./recorded-urls";
import {
  employerApplyTarget,
  isEmployerOrAtsListingUrl,
  recordApplyTarget,
} from "./apply-targets";

/** Parses the normalized target URL out of an `apply:<len>:<target>|<jobId>` key. */
function parseApplyKeyTarget(key: string): string | null {
  if (!key.startsWith("apply:")) return null;
  const sep = key.indexOf(":", 6);
  if (sep <= 6) return null;
  const expectedLength = Number(key.slice(6, sep));
  if (!Number.isInteger(expectedLength) || expectedLength <= 0) return null;
  const end = sep + 1 + expectedLength;
  if (key[end] !== "|") return null;
  return key.slice(sep + 1, end);
}

/**
 * Extracts runtime-observed application destination URLs (authoritative send
 * URL, review page URL, `execution.replay.lastUrl`, and `execution.blocker.url`)
 * while excluding non-final `stepReceipts`, API endpoints, and generic/login/
 * challenge URLs.
 */
export function extractObservedApplicationTargetUrls(
  source: RecordedApplicationUrlSource,
): string[] {
  const candidates: string[] = [];
  const authoritative = extractAuthoritativeSendUrl(source);
  if (authoritative) candidates.push(authoritative);
  if (source.reviewJson) {
    try {
      const review = JSON.parse(source.reviewJson) as {
        pageUrl?: string | null;
      };
      if (typeof review.pageUrl === "string" && review.pageUrl) {
        candidates.push(review.pageUrl);
      }
    } catch {
      // Ignore malformed legacy review JSON.
    }
  }
  if (source.executionJson) {
    try {
      const execution = JSON.parse(source.executionJson) as {
        replay?: { lastUrl?: string | null } | null;
        blocker?: { url?: string | null } | null;
      };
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
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of candidates) {
    const sanitized = sanitizeRecordedUrl(raw);
    if (
      !sanitized ||
      !isSpecificApplyUrl(sanitized) ||
      isApiEndpointPath(sanitized)
    ) {
      continue;
    }
    const norm = normalizeUrl(sanitized);
    if (seen.has(norm)) continue;
    seen.add(norm);
    result.push(sanitized);
  }
  return result;
}

/**
 * Normalizes a runtime-observed application URL into an indexable apply target
 * for `listingUrl`: accepts any off-board specific employer/ATS form URL, or a
 * distinct same-host employer/ATS form URL, while ignoring generic entry,
 * login, challenge, and API URLs.
 */
export function observedApplicationApplyTarget(
  listingUrl: string,
  company: string,
  observedUrl: string | null | undefined,
  hasAtsFact = false,
): string | null {
  if (!observedUrl) return null;
  const sanitized = sanitizeRecordedUrl(observedUrl);
  if (
    !sanitized ||
    !isSpecificApplyUrl(sanitized) ||
    isApiEndpointPath(sanitized)
  ) {
    return null;
  }
  const norm = normalizeUrl(sanitized);
  if (!norm || norm === normalizeUrl(listingUrl)) return null;
  if (employerApplyTarget(listingUrl, sanitized)) return norm;
  if (hasAtsFact || isEmployerOrAtsListingUrl(sanitized, company)) return norm;
  return null;
}

/**
 * Indexes observed specific apply target URLs in `job_keys` for `jobId`
 * without mutating `jobs.url` or `jobs.apply_url`.
 */
export function recordObservedUrlsForJob(
  sql: Statements,
  jobId: number,
  urls: readonly (string | null | undefined)[],
): string[] {
  if (!urls.length) return [];
  const job = sql(
    `SELECT j.url, j.company,
            CASE WHEN json_valid(d.facts_json) THEN json_extract(d.facts_json, '$.atsProvider') END AS ats_provider
     FROM jobs j
     LEFT JOIN job_details d ON d.job_id = j.id
     WHERE j.id = ?`,
  ).get(jobId) as
    | { url: string; company: string; ats_provider: string | null }
    | undefined;
  if (!job) return [];
  const hasAtsFact =
    typeof job.ats_provider === "string" && job.ats_provider.trim().length > 0;
  const recorded: string[] = [];
  const seen = new Set<string>();
  for (const raw of urls) {
    const target = observedApplicationApplyTarget(
      job.url,
      job.company,
      raw,
      hasAtsFact,
    );
    if (!target || seen.has(target)) continue;
    seen.add(target);
    recordApplyTarget(sql, target, jobId);
    recorded.push(target);
  }
  return recorded;
}

export function recordObservedApplicationTargets(
  sql: Statements,
  jobId: number,
  source: RecordedApplicationUrlSource,
): string[] {
  return recordObservedUrlsForJob(
    sql,
    jobId,
    extractObservedApplicationTargetUrls(source),
  );
}

/**
 * All normalized specific apply targets observed at runtime on any application
 * or Needs You task belonging to `jobId`.
 */
export function observedApplicationTargetsForJob(
  sql: Statements,
  jobId: number,
  listingUrl: string,
  company: string,
  hasAtsFact = false,
): string[] {
  const seen = new Set<string>();
  const targets: string[] = [];
  const add = (raw: string | null | undefined) => {
    const target = observedApplicationApplyTarget(
      listingUrl,
      company,
      raw,
      hasAtsFact,
    );
    if (!target || seen.has(target)) return;
    seen.add(target);
    targets.push(target);
  };
  const appRows = sql(
    `SELECT a.submission_outcome_json, d.execution_json, d.review_json
     FROM applications a
     LEFT JOIN application_details d ON d.application_id = a.id
     WHERE a.job_id = ?
     ORDER BY a.id`,
  ).all(jobId) as {
    submission_outcome_json: string | null;
    execution_json: string | null;
    review_json: string | null;
  }[];
  for (const row of appRows) {
    for (const url of extractObservedApplicationTargetUrls({
      executionJson: row.execution_json,
      reviewJson: row.review_json,
      outcomeJson: row.submission_outcome_json,
    })) {
      add(url);
    }
  }
  const taskRows = sql(
    `SELECT DISTINCT t.page_url, t.blocked_url
     FROM needs_you t
     JOIN application_needs_you n ON n.task_id = t.id
     JOIN applications a ON a.id = n.application_id
     WHERE a.job_id = ? AND (t.page_url IS NOT NULL OR t.blocked_url IS NOT NULL)`,
  ).all(jobId) as { page_url: string | null; blocked_url: string | null }[];
  for (const row of taskRows) {
    add(row.page_url);
    add(row.blocked_url);
  }
  return targets;
}

/**
 * Specific posting/form URLs already indexed in `job_keys` (`url:` or `apply:`)
 * for `jobId`, returned as `https://` URLs for exact identity comparison.
 */
export function indexedApplyTargetUrlsForJob(
  sql: Statements,
  jobId: number,
): string[] {
  const rows = sql(
    `SELECT key FROM job_keys
     WHERE job_id = ?
       AND ((key >= 'apply:' AND key < 'apply;') OR (key >= 'url:' AND key < 'url;'))`,
  ).all(jobId) as { key: string }[];
  const urls: string[] = [];
  for (const row of rows) {
    const target = row.key.startsWith("url:")
      ? row.key.slice("url:".length)
      : parseApplyKeyTarget(row.key);
    if (!target) continue;
    const candidate = `https://${target}`;
    if (isSpecificApplyUrl(candidate)) urls.push(candidate);
  }
  return urls;
}

/**
 * Reads all runtime-observed application and Needs You URLs across the store
 * for `mergeSamePostings` reconciliation.
 */
export function readAllObservedJobUrls(
  sql: Statements,
): Array<{ jobId: number; urls: string[] }> {
  const result: Array<{ jobId: number; urls: string[] }> = [];
  for (const row of sql(
    `SELECT a.job_id, a.submission_outcome_json AS outcome_json,
            d.execution_json, d.review_json
     FROM applications a
     LEFT JOIN application_details d ON d.application_id = a.id
     WHERE d.execution_json IS NOT NULL
        OR d.review_json IS NOT NULL
        OR a.submission_outcome_json IS NOT NULL
     ORDER BY a.id`,
  ).all() as {
    job_id: number;
    outcome_json: string | null;
    execution_json: string | null;
    review_json: string | null;
  }[]) {
    const urls = extractObservedApplicationTargetUrls({
      executionJson: row.execution_json,
      reviewJson: row.review_json,
      outcomeJson: row.outcome_json,
    });
    if (urls.length) result.push({ jobId: row.job_id, urls });
  }
  for (const row of sql(
    `SELECT DISTINCT a.job_id, t.page_url, t.blocked_url
     FROM needs_you t
     JOIN application_needs_you n ON n.task_id = t.id
     JOIN applications a ON a.id = n.application_id
     WHERE t.page_url IS NOT NULL OR t.blocked_url IS NOT NULL
     ORDER BY a.job_id`,
  ).all() as {
    job_id: number;
    page_url: string | null;
    blocked_url: string | null;
  }[]) {
    const urls = [row.page_url, row.blocked_url].filter((u): u is string =>
      Boolean(u),
    );
    if (urls.length) result.push({ jobId: row.job_id, urls });
  }
  return result;
}
