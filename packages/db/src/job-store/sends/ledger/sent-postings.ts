import {
  registeredApplicationJournalSlot,
  withApplicationSnapshot,
  type JournaledValue,
} from "../records/application-detail-journal";
import type { Statements } from "../../shared/statements";
import { normalizeUrl } from "../../postings/urls";
import { roleRangeEnd } from "../../postings/employer-names";
import { extractAuthoritativeSendUrl } from "../../postings/recorded-urls";
import { isNonPostingApplyUrl } from "../../postings/non-posting-urls";
import {
  parseCanonicalJobId,
  effectiveSubmittedLedgerOutcomes,
} from "./effective-ledger-outcomes";
import { type EffectiveLedgerOutcome, parse } from "./send-outcome-types";
import {
  sentPostingRevision,
  type SentPostingIndex,
  indexes,
  type SentAddresses,
} from "./send-ledger-revisions";

interface SentRecord {
  outcome: string | null;
  execution: string | null;
  review: string | null;
}

/**
 * The employer pages a sent application was sent from: the page of the
 * final send, the form it prepared, and the pages its confirmation names.
 */
function recordPages(record: SentRecord): string[] {
  const pages: string[] = [];
  const outcome = parse(record.outcome) as {
    evidence?: { destination?: { origin?: string; safePath?: string } }[];
  } | null;
  for (const entry of Array.isArray(outcome?.evidence) ? outcome.evidence : [])
    if (entry?.destination?.origin && entry.destination.safePath)
      pages.push(`${entry.destination.origin}${entry.destination.safePath}`);
  const execution = parse(record.execution) as {
    stepReceipts?: { kind?: string; url?: string | null }[];
  } | null;
  for (const receipt of Array.isArray(execution?.stepReceipts)
    ? execution.stepReceipts
    : [])
    if (
      receipt?.kind === "final" &&
      typeof receipt.url === "string" &&
      receipt.url
    )
      pages.push(receipt.url);
  const review = parse(record.review) as { pageUrl?: string } | null;
  if (typeof review?.pageUrl === "string" && review.pageUrl)
    pages.push(review.pageUrl);
  return pages.filter((page) => !isNonPostingApplyUrl(page));
}

/** A normalized URL's host and path segments. */
function segments(normalized: string): { host: string; path: string[] } {
  const url = new URL(`https://${normalized}`);
  return { host: url.host, path: url.pathname.split("/").filter(Boolean) };
}

/**
 * A page lies at or under an employer's posting: its form, its apply step or
 * its confirmation. A posting is at least two path segments deep, so an
 * employer's whole board ("/acme") never contains another posting's form.
 */
function atOrUnder(page: string, posting: string): boolean {
  try {
    const [a, b] = [segments(page), segments(posting)];
    return (
      a.host === b.host &&
      b.path.length >= 2 &&
      b.path.every((part, index) => a.path[index] === part)
    );
  } catch {
    return false;
  }
}

function sentAddresses(record: SentRecord): SentAddresses {
  const url = extractAuthoritativeSendUrl({
    outcomeJson: record.outcome,
    executionJson: record.execution,
    reviewJson: record.review,
  });
  return {
    url: url ? normalizeUrl(url) : null,
    pages: recordPages(record).map(normalizeUrl),
  };
}

/** A ledger row never changes, so what it says is kept with the row. */
const ledgerAddresses = new WeakMap<EffectiveLedgerOutcome, SentAddresses>();

function buildSentPostingIndex(sql: Statements): {
  jobsByUrl: Map<string, Set<number>>;
  pagesByJob: Map<number, Set<string>>;
} {
  const jobsByUrl = new Map<string, Set<number>>();
  const pagesByJob = new Map<number, Set<string>>();
  const add = (
    id: number,
    { url, pages: sent }: SentAddresses,
    includePages: boolean,
  ) => {
    if (url) {
      const ids = jobsByUrl.get(url) ?? new Set<number>();
      ids.add(id);
      jobsByUrl.set(url, ids);
    }
    if (includePages) {
      const pages = pagesByJob.get(id) ?? new Set<string>();
      for (const page of sent) pages.add(page);
      pagesByJob.set(id, pages);
    }
  };
  // An opened store keeps each application's addresses under its journal
  // stamp and reads the large record columns only for those that changed.
  const kept = registeredApplicationJournalSlot<SentAddresses & JournaledValue>(
    sql,
    "sent-addresses",
  );
  if (kept) {
    const rows = sql(
      `SELECT a.id, a.job_id, a.state, COALESCE(h.revision, 0) AS journal_revision
       FROM applications a LEFT JOIN temp.history_journals h ON h.id = a.id
       WHERE a.state = 'submitted' OR a.submitted_at IS NOT NULL
       ORDER BY a.id`,
    ).all() as {
      id: number;
      job_id: number;
      state: string;
      journal_revision: number;
    }[];
    const changed = new Map<number, number>();
    for (const row of rows)
      if (kept.get(row.id)?.revision !== row.journal_revision)
        changed.set(row.id, row.journal_revision);
    if (changed.size > 0) {
      const records = sql(
        `SELECT a.id, a.submission_outcome_json AS outcome,
                d.execution_json AS execution, d.review_json AS review
         FROM applications a LEFT JOIN application_details d ON d.application_id = a.id
         WHERE a.id IN (SELECT value FROM json_each(?))`,
      ).all(JSON.stringify([...changed.keys()])) as unknown as (SentRecord & {
        id: number;
      })[];
      for (const record of records)
        kept.set(record.id, {
          revision: changed.get(record.id)!,
          ...sentAddresses(record),
        });
    }
    for (const row of rows) {
      const addresses = kept.get(row.id);
      if (addresses?.revision === row.journal_revision)
        add(row.job_id, addresses, row.state === "submitted");
    }
  } else {
    const rows = sql(
      `SELECT a.job_id, a.state, a.submission_outcome_json AS outcome,
              d.execution_json AS execution, d.review_json AS review
       FROM applications a LEFT JOIN application_details d ON d.application_id = a.id
       WHERE a.state = 'submitted' OR a.submitted_at IS NOT NULL`,
    ).all() as unknown as (SentRecord & { job_id: number; state: string })[];
    for (const row of rows)
      add(row.job_id, sentAddresses(row), row.state === "submitted");
  }
  for (const row of effectiveSubmittedLedgerOutcomes(sql)) {
    const id = parseCanonicalJobId(row.jobId);
    if (id === null) continue;
    let addresses = ledgerAddresses.get(row);
    if (!addresses) {
      addresses = sentAddresses({
        outcome: row.value,
        execution: null,
        review: null,
      });
      ledgerAddresses.set(row, addresses);
    }
    add(id, addresses, true);
  }
  return { jobsByUrl, pagesByJob };
}

function loadSentPostingIndex(sql: Statements): SentPostingIndex | undefined {
  const version = sentPostingRevision(sql);
  if (version === undefined) return undefined;
  const existing = indexes.get(sql);
  if (existing && existing.revision === version) return existing;
  const built: SentPostingIndex = {
    revision: version,
    ...withApplicationSnapshot(sql, () => buildSentPostingIndex(sql)),
  };
  indexes.set(sql, built);
  return built;
}

/** Keep only normalized URLs and IDs. Listing ownership and employer names
 * are read from jobs at match time, including changes earlier in this batch. */
export function sentJobIdsForUrl(
  sql: Statements,
  target: string,
): ReadonlySet<number> | undefined {
  const indexed = loadSentPostingIndex(sql);
  if (indexed) return indexed.jobsByUrl.get(target);
  return withApplicationSnapshot(sql, () =>
    buildSentPostingIndex(sql),
  ).jobsByUrl.get(target);
}

/** The employer pages this job's sent applications went through, normalized. */
export function sentPages(sql: Statements, id: number): Set<string> {
  const indexed = loadSentPostingIndex(sql);
  if (indexed) return new Set(indexed.pagesByJob.get(id));
  const records = sql(
    `SELECT a.submission_outcome_json AS outcome, d.execution_json AS execution, d.review_json AS review
     FROM applications a LEFT JOIN application_details d ON d.application_id = a.id
     WHERE a.job_id = ? AND a.state = 'submitted'`,
  ).all(id) as unknown as SentRecord[];
  const ledgerOutcomes = effectiveSubmittedLedgerOutcomes(sql, id);
  const pages = [
    ...records.flatMap(recordPages),
    ...ledgerOutcomes.flatMap((row) =>
      recordPages({ outcome: row.value, execution: null, review: null }),
    ),
  ];
  return new Set(pages.map(normalizeUrl));
}

/** Whether one of these pages lies at or under this employer posting. */
export function sentThrough(
  pages: ReadonlySet<string>,
  posting: string,
): boolean {
  for (const page of pages) if (atOrUnder(page, posting)) return true;
  return false;
}

/**
 * A job's sent application went through another employer's site than every
 * employer target the other posting names: they are different postings.
 * Sites, not pages, are compared: the last page of a send (a Workday task
 * page, a confirmation) is often not the posting's own address.
 */
export function sentElsewhere(
  pages: ReadonlySet<string>,
  targets: ReadonlySet<string>,
): boolean {
  if (!pages.size || !targets.size) return false;
  const host = (url: string) => {
    try {
      return segments(url).host;
    } catch {
      return url;
    }
  };
  const hosts = new Set([...pages].map(host));
  for (const target of targets) if (hosts.has(host(target))) return false;
  return true;
}

/**
 * Saved jobs of this employer and title whose sent application went through
 * this employer posting. A board that only stored its own redirect for the
 * listing that was applied to (Working Nomads' /job/go/…) leaves nothing
 * else to tie its other listing of that posting to the application.
 */
export function sentThroughPosting(
  sql: Statements,
  role: string | null,
  posting: string,
): number[] {
  if (!role) return [];
  const ids = (
    sql(
      "SELECT DISTINCT job_id FROM job_keys WHERE key >= ? AND key < ? ORDER BY job_id",
    ).all(role, roleRangeEnd(role)) as { job_id: number }[]
  ).map((row) => row.job_id);
  return ids.filter((id) => sentThrough(sentPages(sql, id), posting));
}

/** Whether this job has a sent application. */
export function hasSentApplication(sql: Statements, id: number): boolean {
  return Boolean(
    sql(
      "SELECT 1 FROM applications WHERE job_id = ? AND state = 'submitted' LIMIT 1",
    ).get(id),
  );
}
