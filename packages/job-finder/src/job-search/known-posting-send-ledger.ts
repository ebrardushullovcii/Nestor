import { type JobStore } from "@nestor/db/job-store";

function trimmedNonEmpty(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function parseJson(value: string | null): unknown {
  if (!value) return null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function latestOutcomeTimestampMs(parsed: {
  attemptedAt?: unknown;
  verifiedAt?: unknown;
  evidence?: unknown;
}): number {
  let maxMs = Number.NaN;
  const consider = (raw: unknown) => {
    if (typeof raw !== "string") return;
    const ms = Date.parse(raw);
    if (Number.isFinite(ms) && (!Number.isFinite(maxMs) || ms > maxMs)) {
      maxMs = ms;
    }
  };
  consider(parsed.attemptedAt);
  consider(parsed.verifiedAt);
  if (Array.isArray(parsed.evidence)) {
    for (const item of parsed.evidence) {
      if (item && typeof item === "object") {
        consider((item as { observedAt?: unknown }).observedAt);
      }
    }
  }
  return maxMs;
}

type ParsedOutcome = {
  rowOrder: number;
  id: string;
  jobId: string;
  outcome: string;
  idem: string | null;
  pf: string | null;
  tsMs: number;
};

type KeyPointer = {
  idempotencyKey: string;
  preflightId: string;
  outcomeId: string | null;
  outcome: string | null;
};

/**
 * Checks whether the append-only send ledger has an effective `submitted`
 * outcome for `jobId` (honoring `send_keys` pointers and latest-revision
 * fallback identically to `@nestor/db`'s `effectiveSubmittedLedgerOutcomes`).
 */
export function hasEffectiveSubmittedLedgerOutcome(
  store: JobStore,
  jobId: number,
): boolean {
  const rawOutcomes = store
    .sql(
      `SELECT rowid AS rowOrder, id, job_id AS jobId, value
       FROM send_outcomes
       WHERE job_id = ? AND json_valid(value)
       ORDER BY rowid ASC`,
    )
    .all(String(jobId)) as {
    rowOrder: number;
    id: string;
    jobId: string;
    value: string;
  }[];
  if (rawOutcomes.length === 0) return false;

  const { valid, byId } = parseLedgerOutcomes(rawOutcomes);
  if (valid.length === 0) return false;
  const { keysByIdem, keysByPf } = loadLedgerPointers(store, valid);
  const fallbackGroups = new Map<string, ParsedOutcome[]>();
  for (const entry of valid) {
    const idemKey = entry.idem ? keysByIdem.get(entry.idem) : undefined;
    const matchedKey =
      idemKey ?? (entry.pf ? keysByPf.get(entry.pf) : undefined);
    const matchedBy = idemKey ? "idem" : matchedKey ? "pf" : null;
    const target = matchedKey?.outcomeId
      ? byId.get(matchedKey.outcomeId)
      : undefined;
    if (ownsPointer(entry, matchedKey, target, matchedBy)) {
      if (
        entry.id === matchedKey.outcomeId &&
        entry.outcome === matchedKey.outcome &&
        entry.outcome === "submitted"
      ) {
        return true;
      }
      continue;
    }

    const fallbackKey = entry.idem
      ? `idem:${entry.idem}`
      : entry.pf
        ? `pf:${entry.pf}`
        : `id:${entry.id}`;
    const group = fallbackGroups.get(fallbackKey);
    if (group) group.push(entry);
    else fallbackGroups.set(fallbackKey, [entry]);
  }
  return hasSubmittedFallback(fallbackGroups);
}

function parseLedgerOutcomes(
  rawOutcomes: Array<{
    rowOrder: number;
    id: string;
    jobId: string;
    value: string;
  }>,
) {
  const valid: ParsedOutcome[] = [];
  const byId = new Map<string, ParsedOutcome>();
  for (const row of rawOutcomes) {
    const parsed = parseJson(row.value) as {
      outcome?: unknown;
      idempotencyKey?: unknown;
      preflightId?: unknown;
      attemptedAt?: unknown;
      verifiedAt?: unknown;
      evidence?: unknown;
    } | null;
    const outcome = trimmedNonEmpty(parsed?.outcome);
    if (!outcome) continue;
    const entry: ParsedOutcome = {
      rowOrder: row.rowOrder,
      id: row.id,
      jobId: row.jobId,
      outcome,
      idem: trimmedNonEmpty(parsed?.idempotencyKey),
      pf: trimmedNonEmpty(parsed?.preflightId),
      tsMs: parsed ? latestOutcomeTimestampMs(parsed) : Number.NaN,
    };
    valid.push(entry);
    if (!byId.has(entry.id)) byId.set(entry.id, entry);
  }
  return { valid, byId };
}

function loadLedgerPointers(store: JobStore, valid: ParsedOutcome[]) {
  const keysByIdem = new Map<string, KeyPointer>();
  const keysByPf = new Map<string, KeyPointer>();
  const keyLookup = store.sql(
    `SELECT idempotency_key AS idempotencyKey, preflight_id AS preflightId, value
     FROM send_keys
     WHERE (idempotency_key = ? OR preflight_id = ?) AND json_valid(value)`,
  );
  const queriedPairs = new Set<string>();
  for (const entry of valid) {
    const pairKey = `${entry.idem ?? ""}\0${entry.pf ?? ""}`;
    if (queriedPairs.has(pairKey)) continue;
    queriedPairs.add(pairKey);
    const keyRows = keyLookup.all(entry.idem ?? "", entry.pf ?? "") as {
      idempotencyKey: string;
      preflightId: string;
      value: string;
    }[];
    for (const row of keyRows) {
      const parsed = parseJson(row.value) as {
        outcomeId?: unknown;
        outcome?: unknown;
      } | null;
      const pointer: KeyPointer = {
        idempotencyKey: row.idempotencyKey,
        preflightId: row.preflightId,
        outcomeId: trimmedNonEmpty(parsed?.outcomeId),
        outcome: trimmedNonEmpty(parsed?.outcome),
      };
      if (!keysByIdem.has(pointer.idempotencyKey)) {
        keysByIdem.set(pointer.idempotencyKey, pointer);
      }
      if (!keysByPf.has(pointer.preflightId)) {
        keysByPf.set(pointer.preflightId, pointer);
      }
    }
  }
  return { keysByIdem, keysByPf };
}

function ownsPointer(
  entry: ParsedOutcome,
  matchedKey: KeyPointer | undefined,
  target: ParsedOutcome | undefined,
  matchedBy: "idem" | "pf" | null,
): matchedKey is KeyPointer {
  return (
    target !== undefined &&
    matchedKey !== undefined &&
    matchedKey.outcome !== null &&
    target.jobId === entry.jobId &&
    target.outcome === matchedKey.outcome &&
    ((matchedBy === "idem" &&
      target.idem !== null &&
      target.idem === matchedKey.idempotencyKey) ||
      (matchedBy === "pf" &&
        target.pf !== null &&
        target.pf === matchedKey.preflightId))
  );
}

function hasSubmittedFallback(
  fallbackGroups: Map<string, ParsedOutcome[]>,
): boolean {
  for (const group of fallbackGroups.values()) {
    let best = group[0]!;
    for (let i = 1; i < group.length; i += 1) {
      const candidate = group[i]!;
      const bestHasTs = Number.isFinite(best.tsMs);
      const candHasTs = Number.isFinite(candidate.tsMs);
      let candidateWins = false;
      if (candHasTs && !bestHasTs) {
        candidateWins = true;
      } else if (candHasTs && bestHasTs && candidate.tsMs !== best.tsMs) {
        candidateWins = candidate.tsMs > best.tsMs;
      } else {
        candidateWins = candidate.rowOrder > best.rowOrder;
      }
      if (candidateWins) best = candidate;
    }
    if (best.outcome === "submitted") return true;
  }
  return false;
}
