export * from "./shared";
export * from "./ai-provider-access-failure";
export * from "./resume-import";
export { OpenAiCompatibleResumeVisionProviderOptionsSchema, type OpenAiCompatibleResumeVisionProviderOptions, createOpenAiCompatibleResumeVisionProvider } from "./resume-image-import/resume-image-provider";
export { createDeterministicResumeVisionProvider } from "./resume-image-import/resume-image-text-fallback";
export { createResumeVisionProviderFromEnvironment, createDynamicResumeVisionProvider } from "./resume-image-import/resume-image-provider-routes";
export { OpenAiCompatibleBrowserVisualProviderOptionsSchema, type OpenAiCompatibleBrowserVisualProviderOptions, createOpenAiCompatibleBrowserVisualAnalysisProvider, createBrowserVisualAnalysisProviderFromEnvironment } from "./browser-observations/browser-observation-provider";
export { type BrowserVisualAnalysisProvider } from "./browser-observations/browser-observation-payload";
export { createDeterministicBrowserVisualAnalysisProvider } from "./browser-observations/browser-observation-fallback";
export * from "./live-assistant/index";
export * from "./resume-import-helpers";
export { type ResumeGenerationInput, type ResumeGenerationEvidenceScope, type ResumeGenerationEvidenceItem, buildResumeGenerationEvidenceCatalog } from "./resume-grounding/resume-evidence-catalog";
export { type ParsedEvidenceLinkedText, parseEvidenceLinkedText } from "./resume-grounding/resume-evidence-text";
export { type CareerTimelineSkillSpan, type CareerTimelineRoleSpan, type CareerTimelineFacts, buildCareerTimelineFacts } from "./resume-grounding/career-timeline";
export { type DraftTimelineSkillSpan, type DraftTimelineRoleSpan, type DraftTimelineFacts, buildDraftTimelineFacts } from "./resume-grounding/draft-timeline";
export { buildGroundedResumeRewriteModelPayload, compactJobDescriptionForModel } from "./resume-grounding/resume-rewrite-payload";
export { collectListingRequestedSkills, describeAggressiveResumeEditPolicy } from "./resume-grounding/listing-requested-skills";
export { normalizeShoutedName } from "./deterministic/profile-import/resume-header-identity";
export { buildDeterministicResumeProfileExtraction } from "./deterministic/profile-import/resume-profile-extraction";
export * from "./deterministic";
export * from "./openai-compatible";
export { findBulletsOnTwoCards, buildWriterProfileOutline, resumeLengthBudget } from "./assistant-tasks/resume-writer-outline";
export { runResumeGenerationAgentTask } from "./assistant-tasks/resume-generation-task";
export { runProfileCopilotAgentTask } from "./assistant-tasks/profile-copilot-task";
export { runResumeEditAgentTask } from "./assistant-tasks/resume-edit-task";
export { completeTailoredResumeDraft } from "./resume-response/resume-draft-completion";
export {
  buildFitVerdictContext,
  JOB_FIT_JUDGING_BATCH_SIZE,
} from "./openai-compatible-fit";
export { RESUME_CLAIM_CHECK_BATCH_SIZE } from "./openai-compatible-resume-claims";

export const aiProvidersPackageReady = true;
export * from "./assistant-model";
export { modelOutputLimit } from "./model-output-limit";
export {
  catalogContextWindow,
  catalogModel,
  catalogTextOnly,
  catalogShrank,
  MODEL_MAKERS,
  MODELS_DEV_URL,
  modelMaker,
  readModelsDev,
  type CatalogModel,
  type ModelCatalog,
} from "./model-catalog";
export { MODEL_CATALOG_SNAPSHOT } from "./model-catalog-snapshot";
export type { ModelStreamEvent } from "./model-request-transport";
export {
  getModelRequestYield,
  ModelRequestHttpError,
  ModelRequestTimeoutError,
  ModelRequestYieldedError,
} from "./model-request-transport";
export type { ModelReasoningTask } from "./openai-compatible-transport";

export { buildResumeSkillContextFilter } from "./resume-skill-context";
export {
  createModelUsageRecorder,
  getModelUsageContext,
  parseUsageSiteId,
  registerModelUsageSink,
  withModelUsageContext,
  type ModelUsageContext,
  type ModelUsageSink,
} from "./model-usage-scope";
export { buildEnvForResolvedAiRoute, type ResolvedAiRouteConfig, type StageRoutedClientResolution } from "./route-env";
export { createDynamicStageRoutedJobFinderAiClient } from "./provider-routing/stage-client-routing";
export { testAiProviderConnection } from "./provider-routing/provider-connection-test";
export { modelConversationKeys } from "./model-request-identity";
export {
  withModelProviderProgress,
  withModelRequestWait,
  withModelRequestYield,
  withoutModelRequestYield,
  type ModelRequestYieldControl,
  type ModelRequestWait,
} from "./model-request-events";
