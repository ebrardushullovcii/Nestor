import type { CandidateProfile, JobSearchPreferences } from "@nestor/contracts";

export type ReconciliationOptions = {
  /**
   * The model read every section (ADR 0041): its values stand, and the
   * rule checks against the resume text (skill fragments, role splitting,
   * location-shaped titles, activity sections) are not run over them.
   */
  readByModel?: boolean;
};

export type ReconciliationWorkspace = {
  profile: CandidateProfile;
  searchPreferences: JobSearchPreferences;
};
