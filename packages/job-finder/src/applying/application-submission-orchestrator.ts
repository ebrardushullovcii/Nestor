import type {
  SubmissionOutcomeRecord,
  SubmissionPreflightRecord,
} from "@nestor/contracts";
import {
  blockedResult,
  buildArmedMarker,
  buildOutcome,
  buildUncertainOutcome,
  recoveryNeededResult,
  resultFromOutcome,
  type AuthorizedApplicationSubmission,
  type RunSyntheticApplicationSubmissionInput,
  type SyntheticSubmissionAuthorityRepository,
  type SyntheticSubmissionOrchestrationResult,
  type SyntheticSubmissionUncertainResult,
} from "./submission-records-and-results";

const submissionTransitionTails = new WeakMap<
  object,
  Map<string, Promise<void>>
>();

/** Serialize every synthetic attempt sharing one repository and idempotency key. */
async function withSubmissionTransition<T>(
  repository: object,
  idempotencyKey: string,
  operation: () => Promise<T>,
): Promise<T> {
  let tails = submissionTransitionTails.get(repository);
  if (!tails) {
    tails = new Map<string, Promise<void>>();
    submissionTransitionTails.set(repository, tails);
  }

  const previous = tails.get(idempotencyKey) ?? Promise.resolve();
  let releaseCurrent!: () => void;
  const current = new Promise<void>((resolve) => {
    releaseCurrent = resolve;
  });
  const tail = previous.catch(() => undefined).then(() => current);
  tails.set(idempotencyKey, tail);

  await previous.catch(() => undefined);
  try {
    return await operation();
  } finally {
    releaseCurrent();
    if (tails.get(idempotencyKey) === tail) {
      tails.delete(idempotencyKey);
    }
  }
}

async function recoverOutcomeByPreflight(
  repository: SyntheticSubmissionAuthorityRepository,
  preflight: SubmissionPreflightRecord,
  now: string,
): Promise<
  | { status: "recovered"; outcome: SubmissionOutcomeRecord }
  | { status: "recovery_needed"; detail: string }
> {
  try {
    const recovered = await repository.recoverArmedSubmissionAttempts({
      now,
      idempotencyKey: preflight.idempotencyKey,
    });
    const recoveredForKey = recovered.find(
      (outcome) => outcome.idempotencyKey === preflight.idempotencyKey,
    );
    if (recoveredForKey) {
      return { status: "recovered", outcome: recoveredForKey };
    }

    const existing = await repository.getSubmissionOutcomeRecord(
      `outcome_${preflight.id}`,
    );
    if (existing) {
      return { status: "recovered", outcome: existing };
    }

    return {
      status: "recovery_needed",
      detail:
        "Durable recovery completed without producing an outcome for the armed attempt; no executor call is permitted.",
    };
  } catch {
    return {
      status: "recovery_needed",
      detail:
        "Durable recovery was rejected or unavailable for the armed attempt; no executor call is permitted.",
    };
  }
}

/**
 * Persists a send intent before executing one call. Reconnecting callers get
 * the durable outcome instead of another execution. Legacy record names remain
 * readable; authority, grant, and page-readiness checks are superseded by ADR 0079.
 */
export async function runSyntheticApplicationSubmission(
  input: RunSyntheticApplicationSubmissionInput,
): Promise<SyntheticSubmissionOrchestrationResult> {
  return withSubmissionTransition(
    input.repository,
    input.preflight.idempotencyKey,
    async () => {
      const authorization: AuthorizedApplicationSubmission = {
        status: "authorized",
        mode: input.savedMode,
        preflightId: input.preflight.id,
        idempotencyKey: input.preflight.idempotencyKey,
        runId: input.preflight.runId,
        jobId: input.preflight.jobId,
        resultId: input.preflight.resultId,
        applicationRecordId: input.preflight.applicationRecordId,
        authorityEnvelopeId: input.preflight.authorityEnvelopeId,
        authorityRevision: input.preflight.authorityRevision,
      };
      const previous = await input.repository.getSubmissionIdempotencyRecord(
        input.preflight.idempotencyKey,
      );
      if (previous && previous.status !== "available") {
        const existing = previous.outcomeId
          ? await input.repository.getSubmissionOutcomeRecord(
              previous.outcomeId,
            )
          : null;
        if (existing) return resultFromOutcome(existing, authorization, null);
        const recovery = await recoverOutcomeByPreflight(
          input.repository,
          input.preflight,
          input.now,
        );
        if (recovery.status === "recovered")
          return resultFromOutcome(recovery.outcome, authorization, null);
        return recoveryNeededResult({
          authorization,
          idempotency: previous,
          detail: recovery.detail,
        });
      }
      const commit = await input.repository.commitSubmissionPreflight(
        input.preflight,
      );
      if (commit.status === "conflict")
        return blockedResult({
          reason: "preflight_conflict",
          detail:
            "The send call ID is already recorded with different data. Read its ledger outcome; it was not replayed.",
        });
      const preflight = commit.preflight;
      const marker = buildArmedMarker(preflight, input.now);
      let armed: Awaited<
        ReturnType<
          SyntheticSubmissionAuthorityRepository["authorizeAndArmSubmissionAttempt"]
        >
      >;
      try {
        armed = await input.repository.authorizeAndArmSubmissionAttempt({
          preflight,
          marker,
          expectedIdempotencyRevision: commit.idempotency.revision,
          mode: input.savedMode,
          executionGrantId: null,
          now: input.now,
        });
      } catch {
        const recovery = await recoverOutcomeByPreflight(
          input.repository,
          preflight,
          input.now,
        );
        return recovery.status === "recovered"
          ? resultFromOutcome(recovery.outcome, authorization, null)
          : recoveryNeededResult({ authorization, detail: recovery.detail });
      }
      if (armed.status !== "armed") {
        const recovery = await recoverOutcomeByPreflight(
          input.repository,
          preflight,
          input.now,
        );
        if (recovery.status === "recovered")
          return resultFromOutcome(recovery.outcome, authorization, null);
        return recoveryNeededResult({ authorization, detail: recovery.detail });
      }
      let outcome: SubmissionOutcomeRecord;
      let cause: SyntheticSubmissionUncertainResult["cause"] =
        "executor_reported_uncertain";
      try {
        outcome = buildOutcome(
          preflight,
          authorization,
          input.now,
          await input.executor.execute({
            authorization,
            preflight,
            now: input.now,
          }),
        );
      } catch {
        cause = "executor_error";
        outcome = buildUncertainOutcome(preflight, authorization, input.now);
      }
      let recorded: Awaited<
        ReturnType<
          SyntheticSubmissionAuthorityRepository["commitSubmissionOutcome"]
        >
      >;
      try {
        recorded = await input.repository.commitSubmissionOutcome({
          outcome,
          expectedIdempotencyRevision: armed.idempotency.revision,
        });
      } catch {
        const recovery = await recoverOutcomeByPreflight(
          input.repository,
          preflight,
          input.now,
        );
        return recovery.status === "recovered"
          ? resultFromOutcome(
              recovery.outcome,
              authorization,
              null,
              "outcome_commit_failed",
            )
          : recoveryNeededResult({ authorization, detail: recovery.detail });
      }
      if (recorded.status === "recorded" || recorded.status === "duplicate")
        return resultFromOutcome(recorded.outcome, authorization, null, cause);
      return recoveryNeededResult({
        authorization,
        outcome,
        detail:
          "The send intent is durable but its outcome could not be saved. Do not replay this call; check the site first.",
      });
    },
  );
}
