import type { TailoredResumeDraft } from "@nestor/ai-providers";
import type {
  CandidateProfile,
  ResumeDraftOrigin,
  ResumeDraftSourceRef,
  ResumeDraftSection,
} from "@nestor/contracts";
import { orderEntriesNewestFirst } from "./resume-entry-ordering";
import {
  createEntry,
  createBullet,
  createSection,
} from "../editing/resume-workspace-primitives";
import {
  pickProjectLink,
  formatProjectSummary,
  formatDegreeLine,
} from "./resume-entry-format";
import {
  formatEducationDateRange,
  parseResumeDateRange,
  selectCanonicalDateRange,
  formatDateRange,
} from "./resume-entry-dates";

export function appendTailoredProjects({
  draft,
  profile,
  createdAt,
  origin,
  sharedRefs,
  sections,
}: TailoredSectionInput) {
  const hiddenProjects = (profile?.projects ?? [])
    .filter((project) => draft.hiddenProjectIds?.includes(project.id))
    .map((project) => ({
      profileRecordId: project.id,
      name: project.name,
      role: project.role,
      summary: project.summary,
      outcome: project.outcome,
      bullets: [],
    }));
  const projectEntries = orderEntriesNewestFirst(
    [...draft.projectEntries, ...hiddenProjects].map((entry, index) => {
      const profileProject = profile?.projects.find(
        (project) => project.id === entry.profileRecordId,
      );

      const projectEntry = createEntry({
        id: entry.profileRecordId
          ? `project_${entry.profileRecordId}`
          : `project_entry_${index + 1}`,
        entryType: "project",
        title: entry.name,
        subtitle: entry.role,
        location: pickProjectLink(profileProject),
        startDate: null,
        endDate: null,
        isCurrent: false,
        summary: formatProjectSummary({
          summary: entry.summary,
          outcome: entry.outcome,
          skills: profileProject?.skills,
        }),
        updatedAt: createdAt,
        origin,
        sortOrder: index,
        profileRecordId: entry.profileRecordId,
        sourceRefs: sharedRefs,
      });
      projectEntry.included = index < draft.projectEntries.length;
      projectEntry.bullets = entry.bullets.map((text, bulletIndex) =>
        createBullet({
          id: `${projectEntry.id}_bullet_${bulletIndex + 1}`,
          text,
          updatedAt: createdAt,
          origin,
          sourceRefs: sharedRefs,
        }),
      );
      return projectEntry;
    }),
  );

  if (projectEntries.length > 0) {
    sections.push(
      createSection({
        id: "section_projects",
        kind: "projects",
        label: "Projects",
        entries: projectEntries,
        updatedAt: createdAt,
        origin,
        sortOrder: sections.length,
        sourceRefs: sharedRefs,
      }),
    );
  }
}

export function appendTailoredEducation({
  draft,
  profile,
  createdAt,
  origin,
  sharedRefs,
  sections,
}: TailoredSectionInput) {
  const educationEntries = orderEntriesNewestFirst(
    draft.educationEntries.map((entry, index) => {
      const profileEducation = entry.profileRecordId
        ? profile?.education.find(
            (education) => education.id === entry.profileRecordId,
          )
        : null;
      const profileDateRange = profileEducation
        ? formatEducationDateRange(
            profileEducation.startDate,
            profileEducation.endDate,
          )
        : null;
      const parsedDates = parseResumeDateRange(entry.dateRange);
      return createEntry({
        id: entry.profileRecordId
          ? `education_${entry.profileRecordId}`
          : `education_entry_${index + 1}`,
        entryType: "education",
        title: entry.school,
        subtitle: formatDegreeLine(entry.degree, entry.fieldOfStudy),
        location: entry.location,
        dateRange: selectCanonicalDateRange({
          profileDateRange,
          generatedDateRange: entry.dateRange,
        }),
        startDate: profileEducation
          ? profileEducation.startDate
          : parsedDates.endDate || parsedDates.isCurrent
            ? parsedDates.startDate
            : null,
        endDate: profileEducation
          ? profileEducation.endDate
          : (parsedDates.endDate ?? parsedDates.startDate),
        isCurrent: parsedDates.isCurrent,
        summary: entry.summary,
        updatedAt: createdAt,
        origin,
        sortOrder: index,
        profileRecordId: entry.profileRecordId,
        sourceRefs: sharedRefs,
      });
    }),
  );

  if (educationEntries.length > 0) {
    sections.push(
      createSection({
        id: "section_education",
        kind: "education",
        label: "Education",
        entries: educationEntries,
        updatedAt: createdAt,
        origin,
        sortOrder: sections.length,
        sourceRefs: sharedRefs,
      }),
    );
  }
}

export function appendTailoredCertifications({
  draft,
  profile,
  createdAt,
  origin,
  sharedRefs,
  sections,
}: TailoredSectionInput) {
  const certificationEntries = orderEntriesNewestFirst(
    draft.certificationEntries.map((entry, index) => {
      const profileCertification = entry.profileRecordId
        ? profile?.certifications.find(
            (certification) => certification.id === entry.profileRecordId,
          )
        : null;
      const profileDateRange = profileCertification
        ? formatDateRange(
            profileCertification.issueDate,
            profileCertification.expiryDate,
          )
        : null;
      const parsedDates = parseResumeDateRange(entry.dateRange);
      return createEntry({
        id: entry.profileRecordId
          ? `certification_${entry.profileRecordId}`
          : `certification_entry_${index + 1}`,
        entryType: "certification",
        title: entry.name,
        subtitle: entry.issuer,
        dateRange: selectCanonicalDateRange({
          profileDateRange,
          generatedDateRange: entry.dateRange,
        }),
        startDate: profileCertification?.issueDate ?? parsedDates.startDate,
        endDate: profileCertification?.expiryDate ?? parsedDates.endDate,
        isCurrent: parsedDates.isCurrent,
        updatedAt: createdAt,
        origin,
        sortOrder: index,
        profileRecordId: entry.profileRecordId,
        sourceRefs: sharedRefs,
      });
    }),
  );

  if (certificationEntries.length > 0) {
    sections.push(
      createSection({
        id: "section_certifications",
        kind: "certifications",
        label: "Certifications",
        entries: certificationEntries,
        updatedAt: createdAt,
        origin,
        sortOrder: sections.length,
        sourceRefs: sharedRefs,
      }),
    );
  }
}

export interface TailoredSectionInput {
  draft: TailoredResumeDraft;
  profile: CandidateProfile | undefined;
  createdAt: string;
  origin: ResumeDraftOrigin;
  sharedRefs: readonly ResumeDraftSourceRef[];
  sections: ResumeDraftSection[];
}
