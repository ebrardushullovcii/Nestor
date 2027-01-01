import { Button } from "@renderer/components/ui/button";
import { ProfileReadyBanner } from "./workspace/profile-ready-banner";
import type { useProfileAutosave } from "./editing/drafts/use-profile-autosave";
import { useProfileSetupStatusItem } from "./setup/profile-setup-reminder";
import { PageHeaderStack } from "../shared/layout/page-header";
import type { PageStatusItem } from "../shared/layout/page-header";
import { AskAssistantButton } from "../shared/tools/ask-assistant-button";
import type { ProfileSetupReviewItem } from "./setup/profile-setup-screen-helpers";
import type {
  ProfileScreenProps,
  ProfileScreenForms,
} from "./profile-screen-props";
import type { ProfileEditorAssistant } from "./editing/review/use-profile-editor-assistant";

export function useProfileStatusItems(
  {
    profileSetupState,
    pendingActions,
    onResumeProfileSetup,
  }: Pick<
    ProfileScreenProps,
    "profileSetupState" | "pendingActions" | "onResumeProfileSetup"
  >,
  readiness: ProfileScreenForms["readiness"],
  pendingSetupItems: ProfileSetupReviewItem[],
  resumeAnalysisPending: boolean,
) {
  // Unfinished setup and a running resume update are conditions shown on
  // the header status line, not cards above the tabs (ADR 0044).
  const setupStatusItem = useProfileSetupStatusItem({
    currentStep: profileSetupState.currentStep,
    enabled: profileSetupState.status !== "completed",
    isResumePending: pendingActions.profileSetup,
    onResume: onResumeProfileSetup,
    readiness,
    reviewItems: pendingSetupItems,
  });
  const profileStatusItems: PageStatusItem[] = [
    ...(setupStatusItem ? [setupStatusItem] : []),
    ...(resumeAnalysisPending
      ? [
          {
            id: "resume-update",
            tone: "info" as const,
            text: "Updating your resume. You can keep editing. Your newer changes are kept.",
          },
        ]
      : []),
  ];

  return profileStatusItems;
}

export function buildProfileSaveStatus(
  props: Pick<
    ProfileScreenProps,
    "pendingActions" | "actionState" | "importError"
  >,
  forms: ProfileScreenForms,
  typing: boolean,
  resumePanelHidden: boolean,
) {
  const { pendingActions } = props;
  const {
    validationMessage,
    draftProfileResult,
    draftSearchPreferencesResult,
    draftDiffers,
  } = forms;
  return (
    validationMessage ??
    draftProfileResult.validationMessage ??
    draftSearchPreferencesResult.validationMessage ??
    (pendingActions.profileMutation || draftDiffers
      ? "Saving…"
      : typing
        ? "Not saved yet. Press Enter or leave the field to add it."
        : ((props.actionState.message &&
          (resumePanelHidden || props.actionState.message !== props.importError)
            ? props.actionState.message
            : null) ?? "Changes save automatically."))
  );
}

export function ProfileScreenHeader({
  props,
  statusItems: profileStatusItems,
  assistant,
  saveStatus,
  autosave,
}: {
  props: Pick<ProfileScreenProps, "profileSetupState" | "profile">;
  statusItems: PageStatusItem[];
  assistant: ProfileEditorAssistant;
  saveStatus: string;
  autosave: Pick<ReturnType<typeof useProfileAutosave>, "error" | "retry">;
}) {
  const { profileSetupState, profile } = props;
  const { starterQuestion, copilotSection } = assistant;
  return (
    <>
      <PageHeaderStack
        title="Profile"
        descriptionHidden
        divider={false}
        description="Everything Job Finder knows about you. Edit any field or ask the assistant."
        statusItems={profileStatusItems}
        actions={
          <>
            {/* The save status, in the title row ("Saving…", "Profile
                      saved.", an error with Try again): it changes words,
                      never height, so nothing below it moves. */}
            <div
              className="flex min-w-0 max-w-[28rem] items-center gap-2 text-sm text-foreground-muted"
              data-profile-save-status
              role="status"
            >
              {autosave.error ? (
                <>
                  <span className="min-w-0 truncate" title={autosave.error}>
                    {autosave.error}
                  </span>
                  <Button
                    onClick={autosave.retry}
                    size="toolbar"
                    variant="ghost"
                  >
                    Try again
                  </Button>
                </>
              ) : (
                <span className="min-w-0 truncate">{saveStatus}</span>
              )}
            </div>
            <AskAssistantButton
              prompt={starterQuestion ?? undefined}
              mention={{
                kind: "profile_section",
                id: copilotSection,
                label: `Profile: ${copilotSection}`,
              }}
            />
          </>
        }
      />
      {profileSetupState.status === "completed" ? (
        <ProfileReadyBanner
          completedAt={profileSetupState.completedAt}
          completionIdentity={`${profile.id}:${profileSetupState.completedAt ?? "completed"}`}
        />
      ) : null}
    </>
  );
}
