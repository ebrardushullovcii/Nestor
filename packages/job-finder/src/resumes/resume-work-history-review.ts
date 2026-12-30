import type {
  CandidateProfile,
  ResumeDraft,
  ResumeValidationIssue,
} from "@nestor/contracts";

export function appendWorkHistoryIssues(
  input: { draft: ResumeDraft; profile?: CandidateProfile },
  issues: ResumeValidationIssue[],
) {
  if (input.profile) {
    const allExperienceEntries = input.draft.sections
      .filter((section) => section.kind === "experience")
      .flatMap((section) =>
        section.entries
          .filter(
            (entry) =>
              entry.entryType === "experience" && entry.profileRecordId,
          )
          .map((entry) => ({
            profileRecordId: entry.profileRecordId as string,
            visible: section.included && entry.included,
          })),
      );
    const visibleExperienceIds = new Set(
      allExperienceEntries
        .filter((entry) => entry.visible)
        .map((entry) => entry.profileRecordId),
    );

    for (const experience of input.profile.experiences.filter(
      (record) => !record.isDraft,
    )) {
      const isCanonicalRole = Boolean(
        experience.companyName ||
        experience.title ||
        experience.summary ||
        experience.achievements.length > 0,
      );
      if (!isCanonicalRole || visibleExperienceIds.has(experience.id)) {
        continue;
      }

      const isRepresented = allExperienceEntries.some(
        (entry) => entry.profileRecordId === experience.id,
      );
      issues.push({
        id: `issue_work_history_${experience.id}`,
        severity: "warning",
        category: "work_history_review",
        sectionId: null,
        entryId: null,
        bulletId: null,
        message: isRepresented
          ? "A canonical work-history role is hidden from the visible resume."
          : "A canonical work-history role is missing from the resume draft.",
      });
    }
  }
}
