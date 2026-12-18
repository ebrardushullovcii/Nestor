import { setImmediate } from "node:timers/promises";
import {
  JOBS_CHANGED_CHANNEL,
  JOBS_SUBSCRIBE_CHANNEL,
  JobSearchSettingsSchema,
  SelectedFitPreviewResultSchema,
} from "@nestor/contracts";
import {
  createSearchSourcesStore,
  openJobStore,
  type JobStore,
} from "@nestor/db/job-store";
import type { IpcMain } from "electron";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type * as JobCommands from "./job-commands";

let store: JobStore;
let commands: typeof JobCommands;

vi.mock("./job-store", () => ({ getJobStore: () => store }));
vi.mock("./ai-provider-control", () => ({
  resolveDesktopAiRouting: () => ({
    primary: { model: "default", baseUrl: "https://provider.example.test" },
    stages: {
      fit: {
        model: "muse-ember-1.1-free",
        baseUrl: "https://opencode.ai/zen/go/v1",
      },
    },
  }),
}));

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
    refreshDailyFits: vi.fn(),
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

it("previews locally on the Fit route and dispatches only the frozen open IDs", async () => {
  const service = searchService();
  const factory = vi.fn(() => Promise.resolve(service));
  commands.setJobSearchServiceFactory(factory);
  store.db.exec(`
    INSERT INTO jobs (id, stage, stage_at, title, company, location, found_at, seen_at, source_label, url)
      VALUES (1,'found',1,'Engineer','Studio','Remote',1,1,'Board','https://example.test/1'),
             (2,'found',1,'Designer','Studio','Remote',1,1,'Board','https://example.test/2');
    INSERT INTO job_details (job_id, description) VALUES (1,'C++'), (2,'C#');
  `);
  const filter = { stage: "found", review: "all", text: "C++" };
  const preview = await commands.runJobCommand("rescore_selected_preview", {
    filter,
  });
  expect(SelectedFitPreviewResultSchema.parse(preview)).toMatchObject({
    ids: [1],
    rowCount: 1,
    modelLabel: "muse-ember-1.1-free",
    estimatedAllowanceUsd: 0,
    usesBaselinePricing: false,
  });
  const empty = await commands.runJobCommand("rescore_selected_preview", {
    filter,
    except: [1],
  });
  expect(SelectedFitPreviewResultSchema.parse(empty)).toMatchObject({
    ids: [],
    rowCount: 0,
  });
  await expect(
    commands.runJobCommand("rescore_selected_jobs", { ids: empty.ids }),
  ).rejects.toThrow();
  expect(factory).not.toHaveBeenCalled();
  store
    .sql("UPDATE job_details SET description = ? WHERE job_id = 2")
    .run("C++");
  await commands.runJobCommand("rescore_selected_jobs", { ids: preview.ids });
  expect(service.scoreUnscored).toHaveBeenCalledExactlyOnceWith(true, [1]);
});

it("clears a pending normal viewport when the person opens saved review", async () => {
  const start = deferred<JobCommands.JobSearchService>();
  const prioritizeFit = vi.fn();
  commands.setJobSearchServiceFactory(() => start.promise);
  await commands.runJobCommand("prioritize_fit", { ids: [1] });
  await commands.runJobCommand("prioritize_fit", { ids: [] });
  start.resolve({ ...searchService(), prioritizeFit });
  await setImmediate();
  expect(prioritizeFit).not.toHaveBeenCalled();
});

it("joins the existing search service and propagates Daily Fit failures", async () => {
  const service = searchService();
  const factory = vi.fn(() => Promise.resolve(service));
  commands.setJobSearchServiceFactory(factory);
  commands.scoreUnscoredJobs();
  await setImmediate();
  const { signal } = new AbortController();
  service.refreshDailyFits.mockRejectedValueOnce(new Error("Fit failed"));
  await expect(commands.refreshDailyFits(signal)).rejects.toThrow("Fit failed");
  expect(service.refreshDailyFits).toHaveBeenCalledWith(signal);
  expect(factory).toHaveBeenCalledOnce();
});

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

it("reads persisted partial sites and pending/deferred fit counts on cold search_status without booting the search runner", async () => {
  const factory = vi.fn(() => Promise.resolve(searchService()));
  commands.setJobSearchServiceFactory(factory);

  const search = store.searches.start(JobSearchSettingsSchema.parse({}), 3);
  createSearchSourcesStore(store).put(search.id, {
    sourceId: "1",
    label: "Board 1",
    url: "https://board-1.example.test/jobs",
    state: "partial",
    lane: "http",
    phase: null,
    cards: 20,
    related: 4,
    unrelated: 16,
    seen: 0,
    failedReads: 0,
    found: 4,
    added: 4,
    hidden: 0,
    message: "Quick stopped early.",
  });
  store.searches.finish(search.id, "done", null);
  store.db.exec(`
    INSERT INTO jobs (id, stage, stage_at, title, company, location, found_at, seen_at, source_label, url, fit_score, fit_stale)
      VALUES (1,'found',1,'Eng 1','Acme','Remote',1,1,'Board','https://example.test/1',-1,0),
             (2,'found',1,'Eng 2','Acme','Remote',1,1,'Board','https://example.test/2',75,4);
    INSERT INTO job_details (job_id, description) VALUES (1,'Body 1'), (2,'Body 2');
  `);

  const cold = await commands.runJobCommand("search_status", {});
  expect(cold).toMatchObject({
    fitRunning: false,
    fitChecking: 1,
    fitRechecking: 0,
    fitDeferred: 1,
    progress: { partial: 1, failed: 0 },
  });
  expect(factory).not.toHaveBeenCalled();
});

it("stops an interrupted running search while the search service is booting and calls stop when it resolves", async () => {
  const service = searchService();
  const start = deferred<JobCommands.JobSearchService>();
  const factory = vi.fn(() => start.promise);
  commands.setJobSearchServiceFactory(factory);

  const search = store.searches.start(JobSearchSettingsSchema.parse({}), 1);
  createSearchSourcesStore(store).put(search.id, {
    sourceId: "1",
    label: "Board 1",
    url: "https://board-1.example.test/jobs",
    state: "searching",
    lane: "http",
    phase: "http",
    cards: 3,
    related: 1,
    unrelated: 2,
    seen: 0,
    failedReads: 0,
    found: 0,
    added: 0,
    hidden: 0,
    message: "Collecting listings.",
  });

  // Boot the search service asynchronously (as startup recovery does).
  commands.scoreUnscoredJobs();
  expect(factory).toHaveBeenCalledOnce();

  const observedStates: Array<string | null> = [];
  const off = commands.onJobSearchStatus((status) => {
    observedStates.push(status.search?.state ?? null);
  });

  try {
    const stopped = await commands.runJobCommand("stop_search", {});
    expect(stopped.search?.state).toBe("stopped");
    expect(store.searches.latest()?.state).toBe("stopped");
    expect(observedStates).toContain("stopped");

    start.resolve(service);
    await setImmediate();
    await setImmediate();

    expect(service.stop).toHaveBeenCalledOnce();
  } finally {
    off();
  }
});

it("coalesces rapid background jobs:changed bursts while flushing interactive mutations immediately", async () => {
  vi.useFakeTimers();
  try {
    const handlers = new Map<string, (...args: unknown[]) => unknown>();
    const sent: Array<{ channel: string; payload: unknown }> = [];
    const mainFrame = {};
    const sender = {
      mainFrame,
      isDestroyed: () => false,
      once: vi.fn(),
      send: (channel: string, payload: unknown) => {
        sent.push({ channel, payload });
      },
    };
    commands.registerJobRoutes({
      handle: (channel: string, fn: (...args: unknown[]) => unknown) => {
        handlers.set(channel, fn);
      },
    } as unknown as IpcMain);
    const subscribe = handlers.get(JOBS_SUBSCRIBE_CHANNEL)!;
    subscribe({ senderFrame: mainFrame, sender });

    store.notify({ cause: "found", stages: ["found"], ids: [1], searchId: "s1" });
    store.notify({ cause: "found", stages: ["hidden"], ids: [2], searchId: "s1" });
    store.notify({ cause: "fit", stages: ["found"], ids: [1], searchId: null });
    store.notify({ cause: "fit", stages: ["found"], ids: [2], searchId: null });

    // Background bursts stay buffered within the coalesce window.
    expect(
      sent.filter((item) => item.channel === JOBS_CHANGED_CHANNEL),
    ).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(commands.JOBS_CHANGED_COALESCE_MS);
    const coalesced = sent
      .filter((item) => item.channel === JOBS_CHANGED_CHANNEL)
      .map((item) => item.payload);
    expect(coalesced).toEqual([
      {
        cause: "found",
        stages: ["found", "hidden"],
        ids: [1, 2],
        searchId: "s1",
      },
      {
        cause: "fit",
        stages: ["found"],
        ids: [1, 2],
        searchId: null,
      },
    ]);

    // Interactive mutations flush any queued burst first and deliver immediately.
    sent.length = 0;
    store.notify({ cause: "found", stages: ["found"], ids: [3], searchId: "s1" });
    store.notify({
      cause: "move",
      stages: ["found", "shortlisted"],
      ids: [3],
      searchId: null,
    });
    const immediate = sent
      .filter((item) => item.channel === JOBS_CHANGED_CHANNEL)
      .map((item) => item.payload);
    expect(immediate).toEqual([
      { cause: "found", stages: ["found"], ids: [3], searchId: "s1" },
      {
        cause: "move",
        stages: ["found", "shortlisted"],
        ids: [3],
        searchId: null,
      },
    ]);
  } finally {
    vi.useRealTimers();
  }
});
