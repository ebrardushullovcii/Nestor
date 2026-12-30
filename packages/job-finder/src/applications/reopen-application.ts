import { runApplicationSteps, waitFor } from "./application-step-runner";
import type { NeedsYouTask } from "@nestor/contracts";
import { applicationIdentity } from "./application-identity";
import type { BrowserSessionRuntime } from "@nestor/browser-runtime";
import {
  applicationPageUrl,
  type ApplicationRow,
  type OpenApplicationResult,
} from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import type { JobStore } from "@nestor/db/job-store";
import { sanitizeRecordedUrl } from "@nestor/core/run-trace";
import { openSavedApplicationForm } from "./open-saved-application-form";
import type { ApplicationServiceDeps } from "./application-service-deps";
import { accessEntryUrl } from "./application-handoff-entry";
import { REOPENED_IN_PAIRED_BROWSER } from "./application-form-instructions";

type CreateReopenApplicationInput = {
  applications: ApplicationStore;
  browser: BrowserSessionRuntime;
  onError: (error: unknown) => void;
  findLiveRetainedAttempt: (
    row: Pick<ApplicationRow, "id" | "attempt">,
    work: ReturnType<ApplicationStore["getWork"]>,
    maxAttempt?: number,
  ) => Promise<number | null>;
  deps: ApplicationServiceDeps;
  waiting: Map<number, number>;
  watchClosely: (
    id: number,
  ) => Map<number, { next: number; closeUntil: number }>;
  jobs: JobStore;
};

export function createReopenApplication({
  applications,
  browser,
  onError,
  findLiveRetainedAttempt,
  deps,
  waiting,
  watchClosely,
  jobs,
}: CreateReopenApplicationInput) {
  const opening = new Map<string, Promise<OpenApplicationResult>>();

  function openApplication(
    id: number,
    taskId?: number,
  ): Promise<OpenApplicationResult> {
    const key = `${id}:${taskId ?? ""}`;
    const pending = opening.get(key);
    if (pending) return pending;
    const operation = runApplicationSteps(open(id, taskId)).finally(() =>
      opening.delete(key),
    );
    opening.set(key, operation);
    return operation;
  }

  function* open(
    id: number,
    taskId?: number,
  ): Generator<unknown, OpenApplicationResult, unknown> {
    const row = applications.getApplication(id);
    if (!row) return { opened: false, retained: false };
    const unavailable = { opened: false, retained: false };
    const stillWaiting = () => {
      const latest = applications.getApplication(id);
      return latest?.state === row.state && latest.attempt === row.attempt;
    };
    let reopenedStep: OpenApplicationResult["reopenedStep"];
    const {
      retained: focused,
      retainedAttempt,
      key,
    } = yield* focusExistingApplicationPage(
      { applications, browser, onError, findLiveRetainedAttempt },
      row,
      id,
    );
    let retained = focused;
    const access =
      row.state === "needs_you" || row.state === "blocked"
        ? applications.needsYou.accessForApplication(id)
        : [];
    const questionOnly =
      row.state === "needs_you" &&
      access.length === 0 &&
      !applications.waitsOnFile(id) &&
      !applications.getSubmissionReceipt(id);
    const recoverable = row.state === "ready" || questionOnly;
    if (recoverable && !stillWaiting()) return unavailable;
    const companionOwner =
      applications.getWork(id)?.execution.companionBrowserId;
    // Built-in native snapshot restoration never applies to a form held by
    // the paired browser; after a restart those reopen in the paired browser.
    if (!retained && recoverable && !companionOwner) {
      const restored = yield* waitFor(
        openSavedApplicationForm(browser, key, stillWaiting, questionOnly),
      );
      if (!restored || !stillWaiting()) return unavailable;
      retained = restored.retained;
      reopenedStep = restored.reopenedStep;
    }
    const requestedAccess = access.filter(
      (item) => taskId === undefined || item.id === taskId,
    );
    const task = requestedAccess.find((item) => !item.blockedUrl);
    if (retained)
      return yield* handRetainedApplicationPageToPerson(
        { browser, applications, deps, waiting, watchClosely },
        {
          id,
          row,
          recoverable,
          unavailable,
          task,
          key,
          retainedAttempt,
          reopenedStep,
        },
      );
    return yield* reopenApplicationAddress(
      { jobs, applications, browser, deps, waiting, watchClosely },
      { row, id, key, task, requestedAccess, stillWaiting, unavailable },
    );
  }
  return { openApplication };
}

function* focusExistingApplicationPage(
  {
    applications,
    browser,
    onError,
    findLiveRetainedAttempt,
  }: Pick<
    CreateReopenApplicationInput,
    "applications" | "browser" | "onError" | "findLiveRetainedAttempt"
  >,
  row: ApplicationRow,
  id: number,
) {
  let retainedAttempt = row.attempt;
  let key = applicationIdentity(id, retainedAttempt).resultId;
  // Prefer the exact live page, including a person-held earlier attempt.
  // Open never runs preparation, changes mode or authorizes a send.
  let retained = yield* waitFor(
    browser
      .focusRetainedApplicationPage?.("target_site", key)
      .catch((error: unknown) => {
        onError(error);
        return false;
      }),
  );
  if (!retained && row.attempt > 1) {
    const earlierAttempt = yield* waitFor(
      findLiveRetainedAttempt(row, applications.getWork(id), row.attempt - 1),
    );
    if (earlierAttempt !== null) {
      const earlierKey = applicationIdentity(id, earlierAttempt).resultId;
      retained = yield* waitFor(
        browser
          .focusRetainedApplicationPage?.("target_site", earlierKey)
          .catch((error: unknown) => {
            onError(error);
            return false;
          }),
      );
      if (retained) {
        retainedAttempt = earlierAttempt;
        key = earlierKey;
      }
    }
  }

  return { retained, retainedAttempt, key };
}
type PageOpening = {
  row: ApplicationRow;
  id: number;
  key: string;
  task: NeedsYouTask | undefined;
  unavailable: OpenApplicationResult;
};
function* handRetainedApplicationPageToPerson(
  {
    browser,
    applications,
    deps,
    waiting,
    watchClosely,
  }: Pick<
    CreateReopenApplicationInput,
    "browser" | "applications" | "deps" | "waiting" | "watchClosely"
  >,
  {
    row,
    id,
    key,
    task,
    unavailable,
    recoverable,
    retainedAttempt,
    reopenedStep,
  }: PageOpening & {
    recoverable: boolean;
    retainedAttempt: number;
    reopenedStep: OpenApplicationResult["reopenedStep"];
  },
): Generator<unknown, OpenApplicationResult, unknown> {
  if (["ready", "needs_you"].includes(row.state)) {
    const handoff = yield* waitFor(
      browser.handApplicationPageToPerson?.("target_site", key),
    );
    if (handoff && !handoff.ok)
      throw new Error(
        handoff.error || "Could not hand off the application page.",
      );
    const live = applications.getApplication(id);
    if (
      recoverable &&
      (live?.attempt !== row.attempt || live.state !== row.state)
    )
      return unavailable;
    if (
      live &&
      live.attempt === row.attempt &&
      ["ready", "needs_you"].includes(live.state)
    ) {
      if (task && !applications.getWork(id)?.execution.companionBrowserId)
        deps.presentAccessPage?.({ application: live, pageKey: key, task });
      waiting.set(id, retainedAttempt);
      watchClosely(id);
    }
  }
  return {
    opened: true,
    retained: true,
    ...(reopenedStep ? { reopenedStep } : {}),
  };
}
function* reopenApplicationAddress(
  {
    jobs,
    applications,
    browser,
    deps,
    waiting,
    watchClosely,
  }: Pick<
    CreateReopenApplicationInput,
    "jobs" | "applications" | "browser" | "deps" | "waiting" | "watchClosely"
  >,
  {
    row,
    id,
    key,
    task,
    requestedAccess,
    stillWaiting,
    unavailable,
  }: PageOpening & {
    requestedAccess: NeedsYouTask[];
    stillWaiting: () => boolean;
  },
): Generator<unknown, OpenApplicationResult, unknown> {
  const job = jobs.getJob(row.jobId);
  const work = applications.getWork(id);
  const step = task ?? requestedAccess[0];
  const target = job ? applicationPageUrl(job) : "";
  function readApplicationAddress() {
    return step
      ? accessEntryUrl(step, work, target, job?.url ?? "")
      : (sanitizeRecordedUrl(work?.reviewCard?.pageUrl) ??
          sanitizeRecordedUrl(target) ??
          sanitizeRecordedUrl(job?.url));
  }
  const url = readApplicationAddress();
  if (!url) return { opened: false, retained: false };
  // A form the paired browser holds reopens there, with or without a site
  // step: Ready and question-only forms too, including after a restart.
  const companionBrowserId = work?.execution.companionBrowserId;
  function canReopenCompanionForm() {
    return !!companionBrowserId && ["ready", "needs_you"].includes(row.state);
  }
  const companionForm = canReopenCompanionForm();
  if ((task || companionForm) && !stillWaiting()) return unavailable;
  if ((task || companionForm) && browser.openApplicationHandoff) {
    const opened = yield* waitFor(
      browser.openApplicationHandoff("target_site", key, {
        url,
        detail: task?.prompt ?? REOPENED_IN_PAIRED_BROWSER,
        ...(companionBrowserId ? { companionBrowserId } : {}),
      }),
    );
    if (!stillWaiting()) {
      if (opened)
        yield* waitFor(
          browser.releaseApplicationPageBinding?.("target_site", key),
        );
      return unavailable;
    }
    if (opened) {
      waiting.set(id, row.attempt);
      watchClosely(id);
      return { opened: true, retained: false };
    }
  }
  if (task && deps.presentAccessPage)
    deps.presentAccessPage({
      application: row,
      pageKey: key,
      task,
      reopenUrl: url,
    });
  else yield* waitFor(browser.openSession("target_site", { targetUrl: url }));
  return { opened: true, retained: false };
}
