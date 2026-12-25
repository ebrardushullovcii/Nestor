export * from "./shared";
export * from "./ai-provider-access-failure";
export * from "./resume-import";
export * from "./resume-vision";
export * from "./browser-visual-analysis";
export * from "./live-assistant/index";
export * from "./resume-import-helpers";
export * from "./resume-import-fixtures";
export * from "./resume-generation-grounding";
export * from "./deterministic/resume-parser";
export * from "./deterministic";
export * from "./openai-compatible";
export * from "./agent-capabilities";
export { completeTailoredResumeDraft } from "./openai-compatible-shared";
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
export {
  buildEnvForResolvedAiRoute,
  createDynamicStageRoutedJobFinderAiClient,
  testAiProviderConnection,
  type ResolvedAiRouteConfig,
  type StageRoutedClientResolution,
} from "./stage-routed-client";
export { modelConversationKeys } from "./model-request-identity";
export {
  withModelProviderProgress,
  withModelRequestWait,
  withModelRequestYield,
  withoutModelRequestYield,
  type ModelRequestYieldControl,
  type ModelRequestWait,
} from "./model-request-events";
