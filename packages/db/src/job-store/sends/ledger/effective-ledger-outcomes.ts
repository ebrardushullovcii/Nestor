import { withApplicationSnapshot } from "../records/application-detail-journal";
import type { Statements } from "../../shared/statements";
import {
  confirmedSendTimestampMs,
  type SendOutcomeForSelection,
  type SendKeyPointerForSelection,
  trimmedNonEmpty,
  selectEffectiveSendOutcomes,
  type SendTimestampCandidate,
} from "./send-outcome-selection";
import { parse, type EffectiveLedgerOutcome } from "./send-outcome-types";
import {
  sendLedgerRevision,
  effectiveLedgerCaches,
} from "./send-ledger-revisions";

/**
 * Parses a canonical decimal integer job ID string (rejecting leading zeros
 * such as `"03"` so global ledger readers stay consistent with per-job
 * `WHERE job_id = String(id)` reads).
 */
export function parseCanonicalJobId(raw: string): number | null {
  const n = Number(raw);
  return Number.isSafeInteger(n) && String(n) === raw ? n : null;
}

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
