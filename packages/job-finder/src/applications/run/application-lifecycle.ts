import type { AiAccessWatch } from "../../shared/ai-access-watch";
import { applicationIdentity } from "../application-identity";
import { isWaitingSendOutcome } from "../receipts/uncertain-send-settlement";
import type { BrowserSessionRuntime } from "@nestor/browser-runtime";
import {
  SubmissionOutcomeRecordSchema,
  type ApplicationRow,
} from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import type { createResumeStore } from "@nestor/db/job-store";
import { type JobStore, type ResumeWriteLease } from "@nestor/db/job-store";
import { currentSendOutcomes } from "../../applying/sending/current-send-outcomes";
import type { ApplicationServiceDeps } from "../admission/application-service-deps";
import {
  followRecordedSends,
  compareSendAttempts,
} from "../send-records/application-send-recovery";
import type {
  createLifecycleState,
  createAccountCheckState,
} from "../queue/application-workers";

type CreateApplicationLifecycleInput = {
  deps: ApplicationServiceDeps;
  applications: ApplicationStore;
  jobs: JobStore;
  rejectedRequests: Set<number>;
  browser: BrowserSessionRuntime;
  recordPersonSend: (
    row: ApplicationRow,
    attempt: number,
    pressedAt: string,
    pageUrl: string,
  ) => boolean;
  resumes: ReturnType<typeof createResumeStore>;
  reconcileInvalidatedAggressiveApplications: (
    changedJobIds: readonly number[] | null,
  ) => void;
  waiting: Map<number, number>;
  wake: () => void;
  notifyActivityChange: () => void;
  active: Map<number, AbortController>;
  noteConnectivity: () => boolean;
  watch: () => Promise<void>;
  onError: (error: unknown) => void;
  access: () => AiAccessWatch;
  retryRefusedApplications: (only?: "oldest") => boolean;
  checkWithOneApplication: () => boolean;
  readPaused: () => Promise<boolean>;
  clearSiteCooldownWake: () => void;
  clearReceiptCheckWake: () => void;
  activeWriteLeases: Map<number, ResumeWriteLease>;
  uncertainCheckControllers: Map<number, AbortController>;
  personSends: Map<number, Set<AbortController>>;
  lifecycleState: ReturnType<typeof createLifecycleState>;
  accountCheckState: ReturnType<typeof createAccountCheckState>;
};

export function createApplicationLifecycle({
  deps,
  applications,
  jobs,
  rejectedRequests,
  browser,
  recordPersonSend,
  resumes,
  reconcileInvalidatedAggressiveApplications,
  waiting,
  wake,
  notifyActivityChange,
  active,
  noteConnectivity,
  watch,
  onError,
  access,
  retryRefusedApplications,
  checkWithOneApplication,
  readPaused,
  clearSiteCooldownWake,
  clearReceiptCheckWake,
  activeWriteLeases,
  uncertainCheckControllers,
  personSends,
  lifecycleState,
  accountCheckState,
}: CreateApplicationLifecycleInput) {
  let unsubscribe: (() => void) | null = null;
  let unsubscribePersonSend: (() => void) | null = null;
  let stopWatchingAccess: (() => void) | null = null;

  let timer: ReturnType<typeof setInterval> | null = null;

  async function start() {
    if (!lifecycleState.stopped) return;
    await deps.authorityRepository.recoverArmedSubmissionAttempts({
      now: new Date().toISOString(),
    });
    for (const row of applications.listWorkInState("submitting", null)) {
      const outcomes = await currentSendOutcomes(
        deps.authorityRepository,
        await deps.authorityRepository.listSubmissionOutcomeRecords({
          jobId: String(row.jobId),
        }),
      );
      const identity = applicationIdentity(row.id, row.attempt);
      const [saved] = outcomes
        .map((outcome) => SubmissionOutcomeRecordSchema.parse(outcome))
        .filter(
          (receipt) =>
            receipt.runId === identity.runId &&
            receipt.resultId === identity.resultId,
        )
        .sort(compareSendAttempts);
      jobs.transaction(() => {
        if (saved) applications.recordSubmission(row.id, row.attempt, saved);
        else applications.submissionUnknown(row.id, row.attempt);
        if (
          !saved ||
          (saved.outcome === "outcome_uncertain" &&
            !isWaitingSendOutcome(saved))
        ) {
          applications.scheduleReceiptCheck(row.id, row.attempt);
        }
      });
    }
    await followRecordedSends(applications, deps.authorityRepository, {
      scheduleInterruptedRunningChecks: true,
      transaction: (write) => jobs.transaction(write),
    });
    rejectedRequests.clear();
    lifecycleState.browserReady = !deps.waitForBrowserReady;
    lifecycleState.stopped = false;
    unsubscribePersonSend =
      browser.onApplicationSendPressed?.((press) => {
        const match = /^application_(\d+)_attempt_(\d+)$/u.exec(press.resultId);
        if (!match) return;
        const row = applications.getApplication(Number(match[1]));
        if (row?.attempt === Number(match[2]))
          recordPersonSend(row, row.attempt, press.pressedAt, press.pageUrl);
      }) ?? null;
    applications.recoverPreparation();
    resumes.requeue();
    applications.needsYou.reconcileSavedQuestions();
    // What waiting forms hold now, for telling them later what changed.
    applications.factsRecheck.ensureSnapshot();
    reconcileInvalidatedAggressiveApplications(null);
    for (const state of ["ready", "needs_you"] as const)
      for (const row of applications.listWorkInState(state, null))
        waiting.set(row.id, row.attempt);
    unsubscribe = jobs.onChange(
      createApplicationChangeListener({
        reconcileInvalidatedAggressiveApplications,
        wake,
        notifyActivityChange,
        active,
        applications,
      }),
    );
    timer = setInterval(() => {
      noteConnectivity();
      void watch().catch(onError);
      wake();
    }, 2_000);
    timer.unref();
    const stopHearing = access().onChange((status) => {
      if (status !== "available") return;
      accountCheckState.checksAllowed = 0;
      if (!retryRefusedApplications()) wake();
    });
    const stopChecking = access().onRecheck(checkWithOneApplication, ["apply"]);
    stopWatchingAccess = () => {
      stopHearing();
      stopChecking();
    };
    // Calls already went through since the app started: what the account
    // refused earlier goes again now.
    const startupAccess = access().status();
    accountCheckState.checkAccessOnStart = startupAccess === "unknown";
    if (startupAccess === "available") retryRefusedApplications();
    await readPaused();
    wake();
  }
  function stop() {
    if (!lifecycleState.stopped) noteConnectivity();
    lifecycleState.stopped = true;
    lifecycleState.browserReady = !deps.waitForBrowserReady;
    unsubscribe?.();
    unsubscribe = null;
    stopWatchingAccess?.();
    stopWatchingAccess = null;
    unsubscribePersonSend?.();
    unsubscribePersonSend = null;
    if (timer) clearInterval(timer);
    timer = null;
    clearSiteCooldownWake();
    clearReceiptCheckWake();
    for (const [jobId, lease] of activeWriteLeases) {
      resumes.releaseWriteLease(jobId, lease);
    }
    activeWriteLeases.clear();
    for (const controller of active.values()) controller.abort();
    for (const controller of uncertainCheckControllers.values())
      controller.abort();
    for (const controllers of personSends.values())
      for (const controller of controllers) controller.abort();
    notifyActivityChange();
  }
  return { start, stop };
}

function createApplicationChangeListener({
  reconcileInvalidatedAggressiveApplications,
  wake,
  notifyActivityChange,
  active,
  applications,
}: Pick<
  CreateApplicationLifecycleInput,
  | "reconcileInvalidatedAggressiveApplications"
  | "wake"
  | "notifyActivityChange"
  | "active"
  | "applications"
>): Parameters<JobStore["onChange"]>[0] {
  return (change) => {
    if (change.cause === "settings") {
      reconcileInvalidatedAggressiveApplications(null);
      wake();
      notifyActivityChange();
      return;
    }
    if (change.cause === "profile") {
      reconcileInvalidatedAggressiveApplications(null);
      return;
    }
    if (
      change.cause !== "application" &&
      !change.stages.includes("resume") &&
      !change.stages.includes("shortlisted")
    )
      return;
    if (change.cause === "resume") {
      reconcileInvalidatedAggressiveApplications(change.ids);
    }
    for (const [id, controller] of active) {
      const row = applications.getApplication(id);
      if (!row || row.state === "stopped") controller.abort();
    }
    wake();
    notifyActivityChange();
  };
}
