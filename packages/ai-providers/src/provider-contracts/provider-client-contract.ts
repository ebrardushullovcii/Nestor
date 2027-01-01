import {
  type ModelImageInput,
  type ModelTokenUsage,
  type ModelRequestAttempt,
  type ModelRequestUsage,
  type AiRoutingStage,
  type AgentProviderStatus,
  type BrowserVisualAnalysisInput,
  type BrowserVisualObservationSet,
  NonEmptyStringSchema,
  type ProfileCopilotReply,
  type JobPosting,
  type Tool,
  type ToolCall,
  type ModelContinuation,
} from "@nestor/contracts";
import type { ModelTurnConnection } from "@nestor/agent-runtime";
import { z } from "zod";
import {
  modelApiModes,
  modelReasoningEfforts,
} from "../provider-routing/default-model-route";
import { type ModelReasoningTask } from "../transport/model-route-options";
import type { ModelStreamEvent } from "../transport/model-request-options";
import type {
  AdjudicateResumeImportCandidatesInput,
  ResumeImportAdjudicationResult,
  ResumeImportStageExtractionResult,
} from "../model-resume-import/resume-import";
import type {
  ResumeProfileExtraction,
  ExtractProfileFromResumeInput,
  ExtractResumeImportStageTransportInput,
} from "./resume-extraction-contract";
import type {
  TailoredResumeDraft,
  TailorResumeInput,
  CreateResumeDraftInput,
  ReviseResumeDraftInput,
} from "./resume-draft-contract";
import type {
  ResumeAssistantReply,
  ReviseCandidateProfileInput,
} from "./profile-assistant-contract";
import type {
  JobFitAssessment,
  AssessJobFitInput,
  JobFitJudgmentResult,
  JudgeJobFitsInput,
} from "./fit-assessment-contract";
import type { ExtractJobsFromPageInput } from "./browser-model-contract";
import type {
  ResumeClaimCheckInput,
  ResumeClaimCheckResult,
} from "./resume-claim-contract";

export const OpenAiCompatibleJobFinderAiClientOptionsSchema = z.object({
  apiKey: NonEmptyStringSchema,
  baseUrl: z.string().trim().url(),
  model: NonEmptyStringSchema,
  label: NonEmptyStringSchema.optional(),
  apiMode: z.enum(modelApiModes).optional(),
  reasoningEffort: z.enum(modelReasoningEfforts).optional(),
  /**
   * Effort for tool-calling work that names no task (the profile and
   * resume assistants, letters). Resume writing keeps `reasoningEffort`;
   * resume import has its own `resume_import` task effort.
   */
  agentReasoningEffort: z.enum(modelReasoningEfforts).optional(),
  /**
   * Effort per task (see `modelReasoningTasks`). A task without an entry
   * uses `agentReasoningEffort`; the writer and a full listing read use
   * `reasoningEffort`.
   */
  taskReasoningEfforts: z
    .object({
      resume_writer: z.enum(modelReasoningEfforts).optional(),
      resume_import: z.enum(modelReasoningEfforts).optional(),
      listing_read: z.enum(modelReasoningEfforts).optional(),
      search: z.enum(modelReasoningEfforts).optional(),
      page_read: z.enum(modelReasoningEfforts).optional(),
      fit_batch: z.enum(modelReasoningEfforts).optional(),
      listing_screen: z.enum(modelReasoningEfforts).optional(),
      claim_check: z.enum(modelReasoningEfforts).optional(),
      apply: z.enum(modelReasoningEfforts).optional(),
    } satisfies Record<ModelReasoningTask, z.ZodTypeAny>)
    .optional(),
  contextWindowTokens: z.number().int().min(1_000).optional(),
  requestTimeoutMs: z.number().int().min(1_000).optional(),
  resumeExtractionTimeoutMs: z.number().int().min(1_000).optional(),
  /** Longest silence tolerated on a streamed request before it is retried. */
  idleTimeoutMs: z.number().int().min(1_000).optional(),
  /** Longest gap in model output during a streamed Search turn. */
  searchModelProgressIdleTimeoutMs: z.number().int().min(1_000).optional(),
  /** Stream responses (server-sent events) for liveness. Default true. */
  streaming: z.boolean().optional(),
  retryBaseDelayMs: z.number().int().min(0).optional(),
});

export type ModelTurnUsage = ModelTokenUsage;

export type AgentMessage =
  | { role: "system"; content: string }
  | { role: "user"; content: string }
  | {
      role: "assistant";
      content: string;
      toolCalls?: ToolCall[];
      continuation?: ModelContinuation;
    }
  | {
      role: "tool";
      toolCallId: string;
      content: string;
      images?: ModelImageInput[];
    };

export interface JobFinderAiClient {
  /** A stage override may use a different model from the primary route. */
  getStatus(stage?: AiRoutingStage): AgentProviderStatus;
  extractProfileFromResume(
    input: ExtractProfileFromResumeInput,
  ): Promise<ResumeProfileExtraction>;
  extractResumeImportStage(
    input: ExtractResumeImportStageTransportInput,
  ): Promise<ResumeImportStageExtractionResult>;
  adjudicateResumeImportCandidates?(
    input: AdjudicateResumeImportCandidatesInput,
  ): Promise<ResumeImportAdjudicationResult>;
  createResumeDraft(
    input: CreateResumeDraftInput,
  ): Promise<TailoredResumeDraft>;
  reviseResumeDraft(
    input: ReviseResumeDraftInput,
  ): Promise<ResumeAssistantReply>;
  reviseCandidateProfile(
    input: ReviseCandidateProfileInput,
  ): Promise<ProfileCopilotReply>;
  tailorResume(input: TailorResumeInput): Promise<TailoredResumeDraft>;
  assessJobFit(input: AssessJobFitInput): Promise<JobFitAssessment | null>;
  /**
   * Judges many jobs in one call. Absent on clients without a model; an
   * empty answer leaves those jobs unjudged.
   */
  judgeJobFits?(input: JudgeJobFitsInput): Promise<JobFitJudgmentResult[]>;
  /**
   * Checks resume lines against the candidate's evidence, many per call.
   * Absent on clients without a model; unchecked lines go to the person.
   */
  checkResumeClaims?(
    input: ResumeClaimCheckInput,
  ): Promise<ResumeClaimCheckResult[]>;
  extractJobsFromPage(input: ExtractJobsFromPageInput): Promise<JobPosting[]>;
  analyzeBrowserVisualSnapshot?(
    input: BrowserVisualAnalysisInput,
  ): Promise<BrowserVisualObservationSet>;
  chatWithTools?: AgentCapableJobFinderAiClient["chatWithTools"];
}

export interface ChatWithToolsOptions {
  onRequestUsage?: (usage: ModelRequestUsage) => void;
  onRequestAttempt?: (event: ModelRequestAttempt) => void;
  /** Ask the provider to constrain the answer to valid JSON. */
  jsonOutput?: boolean;
  /**
   * Used on routes with verified strict-schema support (Muse on Responses,
   * every Messages route); other routes keep JSON mode.
   */
  jsonSchema?: { name: string; schema: Record<string, unknown> };
  includeUsage?: boolean;
  signal?: AbortSignal;
  parallelToolCalls?: boolean;
  /** Which product conversation this turn continues; see model-request-identity. */
  conversationKey?: string;
  /** Normalized deltas while the answer streams (assistant sidebar). */
  onStreamEvent?: (event: ModelStreamEvent) => void;
  connection?: ModelTurnConnection;
  /** Which work this turn belongs to; picks its reasoning effort. */
  reasoningTask?: ModelReasoningTask;
  /**
   * The answer to this request usually ends its work, though a tool is
   * offered. A route that pays to write its prompt cache (Anthropic
   * Messages) then caches only the lead (tools, system and every message
   * before the last), not the per-call material at the end.
   */
  oneShot?: boolean;
  /**
   * Static system instructions that repeat across requests of the same work.
   * Marks the system prefix cacheable even when the user payload has no shared lead.
   */
  stableSystem?: string;
  /**
   * Text that repeats across requests of the same work. It opens the last
   * message for a one-shot request or is the first user block of a conversation.
   */
  stableLead?: string;
  /** An optional second cache breakpoint in the conversation opening. */
  stableLeadEnd?: string;
  /** Reusable user blocks in opening order, from least to most likely to change. */
  stableLeadBreakpoints?: readonly string[];
}

export interface ChatWithToolsResult {
  content?: string;
  toolCalls?: ToolCall[];
  reasoning?: string;
  usage?: ModelTurnUsage;
  finishReason?: string;
  continuation?: ModelContinuation;
  /** Keep this conversation's earlier messages unedited (see AgentLoopModel). */
  appendOnlyHistory?: boolean;
}

export interface AgentCapableJobFinderAiClient extends JobFinderAiClient {
  chatWithTools(
    messages: AgentMessage[],
    tools: Tool[],
    options?: ChatWithToolsOptions,
  ): Promise<ChatWithToolsResult>;
}

export type OpenAiCompatibleJobFinderAiClientOptions = z.infer<
  typeof OpenAiCompatibleJobFinderAiClientOptionsSchema
>;

export type StringMap = Record<string, string | undefined>;
