import { resumeContext } from "./resume-context";
import { resumePdfFiles } from "./resume-pdf-files";
import { resumeQueueReads } from "./resume-queue-reads";
import { applyReadyResumes } from "./apply-ready-resumes";
import { resumeWriting } from "./resume-writing";
import { resumeWritingRetries } from "./resume-writing-retries";
import { resumeDraftChanges } from "./resume-draft-changes";
import { resumeLevelChanges } from "./resume-level-changes";
import { resumeListing } from "./resume-listing";
import { resumeApproval } from "./resume-approval";

import { profileDataDirectory } from "../documents/profile-folder";
import { rebaseApplicationResumeArtifacts } from "../documents/rebase-application-rows";
import { rebaseResumePdfPath } from "../documents/rebase-path";

import type { JobStore } from "../shared/store";
import type { ResumeStore } from "./resume-store-types";

export {
  profileDataDirectory,
  rebaseApplicationResumeArtifacts,
  rebaseResumePdfPath,
};

export {
  DEFAULT_RESUME_LEVEL_IS_AGGRESSIVE,
  HAS_APPLY_READY_RESUME,
  HAS_WRITTEN_READY_RESUME,
  HAS_READY_RESUME,
  CAN_QUEUE_BULK_APPLICATION,
} from "../status/shortlist-status";

export function createResumeStore(store: JobStore): ResumeStore {
  const context = resumeContext(store);
  return {
    ...resumePdfFiles(context),
    ...resumeQueueReads(context),
    ...applyReadyResumes(context),
    ...resumeWriting(context),
    ...resumeWritingRetries(context),
    ...resumeDraftChanges(context),
    ...resumeLevelChanges(context),
    ...resumeListing(context),
    ...resumeApproval(context),
  };
}
