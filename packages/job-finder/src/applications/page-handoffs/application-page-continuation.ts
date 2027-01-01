import type { ApplicationContinuationPage } from "./application-continuation-page-state";
import type { BrowserSessionRuntime } from "@nestor/browser-runtime";
import type { ApplicationRow, JobDetail } from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import { sanitizeRecordedUrl } from "@nestor/core/run-trace";
import type { ApplicationServiceDeps } from "../admission/application-service-deps";
import { accessEntryUrl } from "./application-handoff-entry";

import { resumeApplicationAccessPage } from "./application-page-return";
import { checkPreparedApplicationPage } from "./prepared-page-probe";
import { transferPriorApplicationPage } from "./application-page-transfer";

import { recoverPriorApplicationPage } from "./application-page-recovery";
import { recordApplicationPageTransfer } from "./application-page-transfer-result";
import type { loadApplicationRunResume } from "../preparation/application-run-resume";
import type { loadApplicationRunSettings } from "../admission/application-run-settings";
import { applicationIdentity } from "../application-identity";
import type { verifyApplicationPreparedResume } from "../preparation/prepared-resume-verification";

type ContinueApplicationPageInput = {
  previous: NonNullable<
    Awaited<ReturnType<typeof loadApplicationRunResume>>
  >["previous"];
  applications: ApplicationStore;
  row: ApplicationRow;
  target: NonNullable<
    Awaited<ReturnType<typeof loadApplicationRunSettings>>
  >["target"];
  job: JobDetail;
  reviewRefill: NonNullable<
    Awaited<ReturnType<typeof loadApplicationRunSettings>>
  >["reviewRefill"];
  browser: BrowserSessionRuntime;
  current: (row: ApplicationRow) => boolean;
  signal: AbortSignal;
  identity: NonNullable<
    Awaited<ReturnType<typeof loadApplicationRunSettings>>
  >["identity"];
  personSend: NonNullable<
    Awaited<ReturnType<typeof loadApplicationRunSettings>>
  >["personSend"];
  deps: ApplicationServiceDeps;
  instructions: NonNullable<
    Awaited<ReturnType<typeof loadApplicationRunSettings>>
  >["instructions"];
  preparedSnapshot: NonNullable<
    Awaited<ReturnType<typeof loadApplicationRunResume>>
  >["preparedSnapshot"];
};

export async function continueApplicationPage(
  state: ContinueApplicationPageInput,
) {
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
  const prior = await findPriorApplicationPage({
    browser,
    row,
    current,
    signal,
    previous: state.previous,
  });
  if (!prior) return;
  let { sourceAttempt } = prior;
  while (sourceAttempt !== null) {
    const transfer = await transferPriorApplicationPage({
      row,
      sourceAttempt,
      applications,
      previous: state.previous,
      browser,
      identity,
      current,
      signal,
    });
    if (!transfer) return;
    const { sourceKey, transferred, sourceStillLive } = transfer;
    function canTryAnOlderBoundPage() {
      return (
        !transferred && browser.hasApplicationPageBinding && !sourceStillLive
      );
    }
    if (canTryAnOlderBoundPage()) {
      // The selected tab closed during attachment. Look for an older live tab
      // before allowing a fresh page; a failed attachment is not a retry.
      const older = await findOlderApplicationPageAfterTransfer({
        sourceAttempt,
        browser,
        row,
        current,
        signal,
      });
      if (!older) return;
      const { remaining } = older;
      sourceAttempt = remaining;
      continue;
    }
    if (!transferred && sourceStillLive) {
      const recoveredPage = await recoverPriorApplicationPage({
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
      !(await recordApplicationPageTransfer({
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
    !(await resumeApplicationAccessPage({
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
  const { preparedSnapshotProbe } = await checkPreparedApplicationPage({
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

export async function findOlderApplicationPageAfterTransfer(state: {
  sourceAttempt: number;
  browser: BrowserSessionRuntime;
  row: ApplicationRow;
  current: (row: ApplicationRow) => boolean;
  signal: AbortSignal;
}) {
  const { sourceAttempt, browser, row, current, signal } = state;

  let remaining: number | null = null;
  for (let attempt = sourceAttempt - 1; attempt >= 1; attempt -= 1) {
    const live = await browser.hasApplicationPageBinding!(
      "target_site",
      applicationIdentity(row.id, attempt).resultId,
    );
    if (!current(row) || signal.aborted) return;
    if (live) {
      remaining = attempt;
      break;
    }
  }
  return { remaining };
}

export async function findPriorApplicationPage(state: {
  browser: BrowserSessionRuntime;
  row: ApplicationRow;
  current: (row: ApplicationRow) => boolean;
  signal: AbortSignal;
  previous: NonNullable<
    Awaited<ReturnType<typeof verifyApplicationPreparedResume>>
  >["previous"];
}) {
  const { browser, row, current, signal, previous } = state;

  let sourceAttempt: number | null = null;
  if (browser.hasApplicationPageBinding) {
    for (let attempt = row.attempt - 1; attempt >= 1; attempt -= 1) {
      if (
        await browser.hasApplicationPageBinding(
          "target_site",
          applicationIdentity(row.id, attempt).resultId,
        )
      ) {
        sourceAttempt = attempt;
        break;
      }
      if (!current(row) || signal.aborted) return;
    }
  } else if (
    row.attempt > 1 &&
    (!previous ||
      !["failed", "unsupported", "submitted"].includes(
        previous.execution.state,
      ))
  ) {
    // Non-native runtimes predating the binding query retain their old transfer path.
    sourceAttempt = previous?.attempt ?? row.attempt - 1;
  }
  if (!current(row) || signal.aborted) return;
  return { sourceAttempt };
}
