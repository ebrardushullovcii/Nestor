import { applicationIdentity } from "./application-identity";
import type { BrowserSessionRuntime } from "@nestor/browser-runtime";
import type { ApplicationRow } from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import { waitFor, type ApplicationStepResult } from "./application-step-runner";
import type { verifyApplicationPreparedResume } from "./prepared-resume-verification";

type TransferPriorApplicationPageInput = {
  row: ApplicationRow;
  sourceAttempt: number;
  applications: ApplicationStore;
  previous: NonNullable<
    ApplicationStepResult<ReturnType<typeof verifyApplicationPreparedResume>>
  >["previous"];
  browser: BrowserSessionRuntime;
  identity: ReturnType<typeof applicationIdentity>;
  current: (row: ApplicationRow) => boolean;
  signal: AbortSignal;
};

export function* transferPriorApplicationPage(
  state: TransferPriorApplicationPageInput,
) {
  const {
    row,
    sourceAttempt,
    applications,
    previous,
    browser,
    identity,
    current,
    signal,
  } = state;

  const sourceKey = applicationIdentity(row.id, sourceAttempt).resultId;
  const receipt = applications.getSubmissionReceipt(row.id);
  const supersededByNewerWork =
    previous !== null &&
    previous.attempt > sourceAttempt &&
    !["failed", "unsupported"].includes(previous.execution.state);
  if (
    receipt?.outcome === "submitted" ||
    previous?.execution.state === "submitted" ||
    supersededByNewerWork
  ) {
    applications.finishPreparation({
      id: row.id,
      attempt: row.attempt,
      state: "failed",
      error:
        "An earlier application page is still open and may have been sent. Check that page before continuing; Nestor has not opened or sent another application.",
    });
    return;
  }
  const transferred = yield* waitFor(
    browser
      .transferApplicationPageBinding?.(
        "target_site",
        sourceKey,
        identity.resultId,
      )
      .catch(() => false),
  );
  if (!current(row) || signal.aborted) return;
  const sourceStillLive =
    !transferred &&
    (yield* waitFor(
      browser.hasApplicationPageBinding?.("target_site", sourceKey),
    ));
  if (!current(row) || signal.aborted) return;
  return { sourceKey, transferred, sourceStillLive };
}
