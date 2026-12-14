import type {
  EditableSourceInstructionArtifact,
  ResumeApplicationMode,
  ResumeApproach,
  SourceInstructionArtifact,
} from "@nestor/contracts";
import type { ReactNode } from "react";
import type { UseFieldArrayReturn, UseFormReturn } from "react-hook-form";
import { ProfileBackgroundTab } from "./profile-background-tab";
import { ProfileCoreTab } from "./profile-core-tab";
import { ProfileExperienceTab } from "./profile-experience-tab";
import { ProfileFilesTab } from "./profile-files-tab";
import { ProfileAnswersTab } from "@renderer/features/needs-you/profile-answers-tab";
import { ProfileJobSourcesTab } from "./profile-job-sources-tab";
import { ProfilePreferencesTab } from "./profile-preferences-tab";
import type {
  ProfileEditorValues,
  SearchPreferencesEditorValues,
} from "../../lib/profile-editor";
import { parseListInput } from "../../lib/job-finder-utils";
import type {
  ProfileBackgroundArrays,
  ProfileFieldArrayKeyName,
} from "./profile-field-array-types";
import type { ProfileSection } from "../../lib/profile-screen-progress";

interface ProfileActiveSectionContentProps {
  activeSection: ProfileSection;
  /** Profile › Files preselects this kind (`?kind=` from a file card). */
  requestedFileKind?: string | null;
  /** The Job sources filter a link asked for (`show=` in the route). */
  requestedSourceFilter?: string | null;
  backgroundArrays: ProfileBackgroundArrays;
  experienceArray: UseFieldArrayReturn<
    ProfileEditorValues,
    "records.experiences",
    ProfileFieldArrayKeyName
  >;
  experienceOptions?: readonly { value: string; label: string }[];
  /**
   * A record a review item asked to edit. An unsaved imported suggestion is
   * shown only once it is asked for, so this both shows and opens it.
   */
  focusRecord?: {
    section: "experience" | "background";
    recordId: string;
    signal: string;
  } | null;
  projectOptions?: readonly { value: string; label: string }[];
  isProfileMutationPending: boolean;
  isSourceDebugPending: (targetId: string) => boolean;
  isSourceInstructionPending: (targetId: string) => boolean;
  onSaveNow?: () => void;
  onRunSourceDebug: (
    targetId: string,
    options?: { readabilityTimeoutMs?: number },
  ) => void;
  onSaveSourceInstructionArtifact: (
    targetId: string,
    artifact: EditableSourceInstructionArtifact,
  ) => void;
  preferencesForm: UseFormReturn<SearchPreferencesEditorValues>;
  profileForm: UseFormReturn<ProfileEditorValues>;
  onResumeApproachChange?: (
    approach: ResumeApproach,
  ) => Promise<boolean | void> | void;
  resumeApplicationMode?: ResumeApplicationMode | null | undefined;
  sourceInstructionArtifacts: readonly SourceInstructionArtifact[];
}

export function ProfileActiveSectionContent({
  activeSection,
  backgroundArrays,
  experienceArray,
  experienceOptions,
  focusRecord = null,
  projectOptions,
  isProfileMutationPending,
  isSourceDebugPending,
  isSourceInstructionPending,
  onRunSourceDebug,
  onSaveSourceInstructionArtifact,
  onResumeApproachChange,
  preferencesForm,
  profileForm,
  requestedFileKind = null,
  resumeApplicationMode,
  requestedSourceFilter = null,
  sourceInstructionArtifacts,
}: ProfileActiveSectionContentProps) {
  const content: Record<ProfileSection, ReactNode> = {
    basics: <ProfileCoreTab profileForm={profileForm} />,
    experience: (
      <ProfileExperienceTab
        experienceArray={experienceArray}
        focusRecordId={
          focusRecord?.section === "experience" ? focusRecord.recordId : null
        }
        focusRecordOpenSignal={
          focusRecord?.section === "experience" ? focusRecord.signal : null
        }
        profileForm={profileForm}
      />
    ),
    background: (
      <ProfileBackgroundTab
        backgroundArrays={backgroundArrays}
        {...(experienceOptions ? { experienceOptions } : {})}
        focusEducationRecordId={
          focusRecord?.section === "background" ? focusRecord.recordId : null
        }
        focusEducationOpenSignal={
          focusRecord?.section === "background" ? focusRecord.signal : null
        }
        {...(projectOptions ? { projectOptions } : {})}
        profileForm={profileForm}
      />
    ),
    preferences: (
      <ProfilePreferencesTab
        busy={isProfileMutationPending}
        limitedPermissionArray={backgroundArrays.limitedPermissionArray}
        preferencesForm={preferencesForm}
        profileForm={profileForm}
        {...(onResumeApproachChange
          ? { onResumeApproachChange, resumeApplicationMode }
          : {})}
      />
    ),
    files: <ProfileFilesTab requestedKind={requestedFileKind ?? null} />,
    answers: <ProfileAnswersTab />,
    sources: (
      <ProfileJobSourcesTab
        accountEmail={
          profileForm.getValues("applicationIdentity.preferredEmail")?.trim() ||
          profileForm.getValues("identity.email")?.trim() || null
        }
        assistantStarterContext={{
          targetRoles: parseListInput(
            preferencesForm.getValues("targetRoles") ?? "",
          ),
          locations: parseListInput(
            preferencesForm.getValues("locations") ?? "",
          ),
          workModes: preferencesForm.getValues("workModes") ?? [],
          currentLocation:
            profileForm.getValues("identity.currentLocation")?.trim() ||
            [
              profileForm.getValues("identity.currentCity"),
              profileForm.getValues("identity.currentRegion"),
              profileForm.getValues("identity.currentCountry"),
            ]
              .map((part) => (part ?? "").trim())
              .filter(Boolean)
              .join(", ") ||
            null,
          headline: profileForm.getValues("identity.headline")?.trim() || null,
        }}
        requestedFilter={requestedSourceFilter}
        isSourceDebugPending={isSourceDebugPending}
        isSourceInstructionPending={isSourceInstructionPending}
        onRunSourceDebug={onRunSourceDebug}
        onSaveSourceInstructionArtifact={onSaveSourceInstructionArtifact}
        sourceInstructionArtifacts={sourceInstructionArtifacts}
      />
    ),
  };

  return content[activeSection];
}
