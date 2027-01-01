import type {
  SubmissionArmedMarker,
  SubmissionIdempotencyRecord,
  SubmissionOutcomeRecord,
  SubmissionPreflightRecord,
} from "@nestor/contracts";
import type { SendGuardState } from "../application-authority-repository-types";

export function sameValue(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

export function replaceById<T extends { id: string }>(
  values: T[],
  next: T,
): void {
  const index = values.findIndex((value) => value.id === next.id);
  if (index === -1) {
    values.push(next);
  } else {
    values[index] = next;
  }
}

export function matchesPreflightLineage(
  preflight: SubmissionPreflightRecord,
  value: Pick<
    SubmissionPreflightRecord,
    | "idempotencyKey"
    | "runId"
    | "jobId"
    | "resultId"
    | "applicationRecordId"
    | "authorityEnvelopeId"
    | "authorityRevision"
  >,
): boolean {
  return (
    preflight.idempotencyKey === value.idempotencyKey &&
    preflight.runId === value.runId &&
    preflight.jobId === value.jobId &&
    preflight.resultId === value.resultId &&
    preflight.applicationRecordId === value.applicationRecordId &&
    preflight.authorityEnvelopeId === value.authorityEnvelopeId &&
    preflight.authorityRevision === value.authorityRevision
  );
}

function matchesDecisionPolicyIdentity(
  expected: SubmissionPreflightRecord["decisionPolicy"],
  actual: SubmissionPreflightRecord["decisionPolicy"],
): boolean {
  if (expected === null || actual === null) {
    return expected === actual;
  }
  return (
    expected.version === actual.version &&
    expected.revision === actual.revision &&
    expected.digest === actual.digest
  );
}

export function matchesExactPreflight(
  expected: SubmissionPreflightRecord,
  actual: SubmissionPreflightRecord,
): boolean {
  return (
    expected.id === actual.id &&
    expected.idempotencyKey === actual.idempotencyKey &&
    expected.runId === actual.runId &&
    expected.jobId === actual.jobId &&
    expected.resultId === actual.resultId &&
    expected.applicationRecordId === actual.applicationRecordId &&
    expected.campaignId === actual.campaignId &&
    expected.origin === actual.origin &&
    expected.authorityEnvelopeId === actual.authorityEnvelopeId &&
    expected.authorityRevision === actual.authorityRevision &&
    matchesDecisionPolicyIdentity(
      expected.decisionPolicy,
      actual.decisionPolicy,
    ) &&
    expected.resumeSha256 === actual.resumeSha256 &&
    expected.remainingRunCapacityBefore === actual.remainingRunCapacityBefore &&
    expected.createdAt === actual.createdAt &&
    expected.formObservation.id === actual.formObservation.id &&
    expected.formObservation.revision === actual.formObservation.revision &&
    expected.formObservation.digest === actual.formObservation.digest &&
    expected.answers.revision === actual.answers.revision &&
    expected.answers.digest === actual.answers.digest &&
    expected.finalControl.signature === actual.finalControl.signature &&
    expected.finalControl.ref === actual.finalControl.ref
  );
}

/**
 * Canonicalize an origin for the transactional allowlist comparison. The
 * preflight schema already requires its stored origin to be canonical, while
 * envelope origins intentionally accept the broader user-editable form. A
 * failed parse is a deny rather than an exception so malformed persisted
 * authority data cannot widen the final-action gate.
 */
export function matchesMarkerLineage(
  marker: SubmissionArmedMarker,
  preflight: SubmissionPreflightRecord,
): boolean {
  return (
    marker.idempotencyKey === preflight.idempotencyKey &&
    marker.preflightId === preflight.id &&
    marker.runId === preflight.runId &&
    marker.jobId === preflight.jobId &&
    marker.resultId === preflight.resultId &&
    marker.applicationRecordId === preflight.applicationRecordId &&
    marker.authorityEnvelopeId === preflight.authorityEnvelopeId &&
    marker.authorityRevision === preflight.authorityRevision
  );
}

export function matchesIdempotencyLineage(
  idempotency: SubmissionIdempotencyRecord,
  preflight: SubmissionPreflightRecord,
): boolean {
  return (
    idempotency.preflightId === preflight.id &&
    matchesPreflightLineage(preflight, idempotency)
  );
}

export function hasAuthoritySubmissionLifecycle(
  state: SendGuardState,
  authorityEnvelopeId: string,
): boolean {
  return (
    state.submissionPreflights.some(
      (value) => value.authorityEnvelopeId === authorityEnvelopeId,
    ) ||
    state.submissionExecutionGrants.some(
      (value) => value.authorityEnvelopeId === authorityEnvelopeId,
    ) ||
    state.submissionIdempotencyRecords.some(
      (value) => value.authorityEnvelopeId === authorityEnvelopeId,
    ) ||
    state.submissionArmedMarkers.some(
      (value) => value.authorityEnvelopeId === authorityEnvelopeId,
    ) ||
    state.submissionOutcomeRecords.some(
      (value) => value.authorityEnvelopeId === authorityEnvelopeId,
    )
  );
}

export function matchesOutcomeLineage(
  idempotency: SubmissionIdempotencyRecord,
  outcome: SubmissionOutcomeRecord,
): boolean {
  return (
    idempotency.idempotencyKey === outcome.idempotencyKey &&
    idempotency.preflightId === outcome.preflightId &&
    idempotency.runId === outcome.runId &&
    idempotency.jobId === outcome.jobId &&
    idempotency.resultId === outcome.resultId &&
    idempotency.applicationRecordId === outcome.applicationRecordId &&
    idempotency.authorityEnvelopeId === outcome.authorityEnvelopeId &&
    idempotency.authorityRevision === outcome.authorityRevision
  );
}

export function sortById<T extends { id: string }>(values: readonly T[]): T[] {
  return [...values].sort((left, right) => left.id.localeCompare(right.id));
}

// History is publicly sorted by ID. Keep each listed receipt's relative
// append order for revision ties without adding fields to the strict DTO.
export const appendOrder = new WeakMap<object, number>();

export function submissionOutcomeOrder(record: object): number | undefined {
  return appendOrder.get(record);
}
