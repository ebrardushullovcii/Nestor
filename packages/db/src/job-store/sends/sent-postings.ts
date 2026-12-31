import {
  registeredApplicationJournalSlot,
  withApplicationSnapshot,
  type JournaledValue,
} from "./application-detail-journal";

import type { Statements } from "../shared/statements";
import { normalizeUrl } from "../postings/urls";
import { roleRangeEnd } from "../postings/employer-names";
import { extractAuthoritativeSendUrl } from "../postings/recorded-urls";
import { isNonPostingApplyUrl } from "../postings/non-posting-urls";

interface SentRecord {
  outcome: string | null;
  execution: string | null;
  review: string | null;
}

function parse(value: string | null): unknown {
  try {
    return value ? JSON.parse(value) : null;
  } catch {
    return null;
  }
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

export interface EffectiveLedgerOutcome {
  id: string;
  jobId: string;
  outcome: string;
  value: string;
  /**
   * Canonical confirmed-send timestamp (epoch ms) for effective `submitted`
   * outcomes, preserving the original confirmation or attempt timestamp when a
   * later revision re-confirms an older receipt.
   */
  confirmedAtMs?: number | null;
}

interface SendTimestampCandidate {
  id: string;
  outcome: string;
  attemptedAt?: string | null;
  verifiedAt?: string | null;
}

/**
 * Resolves the canonical confirmed-send timestamp (epoch ms) for an effective
 * `submitted` receipt given its same-call history (oldest first).
 *
 * - Re-confirming an earlier confirmed send preserves the earliest `submitted`
 *   record's `verifiedAt ?? attemptedAt`, so checking an old receipt today
 *   never shifts its original application day or daily send count to today.
 * - Confirming an earlier `outcome_uncertain` send preserves `attemptedAt`
 *   (when the send actually occurred), keeping `verifiedAt` as the check date.
 * - A first-time unrevised `submitted` record keeps `verifiedAt ?? attemptedAt`.
 */
export function confirmedSendTimestampMs(
  receipt: SendTimestampCandidate,
  sameCallHistory: readonly SendTimestampCandidate[],
): number {
  const earlier = sameCallHistory.filter((entry) => entry.id !== receipt.id);
  const earlierSubmitted = earlier.find(
    (entry) => entry.outcome === "submitted",
  );
  if (earlierSubmitted) {
    const original = Date.parse(
      earlierSubmitted.verifiedAt ?? earlierSubmitted.attemptedAt ?? "",
    );
    if (Number.isFinite(original)) return original;
  }
  const hadEarlierUncertain = earlier.some(
    (entry) => entry.outcome === "outcome_uncertain",
  );
  if (hadEarlierUncertain) {
    const attempted = Date.parse(receipt.attemptedAt ?? "");
    if (Number.isFinite(attempted)) return attempted;
  }
  const verified = Date.parse(receipt.verifiedAt ?? "");
  if (Number.isFinite(verified)) return verified;
  return Date.parse(receipt.attemptedAt ?? "");
}

export interface SendOutcomeForSelection<T = unknown> {
  id: string;
  jobId: string;
  outcome: string;
  idempotencyKey?: string | null;
  preflightId?: string | null;
  attemptedAt?: string | null;
  verifiedAt?: string | null;
  evidence?: readonly { observedAt?: string | null }[];
  rowOrder?: number;
  item: T;
}

export interface SendKeyPointerForSelection {
  idempotencyKey?: string | null;
  preflightId?: string | null;
  outcomeId?: string | null;
  outcome?: string | null;
}

function trimmedNonEmpty(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function latestOutcomeTimestampMs(
  entry: Pick<
    SendOutcomeForSelection,
    "attemptedAt" | "verifiedAt" | "evidence"
  >,
): number {
  let maxMs = Number.NaN;
  const consider = (raw: string | null | undefined) => {
    if (!raw) return;
    const parsed = Date.parse(raw);
    if (Number.isFinite(parsed) && (!Number.isFinite(maxMs) || parsed > maxMs))
      maxMs = parsed;
  };
  consider(entry.attemptedAt);
  consider(entry.verifiedAt);
  for (const item of entry.evidence ?? []) consider(item.observedAt);
  return maxMs;
}

/**
 * Shared effective-outcome selector used by both SQLite ledger readers (Fit,
 * `sentPages`, `same-postings`, `found-jobs`) and Apply's prior-send reader.
 *
 * When a `send_keys` record matches an outcome's `idempotencyKey` (or
 * `preflightId` if no idempotency-key match exists) AND holds a valid pointer
 * (`outcomeId` + non-empty `outcome` referencing an existing outcome row with
 * the same `jobId`, `outcome`, and owning key), only that pointed outcome row
 * is active. When no `send_keys` record exists — or its pointer is absent,
 * dangling, mismatched, or points to another key — falls back to the single
 * latest outcome per `(jobId, namespaced fallback key)` ordered by latest
 * timestamp across `attemptedAt`, `verifiedAt`, and `evidence[].observedAt`,
 * breaking ties by `rowOrder` (SQLite `rowid`) or later input order.
 */
export function selectEffectiveSendOutcomes<T>(
  outcomes: readonly SendOutcomeForSelection<T>[],
  keys: readonly SendKeyPointerForSelection[],
  options?: { orderByRowOrderDesc?: boolean },
): T[] {
  const keysByIdem = new Map<string, SendKeyPointerForSelection>();
  const keysByPf = new Map<string, SendKeyPointerForSelection>();
  for (const key of keys) {
    const idem = trimmedNonEmpty(key.idempotencyKey);
    if (idem && !keysByIdem.has(idem)) keysByIdem.set(idem, key);
    const pf = trimmedNonEmpty(key.preflightId);
    if (pf && !keysByPf.has(pf)) keysByPf.set(pf, key);
  }

  type Indexed = {
    entry: SendOutcomeForSelection<T>;
    index: number;
    outcome: string;
    idem: string | null;
    pf: string | null;
  };

  const validOutcomes: Indexed[] = [];
  const byId = new Map<string, Indexed>();
  for (const [index, entry] of outcomes.entries()) {
    const outcome = trimmedNonEmpty(entry.outcome);
    if (!outcome) continue;
    const indexed: Indexed = {
      entry,
      index,
      outcome,
      idem: trimmedNonEmpty(entry.idempotencyKey),
      pf: trimmedNonEmpty(entry.preflightId),
    };
    validOutcomes.push(indexed);
    if (!byId.has(entry.id)) byId.set(entry.id, indexed);
  }

  const kept: Indexed[] = [];
  const fallbackGroups = new Map<string, Indexed[]>();

  for (const indexed of validOutcomes) {
    const idemKey = indexed.idem ? keysByIdem.get(indexed.idem) : undefined;
    const matchedKey =
      idemKey ?? (indexed.pf ? keysByPf.get(indexed.pf) : undefined);
    const matchedBy: "idem" | "pf" | null = idemKey
      ? "idem"
      : matchedKey
        ? "pf"
        : null;

    const pointerOutcomeId = trimmedNonEmpty(matchedKey?.outcomeId);
    const pointerOutcome = trimmedNonEmpty(matchedKey?.outcome);
    const target = pointerOutcomeId ? byId.get(pointerOutcomeId) : undefined;
    const pointerOwnerMatches =
      target !== undefined &&
      matchedKey !== undefined &&
      target.entry.jobId === indexed.entry.jobId &&
      target.outcome === pointerOutcome &&
      ((matchedBy === "idem" &&
        target.idem !== null &&
        target.idem === trimmedNonEmpty(matchedKey.idempotencyKey)) ||
        (matchedBy === "pf" &&
          target.pf !== null &&
          target.pf === trimmedNonEmpty(matchedKey.preflightId)));

    if (pointerOwnerMatches) {
      if (
        indexed.entry.id === pointerOutcomeId &&
        indexed.outcome === pointerOutcome
      ) {
        kept.push(indexed);
      }
      continue;
    }

    const fallbackKey = indexed.idem
      ? `idem:${indexed.idem}`
      : indexed.pf
        ? `pf:${indexed.pf}`
        : `id:${indexed.entry.id}`;
    const groupId = `${indexed.entry.jobId}\0${fallbackKey}`;
    const group = fallbackGroups.get(groupId);
    if (group) group.push(indexed);
    else fallbackGroups.set(groupId, [indexed]);
  }

  for (const group of fallbackGroups.values()) {
    let best = group[0]!;
    let bestMs = latestOutcomeTimestampMs(best.entry);
    for (let i = 1; i < group.length; i += 1) {
      const candidate = group[i]!;
      const candidateMs = latestOutcomeTimestampMs(candidate.entry);
      const bestHasTs = Number.isFinite(bestMs);
      const candidateHasTs = Number.isFinite(candidateMs);
      let candidateWins = false;
      if (candidateHasTs && !bestHasTs) {
        candidateWins = true;
      } else if (candidateHasTs && bestHasTs && candidateMs !== bestMs) {
        candidateWins = candidateMs > bestMs;
      } else if (
        candidate.entry.rowOrder !== undefined &&
        best.entry.rowOrder !== undefined
      ) {
        candidateWins = candidate.entry.rowOrder > best.entry.rowOrder;
      } else {
        candidateWins = candidate.index > best.index;
      }
      if (candidateWins) {
        best = candidate;
        bestMs = candidateMs;
      }
    }
    kept.push(best);
  }

  if (options?.orderByRowOrderDesc) {
    kept.sort(
      (a, b) => (b.entry.rowOrder ?? b.index) - (a.entry.rowOrder ?? a.index),
    );
  } else {
    kept.sort((a, b) => a.index - b.index);
  }

  return kept.map(({ entry }) => entry.item);
}

/**
 * Parses a canonical decimal integer job ID string (rejecting leading zeros
 * such as `"03"` so global ledger readers stay consistent with per-job
 * `WHERE job_id = String(id)` reads).
 */
export function parseCanonicalJobId(raw: string): number | null {
  const n = Number(raw);
  return Number.isSafeInteger(n) && String(n) === raw ? n : null;
}

interface EffectiveLedgerCache {
  revision: string;
  all: readonly EffectiveLedgerOutcome[] | null;
  byJobId: Map<string, readonly EffectiveLedgerOutcome[]>;
}

const effectiveLedgerCaches = new WeakMap<Statements, EffectiveLedgerCache>();

function computeEffectiveLedgerOutcomes(
  sql: Statements,
  jobId?: number | string,
): readonly EffectiveLedgerOutcome[] {
  const filterByJob = jobId !== undefined;
  const outcomeQuery = `
    SELECT rowid AS rowOrder, id, job_id AS jobId, value
    FROM send_outcomes
    WHERE ${filterByJob ? "job_id = ? AND " : ""}json_valid(value)
    ORDER BY rowid ASC
  `;
  const rawOutcomes = (
    filterByJob ? sql(outcomeQuery).all(String(jobId)) : sql(outcomeQuery).all()
  ) as {
    rowOrder: number;
    id: string;
    jobId: string;
    value: string;
  }[];
  if (rawOutcomes.length === 0) return [];

  const rawKeys = sql(
    `SELECT idempotency_key AS idempotencyKey, preflight_id AS preflightId, value
     FROM send_keys
     WHERE json_valid(value)`,
  ).all() as {
    idempotencyKey: string;
    preflightId: string;
    value: string;
  }[];

  const keyPointers: SendKeyPointerForSelection[] = rawKeys.map((row) => {
    const parsed = parse(row.value) as {
      outcomeId?: unknown;
      outcome?: unknown;
    } | null;
    return {
      idempotencyKey: row.idempotencyKey,
      preflightId: row.preflightId,
      outcomeId:
        typeof parsed?.outcomeId === "string" ? parsed.outcomeId : null,
      outcome: typeof parsed?.outcome === "string" ? parsed.outcome : null,
    };
  });

  const entries: SendOutcomeForSelection<EffectiveLedgerOutcome>[] = [];
  for (const row of rawOutcomes) {
    const parsed = parse(row.value) as {
      outcome?: unknown;
      idempotencyKey?: unknown;
      preflightId?: unknown;
      attemptedAt?: unknown;
      verifiedAt?: unknown;
      evidence?: unknown;
    } | null;
    const outcome = trimmedNonEmpty(parsed?.outcome);
    if (!outcome) continue;
    const evidence = Array.isArray(parsed?.evidence)
      ? parsed.evidence
          .filter(
            (item): item is { observedAt?: unknown } =>
              typeof item === "object" && item !== null,
          )
          .map((item) => ({
            observedAt:
              typeof item.observedAt === "string" ? item.observedAt : null,
          }))
      : undefined;
    entries.push({
      id: row.id,
      jobId: row.jobId,
      outcome,
      idempotencyKey:
        typeof parsed?.idempotencyKey === "string"
          ? parsed.idempotencyKey
          : null,
      preflightId:
        typeof parsed?.preflightId === "string" ? parsed.preflightId : null,
      attemptedAt:
        typeof parsed?.attemptedAt === "string" ? parsed.attemptedAt : null,
      verifiedAt:
        typeof parsed?.verifiedAt === "string" ? parsed.verifiedAt : null,
      ...(evidence ? { evidence } : {}),
      rowOrder: row.rowOrder,
      item: {
        id: row.id,
        jobId: row.jobId,
        outcome,
        value: row.value,
      },
    });
  }

  const historyByCall = new Map<string, SendTimestampCandidate[]>();
  const callGroupKey = (entry: {
    jobId: string;
    id: string;
    idempotencyKey?: string | null;
    preflightId?: string | null;
  }) => {
    const idem = trimmedNonEmpty(entry.idempotencyKey);
    const pf = trimmedNonEmpty(entry.preflightId);
    const key = idem ? `idem:${idem}` : pf ? `pf:${pf}` : `id:${entry.id}`;
    return `${entry.jobId}\0${key}`;
  };

  for (const entry of entries) {
    const groupKey = callGroupKey(entry);
    const group = historyByCall.get(groupKey);
    const candidate: SendTimestampCandidate = {
      id: entry.id,
      outcome: entry.outcome,
      attemptedAt: entry.attemptedAt ?? null,
      verifiedAt: entry.verifiedAt ?? null,
    };
    if (group) group.push(candidate);
    else historyByCall.set(groupKey, [candidate]);
  }

  const effective = selectEffectiveSendOutcomes(entries, keyPointers, {
    orderByRowOrderDesc: true,
  });
  const entryById = new Map(entries.map((entry) => [entry.id, entry]));
  return effective.map((item) => {
    if (item.outcome !== "submitted") return Object.freeze(item);
    const matched = entryById.get(item.id);
    if (!matched) return Object.freeze(item);
    const history = historyByCall.get(callGroupKey(matched)) ?? [];
    const ms = confirmedSendTimestampMs(
      {
        id: matched.id,
        outcome: matched.outcome,
        attemptedAt: matched.attemptedAt ?? null,
        verifiedAt: matched.verifiedAt ?? null,
      },
      history,
    );
    return Object.freeze(
      Number.isFinite(ms) ? { ...item, confirmedAtMs: ms } : item,
    );
  });
}

/**
 * Effective `send_outcomes` rows across the append-only send ledger.
 *
 * Delegates pointer validation and missing/invalid-pointer fallback to
 * `selectEffectiveSendOutcomes` so Fit, `sentPages`, `same-postings`,
 * `found-jobs`, and Apply resolve identical effective outcomes.
 *
 * Cached per `sendLedgerRevision` (returning fresh arrays of frozen entries)
 * so hot Fit/Apply loops avoid re-scanning and re-parsing `send_outcomes` +
 * `send_keys` when the ledger has not changed. Those two tables are all this
 * reads, so an application saving its form progress leaves the entries in
 * place, and what later readers derived from each entry with them.
 */
export function effectiveLedgerOutcomes(
  sql: Statements,
  jobId?: number | string,
): EffectiveLedgerOutcome[] {
  const version = sendLedgerRevision(sql);
  if (version === undefined) {
    return [...computeEffectiveLedgerOutcomes(sql, jobId)];
  }
  let cache = effectiveLedgerCaches.get(sql);
  if (!cache || cache.revision !== version) {
    cache = { revision: version, all: null, byJobId: new Map() };
    effectiveLedgerCaches.set(sql, cache);
  }
  if (jobId === undefined) {
    if (cache.all === null) {
      const all = withApplicationSnapshot(sql, () =>
        computeEffectiveLedgerOutcomes(sql),
      );
      const byJobId = new Map<string, EffectiveLedgerOutcome[]>();
      for (const item of all) {
        const list = byJobId.get(item.jobId);
        if (list) list.push(item);
        else byJobId.set(item.jobId, [item]);
      }
      cache.all = all;
      cache.byJobId = byJobId;
    }
    return [...cache.all];
  }
  const jobKey = String(jobId);
  if (cache.all !== null) {
    return [...(cache.byJobId.get(jobKey) ?? [])];
  }
  const cachedForJob = cache.byJobId.get(jobKey);
  if (cachedForJob !== undefined) {
    return [...cachedForJob];
  }
  const computed = withApplicationSnapshot(sql, () =>
    computeEffectiveLedgerOutcomes(sql, jobKey),
  );
  cache.byJobId.set(jobKey, computed);
  return [...computed];
}

/**
 * Effective `send_outcomes` rows whose current ledger outcome is `submitted`.
 */
export function effectiveSubmittedLedgerOutcomes(
  sql: Statements,
  jobId?: number | string,
): EffectiveLedgerOutcome[] {
  return effectiveLedgerOutcomes(sql, jobId).filter(
    (row) => row.outcome === "submitted",
  );
}

function trackChanges(
  table: string,
  columns: string,
  counter = "sent_posting",
): string {
  return ["INSERT", "DELETE", "UPDATE"]
    .map((event) => {
      // UPDATE OF matches the spelling in SET, including when the rowid
      // is also an INTEGER PRIMARY KEY (applications and their details).
      const action =
        event === "UPDATE"
          ? `UPDATE OF ${columns}, rowid, _rowid_, oid`
          : event;
      return `CREATE TEMP TRIGGER IF NOT EXISTS ${counter}_${table}_${event}
        AFTER ${action} ON main.${table}
        BEGIN UPDATE ${counter}_revision SET revision = total_changes() + 1; END;`;
    })
    .join("\n");
}

/**
 * Track same-connection changes, including direct SQL and nested writes.
 * The TEMP row rolls back with the write. total_changes() keeps advancing
 * across rollbacks, so a later write cannot reuse an abandoned revision.
 * PRAGMA data_version covers commits from other connections. Install with
 * the schema so Reset also replaces the revision and the dropped triggers.
 *
 * `send_ledger_revision` moves only with the ledger's own two tables. It is
 * created and reset here with `sent_posting_revision`, never apart from it.
 */
export const SENT_POSTING_INDEX_SCHEMA = `
  CREATE TEMP TABLE IF NOT EXISTS sent_posting_revision(revision INTEGER NOT NULL);
  DELETE FROM temp.sent_posting_revision;
  INSERT INTO temp.sent_posting_revision VALUES (total_changes() + 1);
  CREATE TEMP TABLE IF NOT EXISTS send_ledger_revision(revision INTEGER NOT NULL);
  DELETE FROM temp.send_ledger_revision;
  INSERT INTO temp.send_ledger_revision VALUES (total_changes() + 1);
  ${trackChanges("applications", "id, job_id, state, attempt, submitted_at, submission_outcome_json")}
  ${trackChanges("application_details", "application_id, execution_json, review_json")}
  ${trackChanges("send_outcomes", "id, job_id, value")}
  ${trackChanges("send_keys", "idempotency_key, preflight_id, value")}
  ${trackChanges("send_outcomes", "id, job_id, value", "send_ledger")}
  ${trackChanges("send_keys", "idempotency_key, preflight_id, value", "send_ledger")}
`;

interface SentPostingIndex {
  revision: string;
  jobsByUrl: Map<string, Set<number>>;
  pagesByJob: Map<number, Set<string>>;
}

const indexes = new WeakMap<Statements, SentPostingIndex>();

export function sentPostingRevision(sql: Statements): string | undefined {
  // Raw connections have no TEMP triggers. Read through without caching.
  if (
    !indexes.has(sql) &&
    !effectiveLedgerCaches.has(sql) &&
    !sql(
      "SELECT 1 FROM sqlite_temp_master WHERE type='table' AND name='sent_posting_revision'",
    ).get()
  )
    return undefined;
  const row = sql(`SELECT revision || ':' || data_version AS version
    FROM temp.sent_posting_revision, pragma_data_version`).get();
  return row && String(row.version);
}

/**
 * Moves when `send_outcomes` or `send_keys` change on this connection, or
 * when any other connection commits. Undefined on a raw connection, as
 * `sentPostingRevision` is.
 */
function sendLedgerRevision(sql: Statements): string | undefined {
  if (sentPostingRevision(sql) === undefined) return undefined;
  const row = sql(`SELECT revision || ':' || data_version AS version
    FROM temp.send_ledger_revision, pragma_data_version`).get();
  return row && String(row.version);
}

/** Where one record says it was sent, and the pages it went through, normalized. */
interface SentAddresses {
  url: string | null;
  pages: readonly string[];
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
