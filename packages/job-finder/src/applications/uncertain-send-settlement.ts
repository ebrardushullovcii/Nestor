import {
  ApplicationReviewCardSchema,
  SubmissionOutcomeRecordSchema,
  intendedAccountEmail,
  type ApplicationReviewAnswer,
  type ApplicationReviewCard,
  type CandidateProfile,
  type SubmissionEvidenceDestination,
  type SubmissionOutcomeRecord,
} from "@nestor/contracts";
import type { SendGuards } from "@nestor/db/job-store";
import { randomUUID } from "node:crypto";

import { currentSendOutcomes } from "../internal/current-send-outcomes";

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

interface SettleAllUnsettledApplicationSendsInput {
  repository: SendSettlementRepository;
  jobId: string;
  applicationRecordId: string;
  resolution: "submitted" | "not_submitted";
  evidenceKind: "operator_confirmation" | "employer_site_state";
  summary: string;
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
  browserActionReason?: "model_observed_outcome";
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
  if (
    typeof input.repository.listSubmissionOutcomeRecords !== "function" ||
    typeof input.repository.getSubmissionIdempotencyRecord !== "function" ||
    (typeof input.repository.resolveSubmissionOutcome !== "function" &&
      typeof input.repository.reviseKeylessSubmissionOutcome !== "function")
  ) {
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
  const settledOutcomes: SubmissionOutcomeRecord[] = [];
  let failedCount = 0;

  // A sibling's non-submission depends on the primary confirmation. Write
  // that first even when the selected call is older. If its ledger revision
  // changed or the write failed, leave the other calls uncertain for retry.
  const targets = primary
    ? [primary, ...unsettled.filter((entry) => entry !== primary)]
    : unsettled;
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

    // Preserve each key's own destination URL; only fall back to the caller's
    // destination when the earlier record has none.
    const entryDestination =
      entry.evidence[0]?.destination ?? input.destination ?? null;
    if (!entryDestination) {
      failedCount += 1;
      continue;
    }

    const entryFloorMs = [
      Date.parse(at),
      Date.parse(entry.attemptedAt),
      entry.verifiedAt ? Date.parse(entry.verifiedAt) : Number.NaN,
      ...entry.evidence.map((item) => Date.parse(item.observedAt)),
    ].reduce(
      (max, candidate) =>
        Number.isFinite(candidate) && candidate > max ? candidate : max,
      0,
    );
    const entryAt = new Date(entryFloorMs).toISOString();

    const entryOutcome: "submitted" | "not_submitted" =
      primary && entry.id === primary.id ? "submitted" : "not_submitted";
    const baseOutcomeId = entry.id.replace(/(?:_model_[0-9a-f-]+)+$/iu, "");
    const nextId =
      input.evidenceKind === "operator_confirmation"
        ? `outcome_${randomUUID()}`
        : `${baseOutcomeId || entry.id}_model_${randomUUID()}`;
    const receipt = SubmissionOutcomeRecordSchema.parse({
      ...entry,
      id: nextId,
      outcome: entryOutcome,
      verifiedAt: entryAt,
      evidence: [
        {
          id: `${input.evidenceKind === "operator_confirmation" ? "evidence" : "model"}_${randomUUID()}`,
          kind: input.evidenceKind,
          observedAt: entryAt,
          destination: entryDestination,
          artifactRefId: null,
          summary:
            entryOutcome === "submitted" || input.resolution === "not_submitted"
              ? input.summary
              : siblingSummary,
        },
      ],
      retry: {
        eligible: false,
        blockReason:
          entryOutcome === "submitted"
            ? "submission_confirmed"
            : "policy_decision",
      },
      ...(input.browserActionReason
        ? {
            browserAction: {
              ...entry.browserAction,
              reason: input.browserActionReason,
            },
          }
        : {}),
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

function leafLabel(question: string): string {
  const trimmed = question.trim();
  if (trimmed.includes("—")) return trimmed.split("—").at(-1)!.trim();
  return trimmed;
}

function reviewHasCandidateName(
  answers: readonly ApplicationReviewAnswer[],
): boolean {
  return answers.some((entry) => {
    const value = entry.answer.trim();
    if (!value) return false;
    const raw = (entry.question || entry.fieldKey || "").toLowerCase();
    const leaf = leafLabel(raw).toLowerCase();
    return (
      (/\b(?:full name|first name|your name|name|nombre|vorname|nachname)\b/u.test(
        leaf,
      ) ||
        /\bname\b.*\b(?:first|last|full)\b/u.test(raw)) &&
      !/company|employer|preferred|school|university|agency/u.test(leaf)
    );
  });
}

function reviewHasCandidateEmail(
  answers: readonly ApplicationReviewAnswer[],
): boolean {
  return answers.some((entry) => {
    const value = entry.answer.trim();
    if (!value || !value.includes("@")) return false;
    const leaf = leafLabel(
      entry.question || entry.fieldKey || "",
    ).toLowerCase();
    return /\b(?:e-?mail|correo)\b/u.test(leaf);
  });
}

/**
 * Supplement missing canonical candidate Name and Email from Profile on an
 * own_browser handoff reviewCard (e.g. when OAuth / account headers pre-filled
 * them without editable form inputs).
 */
export function supplementOwnBrowserIdentityAnswers(
  card: ApplicationReviewCard | null,
  profile: CandidateProfile,
  fallback: {
    siteLabel: string;
    pageUrl: string | null;
    preparedAt?: string;
  },
): ApplicationReviewCard | null {
  const existingAnswers = card?.answers ?? [];
  const canonicalName =
    profile.fullName?.trim() ||
    [profile.firstName?.trim(), profile.lastName?.trim()]
      .filter(Boolean)
      .join(" ") ||
    null;
  const canonicalEmail = intendedAccountEmail(profile);

  const supplemented: ApplicationReviewAnswer[] = [];
  if (canonicalName && !reviewHasCandidateName(existingAnswers)) {
    supplemented.push({
      fieldKey: "profile.fullName",
      control: "text",
      sourceId: "profile.fullName",
      question: "Full name",
      answer: canonicalName,
      source: "your profile",
      written: false,
      groundedIn: ["Profile full name"],
    });
  }
  if (canonicalEmail && !reviewHasCandidateEmail(existingAnswers)) {
    supplemented.push({
      fieldKey: "profile.email",
      control: "text",
      sourceId: "profile.email",
      question: "Email",
      answer: canonicalEmail,
      source: "your profile",
      written: false,
      groundedIn: ["Profile email"],
    });
  }
  if (supplemented.length === 0) return card;
  if (!card) {
    const safeUrl =
      fallback.pageUrl && URL.canParse(fallback.pageUrl)
        ? fallback.pageUrl
        : null;
    return ApplicationReviewCardSchema.parse({
      siteLabel: fallback.siteLabel,
      pageUrl: safeUrl,
      answers: supplemented,
      attachments: [],
      letter: null,
      waitingOnYou: [],
      preparedAt: fallback.preparedAt ?? new Date().toISOString(),
    });
  }
  return {
    ...card,
    answers: [...supplemented, ...card.answers],
  };
}
