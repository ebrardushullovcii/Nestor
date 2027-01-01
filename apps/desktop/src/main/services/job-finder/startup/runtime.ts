import type { ProfileService } from "@nestor/job-finder/profile-service";

import { stopResumeService } from "../../resumes";
import { stopApplicationService } from "../../applications";

import { stopReplyCheckService } from "../../replies";
import { getEmbeddedBrowser } from "../../browser/embedded-browser";
import { closeEmbeddedBrowserIfLoaded } from "../../browser/load-embedded-browser";

import {
  beginJobSearchShutdown,
  rearmJobSearchForStartup,
  suspendJobSearch,
} from "../../job-commands";
import {
  rearmDailyRunForStartup,
  stopDailyRunScheduler,
} from "../../daily-run";

import { shutdownDiscoveryFeedWorkers } from "../discovery/discovery-cpu";

import {
  type JobFinderRuntime,
  createJobFinderRuntime,
  type JobFinderRuntimeState,
  usesEmbeddedBrowserHost,
} from "./runtime-services";

export { createDesktopBrowserRuntime } from "./browser-runtime";
export type { JobFinderRuntime } from "./runtime-services";

const runtimeState: JobFinderRuntimeState = {
  runtimePromise: undefined,
  activeSiteProfiles: undefined,
  activeBoardSchedule: undefined,
  activeReplySchedule: undefined,
  overrideEnv: null,
  closing: false,
  stopWatchingApplyActivity: null,
};

/**
 * The person started work: a search, a retry, an application, a send, a
 * chat message. Closing the browser stops what it was running and keeps
 * background work from reopening it; a deliberate start may open it again.
 */
export function noteExplicitUserStart(): void {
  if (
    usesEmbeddedBrowserHost({
      ...process.env,
      ...(runtimeState.overrideEnv ?? {}),
    })
  )
    getEmbeddedBrowser().clearPersonPause();
}

/** Starts Job Finder's runtime once; every caller shares it. */
export function startJobFinderRuntime(): Promise<JobFinderRuntime> {
  if (runtimeState.runtimePromise) return runtimeState.runtimePromise;
  if (runtimeState.closing)
    return Promise.reject(new Error("Job Finder is closing."));
  const starting = createJobFinderRuntime(
    runtimeState,
    noteExplicitUserStart,
    runtimeState.overrideEnv ?? undefined,
  );
  runtimeState.runtimePromise = starting;
  void starting.catch(() => {
    if (runtimeState.runtimePromise === starting)
      runtimeState.runtimePromise = undefined;
  });
  return starting;
}

export async function getProfileService(): Promise<ProfileService> {
  return (await startJobFinderRuntime()).profileService;
}

export function beginJobFinderShutdown(): void {
  runtimeState.closing = true;
  runtimeState.stopWatchingApplyActivity?.();
  runtimeState.stopWatchingApplyActivity = null;
  // Stop dispatching new fit_batch, application, or resume attempts
  // synchronously before any async teardown or browser target disposal runs.
  stopDailyRunScheduler();
  beginJobSearchShutdown();
  runtimeState.activeSiteProfiles?.shutdown();
  runtimeState.activeSiteProfiles = undefined;
  runtimeState.activeBoardSchedule?.shutdown();
  runtimeState.activeBoardSchedule = undefined;
  runtimeState.activeReplySchedule?.shutdown();
  runtimeState.activeReplySchedule = undefined;
  stopReplyCheckService();
  stopApplicationService();
  stopResumeService();
}

export async function setJobFinderRuntimeTestEnv(
  env: Partial<NodeJS.ProcessEnv> | null,
) {
  await shutdownJobFinderRuntime();
  runtimeState.overrideEnv = env;
  runtimeState.closing = false;
  rearmJobSearchForStartup();
  rearmDailyRunForStartup();
}

/** Stops a running site check, the resume writer and Apply. */
export async function shutdownJobFinderRuntime() {
  beginJobFinderShutdown();
  await suspendJobSearch();
  const starting = runtimeState.runtimePromise;
  runtimeState.runtimePromise = undefined;
  let browserRuntime: JobFinderRuntime["browserRuntime"] | undefined;
  if (starting) {
    const runtime = await starting.catch((error: unknown) => {
      console.warn(
        "[Desktop] Job Finder did not start before shutdown.",
        error,
      );
      return undefined;
    });
    runtime?.applicationService.stop();
    await runtime?.profileService.stop();
    stopResumeService();
    browserRuntime = runtime?.browserRuntime;
  }
  const results = await Promise.allSettled([
    browserRuntime?.close?.(),
    shutdownDiscoveryFeedWorkers(),
    closeEmbeddedBrowserIfLoaded(),
  ]);
  const firstRejection = results.find(
    (result): result is PromiseRejectedResult => result.status === "rejected",
  );
  if (firstRejection) throw firstRejection.reason;
}
