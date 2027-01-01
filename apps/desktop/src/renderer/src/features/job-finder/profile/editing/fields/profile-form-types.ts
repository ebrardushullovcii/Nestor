import type { UseFormReturn } from "react-hook-form";
import type {
  CandidateProfile,
  JobSearchPreferences,
  ResumeImportFieldCandidateSummary,
} from "@nestor/contracts";
import type {
  ProfileEditorValues,
  SearchPreferencesEditorValues,
} from "../profile-editor";

export type ProfileScreenFormInput = {
  latestResumeImportReviewCandidates: readonly ResumeImportFieldCandidateSummary[];
  onDraftEdited?: () => void;
  profile: CandidateProfile;
  searchPreferences: JobSearchPreferences;
};

export type ProfileForm = UseFormReturn<ProfileEditorValues>;

export type PreferencesForm = UseFormReturn<SearchPreferencesEditorValues>;
