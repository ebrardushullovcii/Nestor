import type { ResumeServiceDeps } from "../resume-service-deps";
import type { JobStore, ResumeStore } from "@nestor/db/job-store";
import type { AiAccessWatch } from "../../shared/ai-access-watch";
import type {
  createResumeBookkeeping,
  createResumeLifecycle,
  createResumeSettingsState,
  createResumeAccessState,
} from "./resume-writer-state";
import type { ResumePipelineActions } from "./resume-pipeline-actions";
import { resumeWriterWaitingForProfileStores as waitingForProfile } from "./resume-writer-profile-wait";

export function createResumeWriterLifecycle({
  deps,
  store,
  resumes,
  access,
  bookkeeping,
  lifecycle,
  settingsState,
  accessState,
  wakeStageGates,
  deferAllGateWaiters,
  syncWriteOnShortlist,
  pump,
  stopWritesThatLeft,
  retryRefusedWrites,
  checkWithOneWrite,
}: {
  deps: ResumeServiceDeps;
  store: JobStore;
  resumes: ResumeStore;
  access: AiAccessWatch;
  bookkeeping: ReturnType<typeof createResumeBookkeeping>;
  lifecycle: ReturnType<typeof createResumeLifecycle>;
  settingsState: ReturnType<typeof createResumeSettingsState>;
  accessState: ReturnType<typeof createResumeAccessState>;
} & Pick<
  ResumePipelineActions,
  | "wakeStageGates"
  | "deferAllGateWaiters"
  | "syncWriteOnShortlist"
  | "pump"
  | "stopWritesThatLeft"
  | "retryRefusedWrites"
  | "checkWithOneWrite"
>) {
  return {
    start() {
      if (!lifecycle.stopped) return;
      lifecycle.stopped = false;
      bookkeeping.rejectedRequests.clear();
      waitingForProfile.delete(store);
      settingsState.writeOnShortlist = null;
      settingsState.lastResolvedWriteOnShortlist = null;
      settingsState.profileHasEvidence = null;
      accessState.unknownAccessProbeDone = false;
      resumes.requeue();
      lifecycle.unsubscribe = store.onChange((change) => {
        if (change.cause === "settings") {
          settingsState.writeOnShortlist = null;
          syncWriteOnShortlist();
          return;
        }
        if (change.cause === "application") {
          wakeStageGates();
          // A send found not to have gone can leave its resume to write again.
          if (change.deliveryChanged) pump();
          return;
        }
        if (change.cause === "profile") {
          const hadNoEvidence = settingsState.profileHasEvidence === false;
          settingsState.profileRevision++;
          waitingForProfile.delete(store);
          wakeStageGates();
          if (hadNoEvidence) {
            settingsState.profileHasEvidence = null;
            syncWriteOnShortlist();
          } else if (!retryRefusedWrites()) {
            pump();
          }
          return;
        }
        if (change.cause === "found" || change.cause === "fit") return;
        if (!change.stages.includes("shortlisted")) return;
        stopWritesThatLeft();
        pump();
      });
      lifecycle.unsubscribeApplyActivity =
        deps.onApplyActivityChange?.((active) => {
          if (!lifecycle.stopped && !active) wakeStageGates();
        }) ?? null;
      const stopHearing = access.onChange((status) => {
        if (status === "blocked") {
          for (const timer of bookkeeping.scheduled.values())
            clearTimeout(timer);
          bookkeeping.scheduled.clear();
          deferAllGateWaiters();
          return;
        }
        if (status !== "available") return;
        accessState.accessRecovery++;
        accessState.unknownAccessProbeDone = false;
        wakeStageGates();
        if (!retryRefusedWrites()) pump();
      });
      const stopChecking = access.onRecheck(checkWithOneWrite, ["writing"]);
      lifecycle.stopWatchingAccess = () => {
        stopHearing();
        stopChecking();
      };
      // Wait for settings to resolve before touching refused rows: on cold
      // launch `access.status()` is unknown and automatic writing may be off.
      syncWriteOnShortlist();
    },

    stop() {
      lifecycle.stopped = true;
      waitingForProfile.delete(store);
      settingsState.writeOnShortlist = null;
      settingsState.lastResolvedWriteOnShortlist = null;
      settingsState.profileHasEvidence = null;
      accessState.unknownAccessProbeDone = false;
      settingsState.writeOnShortlistRead++;
      settingsState.syncWriteOnShortlistInFlight = false;
      bookkeeping.pendingImmediate.clear();
      bookkeeping.deferredManual.clear();
      bookkeeping.pendingRewriteNotes.clear();
      for (const [jobId, lease] of bookkeeping.runningLeases) {
        resumes.releaseWriteLease(jobId, lease);
      }
      bookkeeping.runningLeases.clear();
      lifecycle.unsubscribe?.();
      lifecycle.unsubscribe = null;
      lifecycle.unsubscribeApplyActivity?.();
      lifecycle.unsubscribeApplyActivity = null;
      lifecycle.stopWatchingAccess?.();
      lifecycle.stopWatchingAccess = null;
      if (lifecycle.retryTimer) clearTimeout(lifecycle.retryTimer);
      lifecycle.retryTimer = null;
      if (lifecycle.searchRecheckTimer)
        clearTimeout(lifecycle.searchRecheckTimer);
      lifecycle.searchRecheckTimer = null;
      for (const timer of bookkeeping.scheduled.values()) clearTimeout(timer);
      bookkeeping.scheduled.clear();
      for (const controller of bookkeeping.running.values()) controller.abort();
    },
  };
}
