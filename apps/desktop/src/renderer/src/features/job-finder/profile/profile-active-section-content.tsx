import type {
  EditableSourceInstructionArtifact,
  SourceInstructionArtifact,
} from "@nestor/contracts";
import type { ReactNode } from "react";
import type { UseFieldArrayReturn, UseFormReturn } from "react-hook-form";
import { ProfileBackgroundTab } from "./background/profile-background-tab";
import { ProfileCoreTab } from "./basics/profile-core-tab";
import { ProfileExperienceTab } from "./background/profile-experience-tab";
import { ProfileFilesTab } from "./files/profile-files-tab";
import { ProfileAnswersTab } from "../needs-you/profile-answers/profile-answers-tab";
import { ProfileJobSourcesTab } from "../job-sites/profile-job-sources-tab";
import type { SiteDebugActions } from "../job-sites/details/profile-discovery-target-row";
import { ProfilePreferencesTab } from "./preferences/profile-preferences-tab";
import type {
  ProfileEditorValues,
  SearchPreferencesEditorValues,
} from "./editing/profile-editor";
import { parseListInput } from "../shared/job-finder-utils";
import type {
  ProfileBackgroundArrays,
  ProfileFieldArrayKeyName,
} from "./basics/profile-field-array-types";
import type { ProfileSection } from "./profile-screen-progress";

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
  onCheckSites?: SiteDebugActions["onCheckSites"];
  isSiteCheckRunning?: boolean | undefined;
  preferencesForm: UseFormReturn<SearchPreferencesEditorValues>;
  profileForm: UseFormReturn<ProfileEditorValues>;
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
  onCheckSites,
  isSiteCheckRunning,
  preferencesForm,
  profileForm,
  requestedFileKind = null,
  requestedSourceFilter = null,
  sourceInstructionArtifacts,
}: ProfileActiveSectionContentProps) {
  const experienceFocus = getSectionRecordFocus(focusRecord, "experience");
  const educationFocus = getSectionRecordFocus(focusRecord, "background");
  const content: Record<ProfileSection, ReactNode> = {
    basics: <ProfileCoreTab profileForm={profileForm} />,
    experience: (
      <ProfileExperienceTab
        experienceArray={experienceArray}
        focusRecordId={experienceFocus?.recordId ?? null}
        focusRecordOpenSignal={experienceFocus?.signal ?? null}
        profileForm={profileForm}
      />
    ),
    background: (
      <ProfileBackgroundTab
        backgroundArrays={backgroundArrays}
        {...(experienceOptions ? { experienceOptions } : {})}
        focusEducationRecordId={educationFocus?.recordId ?? null}
        focusEducationOpenSignal={educationFocus?.signal ?? null}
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
      />
    ),
    files: <ProfileFilesTab requestedKind={requestedFileKind ?? null} />,
    answers: <ProfileAnswersTab />,
    sources: (
      <ProfileJobSourcesTab
        accountEmail={getProfileSourceAccountEmail(profileForm)}
        assistantStarterContext={buildProfileSourceAssistantContext(
          profileForm,
          preferencesForm,
        )}
        requestedFilter={requestedSourceFilter}
        isSourceDebugPending={isSourceDebugPending}
        isSourceInstructionPending={isSourceInstructionPending}
        onRunSourceDebug={onRunSourceDebug}
        onSaveSourceInstructionArtifact={onSaveSourceInstructionArtifact}
        {...(onCheckSites ? { onCheckSites } : {})}
        isSiteCheckRunning={isSiteCheckRunning}
        sourceInstructionArtifacts={sourceInstructionArtifacts}
      />
    ),
  };

  return content[activeSection];
}

function buildProfileSourceAssistantContext(
  profileForm: ProfileActiveSectionContentProps["profileForm"],
  preferencesForm: ProfileActiveSectionContentProps["preferencesForm"],
) {
  return {
    targetRoles: parseListInput(preferencesForm.getValues("targetRoles") ?? ""),
    locations: parseListInput(preferencesForm.getValues("locations") ?? ""),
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
  };
}

function getProfileSourceAccountEmail(
  profileForm: ProfileActiveSectionContentProps["profileForm"],
) {
  return (
    profileForm.getValues("applicationIdentity.preferredEmail")?.trim() ||
    profileForm.getValues("identity.email")?.trim() ||
    null
  );
}
function getSectionRecordFocus(
  focusRecord: ProfileActiveSectionContentProps["focusRecord"],
  section: "experience" | "background",
) {
  return focusRecord?.section === section ? focusRecord : null;
}
