import type { ProfileContext } from "../../shared/profile-context";
import type {
  CandidateProfile,
  JobSearchPreferences,
  ProfileSetupState,
  ResumeApplicationMode,
} from "@nestor/contracts";

export type ProfileCopilotDependencies = {
  ctx: ProfileContext;
  getCurrentSetupStateContext: () => Promise<{
    profile: CandidateProfile;
    searchPreferences: JobSearchPreferences;
    profileSetupState: ProfileSetupState;
    latestResumeImportRun: Awaited<
      ReturnType<ProfileContext["repository"]["getLatestResumeImportRun"]>
    >;
    latestResumeImportAllCandidates: Awaited<
      ReturnType<
        ProfileContext["repository"]["listResumeImportFieldCandidates"]
      >
    >;
  }>;
  /**
   * Writes the Settings half of the resume level exactly as Settings does,
   * so a job already on Shortlisted keeps the level it was given.
   */
  commitResumeApplicationMode: (mode: ResumeApplicationMode) => Promise<void>;
};

export type PatchWorkspace = {
  profile: CandidateProfile;
  searchPreferences: JobSearchPreferences;
  profileSetupState: ProfileSetupState;
};
