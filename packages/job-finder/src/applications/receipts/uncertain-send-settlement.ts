import {
  SubmissionOutcomeRecordSchema,
  type SubmissionEvidenceDestination,
  type SubmissionOutcomeRecord,
} from "@nestor/contracts";
import type { SendGuards } from "@nestor/db/job-store";

import {
  buildSettlementReceipt,
  type SettlementReceiptDetails,
} from "./settlement-receipt";
import { currentSendOutcomes } from "../../applying/sending/current-send-outcomes";

type ListedSendOutcomeRecord = {
  id?: string;
  idempotencyKey?: string;
};

type SendSettlementReader = {
  listSubmissionOutcomeRecords?: (options?: {
    jobId?: string;
  }) => Promise<readonly ListedSendOutcomeRecord[]>;
  getSubmissionIdempotencyRecord?: SendGuards["getSubmissionIdempotencyRecord"];
  listSubmissionIdempotencyRecords?: SendGuards["listSubmissionIdempotencyRecords"];
};

type SendSettlementRepository = SendSettlementReader & {
  resolveSubmissionOutcome?: SendGuards["resolveSubmissionOutcome"];
  reviseKeylessSubmissionOutcome?: SendGuards["reviseKeylessSubmissionOutcome"];
};

export function isWaitingSendOutcome(
  outcome: SubmissionOutcomeRecord,
): boolean {
  return (
    outcome.outcome === "outcome_uncertain" &&
    outcome.browserAction?.reason === "awaiting_email_verification"
  );
}

/**
 * Select the highest-precedence send outcome across multiple keys for one
 * application: submitted > non-waiting outcome_uncertain > waiting
 * outcome_uncertain > not_submitted (newest within each band).
 */
export function selectPreferredSendOutcome(
  outcomes: readonly SubmissionOutcomeRecord[],
): SubmissionOutcomeRecord | null {
  if (outcomes.length === 0) return null;
  const newestFirst = [...outcomes].sort((a, b) =>
    b.attemptedAt.localeCompare(a.attemptedAt),
  );
  return (
    newestFirst.find((item) => item.outcome === "submitted") ??
    newestFirst.find(
      (item) =>
        item.outcome === "outcome_uncertain" && !isWaitingSendOutcome(item),
    ) ??
    newestFirst.find((item) => isWaitingSendOutcome(item)) ??
    newestFirst[0] ??
    null
  );
}

interface PartitionedApplicationSends {
  all: SubmissionOutcomeRecord[];
  submitted: SubmissionOutcomeRecord[];
  unsettled: SubmissionOutcomeRecord[];
  unsettledNonWaiting: SubmissionOutcomeRecord[];
  unsettledWaiting: SubmissionOutcomeRecord[];
  notSubmitted: SubmissionOutcomeRecord[];
  preferred: SubmissionOutcomeRecord | null;
}

/**
 * Partition all effective send outcomes belonging to one applicationRecordId,
 * merging any in-memory preparation outcomes not yet reflected in storage.
 */
export function partitionEffectiveApplicationSends(
  effectiveOutcomes: readonly unknown[],
  applicationRecordId: string,
  additionalByKey?: ReadonlyMap<string, SubmissionOutcomeRecord>,
): PartitionedApplicationSends {
  const byKey = new Map<string, SubmissionOutcomeRecord>();
  for (const entry of effectiveOutcomes) {
    const parsed = SubmissionOutcomeRecordSchema.safeParse(entry);
    if (
      !parsed.success ||
      parsed.data.applicationRecordId !== applicationRecordId
    ) {
      continue;
    }
    const existing = byKey.get(parsed.data.idempotencyKey);
    if (
      !existing ||
      parsed.data.attemptedAt.localeCompare(existing.attemptedAt) >= 0
    ) {
      byKey.set(parsed.data.idempotencyKey, parsed.data);
    }
  }
  if (additionalByKey) {
    for (const [key, record] of additionalByKey) {
      if (record.applicationRecordId !== applicationRecordId) continue;
      if (!byKey.has(key)) byKey.set(key, record);
    }
  }
  const all = [...byKey.values()].sort((a, b) =>
    b.attemptedAt.localeCompare(a.attemptedAt),
  );
  const submitted = all.filter((item) => item.outcome === "submitted");
  const unsettled = all.filter((item) => item.outcome === "outcome_uncertain");
  const unsettledWaiting = unsettled.filter((item) =>
    isWaitingSendOutcome(item),
  );
  const unsettledNonWaiting = unsettled.filter(
    (item) => !isWaitingSendOutcome(item),
  );
  const notSubmitted = all.filter((item) => item.outcome === "not_submitted");
  return {
    all,
    submitted,
    unsettled,
    unsettledNonWaiting,
    unsettledWaiting,
    notSubmitted,
    preferred: selectPreferredSendOutcome(all),
  };
}

/** Read and partition all effective send outcomes for one application. */
export async function readPartitionedApplicationSends(
  repository: SendSettlementReader,
  input: { jobId: string; applicationRecordId: string },
): Promise<PartitionedApplicationSends> {
  if (
    typeof repository.listSubmissionOutcomeRecords !== "function" ||
    typeof repository.getSubmissionIdempotencyRecord !== "function"
  ) {
    return partitionEffectiveApplicationSends([], input.applicationRecordId);
  }
  const effective = await currentSendOutcomes(
    {
      getSubmissionIdempotencyRecord:
        repository.getSubmissionIdempotencyRecord.bind(repository),
      ...(repository.listSubmissionIdempotencyRecords
        ? {
            listSubmissionIdempotencyRecords:
              repository.listSubmissionIdempotencyRecords.bind(repository),
          }
        : {}),
    },
    await repository.listSubmissionOutcomeRecords({ jobId: input.jobId }),
  );
  return partitionEffectiveApplicationSends(
    effective,
    input.applicationRecordId,
  );
}

/** List every effective unsettled outcome_uncertain record for an application. */
export async function listUnsettledApplicationSends(
  repository: SendSettlementReader,
  input: { jobId: string; applicationRecordId: string },
): Promise<SubmissionOutcomeRecord[]> {
  return (await readPartitionedApplicationSends(repository, input)).unsettled;
}

interface SettleAllUnsettledApplicationSendsInput extends SettlementReceiptDetails {
  repository: SendSettlementRepository;
  jobId: string;
  applicationRecordId: string;
  siblingNotSubmittedSummary?: string;
  destination: SubmissionEvidenceDestination | null;
  primarySendCallId?: string | null;
  excludeOutcomeIds?: ReadonlySet<string>;
  excludeSendCallIds?: ReadonlySet<string>;
  /** A receipt check can only settle sibling revisions it investigated. */
  expectedOutcomeIds?: ReadonlySet<string>;
  /**
   * Waiting OTP keys (`awaiting_email_verification`) are skipped by default so
   * settling a different uncertain key never overwrites an active OTP step.
   */
  includeWaiting?: boolean;
  now?: string;
  onRecorded?: (
    receipt: SubmissionOutcomeRecord,
    previous: SubmissionOutcomeRecord,
  ) => void;
}

interface SettleAllUnsettledApplicationSendsResult {
  primaryOutcome: SubmissionOutcomeRecord | null;
  settledCount: number;
  targetCount: number;
  failedCount: number;
  allSettled: boolean;
  outcomes: SubmissionOutcomeRecord[];
  effectiveAfter: PartitionedApplicationSends;
}

/**
 * Settle effective unsettled non-waiting `outcome_uncertain` keys for one
 * application without overwriting active waiting OTP keys or replacing each
 * key's own destination URL.
 *
 * When resolving to "submitted" (or when an already-submitted sibling exists in
 * the effective ledger), at most ONE key is marked "submitted" and that
 * submitted receipt is always returned as `primaryOutcome` so callers never
 * fall back to a `not_submitted` sibling and downgrade an applied row.
 */
export async function settleAllUnsettledApplicationSends(
  input: SettleAllUnsettledApplicationSendsInput,
): Promise<SettleAllUnsettledApplicationSendsResult> {
  const emptyPartition = partitionEffectiveApplicationSends(
    [],
    input.applicationRecordId,
  );
  if (!canReadSettlement(input.repository)) {
    return {
      primaryOutcome: null,
      settledCount: 0,
      targetCount: 0,
      failedCount: 0,
      allSettled: true,
      outcomes: [],
      effectiveAfter: emptyPartition,
    };
  }
  const partitioned = await readPartitionedApplicationSends(input.repository, {
    jobId: input.jobId,
    applicationRecordId: input.applicationRecordId,
  });
  const { existingSubmitted, unsettled } = selectSettlementCandidates(
    input,
    partitioned,
  );
  if (unsettled.length === 0) {
    return {
      primaryOutcome: existingSubmitted,
      settledCount: 0,
      targetCount: 0,
      failedCount: 0,
      allSettled: true,
      outcomes: [],
      effectiveAfter: partitioned,
    };
  }

  const { primary, at, siblingSummary, targets } = orderSettlementTargets(
    input,
    existingSubmitted,
    unsettled,
  );
  const settledOutcomes: SubmissionOutcomeRecord[] = [];
  let failedCount = 0;

  for (const entry of targets) {
    if (primary && entry !== primary && !settledOutcomes.length) {
      failedCount += 1;
      continue;
    }
    const ledger = await input.repository.getSubmissionIdempotencyRecord(
      entry.idempotencyKey,
    );
    if (ledger && ledger.outcomeId !== entry.id) {
      failedCount += 1;
      continue;
    }
    if (
      (ledger &&
        typeof input.repository.resolveSubmissionOutcome !== "function") ||
      (!ledger &&
        typeof input.repository.reviseKeylessSubmissionOutcome !== "function")
    ) {
      failedCount += 1;
      continue;
    }
    const entryDestination = settlementDestination(entry, input);
    if (!entryDestination) {
      failedCount += 1;
      continue;
    }

    const { entryAt, receipt } = buildSettlementReceipt(input, entry, primary, {
      at,
      entryDestination,
      siblingSummary,
    });
    const recorded = ledger
      ? await input.repository.resolveSubmissionOutcome!({
          expectedOutcomeId: entry.id,
          expectedIdempotencyRevision: ledger.revision,
          revisedAt: entryAt,
          outcome: receipt,
        })
      : await input.repository.reviseKeylessSubmissionOutcome!({
          previousOutcome: entry,
          revisedAt: entryAt,
          outcome: receipt,
        });
    if (recorded.status === "recorded" || recorded.status === "duplicate") {
      const committed = recorded.outcome ?? receipt;
      settledOutcomes.push(committed);
      if (recorded.status === "recorded") {
        input.onRecorded?.(committed, entry);
      }
    } else {
      failedCount += 1;
    }
  }

  const effectiveAfter = await readPartitionedApplicationSends(
    input.repository,
    {
      jobId: input.jobId,
      applicationRecordId: input.applicationRecordId,
    },
  );
  return summarizeSettlement(
    effectiveAfter,
    existingSubmitted,
    settledOutcomes,
    {
      failedCount,
      unsettled,
    },
  );
}

function selectSettlementCandidates(
  input: SettleAllUnsettledApplicationSendsInput,
  partitioned: PartitionedApplicationSends,
) {
  const existingSubmitted = partitioned.submitted[0] ?? null;
  const candidatePool = input.includeWaiting
    ? partitioned.unsettled
    : partitioned.unsettledNonWaiting;
  const unsettled = candidatePool.filter(
    (entry) =>
      (!input.expectedOutcomeIds || input.expectedOutcomeIds.has(entry.id)) &&
      !input.excludeOutcomeIds?.has(entry.id) &&
      !input.excludeSendCallIds?.has(entry.idempotencyKey),
  );
  return { existingSubmitted, unsettled };
}

function orderSettlementTargets(
  input: SettleAllUnsettledApplicationSendsInput,
  existingSubmitted: SubmissionOutcomeRecord | null,
  unsettled: SubmissionOutcomeRecord[],
) {
  const primary =
    input.resolution === "submitted" && !existingSubmitted
      ? ((input.primarySendCallId
          ? unsettled.find(
              (entry) => entry.idempotencyKey === input.primarySendCallId,
            )
          : undefined) ?? unsettled[0]!)
      : null;

  const at = input.now ?? new Date().toISOString();
  const siblingSummary =
    input.siblingNotSubmittedSummary ??
    "Submission was confirmed under another send call for this posting; this earlier uncertain attempt did not separately submit.";
  // A sibling's non-submission depends on the primary confirmation. Write
  // that first even when the selected call is older. If its ledger revision
  // changed or the write failed, leave the other calls uncertain for retry.
  const targets = primary
    ? [primary, ...unsettled.filter((entry) => entry !== primary)]
    : unsettled;
  return { primary, at, siblingSummary, targets };
}

function settlementDestination(
  entry: SubmissionOutcomeRecord,
  input: SettleAllUnsettledApplicationSendsInput,
): SubmissionEvidenceDestination | null {
  // Preserve each key's own destination URL; only fall back to the caller's
  // destination when the earlier record has none.
  return entry.evidence[0]?.destination ?? input.destination ?? null;
}

function summarizeSettlement(
  effectiveAfter: PartitionedApplicationSends,
  existingSubmitted: SubmissionOutcomeRecord | null,
  settledOutcomes: SubmissionOutcomeRecord[],
  {
    failedCount,
    unsettled,
  }: {
    failedCount: number;
    unsettled: SubmissionOutcomeRecord[];
  },
): SettleAllUnsettledApplicationSendsResult {
  const primaryOutcome =
    existingSubmitted ??
    effectiveAfter.submitted[0] ??
    settledOutcomes.find((item) => item.outcome === "submitted") ??
    settledOutcomes[0] ??
    null;

  return {
    primaryOutcome,
    settledCount: settledOutcomes.length,
    targetCount: unsettled.length,
    failedCount,
    allSettled:
      failedCount === 0 && settledOutcomes.length === unsettled.length,
    outcomes: settledOutcomes,
    effectiveAfter,
  };
}

function canReadSettlement(
  repository: SendSettlementRepository,
): repository is SendSettlementRepository &
  Required<
    Pick<
      SendSettlementReader,
      "listSubmissionOutcomeRecords" | "getSubmissionIdempotencyRecord"
    >
  > {
  if (
    typeof repository.listSubmissionOutcomeRecords !== "function" ||
    typeof repository.getSubmissionIdempotencyRecord !== "function" ||
    (typeof repository.resolveSubmissionOutcome !== "function" &&
      typeof repository.reviseKeylessSubmissionOutcome !== "function")
  )
    return false;
  return true;
}
