import type { EligibilityConflictBehavior } from "@nestor/contracts";
import type { BrowserAgentPermissions } from "@nestor/contracts";
import type {
  CandidateProfile,
  JobDiscoveryTarget,
  JobSearchPreferences,
  SourceInstructionArtifact,
  SavedOptionFallback,
  SavedFitAnswer,
} from "@nestor/contracts";

export interface JobSearchContext {
  browserPermissions?: BrowserAgentPermissions;
  readIntendedAccountEmail?: () => string | null | Promise<string | null>;
  readBrowserPermissions?: () =>
    | BrowserAgentPermissions
    | Promise<BrowserAgentPermissions>;
  profile: CandidateProfile;
  searchPreferences: JobSearchPreferences;
  sources: readonly JobDiscoveryTarget[];
  sourceInstructionArtifacts: readonly SourceInstructionArtifact[];
  remoteCountsAsAnyLocation?: boolean;
  eligibilityConflictBehavior?: EligibilityConflictBehavior;
  countryOptionFallbacks?: readonly SavedOptionFallback[];
  /** The person's confirmed saved answers: eligibility facts for fit. */
  savedAnswers?: readonly SavedFitAnswer[];
}
