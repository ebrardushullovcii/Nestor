import {
  EmployerNeedsYouSummarySchema,
  normalizeEmployerKey as normalizeContractEmployerKey,
  type EmployerNeedsYouSummary,
  type NeedsYouTask,
} from "@nestor/contracts";
import {
  isSpecificApplyUrl,
  normalizeUrl,
  sameFormEmployer,
} from "./found-jobs";
import type { DatabaseSync } from "node:sqlite";

import type { JobStore } from "./job-store";
import type { Statements } from "./statements";
import { liveApplicationWaitsOnItem } from "./status";

const UNSTATED_EMPLOYER_LABELS = new Set([
  "company not stated",
  "company not stated on card",
]);

const LEGAL_ENTITY_SUFFIXES = new Set([
  "inc",
  "incorporated",
  "llc",
  "ltd",
  "limited",
  "corp",
  "corporation",
  "co",
  "company",
  "gmbh",
  "ag",
  "sa",
  "sas",
  "sarl",
  "srl",
  "bv",
  "nv",
  "plc",
  "pty",
  "ab",
  "oy",
  "as",
  "kk",
  "lp",
  "llp",
]);

/** Normalized employer key via canonical `@nestor/contracts` rules, or null when unstated/ambiguous. */
export function normalizeEmployerKey(company: string): string | null {
  const key = normalizeContractEmployerKey(company);
  if (!key || UNSTATED_EMPLOYER_LABELS.has(key)) return null;
  return key;
}

/**
 * Stricter employer identity key used for `Needs you` task sharing, saved-answer
 * isolation, and cross-host deduplication. Strips only legal-entity suffixes
 * (`Inc`, `Ltd`, `LLC`, `GmbH`, …) while preserving differentiating business
 * words (so `Acme Solutions` and `Acme Software` never collide).
 */
export function strictEmployerKey(company: string): string | null {
  if (!normalizeEmployerKey(company)) return null;
  const normalized = company
    .normalize("NFKC")
    .toLowerCase()
    .replace(
      /(?<![\p{L}\p{N}])[a-z](?:\s*\.\s*[a-z])+\.?(?![\p{L}\p{N}])/giu,
      (abbreviation) => {
        const compact = abbreviation.replace(/[.\s]/gu, "").toLowerCase();
        return LEGAL_ENTITY_SUFFIXES.has(compact) ? compact : abbreviation;
      },
    )
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
  if (!normalized) return null;
  const tokens = normalized.split(" ").filter(Boolean);
  while (tokens.length > 1 && LEGAL_ENTITY_SUFFIXES.has(tokens.at(-1)!)) {
    tokens.pop();
  }
  const key = tokens.join(" ");
  if (!key || UNSTATED_EMPLOYER_LABELS.has(key)) return null;
  return key;
}

function registrableDomain(hostname: string): string {
  const host = hostname.toLowerCase().replace(/^www\./u, "");
  const parts = host.split(".").filter(Boolean);
  if (parts.length <= 2) return host;
  const tail2 = parts.slice(-2).join(".");
  if (
    /^(?:co|com|org|net|gov|edu|ac)\.[a-z]{2}$/u.test(tail2) &&
    parts.length >= 3
  ) {
    return parts.slice(-3).join(".");
  }
  return tail2;
}

export interface EmployerUrlCorroboration {
  firstPartyDomains: Set<string>;
  tenantSlugs: Set<string>;
}

/**
 * Source-generic URL corroboration for an employer identity: detects whether
 * the application's job/apply URLs name the employer in a host label
 * (first-party domain or subdomain) or in the first path segment (multi-tenant
 * ATS path such as `/canonical/...` or `/openai/...`).
 */
export function employerUrlCorroboration(
  urls: readonly (string | null | undefined)[],
  strictKey: string,
): EmployerUrlCorroboration {
  const firstPartyDomains = new Set<string>();
  const tenantSlugs = new Set<string>();
  const compact = strictKey.replace(/[^\p{L}\p{N}]/gu, "");
  const firstWord = strictKey.split(" ")[0] ?? "";
  if (compact.length < 3) return { firstPartyDomains, tenantSlugs };

  const matchesToken = (value: string): boolean =>
    value.length >= 3 &&
    (value.includes(compact) ||
      (firstWord.length >= 4 && value.includes(firstWord)));

  for (const raw of urls) {
    if (!raw) continue;
    let parsed: URL;
    try {
      parsed = new URL(raw.trim());
    } catch {
      continue;
    }
    const hostLabels = parsed.hostname
      .toLowerCase()
      .replace(/^www\./u, "")
      .split(".")
      .map((label) => label.replace(/[^\p{L}\p{N}]/gu, ""));
    const rawFirstSegment = parsed.pathname.split("/").find(Boolean) ?? "";
    const firstSegment = rawFirstSegment
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]/gu, "");

    if (hostLabels.some(matchesToken)) {
      firstPartyDomains.add(registrableDomain(parsed.hostname));
    }
    if (firstSegment.length >= 3 && matchesToken(firstSegment)) {
      tenantSlugs.add(firstSegment);
    }
  }
  return { firstPartyDomains, tenantSlugs };
}

function setsOverlap(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  for (const value of a) {
    if (b.has(value)) return true;
  }
  return false;
}

function tenantSlugsCompatible(
  a: ReadonlySet<string>,
  b: ReadonlySet<string>,
): boolean {
  if (a.size === 0 || b.size === 0) return true;
  for (const left of a) {
    for (const right of b) {
      if (left === right || left.startsWith(right) || right.startsWith(left)) {
        return true;
      }
    }
  }
  return false;
}

/**
 * The specific posting or observed form destinations (normalized) both URL
 * sets reached, excluding generic portals, login pages, and challenge
 * interstitials. A shared form is evidence; whose form it is depends on
 * `samePostingForEmployers`.
 */
export function sharedSpecificPostingTargets(
  left: readonly (string | null | undefined)[],
  right: readonly (string | null | undefined)[],
): string[] {
  const leftNorms = new Set<string>();
  for (const raw of left) {
    const trimmed = raw?.trim();
    if (!trimmed || !isSpecificApplyUrl(trimmed)) continue;
    leftNorms.add(normalizeUrl(trimmed));
  }
  const shared = new Set<string>();
  if (!leftNorms.size) return [];
  for (const raw of right) {
    const trimmed = raw?.trim();
    if (!trimmed || !isSpecificApplyUrl(trimmed)) continue;
    const norm = normalizeUrl(trimmed);
    if (leftNorms.has(norm)) shared.add(norm);
  }
  return [...shared];
}

/**
 * Two applications are on one employer's posting through the exact form they
 * share: a unique posting target, or a shared form whose employer names are
 * compatible on both sides (`sameFormEmployer`). An agency or regional intake
 * that both reached never makes Employer A's answers Employer B's.
 */
export function samePostingForEmployers(
  left: {
    urls: readonly (string | null | undefined)[];
    strictKeys: Iterable<string | null>;
  },
  right: {
    urls: readonly (string | null | undefined)[];
    strictKeys: Iterable<string | null>;
  },
): boolean {
  const shared = sharedSpecificPostingTargets(left.urls, right.urls);
  if (!shared.length) return false;
  const leftKeys = [...left.strictKeys];
  const rightKeys = [...right.strictKeys];
  const pairs = leftKeys.flatMap((a) => rightKeys.map((b) => [a, b] as const));
  return shared.some(
    (target) =>
      // An unknown side gives an empty or null pair: only a unique
      // posting target can still identify the form.
      (pairs.length === 0 && sameFormEmployer(target, null, null)) ||
      (pairs.length > 0 &&
        pairs.every(([a, b]) => sameFormEmployer(target, a, b))),
  );
}

/**
 * Checks whether a site-scoped `Needs you` question from an application can
 * safely share or reuse a task/answer owned by `target`.
 * - Same origin: rejects any conflicting strict employer key (or conflicting
 *   tenant slug on a shared ATS host).
 * - Cross origin: requires identical strict employer key PLUS URL corroboration
 *   on both sides (preventing unrelated first-party origins that share a generic
 *   or namesake company label from leaking answers across sites).
 */
export function employerIdentitiesCompatible(input: {
  /** From `samePostingForEmployers`: both reached one employer's posting
   * through the exact form they share. Earlier destinations count for exact
   * matches only. A previous host can be a board, a shared application
   * service, or an outdated address, and a form without a posting ID can
   * serve many employers. Only the current listing and apply URLs
   * corroborate a company's name. */
  samePostingUrl: boolean;
  appStrictKey: string | null;
  appUrls: readonly (string | null | undefined)[];
  appSiteOrigin: string;
  targetStrictKeys: ReadonlySet<string>;
  targetUrls: readonly (string | null | undefined)[];
  targetSiteOrigin: string;
  requireSameEmployer?: boolean;
}): boolean {
  const {
    appStrictKey,
    appUrls,
    appSiteOrigin,
    targetStrictKeys,
    targetUrls,
    targetSiteOrigin,
    requireSameEmployer = false,
  } = input;
  // Global candidate-wide questions (empty siteOrigin) are intentionally shared.
  if (!appSiteOrigin || !targetSiteOrigin) {
    return appSiteOrigin === targetSiteOrigin;
  }
  // Two applications on the same employer's posting through one exact form
  // (even when boards spell the employer differently, e.g. "Helios" vs
  // "Helios Operations Limited") are filling out the same form.
  if (input.samePostingUrl) {
    return true;
  }

  if (appSiteOrigin === targetSiteOrigin) {
    if (targetStrictKeys.size === 0) return !requireSameEmployer;
    if (!appStrictKey) return false;
    const appCorr = employerUrlCorroboration(appUrls, appStrictKey);
    if (targetStrictKeys.size === 1 && targetStrictKeys.has(appStrictKey)) {
      const targetCorr = employerUrlCorroboration(targetUrls, appStrictKey);
      return tenantSlugsCompatible(appCorr.tenantSlugs, targetCorr.tenantSlugs);
    }
    if (requireSameEmployer) return false;
    // Distinct employers sharing a single origin: if either side's URLs identify
    // a per-employer tenant/domain (multi-tenant ATS such as `/acme/...` vs
    // `/northwind/...`), keep them strictly isolated; a shared job-board form
    // with no per-employer tenant path (e.g. `jobs.example.test/0` & `/1`)
    // keeps board-wide question sharing intact.
    const appHasEmployerUrl =
      appCorr.tenantSlugs.size > 0 || appCorr.firstPartyDomains.size > 0;
    const targetHasEmployerUrl = [...targetStrictKeys].some((key) => {
      const corr = employerUrlCorroboration(targetUrls, key);
      return corr.tenantSlugs.size > 0 || corr.firstPartyDomains.size > 0;
    });
    return !appHasEmployerUrl && !targetHasEmployerUrl;
  }

  // Cross-origin sharing requires one verified strict employer key + URL corroboration.
  if (
    !appStrictKey ||
    targetStrictKeys.size !== 1 ||
    !targetStrictKeys.has(appStrictKey)
  ) {
    return false;
  }
  const appCorr = employerUrlCorroboration(appUrls, appStrictKey);
  const targetCorr = employerUrlCorroboration(targetUrls, appStrictKey);
  const appCorroborated =
    appCorr.firstPartyDomains.size > 0 || appCorr.tenantSlugs.size > 0;
  const targetCorroborated =
    targetCorr.firstPartyDomains.size > 0 || targetCorr.tenantSlugs.size > 0;
  if (!appCorroborated || !targetCorroborated) return false;

  if (appCorr.tenantSlugs.size > 0 || targetCorr.tenantSlugs.size > 0) {
    return tenantSlugsCompatible(appCorr.tenantSlugs, targetCorr.tenantSlugs);
  }
  // Both sides only matched as first-party domains (e.g. careers.acme.com vs
  // jobs.acme.com vs acme-labs.com vs acme-corp.io): require same registrable domain.
  return setsOverlap(appCorr.firstPartyDomains, targetCorr.firstPartyDomains);
}

export interface OpenEmployerNeedsYouRow {
  taskId: number;
  kind: NeedsYouTask["kind"];
  prompt: string;
  siteOrigin: string | null;
  openedAt: string;
  parked: boolean;
  applicationId: number;
  jobId: number;
  company: string;
  employerKey: string;
}

const MAX_SAMPLE_PROMPTS = 5;
const MAX_TASK_IDS = 50;
const MAX_SAMPLE_PROMPT_CHARS = 180;

function compactPrompt(prompt: string): string {
  const clean = prompt.replace(/\s+/gu, " ").trim();
  if (clean.length <= MAX_SAMPLE_PROMPT_CHARS) return clean;
  return `${clean.slice(0, MAX_SAMPLE_PROMPT_CHARS - 1).trimEnd()}…`;
}

const EMPLOYER_ROW_COLUMNS = `t.id AS task_id,
  t.kind,
  COALESCE(json_extract(n.question_context_json, '$.prompt'), t.prompt) AS prompt,
  COALESCE(json_extract(n.question_context_json, '$.siteOrigin'), t.site_origin) AS site_origin,
  t.opened_at,
  t.parked_at,
  a.id AS application_id,
  a.job_id,
  j.company`;

type EmployerRowRecord = {
  task_id: number;
  kind: NeedsYouTask["kind"];
  prompt: string;
  site_origin: string | null;
  opened_at: number;
  parked_at: number | null;
  application_id: number;
  job_id: number;
  company: string;
};

function toEmployerRows(rows: EmployerRowRecord[]): OpenEmployerNeedsYouRow[] {
  const result: OpenEmployerNeedsYouRow[] = [];
  for (const row of rows) {
    const employerKey = normalizeEmployerKey(row.company);
    if (!employerKey) continue;
    result.push({
      taskId: row.task_id,
      kind: row.kind,
      prompt: row.prompt,
      siteOrigin: row.site_origin,
      openedAt: new Date(row.opened_at).toISOString(),
      parked: row.parked_at !== null,
      applicationId: row.application_id,
      jobId: row.job_id,
      company: row.company.trim(),
      employerKey,
    });
  }
  return result;
}

/**
 * The open Needs you items a live application waits on, with its employer:
 * what Needs you lists and searches by employer. Items the person parked are
 * left out unless asked for. "Waits on" and "live" are the status rule's
 * (status.ts), the same as every other Needs you list.
 */
export function readOpenEmployerNeedsYouRows(
  store: Pick<JobStore, "sql">,
  options: { includeParked?: boolean } = {},
): OpenEmployerNeedsYouRow[] {
  return toEmployerRows(
    store
      .sql(
        `SELECT DISTINCT ${EMPLOYER_ROW_COLUMNS}
       FROM needs_you t
       JOIN application_needs_you n ON n.task_id = t.id
       JOIN applications a ON a.id = n.application_id
       JOIN jobs j ON j.id = a.job_id
       WHERE (+? = 1 OR t.parked_at IS NULL)
         AND ${liveApplicationWaitsOnItem("t")}
       ORDER BY t.id, a.id`,
      )
      .all(options.includeParked ? 1 : 0) as EmployerRowRecord[],
  );
}

/**
 * The open items that make bulk Apply skip an employer ("skip employers
 * that need you"), and that Shortlisted and Home subtract from what Apply
 * would take.
 *
 * This decides what Apply queues, so it is Apply's own test and is kept
 * exactly as it was. It is not the status rule and must not follow it: where
 * the two differ (an application on a listing since hidden as closed still
 * holds its employer back here), a screen may show less than this counts.
 * Changing what Apply picks up is its own decision, never a side effect of
 * what screens say.
 */
export function readEmployerRowsHoldingApply(
  store: Pick<JobStore, "sql">,
): OpenEmployerNeedsYouRow[] {
  return toEmployerRows(
    store
      .sql(
        `SELECT DISTINCT ${EMPLOYER_ROW_COLUMNS}
       FROM needs_you t
       JOIN application_needs_you n ON n.task_id = t.id
       JOIN applications a ON a.id = n.application_id AND a.attempt = n.attempt
       JOIN jobs j ON j.id = a.job_id
       LEFT JOIN tracker tr ON tr.job_id = a.job_id
       WHERE t.resolved_at IS NULL AND tr.archived_at IS NULL
         AND t.parked_at IS NULL
         AND a.posting_closed = 0
         AND (a.disposition IS NULL OR a.disposition = 'blocked')
         AND a.submitted_at IS NULL
         AND (
           a.state IN ('needs_you', 'failed')
           OR (t.kind <> 'question' AND a.state IN ('queued', 'running'))
         )
       ORDER BY t.id, a.id`,
      )
      .all() as EmployerRowRecord[],
  );
}

/**
 * Groups open employer `Needs you` rows into per-employer summaries sorted by
 * highest unresolved task fan-out first.
 */
export function summarizeEmployerNeedsYouRows(
  rows: readonly OpenEmployerNeedsYouRow[],
  options: { excludeJobId?: number } = {},
): EmployerNeedsYouSummary[] {
  type Bucket = {
    companyCounts: Map<string, number>;
    taskIds: Set<number>;
    questionIds: Set<number>;
    accessIds: Set<number>;
    waitingApplicationIds: Set<number>;
    samplePrompts: string[];
    seenPromptKeys: Set<string>;
  };

  const buckets = new Map<string, Bucket>();
  for (const row of rows) {
    if (
      options.excludeJobId !== undefined &&
      row.jobId === options.excludeJobId
    )
      continue;
    let bucket = buckets.get(row.employerKey);
    if (!bucket) {
      bucket = {
        companyCounts: new Map(),
        taskIds: new Set(),
        questionIds: new Set(),
        accessIds: new Set(),
        waitingApplicationIds: new Set(),
        samplePrompts: [],
        seenPromptKeys: new Set(),
      };
      buckets.set(row.employerKey, bucket);
    }
    if (row.company) {
      bucket.companyCounts.set(
        row.company,
        (bucket.companyCounts.get(row.company) ?? 0) + 1,
      );
    }
    bucket.taskIds.add(row.taskId);
    if (row.kind === "question") bucket.questionIds.add(row.taskId);
    else bucket.accessIds.add(row.taskId);
    bucket.waitingApplicationIds.add(row.applicationId);

    const promptText = compactPrompt(row.prompt);
    const promptKey = promptText.toLowerCase();
    if (
      promptText &&
      !bucket.seenPromptKeys.has(promptKey) &&
      bucket.samplePrompts.length < MAX_SAMPLE_PROMPTS
    ) {
      bucket.seenPromptKeys.add(promptKey);
      bucket.samplePrompts.push(promptText);
    }
  }

  const summaries: EmployerNeedsYouSummary[] = [];
  for (const [employerKey, bucket] of buckets) {
    if (bucket.taskIds.size === 0 || bucket.waitingApplicationIds.size === 0)
      continue;
    // Prefer the most frequent display spelling, then shortest clean name.
    const company =
      [...bucket.companyCounts.entries()].sort((a, b) => {
        if (b[1] !== a[1]) return b[1] - a[1];
        if (a[0].length !== b[0].length) return a[0].length - b[0].length;
        return a[0].localeCompare(b[0]);
      })[0]?.[0] ?? employerKey;

    summaries.push(
      EmployerNeedsYouSummarySchema.parse({
        company,
        employerKey,
        openTaskCount: bucket.taskIds.size,
        questionCount: bucket.questionIds.size,
        accessCount: bucket.accessIds.size,
        waitingApplicationCount: bucket.waitingApplicationIds.size,
        samplePrompts: bucket.samplePrompts,
        taskIds: [...bucket.taskIds]
          .sort((a, b) => a - b)
          .slice(0, MAX_TASK_IDS),
      }),
    );
  }

  return summaries.sort((a, b) => {
    if (b.openTaskCount !== a.openTaskCount)
      return b.openTaskCount - a.openTaskCount;
    if (b.waitingApplicationCount !== a.waitingApplicationCount)
      return b.waitingApplicationCount - a.waitingApplicationCount;
    return a.company.localeCompare(b.company);
  });
}

export function buildEmployerNeedsYouMap(
  rows: readonly OpenEmployerNeedsYouRow[],
): Map<string, EmployerNeedsYouSummary> {
  return new Map(
    summarizeEmployerNeedsYouRows(rows).map((summary) => [
      summary.employerKey,
      summary,
    ]),
  );
}

/**
 * Returns the unresolved sibling `Needs you` summary for a job's employer,
 * excluding items that only belong to `jobId` itself.
 */
export function buildEmployerNeedsYouSummaryForJob(
  rows: readonly OpenEmployerNeedsYouRow[],
  jobId: number,
  company: string,
): EmployerNeedsYouSummary | null {
  const employerKey = normalizeEmployerKey(company);
  if (!employerKey) return null;
  const relevant = rows.filter(
    (row) => row.employerKey === employerKey && row.jobId !== jobId,
  );
  if (relevant.length === 0) return null;
  return summarizeEmployerNeedsYouRows(relevant)[0] ?? null;
}

/**
 * Whether an open item at this job's employer holds bulk Apply back: the
 * test `buildEmployerNeedsYouSummaryForJob` makes, without its summary.
 */
export function employerHoldsApply(
  rows: readonly OpenEmployerNeedsYouRow[],
  jobId: number,
  company: string,
): boolean {
  if (rows.length === 0) return false;
  const employerKey = normalizeEmployerKey(company);
  return (
    Boolean(employerKey) &&
    rows.some((row) => row.employerKey === employerKey && row.jobId !== jobId)
  );
}

/**
 * `_employer_holds_apply(job id, company, version)`: Apply's own employer
 * test, for a query that lists or counts what a press on "Apply to all"
 * takes (`APPLY_TAKES_NOW` in shortlist-status.ts). The rows that hold an
 * employer back are read once for each `version` the query hands over, so
 * a list of many jobs reads them once.
 */
export function registerEmployerHold(db: DatabaseSync, sql: Statements) {
  let held: { version: unknown; rows: OpenEmployerNeedsYouRow[] } | null = null;
  db.function(
    "_employer_holds_apply",
    { deterministic: false },
    (jobId, company, version) => {
      if (!held || held.version !== version)
        held = { version, rows: readEmployerRowsHoldingApply({ sql }) };
      return typeof company === "string" &&
        employerHoldsApply(held.rows, Number(jobId), company)
        ? 1
        : 0;
    },
  );
}

export function formatEmployerNeedsYouSkipDetail(
  summary: EmployerNeedsYouSummary,
): string {
  const itemWord = summary.openTaskCount === 1 ? "item" : "items";
  const appWord =
    summary.waitingApplicationCount === 1 ? "application" : "applications";
  const pronoun = summary.openTaskCount === 1 ? "it" : "them";
  return `${summary.company} already has ${summary.openTaskCount} unresolved Needs you ${itemWord} blocking ${summary.waitingApplicationCount} sibling ${appWord}. Resolve ${pronoun} in Needs you before queueing more roles for ${summary.company}.`;
}

/**
 * Open task IDs linked to applications for a normalized employer (or exact
 * trimmed company name fallback).
 */
export function openNeedsYouTaskIdsForEmployer(
  store: Pick<JobStore, "sql">,
  employer: string,
): number[] {
  const trimmed = employer.trim();
  if (!trimmed) return [];
  const targetKey = normalizeEmployerKey(trimmed);
  const rows = readOpenEmployerNeedsYouRows(store, { includeParked: true });
  const ids = new Set<number>();
  for (const row of rows) {
    if (
      (targetKey && row.employerKey === targetKey) ||
      row.company.toLowerCase() === trimmed.toLowerCase()
    ) {
      ids.add(row.taskId);
    }
  }
  return [...ids].sort((a, b) => a - b);
}

/**
 * Open task IDs whose waiting employer name (combined with prompt text) matches
 * every word token in `text`, enabling company-name search in Needs you even
 * when the employer name does not appear inside `needs_you.prompt`.
 */
export function openNeedsYouTaskIdsForCompanyText(
  store: Pick<JobStore, "sql">,
  text: string,
): number[] {
  const tokens = (text.match(/[\p{L}\p{N}]+/gu) ?? []).map((t) =>
    t.toLowerCase(),
  );
  if (tokens.length === 0) return [];
  const rows = readOpenEmployerNeedsYouRows(store, { includeParked: true });
  const ids = new Set<number>();
  for (const row of rows) {
    const haystack =
      `${row.company} ${row.employerKey} ${row.prompt}`.toLowerCase();
    if (tokens.every((token) => haystack.includes(token))) {
      ids.add(row.taskId);
    }
  }
  return [...ids].sort((a, b) => a - b);
}
