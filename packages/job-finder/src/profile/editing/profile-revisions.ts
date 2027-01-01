import {
  type ProfileRevision,
  type CandidateProfile,
  type JobSearchPreferences,
  type ProfileSetupState,
  type ResumeApplicationMode,
  CandidateProfileSchema,
  JobSearchPreferencesSchema,
  ProfileSetupStateSchema,
} from "@nestor/contracts";
import { createUniqueId } from "../../shared/job-finder-text-and-ids";

export function buildProfileRevision(input: {
  trigger: ProfileRevision["trigger"];
  profile: CandidateProfile;
  searchPreferences: JobSearchPreferences;
  profileSetupState: ProfileSetupState;
  /** State the change left behind; see `snapshotProfileAfter`. */
  profileAfter?: CandidateProfile | null;
  searchPreferencesAfter?: JobSearchPreferences | null;
  /** `settings.resumeApplicationMode` around this change, when it moved. */
  resumeApplicationMode?: ResumeApplicationMode | null;
  resumeApplicationModeAfter?: ResumeApplicationMode | null;
  /** Monotonic position in the log; see `sequence`. */
  sequence: number;
  reason?: string | null;
  messageId?: string | null;
  patchGroupId?: string | null;
  restoredFromRevisionId?: string | null;
}): ProfileRevision {
  return {
    id: createUniqueId("profile_revision"),
    sequence: input.sequence,
    createdAt: new Date().toISOString(),
    reason: input.reason ?? null,
    trigger: input.trigger,
    messageId: input.messageId ?? null,
    patchGroupId: input.patchGroupId ?? null,
    restoredFromRevisionId: input.restoredFromRevisionId ?? null,
    snapshotProfile: CandidateProfileSchema.parse(input.profile),
    snapshotSearchPreferences: JobSearchPreferencesSchema.parse(
      input.searchPreferences,
    ),
    snapshotProfileSetupState: ProfileSetupStateSchema.parse(
      input.profileSetupState,
    ),
    snapshotProfileAfter: input.profileAfter
      ? CandidateProfileSchema.parse(input.profileAfter)
      : null,
    snapshotSearchPreferencesAfter: input.searchPreferencesAfter
      ? JobSearchPreferencesSchema.parse(input.searchPreferencesAfter)
      : null,
    snapshotResumeApplicationMode: input.resumeApplicationMode ?? null,
    snapshotResumeApplicationModeAfter:
      input.resumeApplicationModeAfter ?? null,
  };
}

/**
 * The next free position in the revision log.
 *
 * Ids alone cannot order two revisions written in the same millisecond, and
 * "undo back to here" needs an order it can trust.
 */
export function nextProfileRevisionSequence(
  revisions: readonly ProfileRevision[],
): number {
  let highest = 0;
  for (const revision of revisions) {
    if (revision.sequence > highest) {
      highest = revision.sequence;
    }
  }

  return highest + 1;
}
