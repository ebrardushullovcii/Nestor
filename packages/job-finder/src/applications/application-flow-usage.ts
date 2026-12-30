import type { createModelUsageRecorder } from "@nestor/ai-providers";
import { parseUsageSiteId, withModelUsageContext } from "@nestor/ai-providers";
import type { BrowserSessionRuntime } from "@nestor/browser-runtime";
import type { ApplicationRow, JobDetail } from "@nestor/contracts";
import { withTraceScope } from "@nestor/core/run-trace";
import type { ApplicationStepResult } from "./application-step-runner";
import type { loadApplicationRunSettings } from "./application-run-settings";

export function wrapApplicationFlowUsage(state: {
  row: ApplicationRow;
  job: JobDetail;
  identity: NonNullable<
    ApplicationStepResult<ReturnType<typeof loadApplicationRunSettings>>
  >["identity"];
  usageRecorder: ReturnType<typeof createModelUsageRecorder>;
  observeModelWait: <T>(
    row: { id: number; attempt: number },
    work: () => Promise<T>,
  ) => Promise<T>;
  browser: BrowserSessionRuntime;
}) {
  const { row, job, identity, usageRecorder, observeModelWait, browser } =
    state;

  const executeApplicationFlow: BrowserSessionRuntime["executeApplicationFlow"] =
    (...args) =>
      withModelUsageContext(
        {
          applicationId: row.id,
          jobId: job.id,
          siteId: parseUsageSiteId(job.sightings[0]?.sourceId),
        },
        () =>
          withTraceScope({ runId: identity.resultId }, () =>
            usageRecorder.run(() =>
              observeModelWait(row, () =>
                browser.executeApplicationFlow(...args),
              ),
            ),
          ),
      );
  return { executeApplicationFlow };
}
