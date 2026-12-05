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
import {
  createJobCommandRunner,
  type JobSearchControl,
  type RunJobCommand,
} from "@nestor/job-finder/job-commands";
import type { IpcMain, IpcMainInvokeEvent, WebContents } from "electron";

import { getJobStore } from "./job-store";

/** A search runner that also reports its progress. */
export interface JobSearchService extends JobSearchControl {
  scheduleProfileFit(): void;
  suspend?(): void;
  onStatus(listener: (status: JobSearchStatus) => void): () => void;
}

let searchService: JobSearchService | null = null;
let searchServicePending: Promise<JobSearchService> | null = null;
let createSearchService: (() => Promise<JobSearchService>) | null = null;
const subscribers = new Set<WebContents>();

/** Sends to every window that asked for job changes. */
export function broadcastToJobSubscribers(channel: string, payload: unknown) {
  for (const contents of subscribers) {
    if (contents.isDestroyed()) subscribers.delete(contents);
    else contents.send(channel, payload);
  }
}

/** Main supplies how to build the search once the browser and AI exist. */
export function setJobSearchServiceFactory(
  factory: () => Promise<JobSearchService>,
): void {
  createSearchService = factory;
}

async function getSearchService(): Promise<JobSearchService> {
  if (searchService) return searchService;
  if (!createSearchService) {
    // The search runs on Job Finder's browser and AI; starting its runtime
    // registers how to build it.
    const { startJobFinderRuntime } = await import("./job-finder/runtime");
    await startJobFinderRuntime();
  }
  if (!createSearchService) {
    throw new Error("Search could not start. Try again in a moment.");
  }
  const pending = (searchServicePending ??= createSearchService().then(
    (service): JobSearchService => {
      if (searchServicePending !== pending) return service;
      searchService = service;
      // What main sends is checked here; the preload passes it through. A bad
      // status is dropped with a warning rather than thrown into the runner.
      service.onStatus((status) => {
        const checked = JobSearchStatusSchema.safeParse(status);
        if (checked.success)
          broadcastToJobSubscribers(JOBS_SEARCH_STATUS_CHANNEL, checked.data);
        else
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

/** Scores new jobs and saved jobs that are due for a refresh. */
export function scoreUnscoredJobs(): void {
  void getSearchService()
    .then((service) => {
      if (searchService === service) return service.scoreUnscored();
    })
    .catch((error: unknown) => {
      console.warn("[Desktop] Could not score saved jobs.", error);
    });
}

let runner: RunJobCommand | null = null;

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
  runner ??= createJobCommandRunner({
    store: getJobStore(),
    search: getSearchService,
    currentSearch: () => searchService,
    readScorerRoute: async () => {
      const { createDesktopJobFinderAiClient } = await import(
        "./job-finder/runtime"
      );
      const status = createDesktopJobFinderAiClient().getStatus();
      return {
        model: status.model,
        provider: status.baseUrl ?? status.label,
      };
    },
  });
  return runner(name, input);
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
  const store = getJobStore();
  const hasSavedFits = () => {
    const { found, shortlisted, resume, hidden } = store.stageCounts();
    return found + shortlisted + resume + hidden > 0;
  };
  store.onChange((change) => {
    if (!searchService && change.cause === "application_fit")
      scoreUnscoredJobs();
    if (
      !searchService &&
      (change.cause === "profile" || change.cause === "settings") &&
      hasSavedFits()
    ) {
      void getSearchService()
        .then((service) => service.scheduleProfileFit())
        .catch((error: unknown) => {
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
    setTimeout(scoreUnscoredJobs, 5_000).unref?.();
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
  searchService = null;
  searchServicePending = null;
  (current ?? (await pending?.catch(() => null)))?.suspend?.();
}
