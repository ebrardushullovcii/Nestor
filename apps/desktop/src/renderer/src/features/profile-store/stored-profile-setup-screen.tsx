import { useCallback, useMemo, useRef, useState } from "react";
import { Navigate, useLocation, useNavigate } from "react-router-dom";
import type {
  CandidateProfile,
  JobSearchPreferences,
  ProfileSetupStep,
  ResumeApplicationMode,
} from "@nestor/contracts";
import { useToast } from "@renderer/components/ui/toast";
import { describeFailure } from "@renderer/features/job-finder/lib/describe-failure";
import { ListReadError } from "@renderer/features/job-lists";
import { LockedScreenLayout } from "@renderer/features/job-finder/components/locked-screen-layout";
import { PageHeaderStack } from "@renderer/features/job-finder/components/page-header";
import { ProfileSetupScreen } from "@renderer/features/job-finder/components/profile/setup/profile-setup-screen";
import { GuidedSetupSkeleton } from "@renderer/features/job-finder/components/route-skeleton";
import { requestFirstSearch } from "@renderer/features/find-jobs/first-search";
import { JOB_FINDER_ROUTE_PATHS } from "@renderer/features/job-finder/lib/job-finder-route-hrefs";
import { editorProfile, profileEdits } from "./profile-edits";
import {
  hasProfileEdits,
  nextSetupState,
  resumeGuidedSetup,
  setupStepDestination,
  type SetupStepOptions,
} from "./guided-setup";
import { ProfileLeaveGuard } from "./profile-leave-guard";
import { useAllProfileRecords, useStoredProfile } from "./use-stored-profile";
import { useStoredSettings } from "./use-stored-settings";
import { useProfileWorkflow } from "./use-profile-workflow";

const IMPORT_GUARD =
  "Save this step before importing or refreshing from a resume.";

/**
 * Guided setup on the job store: the whole profile is read once per change,
 * a step saves only the fields and records it changed, and the setup state
 * is saved after them.
 */
export function StoredProfileSetupScreen() {
  const store = useStoredProfile();
  const settings = useStoredSettings();
  const workflow = useProfileWorkflow();
  const { records, error: recordsError } = useAllProfileRecords(store.overview);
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
  const setupState = workflow.state?.profileSetupState;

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

  const error = store.error ?? recordsError ?? workflow.error;
  if (!profile || !store.goals || !store.overview || !records || !setupState)
    return error ? (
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
              void store.refresh();
              void workflow.refresh();
            }}
            what="Your profile"
          />
        </div>
      </LockedScreenLayout>
    ) : (
      <GuidedSetupSkeleton />
    );

  const overview = store.overview;
  const goals = store.goals;

  async function saveStep(
    nextProfile: CandidateProfile,
    nextGoals: JobSearchPreferences,
    nextStep: ProfileSetupStep,
    options: SetupStepOptions & {
      resumeApplicationMode?: ResumeApplicationMode;
      baseline?: { profile: CandidateProfile; goals: JobSearchPreferences };
    } = {},
  ): Promise<boolean> {
    const startedOnSetup = location.pathname === "/job-finder/profile/setup";
    // Check the edits against what the draft was built on. After a held-back
    // background change that is older than the store's newest values, and
    // saving against those would overwrite the change.
    const baseline = options.baseline ?? { profile: profile!, goals };
    setSaving(true);
    setRefused(null);
    setSiteReadError(null);
    try {
      const edits = profileEdits({
        overview,
        records: records!,
        goals,
        beforeProfile: baseline.profile,
        beforeGoals: baseline.goals,
        nextProfile,
        nextGoals,
      });
      if (hasProfileEdits(edits) && !(await store.save(edits))) {
        setRefused("profile");
        return false;
      }
      if (
        options.resumeApplicationMode &&
        options.resumeApplicationMode !==
          settings.settings?.resumeApplicationMode &&
        !(await settings.updateApplicationDefaults({
          resumeApplicationMode: options.resumeApplicationMode,
        }))
      ) {
        setRefused("settings");
        return false;
      }
      let enabledSites = 0;
      if (options.finishSetup) {
        try {
          const sites = await window.nestor.jobs.run("list_sites", {
            limit: 1,
          });
          enabledSites = sites.enabledTotal;
        } catch (error) {
          setSiteReadError(
            describeFailure(error, {
              action: "check your job sites",
              unknownSentence: "Try finishing setup again.",
            }).userMessage,
          );
          return false;
        }
      }
      const state = nextSetupState({
        current: setupState!,
        profile: nextProfile,
        goals: nextGoals,
        enabledSites,
        nextStep,
        options,
        now: new Date().toISOString(),
      });
      const saved = await workflow.saveSetupState(state);
      if (!saved) {
        setRefused("setup");
        return false;
      }
      const savedState = saved.state.profileSetupState;
      // The footer's save state is the one answer to "is this saved": a
      // plain "Saved." toast used to outlive it and sit beside "Unsaved
      // setup changes." on the next step. A toast stays only where it says
      // something the footer cannot (a message, or leaving for Profile).
      if (
        !options.leaving &&
        savedState.status !== "completed" &&
        (options.message || options.openProfile)
      )
        showToast({
          title: options.message ?? "Saved. Opening the full Profile editor.",
          tone: "success",
        });
      if (savedState.status === "completed") requestFirstSearch();
      // From the leave dialog the person is already going elsewhere.
      if (!options.leaving)
        setDestination(
          setupStepDestination({ state: savedState, options, startedOnSetup }),
        );
      return true;
    } finally {
      setSaving(false);
    }
  }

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
        importResumeGuardMessage={dirty ? IMPORT_GUARD : null}
        saveError={
          refused === "profile"
            ? store.error
            : refused === "settings"
              ? settings.error
              : refused === "setup"
                ? workflow.message
                : siteReadError
        }
        isImportResumePending={workflow.isPending("import")}
        isProfileSetupPending={saving || workflow.isPending("setup")}
        isReviewItemPending={(id) => workflow.isPending(`review:${id}`)}
        latestResumeImportReviewCandidates={
          workflow.state!.latestResumeImportReviewCandidates
        }
        latestResumeImportRun={workflow.state!.latestResumeImportRun}
        resumeImportProgress={workflow.importProgress}
        onApplyProfileSetupReviewAction={(id, action, options) =>
          void workflow.applyReviewAction(id, action, options)
        }
        onContinueToProfile={() =>
          void navigate("/job-finder/profile", {
            state: { forceFullProfile: true },
          })
        }
        onImportResume={() => {
          if (dirty) workflow.setMessage(IMPORT_GUARD);
          else void workflow.importResume();
        }}
        onDropResume={(file) => {
          if (dirty) workflow.setMessage(IMPORT_GUARD);
          else void workflow.importResume({ droppedFile: file });
        }}
        onRetryInterruptedImport={() =>
          void workflow.importResume({ retryInterrupted: true })
        }
        onAnalyzeProfileFromResume={() => {
          if (dirty) workflow.setMessage(IMPORT_GUARD);
          else void workflow.analyzeResume();
        }}
        isAnalyzeProfilePending={workflow.isPending("analyze")}
        onCancelImportResume={() => workflow.cancelImportResume(true)}
        onProfileSurfaceDirtyChange={setDirty}
        onProfileSurfaceDraftEdited={() => {
          workflow.setMessage(null);
          setRefused(null);
        }}
        onResumeSetup={(step) =>
          void resumeGuidedSetup(workflow, navigate, location.pathname, step)
        }
        onSaveSetupStep={(nextProfile, nextGoals, nextStep, options) =>
          saveStep(nextProfile, nextGoals, nextStep, options)
        }
        onLeaveSaveChange={onLeaveSaveChange}
        profile={profile}
        profileSetupState={setupState}
        {...(settings.settings?.resumeApplicationMode
          ? { resumeApplicationMode: settings.settings.resumeApplicationMode }
          : {})}
        searchPreferences={goals}
      />
    </>
  );
}
