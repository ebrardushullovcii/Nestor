import {
  Navigate,
  useLocation,
  useNavigate,
  useSearchParams,
} from "react-router-dom";
import { ProfileScreen } from "./profile-screen";
import { ScreenReadWarning } from "../lists/status/screen-read-warning";
import { useStoredSettings } from "../shared/use-stored-settings";
import { useStoredProfile } from "./workspace/use-stored-profile";
import { RecoveredProfileDraft } from "./editing/drafts/recovered-profile-draft";
import { getDefaultProfileRoute } from "../shared/job-finder-utils";
import {
  useProfileWorkflow,
  type ProfileWorkflow,
} from "./workspace/use-profile-workflow";
import { ProfileLeaveGuard } from "./profile-leave-guard";
import { resumeGuidedSetup } from "./setup/guided-setup";
import {
  IMPORT_GUARD,
  useStoredProfileLeaveState,
  useStoredProfileLeaveActions,
} from "./workspace/use-stored-profile-leave";
import { useEnabledSitesSummary } from "./workspace/use-enabled-sites-summary";

import {
  useProfileRecordPages,
  useProfileRecordEditor,
} from "./background/records/use-profile-record-pages";
import {
  getProfilePageControls,
  ProfileRecordPaging,
  ProfileRecordPageStatus,
} from "./background/records/profile-record-paging";
import {
  useProfileWriteState,
  useClearProfileWriteExpectations,
  useStoredProfileSaveActions,
} from "./workspace/use-stored-profile-save";
import { ProfileBulkSiteCheckBar } from "./sites/profile-bulk-site-check-bar";
import { FormSectionsSkeleton } from "../lists/status/route-skeleton";
import { LockedScreenLayout } from "../shared/layout/locked-screen-layout";
import { PageHeaderStack } from "../shared/layout/page-header";
import { ListReadError } from "../lists/index";
import type { StoredProfile } from "./workspace/stored-profile-types";

/** Reads are local to Profile; autosave commits only edited rows and fields. */
export function StoredProfileScreen() {
  const store = useStoredProfile();
  const settings = useStoredSettings();
  const leaveState = useStoredProfileLeaveState();
  const writeState = useProfileWriteState();
  const [params] = useSearchParams();
  const section = params.get("section") ?? "basics";
  const workflow = useProfileWorkflow({
    siteInstructions: section === "sources",
  });
  const enabledSites = useEnabledSitesSummary(section === "sources");
  const navigate = useNavigate();
  const location = useLocation();
  useClearProfileWriteExpectations(
    writeState.ownWrites,
    leaveState.dirty,
    store.saving,
  );
  const recordPages = useProfileRecordPages(section, writeState.saved);
  const leave = useStoredProfileLeaveActions(
    leaveState,
    store.saving,
    workflow.setMessage,
  );
  const recordEditor = useProfileRecordEditor(
    store.overview,
    recordPages.pagesByCollection,
    writeState,
  );
  const saveActions = useStoredProfileSaveActions(
    store,
    recordEditor.records,
    writeState,
    {
      pagesByCollection: recordPages.pagesByCollection,
      setMessage: workflow.setMessage,
    },
  );
  const { profile } = recordEditor;
  const { experienceOptions, projectOptions } = recordPages;
  if (
    shouldOpenGuidedSetup(
      workflow.state?.profileSetupState,
      params,
      location.state,
    )
  ) {
    return <Navigate replace to="/job-finder/profile/setup" />;
  }
  if (!profile || !store.goals || !store.overview || !workflow.state)
    return <StoredProfileLoading store={store} workflow={workflow} />;
  const importPending =
    workflow.isPending("import") || workflow.state.resumeImportActive;
  const pages = getProfilePageControls(section, recordPages.pagesByCollection);
  return (
    <>
      {renderStoredProfileNotices(store, settings, leave)}
      <ProfileScreen
        onProfileSurfaceDraftEdited={leave.onDraftEdited}
        actionState={{ message: workflow.message }}
        importError={workflow.importError}
        onDismissImportError={workflow.clearImportError}
        importResumeGuardMessage={leave.blockLeave ? IMPORT_GUARD : null}
        onApplyProfileSetupReviewAction={(reviewItemId, action, options) =>
          void workflow.applyReviewAction(reviewItemId, action, options)
        }
        onAnalyzeProfileFromResume={() =>
          void leave.runAfterPendingEdits(() => workflow.analyzeResume())
        }
        onApplyResumeTimelineRepairAction={workflow.applyTimelineRepair}
        onImportResume={() =>
          void leave.runAfterPendingEdits(() => workflow.importResume())
        }
        onRetryInterruptedImport={() =>
          void leave.runAfterPendingEdits(() =>
            workflow.importResume({ retryInterrupted: true }),
          )
        }
        onResumeProfileSetup={(step) =>
          void resumeGuidedSetup(workflow, navigate, location.pathname, step, {
            importPending,
          })
        }
        onRunSourceDebug={(targetId) => void workflow.checkSite(targetId)}
        onCheckSites={(targets) => void workflow.checkEnabledSites(targets)}
        isSiteCheckRunning={Boolean(workflow.bulkSiteCheck?.running)}
        onSaveSourceInstructionArtifact={(targetId, artifact) =>
          void workflow.saveSiteInstructions(targetId, artifact)
        }
        latestResumeImportReviewCandidates={
          workflow.state.latestResumeImportReviewCandidates
        }
        latestResumeImportRun={workflow.state.latestResumeImportRun}
        resumeImportProgress={workflow.importProgress}
        profileSetupState={workflow.state.profileSetupState}
        sourceInstructionArtifacts={workflow.siteInstructions}
        profile={profile}
        searchPreferences={store.goals}
        sourceInfo={store.overview}
        experienceOptions={experienceOptions}
        projectOptions={projectOptions}
        recordPaging={
          <>
            {section === "sources" &&
            (enabledSites.total > 0 || workflow.bulkSiteCheck) ? (
              <ProfileBulkSiteCheckBar
                enabledSites={enabledSites}
                workflow={workflow}
                navigate={navigate}
              />
            ) : null}
            <ProfileRecordPaging
              pages={pages}
              overview={store.overview}
              dirty={leave.dirty}
              changePage={recordEditor.changePage}
            />
          </>
        }
        recordSummary={store.overview}
        recordStatus={
          pages.some(({ page }) => page.loading || page.error) ? (
            <ProfileRecordPageStatus pages={pages} />
          ) : null
        }
        pendingActions={{
          analyzeProfile: workflow.isPending("analyze"),
          importResume: importPending,
          profileCopilotBusy: false,
          profileMutation: store.saving,
          profileSetup: workflow.isPending("setup"),
          profileReviewItem: (id) => workflow.isPending(`review:${id}`),
          sourceDebug: (id) => workflow.isPending(`site:${id}`),
          sourceInstruction: (id) => workflow.isPending(`instruction:${id}`),
        }}
        onProfileSurfaceDirtyChange={leave.onDirtyChange}
        onLeaveSaveChange={leave.onLeaveSaveChange}
        onLeaveDiscardChange={leave.onLeaveDiscardChange}
        {...saveActions}
      />
    </>
  );
}

function shouldOpenGuidedSetup(
  setupState:
    | NonNullable<
        ReturnType<typeof useProfileWorkflow>["state"]
      >["profileSetupState"]
    | undefined,
  params: URLSearchParams,
  routeState: unknown,
) {
  return Boolean(
    setupState &&
    getDefaultProfileRoute(setupState, {
      forceFullProfile:
        params.has("section") ||
        params.has("focus") ||
        (routeState as { forceFullProfile?: boolean } | null)
          ?.forceFullProfile === true,
    }) !== "/job-finder/profile",
  );
}
function renderStoredProfileNotices(
  store: ReturnType<typeof useStoredProfile>,
  settings: ReturnType<typeof useStoredSettings>,
  leave: ReturnType<typeof useStoredProfileLeaveActions>,
) {
  return (
    <>
      {" "}
      <ScreenReadWarning
        onRetry={() => {
          void store.refresh();
          void settings.refresh();
        }}
        readError={store.readError ?? settings.readError}
        saveError={store.error ?? settings.error}
        what="Your profile"
      />
      <RecoveredProfileDraft onRestored={store.refresh} />
      <ProfileLeaveGuard
        dirty={leave.blockLeave}
        onDiscard={leave.discardBeforeLeaving}
        onSave={leave.saveBeforeLeaving}
        saving={store.saving ? "Profile" : null}
      />
    </>
  );
}

function StoredProfileLoading({
  store,
  workflow,
}: {
  store: StoredProfile;
  workflow: ProfileWorkflow;
}) {
  return (
    <LockedScreenLayout
      topContent={
        <PageHeaderStack
          title="Profile"
          description="Everything Job Finder knows about you. Edit any field or ask the assistant."
        />
      }
    >
      {(store.error ?? workflow.error) ? (
        <div className="grid place-items-center p-10">
          <ListReadError
            error={store.error ?? workflow.error ?? ""}
            kept={null}
            onRetry={() => {
              void store.refresh();
              void workflow.refresh();
            }}
            what="Your profile"
          />
        </div>
      ) : (
        <>
          <p className="sr-only" role="status">
            Loading your profile…
          </p>
          <FormSectionsSkeleton tabs={6} />
        </>
      )}
    </LockedScreenLayout>
  );
}
