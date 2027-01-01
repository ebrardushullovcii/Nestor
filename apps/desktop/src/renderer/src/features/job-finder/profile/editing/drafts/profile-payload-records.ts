import { normalizePublicLinkUrl } from "@nestor/contracts";
import { parseListInput } from "../../../shared/job-finder-utils";
import {
  buildComparableValueFingerprint,
  buildEducationFormFingerprint,
  buildExperienceFormFingerprint,
} from "../review/profile-editor-review-candidates";
import type { ProfileEditorValues } from "../fields/profile-editor-types";

function shouldPersistReviewCandidateEntry(input: {
  sourceCandidateId?: string | null | undefined;
  sourceCandidateFingerprint?: string | null | undefined;
  currentFingerprint: string;
}): boolean {
  if (!input.sourceCandidateId || !input.sourceCandidateFingerprint) {
    return true;
  }

  return input.currentFingerprint !== input.sourceCandidateFingerprint;
}

function isImportCandidateEntry(entry: {
  sourceCandidateId?: string | null | undefined;
}): boolean {
  return Boolean(entry.sourceCandidateId);
}

// Duplicate collapse is an import-candidate cleanup only. Records the user
// typed by hand are never removed here, even when two rows look identical:
// silently dropping a manual entry loses real user work. Import-candidate rows
// that repeat a fingerprint the list has already seen (manual or imported) are
// collapsed.
function dedupeImportCandidatesByFingerprint<
  TRecord extends { sourceCandidateId?: string | null | undefined },
>(records: readonly TRecord[]): TRecord[] {
  const seen = new Set<string>();

  return records.filter((record) => {
    const fingerprint = buildComparableValueFingerprint(record);

    if (!fingerprint) {
      return true;
    }

    const isDuplicateImportCandidate =
      isImportCandidateEntry(record) && seen.has(fingerprint);

    seen.add(fingerprint);

    return !isDuplicateImportCandidate;
  });
}

export function buildTimelineRecords(values: ProfileEditorValues) {
  const dedupedExperienceEntries = dedupeImportCandidatesByFingerprint(
    values.records.experiences.filter((entry) =>
      shouldPersistReviewCandidateEntry({
        sourceCandidateId: entry.sourceCandidateId,
        sourceCandidateFingerprint: entry.sourceCandidateFingerprint,
        currentFingerprint: buildExperienceFormFingerprint(entry),
      }),
    ),
  );
  const persistedExperiences = dedupedExperienceEntries.map((entry) => ({
    id: entry.id,
    companyName: entry.companyName.trim() || null,
    companyUrl: entry.companyUrl.trim() || null,
    title: entry.title.trim() || null,
    employmentType: entry.employmentType.trim() || null,
    location: entry.location.trim() || null,
    workMode: entry.workMode,
    startDate: entry.startDate.trim() || null,
    endDate: entry.isCurrent ? null : entry.endDate.trim() || null,
    isCurrent: entry.isCurrent,
    isDraft: !entry.companyName.trim() || !entry.title.trim(),
    summary: entry.summary.trim() || null,
    achievements: parseListInput(entry.achievements),
    skills: parseListInput(entry.skills),
    domainTags: parseListInput(entry.domainTags),
    peopleManagementScope: entry.peopleManagementScope.trim() || null,
    ownershipScope: entry.ownershipScope.trim() || null,
  }));
  const dedupedEducationEntries = dedupeImportCandidatesByFingerprint(
    values.records.education.filter((entry) =>
      shouldPersistReviewCandidateEntry({
        sourceCandidateId: entry.sourceCandidateId,
        sourceCandidateFingerprint: entry.sourceCandidateFingerprint,
        currentFingerprint: buildEducationFormFingerprint(entry),
      }),
    ),
  );
  const persistedEducation = dedupedEducationEntries.map((entry) => ({
    id: entry.id,
    schoolName: entry.schoolName.trim() || null,
    degree: entry.degree.trim() || null,
    fieldOfStudy: entry.fieldOfStudy.trim() || null,
    location: entry.location.trim() || null,
    startDate: entry.startDate.trim() || null,
    endDate: entry.endDate.trim() || null,
    isDraft: !entry.schoolName.trim(),
    summary: entry.summary.trim() || null,
  }));

  return { experiences: persistedExperiences, education: persistedEducation };
}

export function buildSupportingRecords(values: ProfileEditorValues) {
  return {
    certifications: values.records.certifications.map((entry) => ({
      id: entry.id,
      name: entry.name.trim() || null,
      issuer: entry.issuer.trim() || null,
      issueDate: entry.issueDate.trim() || null,
      expiryDate: entry.expiryDate.trim() || null,
      credentialUrl: entry.credentialUrl.trim() || null,
      isDraft: !entry.name.trim(),
    })),
    links: values.links.map((entry) => ({
      id: entry.id,
      label: entry.label.trim() || null,
      url: normalizePublicLinkUrl(entry.url) || null,
      kind: entry.kind ? entry.kind : null,
      isDraft: !entry.label.trim() || !entry.url.trim(),
    })),
    projects: values.projects
      .filter((entry) => entry.name.trim())
      .map((entry) => ({
        id: entry.id,
        name: entry.name.trim(),
        projectType: entry.projectType.trim() || null,
        summary: entry.summary.trim() || null,
        role: entry.role.trim() || null,
        skills: parseListInput(entry.skills),
        outcome: entry.outcome.trim() || null,
        projectUrl: entry.projectUrl.trim() || null,
        repositoryUrl: entry.repositoryUrl.trim() || null,
        caseStudyUrl: entry.caseStudyUrl.trim() || null,
      })),
    spokenLanguages: values.languages
      .filter((entry) => entry.language.trim())
      .map((entry) => ({
        id: entry.id,
        language: entry.language.trim(),
        proficiency: entry.proficiency.trim() || null,
        interviewPreference: entry.interviewPreference,
        notes: entry.notes.trim() || null,
      })),
  };
}
