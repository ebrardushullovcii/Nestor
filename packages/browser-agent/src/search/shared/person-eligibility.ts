import {
  formatProofBankForModel,
  type CandidateProfile,
  type CandidateWorkEligibility,
  type EligibilityConflictBehavior,
} from "@nestor/contracts";

/**
 * An empty own-words rule is left out, so the fit key of every profile that
 * has none stays what it was and an upgrade spends no fits re-scoring.
 */
export function workEligibilityForModel(
  facts: CandidateWorkEligibility,
):
  | CandidateWorkEligibility
  | Omit<CandidateWorkEligibility, "workAuthorizationInOwnWords"> {
  if (facts.workAuthorizationInOwnWords) return facts;
  const { workAuthorizationInOwnWords: _empty, ...rest } = facts;
  void _empty;
  return rest;
}

/** Evidence for fit, shared with its invalidation key. No contact or file metadata. */
export function buildListingFitPerson(profile: CandidateProfile) {
  return {
    headline: profile.headline,
    summary: profile.summary,
    narrative: profile.narrative,
    professionalSummary: profile.professionalSummary,
    location: profile.currentLocation,
    currentCity: profile.currentCity,
    currentRegion: profile.currentRegion,
    currentCountry: profile.currentCountry,
    // Left out when empty, so a profile without it keeps its fit key.
    ...(profile.timeZone ? { timeZone: profile.timeZone } : {}),
    // Left out when empty, so a profile without it keeps its fit key.
    ...(profile.citizenshipCountries.length
      ? { citizenshipCountries: profile.citizenshipCountries }
      : {}),
    yearsExperience: profile.yearsExperience,
    workEligibility: workEligibilityForModel(profile.workEligibility),
    skills: profile.skills,
    skillGroups: profile.skillGroups,
    experiences: profile.experiences.filter((entry) => !entry.isDraft),
    education: profile.education.filter((entry) => !entry.isDraft),
    certifications: profile.certifications.filter((entry) => !entry.isDraft),
    projects: profile.projects,
    // Profiles with no proofBank entries serialize `[]` and keep their exact
    // upgrade fit key; profiles with proof points receive full resolved
    // provenance and invalidate whenever attribution or project links change.
    proofBank: formatProofBankForModel(profile),
    spokenLanguages: profile.spokenLanguages,
    // A few extracted skills or roles do not prove that every resume fact was
    // imported. Retain its evidence; explicit structured edits take precedence.
    resume: profile.baseResume.textContent,
  };
}

/** Preserve unknowns, false and empty lists even on compacted Fit requests. */
export function candidateEligibility(
  profile: CandidateProfile,
  eligibilityConflictBehavior: EligibilityConflictBehavior,
) {
  return {
    residence: {
      location: profile.currentLocation,
      city: profile.currentCity,
      region: profile.currentRegion,
      country: profile.currentCountry,
    },
    ...profile.workEligibility,
    eligibilityConflictBehavior,
  };
}

export const COUNTRY_SCOPE_GUIDANCE =
  "For each employer option compare residence, accepted moves, then work permission separately. Kosovo is in Europe and EMEA, outside the EU, EEA and UK. UK remote means work in the UK. A preferred move to Poland does not establish current EU residence or permission. A country picker fallback never changes either. Within authorizedWorkCountries no sponsorship is needed unless specific permit limits apply. Outside them use requiresVisaSponsorship unless more specific evidence applies. No sponsorship needed alone never establishes permission. Needing sponsorship with no employer solution for a country-limited remote role excluding home is a conflict. Unlisted permission alone is unknown. Only a conflict across every option excludes the person. eligibilityConflictBehavior controls how to proceed, never these facts.";

export const PRE_WRITER_AVAILABILITY =
  "Report 'closed' only for a proven closed, expired, filled or removed vacancy. NEVER use category 'closed' for a live/open posting with a restriction. Use 'not_a_listing' for a waitlist, closed intake or talent pool, 'unreadable' when the live posting cannot be verified, and 'person_exclusion' for a confirmed prior send of this exact posting or requisition already submitted (exclusionKind: 'duplicate', compare send ledger, URLs and IDs, do not reject a distinct requisition solely because it shares a title) or an active employer cooldown or exhausted cap based on dated history (exclusionKind: 'cooldown'). Never reject for ordinary fit, pay, preferences, missing spokenLanguages evidence or ambiguity.";

export function preWriterConflictRule(
  policy: EligibilityConflictBehavior = "skip",
) {
  if (policy === "skip")
    return "Under skip, use 'place' for a live role with a confirmed country, residence or work-authorization exclusion. Use 'person_exclusion' with exclusionKind 'language' for an explicit required language above recorded proficiency. Unknown proficiency or ambiguous location is never a rejection.";
  return `Under ${policy}, retain the full open posting even with a confirmed residence, permit or language conflict. Do NOT reject with category 'place' or for required spoken/written language under 'person_exclusion'. Record the restriction in employerPageLocation. Apply ${policy === "ask_once" ? "asks once about the conflict" : "continues with honest answers without asking for permission again"}.`;
}
