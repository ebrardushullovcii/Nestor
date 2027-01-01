import {
  JOB_COMMANDS,
  JOBS_CHANGED_CHANNEL,
  JOBS_RUN_CHANNEL,
  JOBS_SEARCH_PALETTE_CHANNEL,
  JOBS_SEARCH_STATUS_CHANNEL,
  JOBS_SUBSCRIBE_CHANNEL,
  JobChangeSchema,
  JobSearchStatusSchema,
  type JobChange,
  type JobCommandName,
  type JobCommandOutputs,
  type JobSearchStatus,
} from "@nestor/contracts";
import {
  createSearchSourcesStore,
  readPersistedJobSearchStatus,
} from "@nestor/db/job-store";
import type {
  JobSearchControl,
  RunJobCommand,
} from "@nestor/job-finder/job-commands";
import type { IpcMain, IpcMainInvokeEvent, WebContents } from "electron";

import { getJobStore } from "./job-store";
import { registerServiceStopper } from "./service-stoppers";

/** A search runner that also reports its progress. */
export interface JobSearchService extends JobSearchControl {
  refreshDailyFits(signal: AbortSignal): Promise<string>;
  scheduleProfileFit(): void;
  suspend?(): void;
  onStatus(listener: (status: JobSearchStatus) => void): () => void;
}

let searchService: JobSearchService | null = null;
let searchServicePending: Promise<JobSearchService> | null = null;
let createSearchService: (() => Promise<JobSearchService>) | null = null;
let closing = false;
let searchStopGeneration = 0;
let startupScoreTimer: ReturnType<typeof setTimeout> | null = null;
let unsubscribeStoreChanges: (() => void) | null = null;
let jobChangeCoalesceTimer: ReturnType<typeof setTimeout> | null = null;
let pendingCoalescedChanges = new Map<JobChange["cause"], JobChange>();
let pendingPersistedStatusBroadcast = false;
const subscribers = new Set<WebContents>();
const searchStatusListeners = new Set<(status: JobSearchStatus) => void>();

export const JOBS_CHANGED_COALESCE_MS = 100;
const COALESCED_CHANGE_ID_LIMIT = 100;
const COALESCED_JOB_CHANGE_CAUSES: ReadonlySet<JobChange["cause"]> = new Set([
  "found",
  "fit",
  "application_fit",
  "application_progress",
]);

function mergeJobChange(existing: JobChange, incoming: JobChange): JobChange {
  const stages = [...new Set([...existing.stages, ...incoming.stages])];
  let ids: JobChange["ids"];
  if (existing.ids === null || incoming.ids === null) {
    ids = null;
  } else {
    const merged = [...new Set([...existing.ids, ...incoming.ids])];
    ids = merged.length > COALESCED_CHANGE_ID_LIMIT ? null : merged;
  }
  const searchId =
    existing.searchId === incoming.searchId
      ? incoming.searchId
      : (existing.searchId ?? incoming.searchId ?? null);
  return {
    cause: incoming.cause,
    ...(existing.deliveryChanged || incoming.deliveryChanged
      ? { deliveryChanged: true as const }
      : {}),
    stages,
    ids,
    searchId,
  };
}

function clearPendingJobChanges(): void {
  if (jobChangeCoalesceTimer) {
    clearTimeout(jobChangeCoalesceTimer);
    jobChangeCoalesceTimer = null;
  }
  pendingCoalescedChanges = new Map();
  pendingPersistedStatusBroadcast = false;
}

function broadcastPersistedSearchStatus(): void {
  if (
    closing ||
    searchService ||
    (subscribers.size === 0 && searchStatusListeners.size === 0)
  ) {
    return;
  }
  const persisted = JobSearchStatusSchema.safeParse(
    readPersistedJobSearchStatus(getJobStore()),
  );
  if (persisted.success) {
    broadcastToJobSubscribers(JOBS_SEARCH_STATUS_CHANNEL, persisted.data);
    for (const listener of [...searchStatusListeners]) {
      try {
        listener(persisted.data);
      } catch {
        // Isolate main-process listener errors.
      }
    }
  }
}

function flushPendingJobChanges(): void {
  if (jobChangeCoalesceTimer) {
    clearTimeout(jobChangeCoalesceTimer);
    jobChangeCoalesceTimer = null;
  }
  if (closing) {
    pendingCoalescedChanges = new Map();
    pendingPersistedStatusBroadcast = false;
    return;
  }
  const batch = [...pendingCoalescedChanges.values()];
  const emitStatus = pendingPersistedStatusBroadcast;
  pendingCoalescedChanges = new Map();
  pendingPersistedStatusBroadcast = false;
  for (const item of batch) {
    broadcastToJobSubscribers(JOBS_CHANGED_CHANNEL, item);
  }
  if (emitStatus) {
    broadcastPersistedSearchStatus();
  }
}

/** Subscribes main-process listeners to search status without starting a runner. */
export function onJobSearchStatus(
  listener: (status: JobSearchStatus) => void,
): () => void {
  searchStatusListeners.add(listener);
  return () => {
    searchStatusListeners.delete(listener);
  };
}

/** Reads the active runner's status synchronously if loaded, otherwise SQLite's persisted state. */
export function getCurrentJobSearchStatus(): JobSearchStatus {
  if (searchService) return searchService.status();
  return readPersistedJobSearchStatus(getJobStore());
}

function clearStartupScoreTimer(): void {
  if (startupScoreTimer) {
    clearTimeout(startupScoreTimer);
    startupScoreTimer = null;
  }
}

/**
 * Synchronously latches job-search shutdown so neither store notifications nor
 * the startup scoring timer can resurrect a `fit_batch` runner during quit.
 */
export function beginJobSearchShutdown(): void {
  closing = true;
  clearStartupScoreTimer();
  clearPendingJobChanges();
  unsubscribeStoreChanges?.();
  unsubscribeStoreChanges = null;
  createSearchService = null;
  const current = searchService;
  searchService = null;
  current?.suspend?.();
}

registerServiceStopper(beginJobSearchShutdown);

/** Sends to every window that asked for job changes. */
export function broadcastToJobSubscribers(channel: string, payload: unknown) {
  for (const contents of subscribers) {
    if (contents.isDestroyed()) subscribers.delete(contents);
    else contents.send(channel, payload);
  }
}

/** Returns true once quit teardown has latched job search shut. */
export function isJobSearchShuttingDown(): boolean {
  return closing;
}

/** Re-arms job search after a test harness reset; production quit latches stay sticky. */
export function rearmJobSearchForStartup(): void {
  closing = false;
}

/** Main supplies how to build the search once the browser and AI exist. */
export function setJobSearchServiceFactory(
  factory: () => Promise<JobSearchService>,
): void {
  // Never let late runtime startup clear an active quit latch and reopen fit_batch.
  if (closing) return;
  createSearchService = factory;
}

export async function getSearchService(): Promise<JobSearchService> {
  if (closing) throw new Error("Job search is shutting down.");
  if (searchService) return searchService;
  const stopGenerationAtStart = searchStopGeneration;
  if (!createSearchService) {
    // The search runs on Job Finder's browser and AI; starting its runtime
    // registers how to build it.
    const { startJobFinderRuntime } = await import("./job-finder/startup/runtime");
    await startJobFinderRuntime();
  }
  if (closing) throw new Error("Job search is shutting down.");
  if (!createSearchService) {
    throw new Error("Search could not start. Try again in a moment.");
  }
  const pending = (searchServicePending ??= createSearchService().then(
    (service): JobSearchService => {
      if (closing) {
        service.suspend?.();
        throw new Error("Job search is shutting down.");
      }
      if (searchServicePending !== pending) return service;
      // If stop_search arrived while this runner was booting (potentially after
      // it already read an interrupted `running` row from SQLite), stop it
      // synchronously before exposing the service or starting new work.
      if (searchStopGeneration !== stopGenerationAtStart) {
        service.stop();
      }
      searchService = service;
      // What main sends is checked here; the preload passes it through. A bad
      // status is dropped with a warning rather than thrown into the runner.
      service.onStatus((status) => {
        const checked = JobSearchStatusSchema.safeParse(status);
        if (checked.success) {
          broadcastToJobSubscribers(JOBS_SEARCH_STATUS_CHANNEL, checked.data);
          for (const listener of [...searchStatusListeners]) {
            try {
              listener(checked.data);
            } catch {
              // Isolate main-process listener errors.
            }
          }
        } else
          console.warn(
            "[Desktop] Dropped a malformed search status.",
            checked.error,
          );
      });
      return service;
    },
  ));
  try {
    return await pending;
  } catch (error) {
    if (searchServicePending === pending) searchServicePending = null;
    throw error;
  }
}

export async function refreshDailyFits(signal: AbortSignal): Promise<string> {
  const service = await getSearchService();
  return service.refreshDailyFits(signal);
}

/** Scores new jobs and saved jobs that are due for a refresh. */
export function scoreUnscoredJobs(): void {
  if (closing) return;
  const stopGeneration = searchStopGeneration;
  void getSearchService()
    .then((service) => {
      // Stop may have come while the search was still starting.
      if (searchStopGeneration !== stopGeneration) return;
      if (!closing && searchService === service) return service.scoreUnscored();
    })
    .catch((error: unknown) => {
      if (closing) return;
      console.warn("[Desktop] Could not score saved jobs.", error);
    });
}

let runner: RunJobCommand | null = null;
let runnerPromise: Promise<RunJobCommand> | null = null;

async function getJobCommandRunner(): Promise<RunJobCommand> {
  if (runner) return runner;
  runnerPromise ??= import("@nestor/job-finder/job-commands").then(
    ({ createJobCommandRunner }) => {
      runner ??= createJobCommandRunner({
        store: getJobStore(),
        search: getSearchService,
        siteProfiles: async () => {
          const { startJobFinderRuntime } =
            await import("./job-finder/startup/runtime");
          return (await startJobFinderRuntime()).siteProfiles;
        },
        currentSearch: () => searchService,
        onStopPendingSearch: () => {
          searchStopGeneration += 1;
          if (searchService) return;
          const persisted = JobSearchStatusSchema.safeParse(
            readPersistedJobSearchStatus(getJobStore()),
          );
          if (persisted.success) {
            broadcastToJobSubscribers(
              JOBS_SEARCH_STATUS_CHANNEL,
              persisted.data,
            );
            for (const listener of [...searchStatusListeners]) {
              try {
                listener(persisted.data);
              } catch {
                // Isolate main-process listener errors.
              }
            }
          }
        },
        readScorerRoute: async () => {
          // Fit may use a different model and price from the primary client.
          const { resolveDesktopAiRouting } =
            await import("./ai-provider-control");
          const routing = resolveDesktopAiRouting();
          const route = routing.stages.fit ?? routing.primary;
          return { model: route.model, provider: route.baseUrl };
        },
      });
      return runner;
    },
  );
  try {
    return await runnerPromise;
  } catch (error) {
    runnerPromise = null;
    throw error;
  }
}

/** The same commands the screens use; the Assistant calls this directly. */
export async function runJobCommand<K extends JobCommandName>(
  name: K,
  input: unknown,
): Promise<JobCommandOutputs[K]> {
  // Fast-path launch-critical reads so opening Home never waits to load the
  // full job-commands module graph (source probes, profile commands, etc.).
  if (!runner) {
    if (name === "stage_counts") {
      JOB_COMMANDS.stage_counts.input.parse(input ?? {});
      return getJobStore().stageCounts() as JobCommandOutputs[K];
    }
    if (name === "search_status") {
      JOB_COMMANDS.search_status.input.parse(input ?? {});
      return getCurrentJobSearchStatus() as JobCommandOutputs[K];
    }
    if (name === "get_job") {
      const { id } = JOB_COMMANDS.get_job.input.parse(input ?? {});
      return getJobStore().getJob(id) as JobCommandOutputs[K];
    }
    if (name === "list_jobs") {
      const parsed = JOB_COMMANDS.list_jobs.input.parse(input ?? {});
      return getJobStore().listJobs(parsed) as JobCommandOutputs[K];
    }
  }
  if (
    name === "move_jobs" &&
    JOB_COMMANDS.move_jobs.input.parse(input).to === "shortlisted"
  ) {
    // The resume writer starts with the runtime.
    const { startJobFinderRuntime } = await import("./job-finder/startup/runtime");
    await startJobFinderRuntime();
  }
  // Stop in the first seconds also calls off the scoring that startup planned.
  if (name === "stop_search") clearStartupScoreTimer();
  const execute = await getJobCommandRunner();
  return execute(name, input);
}

function fromMainFrame(event: IpcMainInvokeEvent): boolean {
  return event.senderFrame === event.sender.mainFrame;
}

/**
 * Opens the job store and subscribes change broadcast + startup scoring timer.
 * Safe to invoke right after `createMainWindow()` so SQLite open overlaps with
 * Chromium spawning the renderer process.
 */
export function attachJobStoreWatchers(): void {
  closing = false;
  clearStartupScoreTimer();
  clearPendingJobChanges();
  unsubscribeStoreChanges?.();
  const store = getJobStore();
  const hasSavedFits = () => {
    const { found, shortlisted, resume, hidden } = store.stageCounts();
    return found + shortlisted + resume + hidden > 0;
  };
  unsubscribeStoreChanges = store.onChange((change) => {
    if (closing) return;
    if (!searchService && change.cause === "application_fit")
      scoreUnscoredJobs();
    if (
      !searchService &&
      (change.cause === "profile" || change.cause === "settings") &&
      hasSavedFits()
    ) {
      void getSearchService()
        .then((service) => {
          if (!closing && searchService === service)
            service.scheduleProfileFit();
        })
        .catch((error: unknown) => {
          if (closing) return;
          console.warn(
            "[Desktop] Could not schedule saved-job scoring.",
            error,
          );
        });
    }
    // Checked here, since the preload passes it through. A bad change is
    // dropped rather than thrown into the write that made it.
    const checked = JobChangeSchema.safeParse(change);
    const shouldBroadcastColdStatus =
      !searchService &&
      (subscribers.size > 0 || searchStatusListeners.size > 0) &&
      (change.cause === "found" ||
        change.cause === "fit" ||
        change.cause === "move" ||
        change.cause === "undo" ||
        change.cause === "stage" ||
        change.cause === "profile" ||
        change.cause === "settings" ||
        change.cause === "saved_answers" ||
        change.cause === "application_fit");
    if (checked.success) {
      if (COALESCED_JOB_CHANGE_CAUSES.has(checked.data.cause)) {
        const prior = pendingCoalescedChanges.get(checked.data.cause);
        pendingCoalescedChanges.set(
          checked.data.cause,
          prior ? mergeJobChange(prior, checked.data) : checked.data,
        );
        if (shouldBroadcastColdStatus) pendingPersistedStatusBroadcast = true;
        if (!jobChangeCoalesceTimer) {
          jobChangeCoalesceTimer = setTimeout(
            flushPendingJobChanges,
            JOBS_CHANGED_COALESCE_MS,
          );
          jobChangeCoalesceTimer.unref?.();
        }
        return;
      }
      // Flush any queued background burst first so interactive mutations
      // (move, undo, stage, application, resume, settings, profile) arrive
      // immediately and in causal order.
      if (pendingCoalescedChanges.size > 0 || pendingPersistedStatusBroadcast) {
        flushPendingJobChanges();
      }
      broadcastToJobSubscribers(JOBS_CHANGED_CHANNEL, checked.data);
    } else {
      console.warn("[Desktop] Dropped a malformed job change.", checked.error);
    }
    // Keep search/fit status truthful before the runner has booted.
    if (shouldBroadcastColdStatus) {
      broadcastPersistedSearchStatus();
    }
  });
  if (
    store.searches.latest()?.state === "running" ||
    hasSavedFits() ||
    createSearchSourcesStore(store).pendingRateLimitContinuations().length > 0
  ) {
    startupScoreTimer = setTimeout(() => {
      startupScoreTimer = null;
      if (!closing) scoreUnscoredJobs();
    }, 5_000);
    startupScoreTimer.unref?.();
  }
}

/** Registered at startup, so the first screen never waits on old services. */
export function registerJobRoutes(
  ipcMain: IpcMain,
  options: { deferStoreOpen?: boolean } = {},
): void {
  ipcMain.handle(JOBS_RUN_CHANNEL, (event, request: unknown) => {
    if (!fromMainFrame(event)) throw new Error("Not allowed.");
    const { name, input } = (request ?? {}) as {
      name?: unknown;
      input?: unknown;
    };
    return runJobCommand(String(name) as JobCommandName, input);
  });
  ipcMain.handle(JOBS_SEARCH_PALETTE_CHANNEL, (event, request: unknown) => {
    if (!fromMainFrame(event)) throw new Error("Not allowed.");
    const { text, perStage } = (request ?? {}) as {
      text?: unknown;
      perStage?: unknown;
    };
    return getJobStore().searchPalette(
      typeof text === "string" ? text : "",
      typeof perStage === "number" ? perStage : 8,
    );
  });
  ipcMain.handle(JOBS_SUBSCRIBE_CHANNEL, (event) => {
    if (!fromMainFrame(event)) throw new Error("Not allowed.");
    const contents = event.sender;
    if (!subscribers.has(contents)) {
      subscribers.add(contents);
      contents.once("destroyed", () => subscribers.delete(contents));
    }
    return { ok: true as const };
  });
  if (!options.deferStoreOpen) {
    attachJobStoreWatchers();
  }
}

/** Reset everything: stops the search and starts the next one fresh. */
export async function discardJobSearch(): Promise<void> {
  const pending = searchServicePending;
  const current = searchService;
  searchService = null;
  searchServicePending = null;
  const service = current ?? (await pending?.catch(() => null));
  service?.stop();
  service?.suspend?.();
}

/** Quit interrupts execution, while preserving the search's durable queue. */
export async function suspendJobSearch(): Promise<void> {
  const pending = searchServicePending;
  const current = searchService;
  beginJobSearchShutdown();
  searchServicePending = null;
  const resolved = await pending?.catch(() => null);
  if (resolved && resolved !== current) resolved.suspend?.();
}
