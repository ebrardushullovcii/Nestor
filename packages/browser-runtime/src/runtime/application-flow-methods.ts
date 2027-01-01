import type { ApplyExecutionResult } from "@nestor/contracts";
import {
  applicationSiteKey,
  type ApplicationPreparationLease,
} from "../pacing/application-preparation-scheduler";
import type {
  BrowserSessionRuntime,
  ExecuteEasyApplyInput,
} from "../shared/runtime-types";
import { executeApplicationFlow } from "./application-flow/execute-application-flow";
import { buildUnsupportedApplyResult } from "./application-flow/failure-results";
import { takeExecutionHandoff, usePage } from "./application-pages/page-use";
import {
  rebindPreparedApplicationPage,
  selectPreparedApplicationPage,
} from "./application-pages/prepared-pages";
import type { RuntimeState } from "./playwright-runtime-state";
import { saveReviewedPreparedForm } from "./application-pages/saved-forms";

/** Preparing and sending applications, one at a time for each site. */
export function createApplicationFlowMethods(
  runtime: RuntimeState,
): Pick<
  BrowserSessionRuntime,
  | "wakeApplicationScheduler"
  | "withApplicationPageExecution"
  | "executeEasyApply"
  | "applicationSitePausedUntil"
  | "executeApplicationFlow"
> {
  return {
    wakeApplicationScheduler() {
      runtime.applicationPreparationScheduler.wake();
    },
    async withApplicationPageExecution(
      source,
      pageBindingKey,
      operation,
      signal,
    ) {
      void source;
      signal?.throwIfAborted();
      await rebindPreparedApplicationPage(runtime, pageBindingKey);
      const page = selectPreparedApplicationPage(
        runtime.preparedApplicationPages,
        pageBindingKey,
      );
      const releasePageUse = usePage(runtime, page);
      let lease: ApplicationPreparationLease | null = null;
      try {
        lease =
          takeExecutionHandoff(runtime, pageBindingKey) ??
          (await runtime.applicationPreparationScheduler.acquire(
            page.url(),
            signal,
            "continuation",
          ));
        while (true) {
          signal?.throwIfAborted();
          if (page.isClosed())
            throw new Error("The prepared application page was closed.");
          const currentUrl = page.url();
          await runtime.applicationSitePacing.waitForReady(page, lease, signal);
          if (applicationSiteKey(page.url()) === applicationSiteKey(currentUrl))
            break;
        }
        signal?.throwIfAborted();
        const result = await operation();
        // The final Ready check can tick approved declarations after the
        // preparer saved its checkpoint. Persist the actual reviewed form.
        await saveReviewedPreparedForm(runtime, pageBindingKey, page);
        return result;
      } finally {
        releasePageUse();
        lease?.release();
      }
    },
    executeEasyApply(
      source,
      input: ExecuteEasyApplyInput,
    ): Promise<ApplyExecutionResult> {
      const startedAt = new Date().toISOString();

      return Promise.resolve(
        buildUnsupportedApplyResult({
          job: input.job,
          startedAt,
          mode: "easy_apply",
        }),
      );
    },
    applicationSitePausedUntil(url: string): number | null {
      return runtime.applicationPreparationScheduler.pausedUntil(url);
    },
    executeApplicationFlow(source, input, options) {
      return executeApplicationFlow(runtime, source, input, options);
    },
  };
}
