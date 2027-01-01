import { AgentTaskExecutionReceiptSchema } from "@nestor/contracts";
import type {
  AgentCapableJobFinderAiClient,
  ChatWithToolsOptions,
  CreateResumeDraftInput,
  JobFinderAiClient,
  OpenAiCompatibleJobFinderAiClientOptions,
  StringMap,
  TailorResumeInput,
} from "./shared";
import { createDeterministicJobFinderAiClient } from "./deterministic/client";
import {
  DEFAULT_AGGRESSIVE_RESUME_MODEL,
  DEFAULT_AGGRESSIVE_RESUME_MODEL_API_MODE,
  DEFAULT_AGGRESSIVE_RESUME_MODEL_REASONING_EFFORT,
  DEFAULT_OPENCODE_GO_BASE_URL,
  DEFAULT_TEXT_MODEL,
  DEFAULT_TEXT_MODEL_API_MODE,
  DEFAULT_TEXT_MODEL_REASONING_EFFORT,
} from "./provider-routing/default-model-route";
import {
  parseModelApiMode,
  parseModelReasoningEffort,
  resolveTaskReasoningEffortsFromEnvironment,
} from "./transport/model-route-options";
import {
  parseConfiguredBoolean,
  parseConfiguredPositiveInteger,
} from "./transport/model-request-transport";
import { createBrowserVisualAnalysisProviderFromEnvironment } from "./browser-observations/browser-observation-provider";
import {
  AiProviderNotConfiguredError,
  NO_AI_PROVIDER_REASON,
} from "./provider-routing/ai-provider-access-failure";
import { createCompatibleClientState } from "./compatible-client/compatible-client-state";
import { parseConfiguredTimeoutMs } from "./compatible-client/provider-timeouts";
import {
  extractProfileFromResume,
  extractResumeImportStage,
  adjudicateResumeImportCandidates,
} from "./compatible-client/compatible-resume-import";
import {
  createResumeDraft,
  reviseResumeDraft,
  reviseCandidateProfile,
  tailorResume,
} from "./compatible-client/compatible-resume-writing";
import {
  assessJobFit,
  judgeJobFits,
  checkResumeClaims,
} from "./compatible-client/compatible-fit-judgment";
import { extractJobsFromPage } from "./compatible-client/compatible-listing-extraction";
import { chatWithTools } from "./compatible-client/compatible-tool-chat";
import {
  extractResumeImportStageViaEnvironment,
  adjudicateResumeImportCandidatesViaEnvironment,
} from "./compatible-client/environment-import";
import {
  createResumeDraftViaEnvironment,
  reviseResumeDraftViaEnvironment,
  reviseCandidateProfileViaEnvironment,
  tailorResumeViaEnvironment,
} from "./compatible-client/environment-writing";
import {
  assessJobFitViaEnvironment,
  checkResumeClaimsViaEnvironment,
  judgeJobFitsViaEnvironment,
  extractJobsFromPageViaEnvironment,
  analyzeBrowserVisualSnapshotViaEnvironment,
  chatWithToolsViaEnvironment,
} from "./compatible-client/environment-fit-and-browser";
import type {
  EnvironmentClientState,
  EnvironmentFallbackStopReason,
} from "./compatible-client/environment-client-state";

export { normalizeModelUsage } from "./model-requests/model-token-usage";

export function createOpenAiCompatibleJobFinderAiClient(
  options: OpenAiCompatibleJobFinderAiClientOptions,
): AgentCapableJobFinderAiClient {
  const state = createCompatibleClientState(options);

  return {
    getStatus() {
      return state.status;
    },
    extractProfileFromResume(input) {
      return extractProfileFromResume(state, input);
    },
    extractResumeImportStage(input) {
      return extractResumeImportStage(state, input);
    },
    adjudicateResumeImportCandidates(input) {
      return adjudicateResumeImportCandidates(state, input);
    },
    createResumeDraft(input) {
      return createResumeDraft(state, input);
    },
    reviseResumeDraft(input) {
      return reviseResumeDraft(state, input);
    },
    reviseCandidateProfile(input) {
      return reviseCandidateProfile(state, input);
    },
    tailorResume(input) {
      return tailorResume(state, input);
    },
    assessJobFit(input) {
      return assessJobFit(state, input);
    },
    judgeJobFits(input) {
      return judgeJobFits(state, input);
    },
    checkResumeClaims(input) {
      return checkResumeClaims(state, input);
    },
    extractJobsFromPage(input) {
      return extractJobsFromPage(state, input);
    },
    chatWithTools(messages, tools, options?: ChatWithToolsOptions) {
      return chatWithTools(state, messages, tools, options);
    },
  };
}

/** Why a stage used the built-in reader when no model is available at all. */
export { NO_AI_PROVIDER_REASON } from "./provider-routing/ai-provider-access-state";

export function createJobFinderAiClientFromEnvironment(
  env: StringMap = process.env,
): JobFinderAiClient {
  const apiKey = env.NESTOR_AI_API_KEY;
  const parsedRequestTimeoutMs = parseConfiguredTimeoutMs(
    env.NESTOR_AI_TIMEOUT_MS,
  );
  const parsedResumeExtractionTimeoutMs = parseConfiguredTimeoutMs(
    env.NESTOR_AI_RESUME_TIMEOUT_MS,
  );
  // Liveness and retry knobs shared by every model route (see ADR 0020).
  const parsedResilience = {
    idleTimeoutMs: parseConfiguredTimeoutMs(env.NESTOR_AI_IDLE_TIMEOUT_MS),
    searchModelProgressIdleTimeoutMs: parseConfiguredTimeoutMs(
      env.NESTOR_AI_SEARCH_MODEL_PROGRESS_IDLE_TIMEOUT_MS,
    ),
    streaming: parseConfiguredBoolean(env.NESTOR_AI_STREAMING),
    retryBaseDelayMs: parseConfiguredPositiveInteger(
      env.NESTOR_AI_RETRY_BASE_DELAY_MS,
      0,
    ),
  };

  const browserVisualProvider =
    createBrowserVisualAnalysisProviderFromEnvironment(env);

  if (!apiKey) {
    const deterministicClient = createDeterministicJobFinderAiClient(
      undefined,
      { generationReason: "no_provider_configured" },
    );

    return {
      ...deterministicClient,
      // The local utilities still work, but there is no configured model.
      getStatus: () => ({
        ...deterministicClient.getStatus(),
        ready: false,
        detail: NO_AI_PROVIDER_REASON,
      }),
      createResumeDraft() {
        return Promise.reject(new AiProviderNotConfiguredError());
      },
      // The model ships with the product, so a missing one is an outage, not
      // a setup step. Without these markers an import finished "Ready" and
      // the Assistant answered "I could not turn it into a safe edit", and
      // nobody could tell the AI had never been asked.
      async extractResumeImportStage(input) {
        const result =
          await deterministicClient.extractResumeImportStage(input);
        return input.stage === "shared_memory"
          ? result
          : {
              ...result,
              fallback: {
                kind: "provider_error" as const,
                reason: NO_AI_PROVIDER_REASON,
              },
            };
      },
      async reviseCandidateProfile(input) {
        const reply = await deterministicClient.reviseCandidateProfile(input);
        const timestamp = new Date().toISOString();
        return {
          ...reply,
          executionReceipt: AgentTaskExecutionReceiptSchema.parse({
            taskId: `profile_copilot_unavailable_${Date.now()}`,
            capability: "profile_copilot",
            startedAt: timestamp,
            completedAt: timestamp,
            durationMs: 0,
            model: null,
            reasoningEffort: null,
            providerCalls: 0,
            repairAttempts: 0,
            fallbackUsed: true,
            stopReason: "permanent_failure",
            finalValidationIssues: [],
            toolReceipts: [],
          }),
        };
      },
      analyzeBrowserVisualSnapshot: (input) =>
        browserVisualProvider.analyzeBrowserVisualSnapshot(input),
    };
  }

  const primaryRoute = {
    baseUrl: env.NESTOR_AI_BASE_URL ?? DEFAULT_OPENCODE_GO_BASE_URL,
    model: env.NESTOR_AI_MODEL ?? DEFAULT_TEXT_MODEL,
    apiMode:
      parseModelApiMode(env.NESTOR_AI_API_MODE) ?? DEFAULT_TEXT_MODEL_API_MODE,
  };
  const taskReasoningEfforts = resolveTaskReasoningEffortsFromEnvironment(
    env,
    primaryRoute.model,
  );
  const primaryClient = createOpenAiCompatibleJobFinderAiClient({
    apiKey,
    ...primaryRoute,
    reasoningEffort:
      parseModelReasoningEffort(env.NESTOR_AI_REASONING_EFFORT) ??
      DEFAULT_TEXT_MODEL_REASONING_EFFORT,
    agentReasoningEffort:
      parseModelReasoningEffort(env.NESTOR_AI_AGENT_REASONING_EFFORT) ??
      parseModelReasoningEffort(env.NESTOR_AI_REASONING_EFFORT) ??
      DEFAULT_TEXT_MODEL_REASONING_EFFORT,
    taskReasoningEfforts,
    label: "AI resume agent",
    requestTimeoutMs: parsedRequestTimeoutMs,
    resumeExtractionTimeoutMs: parsedResumeExtractionTimeoutMs,
    ...parsedResilience,
  });
  // Aggressive resume tailoring uses its own model route rather than the
  // primary provider. DeepSeek V4.1 Flash uses Chat
  // Completions; reasoning effort is read from its own env var so it is
  // always applied (defaults to `high` when not configured). See ADR 0019.
  const aggressiveModel =
    env.NESTOR_AI_AGGRESSIVE_MODEL?.trim() || DEFAULT_AGGRESSIVE_RESUME_MODEL;
  const aggressiveClient = createOpenAiCompatibleJobFinderAiClient({
    apiKey,
    baseUrl: env.NESTOR_AI_BASE_URL ?? DEFAULT_OPENCODE_GO_BASE_URL,
    model: aggressiveModel,
    apiMode:
      parseModelApiMode(env.NESTOR_AI_AGGRESSIVE_API_MODE) ??
      DEFAULT_AGGRESSIVE_RESUME_MODEL_API_MODE,
    reasoningEffort:
      parseModelReasoningEffort(env.NESTOR_AI_AGGRESSIVE_REASONING_EFFORT) ??
      DEFAULT_AGGRESSIVE_RESUME_MODEL_REASONING_EFFORT,
    // The writer and resume edits keep the aggressive effort; its fact checks
    // use the same check effort as every other level. At the writer's effort
    // one check took about two minutes on a real resume.
    taskReasoningEfforts: resolveTaskReasoningEffortsFromEnvironment(
      env,
      aggressiveModel,
    ),
    label: "Aggressive AI resume agent",
    requestTimeoutMs: parsedRequestTimeoutMs,
    resumeExtractionTimeoutMs: parsedResumeExtractionTimeoutMs,
    ...parsedResilience,
  });
  function selectResumeGenerationClient(
    input: CreateResumeDraftInput | TailorResumeInput,
  ): AgentCapableJobFinderAiClient {
    const effectiveTailoringMode = input.searchPreferences.tailoringMode;
    return effectiveTailoringMode === "aggressive"
      ? aggressiveClient
      : primaryClient;
  }
  function createFallbackExecutionReceipt(
    capability: string,
    stopReason: EnvironmentFallbackStopReason,
  ) {
    const timestamp = new Date().toISOString();
    return AgentTaskExecutionReceiptSchema.parse({
      taskId: `${capability}_fallback_${Date.now()}`,
      capability,
      startedAt: timestamp,
      completedAt: timestamp,
      durationMs: 0,
      model: primaryClient.getStatus().model ?? null,
      reasoningEffort: null,
      providerCalls: 0,
      repairAttempts: 0,
      fallbackUsed: true,
      stopReason,
      finalValidationIssues: [],
      toolReceipts: [],
    });
  }
  const state: EnvironmentClientState = {
    primaryClient,
    selectResumeGenerationClient,
    aggressiveClient,
    createFallbackExecutionReceipt,
    browserVisualProvider,
  };

  return {
    getStatus() {
      return primaryClient.getStatus();
    },
    // No rule-made stand-in when a model call fails (ADR 0041): the failure
    // is reported and what the person had stays as it was.
    extractProfileFromResume(input) {
      return primaryClient.extractProfileFromResume(input);
    },
    extractResumeImportStage(input) {
      return extractResumeImportStageViaEnvironment(state, input);
    },
    adjudicateResumeImportCandidates(input) {
      return adjudicateResumeImportCandidatesViaEnvironment(state, input);
    },
    createResumeDraft(input) {
      return createResumeDraftViaEnvironment(state, input);
    },
    reviseResumeDraft(input) {
      return reviseResumeDraftViaEnvironment(state, input);
    },
    reviseCandidateProfile(input) {
      return reviseCandidateProfileViaEnvironment(state, input);
    },
    tailorResume(input) {
      return tailorResumeViaEnvironment(state, input);
    },
    assessJobFit(input) {
      return assessJobFitViaEnvironment(state, input);
    },
    // A failed check leaves the lines unchecked for the person to look at;
    // no rule stands in for the model's verdict (ADR 0041).
    checkResumeClaims(input) {
      return checkResumeClaimsViaEnvironment(state, input);
    },
    judgeJobFits(input) {
      return judgeJobFitsViaEnvironment(state, input);
    },
    extractJobsFromPage(input) {
      return extractJobsFromPageViaEnvironment(state, input);
    },
    analyzeBrowserVisualSnapshot(input) {
      return analyzeBrowserVisualSnapshotViaEnvironment(state, input);
    },
    chatWithTools(messages, tools, options?: ChatWithToolsOptions) {
      return chatWithToolsViaEnvironment(state, messages, tools, options);
    },
  };
}

export { buildResumeRewriteProposalPrompt } from "./compatible-client/compatible-resume-writing";

export {
  PROFILE_ASSISTANT_UNFINISHED_MESSAGE,
  ProfileCopilotUnfinishedError,
} from "./compatible-client/environment-writing";

export { ResumeImportStageUnreadError } from "./compatible-client/environment-import";
