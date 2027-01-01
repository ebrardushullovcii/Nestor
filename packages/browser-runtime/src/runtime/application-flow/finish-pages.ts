import type { ApplyExecutionResult } from "@nestor/contracts";

import { releaseApplicationPage } from "../application-pages/prepared-pages";
import type { ApplicationFlowRun } from "./flow-run";
import { closeTaskAuxiliaryTabs } from "../../task-tabs/task-pages";

/** Whether the caller wants to keep the page of a failed preparation. */
function shouldKeepFailedPage(
  run: ApplicationFlowRun,
  executionResult: ApplyExecutionResult,
): boolean {
  const { runtime, input } = run;
  if (
    executionResult.state === "failed" &&
    executionResult.submittedAt === null &&
    executionResult.outcome === null &&
    !run.options?.signal?.aborted &&
    run.opened &&
    input.applicationPageBindingKey &&
    runtime.preparedApplicationPages.has(input.applicationPageBindingKey)
  ) {
    try {
      return (
        input.shouldRetainFailedApplicationPage?.(executionResult) === true
      );
    } catch {
      // An unavailable retention check keeps terminal cleanup intact.
    }
  }
  return false;
}

// Settled or paused application tabs keep only the main form tab
// (and an active send tab if any); close leftover auxiliary tabs
// such as verification mailbox tabs so they cannot leak renderers
// or block waiting-form reclamation.
export async function closeExtraTabs(
  run: ApplicationFlowRun,
  keepSendTab: boolean,
): Promise<void> {
  if (run.page && !run.page.isClosed())
    await closeTaskAuxiliaryTabs(run.page, { keepSendTab }).catch(
      () => undefined,
    );
}

/** Closes the page of a finished application; a waiting one keeps its form tab. */
export async function closeFinishedPages(
  run: ApplicationFlowRun,
  executionResult: ApplyExecutionResult,
): Promise<void> {
  const keepFailedPage = shouldKeepFailedPage(run, executionResult);
  if (
    executionResult.state === "submitted" ||
    executionResult.state === "cancelled" ||
    (executionResult.state === "failed" && !keepFailedPage) ||
    executionResult.state === "unsupported"
  ) {
    if (run.input.applicationPageBindingKey)
      await releaseApplicationPage(
        run.runtime,
        run.input.applicationPageBindingKey,
      );
    else if (run.page && !run.page.isClosed()) {
      await closeExtraTabs(run, false);
      await run.page.close().catch(() => undefined);
    }
  } else {
    await closeExtraTabs(run, true);
  }
}
