import type {
  CandidateApplicationHistory,
  JobDetail,
  JobSearchPreferences,
  ApplicationAuthorityEnvelope,
  CandidateReusableAnswer,
} from "@nestor/contracts";
import type { ApplyPreparationInput } from "./apply-preparation-authority";

import { runAgentApplicationPreparation } from "./apply-preparation-run";
import type { AgentApplicationPreparationInput } from "./apply-agent-preparation-input";
import type { ApplicationLetterDependencies } from "../documents/application-letter-provider";
import {
  type ExecuteApplicationFlowInput,
  buildPreparationResult,
} from "@nestor/browser-runtime";
import { applyingConversationKey } from "./apply-conversation-key";
import { withModelProviderProgress } from "@nestor/ai-providers";
import type { LLMClient } from "@nestor/browser-agent";

/**
 * Builds the callback the browser layer calls once it has the page open.
 *
 * When this build has no model available, the application stops with an
 * outage in plain words. It is never presented as something to set up: the
 * model is part of the product, so its absence is Job Finder's problem.
 */
type ApplyFormPreparerInput = {
  history?: CandidateApplicationHistory;
  relatedPostings?: JobDetail["relatedPostings"];
  earlierApplications?: JobDetail["earlierApplications"];
  executionInput: ApplyPreparationInput;
  applicationRecordId?: string;
  searchPreferences?: JobSearchPreferences | undefined;
  aiClient: Parameters<typeof toApplyLlmClient>[0];
  siteLabel: string;
  employerPacing?: AgentApplicationPreparationInput["employerPacing"];
  siteQuotaCooldown?: AgentApplicationPreparationInput["siteQuotaCooldown"];
  letters?:
    | Omit<ApplicationLetterDependencies, "application" | "signal">
    | undefined;
  envelope?: ApplicationAuthorityEnvelope | null;
  onPrepared?: AgentApplicationPreparationInput["onPrepared"];
  onProgress?: AgentApplicationPreparationInput["onProgress"];
  readReusableAnswers?: AgentApplicationPreparationInput["readReusableAnswers"];
  reusableAnswers?: CandidateReusableAnswer[];
  submitApplication?: AgentApplicationPreparationInput["submitApplication"];
  recordSendOutcome?: AgentApplicationPreparationInput["recordSendOutcome"];
  initialQuestionContexts?: AgentApplicationPreparationInput["initialQuestionContexts"];
  initialPickerAttempts?: AgentApplicationPreparationInput["initialPickerAttempts"];
  uploadsConfirmedByPerson?: readonly string[];
  earlierAttachments?: AgentApplicationPreparationInput["earlierAttachments"];
  priorUploadReceipts?: AgentApplicationPreparationInput["priorUploadReceipts"];
  earlierActivity?: AgentApplicationPreparationInput["earlierActivity"];
  earlierQuestionAnswers?: AgentApplicationPreparationInput["earlierQuestionAnswers"];
  pendingQuestions?: AgentApplicationPreparationInput["pendingQuestions"];
  openNeedsYouQuestions?: AgentApplicationPreparationInput["openNeedsYouQuestions"];
  earlierAttemptProgress?: AgentApplicationPreparationInput["earlierAttemptProgress"];
  uncertainSendObservations?: AgentApplicationPreparationInput["uncertainSendObservations"];
  reportedNonDeliveries?: AgentApplicationPreparationInput["reportedNonDeliveries"];
  priorUncertainSendIds?: AgentApplicationPreparationInput["priorUncertainSendIds"];
  receiptOnly?: AgentApplicationPreparationInput["receiptOnly"];
  priorWaitingSend?: AgentApplicationPreparationInput["priorWaitingSend"];
  readApplicationHistory?: AgentApplicationPreparationInput["readApplicationHistory"];
  readPriorSiteSendOutcomes?: AgentApplicationPreparationInput["readPriorSiteSendOutcomes"];
  saveAttemptProgress?: AgentApplicationPreparationInput["saveAttemptProgress"];
  siteProfile?: AgentApplicationPreparationInput["siteProfile"];
  saveSendObservation?: AgentApplicationPreparationInput["saveSendObservation"];
  replay?: AgentApplicationPreparationInput["replay"];
  earlierLetterText?: AgentApplicationPreparationInput["earlierLetterText"];
  initialUnansweredPickerQuestions?: AgentApplicationPreparationInput["initialUnansweredPickerQuestions"];
  now?: () => Date;
};

type PrepareForm = NonNullable<
  ExecuteApplicationFlowInput["prepareApplicationForm"]
>;

type PrepareFormPage = Parameters<PrepareForm>[0];

export function createApplyFormPreparer(
  input: ApplyFormPreparerInput,
): PrepareForm {
  // One preparer belongs to one application flow. The second invocation on
  // a host switch receives the first review as history, never as live state.
  let embedded: EmbeddedPreparation | undefined;
  return async ({
    session,
    currentUrl,
    startedAt,
    signal,
    onProgress,
    companion,
  }) => {
    const previous =
      companion?.state === "active" ? companion.previous : undefined;
    const prior = previous ? embedded : undefined;

    const llmClient = toApplyLlmClient(
      input.aiClient,
      applyingConversationKey(input.executionInput.profile),
    );
    if (!llmClient) {
      const detail =
        "Job Finder could not fill this application in because its assistant is unavailable right now. Nothing was changed on the site. Try again shortly.";
      return buildPreparationResult({
        executionInput: input.executionInput,
        // The person cannot resolve a missing model. Persist this as a failed
        // attempt so recovery offers Try again without adding a Needs-you
        // blocker or pretending a form is ready.
        state: "failed",
        summary: "Job Finder could not fill this application in",
        detail,
        questions: [],
        blocker: null,
        checkpoints: [],
        checkpointLabel: "Stopped before filling anything in",
        checkpointDetail: detail,
        checkpointUrls: [],
        lastUrl: null,
        now: (input.now ?? (() => new Date()))().toISOString(),
        nextActionLabel: "Try this application again shortly",
      });
    }

    const status = input.aiClient.getStatus?.() ?? null;
    const reportProgress =
      input.onProgress || onProgress
        ? async (
            progress: Parameters<
              NonNullable<AgentApplicationPreparationInput["onProgress"]>
            >[0],
          ) => {
            await input.onProgress?.(progress);
            await onProgress?.(progress);
          }
        : undefined;
    let lastProgress: Parameters<NonNullable<typeof reportProgress>>[0] = {
      step: 0,
      progressSteps: 0,
      elapsedMs: 0,
      note: "reading the application form",
    };
    let waitingForProvider = false;
    const progress = (value: typeof lastProgress) => {
      lastProgress = value;
      return reportProgress?.({
        ...value,
        note: waitingForProvider ? "waiting for the AI provider" : value.note,
      });
    };
    return withModelProviderProgress(
      (waiting) => {
        waitingForProvider = waiting;
        void progress(lastProgress);
      },
      () =>
        runAgentApplicationPreparation({
          ...(input.history ? { history: input.history } : {}),
          relatedPostings: input.relatedPostings,
          earlierApplications: input.earlierApplications,
          session,
          currentUrl,
          executionInput: input.executionInput,
          ...(input.applicationRecordId
            ? { applicationRecordId: input.applicationRecordId }
            : {}),
          searchPreferences: input.searchPreferences,
          llmClient,
          ...(status?.modelContextWindowTokens
            ? { modelContextWindowTokens: status.modelContextWindowTokens }
            : {}),
          questionReadCacheScope: input.aiClient,
          ...previousApplyInputs(input),
          startedAt,
          siteLabel: input.siteLabel,
          providerLabel: status?.label ?? null,
          modelLabel: status?.model ?? null,
          ...(input.letters ? { letters: input.letters } : {}),
          ...(input.envelope ? { envelope: input.envelope } : {}),
          ...companionApplyInputs(input, companion, previous, prior),
          onPrepared(outcome) {
            if (companion?.state === "available") {
              embedded = outcome;
              const request = outcome.result.companionContinuation;
              if (request === "keep_page")
                companion.requestContinuation(request);
              else if (request || outcome.result.handoffEntryUrl)
                companion.requestContinuation({
                  entryUrl: outcome.result.handoffEntryUrl ?? null,
                  afterFailedSend: !!request?.failedSendIds.length,
                });
            }
            input.onPrepared?.(outcome);
          },
          ...(input.recordSendOutcome
            ? { recordSendOutcome: input.recordSendOutcome }
            : {}),
          ...(input.submitApplication
            ? { submitApplication: input.submitApplication }
            : {}),
          onProgress: progress,
          ...(signal ? { signal } : {}),
          ...(input.now ? { now: input.now } : {}),
        }),
    );
  };
}

function previousApplyInputs(input: ApplyFormPreparerInput) {
  return {
    ...(input.reusableAnswers
      ? { reusableAnswers: input.reusableAnswers }
      : {}),
    ...(input.readReusableAnswers
      ? { readReusableAnswers: input.readReusableAnswers }
      : {}),
    ...(input.initialQuestionContexts
      ? { initialQuestionContexts: input.initialQuestionContexts }
      : {}),
    ...(input.initialPickerAttempts
      ? { initialPickerAttempts: input.initialPickerAttempts }
      : {}),
    ...(input.uploadsConfirmedByPerson?.length
      ? { uploadsConfirmedByPerson: input.uploadsConfirmedByPerson }
      : {}),
    ...(input.earlierAttachments?.length
      ? { earlierAttachments: input.earlierAttachments }
      : {}),
    ...(input.priorUploadReceipts?.length
      ? { priorUploadReceipts: input.priorUploadReceipts }
      : {}),
    ...(input.replay ? { replay: input.replay } : {}),
    ...(input.earlierLetterText
      ? { earlierLetterText: input.earlierLetterText }
      : {}),
    ...employerPacingInputs(input),
    earlierQuestionAnswers: input.earlierQuestionAnswers,
    pendingQuestions: input.pendingQuestions,
    openNeedsYouQuestions: input.openNeedsYouQuestions,
    earlierAttemptProgress: input.earlierAttemptProgress,
    uncertainSendObservations: input.uncertainSendObservations,
    reportedNonDeliveries: input.reportedNonDeliveries,
    ...(input.priorUncertainSendIds?.length
      ? { priorUncertainSendIds: input.priorUncertainSendIds }
      : {}),
    ...(input.receiptOnly ? { receiptOnly: true } : {}),
    priorWaitingSend: input.priorWaitingSend,
    readApplicationHistory: input.readApplicationHistory,
    readPriorSiteSendOutcomes: input.readPriorSiteSendOutcomes,
    saveAttemptProgress: input.saveAttemptProgress,
    siteProfile: input.siteProfile,
    saveSendObservation: input.saveSendObservation,
    ...(input.initialUnansweredPickerQuestions
      ? {
          initialUnansweredPickerQuestions:
            input.initialUnansweredPickerQuestions,
        }
      : {}),
  };
}

function companionApplyInputs(
  input: ApplyFormPreparerInput,
  companion: PrepareFormPage["companion"],
  previous:
    | Extract<
        NonNullable<PrepareFormPage["companion"]>,
        { state: "active" }
      >["previous"]
    | undefined,
  prior: EmbeddedPreparation | undefined,
) {
  const continuation = prior?.result.companionContinuation;
  return {
    ...(companion?.state === "available"
      ? { companion: { state: "available" as const } }
      : companion?.state === "active"
        ? {
            companion: {
              state: "active" as const,
              ...(previous
                ? {
                    previous: {
                      reason: previous.detail,
                      failedSendIds:
                        continuation && continuation !== "keep_page"
                          ? continuation.failedSendIds
                          : [],
                    },
                  }
                : {}),
            },
          }
        : {}),
    ...carriedCompanionWork(input, previous, prior),
  };
}

type EmbeddedPreparation = Parameters<
  NonNullable<AgentApplicationPreparationInput["onPrepared"]>
>[0];

function employerPacingInputs(input: ApplyFormPreparerInput) {
  return {
    ...(input.employerPacing ? { employerPacing: input.employerPacing } : {}),
    ...(input.siteQuotaCooldown !== undefined
      ? { siteQuotaCooldown: input.siteQuotaCooldown }
      : {}),
    ...(input.earlierActivity?.length
      ? { earlierActivity: input.earlierActivity }
      : {}),
  };
}

function carriedCompanionWork(
  input: ApplyFormPreparerInput,
  previous: CompanionPrevious,
  prior: EmbeddedPreparation | undefined,
) {
  return {
    ...(previous
      ? {
          earlierActivity: previous.checkpoints,
          initialQuestionContexts: previous.questionContexts ?? [],
          initialPickerAttempts: previous.pickerAttempts ?? [],
          uploadsConfirmedByPerson: [],
          earlierAttachments: [],
          priorUploadReceipts: [],
          replay: carriedCompanionReplay(input, previous, prior),
          earlierLetterText:
            prior?.reviewCard.letter?.text ?? input.earlierLetterText ?? null,
        }
      : {}),
  };
}

type CompanionPrevious =
  | Extract<
      NonNullable<PrepareFormPage["companion"]>,
      { state: "active" }
    >["previous"]
  | undefined;

function carriedCompanionReplay(
  input: ApplyFormPreparerInput,
  previous: NonNullable<CompanionPrevious>,
  prior: EmbeddedPreparation | undefined,
) {
  return {
    answers: [
      ...(input.replay?.answers ?? []),
      ...(prior?.reviewCard.answers ?? []),
    ],
    attachments: [
      ...(input.replay?.attachments ?? []),
      ...(prior?.reviewCard.attachments ?? []),
    ],
    path: [...(input.replay?.path ?? []), ...(previous.formPath ?? [])],
    formUrl: prior?.reviewCard.pageUrl ?? input.replay?.formUrl,
  };
}

/**
 * Adapts the product's AI client to the shape the apply loop expects.
 *
 * Returns null when this build has no model available. That is an outage, not
 * something the person can configure, and the caller says so in those words.
 */
export function toApplyLlmClient(
  aiClient: {
    getStatus?: () => {
      label: string;
      model: string | null;
      modelContextWindowTokens?: number | null;
    };
    chatWithTools?: (
      messages: Parameters<LLMClient["chatWithTools"]>[0],
      tools: Parameters<LLMClient["chatWithTools"]>[1],
      options?: Parameters<LLMClient["chatWithTools"]>[2] & {
        conversationKey?: string;
      },
    ) => ReturnType<LLMClient["chatWithTools"]>;
  },
  /**
   * One conversation for everything one person's applications ask the
   * model: form turns, question readings and answer checks lead with the
   * same instructions and facts, so the gateway serves that prefix from its
   * cache across a batch and across restarts.
   */
  conversationKey?: string,
): LLMClient | null {
  const chatWithTools = aiClient.chatWithTools;
  if (!chatWithTools) {
    return null;
  }
  return {
    chatWithTools: (messages, tools, options) =>
      chatWithTools(messages, tools, {
        ...(options ?? {}),
        ...(conversationKey ? { conversationKey } : {}),
      }),
  };
}
