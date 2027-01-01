import {
  type DerivedReviewDraft,
  summarizeValue,
  shouldIncludeCandidateInSetupReview,
  toReviewDraft,
} from "./profile-setup-review-mapping";
import type {
  ResumeImportFieldCandidate,
  CandidateProfile,
  JobSearchPreferences,
  ResumeDocumentBundle,
} from "@nestor/contracts";
import {
  getCurrentTargetValue,
  hasCurrentTargetValue,
  normalizeComparableSummary,
} from "./profile-setup-review-target-values";
import { isObject } from "../../resume-import/workflow/resume-import-common";
import { recordDetailsAlreadySaved } from "../../resume-import/resume-import-reconciliation";
import { normalizeText } from "../../shared/job-finder-text-and-ids";
import { anchorImportedRecordsToSavedRecords } from "../../resume-import/saved-profile/resume-import-saved-record-anchor";

function isReviewDraftAlreadySatisfied(input: {
  draft: DerivedReviewDraft;
  /** The reading itself, not its display summary. */
  proposed: ResumeImportFieldCandidate["value"];
  profile: CandidateProfile;
  searchPreferences: JobSearchPreferences;
}): boolean {
  // A record reading is compared with the saved record field by field, as
  // the import's merge does. Display summaries drop punctuation and item
  // boundaries, so one complete accomplishment and the same sentences saved
  // as three items summarize alike and the card for the saved role vanished.
  if (input.draft.target.key === "record") {
    const saved = input.draft.target.recordId
      ? getCurrentTargetValue(
          input.profile,
          input.searchPreferences,
          input.draft.target,
        )
      : null;
    return (
      isObject(saved) &&
      !Array.isArray(saved) &&
      recordDetailsAlreadySaved(saved, input.proposed)
    );
  }

  if (
    !hasCurrentTargetValue(
      input.profile,
      input.searchPreferences,
      input.draft.target,
    )
  ) {
    return false;
  }

  const currentSummary = normalizeComparableSummary(
    summarizeValue(
      getCurrentTargetValue(
        input.profile,
        input.searchPreferences,
        input.draft.target,
      ),
    ),
  );
  const proposedSummary = normalizeComparableSummary(
    input.draft.proposedValue ?? null,
  );
  return Boolean(
    currentSummary && proposedSummary && currentSummary === proposedSummary,
  );
}

function educationRecordFieldForScalarKey(key: string): string | null {
  const normalizedKey = normalizeText(key).replace(/\s+/g, "");

  switch (normalizedKey) {
    case "institution":
    case "school":
    case "schoolname":
      return "schoolName";
    case "degree":
      return "degree";
    case "field":
    case "fieldofstudy":
      return "fieldOfStudy";
    case "location":
      return "location";
    case "start":
    case "startdate":
      return "startDate";
    case "end":
    case "enddate":
    case "graduationdate":
      return "endDate";
    case "summary":
      return "summary";
    default:
      return null;
  }
}

function isEducationScalarCoveredByRecord(
  candidate: ResumeImportFieldCandidate,
  allCandidates: readonly ResumeImportFieldCandidate[],
): boolean {
  if (
    candidate.target.section !== "education" ||
    candidate.target.key === "record"
  ) {
    return false;
  }

  const recordField = educationRecordFieldForScalarKey(candidate.target.key);
  if (!recordField) {
    return false;
  }

  return allCandidates.some((recordCandidate) => {
    if (
      recordCandidate.runId !== candidate.runId ||
      recordCandidate.target.section !== "education" ||
      recordCandidate.target.key !== "record" ||
      !recordCandidate.value ||
      typeof recordCandidate.value !== "object" ||
      Array.isArray(recordCandidate.value)
    ) {
      return false;
    }

    if (
      candidate.target.recordId &&
      recordCandidate.target.recordId &&
      candidate.target.recordId !== recordCandidate.target.recordId
    ) {
      return false;
    }

    const recordValue = recordCandidate.value[recordField];
    return summarizeValue(recordValue) !== null;
  });
}

export function buildImportReviewDrafts(input: {
  profile: CandidateProfile;
  searchPreferences: JobSearchPreferences;
  documentBundle: ResumeDocumentBundle | null;
  candidates: readonly ResumeImportFieldCandidate[];
}): DerivedReviewDraft[] {
  // Suggestions stored before an import learned to keep saved ids still
  // name a fresh id for a saved record; they point at the saved one here so
  // one record never has two open cards.
  const candidates = anchorImportedRecordsToSavedRecords(
    input.profile,
    input.candidates,
  );
  return candidates
    .filter(
      (candidate) =>
        candidate.target.section !== "answer_bank" &&
        (candidate.resolution === "needs_review" ||
          candidate.resolution === "abstained") &&
        shouldIncludeCandidateInSetupReview(candidate) &&
        !isEducationScalarCoveredByRecord(candidate, candidates),
    )
    .flatMap((candidate) => {
      const draft = toReviewDraft(candidate, input.documentBundle);
      return draft &&
        !isReviewDraftAlreadySatisfied({
          draft,
          proposed: candidate.value,
          profile: input.profile,
          searchPreferences: input.searchPreferences,
        })
        ? [draft]
        : [];
    });
}
