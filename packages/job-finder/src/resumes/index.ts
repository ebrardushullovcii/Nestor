export {
  ASSISTANT_JOB_COMMANDS,
  ASSISTANT_RESUME_COMMANDS,
  assistantJobCounts,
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
export { annotateDraftWithChangeReasons } from "./resume-change-diff";
export {
  TAILOR_APPLIED_NOTE_SOURCE_ID,
  TAILOR_BASE_PREFIX,
  TAILOR_REASON_PREFIX,
  TAILOR_REWRITE_NOTE_SOURCE_ID,
} from "./content/resume-tailoring-metadata";
export {
  attachUserRewriteNoteToDraft,
  extractUserRewriteNoteFromDraft,
  stripPendingUserRewriteNote,
} from "./review/resume-rewrite-note";
export { buildAllModesResumeCraftContext } from "./writing/resume-writer-craft-context";

export { buildResumeDocxParts } from "./documents/resume-docx";
export { escapeXml, stripInvalidXmlChars } from "./documents/resume-docx-paragraphs";
export { createResumeCommandReads } from "./resume-command-reads";
// The key a written line's claim check is stored under, for evals that read
// which checked lines a finished draft still shows.
export { resumeClaimContentHash } from "./review/resume-claim-assessment";
