import {
  normalizeProfileSetupStep,
  type CandidateProfile,
  type ProfileSetupStep,
  type ResumeImportFieldCandidateSummary,
  type ResumeImportRun,
  type ResumeImportProgressEvent,
} from "@nestor/contracts";
import type { UseFieldArrayReturn, UseFormReturn } from "react-hook-form";

import {
  type ProfileEditorValues,
  type SearchPreferencesEditorValues,
} from "../../profile/editing/profile-editor";
import type {
  ProfileBackgroundArrays,
  ProfileFieldArrayKeyName,
} from "../../profile/basics/profile-field-array-types";
import { ProfileBackgroundTab } from "../../profile/background/profile-background-tab";
import { ProfileExperienceTab } from "../../profile/background/profile-experience-tab";
import { getNextProfileSetupStep } from "../../profile/setup/profile-setup-steps";

import { ProfileSetupImportStep } from "../import-review/profile-setup-import-step";
import { ProfileSetupTargetingStep } from "./profile-setup-targeting-step";
import { ProfileSetupExtrasStep } from "./profile-setup-step-sections-extra";
import {
  getReviewItemFormRecordId,
  type ProfileSetupReviewItemDisplay,
} from "../../profile/setup/profile-setup-screen-helpers";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@renderer/components/ui/card";
import {
  ProfileBasicsFields,
  ProfileMorePersonalDetailsSection,
} from "../../profile/basics/profile-basics-fields";

export function ProfileSetupStepEditor(props: {
  backgroundArrays: ProfileBackgroundArrays;
  draftProfile: CandidateProfile;
  experienceArray: UseFieldArrayReturn<
    ProfileEditorValues,
    "records.experiences",
    ProfileFieldArrayKeyName
  >;
  focusedReviewItemId?: string | null;
  focusedReviewRequestKey?: number;
  importDisabledReason?: string | null;
  importError?: string | null;
  onDismissImportError?: () => void;
  /** Set when the last import was cut off by the app closing. */
  interruptedImportMessage?: string | null;
  interruptedImportFileName?: string | null;
  onRetryInterruptedImport?: () => void;
  isImportResumePending: boolean;
  isProfileSetupPending: boolean;
  latestResumeImportReviewCandidates: readonly ResumeImportFieldCandidateSummary[];
  latestResumeImportRun: ResumeImportRun | null;
  resumeImportProgress: ResumeImportProgressEvent | null;
  onImportResume: () => void;
  onContinueToProfile: () => void;
  onSaveAndGoToStep: (step: ProfileSetupStep) => void;
  profile: CandidateProfile;
  profileForm: UseFormReturn<ProfileEditorValues>;
  profileSetupReviewItems: readonly ProfileSetupReviewItemDisplay[];
  currentStep: ProfileSetupStep;
  preferencesForm: UseFormReturn<SearchPreferencesEditorValues>;
  registerPendingSourceFlush?: (flush: (() => Promise<void>) | null) => void;
}) {
  // Legacy workspaces can still carry a retired step id; the visible step is
  // always one of the five guided-setup steps.
  const currentStep = normalizeProfileSetupStep(props.currentStep);
  const nextStep = getNextProfileSetupStep(currentStep);
  switch (currentStep) {
    case "import":
      return (
        <ProfileSetupImportStep
          importDisabledReason={props.importDisabledReason ?? null}
          importError={props.importError ?? null}
          {...(props.onDismissImportError
            ? { onDismissImportError: props.onDismissImportError }
            : {})}
          interruptedImportMessage={props.interruptedImportMessage ?? null}
          interruptedImportFileName={props.interruptedImportFileName ?? null}
          {...(props.onRetryInterruptedImport
            ? { onRetryInterruptedImport: props.onRetryInterruptedImport }
            : {})}
          isImportResumePending={props.isImportResumePending}
          latestResumeImportReviewCandidates={
            props.latestResumeImportReviewCandidates
          }
          latestResumeImportRun={props.latestResumeImportRun}
          resumeImportProgress={props.resumeImportProgress}
          onContinueToProfile={props.onContinueToProfile}
          onEnterDetails={() => props.onSaveAndGoToStep("essentials")}
          onImportResume={props.onImportResume}
          profile={props.profile}
        />
      );
    case "essentials":
      return <ProfileSetupEssentialsStep profileForm={props.profileForm} />;
    case "background":
      return <SetupWorkHistoryStep editor={props} nextStep={nextStep} />;
    case "targeting":
      return (
        <ProfileSetupTargetingStep
          preferencesForm={props.preferencesForm}
          profileForm={props.profileForm}
          {...(props.registerPendingSourceFlush
            ? { registerPendingSourceFlush: props.registerPendingSourceFlush }
            : {})}
          suggestedWorkCountry={
            props.draftProfile.currentCountry?.trim() ||
            props.profile.currentCountry?.trim() ||
            null
          }
        />
      );
    case "extras":
      return (
        <ProfileSetupExtrasStep
          isProfileSetupPending={props.isProfileSetupPending}
          backgroundArrays={props.backgroundArrays}
          profileForm={props.profileForm}
        />
      );
  }
}

function SetupWorkHistoryStep({
  editor: props,
  nextStep,
}: {
  editor: Pick<
    Parameters<typeof ProfileSetupStepEditor>[0],
    | "profileSetupReviewItems"
    | "focusedReviewItemId"
    | "focusedReviewRequestKey"
    | "isProfileSetupPending"
    | "experienceArray"
    | "profileForm"
    | "onSaveAndGoToStep"
    | "backgroundArrays"
  >;
  nextStep: ProfileSetupStep | null;
}) {
  const focusedReviewItem = props.profileSetupReviewItems.find(
    (item) => item.id === props.focusedReviewItemId,
  );
  // An unsaved suggestion is drafted under its own row id; focusing it is
  // what shows that row for editing before it is added.
  const focusFormRecordId = focusedReviewItem
    ? getReviewItemFormRecordId(focusedReviewItem)
    : null;
  const focusExperienceRecordId =
    focusedReviewItem?.target.domain === "experience"
      ? focusFormRecordId
      : null;
  const focusEducationRecordId =
    focusedReviewItem?.target.domain === "education" ? focusFormRecordId : null;
  const focusRecordOpenSignal = (recordId: string | null) =>
    recordId && props.focusedReviewRequestKey
      ? `${recordId}:${props.focusedReviewRequestKey}`
      : null;
  const focusExperienceOpenSignal = focusRecordOpenSignal(
    focusExperienceRecordId,
  );
  return (
    <div className="grid gap-6">
      <ProfileExperienceTab
        isProfileSetupPending={props.isProfileSetupPending}
        experienceArray={props.experienceArray}
        focusRecordId={focusExperienceRecordId}
        focusRecordOpenSignal={focusExperienceOpenSignal}
        profileForm={props.profileForm}
        // Skipping only navigates after saving the draft; readiness and
        // review items keep reporting the missing work history honestly.
        onContinueWithoutWorkHistory={
          nextStep ? () => props.onSaveAndGoToStep(nextStep) : undefined
        }
      />
      <ProfileBackgroundTab
        isProfileSetupPending={props.isProfileSetupPending}
        backgroundArrays={props.backgroundArrays}
        focusEducationRecordId={focusEducationRecordId}
        focusEducationOpenSignal={focusRecordOpenSignal(focusEducationRecordId)}
        profileForm={props.profileForm}
      />
    </div>
  );
}

function ProfileSetupEssentialsStep(props: {
  profileForm: UseFormReturn<ProfileEditorValues>;
}) {
  return (
    <Card>
      <CardHeader className="gap-2">
        <CardTitle>Basics</CardTitle>
        <CardDescription>
          Name, contact details, links, summary, and your city, region and
          country go on every resume and application. Street, postal code, date
          of birth and citizenship are optional and only fill application forms
          that ask for them; they never appear on a resume. These are the same
          fields you will find later under Profile › Basics.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4 pt-0">
        {/* One shared field list with Profile › Basics: same fields, same
            order, same labels. */}
        <ProfileBasicsFields
          idPrefix="profile-setup-field-identity"
          profileForm={props.profileForm}
        />

        <ProfileMorePersonalDetailsSection
          idPrefix="profile-setup-field-identity"
          profileForm={props.profileForm}
        />
      </CardContent>
    </Card>
  );
}
