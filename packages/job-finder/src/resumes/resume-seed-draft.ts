import {
  type CandidateProfile,
  type SavedJob,
  type ResumeTemplateId,
  type TailoredAsset,
  type ResumeDraft,
  ResumeDraftSchema,
  buildResumeDraftIdentity,
} from "@nestor/contracts";
import { uniqueStrings, normalizeText } from "../shared/shared";
import {
  normalizeResumeDraftEntryOrdering,
  orderEntriesNewestFirst,
} from "./resume-entry-ordering";
import { createSection, createEntry } from "./resume-workspace-primitives";
import {
  joinCompact,
  pickProjectLink,
  formatProjectSummary,
  formatDegreeLine,
} from "./resume-entry-format";
import { stampGeneratedSectionBulletHashes } from "./resume-generated-bullets";
import {
  formatDateRange,
  formatEducationDateRange,
} from "./resume-entry-dates";

function hasStructuredProfileResumeEvidence(
  profile: CandidateProfile,
): boolean {
  return [
    profile.experiences,
    profile.projects,
    profile.education,
    profile.certifications,
  ].some((records) => records.length > 0);
}

type SeedResumeDraftInput = {
  profile: CandidateProfile;
  job: SavedJob;
  templateId: ResumeTemplateId;
  tailoredAsset?: TailoredAsset | null;
};

export function seedResumeDraft(input: SeedResumeDraftInput): ResumeDraft {
  const now = input.tailoredAsset?.updatedAt ?? new Date().toISOString();
  const tailoredAsset = input.tailoredAsset;

  // Preview sections are a legacy flat projection and carry no record
  // boundaries. Once structured profile records exist, rebuild from those
  // canonical records so edits and review decisions retain their IDs. A
  // preview-only profile may still be shown, but remains explicitly review
  // pending and is blocked by validation until it is grounded.
  const legacyDraft = seedLegacyPreviewDraft(input, tailoredAsset, now);
  if (legacyDraft) return legacyDraft;
  return seedProfileResumeDraft(input, now);
}

function seedProfileResumeDraft(
  input: SeedResumeDraftInput,
  now: string,
): ResumeDraft {
  const coreSkills = uniqueStrings([
    ...input.profile.skills,
    ...input.profile.skillGroups.coreSkills,
    ...input.profile.skillGroups.tools,
  ]);
  const additionalSkills = uniqueStrings([
    ...input.profile.skillGroups.languagesAndFrameworks,
    ...input.profile.skillGroups.highlightedSkills,
  ]).filter(
    (skill) =>
      !coreSkills.some(
        (coreSkill) => normalizeText(coreSkill) === normalizeText(skill),
      ),
  );
  const {
    experienceEntries,
    projectEntries,
    educationEntries,
    certificationEntries,
  } = buildProfileResumeEntries(input.profile, now);
  const summaryText =
    input.profile.professionalSummary.fullSummary ??
    input.profile.summary ??
    null;

  return ResumeDraftSchema.parse(
    normalizeResumeDraftEntryOrdering({
      id: `resume_draft_${input.job.id}`,
      jobId: input.job.id,
      status: "draft",
      templateId: input.templateId,
      identity: buildResumeDraftIdentity(input.profile),
      sections: [
        createSection({
          id: "section_summary",
          kind: "summary",
          label: "Summary",
          text: summaryText,
          updatedAt: now,
          origin: "imported",
          sortOrder: 0,
        }),
        createSection({
          id: "section_experience",
          kind: "experience",
          label: "Experience",
          entries: experienceEntries,
          updatedAt: now,
          origin: "imported",
          sortOrder: 1,
        }),
        createSection({
          id: "section_skills",
          kind: "skills",
          label: "Core Skills",
          bullets: coreSkills,
          updatedAt: now,
          origin: "imported",
          sortOrder: 2,
        }),
        ...(projectEntries.length > 0
          ? [
              createSection({
                id: "section_projects",
                kind: "projects",
                label: "Projects",
                entries: projectEntries,
                updatedAt: now,
                origin: "imported",
                sortOrder: 3,
              }),
            ]
          : []),
        ...(educationEntries.length > 0
          ? [
              createSection({
                id: "section_education",
                kind: "education",
                label: "Education",
                entries: educationEntries,
                updatedAt: now,
                origin: "imported",
                sortOrder: 4,
              }),
            ]
          : []),
        ...(certificationEntries.length > 0
          ? [
              createSection({
                id: "section_certifications",
                kind: "certifications",
                label: "Certifications",
                entries: certificationEntries,
                updatedAt: now,
                origin: "imported",
                sortOrder: 5,
              }),
            ]
          : []),
        ...(additionalSkills.length > 0
          ? [
              createSection({
                id: "section_additional_skills",
                kind: "skills",
                label: "Additional Skills",
                bullets: additionalSkills,
                updatedAt: now,
                origin: "imported",
                sortOrder: 6,
              }),
            ]
          : []),
        ...buildImportedLanguageSections(input.profile, now),
      ].filter(
        (section) =>
          Boolean(section.text) ||
          section.bullets.length > 0 ||
          section.entries.length > 0,
      ),
      targetPageCount: 1,
      generationMethod: "manual",
      approvedAt: null,
      approvedExportId: null,
      staleReason: null,
      workHistoryReviewAcknowledgments: [],
      issueApprovals: [],
      createdAt: now,
      updatedAt: now,
    }),
  );
}

function seedLegacyPreviewDraft(
  input: SeedResumeDraftInput,
  tailoredAsset: TailoredAsset | null | undefined,
  now: string,
) {
  if (
    tailoredAsset?.previewSections.length &&
    !hasStructuredProfileResumeEvidence(input.profile)
  ) {
    const seededSections = tailoredAsset.previewSections
      .map((section, index) => {
        const normalizedHeading = normalizeText(section.heading);
        const kind = normalizedHeading.includes("skill")
          ? "skills"
          : normalizedHeading.includes("project")
            ? "projects"
            : normalizedHeading.includes("education")
              ? "education"
              : normalizedHeading.includes("certification")
                ? "certifications"
                : normalizedHeading.includes("keyword")
                  ? "keywords"
                  : normalizedHeading.includes("summary")
                    ? "summary"
                    : "experience";
        const seededSection = createSection({
          id: `section_seeded_${normalizeText(section.heading).replaceAll(" ", "_") || index + 1}`,
          kind,
          label: section.heading,
          text: normalizedHeading.includes("summary")
            ? (section.lines[0] ?? null)
            : null,
          bullets: normalizedHeading.includes("summary")
            ? section.lines.slice(1)
            : section.lines,
          updatedAt: now,
          origin:
            tailoredAsset.generationMethod === "ai_assisted"
              ? "ai_generated"
              : "deterministic_fallback",
          sortOrder: index,
        });
        return kind === "keywords"
          ? { ...seededSection, included: false }
          : seededSection;
      })
      .filter((section) => section.text || section.bullets.length > 0);

    if (seededSections.length > 0) {
      return ResumeDraftSchema.parse(
        normalizeResumeDraftEntryOrdering({
          id: `resume_draft_${input.job.id}`,
          jobId: input.job.id,
          status: "needs_review",
          templateId: input.templateId,
          identity: buildResumeDraftIdentity(input.profile),
          sections: stampGeneratedSectionBulletHashes(seededSections),
          targetPageCount: 1,
          generationMethod:
            tailoredAsset.generationMethod === "ai_assisted"
              ? "ai"
              : "deterministic",
          approvedAt: null,
          approvedExportId: null,
          staleReason: null,
          workHistoryReviewAcknowledgments: [],
          issueApprovals: [],
          createdAt: now,
          updatedAt: now,
        }),
      );
    }
  }
}

function buildProfileResumeEntries(profile: CandidateProfile, now: string) {
  const experienceEntries = orderEntriesNewestFirst(
    profile.experiences
      .filter((record) => !record.isDraft)
      .map((experience, index) =>
        createEntry({
          id: `experience_${experience.id}`,
          entryType: "experience",
          title: experience.title,
          subtitle: experience.companyName,
          location: experience.location,
          dateRange: formatDateRange(
            experience.startDate,
            experience.endDate,
            experience.isCurrent,
          ),
          startDate: experience.startDate,
          endDate: experience.endDate,
          isCurrent: experience.isCurrent,
          summary: experience.summary,
          bullets: experience.achievements,
          updatedAt: now,
          origin: "imported",
          sortOrder: index,
          profileRecordId: experience.id,
        }),
      ),
  );
  const projectEntries = orderEntriesNewestFirst(
    profile.projects.map((project, index) =>
      createEntry({
        id: `project_${project.id}`,
        entryType: "project",
        title: project.name,
        subtitle: project.role,
        location: pickProjectLink(project),
        startDate: null,
        endDate: null,
        isCurrent: false,
        summary: formatProjectSummary({
          summary: project.summary,
          outcome: project.outcome,
          skills: project.skills,
        }),
        bullets: [],
        updatedAt: now,
        origin: "imported",
        sortOrder: index,
        profileRecordId: project.id,
      }),
    ),
  );
  const educationEntries = orderEntriesNewestFirst(
    profile.education
      .filter((record) => !record.isDraft)
      .map((education, index) =>
        createEntry({
          id: `education_${education.id}`,
          entryType: "education",
          title: education.schoolName,
          subtitle: formatDegreeLine(education.degree, education.fieldOfStudy),
          location: education.location,
          dateRange: formatEducationDateRange(
            education.startDate,
            education.endDate,
          ),
          startDate: education.startDate,
          endDate: education.endDate,
          isCurrent: false,
          summary: education.summary,
          updatedAt: now,
          origin: "imported",
          sortOrder: index,
          profileRecordId: education.id,
        }),
      ),
  );
  const certificationEntries = orderEntriesNewestFirst(
    profile.certifications
      .filter((record) => !record.isDraft)
      .map((certification, index) =>
        createEntry({
          id: `certification_${index + 1}`,
          entryType: "certification",
          title: certification.name,
          subtitle: certification.issuer,
          dateRange: formatDateRange(
            certification.issueDate,
            certification.expiryDate,
          ),
          startDate: certification.issueDate,
          endDate: certification.expiryDate,
          isCurrent: false,
          updatedAt: now,
          origin: "imported",
          sortOrder: index,
          profileRecordId: certification.id,
        }),
      ),
  );

  return {
    experienceEntries,
    projectEntries,
    educationEntries,
    certificationEntries,
  };
}

function buildImportedLanguageSections(profile: CandidateProfile, now: string) {
  return profile.spokenLanguages.length > 0
    ? [
        createSection({
          id: "section_languages",
          kind: "skills",
          label: "Languages",
          bullets: profile.spokenLanguages
            .map(
              (language) =>
                joinCompact([language.language, language.proficiency], " — ") ??
                language.language ??
                "",
            )
            .filter(Boolean),
          updatedAt: now,
          origin: "imported",
          sortOrder: 7,
        }),
      ]
    : [];
}
