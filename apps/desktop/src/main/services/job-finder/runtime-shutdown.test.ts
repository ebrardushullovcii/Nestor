import { describe, expect, test, vi } from "vitest";

const calls: string[] = [];

vi.mock("../applications", () => ({
  startApplicationService: vi.fn(),
  stopApplicationService: vi.fn(() => {
    calls.push("stopApplicationService");
  }),
}));

vi.mock("../job-commands", () => ({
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

vi.mock("../resumes", () => ({
  startResumeService: vi.fn(),
  stopResumeService: vi.fn(() => {
    calls.push("stopResumeService");
  }),
}));

vi.mock("../browser/load-embedded-browser", () => ({
  closeEmbeddedBrowserIfLoaded: vi.fn(() => {
    calls.push("closeEmbeddedBrowserIfLoaded");
    return Promise.resolve();
  }),
  loadEmbeddedBrowser: vi.fn(),
}));

describe("Job Finder graceful shutdown ordering", () => {
  test("beginJobFinderShutdown stops job search, applications, and resumes synchronously and blocks late runtime starts", async () => {
    calls.length = 0;
    const {
      beginJobFinderShutdown,
      setJobFinderRuntimeTestEnv,
      startJobFinderRuntime,
    } = await import("./runtime");
    try {
      beginJobFinderShutdown();
      expect(calls).toEqual([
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
    const { shutdownJobFinderRuntime } = await import("./runtime");
    await shutdownJobFinderRuntime();
    expect(calls).toEqual([
      "beginJobSearchShutdown",
      "stopApplicationService",
      "stopResumeService",
      "suspendJobSearch",
      "closeEmbeddedBrowserIfLoaded",
    ]);
  });
});
