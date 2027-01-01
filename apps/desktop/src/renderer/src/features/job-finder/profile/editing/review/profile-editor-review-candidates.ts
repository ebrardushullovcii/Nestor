import type {
  CandidateProfile,
  ResumeImportFieldCandidateSummary,
} from "@nestor/contracts";
import type { ExperienceFormEntry } from "../../../shared/job-finder-types";
import type { ProfileEditorValues } from "../fields/profile-editor-types";
import {
  mergeExperienceReviewCandidates,
  mergeEducationReviewCandidates,
} from "./profile-review-timeline-candidates";
import { applyScalarReviewCandidate } from "./profile-review-scalar-candidates";

/**
 * How the editor treats a form row. `saved` is a record of the saved profile
 * (or one the person added). `suggestion` is an imported record drafted in
 * the form but untouched: it is not in the profile, it is never saved by an
 * unrelated edit, and it stays out of the list until the person asks to edit
 * it. `edited_suggestion` is one the person changed; it saves with the next
 * save, like any other edit.
 */
export type ProfileFormRecordOrigin =
  | "saved"
  | "suggestion"
  | "edited_suggestion";

export function getProfileFormRecordOrigin(
  entry: Pick<
    ExperienceFormEntry,
    "sourceCandidateId" | "sourceCandidateFingerprint"
  >,
  currentFingerprint: string,
): ProfileFormRecordOrigin {
  if (!entry.sourceCandidateId) {
    return "saved";
  }
  return entry.sourceCandidateFingerprint &&
    entry.sourceCandidateFingerprint === currentFingerprint
    ? "suggestion"
    : "edited_suggestion";
}

export function applyReviewCandidates(
  values: ProfileEditorValues,
  profile: CandidateProfile,
  candidates: readonly ResumeImportFieldCandidateSummary[],
): ProfileEditorValues {
  const nextValues = structuredClone(values);

  for (const candidate of candidates) {
    if (
      candidate.target.recordId !== null ||
      candidate.target.section === "experience" ||
      candidate.target.section === "education"
    ) {
      continue;
    }

    applyScalarReviewCandidate(nextValues, profile, candidate);
  }

  nextValues.records.experiences = mergeExperienceReviewCandidates(
    nextValues.records.experiences,
    candidates,
  );
  nextValues.records.education = mergeEducationReviewCandidates(
    nextValues.records.education,
    candidates,
  );

  return nextValues;
}

export {
  buildComparableValueFingerprint,
  buildExperienceFormFingerprint,
  buildEducationFormFingerprint,
} from "./profile-review-value-fingerprint";
