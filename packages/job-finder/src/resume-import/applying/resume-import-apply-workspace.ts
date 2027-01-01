import type { ApplyResumeImportInput } from "./resume-import-apply-input";
import type { ResolvedResumeImportSelection } from "./resume-import-apply-input";
import {
  preparePersonalDetails,
  prepareContactLinks,
  importedPersonalFields,
  resolvePreferredContact,
} from "./resume-import-apply-personal-details";
import { partitionStrengthsAndSkills } from "../saved-profile/profile-setup-strengths-partition";
import {
  prepareRecordMerge,
  mergeProofBankEntries,
} from "./resume-import-apply-proof";
import { deriveBaseResumeSourceIdentity } from "../workflow/resume-import-common";
import {
  CandidateProfileSchema,
  type CandidateProfile,
} from "@nestor/contracts";
import { uniqueStrings } from "../../shared/job-finder-text-and-ids";
import { mergeImportedWorkEligibility } from "./resume-import-apply-eligibility";
import {
  mergeEducationRecords,
  mergeCertificationRecords,
  mergeLanguageRecords,
} from "../profile-merge";
import { mergeSearchPreferences } from "./resume-import-apply-compensation";

export function mergeResolvedSelectionIntoWorkspace(
  input: ApplyResumeImportInput,
  selection: ResolvedResumeImportSelection,
) {
  const {
    profile,
    searchPreferences,
    analysisProviderKind,
    analysisProviderLabel,
    analysisWarnings,
    candidates,
  } = input;
  const replaceExperienceAchievementsForCandidateId =
    input.replaceExperienceAchievements ? input.confirmedCandidateId : null;
  const personalDetails = preparePersonalDetails(profile, selection);
  const partitionedSkills = partitionImportedSkills(profile, selection);
  const contact = prepareContactLinks(profile, selection);
  const nextEmail = selection.scalarFields.email ?? profile.email;
  const nextPhone = selection.scalarFields.phone ?? profile.phone;
  const { mergedExperiences, mergedProjects, proofMatchExperiences } =
    prepareRecordMerge(
      profile,
      selection,
      candidates,
      replaceExperienceAchievementsForCandidateId,
    );
  const sourceIdentity = deriveBaseResumeSourceIdentity(candidates);
  return {
    profile: CandidateProfileSchema.parse({
      ...profile,
      ...importedPersonalFields(profile, selection, personalDetails),
      email: nextEmail,
      secondaryEmail:
        selection.scalarFields.secondaryEmail ?? profile.secondaryEmail,
      phone: nextPhone,
      backupPhone: selection.scalarFields.backupPhone ?? profile.backupPhone,
      portfolioUrl: selection.scalarFields.portfolioUrl ?? profile.portfolioUrl,
      linkedinUrl: contact.nextLinkedinUrl,
      githubUrl: selection.scalarFields.githubUrl ?? profile.githubUrl,
      personalWebsiteUrl: contact.nextPersonalWebsiteUrl,
      professionalSummary: {
        ...profile.professionalSummary,
        fullSummary:
          selection.scalarFields.summary ??
          profile.professionalSummary.fullSummary,
        // Partition new extraction only. Saved chips belong to the person,
        // even when a later read also lists one as a technology or skill.
        strengths: uniqueStrings([
          ...profile.professionalSummary.strengths,
          ...partitionedSkills.strengths,
        ]),
      },
      narrative: {
        ...profile.narrative,
        ...(selection.scalarFields.narrative ?? {}),
      },
      proofBank: mergeProofBankEntries(profile.proofBank, selection.proofBank, {
        experiences: mergedExperiences,
        projects: mergedProjects,
        matchExperiences: proofMatchExperiences,
      }),
      // A resume that says "EU citizen, no sponsorship needed" answers the two
      // questions every application form asks; saved answers are never
      // replaced by an import.
      workEligibility: mergeImportedWorkEligibility(
        profile.workEligibility,
        selection.scalarFields.workEligibility,
      ),
      applicationIdentity: mergeApplicationIdentity(
        profile,
        selection,
        contact.preferredLinkIds,
      ),
      skillGroups: mergeSkillGroups(profile, selection),
      targetRoles: selection.scalarFields.targetRoles?.length
        ? uniqueStrings(selection.scalarFields.targetRoles)
        : profile.targetRoles,
      locations: selection.scalarFields.locations?.length
        ? uniqueStrings(selection.scalarFields.locations)
        : profile.locations,
      skills: uniqueStrings([...profile.skills, ...partitionedSkills.skills]),
      experiences: mergedExperiences,
      education: mergeEducationRecords(profile.education, selection.education),
      certifications: mergeCertificationRecords(
        profile.certifications,
        selection.certifications,
      ),
      links: contact.mergedLinks,
      projects: mergedProjects,
      spokenLanguages: mergeLanguageRecords(
        profile.spokenLanguages,
        selection.spokenLanguages,
        selection.confirmedInterviewPreference,
      ),
      baseResume: markResumeAnalyzed(profile.baseResume, sourceIdentity, {
        analysisProviderKind,
        analysisProviderLabel,
        analysisWarnings,
      }),
    }),
    searchPreferences: mergeSearchPreferences(searchPreferences, selection),
  };
}

function mergeSkillGroups(
  profile: CandidateProfile,
  selection: ResolvedResumeImportSelection,
) {
  return {
    coreSkills: uniqueStrings([
      ...profile.skillGroups.coreSkills,
      ...(selection.scalarFields.skillGroups?.coreSkills ?? []),
    ]),
    tools: uniqueStrings([
      ...profile.skillGroups.tools,
      ...(selection.scalarFields.skillGroups?.tools ?? []),
    ]),
    languagesAndFrameworks: uniqueStrings([
      ...profile.skillGroups.languagesAndFrameworks,
      ...(selection.scalarFields.skillGroups?.languagesAndFrameworks ?? []),
    ]),
    softSkills: uniqueStrings([
      ...profile.skillGroups.softSkills,
      ...(selection.scalarFields.skillGroups?.softSkills ?? []),
    ]),
    highlightedSkills: uniqueStrings([
      ...profile.skillGroups.highlightedSkills,
      ...(selection.scalarFields.skillGroups?.highlightedSkills ?? []),
    ]),
  };
}

function partitionImportedSkills(
  profile: CandidateProfile,
  selection: ResolvedResumeImportSelection,
) {
  // Named technologies belong in Skills, not Strengths — the profile tells the
  // user exactly that, so an applied import must not contradict it.
  const partitionedSkills = partitionStrengthsAndSkills({
    skillGroupValues: [
      ...(selection.scalarFields.skillGroups?.coreSkills ?? []),
      ...(selection.scalarFields.skillGroups?.tools ?? []),
      ...(selection.scalarFields.skillGroups?.languagesAndFrameworks ?? []),
      ...(selection.scalarFields.skillGroups?.highlightedSkills ?? []),
      ...profile.skills,
    ],
    // Some readings supply only categories. When the model also gave
    // a flat skills list, keep that selection intact.
    skills:
      selection.scalarFields.skills ??
      Object.values(selection.scalarFields.skillGroups ?? {}).flat(),
    strengths: selection.scalarFields.skillGroups?.highlightedSkills ?? [],
  });
  return partitionedSkills;
}

function mergeApplicationIdentity(
  profile: CandidateProfile,
  selection: ResolvedResumeImportSelection,
  preferredLinkIds: string[],
) {
  return {
    ...profile.applicationIdentity,
    preferredEmail: resolvePreferredContact({
      existingPreferred: profile.applicationIdentity.preferredEmail,
      existingPrimary: profile.email,
      importedPreferred:
        selection.scalarFields.applicationIdentity?.preferredEmail,
      importedPrimary: selection.scalarFields.email,
      kind: "email",
    }),
    preferredPhone: resolvePreferredContact({
      existingPreferred: profile.applicationIdentity.preferredPhone,
      existingPrimary: profile.phone,
      importedPreferred:
        selection.scalarFields.applicationIdentity?.preferredPhone,
      importedPrimary: selection.scalarFields.phone,
      kind: "phone",
    }),
    preferredLinkIds: preferredLinkIds,
  };
}

function markResumeAnalyzed(
  baseResume: CandidateProfile["baseResume"],
  sourceIdentity: ReturnType<typeof deriveBaseResumeSourceIdentity>,
  {
    analysisProviderKind,
    analysisProviderLabel,
    analysisWarnings,
  }: Pick<
    ApplyResumeImportInput,
    "analysisProviderKind" | "analysisProviderLabel" | "analysisWarnings"
  >,
) {
  return {
    ...baseResume,
    ...(sourceIdentity ? { sourceIdentity } : {}),
    extractionStatus: "ready",
    lastAnalyzedAt: new Date().toISOString(),
    analysisProviderKind,
    analysisProviderLabel,
    analysisWarnings: [...analysisWarnings],
  };
}
