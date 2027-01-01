import type { ApplyExecutionResult } from "@nestor/contracts";
import { withTraceScope } from "@nestor/core/run-trace";
import type { Page } from "playwright";

import { guardApplicationPreparationSession } from "../../prepared-form/application-preparation-session";
import {
  MAX_PRE_NAVIGATION_TARGET_RETRIES,
  isTransientPreNavigationTargetError,
  waitForPreNavigationSettle,
} from "../application-pages/navigation-failure";
import { bindPreparedApplicationPage } from "../application-pages/prepared-pages";
import { setSessionState } from "../chrome-session/session-state";
import { buildBrowserFailureResult } from "./failure-results";
import {
  recordTiming,
  type ApplicationFlowRun,
  type ApplicationFlowTarget,
} from "./flow-run";
import {
  closeWorkingPageOnAbort,
  createWorkingPage,
  openApplicationPage,
  type WorkingPage,
} from "./open-application-page";
import { createPlaywrightApplyPageSession } from "../../apply-page/create-apply-page";

interface StageTimes {
  browserStartedAtMs: number;
  formStartedAtMs: number | null;
}

/** Hands the open page to the caller, which fills in the form. */
async function fillForm(
  run: ApplicationFlowRun,
  target: ApplicationFlowTarget,
  working: WorkingPage,
  page: Page,
): Promise<ApplyExecutionResult> {
  const { runtime, input, options, lease } = run;
  working.accountSession = createPlaywrightApplyPageSession({
    page,
    ...(options?.onAutomationPage ? { onPage: options.onAutomationPage } : {}),
    sentinel: working.sentinel!,
    ...(options?.signal ? { signal: options.signal } : {}),
  });
  const session = guardApplicationPreparationSession(
    working.accountSession,
    lease,
    () =>
      runtime.applicationSitePacing.waitForReady(page, lease, options?.signal),
    options?.signal,
  );
  if (input.prepareTaskLocalCredentials) {
    await input.prepareTaskLocalCredentials({
      session,
      ...(options?.signal ? { signal: options.signal } : {}),
    });
    options?.signal?.throwIfAborted();
  }
  const result = await withTraceScope(
    { applicationKey: input.applicationPageBindingKey },
    () =>
      input.prepareApplicationForm({
        session,
        currentUrl: page.url(),
        startedAt: target.startedAt,
        ...(options?.signal ? { signal: options.signal } : {}),
      }),
  );
  await lease.moveTo(page.url());
  options?.signal?.throwIfAborted();
  return result;
}

async function openAndFill(
  run: ApplicationFlowRun,
  target: ApplicationFlowTarget,
  working: WorkingPage,
  times: StageTimes,
): Promise<ApplyExecutionResult> {
  const { runtime, input, options } = run;
  const page = await openApplicationPage(run, target, working);
  await runtime.applicationSitePacing.waitForReady(
    page,
    run.lease,
    options?.signal,
  );
  run.page = page;
  if (input.applicationPageBindingKey) {
    bindPreparedApplicationPage(runtime, input.applicationPageBindingKey, page);
  }
  options?.signal?.throwIfAborted();

  run.opened = true;
  recordTiming(run, "browser_preparation", times.browserStartedAtMs);
  setSessionState(
    runtime,
    run.source,
    "ready",
    "Application page ready",
    "The Job Finder browser is open at the current application checkpoint.",
  );
  times.formStartedAtMs = Date.now();
  const result = await fillForm(run, target, working, page);
  recordTiming(run, "form_preparation", times.formStartedAtMs);
  return result;
}

/**
 * Clean up the failed pre-navigation attempt, verify the browser host is
 * still active (not paused/closing), settle briefly and retry before
 * stranding the application.
 */
async function settleBeforeRetry(
  run: ApplicationFlowRun,
  working: WorkingPage,
  retry: number,
): Promise<void> {
  const { runtime, options } = run;
  working.releaseReservedTab?.();
  working.releaseReservedTab = null;
  working.releaseUse?.();
  working.releaseUse = null;
  if (working.ownedByRun && working.page && !working.page.isClosed()) {
    await working.page.close().catch(() => undefined);
  }
  working.page = null;
  working.ownedByRun = false;
  await runtime.hostAssertAutomationSafe?.();
  options?.signal?.throwIfAborted();
  await waitForPreNavigationSettle(
    runtime.preNavigationTargetRetryDelayMs * retry,
    options?.signal,
  );
  await runtime.hostAssertAutomationSafe?.();
  options?.signal?.throwIfAborted();
}

async function openAndFillWithRetries(
  run: ApplicationFlowRun,
  target: ApplicationFlowTarget,
  working: WorkingPage,
  times: StageTimes,
): Promise<ApplyExecutionResult> {
  let retries = 0;
  for (;;) {
    working.sentinel = null;
    try {
      return await openAndFill(run, target, working, times);
    } catch (error) {
      if (
        run.opened ||
        run.options?.signal?.aborted ||
        retries >= MAX_PRE_NAVIGATION_TARGET_RETRIES ||
        !isTransientPreNavigationTargetError(error)
      )
        throw error;
      retries += 1;
      await settleBeforeRetry(run, working, retries);
    } finally {
      (working.sentinel as WorkingPage["sentinel"])?.detach();
    }
  }
}

/** Opens the application page and fills in the form; a failure becomes a result. */
export async function prepareOnPage(
  run: ApplicationFlowRun,
  target: ApplicationFlowTarget,
): Promise<ApplyExecutionResult> {
  const signal = run.options?.signal;
  const times: StageTimes = {
    browserStartedAtMs: Date.now(),
    formStartedAtMs: null,
  };
  const working = createWorkingPage();
  const onAbort = () => closeWorkingPageOnAbort(working);
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    return await openAndFillWithRetries(run, target, working, times);
  } catch (error) {
    if (signal?.aborted) {
      throw error;
    }
    if (!run.opened) {
      recordTiming(run, "browser_preparation", times.browserStartedAtMs);
    } else if (times.formStartedAtMs !== null) {
      recordTiming(run, "form_preparation", times.formStartedAtMs);
    }
    return buildBrowserFailureResult({
      error,
      input: run.input,
      targetUrl: target.targetUrl,
      hadPage: working.page !== null,
      opened: run.opened,
    });
  } finally {
    working.releaseReservedTab?.();
    working.releaseUse?.();
    signal?.removeEventListener("abort", onAbort);
    if (
      (signal?.aborted || !run.opened) &&
      working.ownedByRun &&
      working.page &&
      !working.page.isClosed()
    ) {
      await working.page.close().catch(() => undefined);
    }
  }
}
