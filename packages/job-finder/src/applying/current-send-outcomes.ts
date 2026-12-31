import {
  selectEffectiveSendOutcomes,
  submissionOutcomeOrder,
  type SendGuards,
  type SendKeyPointerForSelection,
  type SendOutcomeForSelection,
} from "@nestor/db/job-store";

type CurrentSendOutcomeCandidate = {
  id?: string;
  jobId?: string;
  outcome?: string;
  idempotencyKey?: string | null;
  preflightId?: string | null;
  attemptedAt?: string | null;
  verifiedAt?: string | null;
  evidence?: readonly { observedAt?: string | null }[];
};

/**
 * Read the effective outcome of each consumed send call using the same shared
 * `selectEffectiveSendOutcomes` rule as Fit and `sent-postings.ts`.
 *
 * When a `send_keys` pointer matches and resolves cleanly, only that pointed
 * outcome is active; when no `send_keys` row exists or its pointer is absent,
 * dangling, or mismatched, falls back to the latest timestamped outcome per
 * `(jobId, fallback key)` so legacy outcomes are never dropped.
 */
export async function currentSendOutcomes<
  T extends CurrentSendOutcomeCandidate,
>(
  repository: Pick<SendGuards, "getSubmissionIdempotencyRecord"> &
    Partial<Pick<SendGuards, "listSubmissionIdempotencyRecords">>,
  outcomes: readonly T[],
): Promise<T[]> {
  if (outcomes.length === 0) return [];

  const uniqueKeys = new Set<string>();
  for (const item of outcomes) {
    if (typeof item.idempotencyKey === "string" && item.idempotencyKey.trim()) {
      uniqueKeys.add(item.idempotencyKey.trim());
    }
  }

  const keyPointers: SendKeyPointerForSelection[] = [];
  await Promise.all(
    [...uniqueKeys].map(async (idempotencyKey) => {
      const record =
        await repository.getSubmissionIdempotencyRecord(idempotencyKey);
      if (!record) return;
      keyPointers.push({
        idempotencyKey: record.idempotencyKey ?? idempotencyKey,
        preflightId: record.preflightId ?? null,
        outcomeId: record.outcomeId,
        outcome: record.outcome,
      });
    }),
  );

  // Match SQLite's secondary preflight lookup for legacy keys. Only ask
  // for missing keys, using the unique preflight_id index.
  if (repository.listSubmissionIdempotencyRecords) {
    const found = new Set(keyPointers.map((key) => key.idempotencyKey));
    const missing = new Set<string>();
    for (const item of outcomes) {
      const preflightId = item.preflightId?.trim();
      if (preflightId && !found.has(item.idempotencyKey?.trim()))
        missing.add(preflightId);
    }
    for (const preflightId of missing) {
      const records = await repository.listSubmissionIdempotencyRecords({
        preflightId,
      });
      keyPointers.push(...records);
    }
  }

  const { passthroughIndices, selectable } = prepareOutcomeSelection(outcomes);
  const selected = selectEffectiveSendOutcomes(selectable, keyPointers);
  const keptIndices = new Set<number>(passthroughIndices);
  for (const entry of selected) {
    keptIndices.add(entry.index);
  }
  return outcomes.filter((_item, index) => keptIndices.has(index));
}

function prepareOutcomeSelection<T extends CurrentSendOutcomeCandidate>(
  outcomes: readonly T[],
) {
  const passthroughIndices = new Set<number>();
  const selectable: SendOutcomeForSelection<{ item: T; index: number }>[] = [];
  for (const [index, item] of outcomes.entries()) {
    const id = typeof item.id === "string" ? item.id.trim() : "";
    const outcome = typeof item.outcome === "string" ? item.outcome.trim() : "";
    if (!id || !outcome) {
      passthroughIndices.add(index);
      continue;
    }
    selectable.push({
      id,
      jobId: typeof item.jobId === "string" ? item.jobId : "",
      outcome,
      idempotencyKey: item.idempotencyKey ?? null,
      preflightId: item.preflightId ?? null,
      attemptedAt: item.attemptedAt ?? null,
      verifiedAt: item.verifiedAt ?? null,
      rowOrder: submissionOutcomeOrder(item) ?? index,
      ...(item.evidence ? { evidence: item.evidence } : {}),
      item: { item, index },
    });
  }

  return { passthroughIndices, selectable };
}
