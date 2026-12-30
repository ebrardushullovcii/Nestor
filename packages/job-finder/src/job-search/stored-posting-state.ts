import { type ListingCard } from "@nestor/contracts";
import { type JobStore } from "@nestor/db/job-store";
import {
  type KnownPostingStatus,
  type KnownPostingMatch,
} from "./known-posting-types";
import { hasEffectiveSubmittedLedgerOutcome } from "./known-posting-send-ledger";

const STATUS_PRIORITY: Record<KnownPostingStatus, number> = {
  applied: 5,
  resume: 4,
  shortlisted: 3,
  hidden: 2,
  saved: 1,
};

export interface StoredJobState {
  id: number;
  stage: string;
  company: string;
  title: string;
  location: string;
  /** Saved `jobs.work_modes` bitmask (remote 1, hybrid 2, onsite 4, flexible 8). */
  workModes: number;
  salaryText: string | null;
  foundBy: string | null;
  status: KnownPostingStatus;
  locked: boolean;
  complete: boolean;
}

export function loadJobState(
  store: JobStore,
  jobId: number,
  cache: Map<number, StoredJobState | null>,
): StoredJobState | null {
  if (cache.has(jobId)) return cache.get(jobId) ?? null;
  const row = store
    .sql(
      `SELECT j.id,
              j.stage,
              j.hide_owner AS hideOwner,
              j.company,
              j.title,
              j.location,
              j.work_modes AS workModes,
              j.salary_text AS salaryText,
              j.found_by AS foundBy,
              coalesce(json_extract(d.facts_json, '$.fullListingRead'), 0) AS fullRead,
              length(trim(coalesce(d.description, ''))) AS descLen,
              EXISTS(
                SELECT 1 FROM applications a
                WHERE a.job_id = j.id
                  AND (a.submitted_at IS NOT NULL OR a.state IN ('submitted', 'uncertain'))
              ) AS hasSentApp,
              EXISTS(
                SELECT 1 FROM applications a
                WHERE a.job_id = j.id
                  AND a.state IN ('queued', 'running', 'submitting', 'needs_you', 'ready')
              ) AS hasActiveApp,
              EXISTS(
                SELECT 1 FROM send_outcomes so
                WHERE so.job_id = CAST(j.id AS TEXT)
              ) AS hasSendOutcome
       FROM jobs j
       LEFT JOIN job_details d ON d.job_id = j.id
       WHERE j.id = ?`,
    )
    .get(jobId) as
    | {
        id: number;
        stage: string;
        hideOwner: string | null;
        company: string;
        title: string;
        location: string;
        workModes: number | null;
        salaryText: string | null;
        foundBy: string | null;
        fullRead: number;
        descLen: number;
        hasSentApp: number;
        hasActiveApp: number;
        hasSendOutcome: number;
      }
    | undefined;
  if (!row) {
    cache.set(jobId, null);
    return null;
  }
  const complete = row.fullRead === 1 && row.descLen > 0;
  const isApplied =
    row.stage === "applied" ||
    row.hasSentApp === 1 ||
    (row.hasSendOutcome === 1 &&
      hasEffectiveSubmittedLedgerOutcome(store, row.id));
  let status: KnownPostingStatus;
  let locked: boolean;
  if (isApplied) {
    status = "applied";
    locked = true;
  } else if (row.stage === "resume") {
    status = "resume";
    locked = complete;
  } else if (row.stage === "shortlisted" || row.hasActiveApp === 1) {
    status = "shortlisted";
    locked = complete;
  } else if (row.stage === "hidden") {
    status = "hidden";
    // Only person-dismissed hidden rows lock discovery refreshes; system
    // `age_retention` / `closed_listing` hides remain refreshable for reposts.
    locked = row.hideOwner === null || row.hideOwner === "person";
  } else {
    status = "saved";
    locked = false;
  }
  const resolved: StoredJobState = {
    id: row.id,
    stage: row.stage,
    company: row.company,
    title: row.title,
    location: row.location,
    workModes: row.workModes ?? 0,
    salaryText: row.salaryText,
    foundBy: row.foundBy,
    status,
    locked,
    complete,
  };
  cache.set(jobId, resolved);
  return resolved;
}

export function strongerMatch(
  left: KnownPostingMatch | undefined,
  right: KnownPostingMatch,
): KnownPostingMatch {
  if (!left) return right;
  if (STATUS_PRIORITY[right.status] > STATUS_PRIORITY[left.status]) {
    return right;
  }
  if (
    STATUS_PRIORITY[right.status] === STATUS_PRIORITY[left.status] &&
    left.matchedBy === "company_title" &&
    right.matchedBy !== "company_title"
  ) {
    return right;
  }
  return left;
}

/**
 * The saved job a listing's address joins by the board's posting number (a
 * retitled address of a known posting), with the strongest status when the
 * number ties several saved copies. The same rule the save applies.
 */
export function postingNumberState(
  store: JobStore,
  listing: {
    url: string;
    sourceId: string;
    sourceJobId?: string | null | undefined;
    company?: string | null | undefined;
  },
  cache: Map<number, StoredJobState | null>,
): StoredJobState | null {
  let best: StoredJobState | null = null;
  for (const id of store.samePostingNumberJobs({
    url: listing.url,
    sourceId: listing.sourceId,
    sourceJobId: listing.sourceJobId ?? null,
    company: listing.company ?? null,
  })) {
    const state = loadJobState(store, id, cache);
    if (
      state &&
      (!best || STATUS_PRIORITY[state.status] > STATUS_PRIORITY[best.status])
    )
      best = state;
  }
  return best;
}

/**
 * Saved jobs that incoming cards join by the board's posting number, for
 * cards whose own address is not saved yet: a retitled address of a known
 * posting. Read-only.
 */
export function postingNumberKnownCards(
  store: JobStore,
  cards: readonly ListingCard[],
): Map<string, { jobId: number; foundBy: string | null; locked: boolean }> {
  const cache = new Map<number, StoredJobState | null>();
  const known = new Map<
    string,
    { jobId: number; foundBy: string | null; locked: boolean }
  >();
  for (const card of cards) {
    if (known.has(card.url)) continue;
    const state = postingNumberState(
      store,
      {
        url: card.url,
        sourceId: card.sourceId,
        sourceJobId: card.sourceJobId,
        company: card.companyHint ?? card.providerFacts?.company,
      },
      cache,
    );
    if (state)
      known.set(card.url, {
        jobId: state.id,
        foundBy: state.foundBy,
        locked: state.locked,
      });
  }
  return known;
}
