import { expect, it, vi } from "vitest";
import { importJobFinderServices } from "./import-job-finder-services";

const steps = vi.hoisted(() => [] as string[]);
vi.mock("node:timers/promises", () => ({
  scheduler: {
    yield: () =>
      new Promise<void>((resolve) => {
        setImmediate(() => {
          steps.push("yield");
          resolve();
        });
      }),
  },
}));
vi.mock("../services/resumes", () => {
  steps.push("resumes");
  return {};
});
vi.mock("../services/applications", () => {
  steps.push("applications");
  return {};
});
vi.mock("@nestor/job-finder/profile-service", () => {
  steps.push("profile");
  return {};
});
vi.mock("../services/job-finder/runtime", () => {
  steps.push("runtime");
  return { startJobFinderRuntime: vi.fn() };
});

it("yields between background imports and leaves queue startup to the quit-aware controller", async () => {
  expect(steps).toEqual([]);
  const runtime = await importJobFinderServices();
  expect(steps).toEqual([
    "yield",
    "resumes",
    "yield",
    "applications",
    "yield",
    "profile",
    "yield",
    "runtime",
  ]);
  expect(runtime.startJobFinderRuntime).not.toHaveBeenCalled();
});
