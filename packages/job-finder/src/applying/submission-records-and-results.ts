import type { SendGuards } from "@nestor/db/job-store";
import {
  SubmissionArmedMarkerSchema,
  SubmissionOutcomeRecordSchema,
  type ApplicationAuthorityDecisionPolicyIdentity,
  type ApplicationAutomationMode,
  type Sha256Hex,
  type SubmissionAnswerSnapshotIdentity,
  type SubmissionExecutionGrant,
  type SubmissionFinalControlIdentity,
  type SubmissionIdempotencyRecord,
  type SubmissionObservationIdentity,
  type SubmissionOutcomeEvidenceEntry,
  type SubmissionOutcomeRecord,
  type SubmissionOutcomeRetryEligibility,
  type SubmissionPreflightRecord,
} from "@nestor/contracts";

/**
 * Policy and answer snapshot identities carried alongside a submission attempt.
 * Legacy mandatoryStops stays empty under ADR 0079.
 */
export interface CurrentApplicationSubmissionPolicyFacts {
  policy: ApplicationAuthorityDecisionPolicyIdentity | null;
  answers: SubmissionAnswerSnapshotIdentity;
  mandatoryStops: readonly { readonly code: string }[];
}

/** Exact immutable execution binding handed to the submission executor. */
export interface AuthorizedApplicationSubmission {
  status: "authorized";
  mode: ApplicationAutomationMode;
  preflightId: string;
  idempotencyKey: string;
  runId: string;
  jobId: string;
  resultId: string;
  applicationRecordId: string;
  authorityEnvelopeId: string;
  authorityRevision: number;
}

/**
 * The authority methods required by this synthetic slice. Keeping this
 * narrower than the send guards makes it impossible for the executor to
 * reach unrelated workspace state and documents the persistence boundary.
 */
export type SyntheticSubmissionAuthorityRepository = Pick<
  SendGuards,
  | "commitSubmissionPreflight"
  | "getApplicationAuthorityEnvelope"
  | "getSubmissionPreflightRecord"
  | "getSubmissionExecutionGrant"
  | "listSubmissionExecutionGrants"
  | "commitSubmissionExecutionGrant"
  | "getSubmissionIdempotencyRecord"
  | "getSubmissionOutcomeRecord"
  | "authorizeAndArmSubmissionAttempt"
  | "commitSubmissionOutcome"
  | "resolveSubmissionOutcome"
  | "recoverArmedSubmissionAttempts"
>;

interface SyntheticSubmissionObservation {
  origin: string;
  formObservation: SubmissionObservationIdentity;
  resumeSha256: Sha256Hex;
  answers: SubmissionAnswerSnapshotIdentity;
  finalControl: SubmissionFinalControlIdentity;
  remainingRunCapacity: number;
  currentPolicyFacts: CurrentApplicationSubmissionPolicyFacts;
}

/**
 * A synthetic executor has no page, browser, credentials, or navigation
 * primitive. It receives only the immutable binding that a future browser
 * hands implementation will consume. Its result is deliberately small so
 * malformed or unverifiable reports fail closed in the orchestrator.
 */
interface SyntheticSubmissionExecutorInput {
  authorization: AuthorizedApplicationSubmission;
  preflight: SubmissionPreflightRecord;
  now: string;
}

export type SyntheticSubmissionExecutorResult = {
  browserAction?: SubmissionOutcomeRecord["browserAction"];
} & (
  | {
      outcome: "submitted";
      verifiedAt: string;
      evidence: readonly SubmissionOutcomeEvidenceEntry[];
    }
  | {
      outcome: "not_submitted";
      evidence?: readonly SubmissionOutcomeEvidenceEntry[];
      retry: SubmissionOutcomeRetryEligibility;
    }
  | {
      outcome: "outcome_uncertain";
      evidence?: readonly SubmissionOutcomeEvidenceEntry[];
    }
);

export interface SyntheticSubmissionExecutor {
  execute(
    input: SyntheticSubmissionExecutorInput,
  ): Promise<SyntheticSubmissionExecutorResult>;
}

export interface RunSyntheticApplicationSubmissionInput {
  repository: SyntheticSubmissionAuthorityRepository;
  preflight: SubmissionPreflightRecord;
  savedMode: ApplicationAutomationMode;
  jobId: string;
  campaignId: string | null;
  observation: SyntheticSubmissionObservation;
  now: string;
  executionGrantId?: string | null;
  /**
   * The person pressed Send on an "Ask before sending" application. That
   * press is the confirmation the mode asks for; it becomes the execution
   * grant, issued here right after the preflight it must bind to exists.
   */
  personConfirmation?: { grantedAt: string; expiresAt: string } | null;
  executor: SyntheticSubmissionExecutor;
}

type SyntheticSubmissionOrchestratorBlockReason =
  | "preflight_conflict"
  | "authority_missing"
  | "preflight_missing"
  | "preflight_changed"
  | "origin_not_allowed"
  | "idempotency_missing"
  | "idempotency_lineage_mismatch"
  | "execution_grant_missing"
  | "execution_grant_stale"
  | "immediate_recheck_failed"
  | "arm_rejected"
  | "outcome_commit_failed";

type SyntheticSubmissionBlockedResult = {
  status: "blocked";
  reason: SyntheticSubmissionOrchestratorBlockReason;
  detail: string;
  decision: null;
  preflight: SubmissionPreflightRecord | null;
  idempotency: SubmissionIdempotencyRecord | null;
  executionGrant: SubmissionExecutionGrant | null;
};

type SyntheticSubmissionRecordedNotSubmittedResult = {
  status: "recorded_not_submitted";
  authorization: AuthorizedApplicationSubmission;
  outcome: SubmissionOutcomeRecord;
  executionGrant: SubmissionExecutionGrant | null;
};

type SyntheticSubmissionSubmittedResult = {
  status: "submitted";
  authorization: AuthorizedApplicationSubmission;
  outcome: SubmissionOutcomeRecord;
  executionGrant: SubmissionExecutionGrant | null;
};

export type SyntheticSubmissionUncertainResult = {
  status: "outcome_uncertain";
  authorization: AuthorizedApplicationSubmission;
  outcome: SubmissionOutcomeRecord;
  executionGrant: SubmissionExecutionGrant | null;
  cause:
    | "executor_reported_uncertain"
    | "executor_error"
    | "invalid_executor_result"
    | "post_arm_recheck_failed"
    | "outcome_commit_failed";
};

type SyntheticSubmissionRecoveryNeededResult = {
  status: "recovery_needed";
  authorization: AuthorizedApplicationSubmission | null;
  outcome: SubmissionOutcomeRecord | null;
  executionGrant: SubmissionExecutionGrant | null;
  idempotency: SubmissionIdempotencyRecord | null;
  cause: "recovery_rejected" | "unsupported_durable_outcome";
  detail: string;
};

export type SyntheticSubmissionOrchestrationResult =
  | SyntheticSubmissionBlockedResult
  | SyntheticSubmissionSubmittedResult
  | SyntheticSubmissionRecordedNotSubmittedResult
  | SyntheticSubmissionUncertainResult
  | SyntheticSubmissionRecoveryNeededResult;

export function blockedResult(input: {
  reason: SyntheticSubmissionOrchestratorBlockReason;
  detail: string;
  preflight?: SubmissionPreflightRecord | null;
  idempotency?: SubmissionIdempotencyRecord | null;
  executionGrant?: SubmissionExecutionGrant | null;
}): SyntheticSubmissionBlockedResult {
  return {
    status: "blocked",
    reason: input.reason,
    detail: input.detail,
    decision: null,
    preflight: input.preflight ?? null,
    idempotency: input.idempotency ?? null,
    executionGrant: input.executionGrant ?? null,
  };
}

export function buildArmedMarker(
  preflight: SubmissionPreflightRecord,
  armedAt: string,
) {
  return SubmissionArmedMarkerSchema.parse({
    id: `armed_${preflight.id}`,
    idempotencyKey: preflight.idempotencyKey,
    preflightId: preflight.id,
    authorityEnvelopeId: preflight.authorityEnvelopeId,
    authorityRevision: preflight.authorityRevision,
    runId: preflight.runId,
    jobId: preflight.jobId,
    resultId: preflight.resultId,
    applicationRecordId: preflight.applicationRecordId,
    armedAt,
  });
}

export function buildOutcome(
  preflight: SubmissionPreflightRecord,
  authorization: AuthorizedApplicationSubmission,
  now: string,
  executorResult: SyntheticSubmissionExecutorResult,
): SubmissionOutcomeRecord {
  if (executorResult.outcome === "submitted") {
    return SubmissionOutcomeRecordSchema.parse({
      id: `outcome_${preflight.id}`,
      preflightId: authorization.preflightId,
      idempotencyKey: authorization.idempotencyKey,
      authorityEnvelopeId: authorization.authorityEnvelopeId,
      authorityRevision: authorization.authorityRevision,
      runId: authorization.runId,
      jobId: authorization.jobId,
      resultId: authorization.resultId,
      applicationRecordId: authorization.applicationRecordId,
      attemptedAt: now,
      verifiedAt: executorResult.verifiedAt,
      evidence: [...executorResult.evidence],
      ...(executorResult.browserAction
        ? { browserAction: executorResult.browserAction }
        : {}),
      retry: { eligible: false, blockReason: "submission_confirmed" },
      outcome: "submitted",
    });
  }

  if (executorResult.outcome === "not_submitted") {
    return SubmissionOutcomeRecordSchema.parse({
      id: `outcome_${preflight.id}`,
      preflightId: authorization.preflightId,
      idempotencyKey: authorization.idempotencyKey,
      authorityEnvelopeId: authorization.authorityEnvelopeId,
      authorityRevision: authorization.authorityRevision,
      runId: authorization.runId,
      jobId: authorization.jobId,
      resultId: authorization.resultId,
      applicationRecordId: authorization.applicationRecordId,
      attemptedAt: now,
      verifiedAt: null,
      evidence: [...(executorResult.evidence ?? [])],
      ...(executorResult.browserAction
        ? { browserAction: executorResult.browserAction }
        : {}),
      retry: executorResult.retry,
      outcome: "not_submitted",
    });
  }

  return SubmissionOutcomeRecordSchema.parse({
    id: `outcome_${preflight.id}`,
    preflightId: authorization.preflightId,
    idempotencyKey: authorization.idempotencyKey,
    authorityEnvelopeId: authorization.authorityEnvelopeId,
    authorityRevision: authorization.authorityRevision,
    runId: authorization.runId,
    jobId: authorization.jobId,
    resultId: authorization.resultId,
    applicationRecordId: authorization.applicationRecordId,
    attemptedAt: now,
    verifiedAt: null,
    evidence: [...(executorResult.evidence ?? [])],
    ...(executorResult.browserAction
      ? { browserAction: executorResult.browserAction }
      : {}),
    retry: { eligible: false, blockReason: "outcome_uncertain" },
    outcome: "outcome_uncertain",
  });
}

export function buildUncertainOutcome(
  preflight: SubmissionPreflightRecord,
  authorization: AuthorizedApplicationSubmission,
  now: string,
): SubmissionOutcomeRecord {
  return SubmissionOutcomeRecordSchema.parse({
    id: `outcome_${preflight.id}`,
    preflightId: authorization.preflightId,
    idempotencyKey: authorization.idempotencyKey,
    authorityEnvelopeId: authorization.authorityEnvelopeId,
    authorityRevision: authorization.authorityRevision,
    runId: authorization.runId,
    jobId: authorization.jobId,
    resultId: authorization.resultId,
    applicationRecordId: authorization.applicationRecordId,
    outcome: "outcome_uncertain",
    attemptedAt: now,
    verifiedAt: null,
    evidence: [],
    retry: { eligible: false, blockReason: "outcome_uncertain" },
  });
}

export function recoveryNeededResult(input: {
  authorization?: AuthorizedApplicationSubmission | null;
  outcome?: SubmissionOutcomeRecord | null;
  executionGrant?: SubmissionExecutionGrant | null;
  idempotency?: SubmissionIdempotencyRecord | null;
  cause?: "recovery_rejected" | "unsupported_durable_outcome";
  detail: string;
}): SyntheticSubmissionRecoveryNeededResult {
  return {
    status: "recovery_needed",
    authorization: input.authorization ?? null,
    outcome: input.outcome ?? null,
    executionGrant: input.executionGrant ?? null,
    idempotency: input.idempotency ?? null,
    cause: input.cause ?? "recovery_rejected",
    detail: input.detail,
  };
}

export function resultFromOutcome(
  outcome: SubmissionOutcomeRecord,
  authorization: AuthorizedApplicationSubmission,
  executionGrant: SubmissionExecutionGrant | null,
  cause:
    | "executor_reported_uncertain"
    | "executor_error"
    | "invalid_executor_result"
    | "post_arm_recheck_failed"
    | "outcome_commit_failed"
    | null = null,
):
  | SyntheticSubmissionSubmittedResult
  | SyntheticSubmissionRecordedNotSubmittedResult
  | SyntheticSubmissionUncertainResult
  | SyntheticSubmissionRecoveryNeededResult {
  if (outcome.outcome === "submitted") {
    return {
      status: "submitted",
      authorization,
      outcome,
      executionGrant,
    };
  }

  if (outcome.outcome === "outcome_uncertain") {
    return {
      status: "outcome_uncertain",
      authorization,
      outcome,
      executionGrant,
      cause: cause ?? "executor_reported_uncertain",
    };
  }

  if (outcome.outcome === "not_submitted") {
    return {
      status: "recorded_not_submitted",
      authorization,
      outcome,
      executionGrant,
    };
  }

  return recoveryNeededResult({
    authorization,
    executionGrant,
    cause: "unsupported_durable_outcome",
    detail: "The durable record contains an unsupported outcome.",
  });
}
