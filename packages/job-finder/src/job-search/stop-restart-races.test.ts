import {
  CandidateProfileSchema,
  JobDiscoveryTargetSchema,
  JobSearchPreferencesSchema,
  JobSearchSettingsSchema,
  type ListingCard,
} from "@nestor/contracts";
import {
  createSearchSourcesStore,
  openJobStore,
  type JobStore,
} from "@nestor/db/job-store";
import { setImmediate as yieldTurn } from "node:timers/promises";
import { afterEach, expect, test, vi } from "vitest";
import { createJobCommandRunner } from "../job-commands";
import type { JobSearchEngine } from "./engine";
import { createJobSearchRunner } from "./runner";
import type { JobSearchContext, JobSearchRunner } from "./types";

const stores: JobStore[] = [];
const runners: JobSearchRunner[] = [];

afterEach(() => {
  for (const runner of runners.splice(0)) runner.suspend();
  for (const store of stores.splice(0)) store.close();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const now = "2026-10-25T08:00:00Z";

function makeTarget(id: string, label: string, url: string) {
  return JobDiscoveryTargetSchema.parse({
    id,
    label,
    startingUrl: url,
  });
}

function makeContext(
  sources = [
    makeTarget("site-1", "Site One", "https://site-one.example/jobs"),
    makeTarget("site-2", "Site Two", "https://site-two.example/jobs"),
  ],
): JobSearchContext {
  return {
    profile: CandidateProfileSchema.parse({
      id: "synthetic",
      firstName: "Robin",
      lastName: "Ashford",
      fullName: "Robin Ashford",
      headline: "Staff Backend Engineer",
      summary: null,
      currentLocation: "United States",
      yearsExperience: 8,
      baseResume: { id: "resume", fileName: "synthetic.txt", uploadedAt: now },
    }),
    searchPreferences: JobSearchPreferencesSchema.parse({
      targetRoles: ["Backend Engineer"],
      locations: ["United States"],
      minimumSalaryUsd: null,
      approvalMode: "review_before_submit",
      tailoringMode: "balanced",
    }),
    sources,
    sourceInstructionArtifacts: [],
  };
}

function makeCard(sourceId: string, url: string, title = "Backend Engineer"): ListingCard {
  return {
    title,
    url,
    text: `${title}\nAcme Corp\nRemote`,
    cardFingerprint: `${sourceId}:${url}`,
    sourceId,
    sourceLabel: sourceId,
  };
}

function makeEngine() {
  const collectSource = vi
    .fn<JobSearchEngine["collectSource"]>()
    .mockResolvedValue({
      cards: [],
      pagesRead: 1,
      complete: true,
      notes: [],
    });
  const screenCards = vi
    .fn<JobSearchEngine["screenCards"]>()
    .mockImplementation(({ cards }) =>
      Promise.resolve({
        related: [...cards],
        seen: [],
        skipped: 0,
      }),
    );
  const readListings = vi
    .fn<JobSearchEngine["readListings"]>()
    .mockResolvedValue({ jobs: [], failures: [] });
  const fitJobs = vi
    .fn<JobSearchEngine["fitJobs"]>()
    .mockResolvedValue([]);
  return { collectSource, screenCards, readListings, fitJobs };
}

function seedInterruptedSearch(store: JobStore, context: JobSearchContext) {
  const search = store.searches.start(
    JobSearchSettingsSchema.parse({ postedWithin: "any" }),
    context.sources.length,
  );
  const durable = createSearchSourcesStore(store);
  const [first, second] = context.sources;
  durable.plan(search.id, first!, true);
  durable.plan(search.id, second!, true);
  durable.put(search.id, {
    sourceId: first!.id,
    label: first!.label,
    url: first!.startingUrl,
    state: "searching",
    lane: "http",
    phase: "http",
    cards: 1,
    related: 0,
    unrelated: 0,
    seen: 0,
    failedReads: 0,
    found: 0,
    added: 0,
    hidden: 0,
    message: "Reading listings.",
  });
  durable
    .cardQueue(search.id)
    .push([makeCard(first!.id, "https://site-one.example/jobs/101")]);
  return { search, durable };
}

test("stop() right after resuming an interrupted search stops cleanly while readContext is pending and preserves durable queues", async () => {
  const store = openJobStore(":memory:");
  stores.push(store);
  const context = makeContext();
  const { search, durable } = seedInterruptedSearch(store, context);
  const engine = makeEngine();
  const contextGate = deferred<JobSearchContext>();

  const runner = createJobSearchRunner({
    store,
    engine,
    readContext: () => contextGate.promise,
  });
  runners.push(runner);

  // Stop arrives immediately after auto-resume starts, while readContext() is still pending.
  runner.stop();

  expect(runner.status().search?.state).toBe("stopped");
  expect(runner.status().fitError ?? null).toBeNull();
  expect(store.searches.latest()?.state).toBe("stopped");

  const rows = durable.list({ searchId: search.id }).rows;
  expect(rows).toHaveLength(2);
  expect(rows.every((row) => row.state === "stopped")).toBe(true);
  expect(durable.pending(search.id)).toHaveLength(2);
  expect(durable.restoredCards(search.id, "site-1")).toHaveLength(1);

  // Even after readContext eventually resolves, the stopped resume must never restart.
  contextGate.resolve(context);
  await yieldTurn();
  await yieldTurn();

  expect(store.searches.latest()?.state).toBe("stopped");
  expect(runner.status().search?.state).toBe("stopped");
  expect(runner.status().fitError ?? null).toBeNull();
  expect(engine.collectSource).not.toHaveBeenCalled();
  expect(engine.screenCards).not.toHaveBeenCalled();
  expect(engine.readListings).not.toHaveBeenCalled();
});

test("stop() racing with readContext resolution never resurrects a resumed search as running", async () => {
  const store = openJobStore(":memory:");
  stores.push(store);
  const context = makeContext();
  const { search, durable } = seedInterruptedSearch(store, context);
  const engine = makeEngine();
  const contextGate = deferred<JobSearchContext>();

  const runner = createJobSearchRunner({
    store,
    engine,
    readContext: () => contextGate.promise,
  });
  runners.push(runner);

  // Resolve readContext and call stop() in the same turn before the continuation microtask runs.
  contextGate.resolve(context);
  runner.stop();
  await yieldTurn();
  await yieldTurn();

  expect(store.searches.latest()?.state).toBe("stopped");
  expect(runner.status().search?.state).toBe("stopped");
  expect(runner.status().fitError ?? null).toBeNull();
  expect(durable.pending(search.id)).toHaveLength(2);
  expect(durable.restoredCards(search.id, "site-1")).toHaveLength(1);
  expect(engine.collectSource).not.toHaveBeenCalled();
});

test("cold stop_search before the search runner boots stops the persisted running search, preserves queues, and prevents later auto-resume", async () => {
  const store = openJobStore(":memory:");
  stores.push(store);
  const context = makeContext();
  const { search, durable } = seedInterruptedSearch(store, context);
  const onStopPendingSearch = vi.fn();

  const runCommand = createJobCommandRunner({
    store,
    currentSearch: () => null,
    onStopPendingSearch,
  });

  const status = await runCommand("stop_search", {});

  expect(onStopPendingSearch).toHaveBeenCalledTimes(1);
  expect(status.search?.state).toBe("stopped");
  expect(store.searches.latest()?.state).toBe("stopped");
  const rows = durable.list({ searchId: search.id }).rows;
  expect(rows).toHaveLength(2);
  expect(rows.every((row) => row.state === "stopped")).toBe(true);
  expect(durable.pending(search.id)).toHaveLength(2);
  expect(durable.restoredCards(search.id, "site-1")).toHaveLength(1);

  // When the runner eventually initializes later, it must not auto-resume the stopped search.
  const engine = makeEngine();
  const readContext = vi.fn(() => Promise.resolve(context));
  const runner = createJobSearchRunner({
    store,
    engine,
    readContext,
  });
  runners.push(runner);
  await yieldTurn();
  await yieldTurn();

  expect(runner.status().search?.state).toBe("stopped");
  expect(readContext).not.toHaveBeenCalled();
  expect(engine.collectSource).not.toHaveBeenCalled();
});
