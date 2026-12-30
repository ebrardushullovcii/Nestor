import type { ApplicationContinuationPage } from "./application-continuation-page-state";
import type { BrowserSessionRuntime } from "@nestor/browser-runtime";
import type { ApplicationRow, JobDetail } from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import { sanitizeRecordedUrl } from "@nestor/core/run-trace";
import type { ApplicationServiceDeps } from "./application-service-deps";
import { accessEntryUrl } from "./application-handoff-entry";
import type { ApplicationStepResult } from "./application-step-runner";
import { findPriorApplicationPage } from "./application-page-search";
import { resumeApplicationAccessPage } from "./application-page-return";
import { checkPreparedApplicationPage } from "./prepared-page-probe";
import { transferPriorApplicationPage } from "./application-page-transfer";
import { findOlderApplicationPageAfterTransfer } from "./application-older-page";
import { recoverPriorApplicationPage } from "./application-page-recovery";
import { recordApplicationPageTransfer } from "./application-page-transfer-result";
import type { loadApplicationRunResume } from "./application-run-resume";
import type { loadApplicationRunSettings } from "./application-run-settings";

type ContinueApplicationPageInput = {
  previous: NonNullable<
    ApplicationStepResult<ReturnType<typeof loadApplicationRunResume>>
  >["previous"];
  applications: ApplicationStore;
  row: ApplicationRow;
  target: NonNullable<
    ApplicationStepResult<ReturnType<typeof loadApplicationRunSettings>>
  >["target"];
  job: JobDetail;
  reviewRefill: NonNullable<
    ApplicationStepResult<ReturnType<typeof loadApplicationRunSettings>>
  >["reviewRefill"];
  browser: BrowserSessionRuntime;
  current: (row: ApplicationRow) => boolean;
  signal: AbortSignal;
  identity: NonNullable<
    ApplicationStepResult<ReturnType<typeof loadApplicationRunSettings>>
  >["identity"];
  personSend: NonNullable<
    ApplicationStepResult<ReturnType<typeof loadApplicationRunSettings>>
  >["personSend"];
  deps: ApplicationServiceDeps;
  instructions: NonNullable<
    ApplicationStepResult<ReturnType<typeof loadApplicationRunSettings>>
  >["instructions"];
  preparedSnapshot: NonNullable<
    ApplicationStepResult<ReturnType<typeof loadApplicationRunResume>>
  >["preparedSnapshot"];
};

export function* continueApplicationPage(state: ContinueApplicationPageInput) {
  const {
    applications,
    row,
    target,
    job,
    reviewRefill,
    browser,
    current,
    signal,
    identity,
    personSend,
    deps,
    instructions,
    preparedSnapshot,
  } = state;

  function readPendingAccessStep() {
    return state.previous?.accessRecheck
      ? applications.needsYou
          .accessForApplication(row.id)
          .find((task) => !task.blockedUrl)
      : undefined;
  }
  const siteStep = readPendingAccessStep();
  // Without a bound tab, expired sign-in and MFA addresses are poor entry
  // points. Use the posting for a fresh visit, preserving recorded form steps.
  const page: ApplicationContinuationPage = {
    startingUrl:
      siteStep && (siteStep.kind === "other" || siteStep.kind === "captcha")
        ? (accessEntryUrl(siteStep, state.previous, target, job.url) ??
          undefined)
        : reviewRefill
          ? (sanitizeRecordedUrl(state.previous?.reviewCard?.pageUrl) ??
            undefined)
          : undefined,
    reopenFromAddress: false,
    // A continue keeps the page, and with it the files already attached.
    keptPage: false,
    reopenedAccessPage: false,
    transferredPage: null,
  };
  const findPriorApplicationPageResult = yield* findPriorApplicationPage({
    browser,
    row,
    current,
    signal,
    previous: state.previous,
  });
  if (!findPriorApplicationPageResult) return;
  let { sourceAttempt } = findPriorApplicationPageResult;
  while (sourceAttempt !== null) {
    const transferPriorApplicationPageResult =
      yield* transferPriorApplicationPage({
        row,
        sourceAttempt,
        applications,
        previous: state.previous,
        browser,
        identity,
        current,
        signal,
      });
    if (!transferPriorApplicationPageResult) return;
    const { sourceKey, transferred, sourceStillLive } =
      transferPriorApplicationPageResult;
    function canTryAnOlderBoundPage() {
      return (
        !transferred && browser.hasApplicationPageBinding && !sourceStillLive
      );
    }
    if (canTryAnOlderBoundPage()) {
      // The selected tab closed during attachment. Look for an older live tab
      // before allowing a fresh page; a failed attachment is not a retry.
      const findOlderApplicationPageAfterTransferResult =
        yield* findOlderApplicationPageAfterTransfer({
          sourceAttempt,
          browser,
          row,
          current,
          signal,
        });
      if (!findOlderApplicationPageAfterTransferResult) return;
      const { remaining } = findOlderApplicationPageAfterTransferResult;
      sourceAttempt = remaining;
      continue;
    }
    if (!transferred && sourceStillLive) {
      const recoveredPage = yield* recoverPriorApplicationPage({
        browser,
        sourceKey,
        current,
        row,
        signal,
        sourceAttempt,
        identity,
        applications,
      });
      if (!recoveredPage) return;
      sourceAttempt = recoveredPage.remaining;
      continue;
    }
    if (
      !(yield* recordApplicationPageTransfer({
        current,
        row,
        signal,
        transferred,
        get previous() {
          return state.previous;
        },
        set previous(value) {
          state.previous = value;
        },
        sourceAttempt,
        page,

        browser,
        identity,

        siteStep,
        target,
      }))
    )
      return;
    break;
  }
  if (
    !(yield* resumeApplicationAccessPage({
      reviewRefill,
      page,

      siteStep,
      personSend,

      deps,
      row,
      identity,
      current,
      signal,
      target,
      instructions,
    }))
  )
    return;
  const { preparedSnapshotProbe } = yield* checkPreparedApplicationPage({
    personSend,
    preparedSnapshot,
    page,

    browser,
    identity,

    instructions,
  });
  return {
    startingUrl: page.startingUrl,
    reopenFromAddress: page.reopenFromAddress,
    keptPage: page.keptPage,
    preparedSnapshotProbe,
  };
}
