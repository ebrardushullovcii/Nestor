export {
  createProfileService,
  type ProfileService,
  type ProfileServiceOptions,
} from "./profile/profile-service";
export * from "./job-search";
export {
  recordApplicationAuthoritySuccessor,
  resolveApplicationAuthoritySuccessorId,
  withApplicationAuthorityGate,
} from "./applying/preparation/application-authority-gate";
export * from "./resume-import/benchmark/resume-import-benchmark";
export type {
  CandidateAssetResolver,
  JobFinderDocumentManager,
} from "./shared/workspace-service-contracts";
export type { ResumeRenderDocument } from "./resumes/documents/resume-render-document";
export { describeApplicationPreparationProgress } from "./applying/application-preparation-progress";

// The app assistant (ADR 0037, 0038, 0039).
export * from "./assistant";

export { savedResumeDigestMatches } from "./resumes/documents/resume-file-integrity";
export { readJobFromBrowserPage } from "./job-search/posting-reads/browser-page-job";
export * from "./replies";
