import type { ResumeServiceDeps } from "../resume-service-deps";
import type { JobStore } from "@nestor/db/job-store";
import type {
  createResumeBookkeeping,
  createResumeLifecycle,
  createResumeSettingsState,
  createResumeAccessState,
} from "./resume-writer-state";
import type {
  ResumePipelineActions,
  ResumeWriteRun,
} from "./resume-pipeline-actions";
import { hasResumeWriterEvidence } from "./resume-write-job";
import { writesResumesOnShortlist } from "@nestor/contracts";
import type { ResumeWriterInputs } from "../write-resume";
import { resumeWriterWaitingForProfileStores as waitingForProfile } from "./resume-writer-profile-wait";

export function createResumeWriterSettings({
  deps,
  store,
  bookkeeping,
  lifecycle,
  settingsState,
  accessState,
  scheduleQueueRecheck,
  wakeStageGates,
  syncSpeedLevel,
  deferAllGateWaiters,
  pump,
  retryRefusedWrites,
  probeOneRefusedWrite,
}: {
  deps: ResumeServiceDeps;
  store: JobStore;
  bookkeeping: ReturnType<typeof createResumeBookkeeping>;
  lifecycle: ReturnType<typeof createResumeLifecycle>;
  settingsState: ReturnType<typeof createResumeSettingsState>;
  accessState: ReturnType<typeof createResumeAccessState>;
} & Pick<
  ResumePipelineActions,
  | "scheduleQueueRecheck"
  | "wakeStageGates"
  | "syncSpeedLevel"
  | "deferAllGateWaiters"
  | "pump"
  | "retryRefusedWrites"
  | "probeOneRefusedWrite"
>) {
  const syncWriteOnShortlist = () => {
    const read = ++settingsState.writeOnShortlistRead;
    settingsState.syncWriteOnShortlistInFlight = true;
    void deps
      .readInputs()
      .then((inputs) => {
        if (lifecycle.stopped || read !== settingsState.writeOnShortlistRead)
          return;
        settingsState.syncWriteOnShortlistInFlight = false;
        syncSpeedLevel(inputs.settings);
        settingsState.profileHasEvidence = hasResumeWriterEvidence(
          inputs.profile,
        );
        const nextWriteOnShortlist = writesResumesOnShortlist(inputs.settings);
        const enabledFromDisabled =
          settingsState.lastResolvedWriteOnShortlist === false &&
          nextWriteOnShortlist;
        settingsState.lastResolvedWriteOnShortlist = nextWriteOnShortlist;
        settingsState.writeOnShortlist = nextWriteOnShortlist;
        if (settingsState.writeOnShortlist) {
          if (enabledFromDisabled) accessState.unknownAccessProbeDone = false;
          wakeStageGates();
          if (settingsState.profileHasEvidence) {
            if (!retryRefusedWrites()) {
              pump();
              probeOneRefusedWrite();
            }
          } else {
            pump();
          }
        } else {
          for (const timer of bookkeeping.scheduled.values())
            clearTimeout(timer);
          bookkeeping.scheduled.clear();
          deferAllGateWaiters();
          retryRefusedWrites();
        }
      })
      .catch(() => {
        if (read === settingsState.writeOnShortlistRead) {
          settingsState.syncWriteOnShortlistInFlight = false;
          // At startup there may be no further store events to wake the queue.
          scheduleQueueRecheck();
        }
      });
  };

  function updateWriteSettings(inputs: ResumeWriterInputs) {
    syncSpeedLevel(inputs.settings);
    settingsState.profileHasEvidence = hasResumeWriterEvidence(inputs.profile);
    const prevWriteOnShortlist = settingsState.writeOnShortlist;
    settingsState.writeOnShortlist = writesResumesOnShortlist(inputs.settings);
    settingsState.lastResolvedWriteOnShortlist = settingsState.writeOnShortlist;
    if (
      prevWriteOnShortlist !== false &&
      settingsState.writeOnShortlist === false
    ) {
      for (const timer of bookkeeping.scheduled.values()) clearTimeout(timer);
      bookkeeping.scheduled.clear();
      deferAllGateWaiters();
    }
  }

  function waitForWriteProfile({
    jobId,
    inputs,
    readAtRevision,
    run,
  }: {
    jobId: number;
    inputs: ResumeWriterInputs;
    readAtRevision: number;
    run: ResumeWriteRun;
  }) {
    if (!hasResumeWriterEvidence(inputs.profile)) {
      if (run.immediate) bookkeeping.deferredManual.set(jobId, 0);
      if (
        readAtRevision === settingsState.profileRevision &&
        !waitingForProfile.has(store)
      ) {
        waitingForProfile.add(store);
        store.notify({
          cause: "resume",
          stages: ["shortlisted"],
          ids: null,
          searchId: null,
        });
      }
      return true;
    }
    return false;
  }

  return { syncWriteOnShortlist, updateWriteSettings, waitForWriteProfile };
}
