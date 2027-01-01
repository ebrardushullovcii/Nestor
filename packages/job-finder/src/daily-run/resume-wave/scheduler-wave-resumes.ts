import {
  writesResumesOnShortlist,
  type JobFinderSettings,
} from "@nestor/contracts";

import type { WavePhasePorts } from "./scheduler-wave-selection";
import type { ActiveRun } from "../lifecycle/scheduler-state";
import { resumeWriterWaitingForProfile } from "../../resumes/writing/resume-writer-profile-wait";

export function watchWaveResumeWork(
  { dailyRunStore, store }: Pick<WavePhasePorts, "dailyRunStore" | "store">,
  run: ActiveRun,
  waveIds: number[],
) {
  let settingsChanged = false;
  return {
    condition: () => {
      // A refused write is briefly failed before the writer requeues
      // it on recovery. Re-read the wave after all recovery listeners.
      if (run.paused) return false;
      return (
        settingsChanged ||
        resumeWriterWaitingForProfile(store) ||
        dailyRunStore.waveResumeWork(run.cycleId, waveIds).pending === 0
      );
    },
    subscribe: (notify: () => void) => {
      const unsubscribe = store.onChange((change) => {
        if (change.cause === "settings") settingsChanged = true;
        if (
          change.cause === "resume" ||
          change.cause === "move" ||
          change.cause === "stage" ||
          change.cause === "undo" ||
          change.cause === "application" ||
          change.cause === "settings"
        ) {
          notify();
        }
      });
      run.pauseStateListeners.add(notify);
      return () => {
        run.pauseStateListeners.delete(notify);
        unsubscribe();
      };
    },
  };
}

export function resumeWorkForWave(
  {
    dailyRunStore,
    store,
    setPhase,
  }: Pick<WavePhasePorts, "dailyRunStore" | "store" | "setPhase">,
  run: ActiveRun,
  freshSettings: JobFinderSettings,
  waveIds: number[],
) {
  if (run.paused) return "retry";
  const work = dailyRunStore.waveResumeWork(run.cycleId, waveIds);
  if (!writesResumesOnShortlist(freshSettings) || work.pending === 0) {
    return work;
  }
  if (resumeWriterWaitingForProfile(store)) {
    throw new Error(
      "Daily couldn't write resumes because the profile has no resume or work history. Add a resume or profile details, then run Daily again.",
    );
  }
  if (run.phaseBeforePause !== "writing_resumes") {
    setPhase(run, "writing_resumes");
    return "retry";
  }
  return null;
}
