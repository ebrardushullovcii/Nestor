import type { ApplyPreparationInput } from "./apply-preparation-authority";
import type { runApplyAgentSafely } from "./apply-agent-safe-run";
import type { ApplyExecutionResult } from "@nestor/contracts";
import { buildPreparationResult } from "@nestor/browser-runtime";

export function recordPreparationFailure(
  executionInput: ApplyPreparationInput,
  outcome: Extract<
    Awaited<ReturnType<typeof runApplyAgentSafely>>,
    { ok: false }
  >,
  targetUrl: string,
  now: () => Date,
): ApplyExecutionResult {
  if (outcome.requestRejected)
    return {
      ...buildPreparationResult({
        executionInput,
        state: "paused",
        summary: "Nestor paused this application",
        detail: outcome.detail,
        questions: [],
        blocker: null,
        checkpoints: [],
        checkpointLabel: "Nestor's AI request was rejected",
        checkpointDetail: outcome.detail,
        checkpointUrls: [targetUrl],
        lastUrl: null,
        now: now().toISOString(),
        nextActionLabel: "Continues when Nestor restarts",
      }),
      requestRejected: true,
      agentTiming: outcome.timing,
    };
  // Whatever went wrong, this run ends as a recorded outcome rather than as
  // a thrown error: a run that disappears leaves the person with a button
  // that does nothing and a record that says it is still going.
  const failed = buildPreparationResult({
    executionInput,
    // A run the model or browser dropped is a failed attempt to try again,
    // not a step waiting on the person.
    state: "failed",
    summary: "Job Finder could not finish this application",
    detail: outcome.detail,
    questions: [],
    blocker: {
      code: "requires_manual_review",
      userActionKind: null,
      summary: "Job Finder could not finish this application.",
      detail: outcome.detail,
      questionIds: [],
      sourceDebugEvidenceRefIds: [],
      url: null,
    },
    checkpoints: [],
    checkpointLabel: "Stopped before the form was finished",
    checkpointDetail: outcome.detail,
    checkpointUrls: [targetUrl],
    lastUrl: null,
    now: now().toISOString(),
    nextActionLabel: "Try this application again",
  });
  return { ...failed, agentTiming: outcome.timing };
}
