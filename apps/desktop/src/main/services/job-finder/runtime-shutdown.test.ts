import { describe, expect, test, vi } from "vitest";

const calls: string[] = [];

vi.mock("../applications", () => ({
  startApplicationService: vi.fn(),
  stopApplicationService: vi.fn(() => {
    calls.push("stopApplicationService");
  }),
}));

vi.mock("../job-commands", () => ({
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

describe("Job Finder graceful shutdown ordering", () => {
  test("beginJobFinderShutdown stops the application queue synchronously and blocks late runtime starts", async () => {
    calls.length = 0;
    const {
      beginJobFinderShutdown,
      setJobFinderRuntimeTestEnv,
      startJobFinderRuntime,
    } = await import("./runtime");
    try {
      beginJobFinderShutdown();
      expect(calls).toEqual(["stopApplicationService"]);
      await expect(startJobFinderRuntime()).rejects.toThrow(
        "Job Finder is closing.",
      );
    } finally {
      await setJobFinderRuntimeTestEnv(null);
    }
  });

  test("shutdownJobFinderRuntime stops the application queue before suspending searches", async () => {
    calls.length = 0;
    const { shutdownJobFinderRuntime } = await import("./runtime");
    await shutdownJobFinderRuntime();
    expect(calls).toEqual(["stopApplicationService", "suspendJobSearch"]);
  });
});
