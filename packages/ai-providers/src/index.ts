export * from "./shared";
export * from "./provider-routing/ai-provider-access-failure";
export * from "./model-resume-import/resume-import";
export {
  OpenAiCompatibleResumeVisionProviderOptionsSchema,
  type OpenAiCompatibleResumeVisionProviderOptions,
  createOpenAiCompatibleResumeVisionProvider,
} from "./resume-image-import/resume-image-provider";

export { createDeterministicResumeVisionProvider } from "./resume-image-import/resume-image-text-fallback";
export {
  createResumeVisionProviderFromEnvironment,
  createDynamicResumeVisionProvider,
} from "./resume-image-import/resume-image-provider-routes";

export {
  OpenAiCompatibleBrowserVisualProviderOptionsSchema,
  type OpenAiCompatibleBrowserVisualProviderOptions,
  createOpenAiCompatibleBrowserVisualAnalysisProvider,
  createBrowserVisualAnalysisProviderFromEnvironment,
} from "./browser-observations/browser-observation-provider";

export { type BrowserVisualAnalysisProvider } from "./browser-observations/browser-observation-payload";
export { createDeterministicBrowserVisualAnalysisProvider } from "./browser-observations/browser-observation-fallback";
export * from "./live-assistant/index";
export * from "./model-resume-import/resume-import-helpers";
export {
  type ResumeGenerationInput,
  type ResumeGenerationEvidenceScope,
  type ResumeGenerationEvidenceItem,
  buildResumeGenerationEvidenceCatalog,
} from "./resume-grounding/resume-evidence-catalog";

export {
  type ParsedEvidenceLinkedText,
  parseEvidenceLinkedText,
} from "./resume-grounding/resume-evidence-text";

export {
  type CareerTimelineSkillSpan,
  type CareerTimelineRoleSpan,
  type CareerTimelineFacts,
  buildCareerTimelineFacts,
} from "./resume-grounding/career-timeline";

export {
  type DraftTimelineSkillSpan,
  type DraftTimelineRoleSpan,
  type DraftTimelineFacts,
  buildDraftTimelineFacts,
} from "./resume-grounding/draft-timeline";

export {
  buildGroundedResumeRewriteModelPayload,
  compactJobDescriptionForModel,
} from "./resume-grounding/resume-rewrite-payload";

export {
  collectListingRequestedSkills,
  describeAggressiveResumeEditPolicy,
} from "./resume-grounding/listing-requested-skills";

export { normalizeShoutedName } from "./deterministic/profile-import/resume-header-identity";
export { buildDeterministicResumeProfileExtraction } from "./deterministic/profile-import/resume-profile-extraction";
export { createDeterministicJobFinderAiClient } from "./deterministic/client";
export { buildDeterministicProfileCopilotReply } from "./deterministic/profile-edit-assistance/profile-copilot";
export { completeResumeExtraction } from "./deterministic/merge";
export { buildDeterministicResumeImportStageExtraction } from "./deterministic/profile-import/resume-stage-extraction";
export { deriveResumeCoveragePlan } from "./deterministic/resume-coverage/resume-coverage-plan";
export type { ResumeCoverageDecision } from "@nestor/contracts";
export {
  composeDeterministicFullText,
  buildDeterministicResumeText,
  VISIBLE_ADDITIONAL_SKILL_LIMIT,
  VISIBLE_CORE_SKILL_LIMIT,
} from "./deterministic/resume-tailoring/resume-text-rendering";

export {
  buildDeterministicStructuredResumeDraft,
  buildDeterministicTailoredResume,
} from "./deterministic/resume-tailoring/tailored-resume-draft";

export {
  compactNarrativeToSentences,
  orderSkillsByJobRelevance,
  splitInlineBulletSummary,
  stripLeadingBulletGlyphs,
} from "./deterministic/resume-tailoring/resume-narrative-presentation";

export {
  buildCandidateSkillBank,
  canonicalSkillPhrase,
  filterCandidateFacingResumeKeywords,
  filterGroundedVisibleSkills,
  isSpokenLanguageResumeChrome,
  looksLikeSpokenLanguageSkillEntry,
  skillsAreEquivalent,
} from "./deterministic/resume-tailoring/resume-skill-grounding";

export {
  buildGenericCanonicalUrl,
  buildGenericJobId,
  buildInvalidJobSample,
  clampScore,
  describeInvalidFieldCounts,
  titleCaseWords,
  uniqueStrings,
} from "./deterministic/utils";

export * from "./openai-compatible";
export {
  findBulletsOnTwoCards,
  buildWriterProfileOutline,
  resumeLengthBudget,
} from "./assistant-tasks/resume-writer-outline";

export { runResumeGenerationAgentTask } from "./assistant-tasks/resume-generation-task";
export { runProfileCopilotAgentTask } from "./assistant-tasks/profile-copilot-task";
export { runResumeEditAgentTask } from "./assistant-tasks/resume-edit-task";
export { completeTailoredResumeDraft } from "./resume-response/resume-draft-completion";
export {
  buildFitVerdictContext,
  JOB_FIT_JUDGING_BATCH_SIZE,
} from "./fit-assessment/fit-model-request";

export { RESUME_CLAIM_CHECK_BATCH_SIZE } from "./compatible-client/openai-compatible-resume-claims";

export const aiProvidersPackageReady = true;
export * from "./assistant-model";
export { modelOutputLimit } from "./transport/model-output-limit";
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
} from "./model-catalog/model-catalog";

export { MODEL_CATALOG_SNAPSHOT } from "./model-catalog/model-catalog-snapshot";
export type { ModelStreamEvent } from "./transport/model-request-transport";
export {
  getModelRequestYield,
  ModelRequestHttpError,
  ModelRequestTimeoutError,
  ModelRequestYieldedError,
} from "./transport/model-request-transport";

export type { ModelReasoningTask } from "./transport/model-route-options";

export { buildResumeSkillContextFilter } from "./resume-grounding/resume-skill-context";
export {
  createModelUsageRecorder,
  getModelUsageContext,
  parseUsageSiteId,
  registerModelUsageSink,
  withModelUsageContext,
  type ModelUsageContext,
  type ModelUsageSink,
} from "./model-requests/model-usage-scope";

export {
  buildEnvForResolvedAiRoute,
  type ResolvedAiRouteConfig,
  type StageRoutedClientResolution,
} from "./provider-routing/route-env";

export { createDynamicStageRoutedJobFinderAiClient } from "./provider-routing/stage-client-routing";
export { testAiProviderConnection } from "./provider-routing/provider-connection-test";
export { modelConversationKeys } from "./model-requests/model-request-identity";
export {
  withModelProviderProgress,
  withModelRequestWait,
  withModelRequestYield,
  withoutModelRequestYield,
  type ModelRequestYieldControl,
  type ModelRequestWait,
} from "./model-requests/model-request-events";
