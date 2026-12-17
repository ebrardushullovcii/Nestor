export {
  ASSISTANT_JOB_COMMANDS,
  ASSISTANT_RESUME_COMMANDS,
  assistantJobListPage,
  assistantJobCounts,
  readAssistantJobs,
  assistantJobListResult,
  countAssistantJobs,
  createResumeCommandRunner,
  type RunResumeCommand,
} from "./resume-commands";
export {
  createResumeService,
  type ResumeService,
  type ResumeServiceDeps,
} from "./resume-service";
export { writeResume, type ResumeWriterInputs } from "./write-resume";
export {
  TAILOR_APPLIED_NOTE_SOURCE_ID,
  TAILOR_BASE_PREFIX,
  TAILOR_REASON_PREFIX,
  TAILOR_REWRITE_NOTE_SOURCE_ID,
  annotateDraftWithChangeReasons,
  attachUserRewriteNoteToDraft,
  buildAllModesResumeCraftContext,
  extractUserRewriteNoteFromDraft,
  stripPendingUserRewriteNote,
} from "./resume-change-diff";

export {
  buildResumeDocxParts,
  escapeXml,
  stripInvalidXmlChars,
  type ResumeDocxPartPath,
  type ResumeDocxParts,
} from "./resume-docx";
export { createResumeCommandReads } from "./resume-commands";
// The key a written line's claim check is stored under, for evals that read
// which checked lines a finished draft still shows.
export { resumeClaimContentHash } from "../internal/resume-workspace-helpers";
