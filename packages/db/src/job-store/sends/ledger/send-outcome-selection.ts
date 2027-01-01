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

export function trimmedNonEmpty(value: unknown): string | null {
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

export interface SendTimestampCandidate {
  id: string;
  outcome: string;
  attemptedAt?: string | null;
  verifiedAt?: string | null;
}
