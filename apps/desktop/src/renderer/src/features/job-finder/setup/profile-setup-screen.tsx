import { ListReadError } from "../lists/status/list-read-error";

import { useNavigate } from "react-router-dom";

import { LockedScreenLayout } from "../shared/layout/locked-screen-layout";

import { buildCopilotStarterQuestion } from "../profile/editing/review/profile-copilot-prompts";

import { ProfileSetupStepFooter } from "./step-editor/profile-setup-step-footer";

import type { ProfileSetupScreenProps } from "./profile-setup-props";
import { useSetupStepActions } from "./drafts/use-setup-step-actions";
import { useSetupImportStatus } from "./import-review/use-setup-import-status";
import { useSetupReadiness } from "./use-setup-readiness";
import {
  useSetupAssistantContext,
  useSetupMergeToast,
} from "./use-setup-screen-context";
import {
  ProfileSetupHeader,
  SetupBackgroundConflict,
} from "./profile-setup-header";
import { ProfileSetupPath } from "./profile-setup-path";
import {
  SetupFirstRun,
  SetupLastImportNotice,
} from "./import-review/profile-setup-import-header";
import { ProfileSetupEditorPane } from "./step-editor/profile-setup-editor-pane";
import { ProfileSetupCurrentStep } from "./step-editor/profile-setup-current-step";
import { ProfileSetupCurrentReview } from "./import-review/profile-setup-current-review";

export function ProfileSetupScreen(props: ProfileSetupScreenProps) {
  const { profile, profileSetupState, isProfileSetupPending } = props;
  const { currentStep } = profileSetupState;
  const navigate = useNavigate();
  const model = useSetupStepActions(props);
  const resume = useSetupImportStatus(props);
  const { setupMutationPending } = resume;
  const { hasUserDraftChanges, hasUnsavedSetupChanges } = model.draft;
  const {
    afterSavingPendingSite,
    goToStep,
    handleSaveStep,
    handleSaveCurrentStep,
  } = model.actions;
  const {
    backgroundMergeNotice,
    hasBackgroundConflict,
    discardEditsAndReloadCanonical,
  } = model.background;
  const pendingCurrentStepReviewItems =
    model.review.currentStepReviewItems.filter(
      (item) => item.status === "pending",
    );
  const starterQuestion = buildCopilotStarterQuestion(
    pendingCurrentStepReviewItems,
  );
  const hasImportedResume = profile.baseResume.extractionStatus === "ready";
  const isPristineSetup =
    profileSetupState.status === "not_started" && !hasImportedResume;

  useSetupAssistantContext(currentStep, model.forms);
  const readiness = useSetupReadiness(model.draft, currentStep);
  const { sites, sitesLoaded, canFinishSetup, remainingBlockerLabels } =
    readiness;
  useSetupMergeToast(model.background);

  return (
    <LockedScreenLayout
      bottomContent={
        isPristineSetup ? null : (
          <ProfileSetupStepFooter
            canFinishSetup={canFinishSetup}
            currentStep={currentStep}
            hasImportedResume={hasImportedResume}
            hasUnsavedChanges={hasUnsavedSetupChanges}
            hasUserEdits={hasUserDraftChanges}
            isProfileSetupPending={setupMutationPending}
            onSaveAndFinish={() =>
              afterSavingPendingSite(
                () => void handleSaveStep("targeting", { finishSetup: true }),
              )
            }
            onSaveAndGoToStep={(step) =>
              afterSavingPendingSite(() => void handleSaveStep(step))
            }
            onSaveCurrentStep={() =>
              afterSavingPendingSite(handleSaveCurrentStep)
            }
            remainingBlockerLabels={remainingBlockerLabels}
            validationMessage={model.validationMessage}
          />
        )
      }
      lockTopContent={!isPristineSetup}
      scrollResetKey={currentStep}
      topClassName={
        isPristineSetup
          ? "grid min-w-0 gap-4 overflow-visible pb-4"
          : "grid min-w-0 gap-3 overflow-visible pb-3"
      }
      topContent={
        <ProfileSetupHeader
          isPristineSetup={isPristineSetup}
          starterQuestion={starterQuestion}
          navigate={navigate}
        >
          {isPristineSetup ? null : (
            <ProfileSetupPath
              profileSetupState={profileSetupState}
              hasImportedResume={hasImportedResume}
              model={model}
              readiness={readiness}
              resume={resume}
            />
          )}
          {!sitesLoaded && sites.error !== null ? (
            <ListReadError
              error={sites.error}
              inline
              inlineText="Couldn’t read your job sites. Try again to check whether setup can finish."
              onRetry={sites.refresh}
              what="Job sites"
            />
          ) : null}

          {/* Setup opens on the first step that needs the person, so what
              the last import left behind is said here, on every step, not
              only on the Import step it skips. */}

          {isPristineSetup || currentStep === "import" ? null : (
            <SetupLastImportNotice
              props={props}
              resume={resume}
              navigate={navigate}
            />
          )}
          {backgroundMergeNotice && hasBackgroundConflict ? (
            <SetupBackgroundConflict
              message={backgroundMergeNotice}
              onDiscard={discardEditsAndReloadCanonical}
            />
          ) : null}
          {isPristineSetup ? (
            <SetupFirstRun
              props={props}
              resume={resume}
              hasImportedResume={hasImportedResume}
              goToStep={goToStep}
            />
          ) : null}
        </ProfileSetupHeader>
      }
    >
      {isPristineSetup ? null : (
        <ProfileSetupEditorPane
          step={currentStep}
          reviewing={pendingCurrentStepReviewItems.length > 0}
          saving={isProfileSetupPending}
          editor={
            <ProfileSetupCurrentStep
              props={props}
              model={model}
              resume={resume}
            />
          }
          reviewQueue={
            <ProfileSetupCurrentReview
              props={props}
              model={model}
              resume={resume}
            />
          }
        />
      )}
    </LockedScreenLayout>
  );
}
