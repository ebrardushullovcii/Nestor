import { beforeAll, describe, expect, test, vi } from "vitest";
import type * as RuntimeModule from "./runtime";

const calls: string[] = [];

vi.mock("../../daily-run", () => ({
  rearmDailyRunForStartup: vi.fn(),
  stopDailyRunScheduler: vi.fn(() => {
    calls.push("stopDailyRunScheduler");
  }),
}));

vi.mock("../../applications", () => ({
  startApplicationService: vi.fn(),
  stopApplicationService: vi.fn(() => {
    calls.push("stopApplicationService");
  }),
}));

vi.mock("../../job-commands", () => ({
  beginJobSearchShutdown: vi.fn(() => {
    calls.push("beginJobSearchShutdown");
  }),
  isJobSearchShuttingDown: vi.fn(() => false),
  rearmJobSearchForStartup: vi.fn(),
  setJobSearchServiceFactory: vi.fn(),
  suspendJobSearch: vi.fn(() => {
    calls.push("suspendJobSearch");
    return Promise.resolve();
  }),
}));

vi.mock("../../resumes", () => ({
  startResumeService: vi.fn(),
  stopResumeService: vi.fn(() => {
    calls.push("stopResumeService");
  }),
}));

vi.mock("../../browser/load-embedded-browser", () => ({
  closeEmbeddedBrowserIfLoaded: vi.fn(() => {
    calls.push("closeEmbeddedBrowserIfLoaded");
    return Promise.resolve();
  }),
  loadEmbeddedBrowser: vi.fn(),
}));

describe("Job Finder graceful shutdown ordering", () => {
  let runtime: typeof RuntimeModule;

  beforeAll(async () => {
    runtime = await import("./runtime");
  }, 30_000);

  test("beginJobFinderShutdown stops job search, applications, and resumes synchronously and blocks late runtime starts", async () => {
    calls.length = 0;
    const {
      beginJobFinderShutdown,
      setJobFinderRuntimeTestEnv,
      startJobFinderRuntime,
    } = runtime;
    try {
      beginJobFinderShutdown();
      expect(calls).toEqual([
        "stopDailyRunScheduler",
        "beginJobSearchShutdown",
        "stopApplicationService",
        "stopResumeService",
      ]);
      await expect(startJobFinderRuntime()).rejects.toThrow(
        "Job Finder is closing.",
      );
    } finally {
      await setJobFinderRuntimeTestEnv(null);
    }
  });

  test("shutdownJobFinderRuntime stops queues synchronously before suspending searches and closing the embedded browser", async () => {
    calls.length = 0;
    const { shutdownJobFinderRuntime } = runtime;
    await shutdownJobFinderRuntime();
    expect(calls).toEqual([
      "stopDailyRunScheduler",
      "beginJobSearchShutdown",
      "stopApplicationService",
      "stopResumeService",
      "suspendJobSearch",
      "closeEmbeddedBrowserIfLoaded",
    ]);
  });
});
