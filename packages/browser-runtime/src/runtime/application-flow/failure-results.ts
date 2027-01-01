import {
  ApplyExecutionResultSchema,
  type ApplyExecutionResult,
} from "@nestor/contracts";
import { ApplicationNavigationError } from "../../page/application-navigation-error";

import type {
  ExecuteApplicationFlowInput,
  ExecuteEasyApplyInput,
} from "../../shared/runtime-types";
import { isTransientPreNavigationTargetError } from "../application-pages/navigation-failure";
import { isHttpUrlLike } from "../application-pages/reusable-page";
import { buildPreparationResult } from "../../prepare-only/preparation-result";

export function buildUnsupportedApplyResult(input: {
  job: ExecuteEasyApplyInput["job"];
  startedAt: string;
  mode: "easy_apply" | ExecuteApplicationFlowInput["mode"];
  targetUrl?: string | null;
  visualEvidence?: ApplyExecutionResult["visualEvidence"];
  visualObservationSets?: ApplyExecutionResult["visualObservationSets"];
  visualCheckpoints?: ApplyExecutionResult["visualCheckpoints"];
}): ApplyExecutionResult {
  const targetUrl =
    input.targetUrl ?? input.job.applicationUrl ?? input.job.canonicalUrl;
  const prepareOnly = input.mode === "prepare_only";

  return ApplyExecutionResultSchema.parse({
    state: "unsupported",
    summary: "Apply automation is not available for generic target flows",
    detail: prepareOnly
      ? `The current runtime does not yet support review-safe apply preparation for '${input.job.title}'. Use the learned target guidance to continue manually.`
      : `The current runtime does not submit applications automatically for '${input.job.title}'. Use the learned target guidance to continue manually.`,
    submittedAt: null,
    outcome: null,
    questions: [],
    blocker: {
      code: "unsupported_apply_path",
      summary: prepareOnly
        ? "The generic runtime does not support review-safe apply preparation."
        : "The generic runtime does not support automated application submission.",
      detail:
        "Use the learned target guidance to continue this application manually.",
      questionIds: [],
      sourceDebugEvidenceRefIds: [],
      url: targetUrl,
    },
    consentDecisions: [],
    replay: {
      sourceInstructionArtifactId: null,
      sourceDebugEvidenceRefIds: [],
      lastUrl: targetUrl,
      checkpointUrls: targetUrl ? [targetUrl] : [],
    },
    visualEvidence: input.visualEvidence ?? [],
    visualObservationSets: input.visualObservationSets ?? [],
    visualCheckpoints: input.visualCheckpoints ?? [],
    nextActionLabel: "Open the listing manually",
    checkpoints: [
      {
        id: `checkpoint_${input.job.id}_generic_apply_unsupported`,
        at: input.startedAt,
        label: "Apply automation unavailable",
        detail: prepareOnly
          ? "This target uses the generic debugger flow, so application preparation and submission stay manual until a target-agnostic runtime exists."
          : "This target uses the generic debugger flow, so submission stays manual until a target-agnostic apply runtime exists.",
        state: "unsupported",
        visualEvidence: input.visualEvidence ?? [],
      },
    ],
  });
}

export function buildMissingResumeResult(
  input: ExecuteApplicationFlowInput,
  targetUrl: string,
  startedAt: string,
): ApplyExecutionResult {
  const detail =
    "The production runtime refused to open the application because the approved application resume is missing or does not belong to this job.";
  return buildPreparationResult({
    executionInput: input,
    state: "failed",
    summary: "Approved resume export is missing",
    detail,
    questions: [],
    blocker: {
      code: "missing_resume",
      summary: "A current approved resume export is required.",
      detail,
      questionIds: [],
      sourceDebugEvidenceRefIds: [],
      url: isHttpUrlLike(targetUrl) ? targetUrl : null,
    },
    checkpoints: [],
    checkpointLabel: "Stopped before opening the application",
    checkpointDetail: detail,
    checkpointUrls: isHttpUrlLike(targetUrl) ? [targetUrl] : [],
    lastUrl: isHttpUrlLike(targetUrl) ? targetUrl : null,
    now: startedAt,
    nextActionLabel: "Export and approve the tailored resume",
  });
}

/** The page never opened: a failure to try again, not a Needs-you step. */
function buildUnopenedResult(
  input: ExecuteApplicationFlowInput,
  targetUrl: string,
  summary: string,
  detail: string,
): ApplyExecutionResult {
  return buildPreparationResult({
    executionInput: input,
    state: "failed",
    summary,
    detail,
    questions: [],
    blocker: {
      code: "application_page_unreachable",
      summary: `${summary}.`,
      detail,
      questionIds: [],
      sourceDebugEvidenceRefIds: [],
      url: isHttpUrlLike(targetUrl) ? targetUrl : null,
    },
    checkpoints: [],
    checkpointLabel: "Failed before the application page opened",
    checkpointDetail: detail,
    checkpointUrls: isHttpUrlLike(targetUrl) ? [targetUrl] : [],
    lastUrl: isHttpUrlLike(targetUrl) ? targetUrl : null,
    now: new Date().toISOString(),
    nextActionLabel: "Retry preparation",
  });
}

function buildStoppedSafelyResult(
  input: ExecuteApplicationFlowInput,
  targetUrl: string,
  errorDetail: string,
): ApplyExecutionResult {
  const detail = `The runtime stopped without submitting after browser preparation failed: ${errorDetail}`;
  return buildPreparationResult({
    executionInput: input,
    summary: "Application preparation stopped safely",
    detail,
    questions: [],
    blocker: {
      code: "requires_manual_review",
      summary: "The live application page needs manual review.",
      detail,
      questionIds: [],
      sourceDebugEvidenceRefIds: [],
      url: targetUrl,
    },
    checkpoints: [],
    checkpointLabel: "Stopped after a safe browser failure",
    checkpointDetail: detail,
    checkpointUrls: [targetUrl],
    lastUrl: targetUrl,
    now: new Date().toISOString(),
    nextActionLabel: "Inspect the application page manually",
  });
}

/** What to report when opening the page or filling the form threw. */
export function buildBrowserFailureResult(failure: {
  error: unknown;
  input: ExecuteApplicationFlowInput;
  targetUrl: string;
  /** A tab was opened for this application. */
  hadPage: boolean;
  /** The application page itself opened. */
  opened: boolean;
}): ApplyExecutionResult {
  const { error, input, targetUrl } = failure;
  const errorDetail =
    error instanceof Error
      ? error.message
      : "The application page could not be inspected safely.";
  if (error instanceof ApplicationNavigationError) {
    // The employer page never opened, so this is a technical failure,
    // not a Needs-you step: report it failed with causal-free copy.
    // Raw transport detail stays in session diagnostics only.
    return buildUnopenedResult(
      input,
      targetUrl,
      error.userSummary,
      error.userDetail,
    );
  }
  if (
    !failure.hadPage &&
    /Close a browser tab before opening another/i.test(errorDetail)
  ) {
    // The embedded browser refused a new tab for this application,
    // so no page ever opened and there is nothing for the person
    // to look at: a failure to try again, not a Needs-you step.
    return buildUnopenedResult(
      input,
      targetUrl,
      "The Job Finder browser has too many tabs open",
      "Job Finder could not open this application because its browser already has as many tabs as it allows. Nothing was sent. Close tabs you no longer need, then try again.",
    );
  }
  if (!failure.opened && isTransientPreNavigationTargetError(error)) {
    // Browser target closed before the application page opened:
    // this is a technical failure to retry, not a Needs-you step.
    return buildUnopenedResult(
      input,
      targetUrl,
      "The browser tab closed before the page opened",
      `Job Finder could not open this application because the browser tab closed during preparation (${errorDetail}). Nothing was sent. Try again.`,
    );
  }
  return buildStoppedSafelyResult(input, targetUrl, errorDetail);
}
