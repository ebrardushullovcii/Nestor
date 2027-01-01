export { runApplyAgent } from "./apply-agent";
export {
  reviewFieldKey,
  screenKey,
  type FormReplay,
  type FormReplayAnswer,
  type FormReplayAttachment,
  type FormReplayPreparedLiveness,
  type FormReplayPreparedSnapshot,
} from "./form-state/form-replay";

export { explicitApplicationCountry } from "./answers/countries";
export {
  APPLY_TOOL_NAMES,
  getApplyToolDefinitions,
  type ApplyToolDefinition,
  type ApplyToolName,
} from "./tools/tool-list";

export { parseApplyProposal } from "./tools/parse-proposal";
export { type ApplyProposalParse } from "./tools/argument-values";

export {
  createApplySharedGuidance,
  createApplySystemPrompt,
  createApplyTaskPrompt,
  createApplyUserPrompt,
} from "./prompts/apply-prompts";

export { applyStepShape, describeObservation } from "./page/page-changes";
export { applyObservationView } from "./page/page-view";

export {
  inferActionKind,
  inferQuestionKind,
  isControlAnswered,
} from "./page/control-classification";

export {
  APPLICATION_DOCUMENT_GROUNDING,
  buildCoverLetterRequest,
  coverLetterDeliveryFor,
  detectPostingLanguage,
  isCoverLetterControl,
  requiredLetterFileType,
  type CoverLetterRequest,
} from "./documents/cover-letter";

export { createApplyPageHands } from "./page/page-hands";
export {
  buildApplyFormObservation,
  readStepPosition,
} from "./page/build-observation";

export { buildPendingQuestion } from "./needs-you/pending-question";
export {
  createApplyGuardState,
  type ApplyGuardState,
  type ApplyExecutionOutcome,
  type ApplyExecutorDeps,
} from "./actions/execution";

export { executeApplyProposal } from "./actions/execute-proposal";
export { questionPrompt } from "./form-state/question-text";
export {
  STEP_HANDOVER_QUESTION_ID,
  UPLOAD_REPAIR_QUESTION_ID,
} from "./form-state/field-answers";

export {
  fileUploadProblems,
  type FileUploadProblem,
} from "./attachments/upload-state";

export {
  completeTaskLocalSignIn,
  selectObservedSignInAction,
  type TaskLocalCredentialReference,
} from "./tools/task-local-credentials";

export type {
  ApplyActionKind,
  ApplyAgentConfig,
  ApplyAgentOutcome,
  ApplyAgentResult,
  ApplyAnswer,
  ApplyAnswerSourceKind,
  ApplyAnswerSources,
  ApplyAttachedDocument,
  ApplyAuthority,
  ApplyBlocker,
  ApplyBlockerCode,
  ApplyControlKind,
  ApplyDocument,
  ApplyFilledControl,
  ApplyFormAction,
  ApplyFormControl,
  ApplyFormObservation,
  ApplyLetterProvider,
  ApplyLinkDestination,
  ApplyPageHands,
  ApplyPageLink,
  ApplyPause,
  ApplyPauseCode,
  ApplyPrePressSnapshot,
  ApplyProposal,
  ApplySafetyHooks,
  ApplyStepPosition,
} from "./types";

export { applicationFacts } from "./facts/application-facts";
export { isSameEmployer } from "./facts/history-records";
export { requiresSavedNationalityAnswer } from "./answers/countries";

export {
  compactAfterPressObservations,
  retainAfterPressObservations,
  compactResponseText,
  MAX_LIVE_RESPONSE_TEXT_CHARS,
  MAX_REPLAY_RESPONSE_TEXT_CHARS,
  summarizeHtmlResponse,
} from "./sends/response-text";
