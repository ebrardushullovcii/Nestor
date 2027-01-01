import {
  ApplyExecutionResultSchema,
  type ApplyExecutionResult,
  type BrowserVisualSnapshotRequest,
  type JobSource,
} from "@nestor/contracts";
import { buildApplyVisualDiagnostics } from "../../page/apply-visual-diagnostics";

import { closePrepareOnlyAuthorizedFormActionWindow } from "../../prepare-only/playwright-application-flow";
import type {
  BrowserApplicationExecutionOptions,
  ExecuteApplicationFlowInput,
} from "../../shared/runtime-types";
import {
  handoffExecution,
  takeExecutionHandoff,
} from "../application-pages/page-use";
import {
  rebindPreparedApplicationPage,
  selectPreparedApplicationPage,
} from "../application-pages/prepared-pages";
import type { RuntimeState } from "../playwright-runtime-state";
import { captureVisualSnapshotForPage } from "../application-pages/visual-snapshots";
import {
  buildMissingResumeResult,
  buildUnsupportedApplyResult,
} from "./failure-results";
import { closeExtraTabs, closeFinishedPages } from "./finish-pages";
import {
  recordTiming,
  type ApplicationFlowRun,
  type ApplicationFlowTarget,
} from "./flow-run";
import { keepFormForReopening } from "./keep-form";
import { prepareOnPage } from "./prepare-on-page";

import { isHttpUrlLike } from "../application-pages/reusable-page";
import { pathExists } from "../chrome-session/chrome-installation";

// A continued run owns one exact prepared Page. Its live URL is more
// authoritative than a persisted checkpoint URL: the form can move
// from a listing through several wizard URLs before the checkpoint is
// written. Requiring the binding also prevents restart recovery from
// creating a fresh, empty same-URL form and calling it continuation.
async function chooseTarget(
  run: ApplicationFlowRun,
  startedAt: string,
): Promise<ApplicationFlowTarget> {
  const { runtime, input } = run;
  const hasStartAddress = isHttpUrlLike(input.startingUrl ?? "");
  const isContinuation = hasStartAddress && !input.reopenFromAddress;
  if (input.applicationPageBindingKey) {
    await rebindPreparedApplicationPage(
      runtime,
      input.applicationPageBindingKey,
    );
  }
  const retainedPage = input.applicationPageBindingKey
    ? isContinuation
      ? selectPreparedApplicationPage(
          runtime.preparedApplicationPages,
          input.applicationPageBindingKey,
        )
      : (runtime.preparedApplicationPages.get(
          input.applicationPageBindingKey,
        ) ?? null)
    : null;
  if (retainedPage) {
    await closePrepareOnlyAuthorizedFormActionWindow(retainedPage);
  }
  const targetUrl =
    (retainedPage && isHttpUrlLike(retainedPage.url())
      ? retainedPage.url()
      : null) ??
    (hasStartAddress ? input.startingUrl : null) ??
    input.job.applicationUrl ??
    input.job.canonicalUrl;
  return { startedAt, targetUrl, retainedPage };
}

async function prepareApplication(
  run: ApplicationFlowRun,
  target: ApplicationFlowTarget,
): Promise<ApplyExecutionResult> {
  const { input } = run;
  const { targetUrl, startedAt } = target;
  const resumeFilePath = input.resumeArtifact.filePath.trim();
  const approvedResumeFileExists = resumeFilePath
    ? await pathExists(resumeFilePath)
    : false;
  if (input.resumeArtifact.jobId !== input.job.id || !approvedResumeFileExists)
    return buildMissingResumeResult(input, targetUrl, startedAt);
  if (!isHttpUrlLike(targetUrl))
    return buildUnsupportedApplyResult({
      job: input.job,
      startedAt,
      mode: input.mode,
      targetUrl: null,
    });
  return prepareOnPage(run, target);
}

async function collectVisualDiagnostics(
  run: ApplicationFlowRun,
  targetUrl: string,
): Promise<
  Pick<
    ApplyExecutionResult,
    "visualEvidence" | "visualObservationSets" | "visualCheckpoints"
  >
> {
  const { runtime, input } = run;
  if (!run.opened)
    return {
      visualEvidence: [],
      visualObservationSets: [],
      visualCheckpoints: [],
    };
  const startedAtMs = Date.now();
  const diagnostics = await buildApplyVisualDiagnostics({
    job: input.job,
    mode: input.mode,
    targetUrl,
    ...(input.captureVisualSnapshot
      ? {
          captureVisualSnapshot: (request: BrowserVisualSnapshotRequest) =>
            run.page
              ? captureVisualSnapshotForPage(runtime, run.page, request)
              : input.captureVisualSnapshot!(request),
        }
      : {}),
    ...(input.analyzeVisualSnapshot
      ? { analyzeVisualSnapshot: input.analyzeVisualSnapshot }
      : {}),
  });
  recordTiming(run, "visual_diagnostics", startedAtMs);
  return diagnostics;
}

async function runApplicationFlow(
  run: ApplicationFlowRun,
): Promise<ApplyExecutionResult> {
  const startedAtMs = Date.now();
  const target = await chooseTarget(run, new Date(startedAtMs).toISOString());
  await run.lease.moveTo(target.targetUrl);
  const executionResult = await prepareApplication(run, target);
  const visuals = await collectVisualDiagnostics(
    run,
    executionResult.replay.lastUrl ?? target.targetUrl,
  );
  recordTiming(run, "total", startedAtMs);
  await keepFormForReopening(run, executionResult);
  await closeFinishedPages(run, executionResult);
  const lastCheckpointIndex = executionResult.checkpoints.length - 1;
  return ApplyExecutionResultSchema.parse({
    ...executionResult,
    checkpoints: executionResult.checkpoints.map((checkpoint, index) =>
      index === lastCheckpointIndex
        ? { ...checkpoint, visualEvidence: visuals.visualEvidence }
        : checkpoint,
    ),
    visualEvidence: visuals.visualEvidence,
    visualObservationSets: visuals.visualObservationSets,
    visualCheckpoints: visuals.visualCheckpoints,
    executionTimings: run.timings,
  });
}

/** Waits for the site's turn, prepares one application and keeps or closes its page. */
export async function executeApplicationFlow(
  runtime: RuntimeState,
  source: JobSource,
  input: ExecuteApplicationFlowInput,
  options?: BrowserApplicationExecutionOptions,
): Promise<ApplyExecutionResult> {
  const bindingKey = input.applicationPageBindingKey;
  const requestedUrl =
    input.startingUrl ?? input.job.applicationUrl ?? input.job.canonicalUrl;
  if (bindingKey) takeExecutionHandoff(runtime, bindingKey)?.release();
  const queuedAt = Date.now();
  const lease = await runtime.applicationPreparationScheduler.acquire(
    requestedUrl,
    options?.signal,
    "normal",
    input.onApplicationSiteKeyChange,
  );
  console.info(
    `[apply] timing application=${bindingKey ?? "unbound"} stage=preparation_queue startedAt=${new Date(queuedAt).toISOString()} completedAt=${new Date().toISOString()} durationMs=${Date.now() - queuedAt}`,
  );
  const run: ApplicationFlowRun = {
    runtime,
    source,
    input,
    options,
    lease,
    timings: [],
    page: null,
    opened: false,
  };
  let handedOff = false;
  try {
    const result = await runApplicationFlow(run);
    if (result.state === "ready" && input.submitAuthorized && bindingKey) {
      handedOff = true;
      handoffExecution(runtime, bindingKey, lease, options?.signal);
    }
    return result;
  } finally {
    if (!handedOff) {
      await closeExtraTabs(run, true);
      lease.release();
    }
  }
}
