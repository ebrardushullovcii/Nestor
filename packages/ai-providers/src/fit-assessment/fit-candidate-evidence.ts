import {
  resolveProofBankProvenance,
  type CandidateProfile,
  type JobSearchPreferences,
  type ModelProofBankProvenance,
} from "@nestor/contracts";

import { boundedText, boundedList } from "./fit-job-evidence";

function plainEligibility(profile: CandidateProfile) {
  const facts = profile.workEligibility;
  const yesNo = (value: boolean | null) =>
    value === null ? "Not known" : value ? "Yes" : "No";
  return {
    "Countries with legal work authorization (independent of physical location)":
      facts.authorizedWorkCountries,
    // Left out when empty, so other profiles' requests stay as they were.
    ...(profile.citizenshipCountries.length
      ? {
          "Citizenship (countries; passport country first)":
            profile.citizenshipCountries,
        }
      : {}),
    "Limited work permissions": (facts.limitedWorkPermissions ?? []).map(
      (permit) => ({
        Country: permit.country,
        Conditions: permit.conditions,
        "Will need sponsorship later": yesNo(permit.requiresFutureSponsorship),
      }),
    ),
    "Need visa sponsorship": yesNo(facts.requiresVisaSponsorship),
    "Willing to relocate": yesNo(facts.willingToRelocate),
    "Accepted destinations if willing to relocate":
      facts.preferredRelocationRegions,
    "Willing to travel": yesNo(facts.willingToTravel),
    "Remote eligible from home": yesNo(facts.remoteEligible),
    "Notice period in days": facts.noticePeriodDays,
    "Available start date": facts.availableStartDate,
    "Security clearance": facts.securityClearance,
    // Left out when empty, so other profiles' requests stay as they were.
    ...(facts.workAuthorizationInOwnWords
      ? {
          "The person's rule in their own words (country-specific; wins for each country or arrangement it names)":
            facts.workAuthorizationInOwnWords,
        }
      : {}),
  };
}

function fitProofProvenance(provenance: ModelProofBankProvenance) {
  return {
    attribution: provenance.attribution,
    source: provenance.source,
    label: provenance.label,
    ...(provenance.experienceId
      ? { experienceId: provenance.experienceId }
      : {}),
    ...(provenance.employerName
      ? { employerName: provenance.employerName }
      : {}),
    ...(provenance.roleTitle ? { roleTitle: provenance.roleTitle } : {}),
    ...(provenance.projects?.length
      ? { projects: provenance.projects.map((project) => ({ ...project })) }
      : {}),
  };
}

// Batches and full reads can share a profile. Its contents can change in
// place, so only reuse resolutions while all source evidence is unchanged.
const fitProofCache = new WeakMap<
  CandidateProfile,
  { snapshot: string; byEvidence: Map<string, ModelProofBankProvenance> }
>();

function fitProofBank(profile: CandidateProfile, entries = profile.proofBank) {
  if (!entries.length) return [];
  const snapshot = JSON.stringify([
    profile.experiences,
    profile.projects,
    profile.proofBank,
  ]);
  const previous = fitProofCache.get(profile);
  const byEvidence =
    previous?.snapshot === snapshot
      ? previous.byEvidence
      : new Map<string, ModelProofBankProvenance>();
  fitProofCache.set(profile, { snapshot, byEvidence });

  // The proof's own ID identifies the row, not its source. Resolve identical
  // evidence once, retaining the original IDs, order and project links.
  const missing = new Map<string, (typeof entries)[number]>();
  const keys = entries.map((entry) => {
    const key = JSON.stringify({ ...entry, id: undefined });
    if (!byEvidence.has(key)) missing.set(key, entry);
    return key;
  });
  // A single resolution shares parsing of each source across distinct claims.
  if (missing.size) {
    const resolved = resolveProofBankProvenance({
      projects: profile.projects,
      experiences: profile.experiences,
      proofBank: [...missing.values()],
    });
    let index = 0;
    for (const key of missing.keys()) {
      byEvidence.set(key, resolved[index++]!.provenance);
    }
  }
  return entries.map((entry, index) => ({
    ...entry,
    provenance: fitProofProvenance(byEvidence.get(keys[index]!)!),
  }));
}

export function compactPerson(profile: CandidateProfile) {
  return {
    headline: profile.headline,
    summary: profile.summary ? boundedText(profile.summary, 1200) : null,
    currentLocation: profile.currentLocation,
    currentCity: profile.currentCity,
    currentRegion: profile.currentRegion,
    currentCountry: profile.currentCountry,
    ...(profile.timeZone ? { timeZone: profile.timeZone } : {}),
    yearsExperience: profile.yearsExperience,
    workEligibility: plainEligibility(profile),
    savedEligibilityAnswers: {
      workAuthorization: profile.answerBank.workAuthorization,
      visaSponsorship: profile.answerBank.visaSponsorship,
      relocation: profile.answerBank.relocation,
      travel: profile.answerBank.travel,
      noticePeriod: profile.answerBank.noticePeriod,
      availability: profile.answerBank.availability,
    },
    projects: profile.projects.slice(0, 8).map((project) => ({
      name: boundedText(project.name, 160),
      role: project.role ? boundedText(project.role, 160) : null,
      summary: project.summary ? boundedText(project.summary, 600) : null,
      outcome: project.outcome ? boundedText(project.outcome, 400) : null,
      skills: boundedList(project.skills, 12),
    })),
    proofBank: fitProofBank(profile, profile.proofBank.slice(0, 8)).map(
      (proof) => ({
        provenance: proof.provenance,
        title: boundedText(proof.title, 160),
        claim: boundedText(proof.claim, 600),
        heroMetric: proof.heroMetric
          ? boundedText(proof.heroMetric, 200)
          : null,
        supportingContext: proof.supportingContext
          ? boundedText(proof.supportingContext, 400)
          : null,
      }),
    ),
    spokenLanguages: profile.spokenLanguages,
    skills: [
      ...new Set([
        ...profile.skills,
        ...profile.experiences
          .filter((experience) => !experience.isDraft)
          .flatMap((experience) => experience.skills),
      ]),
    ].slice(0, 60),
    experience: profile.experiences
      .filter((experience) => !experience.isDraft)
      .slice(0, 12)
      .map((experience) => ({
        title: experience.title,
        company: experience.companyName,
        startDate: experience.startDate,
        endDate: experience.isCurrent ? "present" : experience.endDate,
        summary: experience.summary
          ? boundedText(experience.summary, 800)
          : null,
      })),
    education: profile.education
      .filter((education) => !education.isDraft)
      .slice(0, 8)
      .map((education) => ({
        degree: education.degree,
        fieldOfStudy: education.fieldOfStudy,
        school: education.schoolName,
      })),
  };
}

export function compactGoals(preferences: JobSearchPreferences) {
  return {
    "Target roles": preferences.targetRoles,
    "Kinds of work": preferences.jobFamilies,
    "Preferred industries": preferences.targetIndustries,
    "Preferred company stages": preferences.targetCompanyStages,
    "Companies to exclude": preferences.companyBlacklist,
    "Preferred companies": preferences.companyWhitelist,
    "Seniority levels": preferences.seniorityLevels,
    "Preferred places": preferences.locations,
    "Places to exclude": preferences.excludedLocations,
    "Work modes": preferences.workModes,
    "Employment types": preferences.employmentTypes,
    "Shift preference": preferences.shiftPreference ?? "any",
    "Weekly hours": {
      Minimum: preferences.weeklyHours?.minimum ?? null,
      Maximum: preferences.weeklyHours?.maximum ?? null,
    },
    "Pay preference": {
      "Pay basis":
        preferences.compensation.basis === "total_ote"
          ? "Total on-target earnings"
          : "Base salary",
      "Tax basis":
        preferences.compensation.taxBasis === "after_tax"
          ? "After tax (net)"
          : preferences.compensation.taxBasis === "before_tax"
            ? "Before tax (gross)"
            : "Not stated",
      Minimum: preferences.compensation.minimum,
      Maximum: preferences.compensation.maximum,
      Interval: preferences.compensation.interval,
      Currency: preferences.compensation.currency,
      "Currency confirmed":
        preferences.compensation.currencyStatus === "explicit" ? "Yes" : "No",
    },
    "Reachable remote work matches any preferred place":
      preferences.discovery.remoteCountsAsAnyLocation !== false ? "Yes" : "No",
    ...(preferences.discovery.collectOnlyHardCriteriaMatches === true
      ? { "Only jobs matching hard criteria": "Yes" }
      : {}),
  };
}

/**
 * The person as a full listing read sees them: every fact a requirement can
 * be checked against, with ids to cite, and the imported resume. Contact
 * details, links and file metadata stay out. Confirmed dated answers travel
 * separately from the profile when supplied.
 */
export function buildFullFitPerson(profile: CandidateProfile) {
  return {
    headline: profile.headline,
    summary: profile.summary,
    currentLocation: profile.currentLocation,
    currentCity: profile.currentCity,
    currentRegion: profile.currentRegion,
    currentCountry: profile.currentCountry,
    ...(profile.timeZone ? { timeZone: profile.timeZone } : {}),
    yearsExperience: profile.yearsExperience,
    workEligibility: plainEligibility(profile),
    // Preserve the released fit-input shape. The authoritative Profile store
    // supplies empty legacy answers; their retired UI/write path stays removed.
    savedEligibilityAnswers: {
      workAuthorization: profile.answerBank.workAuthorization,
      visaSponsorship: profile.answerBank.visaSponsorship,
      relocation: profile.answerBank.relocation,
      travel: profile.answerBank.travel,
      noticePeriod: profile.answerBank.noticePeriod,
      availability: profile.answerBank.availability,
    },
    narrative: profile.narrative,
    professionalSummary: profile.professionalSummary,
    skills: profile.skills,
    skillGroups: profile.skillGroups,
    experiences: profile.experiences
      .filter((experience) => !experience.isDraft)
      .map((experience) => ({
        id: experience.id,
        title: experience.title,
        companyName: experience.companyName,
        employmentType: experience.employmentType,
        location: experience.location,
        workMode: experience.workMode,
        startDate: experience.startDate,
        endDate: experience.isCurrent ? "present" : experience.endDate,
        summary: experience.summary,
        achievements: experience.achievements,
        skills: experience.skills,
        domainTags: experience.domainTags,
        peopleManagementScope: experience.peopleManagementScope,
        ownershipScope: experience.ownershipScope,
      })),
    education: profile.education
      .filter((education) => !education.isDraft)
      .map((education) => ({
        id: education.id,
        degree: education.degree,
        fieldOfStudy: education.fieldOfStudy,
        schoolName: education.schoolName,
        location: education.location,
        startDate: education.startDate,
        endDate: education.endDate,
        summary: education.summary,
      })),
    certifications: profile.certifications
      .filter((certification) => !certification.isDraft)
      .map((certification) => ({
        id: certification.id,
        name: certification.name,
        issuer: certification.issuer,
        issueDate: certification.issueDate,
        expiryDate: certification.expiryDate,
      })),
    projects: profile.projects.map((project) => ({
      id: project.id,
      name: project.name,
      projectType: project.projectType,
      role: project.role,
      summary: project.summary,
      outcome: project.outcome,
      skills: project.skills,
    })),
    // Shared resolution ensures full assessment and verdict invalidation keys
    // carry resolved provenance and project links (while omitting empty lists
    // and verbose repeated notes to stay within the listing-read token budget).
    proofBank: fitProofBank(profile).map((proof) => ({
      id: proof.id,
      title: proof.title,
      claim: proof.claim,
      heroMetric: proof.heroMetric,
      supportingContext: proof.supportingContext,
      ...(proof.projectIds.length > 0 ? { projectIds: proof.projectIds } : {}),
      provenance: proof.provenance,
    })),
    spokenLanguages: profile.spokenLanguages,
    resumeText: profile.baseResume.textContent,
  };
}
