import {
  AI_ACCESS_MESSAGES,
  ModelRequestHttpError,
} from "@nestor/ai-providers";
import {
  CandidateProfileSchema,
  JobDiscoveryTargetSchema,
  JobSearchPreferencesSchema,
  JobSearchSettingsSchema,
  type FoundJob,
  type ListingCard,
} from "@nestor/contracts";
import { openJobStore, createSearchSourcesStore } from "@nestor/db/job-store";
import { afterEach, expect, test, vi } from "vitest";
import type { JobSearchEngine } from "./engine";
import { createFitQueue } from "./fit-queue";
import { createSearchPipeline } from "./pipeline";
import { createJobSearchRunner } from "./runner";
import { sourceWork } from "./source-work";
import type { JobSearchContext, JobSearchRunnerDeps } from "./types";

const stores: ReturnType<typeof openJobStore>[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

test("persistent HTTP 429 after in-run requeue notifies durable continuation and writes truthful post-requeue copy", async () => {
  const store = openJobStore(":memory:");
  stores.push(store);
  const settings = JobSearchSettingsSchema.parse({
    depth: "thorough",
    postedWithin: "any",
  });
  const search = store.searches.start(settings, 1);
  const target = JobDiscoveryTargetSchema.parse({
    id: "limited",
    label: "Limited Board",
    startingUrl: "https://limited.example.test/jobs",
  });
  const source = sourceWork(target, true);
  createSearchSourcesStore(store).plan(search.id, target, true);

  const card: ListingCard = {
    url: "https://limited.example.test/jobs/429",
    title: "Backend Engineer",
    text: "Backend Engineer at Northwind",
    cardFingerprint: "fp-429",
    sourceId: target.id,
    sourceLabel: target.label,
  };
  const context: JobSearchContext = {
    profile: CandidateProfileSchema.parse({
      id: "synthetic",
      firstName: "Robin",
      lastName: "Ashford",
      fullName: "Robin Ashford",
      headline: "Backend engineer",
      summary: null,
      currentLocation: "United States",
      yearsExperience: 8,
      baseResume: {
        id: "resume",
        fileName: "synthetic.txt",
        uploadedAt: "2026-11-30T00:00:00.000Z",
      },
    }),
    searchPreferences: JobSearchPreferencesSchema.parse({
      targetRoles: ["Backend Engineer"],
      locations: ["United States"],
      minimumSalaryUsd: null,
      approvalMode: "review_before_submit",
      tailoringMode: "balanced",
    }),
    sources: [target],
    sourceInstructionArtifacts: [],
  };

  let readCalls = 0;
  const deps: JobSearchRunnerDeps = {
    store,
    readContext: () => Promise.resolve(context),
    engine: {
      collectSource: vi.fn<JobSearchEngine["collectSource"]>(),
      screenCards: vi.fn<JobSearchEngine["screenCards"]>(({ cards }) =>
        Promise.resolve({ related: [...cards], seen: [], skipped: 0 }),
      ),
      readListings: vi.fn<JobSearchEngine["readListings"]>(({ cards }) => {
        readCalls++;
        return Promise.resolve({
          jobs: [],
          failures: cards.map((item) => ({
            url: item.url,
            reason: "Listing read returned HTTP 429.",
            rateLimited: true,
            retryAfterMs: 120_000,
            pacingHost: "api.limited.example.test",
          })),
        });
      }),
      fitJobs: vi.fn<JobSearchEngine["fitJobs"]>(() => Promise.resolve([])),
    },
  };
  const controller = new AbortController();
  const fits = createFitQueue(
    deps,
    context,
    controller.signal,
    2,
    () => {},
    () => {},
    settings,
  );
  const continuations: Array<{
    sourceId: string;
    url: string;
    pacingHost: string;
    retryAfterMs: number;
  }> = [];
  const pipeline = createSearchPipeline({
    deps,
    context,
    searchId: search.id,
    settings,
    signal: controller.signal,
    fits,
    sources: new Map([[target.id, source]]),
    write: () => {},
    settled: () => {},
    count: () => {},
    needsAccess: () => {},
    browser: () => {},
    onPersistentRateLimit: ({ source: s, url, pacingHost, retryAfterMs }) => {
      continuations.push({
        sourceId: s.target.id,
        url,
        pacingHost,
        retryAfterMs,
      });
    },
  });

  await pipeline.start();
  await pipeline.accept(source, [card]);
  await pipeline.drain();

  expect(readCalls).toBe(2);
  expect(continuations).toEqual([
    {
      sourceId: "limited",
      url: card.url,
      pacingHost: "api.limited.example.test",
      retryAfterMs: 120_000,
    },
  ]);
  expect(source.readFailures[0]).toContain(
    "Host api.limited.example.test remained rate-limited after in-run requeue; scheduled for durable continuation after 2m (or manual Keep reading)",
  );
  expect(source.readFailures[0]).not.toContain("deferred for retry");
});

test("rehydrated card referencing an unknown sourceId recovers without throwing a browserReads TypeError", async () => {
  const store = openJobStore(":memory:");
  stores.push(store);
  const settings = JobSearchSettingsSchema.parse({
    depth: "thorough",
    postedWithin: "any",
  });
  const search = store.searches.start(settings, 1);
  const target = JobDiscoveryTargetSchema.parse({
    id: "active-source",
    label: "Active Board",
    startingUrl: "https://active.example.test/jobs",
  });
  const source = sourceWork(target, true);
  createSearchSourcesStore(store).plan(search.id, target, true);

  // Simulate a legacy/rehydrated queue row stored under the active source_id
  // whose JSON payload references a stale sourceId not in the active sources map.
  const staleCard: ListingCard = {
    url: "https://stale.example.test/jobs/legacy-1",
    title: "Legacy Engineer",
    text: "Legacy Engineer at Old Board",
    cardFingerprint: "fp-legacy-1",
    sourceId: "deleted-legacy-source",
    sourceLabel: "Deleted Board",
  };
  const liveCard: ListingCard = {
    url: "https://active.example.test/jobs/live-1",
    title: "Backend Engineer",
    text: "Backend Engineer at Active Board",
    cardFingerprint: "fp-live-1",
    sourceId: target.id,
    sourceLabel: target.label,
  };
  store
    .sql(
      `INSERT INTO search_listing_queue(search_id, source_id, url, card_json)
       VALUES (?, ?, ?, ?)`,
    )
    .run(search.id, target.id, staleCard.url, JSON.stringify(staleCard));

  const context: JobSearchContext = {
    profile: CandidateProfileSchema.parse({
      id: "synthetic",
      firstName: "Robin",
      lastName: "Ashford",
      fullName: "Robin Ashford",
      headline: "Backend engineer",
      summary: null,
      currentLocation: "United States",
      yearsExperience: 8,
      baseResume: {
        id: "resume",
        fileName: "synthetic.txt",
        uploadedAt: "2026-11-30T00:00:00.000Z",
      },
    }),
    searchPreferences: JobSearchPreferencesSchema.parse({
      targetRoles: ["Backend Engineer"],
      locations: ["United States"],
      minimumSalaryUsd: null,
      approvalMode: "review_before_submit",
      tailoringMode: "balanced",
    }),
    sources: [target],
    sourceInstructionArtifacts: [],
  };

  const foundJob: FoundJob = {
    title: liveCard.title,
    company: "Active Corp",
    location: "Remote",
    workModes: ["remote"],
    url: liveCard.url,
    applyUrl: null,
    sourceId: liveCard.sourceId,
    sourceLabel: liveCard.sourceLabel,
    sourceJobId: liveCard.url,
    postedAt: "2026-11-30T00:00:00.000Z",
    salaryText: null,
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    seniority: null,
    employmentType: "Full-time",
    summary: null,
    description: "Build backend APIs.",
  };

  const screenCards = vi.fn<JobSearchEngine["screenCards"]>(({ cards }) =>
    Promise.resolve({
      related: [...cards, staleCard],
      seen: [],
      skipped: 0,
    }),
  );
  const readListings = vi.fn<JobSearchEngine["readListings"]>(({ cards }) =>
    Promise.resolve({
      jobs: cards
        .filter((item) => item.sourceId === target.id)
        .map(() => foundJob),
      failures: [],
    }),
  );

  const deps: JobSearchRunnerDeps = {
    store,
    readContext: () => Promise.resolve(context),
    engine: {
      collectSource: vi.fn<JobSearchEngine["collectSource"]>(),
      screenCards,
      readListings,
      fitJobs: vi.fn<JobSearchEngine["fitJobs"]>(() => Promise.resolve([])),
    },
  };
  const controller = new AbortController();
  const fits = createFitQueue(
    deps,
    context,
    controller.signal,
    2,
    () => {},
    () => {},
    settings,
  );
  const pipeline = createSearchPipeline({
    deps,
    context,
    searchId: search.id,
    settings,
    signal: controller.signal,
    fits,
    sources: new Map([[target.id, source]]),
    write: () => {},
    settled: () => {},
    count: () => {},
    needsAccess: () => {},
    browser: () => {},
  });

  await pipeline.start();
  await pipeline.accept(source, [liveCard]);
  await expect(pipeline.drain()).resolves.toBeUndefined();

  expect(screenCards).toHaveBeenCalledOnce();
  expect(screenCards.mock.calls[0]?.[0].cards).toEqual([
    expect.objectContaining({ sourceId: target.id, url: liveCard.url }),
  ]);
  expect(source.row.found).toBe(1);
});

test.each([
  ["readListings billing error (HTTP 402)", "readListings", 402, "Insufficient balance"],
  ["fitJobs auth error (HTTP 401)", "fitJobs", 401, "Invalid API key"],
] as const)(
  "search aborted by AI provider %s finishes as failed instead of done",
  async (_label, stage, status, providerText) => {
    const store = openJobStore(":memory:");
    stores.push(store);
    const target = JobDiscoveryTargetSchema.parse({
      id: "1",
      label: "Board One",
      startingUrl: "https://one.example.test/jobs",
    });
    const card: ListingCard = {
      url: "https://one.example.test/jobs/1",
      title: "Backend Engineer",
      text: "Backend Engineer at One",
      cardFingerprint: "fp-1",
      sourceId: target.id,
      sourceLabel: target.label,
    };
    const foundJob: FoundJob = {
      title: card.title,
      company: "One",
      location: "Remote",
      workModes: ["remote"],
      url: card.url,
      applyUrl: null,
      sourceId: card.sourceId,
      sourceLabel: card.sourceLabel,
      sourceJobId: card.url,
      postedAt: "2026-11-30T00:00:00.000Z",
      salaryText: null,
      salaryMin: null,
      salaryMax: null,
      salaryCurrency: null,
      seniority: null,
      employmentType: "Full-time",
      summary: null,
      description: "Build APIs.",
    };
    const context: JobSearchContext = {
      profile: CandidateProfileSchema.parse({
        id: "synthetic",
        firstName: "Robin",
        lastName: "Ashford",
        fullName: "Robin Ashford",
        headline: "Backend engineer",
        summary: null,
        currentLocation: "United States",
        yearsExperience: 8,
        baseResume: {
          id: "resume",
          fileName: "synthetic.txt",
          uploadedAt: "2026-11-30T00:00:00.000Z",
        },
      }),
      searchPreferences: JobSearchPreferencesSchema.parse({
        targetRoles: ["Backend Engineer"],
        locations: ["United States"],
        minimumSalaryUsd: null,
        approvalMode: "review_before_submit",
        tailoringMode: "balanced",
      }),
      sources: [target],
      sourceInstructionArtifacts: [],
    };
    const providerError = new ModelRequestHttpError(providerText, status, null);
    const runner = createJobSearchRunner({
      store,
      readContext: () => Promise.resolve(context),
      engine: {
        collectSource: vi.fn<JobSearchEngine["collectSource"]>(() =>
          Promise.resolve({
            cards: [card],
            pagesRead: 1,
            complete: true,
            notes: [],
          }),
        ),
        screenCards: vi.fn<JobSearchEngine["screenCards"]>(({ cards }) =>
          Promise.resolve({ related: [...cards], seen: [], skipped: 0 }),
        ),
        readListings: vi.fn<JobSearchEngine["readListings"]>(() =>
          stage === "readListings"
            ? Promise.reject(providerError)
            : Promise.resolve({ jobs: [foundJob], failures: [] }),
        ),
        fitJobs: vi.fn<JobSearchEngine["fitJobs"]>(() =>
          stage === "fitJobs"
            ? Promise.reject(providerError)
            : Promise.resolve([]),
        ),
      },
    });
    try {
      const started = await runner.start({ postedWithin: "any" });
      await vi.waitFor(
        () => {
          const latest = store.searches.get(started.id);
          expect(latest?.state).not.toBe("running");
        },
        { timeout: 5_000 },
      );
      const finalRecord = store.searches.get(started.id);
      expect(finalRecord?.state).toBe("failed");
      expect(finalRecord?.error).toBe(
        status === 402
          ? AI_ACCESS_MESSAGES.funding
          : AI_ACCESS_MESSAGES.authentication,
      );
    } finally {
      runner.stop();
    }
  },
);
