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
} from "./applying/application-authority-gate";
export * from "./resume-import/resume-import-benchmark";
export type {
  CandidateAssetResolver,
  JobFinderDocumentManager,
  RenderedResumeArtifact,
  ResolvedApplicationCandidateAsset,
  ResumeResearchAdapter,
  ResumeResearchAdapterInput,
} from "./shared/workspace-service-contracts";
export type {
  ResumeRenderDocument,
  ResumeRenderSection,
  ResumeRenderSectionEntry,
} from "./resumes/resume-workspace-structure";
export { describeApplicationPreparationProgress } from "./applying/application-preparation-progress";

// The app assistant (ADR 0037, 0038, 0039).
export * from "./assistant";

export { savedResumeDigestMatches } from "./resumes/resume-file-integrity";
export { readJobFromBrowserPage } from "./job-search/browser-page-job";
export * from "./replies";
