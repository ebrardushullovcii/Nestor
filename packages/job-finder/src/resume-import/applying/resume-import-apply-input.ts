import type {
  CandidateProfile,
  JobSearchPreferences,
  ResumeImportFieldCandidate,
  ResumeImportRun,
} from "@nestor/contracts";
export type ApplyResumeImportInput = {
  profile: CandidateProfile;
  /** Roles as saved when the deferred reading started, before any renames. */
  proofSource?: Pick<CandidateProfile, "experiences" | "projects">;
  searchPreferences: JobSearchPreferences;
  candidates: readonly ResumeImportFieldCandidate[];
  analysisProviderKind: ResumeImportRun["analysisProviderKind"];
  analysisProviderLabel: ResumeImportRun["analysisProviderLabel"];
  analysisWarnings: readonly string[];
  /**
   * The review item the person is confirming right now. Only its value may
   * replace saved eligibility or search preferences. Other candidates only
   * fill empty answers, so confirming a later item never
   * undoes an edit the person made after an earlier one.
   */
  confirmedCandidateId?: string | null;
  /** A confirmed refresh replaces the matched role's imported accomplishment list. */
  replaceExperienceAchievements?: boolean;
};
export type ResolvedResumeImportSelection = {
  scalarFields: Partial<
    Pick<
      CandidateProfile,
      | "firstName"
      | "lastName"
      | "middleName"
      | "fullName"
      | "headline"
      | "summary"
      | "currentCity"
      | "currentRegion"
      | "currentCountry"
      | "currentLocation"
      | "streetAddress"
      | "postalCode"
      | "dateOfBirth"
      | "citizenshipCountries"
      | "timeZone"
      | "yearsExperience"
      | "email"
      | "secondaryEmail"
      | "phone"
      | "backupPhone"
      | "portfolioUrl"
      | "linkedinUrl"
      | "githubUrl"
      | "personalWebsiteUrl"
    >
  > & {
    salaryCurrency?: { value: string | null; explicit: boolean };
    employmentTypes?: { values: string[]; explicit: boolean };
    compensation?: {
      value: JobSearchPreferences["compensation"];
      explicit: boolean;
    };
    targetRoles?: string[];
    locations?: string[];
    workModes?: string[];
    skills?: string[];
    skillGroups?: CandidateProfile["skillGroups"];
    narrative?: Partial<CandidateProfile["narrative"]>;
    /**
     * Work-eligibility facts the resume states outright. `explicit` marks a
     * value the person is confirming from review right now; an imported value
     * only fills an empty answer and never replaces one the person saved.
     */
    workEligibility?: {
      limitedWorkPermissions?: {
        values: NonNullable<
          CandidateProfile["workEligibility"]["limitedWorkPermissions"]
        >;
        explicit: boolean;
      };
      authorizedWorkCountries?: { values: string[]; explicit: boolean };
      requiresVisaSponsorship?: { value: boolean; explicit: boolean };
      noticePeriodDays?: { value: number; explicit: boolean };
      availableStartDate?: { value: string; explicit: boolean };
    };
    applicationIdentity?: {
      preferredEmail?: string | null;
      preferredPhone?: string | null;
      preferredLinkUrls?: string[];
    };
  };
  experiences: CandidateProfile["experiences"];
  education: CandidateProfile["education"];
  certifications: CandidateProfile["certifications"];
  links: CandidateProfile["links"];
  projects: CandidateProfile["projects"];
  spokenLanguages: CandidateProfile["spokenLanguages"];
  confirmedInterviewPreference?: { language: string; value: boolean };
  proofBank: CandidateProfile["proofBank"];
};
