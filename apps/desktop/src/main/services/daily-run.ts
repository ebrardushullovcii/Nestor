import type {
  DailyRunActionInput,
  DailyRunState,
  UpdateDailyRunInput,
} from "@nestor/contracts";
import { createActivityControlStore } from "@nestor/db/job-store";
import {
  createDailyRunScheduler,
  type DailyRunPowerMonitor,
  type DailyRunPowerSaveBlocker,
  type DailyRunScheduler,
} from "@nestor/job-finder/daily-run";
import { app, powerMonitor, powerSaveBlocker } from "electron";

import { isEmbeddedBrowserClosedByPerson } from "./browser/load-embedded-browser";
import {
  getCurrentJobSearchStatus,
  onJobSearchStatus,
  refreshDailyFits,
  runJobCommand,
} from "./job-commands";
import { getApplicationStore } from "./job-finder/applications/application-store";
import type * as JobFinderRuntime from "./job-finder/startup/runtime";
import { getJobStore } from "./job-store";
import { registerServiceStopper } from "./service-stoppers";

let scheduler: DailyRunScheduler | null = null;
let closing = false;
let startupTimer: ReturnType<typeof setTimeout> | null = null;
let runtimeModulePromise: Promise<typeof JobFinderRuntime> | null = null;
const stateListeners = new Set<(state: DailyRunState) => void>();

function loadJobFinderRuntimeModule(): Promise<typeof JobFinderRuntime> {
  if (!runtimeModulePromise) {
    const pending = import("./job-finder/startup/runtime");
    runtimeModulePromise = pending;
    void pending.catch(() => {
      if (runtimeModulePromise === pending) runtimeModulePromise = null;
    });
  }
  return runtimeModulePromise;
}

function clearStartupTimer(): void {
  if (startupTimer !== null) {
    clearTimeout(startupTimer);
    startupTimer = null;
  }
}

function createElectronPowerMonitor(): DailyRunPowerMonitor {
  return {
    subscribe({ onSuspend, onResume }) {
      let unsubscribed = false;
      let attached = false;
      const attach = () => {
        if (unsubscribed || attached) return;
        attached = true;
        powerMonitor.on("suspend", onSuspend);
        powerMonitor.on("resume", onResume);
        powerMonitor.on("unlock-screen", onResume);
      };
      if (app.isReady()) {
        attach();
      } else {
        void app
          .whenReady()
          .then(attach)
          .catch(() => undefined);
      }
      return () => {
        unsubscribed = true;
        if (!attached) return;
        attached = false;
        powerMonitor.removeListener("suspend", onSuspend);
        powerMonitor.removeListener("resume", onResume);
        powerMonitor.removeListener("unlock-screen", onResume);
      };
    },
  };
}

function createElectronPowerSaveBlocker(): DailyRunPowerSaveBlocker {
  return {
    acquire: () => powerSaveBlocker.start("prevent-app-suspension"),
    release: (id) => {
      if (powerSaveBlocker.isStarted(id)) {
        powerSaveBlocker.stop(id);
      }
    },
  };
}

function ensureScheduler(): DailyRunScheduler {
  if (scheduler) return scheduler;
  const store = getJobStore();
  scheduler = createDailyRunScheduler({
    store,
    applications: getApplicationStore(),
    powerMonitor: createElectronPowerMonitor(),
    powerSaveBlocker: createElectronPowerSaveBlocker(),
    ensureRuntime: async () => {
      if (closing) throw new Error("Daily run is shutting down.");
      const { startJobFinderRuntime } = await loadJobFinderRuntimeModule();
      await startJobFinderRuntime();
    },
    search: {
      start: (settings) => runJobCommand("start_search", settings),
      stop: () => {
        void runJobCommand("stop_search", {}).catch(() => undefined);
      },
      getStatus: getCurrentJobSearchStatus,
      onStatus: onJobSearchStatus,
      refreshDailyFits,
    },
    setActivityControl: async (input) => {
      try {
        const { startJobFinderRuntime } = await loadJobFinderRuntimeModule();
        const runtime = await startJobFinderRuntime();
        await runtime.profileService.setActivityControl({
          paused: input.paused,
          ...(input.paused
            ? {
                pauseBehavior: input.pauseBehavior ?? "finish_current",
                reason: input.reason ?? null,
              }
            : {}),
        });
      } catch {
        createActivityControlStore(store).save({
          paused: input.paused,
          pausedAt: input.paused ? new Date().toISOString() : null,
          reason: input.paused ? (input.reason ?? null) : null,
          ...(input.paused
            ? {
                pauseBehavior: input.pauseBehavior ?? "finish_current",
              }
            : {}),
        });
      }
    },
    wakeApplications: async () => {
      const { getApplicationService } = await import("./applications");
      const service = await getApplicationService();
      service.wake();
    },
    stopApplication: async (id, cause) => {
      const { getApplicationService } = await import("./applications");
      const service = await getApplicationService();
      return service.stopApplication(id, cause);
    },
    onExplicitStart: () => {
      void loadJobFinderRuntimeModule()
        .then(({ noteExplicitUserStart }) => noteExplicitUserStart())
        .catch(() => undefined);
    },
    isBrowserClosedByPerson: () => isEmbeddedBrowserClosedByPerson(),
    onStateChange: (state) => {
      for (const listener of [...stateListeners]) {
        try {
          listener(state);
        } catch {
          // Isolate subscriber errors.
        }
      }
    },
  });
  registerServiceStopper(stopDailyRunScheduler);
  return scheduler;
}

/** Arms the SQLite Daily run scheduler, powerMonitor hooks, and catch-up check. */
export function startDailyRunScheduler(): void {
  clearStartupTimer();
  if (closing) return;
  ensureScheduler().start();
}

/** Schedules scheduler startup shortly after the first window opens; cancelled cleanly on quit. */
export function scheduleDailyRunStartup(delayMs = 250): void {
  clearStartupTimer();
  if (closing) return;
  startupTimer = setTimeout(() => {
    startupTimer = null;
    if (!closing) startDailyRunScheduler();
  }, delayMs);
  startupTimer.unref?.();
}

export function getDailyRunState(): DailyRunState {
  return ensureScheduler().getState();
}

export function updateDailyRun(input: UpdateDailyRunInput): DailyRunState {
  const instance = ensureScheduler();
  if (!closing) instance.start();
  return instance.update(input);
}

export function runDailyRunAction(
  input: DailyRunActionInput,
): Promise<DailyRunState> {
  const instance = ensureScheduler();
  if (!closing) instance.start();
  return instance.action(input);
}

export function onDailyRunStateChange(
  listener: (state: DailyRunState) => void,
): () => void {
  stateListeners.add(listener);
  return () => {
    stateListeners.delete(listener);
  };
}

/**
 * Synchronously tears down timers, powerMonitor listeners, and any held
 * powerSaveBlocker so Electron exits cleanly on window-all-closed / quit.
 */
export function stopDailyRunScheduler(): void {
  closing = true;
  clearStartupTimer();
  const current = scheduler;
  scheduler = null;
  current?.dispose();
}

/** Re-arms the scheduler after a test harness reset; production quit latches stay sticky. */
export function rearmDailyRunForStartup(): void {
  closing = false;
}

registerServiceStopper(stopDailyRunScheduler);
