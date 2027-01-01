import type { applicationIdentity } from "../application-identity";
import type { createApplyFormPreparer } from "../../applying/preparation/agent-application-preparation";
import type { ApplicationServiceDeps } from "../admission/application-service-deps";

export async function lookupPreparationSend(state: {
  identity: ReturnType<typeof applicationIdentity>;
  decision: Parameters<
    NonNullable<
      Parameters<typeof createApplyFormPreparer>[0]["recordSendOutcome"]
    >
  >[0];
  deps: ApplicationServiceDeps;
  readSendHistory: () => Promise<
    {
      id?: string;
      runId: string;
      attemptedAt: string;
      idempotencyKey: string;
      outcome: string;
    }[]
  >;
}) {
  const { identity, decision, deps, readSendHistory } = state;

  const reportedKey = `model_report_${identity.applicationRecordId}_${decision.sendCallId}`;
  const repository = deps.authorityRepository;
  const reportOutcomeId = `resolution_${reportedKey}`;
  let ledger =
    (await repository.getSubmissionIdempotencyRecord(decision.sendCallId)) ??
    (await repository.getSubmissionIdempotencyRecord(reportedKey));
  let inferredSend = false;
  let repeatedReport = false;
  if (!ledger && decision.inferSendCallId) {
    // A retry of this finish still refers to the same send after
    // the first report has resolved its uncertainty.
    const priorReport =
      await repository.getSubmissionOutcomeRecord(reportOutcomeId);
    let sendCallId = priorReport?.idempotencyKey;
    repeatedReport = priorReport !== null;
    if (!sendCallId) {
      const history = await readSendHistory();
      const unsettled = history.filter(
        (send) =>
          send.runId === identity.runId && send.outcome === "outcome_uncertain",
      );
      if (unsettled.length === 1) {
        sendCallId = unsettled[0]!.idempotencyKey;
      } else if (decision.outcome === "confirmed") {
        const alreadySubmitted = history.find(
          (send) =>
            send.runId === identity.runId && send.outcome === "submitted",
        );
        if (alreadySubmitted) {
          sendCallId = alreadySubmitted.idempotencyKey;
        }
      }
    }
    if (sendCallId) {
      ledger = await repository.getSubmissionIdempotencyRecord(sendCallId);
      inferredSend = true;
    }
  }
  if (!ledger && decision.outcome === "confirmed") {
    const alreadySubmitted = (await readSendHistory()).find(
      (send) => send.runId === identity.runId && send.outcome === "submitted",
    );
    if (alreadySubmitted) {
      ledger = await repository.getSubmissionIdempotencyRecord(
        alreadySubmitted.idempotencyKey,
      );
    }
  }
  const previous = ledger?.outcomeId
    ? await repository.getSubmissionOutcomeRecord(ledger.outcomeId)
    : null;
  return {
    reportedKey,
    repository,
    reportOutcomeId,
    ledger,
    inferredSend,
    repeatedReport,
    previous,
  };
}
