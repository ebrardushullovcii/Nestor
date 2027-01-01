import {
  resolveProofBankProvenance,
  type CandidateProfile,
} from "@nestor/contracts";
import {
  type CreateResumeDraftInput,
  type TailorResumeInput,
  TailoredResumeDraftSchema,
  type ResumeCoverageClassification,
} from "../../shared";
import { clampScore, uniqueStrings } from "../utils";
import {
  orderSkillsByJobRelevance,
  summaryDuplicatesBullets,
} from "../resume-narrative-presentation";
import {
  filterCandidateFacingResumeKeywords,
  filterGroundedVisibleSkills,
} from "../resume-skill-grounding";
import { deriveResumeCoveragePlan } from "../resume-coverage/resume-coverage-plan";
import { shouldKeepExperienceSummary } from "./resume-text-quality";
import {
  formatDateRange,
  compareExperienceReverseChronology,
} from "./resume-experience-dates";
import {
  scoreTargetRelevance,
  buildExperienceBullets,
} from "./resume-experience-bullets";
import {
  compactExperienceSummary,
  presentExperienceNarrative,
} from "./resume-experience-narrative";
import {
  VISIBLE_CORE_SKILL_LIMIT,
  VISIBLE_ADDITIONAL_SKILL_LIMIT,
  resumeSkillCandidates,
  buildDeterministicResumeText,
  composeDeterministicFullText,
} from "./resume-text-rendering";

function shouldExportCoverageClassification(
  classification: ResumeCoverageClassification,
): boolean {
  return classification === "detailed" || classification === "compact";
}

export function buildSavedProjectResumeEntry(
  project: CandidateProfile["projects"][number],
) {
  return {
    name: project.name,
    role: project.role,
    summary: project.summary,
    outcome: project.outcome,
    bullets: [],
    profileRecordId: project.id,
  };
}

export function buildDeterministicTailoredResume(
  input: TailorResumeInput & {},
) {
  const effectiveSearchPreferences = input.searchPreferences;
  // Job-named skills claim the visible slots first so a grounded, relevant
  // skill such as Docker or xUnit is not pushed out by profile ordering.
  const orderedSkillCandidates = orderSkillsByJobRelevance(
    resumeSkillCandidates(input),
    input.job,
  );
  const coreSkills = filterGroundedVisibleSkills(
    input.profile,
    orderedSkillCandidates,
    VISIBLE_CORE_SKILL_LIMIT,
  );
  const targetedKeywords = filterCandidateFacingResumeKeywords(
    uniqueStrings(input.job.keySkills).slice(0, 6),
  );
  const additionalSkillCandidates = [
    ...input.profile.skillGroups.tools,
    ...input.profile.skillGroups.languagesAndFrameworks,
    ...input.profile.skillGroups.highlightedSkills,
    ...input.profile.projects.flatMap((project) => project.skills),
    ...[],
  ];
  const orderedAdditionalSkillCandidates = orderSkillsByJobRelevance(
    additionalSkillCandidates,
    input.job,
  );
  const additionalSkills = filterGroundedVisibleSkills(
    input.profile,
    orderedAdditionalSkillCandidates,
    VISIBLE_ADDITIONAL_SKILL_LIMIT + VISIBLE_CORE_SKILL_LIMIT,
  )
    .filter(
      (skill) =>
        !coreSkills.some(
          (coreSkill) => coreSkill.toLowerCase() === skill.toLowerCase(),
        ),
    )
    .slice(0, VISIBLE_ADDITIONAL_SKILL_LIMIT);
  const languages = uniqueStrings(
    input.profile.spokenLanguages
      .map((entry) =>
        [entry.language, entry.proficiency].filter(Boolean).join(" — "),
      )
      .filter(Boolean),
  );
  const targetTerms = [
    input.job.title,
    ...input.job.keySkills,
    ...input.job.responsibilities,
    ...input.job.minimumQualifications,
  ];
  const preferredStoredSummary =
    input.profile.professionalSummary.fullSummary ??
    input.profile.professionalSummary.shortValueProposition ??
    input.profile.summary ??
    null;
  const summary = preferredStoredSummary ?? "";
  const experienceHighlights: string[] = [];
  const coverageMetadata = deriveResumeCoveragePlan({
    profile: input.profile,
    searchPreferences: effectiveSearchPreferences,
    job: input.job,
  });
  const coverageByRecordId = new Map(
    coverageMetadata.map((decision) => [decision.profileRecordId, decision]),
  );
  const usedBulletSignatures = new Set<string>();
  // The most recent detailed role is the one a recruiter reads first and the
  // one closest to the target, so it gets the widest budget of its own saved
  // achievements instead of tying with older roles and rendering as the
  // thinnest block on the page. Only that role's own evidence is used; no
  // bullet is invented to fill the extra slot.
  let hasSeenDetailedRole = false;
  const resolvedProofBank = resolveProofBankProvenance(input.profile);
  const experienceEntries = [...input.profile.experiences]
    .sort(compareExperienceReverseChronology)
    .flatMap((storedExperience) => {
      const coverage = coverageByRecordId.get(storedExperience.id);
      if (
        !coverage ||
        !shouldExportCoverageClassification(coverage.classification)
      ) {
        return [];
      }

      const experience = presentExperienceNarrative(storedExperience);
      const isCompact = coverage.classification === "compact";
      const isLeadDetailedRole = !isCompact && !hasSeenDetailedRole;
      if (!isCompact) {
        hasSeenDetailedRole = true;
      }
      const sourceIdsByText = new Map<string, string[]>();
      const bullets = buildExperienceBullets({
        experience,
        sourceAchievements: storedExperience.achievements,
        sourceIdsByText,
        proofBank: resolvedProofBank,
        maxBullets: isCompact ? 1 : isLeadDetailedRole ? 4 : 3,
        targetTerms,
        usedBulletSignatures,
      });
      const candidateSummary = isCompact
        ? compactExperienceSummary(experience.summary)
        : shouldKeepExperienceSummary({
              summary: experience.summary,
              bullets,
            })
          ? experience.summary
          : null;

      return [
        {
          title: experience.title,
          employer: experience.companyName,
          location: experience.location,
          dateRange: formatDateRange(
            experience.startDate,
            experience.isCurrent ? "Present" : experience.endDate,
          ),
          summary:
            candidateSummary &&
            !summaryDuplicatesBullets(candidateSummary, bullets)
              ? candidateSummary
              : null,
          bullets,
          bulletSourceAchievementIds: bullets.map(
            (bullet) => sourceIdsByText.get(bullet) ?? [],
          ),
          profileRecordId: experience.id,
        },
      ];
    });
  const projectEntries = input.profile.projects
    .map((project, index) => ({
      project,
      index,
      score: scoreTargetRelevance(
        [
          project.name,
          project.role,
          project.summary,
          project.outcome,
          ...project.skills,
        ]
          .filter(Boolean)
          .join(" "),
        targetTerms,
      ),
    }))
    .sort((left, right) => right.score - left.score || left.index - right.index)
    .slice(0, 2)
    .map(({ project }) => buildSavedProjectResumeEntry(project));
  const educationEntries = input.profile.education.map((entry) => ({
    school: entry.schoolName,
    degree: entry.degree,
    fieldOfStudy: entry.fieldOfStudy,
    location: entry.location,
    dateRange: formatDateRange(entry.startDate, entry.endDate),
    summary: entry.summary,
    profileRecordId: entry.id,
  }));
  const certificationEntries = input.profile.certifications.map((entry) => ({
    name: entry.name,
    issuer: entry.issuer,
    dateRange: formatDateRange(entry.issueDate, entry.expiryDate),
    profileRecordId: entry.id,
  }));
  const fullText = buildDeterministicResumeText(
    input.profile,
    input.job,
    summary,
    experienceHighlights,
    coreSkills,
    targetedKeywords,
    experienceEntries,
    projectEntries,
    educationEntries,
    certificationEntries,
    additionalSkills,
    languages,
    input.profile.headline,
  );

  return TailoredResumeDraftSchema.parse({
    label: "Tailored Resume",
    summary,
    experienceHighlights,
    coreSkills,
    targetedKeywords,
    experienceEntries,
    projectEntries,
    educationEntries,
    certificationEntries,
    coverageMetadata,
    additionalSkills,
    languages,
    fullText,
    compatibilityScore: clampScore(
      78 + Math.min(input.job.keySkills.length * 3, 18),
    ),
    notes: ["Used the built-in deterministic resume tailorer.", ...[]],
  });
}

export function buildDeterministicStructuredResumeDraft(
  input: CreateResumeDraftInput,
) {
  const baseDraft = buildDeterministicTailoredResume(input);
  const evidence = input.evidence;
  // priorityThemes includes writing directions and private revision notes.
  // Only vocabulary belongs in the editable draft and its text export.
  const researchTerms = uniqueStrings([
    ...(input.researchContext?.domainVocabulary ?? []),
  ]).slice(0, 6);
  const summary = baseDraft.summary;
  const experienceHighlights: string[] = [];
  const coreSkills = filterGroundedVisibleSkills(
    input.profile,
    orderSkillsByJobRelevance(
      [...(evidence?.skills ?? []), ...baseDraft.coreSkills],
      input.job,
    ),
    VISIBLE_CORE_SKILL_LIMIT,
  );
  const targetedKeywords = filterCandidateFacingResumeKeywords(
    uniqueStrings([
      ...(evidence?.keywords ?? []),
      ...researchTerms,
      ...baseDraft.targetedKeywords,
    ]).slice(0, 8),
  );
  const notes = uniqueStrings([
    ...baseDraft.notes,
    ...(researchTerms.length > 0
      ? [
          "Incorporated bounded employer research vocabulary into deterministic draft creation.",
        ]
      : []),
  ]);
  const fullText = composeDeterministicFullText({
    label: baseDraft.label,
    summary,
    experienceHighlights,
    coreSkills,
    experienceEntries: baseDraft.experienceEntries,
    projectEntries: baseDraft.projectEntries,
    educationEntries: baseDraft.educationEntries,
    certificationEntries: baseDraft.certificationEntries,
    additionalSkills: baseDraft.additionalSkills,
    languages: baseDraft.languages,
    targetedKeywords,
    notes,
  });

  return TailoredResumeDraftSchema.parse({
    ...baseDraft,
    summary,
    experienceHighlights,
    coreSkills,
    targetedKeywords,
    experienceEntries: baseDraft.experienceEntries,
    projectEntries: baseDraft.projectEntries,
    educationEntries: baseDraft.educationEntries,
    certificationEntries: baseDraft.certificationEntries,
    additionalSkills: baseDraft.additionalSkills,
    languages: baseDraft.languages,
    fullText,
    notes,
  });
}
