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
};

type SendSettlementRepository = SendSettlementReader & {
  resolveSubmissionOutcome?: SendGuards["resolveSubmissionOutcome"];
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

/** List every effective unsettled outcome_uncertain record for an application. */
export async function listUnsettledApplicationSends(
  repository: SendSettlementReader,
  input: { jobId: string; applicationRecordId: string },
): Promise<SubmissionOutcomeRecord[]> {
  if (
    typeof repository.listSubmissionOutcomeRecords !== "function" ||
    typeof repository.getSubmissionIdempotencyRecord !== "function"
  ) {
    return [];
  }
  const effective = await currentSendOutcomes(
    {
      getSubmissionIdempotencyRecord:
        repository.getSubmissionIdempotencyRecord.bind(repository),
    },
    await repository.listSubmissionOutcomeRecords({ jobId: input.jobId }),
  );
  return partitionEffectiveApplicationSends(
    effective,
    input.applicationRecordId,
  ).unsettled;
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
  outcomes: SubmissionOutcomeRecord[];
}

/**
 * Settle EVERY effective unsettled outcome_uncertain key for one application so
 * no dangling uncertain key remains in the send ledger.
 *
 * When resolving to "submitted", at most ONE key is marked "submitted" (unless
 * another key is already "submitted"); every remaining unsettled key for the
 * same application resolves to "not_submitted" so duplicate submissions are
 * never fabricated.
 */
export async function settleAllUnsettledApplicationSends(
  input: SettleAllUnsettledApplicationSendsInput,
): Promise<SettleAllUnsettledApplicationSendsResult> {
  if (
    typeof input.repository.listSubmissionOutcomeRecords !== "function" ||
    typeof input.repository.getSubmissionIdempotencyRecord !== "function" ||
    typeof input.repository.resolveSubmissionOutcome !== "function"
  ) {
    return { primaryOutcome: null, settledCount: 0, outcomes: [] };
  }
  const effective = await currentSendOutcomes(
    {
      getSubmissionIdempotencyRecord:
        input.repository.getSubmissionIdempotencyRecord.bind(input.repository),
    },
    await input.repository.listSubmissionOutcomeRecords({ jobId: input.jobId }),
  );
  const partitioned = partitionEffectiveApplicationSends(
    effective,
    input.applicationRecordId,
  );
  const unsettled = partitioned.unsettled.filter(
    (entry) =>
      !input.excludeOutcomeIds?.has(entry.id) &&
      !input.excludeSendCallIds?.has(entry.idempotencyKey),
  );
  if (unsettled.length === 0) {
    return { primaryOutcome: null, settledCount: 0, outcomes: [] };
  }

  const alreadySubmitted = partitioned.submitted.length > 0;
  const primary =
    input.resolution === "submitted" && !alreadySubmitted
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

  for (const entry of unsettled) {
    const ledger = await input.repository.getSubmissionIdempotencyRecord(
      entry.idempotencyKey,
    );
    if (!ledger || ledger.outcomeId !== entry.id) continue;

    const entryDestination =
      input.destination ?? entry.evidence[0]?.destination ?? null;
    if (!entryDestination) continue;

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
      verifiedAt: at,
      evidence: [
        {
          id: `${input.evidenceKind === "operator_confirmation" ? "evidence" : "model"}_${randomUUID()}`,
          kind: input.evidenceKind,
          observedAt: at,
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
    const recorded = await input.repository.resolveSubmissionOutcome({
      expectedOutcomeId: entry.id,
      expectedIdempotencyRevision: ledger.revision,
      revisedAt: at,
      outcome: receipt,
    });
    if (recorded.status === "recorded" || recorded.status === "duplicate") {
      const committed = recorded.outcome ?? receipt;
      settledOutcomes.push(committed);
      if (recorded.status === "recorded") {
        input.onRecorded?.(committed, entry);
      }
    }
  }

  return {
    primaryOutcome:
      settledOutcomes.find((item) => item.outcome === "submitted") ??
      settledOutcomes[0] ??
      null,
    settledCount: settledOutcomes.length,
    outcomes: settledOutcomes,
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
