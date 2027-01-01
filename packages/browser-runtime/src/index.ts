export { readRenderedPageHtml } from "./page/rendered-page-reader";
export type {
  AgentDiscoveryOptions,
  ApplicationAttachmentArtifact,
  ApplicationExecutionMode,
  ApplicationPreparationProgress,
  BrowserSessionRuntime,
  NativePreparedFormSyncInput,
  PreparedApplicationFormStore,
  CatalogBrowserSessionRuntimeSeed,
  ExecuteApplicationFlowInput,
  ExecuteEasyApplyInput,
  OpenBrowserSessionOptions,
} from "./shared/runtime-types";
export type {
  BrowserVisualSnapshotRef,
  BrowserVisualSnapshotRequest,
} from "@nestor/contracts";

export { createCatalogBrowserSessionRuntime } from "./catalog/catalog-browser-session-runtime";

export {
  applicationSiteKey,
  applicationPreparationConcurrency,
  createApplicationPreparationScheduler,
} from "./pacing/application-preparation-scheduler";

export { ApplicationNavigationError } from "./page/application-navigation-error";

export { executeExactlyOneFinalAction } from "./sending/application-submission-browser-hands";
export {
  APPLICATION_FINAL_CONTROL_SELECTOR,
  observeApplicationForm,
} from "./sending/submission-hands/read-form";
export {
  type ApplicationExternalActionFacts,
  type ApplicationFinalActionBlockReason,
  type ApplicationFinalActionResult,
  type ApplicationFinalControl,
  type ApplicationFinalControlKind,
  type ApplicationFormObservation,
  type ApplicationSafePageUrl,
  type ExecuteExactlyOneFinalActionInput,
  type ObserveApplicationFormOptions,
} from "./shared/submission-types";

export { createBrowserAgentRuntime } from "./runtime/playwright-browser-runtime";
export {
  type BrowserAgentRuntimeOptions,
  type JobPageExtractor,
  type JobPageExtractionInput,
} from "./runtime/runtime-options";

export {
  ensurePrepareOnlyMutationGuard,
  getPrepareOnlyRequestPermit,
} from "./prepare-only/playwright-application-flow";
export {
  buildPreparationResult,
  loadVerifiedResumeBytes,
} from "./prepare-only/preparation-result";

export {
  classifySourceAccess,
  collectVisibleAccessSignals,
  type VisibleAccessSignals,
} from "./page/source-access-probe";

export { APPLY_CONTROL_SELECTOR } from "./apply-page-mechanics";
export { createPlaywrightApplyPageMechanics } from "./apply-page/create-apply-page";
export { readRawApplyPage } from "./page-mechanics/observation/read-page";
export { collectApplyDocumentSnapshot } from "./page-mechanics/observation/collect-document-snapshot";
export {
  APPLY_PAGE_SELECTORS,
  APPLY_ACTION_SELECTOR,
} from "./page-mechanics/observation/selectors";

export {
  PREPARED_FORM_FIELDS_SELECTOR,
  collectPreparedFormInDocument,
  finalizePreparedFormCapture,
  type RawPreparedFormCapture,
} from "./prepared-form/capture-form";

export { createHttpPageReader } from "./page/http-page-reader";

export { createHostQueue } from "./pacing/host-queue";

export type {
  CompanionTransport,
  CompanionCdpEvent,
  CompanionDetachReason,
  CompanionPinnedState,
  CompanionTabDetachedEvent,
  CompanionTabPageStatus,
  CompanionTempUploadFile,
} from "./companion/companion-transport";
export {
  createCompanionCdpPage,
  type CompanionCdpPage,
} from "./companion/companion-cdp-page";
export { type CompanionCdpPageOptions } from "./companion/page/tab-group";
export {
  observeCompanionApplicationForm,
  executeCompanionExactlyOneFinalAction,
} from "./companion/companion-submission-hands";
export { createCompanionBrowserRuntime } from "./companion/companion-browser-runtime";
export {
  type CompanionBrowserRuntime,
  type CompanionBrowserRuntimeOptions,
} from "./companion/runtime/companion-options";
export { createDualHostBrowserRuntime } from "./companion/dual-host-browser-runtime";
export {
  type DualHostBrowserRuntime,
  type DualHostBrowserRuntimeOptions,
  type AutoSwitchEvent,
} from "./companion/dual-host/dual-host-options";
