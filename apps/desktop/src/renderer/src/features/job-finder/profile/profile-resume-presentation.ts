import type {
  buildResumeSourceSummary,
  buildImportedIdentityDetails,
  buildResumePanelActivity,
} from "./profile-resume-source-summary";
import type {
  buildResumeRunCopy,
  buildResumeImportWarnings,
} from "./profile-resume-import-warnings";

export type ResumePanelPresentation = {
  source: ReturnType<typeof buildResumeSourceSummary>;
  run: ReturnType<typeof buildResumeRunCopy>;
  warnings: ReturnType<typeof buildResumeImportWarnings>;
  identity: ReturnType<typeof buildImportedIdentityDetails>;
  activity: ReturnType<typeof buildResumePanelActivity>;
};
