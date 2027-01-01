import {
  applicationJournalSlot,
  type JournaledValue,
} from "../records/application-detail-journal";
import type { JobStore } from "../../shared/store";
import {
  effectiveLedgerOutcomes,
  parseCanonicalJobId,
} from "./effective-ledger-outcomes";
import type { EffectiveLedgerOutcome } from "./send-outcome-types";
import {
  type RawParsedOutcome,
  parseRawFitOutcomeJson,
  extractAuthoritativeLedgerUrls,
} from "./posting-outcome-evidence";
import type { SameUrlPreparation } from "./posting-ledger-types";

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

function incrementCount(map: Map<string, number>, key: string): void {
  map.set(key, (map.get(key) ?? 0) + 1);
}

function readApplicationEvidence(store: JobStore) {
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

  refreshApplicationEvidence(store, evidence, appRows);
  return { evidence, appRows };
}

function refreshApplicationEvidence(
  store: JobStore,
  evidence: ReturnType<typeof readApplicationEvidence>["evidence"],
  appRows: ReturnType<typeof readApplicationEvidence>["appRows"],
) {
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
}

export function prepareApplicationEntries(
  store: JobStore,
  state: SameUrlPreparation,
) {
  const { evidence, appRows } = readApplicationEvidence(store);
  const {
    relevantJobIds,
    settledIdempotencyCounts,
    settledPreflightCounts,
    appRowSettledById,
  } = state;
  const preparedApps: Array<{
    row: (typeof appRows)[number];
    parsedOutcome: RawParsedOutcome | null;
    extractedUrls: readonly string[];
    state: "submitted" | "uncertain";
  }> = [];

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

  return preparedApps;
}

export function prepareLedgerEntries(
  store: JobStore,
  state: Omit<SameUrlPreparation, "appRowSettledById">,
) {
  const { relevantJobIds, settledIdempotencyCounts, settledPreflightCounts } =
    state;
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

  return { parsedLedgerEntries, ledgerJobIds };
}

export function readTrackerRows(store: JobStore) {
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
  return trackerRows;
}

export function readJobSightings(store: JobStore, relevantJobIds: Set<number>) {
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

  return sightingsByJobId;
}
