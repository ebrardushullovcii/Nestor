import {
  applicationJournalSlot,
  withApplicationSnapshot,
  type JournaledValue,
} from "./application-detail-journal";

import { sanitizeRecordedUrl } from "@nestor/core/run-trace";

import {
  effectiveLedgerOutcomes,
  parseCanonicalJobId,
  sentPostingRevision,
  type EffectiveLedgerOutcome,
} from "./sent-postings";
import type { Statements } from "../shared/statements";
import type { JobStore } from "../shared/store";
import { toIso } from "../shared/to-iso";
import {
  isApiEndpointPath,
  isSpecificApplyUrl,
  normalizeUrl,
} from "../postings/urls";

interface RawParsedOutcome {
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

function parseRawFitOutcomeJson(raw: string | null): RawParsedOutcome | null {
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

function compactOutcomeSummaries(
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
function extractAuthoritativeLedgerUrls(source: {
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

interface IndexedAppEntry {
  order: number;
  applicationId: number;
  jobId: number;
  company: string;
  title: string;
  state: "submitted" | "uncertain";
  url: string | undefined;
  applyUrl: string | null;
  recordedUrls: readonly string[] | undefined;
  submittedAt: string | null;
  rawEvidenceSummaries: readonly string[];
  rawBrowserActionDetail: string | null;
}

interface IndexedLedgerEntry {
  order: number;
  jobId: number;
  company: string;
  title: string;
  state: "submitted" | "uncertain";
  idempotencyKey: string | null;
  preflightId: string | null;
  url: string | undefined;
  applyUrl: string | null;
  recordedUrls: readonly string[] | undefined;
  submittedAt: string | null;
  rawEvidenceSummaries: readonly string[];
  rawBrowserActionDetail: string | null;
}

interface IndexedTrackerEntry {
  order: number;
  jobId: number;
  company: string;
  title: string;
  url: string | undefined;
  applyUrl: string | null;
  submittedAt: string | null;
}

interface SameUrlSendLedgerIndex {
  revision: string;
  appEntriesByUrl: Map<string, IndexedAppEntry[]>;
  ledgerEntriesByUrl: Map<string, IndexedLedgerEntry[]>;
  trackerEntriesByUrl: Map<string, IndexedTrackerEntry[]>;
  settledIdempotencyCounts: Map<string, number>;
  settledPreflightCounts: Map<string, number>;
  appRowSettledById: Map<number, { kind: "idem" | "pf"; key: string }>;
}

const sameUrlSendLedgerCaches = new WeakMap<
  Statements,
  SameUrlSendLedgerIndex
>();
const sameUrlLedgerEpochs = new WeakMap<Statements, number>();
let nextSameUrlLedgerEpoch = 1;

/**
 * What one application's own records say about its send: its parsed outcome
 * and the authoritative URLs in its outcome, execution and review JSON. Kept
 * per application under its journal stamp, so rebuilding the index reads and
 * parses those large columns only for applications that changed.
 */
interface ApplicationSendEvidence extends JournaledValue {
  parsedOutcome: RawParsedOutcome | null;
  extractedUrls: readonly string[];
}

/** A ledger row never changes, so what it parses to is kept with the row. */
const ledgerOutcomeEvidence = new WeakMap<
  EffectiveLedgerOutcome,
  { parsed: RawParsedOutcome | null; extraUrls: readonly string[] }
>();

/**
 * Each address's match key (null when it names no one posting) and its
 * recorded form. Both depend on the text alone, and the same addresses come
 * back on every rebuild.
 */
interface UrlFacts {
  key: string | null;
  safe: string | null;
}
const URL_FACTS_LIMIT = 50_000;
const urlFactCaches = new WeakMap<Statements, Map<string, UrlFacts>>();

function urlFactsFor(sql: Statements): (raw: string) => UrlFacts {
  let facts = urlFactCaches.get(sql);
  if (!facts) {
    facts = new Map();
    urlFactCaches.set(sql, facts);
  }
  const known = facts;
  return (raw) => {
    let entry = known.get(raw);
    if (!entry) {
      const trimmed = raw.trim();
      entry = {
        key:
          trimmed && isSpecificApplyUrl(trimmed) ? normalizeUrl(trimmed) : null,
        safe: sanitizeRecordedUrl(raw),
      };
      if (known.size >= URL_FACTS_LIMIT) known.clear();
      known.set(raw, entry);
    }
    return entry;
  };
}

export function releaseSameUrlSendLedgerCache(sql: Statements): void {
  sameUrlSendLedgerCaches.delete(sql);
  urlFactCaches.delete(sql);
}

function sameUrlSendLedgerRevision(store: JobStore): string | undefined {
  const { sql, db } = store;
  const sentVersion = sentPostingRevision(sql);
  if (sentVersion === undefined) return undefined;
  if (
    !sql(
      "SELECT 1 FROM sqlite_temp_master WHERE type='trigger' AND name='same_url_ledger_job_sightings_update'",
    ).get()
  ) {
    const inLedger = (col: string) =>
      `(EXISTS(SELECT 1 FROM main.applications a WHERE a.job_id = ${col}) OR EXISTS(SELECT 1 FROM main.tracker t WHERE t.job_id = ${col} AND t.status = 'applied') OR EXISTS(SELECT 1 FROM main.send_outcomes o WHERE o.job_id = CAST(${col} AS TEXT)))`;
    db.exec(`
      CREATE TEMP TABLE IF NOT EXISTS same_url_ledger_revision (revision INTEGER NOT NULL);
      DELETE FROM temp.same_url_ledger_revision;
      INSERT INTO temp.same_url_ledger_revision VALUES (total_changes() + 1);

      DROP TRIGGER IF EXISTS temp.same_url_ledger_applications_updated_at;
      CREATE TEMP TRIGGER same_url_ledger_applications_updated_at
        AFTER UPDATE OF updated_at ON main.applications
        WHEN OLD.updated_at IS NOT NEW.updated_at
          AND (
            OLD.state IN ('submitted', 'uncertain')
            OR NEW.state IN ('submitted', 'uncertain')
            OR OLD.submitted_at IS NOT NULL
            OR NEW.submitted_at IS NOT NULL
            OR OLD.submission_outcome_json IS NOT NULL
            OR NEW.submission_outcome_json IS NOT NULL
          )
        BEGIN UPDATE same_url_ledger_revision SET revision = total_changes() + 1; END;

      DROP TRIGGER IF EXISTS temp.same_url_ledger_tracker_insert;
      DROP TRIGGER IF EXISTS temp.same_url_ledger_tracker_delete;
      DROP TRIGGER IF EXISTS temp.same_url_ledger_tracker_update;
      CREATE TEMP TRIGGER same_url_ledger_tracker_insert AFTER INSERT ON main.tracker
        WHEN NEW.status = 'applied'
        BEGIN UPDATE same_url_ledger_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER same_url_ledger_tracker_delete AFTER DELETE ON main.tracker
        WHEN OLD.status = 'applied'
        BEGIN UPDATE same_url_ledger_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER same_url_ledger_tracker_update
        AFTER UPDATE OF job_id, status, status_at, applied_at, rowid, _rowid_, oid ON main.tracker
        WHEN OLD.status = 'applied' OR NEW.status = 'applied'
        BEGIN UPDATE same_url_ledger_revision SET revision = total_changes() + 1; END;

      DROP TRIGGER IF EXISTS temp.same_url_ledger_jobs_insert;
      DROP TRIGGER IF EXISTS temp.same_url_ledger_jobs_delete;
      DROP TRIGGER IF EXISTS temp.same_url_ledger_jobs_update;
      CREATE TEMP TRIGGER same_url_ledger_jobs_insert AFTER INSERT ON main.jobs
        WHEN ${inLedger("NEW.id")}
        BEGIN UPDATE same_url_ledger_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER same_url_ledger_jobs_delete BEFORE DELETE ON main.jobs
        WHEN ${inLedger("OLD.id")}
        BEGIN UPDATE same_url_ledger_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER same_url_ledger_jobs_update
        AFTER UPDATE OF id, company, title, url, apply_url, rowid, _rowid_, oid ON main.jobs
        WHEN (OLD.id IS NOT NEW.id OR OLD.company IS NOT NEW.company OR OLD.title IS NOT NEW.title
          OR OLD.url IS NOT NEW.url OR OLD.apply_url IS NOT NEW.apply_url)
          AND (${inLedger("OLD.id")} OR ${inLedger("NEW.id")})
        BEGIN UPDATE same_url_ledger_revision SET revision = total_changes() + 1; END;

      DROP TRIGGER IF EXISTS temp.same_url_ledger_job_sightings_insert;
      DROP TRIGGER IF EXISTS temp.same_url_ledger_job_sightings_delete;
      DROP TRIGGER IF EXISTS temp.same_url_ledger_job_sightings_update;
      CREATE TEMP TRIGGER same_url_ledger_job_sightings_insert AFTER INSERT ON main.job_sightings
        WHEN ${inLedger("NEW.job_id")}
        BEGIN UPDATE same_url_ledger_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER same_url_ledger_job_sightings_delete AFTER DELETE ON main.job_sightings
        WHEN ${inLedger("OLD.job_id")}
        BEGIN UPDATE same_url_ledger_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER same_url_ledger_job_sightings_update
        AFTER UPDATE OF job_id, url, apply_url ON main.job_sightings
        WHEN (OLD.job_id IS NOT NEW.job_id OR OLD.url IS NOT NEW.url OR OLD.apply_url IS NOT NEW.apply_url)
          AND (${inLedger("OLD.job_id")} OR ${inLedger("NEW.job_id")})
        BEGIN UPDATE same_url_ledger_revision SET revision = total_changes() + 1; END;
    `);
    sameUrlLedgerEpochs.set(sql, nextSameUrlLedgerEpoch++);
  }
  const row = sql(
    "SELECT revision FROM temp.same_url_ledger_revision",
  ).get() as { revision: number } | undefined;
  if (!row) return undefined;
  const epoch = sameUrlLedgerEpochs.get(sql) ?? 0;
  return `${epoch}:${row.revision}:${sentVersion}`;
}

function specificNormalizedUrls(
  urlFacts: (raw: string) => UrlFacts,
  candidates: readonly (string | null | undefined)[],
): string[] {
  const keys = new Set<string>();
  for (const candidate of candidates) {
    if (!candidate) continue;
    const { key } = urlFacts(candidate);
    if (key !== null) keys.add(key);
  }
  return [...keys];
}

function addToUrlIndex<T>(
  index: Map<string, T[]>,
  keys: readonly string[],
  entry: T,
): void {
  for (const key of keys) {
    const list = index.get(key);
    if (list) list.push(entry);
    else index.set(key, [entry]);
  }
}

function collectOrderedMatches<T extends { order: number }>(
  index: ReadonlyMap<string, readonly T[]>,
  targetKeys: ReadonlySet<string>,
): T[] {
  if (targetKeys.size === 1) {
    const [onlyKey] = targetKeys;
    const hit = onlyKey ? index.get(onlyKey) : undefined;
    return hit ? [...hit] : [];
  }
  const seen = new Set<T>();
  const matches: T[] = [];
  for (const key of targetKeys) {
    const hit = index.get(key);
    if (!hit) continue;
    for (const entry of hit) {
      if (seen.has(entry)) continue;
      seen.add(entry);
      matches.push(entry);
    }
  }
  if (matches.length > 1) {
    matches.sort((a, b) => a.order - b.order);
  }
  return matches;
}

function incrementCount(map: Map<string, number>, key: string): void {
  map.set(key, (map.get(key) ?? 0) + 1);
}

function buildSameUrlSendLedgerIndex(
  store: JobStore,
  revision: string,
): SameUrlSendLedgerIndex {
  const urlFacts = urlFactsFor(store.sql);
  const safePostingUrl = (url: string): string | undefined =>
    urlFacts(url).safe ?? undefined;
  const safeApplyPostingUrl = (url: string | null): string | null =>
    url ? urlFacts(url).safe : null;

  const appEntriesByUrl = new Map<string, IndexedAppEntry[]>();
  const ledgerEntriesByUrl = new Map<string, IndexedLedgerEntry[]>();
  const trackerEntriesByUrl = new Map<string, IndexedTrackerEntry[]>();
  const settledIdempotencyCounts = new Map<string, number>();
  const settledPreflightCounts = new Map<string, number>();
  const appRowSettledById = new Map<
    number,
    { kind: "idem" | "pf"; key: string }
  >();

  // Before the read below, which joins the journal this installs.
  const evidence = applicationJournalSlot<ApplicationSendEvidence>(
    store,
    "send-ledger-evidence",
  );
  const appRows = store
    .sql(
      `SELECT a.id, a.job_id, j.company, j.title, j.url, j.apply_url,
              a.state, a.submitted_at,
              COALESCE(h.revision, 0) AS journal_revision
       FROM applications a
       JOIN jobs j ON j.id = a.job_id
       LEFT JOIN temp.history_journals h ON h.id = a.id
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
    journal_revision: number;
  }>;

  const changed = new Map<number, number>();
  for (const row of appRows)
    if (evidence.get(row.id)?.revision !== row.journal_revision)
      changed.set(row.id, row.journal_revision);
  if (changed.size > 0) {
    const records = store
      .sql(
        `SELECT a.id, a.submission_outcome_json, d.execution_json, d.review_json
         FROM applications a
         LEFT JOIN application_details d ON d.application_id = a.id
         WHERE a.id IN (SELECT value FROM json_each(?))`,
      )
      .all(JSON.stringify([...changed.keys()])) as Array<{
      id: number;
      submission_outcome_json: string | null;
      execution_json: string | null;
      review_json: string | null;
    }>;
    for (const record of records) {
      const parsedOutcome = parseRawFitOutcomeJson(
        record.submission_outcome_json,
      );
      evidence.set(record.id, {
        revision: changed.get(record.id)!,
        parsedOutcome,
        extractedUrls: extractAuthoritativeLedgerUrls({
          executionJson: record.execution_json,
          reviewJson: record.review_json,
          outcomeDestinationUrls: parsedOutcome?.destinationUrls ?? [],
        }),
      });
    }
  }

  const preparedApps: Array<{
    row: (typeof appRows)[number];
    parsedOutcome: RawParsedOutcome | null;
    extractedUrls: readonly string[];
    state: "submitted" | "uncertain";
  }> = [];
  const relevantJobIds = new Set<number>();

  for (const row of appRows) {
    const entry = evidence.get(row.id);
    if (entry?.revision !== row.journal_revision) continue;
    const { parsedOutcome, extractedUrls } = entry;
    if (parsedOutcome && parsedOutcome.outcome !== "outcome_uncertain") {
      if (parsedOutcome.idempotencyKey) {
        incrementCount(settledIdempotencyCounts, parsedOutcome.idempotencyKey);
        appRowSettledById.set(row.id, {
          kind: "idem",
          key: parsedOutcome.idempotencyKey,
        });
      } else if (parsedOutcome.preflightId) {
        incrementCount(settledPreflightCounts, parsedOutcome.preflightId);
        appRowSettledById.set(row.id, {
          kind: "pf",
          key: parsedOutcome.preflightId,
        });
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
    preparedApps.push({
      row,
      parsedOutcome,
      extractedUrls,
      state: isSubmitted ? "submitted" : "uncertain",
    });
    relevantJobIds.add(row.job_id);
  }

  const parsedLedgerEntries: Array<{
    jobId: number;
    parsed: RawParsedOutcome;
    extraUrls: readonly string[];
  }> = [];
  const ledgerJobIds = new Set<number>();
  for (const entry of effectiveLedgerOutcomes(store.sql)) {
    let read = ledgerOutcomeEvidence.get(entry);
    if (!read) {
      const outcome = parseRawFitOutcomeJson(entry.value);
      read = {
        parsed: outcome,
        extraUrls: outcome
          ? extractAuthoritativeLedgerUrls({
              outcomeDestinationUrls: outcome.destinationUrls,
            })
          : [],
      };
      ledgerOutcomeEvidence.set(entry, read);
    }
    const { parsed, extraUrls } = read;
    if (!parsed) continue;
    if (parsed.outcome !== "outcome_uncertain") {
      if (parsed.idempotencyKey) {
        incrementCount(settledIdempotencyCounts, parsed.idempotencyKey);
      } else if (parsed.preflightId) {
        incrementCount(settledPreflightCounts, parsed.preflightId);
      }
    }
    if (
      parsed.outcome !== "submitted" &&
      parsed.outcome !== "outcome_uncertain"
    ) {
      continue;
    }
    const jobId = parseCanonicalJobId(entry.jobId);
    if (jobId === null) continue;
    parsedLedgerEntries.push({ jobId, parsed, extraUrls });
    ledgerJobIds.add(jobId);
    relevantJobIds.add(jobId);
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
  for (const row of trackerRows) relevantJobIds.add(row.job_id);

  const sightingsByJobId = new Map<number, string[]>();
  if (relevantJobIds.size > 0) {
    const sightingRows = store
      .sql(
        `SELECT job_id, url, apply_url
         FROM job_sightings
         WHERE job_id IN (SELECT value FROM json_each(?))`,
      )
      .all(JSON.stringify([...relevantJobIds])) as Array<{
      job_id: number;
      url: string;
      apply_url: string | null;
    }>;
    for (const row of sightingRows) {
      let list = sightingsByJobId.get(row.job_id);
      if (!list) {
        list = [];
        sightingsByJobId.set(row.job_id, list);
      }
      if (row.url) list.push(row.url);
      if (row.apply_url) list.push(row.apply_url);
    }
  }

  let appOrder = 0;
  for (const { row, parsedOutcome, extractedUrls, state } of preparedApps) {
    const urlKeys = specificNormalizedUrls(urlFacts, [
      row.url,
      row.apply_url,
      ...extractedUrls,
      ...(sightingsByJobId.get(row.job_id) ?? []),
    ]);
    if (urlKeys.length === 0) continue;
    const safeUrl = safePostingUrl(row.url);
    const safeApplyUrl = safeApplyPostingUrl(row.apply_url);
    const known = new Set(
      [safeUrl, safeApplyUrl]
        .filter((value): value is string => Boolean(value))
        .map(normalizeUrl),
    );
    const recordedUrls = mergeRecordedUrls(undefined, extractedUrls, known);
    const entry: IndexedAppEntry = {
      order: appOrder++,
      applicationId: row.id,
      jobId: row.job_id,
      company: row.company,
      title: row.title,
      state,
      url: safeUrl,
      applyUrl: safeApplyUrl,
      recordedUrls,
      submittedAt:
        row.submitted_at !== null
          ? toIso(row.submitted_at)
          : (parsedOutcome?.verifiedAt ?? parsedOutcome?.attemptedAt ?? null),
      rawEvidenceSummaries: parsedOutcome?.rawEvidenceSummaries ?? [],
      rawBrowserActionDetail: parsedOutcome?.rawBrowserActionDetail ?? null,
    };
    addToUrlIndex(appEntriesByUrl, urlKeys, entry);
  }

  const ledgerJobsById = new Map<
    number,
    {
      id: number;
      company: string;
      title: string;
      url: string;
      apply_url: string | null;
    }
  >();
  if (ledgerJobIds.size > 0) {
    const fetched = store
      .sql(
        `SELECT id, company, title, url, apply_url
         FROM jobs
         WHERE id IN (SELECT value FROM json_each(?))`,
      )
      .all(JSON.stringify([...ledgerJobIds])) as Array<{
      id: number;
      company: string;
      title: string;
      url: string;
      apply_url: string | null;
    }>;
    for (const job of fetched) ledgerJobsById.set(job.id, job);
  }

  let ledgerOrder = 0;
  for (const { jobId, parsed, extraUrls } of parsedLedgerEntries) {
    const job = ledgerJobsById.get(jobId);
    if (!job) continue;
    const urlKeys = specificNormalizedUrls(urlFacts, [
      job.url,
      job.apply_url,
      ...extraUrls,
      ...(sightingsByJobId.get(job.id) ?? []),
    ]);
    if (urlKeys.length === 0) continue;
    const safeUrl = safePostingUrl(job.url);
    const safeApplyUrl = safeApplyPostingUrl(job.apply_url);
    const known = new Set(
      [safeUrl, safeApplyUrl]
        .filter((value): value is string => Boolean(value))
        .map(normalizeUrl),
    );
    const recordedUrls = mergeRecordedUrls(undefined, extraUrls, known);
    const entry: IndexedLedgerEntry = {
      order: ledgerOrder++,
      jobId: job.id,
      company: job.company,
      title: job.title,
      state: parsed.outcome === "submitted" ? "submitted" : "uncertain",
      idempotencyKey: parsed.idempotencyKey,
      preflightId: parsed.preflightId,
      url: safeUrl,
      applyUrl: safeApplyUrl,
      recordedUrls,
      submittedAt: parsed.verifiedAt ?? parsed.attemptedAt ?? null,
      rawEvidenceSummaries: parsed.rawEvidenceSummaries,
      rawBrowserActionDetail: parsed.rawBrowserActionDetail,
    };
    addToUrlIndex(ledgerEntriesByUrl, urlKeys, entry);
  }

  let trackerOrder = 0;
  for (const row of trackerRows) {
    const urlKeys = specificNormalizedUrls(urlFacts, [
      row.url,
      row.apply_url,
      ...(sightingsByJobId.get(row.job_id) ?? []),
    ]);
    if (urlKeys.length === 0) continue;
    const entry: IndexedTrackerEntry = {
      order: trackerOrder++,
      jobId: row.job_id,
      company: row.company,
      title: row.title,
      url: safePostingUrl(row.url),
      applyUrl: safeApplyPostingUrl(row.apply_url),
      submittedAt: row.applied_at === null ? null : toIso(row.applied_at),
    };
    addToUrlIndex(trackerEntriesByUrl, urlKeys, entry);
  }

  return {
    revision,
    appEntriesByUrl,
    ledgerEntriesByUrl,
    trackerEntriesByUrl,
    settledIdempotencyCounts,
    settledPreflightCounts,
    appRowSettledById,
  };
}

function loadSameUrlSendLedgerIndex(store: JobStore): SameUrlSendLedgerIndex {
  const revision = sameUrlSendLedgerRevision(store);
  const existing = sameUrlSendLedgerCaches.get(store.sql);
  if (existing && existing.revision === revision) return existing;
  const built = withApplicationSnapshot(
    store.sql,
    () => buildSameUrlSendLedgerIndex(store, revision ?? ""),
    store.db,
  );
  if (revision !== undefined) sameUrlSendLedgerCaches.set(store.sql, built);
  return built;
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

  const index = loadSameUrlSendLedgerIndex(store);
  const results: PriorPostingSendMatch[] = [];
  const seenKey = new Set<string>();
  const sentJobIds = new Set<number>();

  for (const entry of collectOrderedMatches(
    index.appEntriesByUrl,
    targetKeys,
  )) {
    if (
      input.excludeApplicationId !== undefined &&
      entry.applicationId === input.excludeApplicationId
    ) {
      continue;
    }
    const dedup = `app:${entry.applicationId}:${entry.state}`;
    if (seenKey.has(dedup)) continue;
    seenKey.add(dedup);
    if (entry.state === "submitted") sentJobIds.add(entry.jobId);
    const evidence = compactOutcomeSummaries(
      entry.rawEvidenceSummaries,
      entry.rawBrowserActionDetail,
      compactText,
    );
    results.push({
      applicationId: entry.applicationId,
      jobId: entry.jobId,
      company: entry.company,
      title: entry.title,
      state: entry.state,
      ...(entry.url ? { url: entry.url } : {}),
      applyUrl: entry.applyUrl,
      ...(entry.recordedUrls ? { recordedUrls: [...entry.recordedUrls] } : {}),
      submittedAt: entry.submittedAt,
      ...(evidence.length ? { evidence } : {}),
    });
  }

  const excludedSettled =
    input.excludeApplicationId !== undefined
      ? index.appRowSettledById.get(input.excludeApplicationId)
      : undefined;

  for (const entry of collectOrderedMatches(
    index.ledgerEntriesByUrl,
    targetKeys,
  )) {
    if (entry.state === "uncertain") {
      if (entry.idempotencyKey) {
        const count =
          index.settledIdempotencyCounts.get(entry.idempotencyKey) ?? 0;
        const excludedCount =
          excludedSettled?.kind === "idem" &&
          excludedSettled.key === entry.idempotencyKey
            ? 1
            : 0;
        if (count > excludedCount) continue;
      } else if (entry.preflightId) {
        const count = index.settledPreflightCounts.get(entry.preflightId) ?? 0;
        const excludedCount =
          excludedSettled?.kind === "pf" &&
          excludedSettled.key === entry.preflightId
            ? 1
            : 0;
        if (count > excludedCount) continue;
      }
    }
    if (entry.state === "submitted" && sentJobIds.has(entry.jobId)) continue;
    const dedup = `ledger:${entry.jobId}:${entry.state}:${entry.idempotencyKey ?? entry.preflightId ?? ""}`;
    if (seenKey.has(dedup)) continue;
    seenKey.add(dedup);
    if (entry.state === "submitted") sentJobIds.add(entry.jobId);
    const evidence = compactOutcomeSummaries(
      entry.rawEvidenceSummaries,
      entry.rawBrowserActionDetail,
      compactText,
    );
    results.push({
      applicationId: null,
      jobId: entry.jobId,
      company: entry.company,
      title: entry.title,
      state: entry.state,
      ...(entry.url ? { url: entry.url } : {}),
      applyUrl: entry.applyUrl,
      ...(entry.recordedUrls ? { recordedUrls: [...entry.recordedUrls] } : {}),
      submittedAt: entry.submittedAt,
      ...(evidence.length ? { evidence } : {}),
    });
  }

  for (const entry of collectOrderedMatches(
    index.trackerEntriesByUrl,
    targetKeys,
  )) {
    if (sentJobIds.has(entry.jobId)) continue;
    sentJobIds.add(entry.jobId);
    results.push({
      applicationId: null,
      jobId: entry.jobId,
      company: entry.company,
      title: entry.title,
      state: "submitted",
      ...(entry.url ? { url: entry.url } : {}),
      applyUrl: entry.applyUrl,
      submittedAt: entry.submittedAt,
    });
  }

  return results;
}
