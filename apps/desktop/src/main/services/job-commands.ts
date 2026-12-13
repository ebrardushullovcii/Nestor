import {
  JOB_COMMANDS,
  JOBS_CHANGED_CHANNEL,
  JOBS_RUN_CHANNEL,
  JOBS_SEARCH_STATUS_CHANNEL,
  JOBS_SUBSCRIBE_CHANNEL,
  JobChangeSchema,
  JobSearchStatusSchema,
  type JobCommandName,
  type JobSearchStatus,
} from "@nestor/contracts";
import { createSearchSourcesStore } from "@nestor/db/job-store";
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
let startupScoreTimer: ReturnType<typeof setTimeout> | null = null;
let unsubscribeStoreChanges: (() => void) | null = null;
const subscribers = new Set<WebContents>();
const searchStatusListeners = new Set<(status: JobSearchStatus) => void>();

/** Subscribes main-process listeners to search status without starting a runner. */
export function onJobSearchStatus(
  listener: (status: JobSearchStatus) => void,
): () => void {
  searchStatusListeners.add(listener);
  return () => {
    searchStatusListeners.delete(listener);
  };
}

/** Reads the active runner's status synchronously if loaded, otherwise SQLite's latest. */
export function getCurrentJobSearchStatus(): JobSearchStatus {
  if (searchService) return searchService.status();
  return {
    search: getJobStore().searches.latest(),
    sources: [],
    progress: null,
    sourceRevision: 0,
  };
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

async function getSearchService(): Promise<JobSearchService> {
  if (closing) throw new Error("Job search is shutting down.");
  if (searchService) return searchService;
  if (!createSearchService) {
    // The search runs on Job Finder's browser and AI; starting its runtime
    // registers how to build it.
    const { startJobFinderRuntime } = await import("./job-finder/runtime");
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
  void getSearchService()
    .then((service) => {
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
        currentSearch: () => searchService,
        readScorerRoute: async () => {
          // Fit may use a different model and price from the primary client.
          const { resolveDesktopAiRouting } = await import(
            "./ai-provider-control"
          );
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
) {
  if (
    name === "move_jobs" &&
    JOB_COMMANDS.move_jobs.input.parse(input).to === "shortlisted"
  ) {
    // The resume writer starts with the runtime.
    const { startJobFinderRuntime } = await import("./job-finder/runtime");
    await startJobFinderRuntime();
  }
  const execute = await getJobCommandRunner();
  return execute(name, input);
}

function fromMainFrame(event: IpcMainInvokeEvent): boolean {
  return event.senderFrame === event.sender.mainFrame;
}

/** Registered at startup, so the first screen never waits on old services. */
export function registerJobRoutes(ipcMain: IpcMain): void {
  ipcMain.handle(JOBS_RUN_CHANNEL, (event, request: unknown) => {
    if (!fromMainFrame(event)) throw new Error("Not allowed.");
    const { name, input } = (request ?? {}) as {
      name?: unknown;
      input?: unknown;
    };
    return runJobCommand(String(name) as JobCommandName, input);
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
  closing = false;
  clearStartupScoreTimer();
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
    if (checked.success)
      broadcastToJobSubscribers(JOBS_CHANGED_CHANNEL, checked.data);
    else
      console.warn("[Desktop] Dropped a malformed job change.", checked.error);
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
