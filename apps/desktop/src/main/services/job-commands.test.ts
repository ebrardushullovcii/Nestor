import { setImmediate } from "node:timers/promises";
import { openJobStore, type JobStore } from "@nestor/db/job-store";
import type { IpcMain } from "electron";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type * as JobCommands from "./job-commands";

let store: JobStore;
let commands: typeof JobCommands;

vi.mock("./job-store", () => ({ getJobStore: () => store }));

beforeEach(async () => {
  store = openJobStore(":memory:");
  vi.resetModules();
  commands = await import("./job-commands");
  commands.registerJobRoutes({ handle: vi.fn() } as unknown as IpcMain);
});

afterEach(async () => {
  await commands.suspendJobSearch();
  store.close();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function searchService() {
  return {
    start: vi.fn(),
    stop: vi.fn(),
    suspend: vi.fn(),
    retrySource: vi.fn(),
    keepReading: vi.fn(),
    scheduleProfileFit: vi.fn(),
    onStatus: vi.fn(() => () => undefined),
    status: () => ({
      fitRunning: true,
      search: null,
      sources: [],
      progress: null,
      sourceRevision: 0,
    }),
    scoreUnscored: vi
      .fn<JobCommands.JobSearchService["scoreUnscored"]>()
      .mockResolvedValue(0),
  } satisfies JobCommands.JobSearchService;
}

function invalidateApplicationFits() {
  store.notify({
    cause: "application_fit",
    stages: ["found"],
    ids: [1],
    searchId: null,
  });
}

it.each(["stop", "discard", "suspend"] as const)(
  "does not restart fit scoring after %s while an application fit refresh waits",
  async (action) => {
    const service = searchService();
    const pass = deferred<number>();
    service.scoreUnscored.mockReturnValueOnce(pass.promise);
    commands.setJobSearchServiceFactory(() => Promise.resolve(service));
    commands.scoreUnscoredJobs();
    await setImmediate();
    expect(service.scoreUnscored).toHaveBeenCalledOnce();

    invalidateApplicationFits();
    await setImmediate();
    if (action === "stop") await commands.runJobCommand("stop_search", {});
    else if (action === "discard") await commands.discardJobSearch();
    else await commands.suspendJobSearch();
    pass.resolve(0);
    await setImmediate();

    if (action !== "suspend") expect(service.stop).toHaveBeenCalledOnce();
    if (action !== "stop") expect(service.suspend).toHaveBeenCalledOnce();
    expect(service.scoreUnscored).toHaveBeenCalledOnce();
  },
);

it("discards a runner being created for an application fit refresh before scoring", async () => {
  const service = searchService();
  const start = deferred<JobCommands.JobSearchService>();
  const factory = vi.fn(() => start.promise);
  commands.setJobSearchServiceFactory(factory);

  invalidateApplicationFits();
  expect(factory).toHaveBeenCalledOnce();
  const discard = commands.discardJobSearch();
  start.resolve(service);
  await discard;
  await setImmediate();

  expect(service.stop).toHaveBeenCalledOnce();
  expect(service.suspend).toHaveBeenCalledOnce();
  expect(service.onStatus).not.toHaveBeenCalled();
  expect(service.scoreUnscored).not.toHaveBeenCalled();
});

it("never resurrects a fit_batch runner from store changes or startup scoring after suspendJobSearch / beginJobSearchShutdown", async () => {
  const service = searchService();
  const factory = vi.fn(() => Promise.resolve(service));
  commands.setJobSearchServiceFactory(factory);
  commands.scoreUnscoredJobs();
  await setImmediate();
  expect(factory).toHaveBeenCalledTimes(1);
  expect(service.scoreUnscored).toHaveBeenCalledTimes(1);

  await commands.suspendJobSearch();
  expect(service.suspend).toHaveBeenCalledTimes(1);

  // Late runtime initialization attempting to install a search factory after shutdown
  // must stay latched shut and never reopen fit_batch.
  const lateFactory = vi.fn(() => Promise.resolve(searchService()));
  commands.setJobSearchServiceFactory(lateFactory);

  // Store notifications fired during/after shutdown (e.g. from applicationService.stop()
  // or profileService.stop()) and direct scoreUnscoredJobs calls must never recreate
  // the search service or kick off another fit_batch.
  invalidateApplicationFits();
  store.notify({ cause: "profile", stages: [], ids: null, searchId: null });
  store.notify({ cause: "settings", stages: [], ids: null, searchId: null });
  commands.scoreUnscoredJobs();
  await setImmediate();

  expect(factory).toHaveBeenCalledTimes(1);
  expect(lateFactory).not.toHaveBeenCalled();
  expect(service.scoreUnscored).toHaveBeenCalledTimes(1);
  expect(service.scheduleProfileFit).not.toHaveBeenCalled();
});
