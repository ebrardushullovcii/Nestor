import type {
  CandidateProfile,
  ResumeImportFieldCandidateSummary,
} from "@nestor/contracts";
import {
  buildProfilePayload,
  createProfileEditorValues,
} from "../profile-editor";
import type { ProfileEditorValues } from "../profile-editor";
import {
  mergeDirtyEditorValues,
  profileEditorDirtyFields,
} from "./profile-dirty-editor-merge";

export function buildCanonicalAwareProfilePayload(input: {
  draftValues: ProfileEditorValues;
  dirtyFields: unknown;
  latestResumeImportReviewCandidates: readonly ResumeImportFieldCandidateSummary[];
  profile: CandidateProfile;
}) {
  const dirtyFields = profileEditorDirtyFields(input.dirtyFields);
  // Saving only sources must preserve the profile's exact saved values.
  // Round-tripping untouched editor fields can normalize resume inputs.
  const hasDirtyField = (value: unknown): boolean =>
    value === true ||
    (typeof value === "object" &&
      value !== null &&
      Object.values(value).some(hasDirtyField));
  if (!hasDirtyField(dirtyFields)) return { payload: input.profile };
  const mergeOutcome = mergeDirtyEditorValues(
    createProfileEditorValues(
      input.profile,
      input.latestResumeImportReviewCandidates,
    ),
    input.draftValues,
    dirtyFields,
  );

  return buildProfilePayload(
    input.profile,
    mergeOutcome.status === "merged"
      ? (mergeOutcome.value as ProfileEditorValues)
      : input.draftValues,
  );
}
