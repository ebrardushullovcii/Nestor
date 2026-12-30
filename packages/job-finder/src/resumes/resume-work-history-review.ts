import type {
  CandidateProfile,
  ResumeDraft,
  WorkHistoryReviewSuggestion,
  WorkHistoryReviewAcknowledgment,
  ResumeValidationIssue,
} from "@nestor/contracts";
import type { TailoredResumeDraft } from "@nestor/ai-providers";
import { projectWorkHistoryReviewSuggestionIdentities } from "./resume-work-history-review-identity";
import { fnv1a32 } from "@nestor/core";

export function buildWorkHistoryReviewSuggestions(input: {
  draft: ResumeDraft;
  tailoredDraft: TailoredResumeDraft;
}): WorkHistoryReviewSuggestion[] {
  const experienceSection =
    input.draft.sections.find((section) => section.kind === "experience") ??
    null;
  const entriesByRecordId = new Map(
    (experienceSection?.entries ?? [])
      .filter((entry) => entry.profileRecordId)
      .map((entry) => [entry.profileRecordId as string, entry]),
  );

  return projectWorkHistoryReviewSuggestionIdentities(
    input.tailoredDraft.coverageMetadata,
  ).map((identity) => {
    const isHiddenRecommendation = identity.action === "consider_showing";
    const entry = entriesByRecordId.get(identity.profileRecordId) ?? null;

    return {
      id: identity.id,
      profileRecordId: identity.profileRecordId,
      sectionId: experienceSection?.id ?? null,
      entryId: isHiddenRecommendation ? null : (entry?.id ?? null),
      kind: identity.kind,
      action: identity.action,
      severity: "info",
      message: identity.message,
      messageContentHash: identity.messageContentHash,
    } satisfies WorkHistoryReviewSuggestion;
  });
}

/**
 * Exact-match lookup of the stored acknowledgment that satisfies a projected
 * work-history review suggestion. Every identity field must match the current
 * projection, including the FNV-1a hash of the exact canonical message, so a
 * stale or cross-draft acknowledgment never satisfies a review gate.
 */
export function matchWorkHistoryReviewAcknowledgment(input: {
  draftId: string;
  suggestion: Pick<
    WorkHistoryReviewSuggestion,
    "profileRecordId" | "kind" | "action" | "message"
  >;
  acknowledgments: readonly WorkHistoryReviewAcknowledgment[];
}): WorkHistoryReviewAcknowledgment | null {
  return (
    input.acknowledgments.find(
      (acknowledgment) =>
        acknowledgment.draftId === input.draftId &&
        acknowledgment.profileRecordId === input.suggestion.profileRecordId &&
        acknowledgment.kind === input.suggestion.kind &&
        acknowledgment.action === input.suggestion.action &&
        acknowledgment.messageContentHash === fnv1a32(input.suggestion.message),
    ) ?? null
  );
}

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
