import type { applicationIdentity } from "./application-identity";
import { partitionEffectiveApplicationSends } from "./uncertain-send-settlement";
import type {
  CheckUncertainSendResult,
  SubmissionOutcomeRecord,
} from "@nestor/contracts";
import type { createApplyFormPreparer } from "../applying/agent-application-preparation";
import type { currentSendOutcomes } from "../applying/current-send-outcomes";
import type { ApplicationServiceDeps } from "./application-service-deps";
import { waitFor } from "./application-step-runner";

type LookupInvestigatedSendInput = {
  signal: AbortSignal;
  decision: Parameters<
    NonNullable<
      Parameters<typeof createApplyFormPreparer>[0]["recordSendOutcome"]
    >
  >[0];
  deps: ApplicationServiceDeps;
  identity: ReturnType<typeof applicationIdentity>;
  readSendHistory: () => ReturnType<typeof currentSendOutcomes>;
  earlierSend: SubmissionOutcomeRecord[];
  superseded: () => CheckUncertainSendResult | null;
  expectedOutcomeIds: Set<string>;
};

export function* lookupInvestigatedSend(state: LookupInvestigatedSendInput) {
  const {
    signal,
    decision,
    deps,
    identity,
    readSendHistory,
    earlierSend,
    superseded,
    expectedOutcomeIds,
  } = state;

  signal.throwIfAborted();
  if (decision.outcome === "waiting") {
    return {
      completed: {
        recorded: false,
        content:
          "Verification-only check cannot arm or continue a waiting verification step. Record confirmed, failed, or uncertain based on employer site and mailbox evidence.",
      },
    };
  }
  const repository = deps.authorityRepository;
  const reportedKey = `model_report_${identity.applicationRecordId}_${decision.sendCallId}`;
  let ledger =
    (yield* waitFor(
      repository.getSubmissionIdempotencyRecord(decision.sendCallId),
    )) ??
    (yield* waitFor(repository.getSubmissionIdempotencyRecord(reportedKey)));
  if (!ledger) {
    const partitioned = partitionEffectiveApplicationSends(
      yield* waitFor(readSendHistory()),
      identity.applicationRecordId,
    );
    const unsettled = partitioned.unsettled;
    if (unsettled.length > 1) {
      return {
        completed: {
          recorded: false,
          content: `Multiple unsettled send calls exist for this application (${unsettled.map((s) => `sendCallId=${s.idempotencyKey}`).join(", ")}). Call record_send_outcome with the exact sendCallId from the send ledger.`,
        },
      };
    }
    if (
      unsettled.length === 1 &&
      (decision.inferSendCallId || earlierSend.length === 1)
    ) {
      ledger = yield* waitFor(
        repository.getSubmissionIdempotencyRecord(unsettled[0]!.idempotencyKey),
      );
    } else if (
      decision.outcome === "confirmed" &&
      partitioned.submitted.length > 0 &&
      (decision.inferSendCallId || earlierSend.length === 1)
    ) {
      ledger = yield* waitFor(
        repository.getSubmissionIdempotencyRecord(
          partitioned.submitted[0]!.idempotencyKey,
        ),
      );
    }
  }
  const previous = ledger?.outcomeId
    ? yield* waitFor(repository.getSubmissionOutcomeRecord(ledger.outcomeId))
    : null;
  signal.throwIfAborted();
  if (superseded() || (previous && !expectedOutcomeIds.has(previous.id))) {
    return {
      completed: {
        recorded: false,
        content:
          "The application changed during this check. Leave the newer record in place and finish the check.",
      },
    };
  }
  return { repository, reportedKey, ledger, previous };
}
