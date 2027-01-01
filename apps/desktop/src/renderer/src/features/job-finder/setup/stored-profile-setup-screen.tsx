import { useCallback, useMemo, useRef, useState } from "react";
import { Navigate, useLocation, useNavigate } from "react-router-dom";
import type { CandidateProfile, ProfileSetupStep } from "@nestor/contracts";
import { useToast } from "@renderer/components/ui/toast";

import { ProfileSetupScreen } from "./profile-setup-screen";
import { GuidedSetupSkeleton } from "../lists/status/route-skeleton";

import { JOB_FINDER_ROUTE_PATHS } from "../shared/navigation/job-finder-route-hrefs";
import { editorProfile } from "../profile/editing/drafts/profile-edits";
import { resumeGuidedSetup } from "../profile/setup/guided-setup";
import { ProfileLeaveGuard } from "../profile/profile-leave-guard";
import { useStoredProfile } from "../profile/workspace/use-stored-profile";
import { useStoredSettings } from "../shared/use-stored-settings";
import { useProfileWorkflow } from "../profile/workspace/use-profile-workflow";

import { useStoredSetupStep } from "./drafts/use-stored-setup-step";
import { bindStoredSetupStepSave } from "./drafts/save-stored-setup-step";

import { ListReadError } from "../lists/index";
import { LockedScreenLayout } from "../shared/layout/locked-screen-layout";
import { PageHeaderStack } from "../shared/layout/page-header";

const IMPORT_GUARD =
  "Save this step before importing or refreshing from a resume.";

/**
 * Guided setup on the job store: the whole profile is read once per change,
 * a step saves only the fields and records it changed, and the setup state
 * is saved after them.
 */
export function StoredProfileSetupScreen() {
  const store = useStoredProfile({ includeRecords: true });
  const settings = useStoredSettings();
  const workflow = useProfileWorkflow();
  const records = store.records;
  const navigate = useNavigate();
  const location = useLocation();
  const { showToast } = useToast();
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [siteReadError, setSiteReadError] = useState<string | null>(null);
  const [destination, setDestination] = useState<string | null>(null);
  // Which part of the last step's save was refused, so its reason shows on
  // the step rather than only on the import screen.
  const [refused, setRefused] = useState<
    "profile" | "settings" | "setup" | null
  >(null);
  // The setup screen's own save of the current step, for the leave dialog.
  const leaveSave = useRef<(() => Promise<boolean>) | null>(null);
  const onLeaveSaveChange = useCallback(
    (save: (() => Promise<boolean>) | null) => {
      leaveSave.current = save;
    },
    [],
  );
  const saveBeforeLeaving = useCallback(
    () => leaveSave.current?.() ?? Promise.resolve(false),
    [],
  );

  const profile = useMemo<CandidateProfile | null>(
    () =>
      store.overview && records ? editorProfile(store.overview, records) : null,
    [store.overview, records],
  );
  const initialLocationStep =
    (location.state as { initialStep?: ProfileSetupStep } | null)
      ?.initialStep ?? null;

  const { setupState, effectiveSetupState, setLocalStep } = useStoredSetupStep(
    profile,
    workflow,
    initialLocationStep,
  );
  // Rendering the redirect unmounts the leave guard after a successful save.
  if (destination)
    return (
      <Navigate
        replace={destination === JOB_FINDER_ROUTE_PATHS.discovery}
        to={destination}
      />
    );
  if (!saving && setupState?.status === "completed")
    return <Navigate replace to="/job-finder/profile" />;

  const error = store.error ?? workflow.error;
  if (!(profile && store.goals && store.overview && records && setupState))
    return error ? (
      <GuidedSetupLoadError
        error={error}
        onRetry={() => {
          void store.refresh();
          void workflow.refresh();
        }}
      />
    ) : (
      <GuidedSetupSkeleton />
    );

  const overview = store.overview;
  const goals = store.goals;
  const saveStep = bindStoredSetupStepSave({
    store,
    settings,
    workflow,
    profile,
    records,
    overview,
    goals,
    effectiveSetupState: effectiveSetupState!,
    pathname: location.pathname,
    setSaving,
    setRefused,
    setSiteReadError,
    setLocalStep,
    setDestination,
    showToast,
  });

  return (
    <>
      <ProfileLeaveGuard
        dirty={dirty}
        onSave={saveBeforeLeaving}
        saving={saving ? "Profile setup" : null}
      />
      <ProfileSetupScreen
        actionState={{
          message: store.error ?? settings.error ?? workflow.message,
        }}
        saveError={setupSaveError(refused, {
          store,
          settings,
          workflow,
          siteReadError,
        })}
        isProfileSetupPending={saving || workflow.isPending("setup")}
        isReviewItemPending={(id) => workflow.isPending(`review:${id}`)}
        onApplyProfileSetupReviewAction={(id, action, options) =>
          void workflow.applyReviewAction(id, action, options)
        }
        onContinueToProfile={() =>
          void navigate("/job-finder/profile", {
            state: { forceFullProfile: true },
          })
        }
        {...setupResumeActions(workflow, dirty)}
        onProfileSurfaceDirtyChange={setDirty}
        onProfileSurfaceDraftEdited={() => {
          workflow.setMessage(null);
          setRefused(null);
        }}
        onResumeSetup={(step) => {
          if (
            setupState.status === "not_started" &&
            profile.baseResume.extractionStatus !== "ready"
          ) {
            void resumeGuidedSetup(
              workflow,
              navigate,
              location.pathname,
              step,
              {
                importPending: workflow.isPending("import"),
              },
            );
            return;
          }
          setLocalStep(step);
        }}
        onSaveSetupStep={saveStep}
        onLeaveSaveChange={onLeaveSaveChange}
        profile={profile}
        profileSetupState={effectiveSetupState!}
        {...(settings.settings?.resumeApplicationMode
          ? { resumeApplicationMode: settings.settings.resumeApplicationMode }
          : {})}
        searchPreferences={goals}
      />
    </>
  );
}

function setupSaveError(
  refused: "profile" | "settings" | "setup" | null,
  {
    store,
    settings,
    workflow,
    siteReadError,
  }: {
    store: ReturnType<typeof useStoredProfile>;
    settings: ReturnType<typeof useStoredSettings>;
    workflow: ReturnType<typeof useProfileWorkflow>;
    siteReadError: string | null;
  },
) {
  switch (refused) {
    case "profile":
      return store.error;
    case "settings":
      return settings.error;
    case "setup":
      return workflow.message;
    default:
      return siteReadError;
  }
}

function setupResumeActions(
  workflow: ReturnType<typeof useProfileWorkflow>,
  dirty: boolean,
) {
  function runResumeAction(action: () => void) {
    if (dirty) workflow.setMessage(IMPORT_GUARD);
    else action();
  }

  return {
    importError: workflow.importError,
    onDismissImportError: workflow.clearImportError,
    importResumeGuardMessage: dirty ? IMPORT_GUARD : null,
    isImportResumePending: workflow.isPending("import"),
    latestResumeImportReviewCandidates:
      workflow.state!.latestResumeImportReviewCandidates,
    latestResumeImportRun: workflow.state!.latestResumeImportRun,
    resumeImportProgress: workflow.importProgress,
    onImportResume: () => runResumeAction(() => void workflow.importResume()),
    onDropResume: (file: File) =>
      runResumeAction(() => void workflow.importResume({ droppedFile: file })),
    onRetryInterruptedImport: () =>
      void workflow.importResume({ retryInterrupted: true }),
    onAnalyzeProfileFromResume: () =>
      runResumeAction(() => void workflow.analyzeResume()),
    isAnalyzeProfilePending: workflow.isPending("analyze"),
    onCancelImportResume: () => workflow.cancelImportResume(true),
  };
}

function GuidedSetupLoadError({
  error,
  onRetry,
}: {
  error: string;
  onRetry: () => void;
}) {
  return (
    // The Profile screen's frame (its locked header, then a card) holding
    // the shared read-failure state: what failed in plain words, without
    // Electron's IPC prefix, and Try again inside the layout.
    <LockedScreenLayout
      topContent={
        <PageHeaderStack
          description="Your profile is what Job Finder searches and applies with."
          title="Guided setup"
        />
      }
    >
      <div className="surface-panel-shell grid min-h-64 place-items-center rounded-(--radius-panel) border border-(--surface-panel-border) p-10">
        <ListReadError
          error={error}
          kept={null}
          onRetry={() => {
            onRetry();
          }}
          what="Your profile"
        />
      </div>
    </LockedScreenLayout>
  );
}
