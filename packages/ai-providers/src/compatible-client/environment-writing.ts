import type {
  CreateResumeDraftInput,
  ReviseCandidateProfileInput,
  ReviseResumeDraftInput,
  TailorResumeInput,
} from "../shared";
import type { ProfileCopilotReply } from "@nestor/contracts";
import { uniqueStrings } from "../deterministic/utils";
import {
  logFallbackError,
  summarizeError,
} from "../resume-response/resume-draft-completion";
import { runProfileCopilotAgentTask } from "../assistant-tasks/profile-copilot-task";
import { runResumeEditAgentTask } from "../assistant-tasks/resume-edit-task";
import { runResumeGenerationAgentTask } from "../assistant-tasks/resume-generation-task";
import { getAiProviderAccessFailure } from "../provider-routing/ai-provider-access-failure";
import { buildResumeRewriteProposalPrompt } from "./compatible-resume-writing";
import type { EnvironmentClientState } from "./environment-client-state";

/** The agent's opening placeholder before it has worked; never an answer. */
/** What the Resume Assistant says when the AI could not answer at all. */
const RESUME_ASSISTANT_UNAVAILABLE_REPLY =
  "The AI could not answer this time, so nothing was changed. Send the request again.";

const RESUME_EDIT_PLACEHOLDER_CONTENT =
  /^I am reviewing the requested résumé change against the saved evidence\.?$/u;

/**
 * A resume the AI could not write is a failure, not a built-in draft in its
 * place (ADR 0041): the job keeps the resume it had and the person is told.
 */
function resumeWritingFailed(error: unknown): Error {
  const accessFailure = getAiProviderAccessFailure(error);
  if (accessFailure) return new Error(accessFailure.message, { cause: error });
  const timedOut = /timed out/i.test(summarizeError(error));
  return new Error(
    timedOut
      ? "The AI could not write this resume in time, so nothing was changed. Try again."
      : "The AI could not write this resume, so nothing was changed. Try again.",
    { cause: error },
  );
}

export const PROFILE_ASSISTANT_UNFINISHED_MESSAGE =
  "The Assistant stopped before it could finish this request, so nothing was changed. Your question is kept; ask it again or say it another way.";

/** The Assistant ran twice without finishing and prepared nothing. */
export class ProfileCopilotUnfinishedError extends Error {
  constructor() {
    super(PROFILE_ASSISTANT_UNFINISHED_MESSAGE);
    this.name = "ProfileCopilotUnfinishedError";
  }
}

/**
 * Stops a fresh run can plausibly get past: the model circled without a
 * change, or ran out of turns. A time-budget stop already used the whole
 * wait, and a refused external action or a question for the person would
 * stop the same way again.
 */
function shouldRetryUnfinishedProfileRun(reply: ProfileCopilotReply): boolean {
  const stopReason = reply.executionReceipt?.stopReason;
  return (
    stopReason === "no_progress" ||
    stopReason === "emergency_ceiling" ||
    stopReason === "cost_budget"
  );
}

export async function createResumeDraftViaEnvironment(
  state: EnvironmentClientState,
  input: CreateResumeDraftInput,
) {
  const { selectResumeGenerationClient, aggressiveClient } = state;
  const modelClient = selectResumeGenerationClient(input);
  const providerLabel =
    modelClient === aggressiveClient ? "Aggressive AI" : "Primary AI";
  try {
    const generated = await runResumeGenerationAgentTask({
      client: modelClient,
      request: input,
      substantivePrompt: buildResumeRewriteProposalPrompt(
        input.searchPreferences.tailoringMode,
        Boolean(input.currentResume),
      ),
    });
    const model = modelClient.getStatus().model;
    return {
      ...generated,
      notes:
        generated.generationProvenance?.method === "ai"
          ? uniqueStrings([
              ...generated.notes,
              `Generated with ${providerLabel}${model ? ` (${model})` : ""}.`,
            ])
          : generated.notes,
    };
  } catch (error) {
    logFallbackError("createResumeDraft", error);
    throw resumeWritingFailed(error);
  }
}

export async function reviseResumeDraftViaEnvironment(
  state: EnvironmentClientState,
  input: ReviseResumeDraftInput,
) {
  const { aggressiveClient, primaryClient, createFallbackExecutionReceipt } =
    state;
  // Model-backed review and section regeneration on an aggressive draft
  // stays on the aggressive provider so the whole lifecycle uses one
  // model; without a known aggressive strength the primary provider runs.
  const editClient =
    input.tailoringStrength === "aggressive" ? aggressiveClient : primaryClient;
  try {
    const reply = await runResumeEditAgentTask({
      client: editClient,
      request: input,
    });
    if (reply.executionReceipt?.stopReason === "completed") return reply;
    // Names and outcomes only, never content: without this a stopped
    // Assistant run left no trace of what it spent its budget on.
    console.warn(
      `[AI Provider] reviseResumeDraft stopped (${reply.executionReceipt?.stopReason ?? "unknown"}) after ${reply.executionReceipt?.providerCalls ?? 0} model calls: ${(
        reply.executionReceipt?.toolReceipts ?? []
      )
        .map(
          (receipt) =>
            `${receipt.toolName}:${receipt.outcome}${receipt.durationMs >= 5_000 ? `(${Math.round(receipt.durationMs / 1_000)}s)` : ""}`,
        )
        .join(", ")}`,
    );
    // A run that stopped on its time or progress budget may still have
    // produced the answer: a grounded patch, or a plain explanation of
    // what could not be done. Throwing that away for the deterministic
    // fallback cost the user the model's work. Keep it, with the receipt
    // saying honestly how the run ended.
    if (
      reply.patches.length > 0 ||
      (reply.content.trim().length > 0 &&
        !RESUME_EDIT_PLACEHOLDER_CONTENT.test(reply.content))
    ) {
      return reply;
    }
    return {
      content: RESUME_ASSISTANT_UNAVAILABLE_REPLY,
      patches: [],
      executionReceipt: createFallbackExecutionReceipt(
        "resume_guided_edit",
        "no_progress",
      ),
    };
  } catch (error) {
    logFallbackError("reviseResumeDraft", error);
    return {
      content: RESUME_ASSISTANT_UNAVAILABLE_REPLY,
      patches: [],
      executionReceipt: createFallbackExecutionReceipt(
        "resume_guided_edit",
        "permanent_failure",
      ),
    };
  }
}

export async function reviseCandidateProfileViaEnvironment(
  state: EnvironmentClientState,
  input: ReviseCandidateProfileInput,
) {
  const { primaryClient, createFallbackExecutionReceipt } = state;
  try {
    let primaryReply = await runProfileCopilotAgentTask({
      client: primaryClient,
      request: input,
    });

    // A run that stops short of finish_task used to be thrown away whole,
    // proposals included (a live "add a target role" run). A run that
    // stopped with nothing prepared gets one fresh attempt; one that
    // prepared cards keeps them, and its receipt tells the service it
    // stopped early.
    if (
      shouldRetryUnfinishedProfileRun(primaryReply) &&
      primaryReply.patchGroups.length === 0
    ) {
      primaryReply = await runProfileCopilotAgentTask({
        client: primaryClient,
        request: input,
      });
    }

    // Nothing prepared and not finished: the question stays on screen
    // with Ask again under it. No rule-made edit stands in (ADR 0041).
    if (
      primaryReply.executionReceipt?.stopReason !== "completed" &&
      primaryReply.patchGroups.length === 0
    ) {
      throw new ProfileCopilotUnfinishedError();
    }
    return primaryReply;
  } catch (error) {
    if (error instanceof ProfileCopilotUnfinishedError) {
      throw error;
    }
    logFallbackError("reviseCandidateProfile", error);
    // The service turns this into the outage message on screen.
    return {
      content: PROFILE_ASSISTANT_UNFINISHED_MESSAGE,
      patchGroups: [],
      executionReceipt: createFallbackExecutionReceipt(
        "profile_copilot",
        "permanent_failure",
      ),
    };
  }
}

export async function tailorResumeViaEnvironment(
  state: EnvironmentClientState,
  input: TailorResumeInput,
) {
  const { selectResumeGenerationClient } = state;
  const modelClient = selectResumeGenerationClient(input);
  try {
    return await modelClient.tailorResume(input);
  } catch (error) {
    logFallbackError("tailorResume", error);
    throw resumeWritingFailed(error);
  }
}
