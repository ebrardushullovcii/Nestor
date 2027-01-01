import type { UseFieldArrayReturn, UseFormReturn } from "react-hook-form";
import type { ProfileEditorValues } from "../../editing/profile-editor";
import type { ProfileFieldArrayKeyName } from "../../basics/profile-field-array-types";
import type { getProfileFormRecordOrigin } from "../../editing/review/profile-editor-review-candidates";

export interface ProfileExperienceTabProps {
  isProfileSetupPending?: boolean;
  experienceArray: UseFieldArrayReturn<
    ProfileEditorValues,
    "records.experiences",
    ProfileFieldArrayKeyName
  >;
  focusRecordOpenSignal?: string | null;
  focusRecordId?: string | null;
  profileForm: UseFormReturn<ProfileEditorValues>;
  // Guided setup offers an honest continue path from an empty history; the
  // full Profile editor omits it and keeps the section-local actions only.
  // Explicitly accepts undefined so callers may pass a conditional value
  // under exactOptionalPropertyTypes.
  onContinueWithoutWorkHistory?: (() => void) | undefined;
}

export type ProfileExperienceForm = ProfileExperienceTabProps["profileForm"];

export type ExperienceEditorRow =
  ProfileExperienceTabProps["experienceArray"]["fields"][number];

export type ExperienceRecordRow = {
  entry: ExperienceEditorRow;
  index: number;
  origin: ReturnType<typeof getProfileFormRecordOrigin>;
};
