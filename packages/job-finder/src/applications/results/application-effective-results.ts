import type { createModelUsageRecorder } from "@nestor/ai-providers";
import { parseReceiptAttemptNumber } from "../send-records/confirmed-submission-details";
import { partitionEffectiveApplicationSends } from "../receipts/uncertain-send-settlement";
import type { ApplicationRow } from "@nestor/contracts";
import { accumulateApplyUsage } from "../attempts/apply-usage";
import type { loadApplicationRunResume } from "../preparation/application-run-resume";
import type { loadApplicationRunSettings } from "../admission/application-run-settings";
import type { readApplicationRunHistory } from "../send-records/application-run-history";
import type { trackApplicationPresses } from "../run/application-run-press-tracking";
import type { readApplicationFinalResult } from "./application-final-result";

type ReadEffectiveApplicationResultInput = {
  readSendHistory: NonNullable<
    Awaited<ReturnType<typeof readApplicationRunHistory>>
  >["readSendHistory"];
  identity: NonNullable<
    Awaited<ReturnType<typeof loadApplicationRunSettings>>
  >["identity"];
  preparationSends: NonNullable<
    ReturnType<typeof trackApplicationPresses>
  >["preparationSends"];
  recordedSend: NonNullable<
    ReturnType<typeof readApplicationFinalResult>
  >["recordedSend"];
  row: ApplicationRow;
  previous: NonNullable<
    Awaited<ReturnType<typeof loadApplicationRunResume>>
  >["previous"];
  usageRecorder: ReturnType<typeof createModelUsageRecorder>;
  earlierAttemptProgress: NonNullable<
    Awaited<ReturnType<typeof readApplicationRunHistory>>
  >["earlierAttemptProgress"];
};

export async function readEffectiveApplicationResult(
  state: ReadEffectiveApplicationResultInput,
) {
  const {
    readSendHistory,
    identity,
    preparationSends,
    recordedSend,
    row,
    previous,
    usageRecorder,
    earlierAttemptProgress,
  } = state;

  // Inspect ALL effective send outcomes for this application before saving
  // work so a prior-attempt confirmation restores that attempt's resume and
  // envelope (keeping any newer attempt's draft archived separately) and
  // never hides an unsettled non-waiting outcome_uncertain key.
  const effectiveSends = partitionEffectiveApplicationSends(
    await readSendHistory(),
    identity.applicationRecordId,
    preparationSends,
  );
  const effectiveSubmitted =
    effectiveSends.submitted[0] ??
    (recordedSend?.outcome === "submitted" ? recordedSend : null);
  const effectiveUnsettledNonWaiting =
    effectiveSends.unsettledNonWaiting[0] ?? null;
  const effectiveSubmittedAttempt = effectiveSubmitted
    ? parseReceiptAttemptNumber(row.id, effectiveSubmitted.resultId)
    : null;
  const priorSubmittedAttempt =
    effectiveSubmittedAttempt !== null &&
    effectiveSubmittedAttempt < row.attempt
      ? effectiveSubmittedAttempt
      : null;
  const effectiveUnsettledAttempt = effectiveUnsettledNonWaiting
    ? parseReceiptAttemptNumber(row.id, effectiveUnsettledNonWaiting.resultId)
    : null;
  const hasCurrentAttemptSend = [...preparationSends.values()].some(
    (send) => send.resultId === identity.resultId,
  );
  const priorUncertainAttempt =
    !effectiveSubmitted &&
    effectiveUnsettledAttempt !== null &&
    effectiveUnsettledAttempt < row.attempt &&
    !hasCurrentAttemptSend
      ? effectiveUnsettledAttempt
      : null;
  const finalUsageTotals = accumulateApplyUsage(
    previous?.execution,
    usageRecorder.snapshot(),
    earlierAttemptProgress
      .filter(
        (entry) =>
          entry.attempt > (previous?.attempt ?? 0) &&
          entry.usage &&
          entry.usage.calls > 0,
      )
      .map((entry) => entry.usage!),
  );
  return {
    effectiveSubmitted,
    effectiveUnsettledNonWaiting,
    priorSubmittedAttempt,
    priorUncertainAttempt,
    finalUsageTotals,
  };
}
