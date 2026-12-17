import {
  CandidateProfileSchema,
  JobDiscoveryTargetSchema,
  JobSearchPreferencesSchema,
  type FoundJob,
  type ListingCard,
} from "@nestor/contracts";
import { openJobStore, type JobStore } from "@nestor/db/job-store";
import { setImmediate as yieldTurn } from "node:timers/promises";
import { afterEach, expect, test, vi } from "vitest";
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
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

const now = "2026-10-25T08:00:00Z";

function makeSources(count: number) {
  return Array.from({ length: count }, (_, i) =>
    JobDiscoveryTargetSchema.parse({
      id: `site-${i + 1}`,
      label: `Site ${i + 1}`,
      startingUrl: `https://site-${i + 1}.example/jobs`,
    }),
  );
}

function makeContext(sources: ReturnType<typeof makeSources>): JobSearchContext {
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

function makeCard(
  sourceId: string,
  index: number,
  overrides: Partial<ListingCard> = {},
): ListingCard {
  return {
    title: `Backend Engineer ${index}`,
    url: `https://${sourceId}.example/jobs/${index}`,
    text: `Backend Engineer ${index}\nAcme Corp\nRemote`,
    cardFingerprint: `${sourceId}:${index}`,
    sourceId,
    sourceLabel: sourceId,
    ...overrides,
  };
}

function toFoundJob(card: ListingCard): FoundJob {
  return {
    title: card.title,
    company: "Acme Corp",
    location: "Remote",
    workModes: ["remote"],
    url: card.url,
    applyUrl: null,
    sourceId: card.sourceId,
    sourceLabel: card.sourceLabel,
    sourceJobId: card.cardFingerprint,
    postedAt: "2026-10-20T00:00:00.000Z",
    salaryText: null,
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    seniority: null,
    employmentType: null,
    summary: null,
    description: card.listingText ?? card.text,
    facts: { fullListingRead: true },
  };
}

async function waitDone(runner: JobSearchRunner) {
  await vi.waitFor(() => {
    const state = runner.status().search?.state;
    expect(state).not.toBe("running");
    expect(state).not.toBeNull();
  });
  return runner.status();
}

test("bounds concurrent cross-source detail reads to concurrency.sources while draining every source losslessly", async () => {
  const store = openJobStore(":memory:");
  stores.push(store);
  const sources = makeSources(6);
  const context = makeContext(sources);

  let activeReads = 0;
  let peakReads = 0;
  const startedSources: string[] = [];

  const engine: JobSearchEngine = {
    collectSource: vi.fn<JobSearchEngine["collectSource"]>(async ({ target, onCards }) => {
      // A shared title and employer on six boards is one cross-board
      // posting. Give each source a distinct vacancy to track all six.
      await onCards?.([makeCard(target.id, 1, { title: `Engineer for ${target.id}` })]);
      return { cards: [], pagesRead: 1, complete: true, notes: [] };
    }),
    screenCards: vi.fn<JobSearchEngine["screenCards"]>(({ cards }) =>
      Promise.resolve({
        related: [...cards],
        seen: [],
        skipped: 0,
      }),
    ),
    readListings: vi.fn<JobSearchEngine["readListings"]>(async ({ cards }) => {
      activeReads += 1;
      peakReads = Math.max(peakReads, activeReads);
      startedSources.push(cards[0]!.sourceId);
      await new Promise((resolve) => setTimeout(resolve, 15));
      try {
        return {
          jobs: cards.map(toFoundJob),
          failures: [],
        };
      } finally {
        activeReads -= 1;
      }
    }),
    fitJobs: vi.fn(() => Promise.resolve([])),
  };

  const runner = createJobSearchRunner({
    store,
    engine,
    concurrency: { sources: 2 },
    readContext: () => Promise.resolve(context),
  });
  runners.push(runner);

  await runner.start({ postedWithin: "any" });
  const finalStatus = await waitDone(runner);

  expect(finalStatus.search?.state).toBe("done");
  expect(peakReads).toBeLessThanOrEqual(2);
  expect(startedSources).toHaveLength(6);
  expect(store.listJobs({ stage: "found" }).rows).toHaveLength(6);
});

test("detects same-length listingText revisions via hashed card snapshots and updates the saved job", async () => {
  const store = openJobStore(":memory:");
  stores.push(store);
  const sources = makeSources(1);
  const context = makeContext(sources);

  const readGate = deferred<void>();
  const readStarted = deferred<void>();

  const engine: JobSearchEngine = {
    collectSource: vi.fn<JobSearchEngine["collectSource"]>(async ({ target, onCards }) => {
      const initialBody = `${"Alpha requirement. ".repeat(120)}VERSION_A`;
      const revisedBody = `${"Alpha requirement. ".repeat(120)}VERSION_B`;
      expect(initialBody.length).toBe(revisedBody.length);
      await onCards?.([
        makeCard(target.id, 1, { listingText: initialBody }),
      ]);
      await readStarted.promise;
      // Stream a second observation of the same URL with identical length but changed body.
      await onCards?.([
        makeCard(target.id, 1, { listingText: revisedBody }),
      ]);
      readGate.resolve();
      return { cards: [], pagesRead: 1, complete: true, notes: [] };
    }),
    screenCards: vi.fn<JobSearchEngine["screenCards"]>(({ cards }) =>
      Promise.resolve({
        related: [...cards],
        seen: [],
        skipped: 0,
      }),
    ),
    readListings: vi.fn<JobSearchEngine["readListings"]>(async ({ cards }) => {
      readStarted.resolve();
      await readGate.promise;
      return { jobs: cards.map(toFoundJob), failures: [] };
    }),
    fitJobs: vi.fn(() => Promise.resolve([])),
  };

  const runner = createJobSearchRunner({
    store,
    engine,
    concurrency: { sources: 1 },
    readContext: () => Promise.resolve(context),
  });
  runners.push(runner);

  await runner.start({ postedWithin: "any" });
  const finalStatus = await waitDone(runner);
  expect(finalStatus.search?.state).toBe("done");

  const rows = store.listJobs({ stage: "found" }).rows;
  expect(rows).toHaveLength(1);
  expect(store.getJob(rows[0]!.id)?.description).toContain("VERSION_B");
});

test("aborting a search releases sources waiting on a cross-source read slot without hanging", async () => {
  const store = openJobStore(":memory:");
  stores.push(store);
  const sources = makeSources(4);
  const context = makeContext(sources);

  const firstReadStarted = deferred<void>();
  const engine: JobSearchEngine = {
    collectSource: vi.fn<JobSearchEngine["collectSource"]>(async ({ target, onCards }) => {
      await onCards?.([makeCard(target.id, 1)]);
      return { cards: [], pagesRead: 1, complete: true, notes: [] };
    }),
    screenCards: vi.fn<JobSearchEngine["screenCards"]>(({ cards }) =>
      Promise.resolve({
        related: [...cards],
        seen: [],
        skipped: 0,
      }),
    ),
    readListings: vi.fn<JobSearchEngine["readListings"]>(
      ({ signal }) =>
        new Promise<never>((_resolve, reject) => {
          firstReadStarted.resolve();
          const onAbort = () =>
            reject(signal.reason instanceof Error ? signal.reason : new DOMException("Aborted", "AbortError"));
          if (signal.aborted) onAbort();
          else signal.addEventListener("abort", onAbort, { once: true });
        }),
    ),
    fitJobs: vi.fn(() => Promise.resolve([])),
  };

  const runner = createJobSearchRunner({
    store,
    engine,
    concurrency: { sources: 1 },
    readContext: () => Promise.resolve(context),
  });
  runners.push(runner);

  await runner.start({ postedWithin: "any" });
  await firstReadStarted.promise;
  await yieldTurn();

  runner.stop();
  const finalStatus = await waitDone(runner);
  expect(finalStatus.search?.state).toBe("stopped");
});
