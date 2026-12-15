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
import {
  createDailyRunStore,
  openJobStore,
  createSearchSourcesStore,
  readPersistedJobSearchStatus,
} from "@nestor/db/job-store";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import type { JobSearchEngine } from "./engine";
import { createFitQueue } from "./fit-queue";
import { createSearchPipeline } from "./pipeline";
import { createJobSearchRunner } from "./runner";
import { sourceWork } from "./source-work";
import type { JobSearchContext, JobSearchRunnerDeps } from "./types";

const stores: ReturnType<typeof openJobStore>[] = [];
const controllers: AbortController[] = [];
const runners: ReturnType<typeof createJobSearchRunner>[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const controller of controllers.splice(0)) controller.abort();
  for (const runner of runners.splice(0)) runner.suspend();
  for (const store of stores.splice(0)) store.close();
});

function readTraceEvents(dir: string): Record<string, unknown>[] {
  return readdirSync(dir)
    .filter((file) => file.endsWith(".jsonl"))
    .flatMap((file) =>
      readFileSync(path.join(dir, file), "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Record<string, unknown>),
    );
}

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
  controllers.push(controller);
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

test("rehydrated card referencing an unknown sourceId recovers with explicit diagnostics and never marks unread cards done", async () => {
  const traceDir = mkdtempSync(path.join(os.tmpdir(), "nestor-missing-src-"));
  vi.stubEnv("NESTOR_RUN_TRACE_DIR", traceDir);
  try {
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
    controllers.push(controller);
    const fits = createFitQueue(
      deps,
      context,
      controller.signal,
      2,
      () => {},
      () => {},
      settings,
    );
    const missingReports: Array<{
      stage: string;
      sourceId: string;
      count: number;
      urls: string[];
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
      onMissingSource: (report) => missingReports.push(report),
    });

    await pipeline.start();
    await pipeline.accept(source, [liveCard]);
    await expect(pipeline.drain()).resolves.toBeUndefined();

    expect(screenCards).toHaveBeenCalledOnce();
    expect(screenCards.mock.calls[0]?.[0].cards).toEqual([
      expect.objectContaining({ sourceId: target.id, url: liveCard.url }),
    ]);
    expect(source.row.found).toBe(1);
    expect(pipeline.missingSourceSkipped()).toEqual({
      total: 2,
      bySource: { "deleted-legacy-source": 2 },
    });
    expect(missingReports).toEqual([
      {
        stage: "wave_prepare",
        sourceId: "deleted-legacy-source",
        count: 1,
        urls: [staleCard.url],
      },
      {
        stage: "stream_related",
        sourceId: "deleted-legacy-source",
        count: 1,
        urls: [staleCard.url],
      },
    ]);
    const traceEvents = readTraceEvents(traceDir).filter(
      (event) => event.event === "search_missing_source",
    );
    expect(traceEvents).toHaveLength(2);
    expect(traceEvents[0]).toMatchObject({
      event: "search_missing_source",
      searchId: search.id,
      stage: "wave_prepare",
      sourceId: "deleted-legacy-source",
      count: 1,
      urls: [staleCard.url],
    });
    const staleQueueRow = store
      .sql(
        "SELECT completed_as FROM search_listing_queue WHERE search_id=? AND url=?",
      )
      .get(search.id, staleCard.url) as { completed_as: string | null };
    expect(staleQueueRow.completed_as).toBeNull();
  } finally {
    rmSync(traceDir, { recursive: true, force: true });
  }
});

test("missing source on discovered sub-index reports search_missing_source without marking unread card done", async () => {
  const traceDir = mkdtempSync(path.join(os.tmpdir(), "nestor-missing-idx-"));
  vi.stubEnv("NESTOR_RUN_TRACE_DIR", traceDir);
  try {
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
    const sourcesMap = new Map([[target.id, source]]);

    const indexCard: ListingCard = {
      url: "https://active.example.test/hub/engineering",
      title: "Engineering Hub",
      text: "Multiple engineering roles",
      cardFingerprint: "fp-hub-1",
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
    const deps: JobSearchRunnerDeps = {
      store,
      readContext: () => Promise.resolve(context),
      engine: {
        collectSource: vi.fn<JobSearchEngine["collectSource"]>(),
        screenCards: vi.fn<JobSearchEngine["screenCards"]>(({ cards }) =>
          Promise.resolve({ related: [...cards], seen: [], skipped: 0 }),
        ),
        readListings: vi.fn<JobSearchEngine["readListings"]>(({ cards }) => {
          // Simulate source disappearing from active map before sub-index enqueue.
          sourcesMap.delete(target.id);
          return Promise.resolve({
            jobs: [],
            failures: [],
            indexes: cards.map((card) => ({
              requestedUrl: card.url,
              indexUrl: "https://active.example.test/hub/engineering/roles",
            })),
          });
        }),
        fitJobs: vi.fn<JobSearchEngine["fitJobs"]>(() => Promise.resolve([])),
      },
    };
    const controller = new AbortController();
    controllers.push(controller);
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
      sources: sourcesMap,
      write: () => {},
      settled: () => {},
      count: () => {},
      needsAccess: () => {},
      browser: () => {},
    });

    await pipeline.start();
    await pipeline.accept(source, [indexCard]);
    await pipeline.drain();

    expect(pipeline.missingSourceSkipped().bySource[target.id]).toBe(1);
    const queueRow = store
      .sql(
        "SELECT completed_as FROM search_listing_queue WHERE search_id=? AND url=?",
      )
      .get(search.id, indexCard.url) as { completed_as: string | null };
    expect(queueRow.completed_as).toBeNull();
    const events = readTraceEvents(traceDir).filter(
      (event) =>
        event.event === "search_missing_source" &&
        event.stage === "queue_index",
    );
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      sourceId: target.id,
      count: 1,
      indexUrl: "https://active.example.test/hub/engineering/roles",
    });
  } finally {
    rmSync(traceDir, { recursive: true, force: true });
  }
});

test.each(["month", "week", "any"] as const)(
  "%s window counts current and undated sightings, including a newly dated repost",
  async (postedWithin) => {
    const store = openJobStore(":memory:");
    stores.push(store);
    const settings = JobSearchSettingsSchema.parse({
      depth: "quick",
      postedWithin,
    });
    const target = JobDiscoveryTargetSchema.parse({
      id: "board-1",
      label: "Board One",
      startingUrl: "https://board.example.test/jobs",
    });
    const savedCard: ListingCard = {
      url: "https://board.example.test/jobs/eng-1",
      title: "Senior Full-Stack Engineer",
      text: "TypeScript and Node",
      cardFingerprint: "fp-eng-1",
      sourceId: target.id,
      sourceLabel: target.label,
    };
    const unrelatedCard: ListingCard = {
      url: "https://board.example.test/jobs/nurse-1",
      title: "Registered Nurse",
      text: "Hospital care",
      cardFingerprint: "fp-nurse-1",
      sourceId: target.id,
      sourceLabel: target.label,
    };
    const oldDate = new Date(Date.now() - 90 * 86_400_000).toISOString();
    const makeCard = (id: string): ListingCard => ({
      ...savedCard,
      url: target.startingUrl + "/" + id,
      sourceJobId: id,
      title: id,
    });
    const storedOld = makeCard("stored-old");
    const repost = {
      ...makeCard("repost"),
      postedAt: new Date().toISOString(),
    };
    const datedOld = { ...makeCard("card-old"), postedAt: oldDate };
    const undated = makeCard("undated");
    const oldOnDetail = makeCard("old-on-detail");
    const job: FoundJob = {
      title: savedCard.title,
      company: "Acme",
      location: "Remote",
      workModes: ["remote"],
      url: savedCard.url,
      applyUrl: null,
      sourceId: target.id,
      sourceLabel: target.label,
      sourceJobId: "eng-1",
      postedAt: new Date().toISOString(),
      salaryText: null,
      salaryMin: null,
      salaryMax: null,
      salaryCurrency: null,
      seniority: null,
      employmentType: "Full-time",
      summary: null,
      description: "Full posting text.",
      facts: { fullListingRead: true },
    };
    const {
      added: [savedId],
    } = store.saveFoundJobs({
      searchId: "prior-search",
      jobs: [
        job,
        ...[storedOld, repost].map((card) => ({
          ...job,
          title: card.title,
          company: card.title,
          url: card.url,
          sourceJobId: card.sourceJobId!,
          postedAt: oldDate,
        })),
      ],
    });
    store.setFit([
      { id: savedId!, score: 10, summary: "Earlier", reasons: [], gaps: [] },
    ]);
    store.syncFitContext("edited");
    store.rememberSeenCards([
      {
        url: unrelatedCard.url,
        cardFingerprint: unrelatedCard.cardFingerprint,
        roleGoalsKey: "roles",
        verdict: "unrelated",
      },
    ]);

    const search = store.searches.start(settings, 1);
    const source = sourceWork(target, false);
    createSearchSourcesStore(store).plan(search.id, target, false);
    const context: JobSearchContext = {
      profile: CandidateProfileSchema.parse({
        id: "synthetic",
        firstName: "Robin",
        lastName: "Ashford",
        fullName: "Robin Ashford",
        headline: "Full-Stack Engineer",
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
        targetRoles: ["Full-Stack Engineer"],
        locations: ["United States"],
        minimumSalaryUsd: null,
        approvalMode: "review_before_submit",
        tailoringMode: "balanced",
      }),
      sources: [target],
      sourceInstructionArtifacts: [],
    };
    const deps: JobSearchRunnerDeps = {
      store,
      readContext: () => Promise.resolve(context),
      engine: {
        collectSource: vi.fn<JobSearchEngine["collectSource"]>(),
        screenCards: vi.fn<JobSearchEngine["screenCards"]>((input) => {
          const known = new Set(
            input.knownUrls(input.cards.map((card) => card.url)),
          );
          const seen = new Set(
            input
              .seenCards(input.cards, "roles")
              .filter((card) => card.verdict === "unrelated")
              .map((card) => card.url),
          );
          const fresh = input.cards.filter(
            (card) => !known.has(card.url) && !seen.has(card.url),
          );
          return Promise.resolve({
            related: fresh,
            seen: [],
            skipped: input.cards.length - fresh.length,
          });
        }),
        readListings: vi.fn<JobSearchEngine["readListings"]>(({ cards }) =>
          Promise.resolve({
            jobs: cards.map((card) => ({
              ...job,
              title: card.title,
              company: card.title,
              url: card.url,
              sourceJobId: card.sourceJobId ?? null,
              postedAt:
                card.url === oldOnDetail.url
                  ? oldDate
                  : (card.postedAt ?? null),
            })),
            failures: [],
          }),
        ),
        fitJobs: vi.fn<JobSearchEngine["fitJobs"]>(() => Promise.resolve([])),
      },
    };
    let alreadySavedCount = 0;
    let found = 0;
    const controller = new AbortController();
    controllers.push(controller);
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
      count: (increments) => {
        alreadySavedCount += increments.alreadySaved ?? 0;
        found += increments.found ?? 0;
      },
      needsAccess: () => {},
      browser: () => {},
    });

    await pipeline.start();
    await pipeline.accept(source, [
      savedCard,
      unrelatedCard,
      storedOld,
      repost,
      datedOld,
      undated,
      oldOnDetail,
    ]);
    await pipeline.drain();

    const any = postedWithin === "any";
    // savedCard, the newly dated repost and storedOld are already saved in
    // every window: storedOld is undated on the board, and only a date in this
    // inventory can put a card outside the window, never the saved one.
    expect(alreadySavedCount).toBe(3);
    // Known cards skip the detail read. Daily can still request a new fit
    // without changing the first search that found the job.
    expect(store.getJob(savedId!)).toMatchObject({
      searchId: "prior-search",
      fitStale: true,
    });
    expect(
      createDailyRunStore(store).findEligibleFoundJobsForCycle({
        searchId: search.id,
        minFit: 75,
      }),
    ).toContain(savedId);
    expect(source.row.seen).toBe(alreadySavedCount);
    expect(source.row.unrelated).toBe(1);
    // oldOnDetail is undated on the board, read in full as an open live job,
    // and never auto-hidden solely for posting age (factual postedAt preserved).
    expect(source.row.related).toBe(any ? 3 : 2);
    expect(found).toBe(source.row.related);
    expect(source.row.found).toBe(found);
    expect(source.processed).toBe(7);
    const restored = sourceWork(target, false);
    pipeline.restore(restored);
    expect(restored.row.related).toBe(source.row.related);
    expect(restored.processed).toBe(7);
    expect(store.countJobs({ stage: "hidden" })).toBe(0);
    const detailRow = store
      .listJobs({ stage: "found" })
      .rows.find((row) => row.title === "old-on-detail");
    expect(detailRow).toBeDefined();
    expect(store.getJob(detailRow!.id)?.postedAt).toBe(oldDate);
  },
);

test.each([
  [
    "readListings billing error (HTTP 402)",
    "readListings",
    402,
    "Insufficient balance",
  ],
  ["fitJobs auth error (HTTP 401)", "fitJobs", 401, "Invalid API key"],
] as const)(
  "provider %s records the interrupted work and preserves completed site reads",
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
    runners.push(runner);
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
      expect(finalRecord?.state).toBe(stage === "readListings" ? "failed" : "done");
      expect(finalRecord?.error).toBe(
        status === 402
          ? AI_ACCESS_MESSAGES.funding
          : AI_ACCESS_MESSAGES.authentication,
      );
      if (stage === "fitJobs") {
        const expected = {
          search: { id: started.id, state: "done", sourcesDone: 1, found: 1 },
          fitChecking: 1,
          fitError: AI_ACCESS_MESSAGES.authentication,
        };
        expect(runner.status()).toMatchObject(expected);
        expect(store.unscoredJobIds(2)).toHaveLength(1);
        expect(createSearchSourcesStore(store).unfinishedIds(started.id)).toEqual([]);
        runner.suspend();
        expect(readPersistedJobSearchStatus(store)).toMatchObject(expected);
      } else {
        expect(store.countJobs({ stage: "found" })).toBe(0);
      }
    } finally {
      runner.stop();
    }
  },
);

test("a listing explicitly marked closed by the search agent is never persisted as an open found job by a subsequent detail read", async () => {
  const store = openJobStore(":memory:");
  stores.push(store);
  const settings = JobSearchSettingsSchema.parse({
    depth: "thorough",
    postedWithin: "any",
  });
  const search = store.searches.start(settings, 1);
  const target = JobDiscoveryTargetSchema.parse({
    id: "remoteok",
    label: "RemoteOK",
    startingUrl: "https://remoteok.example.test/jobs",
  });
  const source = sourceWork(target, true);
  createSearchSourcesStore(store).plan(search.id, target, true);

  const closedCard: ListingCard = {
    url: "https://remoteok.example.test/remote-jobs/claims-software-engineer-8587",
    title: "Claims Software Engineer",
    text: "Claims Software Engineer — application deadline Nov 16 (expired)",
    cardFingerprint: "fp-closed-8587",
    sourceId: target.id,
    sourceLabel: target.label,
    closed: true,
  };
  const context: JobSearchContext = {
    profile: CandidateProfileSchema.parse({
      id: "synthetic",
      firstName: "Robin",
      lastName: "Ashford",
      fullName: "Robin Ashford",
      headline: "Software engineer",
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
      targetRoles: ["Software Engineer"],
      locations: ["United States"],
      minimumSalaryUsd: null,
      approvalMode: "review_before_submit",
      tailoringMode: "balanced",
    }),
    sources: [target],
    sourceInstructionArtifacts: [],
  };
  const fitJobs = vi.fn<JobSearchEngine["fitJobs"]>(() => Promise.resolve([]));
  const deps: JobSearchRunnerDeps = {
    store,
    readContext: () => Promise.resolve(context),
    engine: {
      collectSource: vi.fn<JobSearchEngine["collectSource"]>(),
      screenCards: vi.fn<JobSearchEngine["screenCards"]>(({ cards }) =>
        Promise.resolve({ related: [...cards], seen: [], skipped: 0 }),
      ),
      // Detail reader returns the job without hiddenReason (page still renders).
      readListings: vi.fn<JobSearchEngine["readListings"]>(({ cards }) =>
        Promise.resolve({
          jobs: cards.map((card) => ({
            title: card.title,
            company: "Claims Co",
            location: "Remote",
            workModes: ["remote"],
            url: card.url,
            applyUrl: null,
            sourceId: card.sourceId,
            sourceLabel: card.sourceLabel,
            sourceJobId: "8587",
            postedAt: null,
            salaryText: null,
            salaryMin: null,
            salaryMax: null,
            salaryCurrency: null,
            seniority: null,
            employmentType: null,
            summary: null,
            description: "Full posting text that still renders after deadline.",
            facts: { fullListingRead: true },
          })),
          failures: [],
        }),
      ),
      fitJobs,
    },
  };
  const controller = new AbortController();
  controllers.push(controller);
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
  await pipeline.accept(source, [closedCard]);
  await pipeline.drain();
  await fits.drain();

  expect(store.stageCounts().found).toBe(0);
  expect(store.stageCounts().hidden).toBe(1);
  expect(fitJobs).not.toHaveBeenCalled();
  const hidden = store.listJobs({ stage: "hidden" }).rows[0]!;
  expect(store.getJob(hidden.id)?.stageNote).toMatch(/^Closed:/);
});

test("per-source search summary surfaces already saved/merged count when read listings merge into existing jobs", async () => {
  const store = openJobStore(":memory:");
  stores.push(store);
  const target = JobDiscoveryTargetSchema.parse({
    id: "landing-board",
    label: "Landing Board",
    startingUrl: "https://landing.example.test/jobs",
  });

  // Pre-seed an existing job from a different board sharing the same employer apply URL.
  store.saveFoundJobs({
    searchId: "earlier-search",
    jobs: [
      {
        title: "Senior Full-Stack Engineer",
        company: "Acme Labs",
        location: "Remote",
        workModes: ["remote"],
        url: "https://other.example.test/jobs/acme-1",
        applyUrl: "https://ats.example.test/acme/roles/101",
        sourceId: "other-board",
        sourceLabel: "Other Board",
        sourceJobId: "other-1",
        postedAt: null,
        salaryText: null,
        salaryMin: null,
        salaryMax: null,
        salaryCurrency: null,
        seniority: null,
        employmentType: null,
        summary: "Build product features.",
        description: "Full description from earlier board.",
        facts: { fullListingRead: true },
      },
    ],
  });

  const context: JobSearchContext = {
    profile: CandidateProfileSchema.parse({
      id: "synthetic",
      firstName: "Robin",
      lastName: "Ashford",
      fullName: "Robin Ashford",
      headline: "Full-Stack Engineer",
      summary: null,
      currentLocation: "Remote",
      yearsExperience: 7,
      baseResume: {
        id: "resume",
        fileName: "synthetic.txt",
        uploadedAt: "2026-11-30T00:00:00.000Z",
      },
    }),
    searchPreferences: JobSearchPreferencesSchema.parse({
      targetRoles: ["Full-Stack Engineer"],
      locations: ["Remote"],
      minimumSalaryUsd: null,
      approvalMode: "review_before_submit",
      tailoringMode: "balanced",
    }),
    sources: [target],
    sourceInstructionArtifacts: [],
  };

  const mergedCard: ListingCard = {
    url: "https://landing.example.test/jobs/101",
    title: "Senior Full-Stack Engineer",
    text: "Senior Full-Stack Engineer at Acme Labs",
    cardFingerprint: "fp-101",
    sourceId: target.id,
    sourceLabel: target.label,
  };
  const newCard: ListingCard = {
    url: "https://landing.example.test/jobs/102",
    title: "Staff Frontend Engineer",
    text: "Staff Frontend Engineer at Beacon Co",
    cardFingerprint: "fp-102",
    sourceId: target.id,
    sourceLabel: target.label,
  };

  const runner = createJobSearchRunner({
    store,
    readContext: () => Promise.resolve(context),
    engine: {
      collectSource: vi.fn<JobSearchEngine["collectSource"]>(() =>
        Promise.resolve({
          cards: [mergedCard, newCard],
          pagesRead: 1,
          complete: true,
          notes: [],
        }),
      ),
      screenCards: vi.fn<JobSearchEngine["screenCards"]>(({ cards }) =>
        Promise.resolve({ related: [...cards], seen: [], skipped: 0 }),
      ),
      readListings: vi.fn<JobSearchEngine["readListings"]>(({ cards }) =>
        Promise.resolve({
          jobs: cards.map((card) =>
            card.url === mergedCard.url
              ? {
                  title: "Senior Full-Stack Engineer",
                  company: "Acme Labs",
                  location: "Remote",
                  workModes: ["remote"],
                  url: card.url,
                  applyUrl: "https://ats.example.test/acme/roles/101",
                  sourceId: card.sourceId,
                  sourceLabel: card.sourceLabel,
                  sourceJobId: "landing-101",
                  postedAt: null,
                  salaryText: null,
                  salaryMin: null,
                  salaryMax: null,
                  salaryCurrency: null,
                  seniority: null,
                  employmentType: null,
                  summary: "Build product features.",
                  description: "Full description from landing board.",
                  facts: { fullListingRead: true },
                }
              : {
                  title: "Staff Frontend Engineer",
                  company: "Beacon Co",
                  location: "Remote",
                  workModes: ["remote"],
                  url: card.url,
                  applyUrl: "https://ats.example.test/beacon/roles/102",
                  sourceId: card.sourceId,
                  sourceLabel: card.sourceLabel,
                  sourceJobId: "landing-102",
                  postedAt: null,
                  salaryText: null,
                  salaryMin: null,
                  salaryMax: null,
                  salaryCurrency: null,
                  seniority: null,
                  employmentType: null,
                  summary: "Lead frontend architecture.",
                  description: "Full description for Beacon Co.",
                  facts: { fullListingRead: true },
                },
          ),
          failures: [],
        }),
      ),
      fitJobs: vi.fn<JobSearchEngine["fitJobs"]>(() => Promise.resolve([])),
    },
  });
  runners.push(runner);

  const started = await runner.start({ depth: "quick", postedWithin: "any" });
  await vi.waitFor(() => {
    const latest = store.searches.get(started.id);
    expect(latest?.finishedAt).not.toBeNull();
  });

  const row = createSearchSourcesStore(store).get(started.id, target.id);
  expect(row?.state).toBe("done");
  expect(row?.found).toBe(2);
  expect(row?.added).toBe(1);
  expect(row?.merged).toBe(1);
  expect(row?.message).toContain(
    "Persisted: 2 read; 1 added; 1 already saved/merged.",
  );
});

test("accepts updated closure or enriched evidence for an already-streamed URL without double-counting cards", async () => {
  const store = openJobStore(":memory:");
  stores.push(store);
  const target = JobDiscoveryTargetSchema.parse({
    id: "stream-board",
    label: "Stream Board",
    startingUrl: "https://stream.example.test/jobs",
  });
  const context: JobSearchContext = {
    profile: CandidateProfileSchema.parse({
      id: "synthetic",
      firstName: "Robin",
      lastName: "Ashford",
      fullName: "Robin Ashford",
      headline: "Platform Engineer",
      summary: null,
      currentLocation: "Remote",
      yearsExperience: 7,
      baseResume: {
        id: "resume",
        fileName: "synthetic.txt",
        uploadedAt: "2026-11-30T00:00:00.000Z",
      },
    }),
    searchPreferences: JobSearchPreferencesSchema.parse({
      targetRoles: ["Platform Engineer"],
      locations: ["Remote"],
      minimumSalaryUsd: null,
      approvalMode: "review_before_submit",
      tailoringMode: "balanced",
    }),
    sources: [target],
    sourceInstructionArtifacts: [],
  };
  const cardUrl = "https://stream.example.test/jobs/role-99";
  const thinCard: ListingCard = {
    url: cardUrl,
    title: "Platform Engineer",
    text: "Platform Engineer — Stream Co",
    cardFingerprint: "fp-99",
    sourceId: target.id,
    sourceLabel: target.label,
  };
  const closedUpdate: ListingCard = {
    ...thinCard,
    closed: true,
    searchRejection: {
      category: "closed",
      reason: "Vacancy closed on live page.",
    },
  };

  const runner = createJobSearchRunner({
    store,
    readContext: () => Promise.resolve(context),
    engine: {
      collectSource: vi.fn<JobSearchEngine["collectSource"]>(
        async ({ onCards }) => {
          // Early checkpoint streams the thin card first; final inventory marks it closed.
          await onCards?.([thinCard]);
          return {
            cards: [closedUpdate],
            pagesRead: 1,
            complete: true,
            notes: [],
          };
        },
      ),
      screenCards: vi.fn<JobSearchEngine["screenCards"]>(({ cards }) =>
        Promise.resolve({
          related: cards.filter((c) => !c.closed && !c.searchRejection),
          seen: [],
          skipped: 0,
        }),
      ),
      readListings: vi.fn<JobSearchEngine["readListings"]>(({ cards }) =>
        Promise.resolve({
          jobs: cards.map((card) => ({
            title: card.title,
            company: "Stream Co",
            location: "Remote",
            workModes: ["remote"],
            url: card.url,
            applyUrl: null,
            sourceId: card.sourceId,
            sourceLabel: card.sourceLabel,
            sourceJobId: "99",
            postedAt: null,
            salaryText: null,
            salaryMin: null,
            salaryMax: null,
            salaryCurrency: null,
            seniority: null,
            employmentType: null,
            summary: null,
            description: "Full description",
            facts: { fullListingRead: true },
          })),
          failures: [],
        }),
      ),
      fitJobs: vi.fn<JobSearchEngine["fitJobs"]>(() => Promise.resolve([])),
    },
  });
  runners.push(runner);

  const started = await runner.start({ depth: "quick", postedWithin: "any" });
  await vi.waitFor(() => {
    const latest = store.searches.get(started.id);
    expect(latest?.finishedAt).not.toBeNull();
  });

  const row = createSearchSourcesStore(store).get(started.id, target.id);
  // Card count must remain 1 (not double-counted), and the job must not stay open in Found.
  expect(row?.cards).toBe(1);
  expect(store.listJobs({ stage: "found" }).total).toBe(0);
});

test("late closures/rejections during in-flight screening or reading never land in Found, and late enrichment never saves a screening-rejected card", async () => {
  const store = openJobStore(":memory:");
  stores.push(store);
  const target = JobDiscoveryTargetSchema.parse({
    id: "race-board",
    label: "Race Board",
    startingUrl: "https://race.example.test/jobs",
  });
  const context: JobSearchContext = {
    profile: CandidateProfileSchema.parse({
      id: "synthetic",
      firstName: "Robin",
      lastName: "Ashford",
      fullName: "Robin Ashford",
      headline: "Platform Engineer",
      summary: null,
      currentLocation: "Remote",
      yearsExperience: 7,
      baseResume: {
        id: "resume",
        fileName: "synthetic.txt",
        uploadedAt: "2026-11-30T00:00:00.000Z",
      },
    }),
    searchPreferences: JobSearchPreferencesSchema.parse({
      targetRoles: ["Platform Engineer"],
      locations: ["Remote"],
      minimumSalaryUsd: null,
      approvalMode: "review_before_submit",
      tailoringMode: "balanced",
    }),
    sources: [target],
    sourceInstructionArtifacts: [],
  };

  const closedCard: ListingCard = {
    url: "https://race.example.test/jobs/late-closed",
    title: "Platform Engineer (Late Close)",
    text: "Platform Engineer at Race Co",
    cardFingerprint: "fp-late-closed",
    sourceId: target.id,
    sourceLabel: target.label,
  };
  const rejectedCard: ListingCard = {
    url: "https://race.example.test/jobs/late-rejected",
    title: "Platform Engineer (Late Reject)",
    text: "Platform Engineer at Race Co",
    cardFingerprint: "fp-late-rejected",
    sourceId: target.id,
    sourceLabel: target.label,
  };
  const screenRejectedCard: ListingCard = {
    url: "https://race.example.test/jobs/screen-rejected",
    title: "Office Coordinator",
    text: "Office Coordinator at Race Co",
    cardFingerprint: "fp-screen-rejected",
    sourceId: target.id,
    sourceLabel: target.label,
  };

  let releaseRead!: () => void;
  const readGate = new Promise<void>((resolve) => {
    releaseRead = resolve;
  });
  let readStartedResolve!: () => void;
  const readStarted = new Promise<void>((resolve) => {
    readStartedResolve = resolve;
  });

  const runner = createJobSearchRunner({
    store,
    readContext: () => Promise.resolve(context),
    engine: {
      collectSource: vi.fn<JobSearchEngine["collectSource"]>(
        async ({ onCards }) => {
          await onCards?.([closedCard, rejectedCard, screenRejectedCard]);
          // Wait until screening finished and readListings is actively in flight for the two related cards.
          await readStarted;
          // Emit late updates AFTER waves.drop returns []:
          // 1) closedCard became closed; 2) rejectedCard got searchRejection;
          // 3) screenRejectedCard (rejected by screening model!) got enriched providerFacts.
          const finalCards: ListingCard[] = [
            {
              ...closedCard,
              closed: true,
              searchRejection: { category: "closed", reason: "Closed live." },
            },
            {
              ...rejectedCard,
              searchRejection: {
                category: "place",
                reason: "US-only on live page.",
              },
            },
            {
              ...screenRejectedCard,
              listingText: "Detailed Office Coordinator duties and perks.",
              providerFacts: {
                company: "Race Co",
                location: "Remote",
                workModes: ["remote"],
                employmentType: null,
                postedAt: null,
                salaryText: null,
                applyUrl: null,
              },
            },
          ];
          await onCards?.(finalCards);
          releaseRead();
          return {
            cards: finalCards,
            pagesRead: 1,
            complete: true,
            notes: [],
          };
        },
      ),
      screenCards: vi.fn<JobSearchEngine["screenCards"]>(({ cards }) =>
        Promise.resolve({
          related: cards.filter((c) => c.url !== screenRejectedCard.url),
          seen: cards
            .filter((c) => c.url === screenRejectedCard.url)
            .map((c) => ({
              url: c.url,
              cardFingerprint: c.cardFingerprint,
              roleGoalsKey: "roles",
              verdict: "unrelated" as const,
            })),
          skipped: 0,
        }),
      ),
      readListings: vi.fn<JobSearchEngine["readListings"]>(
        async ({ cards }) => {
          readStartedResolve();
          await readGate;
          return {
            jobs: cards.map((card, i) => ({
              title: card.title,
              company: "Race Co",
              location: "Remote",
              workModes: ["remote"],
              url: card.url,
              applyUrl: null,
              sourceId: card.sourceId,
              sourceLabel: card.sourceLabel,
              sourceJobId: `race-${i}`,
              postedAt: null,
              salaryText: null,
              salaryMin: null,
              salaryMax: null,
              salaryCurrency: null,
              seniority: null,
              employmentType: null,
              summary: null,
              description: "Full description",
              facts: { fullListingRead: true },
            })),
            failures: [],
          };
        },
      ),
      fitJobs: vi.fn<JobSearchEngine["fitJobs"]>(() => Promise.resolve([])),
    },
  });
  runners.push(runner);

  const started = await runner.start({ depth: "quick", postedWithin: "any" });
  await vi.waitFor(() => {
    const latest = store.searches.get(started.id);
    expect(latest?.finishedAt).not.toBeNull();
  });

  // None of the three (late-closed, late-rejected, screening-rejected+enriched) may end up open in Found.
  expect(store.listJobs({ stage: "found" }).total).toBe(0);
  expect(store.findKnownUrls([screenRejectedCard.url])).toEqual([]);
  expect(store.findKnownUrls([rejectedCard.url])).toEqual([]);
});

test("post-persistence late searchRejection hides a newly saved job and post-persistence changed same-URL facts update it", async () => {
  const store = openJobStore(":memory:");
  stores.push(store);
  const target = JobDiscoveryTargetSchema.parse({
    id: "post-save-board",
    label: "Post Save Board",
    startingUrl: "https://postsave.example.test/jobs",
  });
  const context: JobSearchContext = {
    profile: CandidateProfileSchema.parse({
      id: "synthetic",
      firstName: "Robin",
      lastName: "Ashford",
      fullName: "Robin Ashford",
      headline: "Platform Engineer",
      summary: null,
      currentLocation: "Remote",
      yearsExperience: 7,
      baseResume: {
        id: "resume",
        fileName: "synthetic.txt",
        uploadedAt: "2026-11-30T00:00:00.000Z",
      },
    }),
    searchPreferences: JobSearchPreferencesSchema.parse({
      targetRoles: ["Platform Engineer"],
      locations: ["Remote"],
      minimumSalaryUsd: null,
      approvalMode: "review_before_submit",
      tailoringMode: "balanced",
    }),
    sources: [target],
    sourceInstructionArtifacts: [],
  };

  const rejectLaterCard: ListingCard = {
    url: "https://postsave.example.test/jobs/reject-later",
    title: "Platform Engineer (Reject Later)",
    text: "Platform Engineer at PostSave Co",
    cardFingerprint: "fp-reject-later",
    sourceId: target.id,
    sourceLabel: target.label,
  };
  const updateFactsCard: ListingCard = {
    url: "https://postsave.example.test/jobs/update-facts",
    title: "Platform Engineer (Original Title)",
    text: "Original short card text",
    cardFingerprint: "fp-update-facts",
    sourceId: target.id,
    sourceLabel: target.label,
  };

  let savedResolve!: () => void;
  const bothSaved = new Promise<void>((resolve) => {
    savedResolve = resolve;
  });

  const runner = createJobSearchRunner({
    store,
    readContext: () => Promise.resolve(context),
    engine: {
      collectSource: vi.fn<JobSearchEngine["collectSource"]>(
        async ({ onCards }) => {
          await onCards?.([rejectLaterCard, updateFactsCard]);
          // Wait until both jobs are ALREADY persisted in SQLite.
          await bothSaved;
          const lateCards: ListingCard[] = [
            {
              ...rejectLaterCard,
              searchRejection: {
                category: "place",
                reason: "US-only verified on employer page.",
              },
            },
            {
              ...updateFactsCard,
              title: "Staff Platform Engineer (Updated Title)",
              locationHint: "Vienna",
              listingText:
                "Updated comprehensive full listing text with distributed systems requirements.",
            },
          ];
          await onCards?.(lateCards);
          // Only the card's published place changes after the full read.
          lateCards[1] = { ...lateCards[1]!, locationHint: "Graz" };
          await onCards?.(lateCards);
          lateCards[1] = {
            ...lateCards[1],
            postedAtText: "Posted One Month Ago",
            postedAtObservedAt: "2026-12-12T07:00:00.000Z",
          };
          await onCards?.(lateCards);
          return {
            cards: lateCards,
            pagesRead: 1,
            complete: true,
            notes: [],
          };
        },
      ),
      screenCards: vi.fn<JobSearchEngine["screenCards"]>(({ cards }) =>
        Promise.resolve({ related: [...cards], seen: [], skipped: 0 }),
      ),
      readListings: vi.fn<JobSearchEngine["readListings"]>(({ cards }) => {
        setTimeout(() => savedResolve(), 20);
        return Promise.resolve({
          jobs: cards.map((card, i) => ({
            title: card.title,
            company: "PostSave Co",
            location: "Remote",
            workModes: ["remote"],
            url: card.url,
            applyUrl: null,
            sourceId: card.sourceId,
            sourceLabel: card.sourceLabel,
            sourceJobId: `ps-${i}`,
            postedAt: null,
            salaryText: "$140,000 - $180,000",
            salaryMin: 140_000,
            salaryMax: 180_000,
            salaryCurrency: "USD",
            seniority: null,
            employmentType: null,
            summary: null,
            description: "Initial short description",
            facts: { fullListingRead: true },
          })),
          failures: [],
        });
      }),
      fitJobs: vi.fn<JobSearchEngine["fitJobs"]>(() => Promise.resolve([])),
    },
  });
  runners.push(runner);

  const started = await runner.start({ depth: "quick", postedWithin: "any" });
  await vi.waitFor(
    () => {
      const latest = store.searches.get(started.id);
      expect(latest?.finishedAt).not.toBeNull();
    },
    { timeout: 5_000 },
  );

  const foundRows = store.listJobs({ stage: "found" }).rows;
  expect(foundRows).toHaveLength(1);
  expect(foundRows[0]!.title).toBe("Staff Platform Engineer (Updated Title)");
  const keptDetail = store.getJob(foundRows[0]!.id);
  expect(keptDetail?.description).toContain(
    "Updated comprehensive full listing",
  );
  expect(keptDetail?.facts.listingLocation).toBe("Graz");
  expect(keptDetail?.postedAt).toBeNull();
  expect(keptDetail?.facts.postingDateEvidence?.card).toEqual({
    text: "Posted One Month Ago",
    observedAt: "2026-12-12T07:00:00.000Z",
  });
  expect(keptDetail?.facts.listingCardText).not.toContain("Vienna");
  expect(keptDetail?.salary).toEqual({
    min: 140_000,
    max: 180_000,
    currency: "USD",
  });
  const hiddenRows = store.listJobs({ stage: "hidden" }).rows;
  expect(hiddenRows).toHaveLength(1);
  expect(hiddenRows[0]!.stageNote).toBe("US-only verified on employer page.");
  const hiddenRow = store
    .sql("SELECT stage, hide_owner, stage_note FROM jobs WHERE id = ?")
    .get(hiddenRows[0]!.id) as
    | { stage: string; hide_owner: string | null; stage_note: string | null }
    | undefined;
  expect(hiddenRow).toEqual({
    stage: "hidden",
    hide_owner: "person",
    stage_note: "US-only verified on employer page.",
  });
});

test("post-persistence late searchRejection keeps stage guard when job already left found", async () => {
  const store = openJobStore(":memory:");
  stores.push(store);
  const target = JobDiscoveryTargetSchema.parse({
    id: "guard-board",
    label: "Guard Board",
    startingUrl: "https://guard.example.test/jobs",
  });
  const context: JobSearchContext = {
    profile: CandidateProfileSchema.parse({
      id: "synthetic",
      firstName: "Robin",
      lastName: "Ashford",
      fullName: "Robin Ashford",
      headline: "Platform Engineer",
      summary: null,
      currentLocation: "Remote",
      yearsExperience: 7,
      baseResume: {
        id: "resume",
        fileName: "synthetic.txt",
        uploadedAt: "2026-11-30T00:00:00.000Z",
      },
    }),
    searchPreferences: JobSearchPreferencesSchema.parse({
      targetRoles: ["Platform Engineer"],
      locations: ["Remote"],
      minimumSalaryUsd: null,
      approvalMode: "review_before_submit",
      tailoringMode: "balanced",
    }),
    sources: [target],
    sourceInstructionArtifacts: [],
  };

  const card: ListingCard = {
    url: "https://guard.example.test/jobs/shortlisted-first",
    title: "Platform Engineer (Shortlisted First)",
    text: "Platform Engineer at Guard Co",
    cardFingerprint: "fp-guard",
    sourceId: target.id,
    sourceLabel: target.label,
  };

  let savedResolve!: () => void;
  const saved = new Promise<void>((resolve) => {
    savedResolve = resolve;
  });

  const runner = createJobSearchRunner({
    store,
    readContext: () => Promise.resolve(context),
    engine: {
      collectSource: vi.fn<JobSearchEngine["collectSource"]>(
        async ({ onCards }) => {
          await onCards?.([card]);
          await saved;
          const found = store.listJobs({ stage: "found" }).rows;
          expect(found).toHaveLength(1);
          store.moveJobs({
            selection: { ids: [found[0]!.id] },
            to: "shortlisted",
          });
          const lateCard: ListingCard = {
            ...card,
            searchRejection: {
              category: "place",
              reason: "Late place rejection.",
            },
          };
          await onCards?.([lateCard]);
          return {
            cards: [lateCard],
            pagesRead: 1,
            complete: true,
            notes: [],
          };
        },
      ),
      screenCards: vi.fn<JobSearchEngine["screenCards"]>(({ cards }) =>
        Promise.resolve({ related: [...cards], seen: [], skipped: 0 }),
      ),
      readListings: vi.fn<JobSearchEngine["readListings"]>(({ cards }) => {
        setTimeout(() => savedResolve(), 20);
        return Promise.resolve({
          jobs: cards.map((entry, i) => ({
            title: entry.title,
            company: "Guard Co",
            location: "Remote",
            workModes: ["remote"],
            url: entry.url,
            applyUrl: null,
            sourceId: entry.sourceId,
            sourceLabel: entry.sourceLabel,
            sourceJobId: `g-${i}`,
            postedAt: null,
            salaryText: null,
            salaryMin: null,
            salaryMax: null,
            salaryCurrency: null,
            seniority: null,
            employmentType: null,
            summary: null,
            description: "Platform engineering role.",
            facts: { fullListingRead: true },
          })),
          failures: [],
        });
      }),
      fitJobs: vi.fn<JobSearchEngine["fitJobs"]>(() => Promise.resolve([])),
    },
  });
  runners.push(runner);

  const started = await runner.start({ depth: "quick", postedWithin: "any" });
  await vi.waitFor(
    () => {
      const latest = store.searches.get(started.id);
      expect(latest?.finishedAt).not.toBeNull();
    },
    { timeout: 5_000 },
  );

  const shortlisted = store.listJobs({ stage: "shortlisted" }).rows;
  expect(shortlisted).toHaveLength(1);
  const row = store
    .sql("SELECT stage, hide_owner, stage_note FROM jobs WHERE id = ?")
    .get(shortlisted[0]!.id) as
    | { stage: string; hide_owner: string | null; stage_note: string | null }
    | undefined;
  expect(row).toEqual({
    stage: "shortlisted",
    hide_owner: null,
    stage_note: null,
  });
});

test("post-score late searchRejection and soft preferences rejection never auto-hide an open job, while upstream closed still hides", async () => {
  const store = openJobStore(":memory:");
  stores.push(store);
  const target = JobDiscoveryTargetSchema.parse({
    id: "careers-board",
    label: "Careers Board",
    startingUrl: "https://careers.example.test/jobs",
  });
  const context: JobSearchContext = {
    profile: CandidateProfileSchema.parse({
      id: "synthetic",
      firstName: "Robin",
      lastName: "Ashford",
      fullName: "Robin Ashford",
      headline: "Full-Stack Engineer",
      summary: null,
      currentLocation: "Remote",
      yearsExperience: 7,
      baseResume: {
        id: "resume",
        fileName: "synthetic.txt",
        uploadedAt: "2026-11-30T00:00:00.000Z",
      },
    }),
    searchPreferences: JobSearchPreferencesSchema.parse({
      targetRoles: ["Full-Stack Engineer"],
      locations: ["Remote"],
      minimumSalaryUsd: null,
      approvalMode: "review_before_submit",
      tailoringMode: "balanced",
    }),
    sources: [target],
    sourceInstructionArtifacts: [],
  };

  const scoredRole: ListingCard = {
    url: "https://careers.example.test/jobs/open-scored",
    title: "Senior Full-Stack Engineer",
    text: "Senior Full-Stack Engineer at Example Co",
    cardFingerprint: "fp-open-scored",
    sourceId: target.id,
    sourceLabel: target.label,
  };
  const softPrefRole: ListingCard = {
    url: "https://careers.example.test/jobs/open-pref",
    title: "Backend Engineer",
    text: "Backend Engineer at Example Co",
    cardFingerprint: "fp-open-pref",
    sourceId: target.id,
    sourceLabel: target.label,
  };
  const closedRole: ListingCard = {
    url: "https://careers.example.test/jobs/closed-later",
    title: "Platform Engineer",
    text: "Platform Engineer at Example Co",
    cardFingerprint: "fp-closed-later",
    sourceId: target.id,
    sourceLabel: target.label,
  };

  let scoredResolve!: () => void;
  const scoredReady = new Promise<void>((resolve) => {
    scoredResolve = resolve;
  });

  const runner = createJobSearchRunner({
    store,
    readContext: () => Promise.resolve(context),
    engine: {
      collectSource: vi.fn<JobSearchEngine["collectSource"]>(
        async ({ onCards }) => {
          await onCards?.([scoredRole, softPrefRole, closedRole]);
          await scoredReady;
          // Simulate browser search finishing after fit already scored open-scored & closed-later:
          // - open-scored gets a late non-closed rejection (must NOT hide scored open job)
          // - open-pref gets a soft preferences posting-age rejection (must NOT hide)
          // - closed-later is confirmed closed upstream (MUST hide as closed_listing)
          const lateCards: ListingCard[] = [
            {
              ...scoredRole,
              searchRejection: {
                category: "person_exclusion",
                reason:
                  "Posted 90 days ago — outside 7-day postedWithin window.",
              },
            },
            {
              ...softPrefRole,
              searchRejection: {
                category: "preferences",
                reason:
                  "Posted 40 days ago — outside 7-day postedWithin window.",
              },
            },
            {
              ...closedRole,
              closed: true,
              searchRejection: {
                category: "closed",
                reason: "This position has been filled.",
              },
            },
          ];
          await onCards?.(lateCards);
          return {
            cards: lateCards,
            pagesRead: 1,
            complete: true,
            notes: [],
          };
        },
      ),
      screenCards: vi.fn<JobSearchEngine["screenCards"]>(({ cards }) =>
        Promise.resolve({ related: [...cards], seen: [], skipped: 0 }),
      ),
      readListings: vi.fn<JobSearchEngine["readListings"]>(({ cards }) =>
        Promise.resolve({
          jobs: cards.map((entry, i) => ({
            title: entry.title,
            company: "Example Co",
            location: "Remote",
            workModes: ["remote"],
            url: entry.url,
            applyUrl: null,
            sourceId: entry.sourceId,
            sourceLabel: entry.sourceLabel,
            sourceJobId: `job-${i}`,
            postedAt: "2026-06-03T00:00:00.000Z",
            salaryText: null,
            salaryMin: null,
            salaryMax: null,
            salaryCurrency: null,
            seniority: null,
            employmentType: null,
            summary: null,
            description: "Full-stack engineering role.",
            facts: { fullListingRead: true },
          })),
          failures: [],
        }),
      ),
      fitJobs: vi.fn<JobSearchEngine["fitJobs"]>(({ jobs }) => {
        const updates = jobs
          .filter((job) => job.url !== softPrefRole.url)
          .map((job) => ({
            id: job.id,
            score: 88,
            summary: "Strong fit.",
            reasons: ["Matches stack"],
            gaps: [],
          }));
        setTimeout(() => scoredResolve(), 20);
        return Promise.resolve(updates);
      }),
    },
  });
  runners.push(runner);

  const started = await runner.start({ depth: "quick", postedWithin: "week" });
  await vi.waitFor(
    () => {
      const latest = store.searches.get(started.id);
      expect(latest?.finishedAt).not.toBeNull();
    },
    { timeout: 5_000 },
  );

  const foundRows = store.listJobs({ stage: "found" }).rows;
  expect(foundRows.map((row) => row.title).sort()).toEqual([
    "Backend Engineer",
    "Senior Full-Stack Engineer",
  ]);
  const scoredRow = foundRows.find(
    (row) => row.title === "Senior Full-Stack Engineer",
  )!;
  expect(scoredRow.fitScore).toBe(88);
  expect(store.getJob(scoredRow.id)?.postedAt).toBe("2026-06-03T00:00:00.000Z");

  const hiddenRows = store.listJobs({ stage: "hidden" }).rows;
  expect(hiddenRows).toHaveLength(1);
  expect(hiddenRows[0]?.title).toBe("Platform Engineer");
  const closedDbRow = store
    .sql("SELECT stage, hide_owner FROM jobs WHERE id = ?")
    .get(hiddenRows[0]!.id) as { stage: string; hide_owner: string | null };
  expect(closedDbRow).toEqual({
    stage: "hidden",
    hide_owner: "closed_listing",
  });
});

test("listsOnlyActiveOpenings ingests >7d unseen postings under postedWithin=week and skips already-seen postings on a second sync with zero redundant scoring", async () => {
  const store = openJobStore(":memory:");
  stores.push(store);
  const target = JobDiscoveryTargetSchema.parse({
    id: "active-ats",
    label: "Active ATS Board",
    startingUrl: "https://active-ats.example.test/board",
  });
  const context: JobSearchContext = {
    profile: CandidateProfileSchema.parse({
      id: "synthetic",
      firstName: "Robin",
      lastName: "Ashford",
      fullName: "Robin Ashford",
      headline: "Full-Stack Engineer",
      summary: null,
      currentLocation: "Remote",
      yearsExperience: 7,
      baseResume: {
        id: "resume",
        fileName: "synthetic.txt",
        uploadedAt: "2026-11-30T00:00:00.000Z",
      },
    }),
    searchPreferences: JobSearchPreferencesSchema.parse({
      targetRoles: ["Full-Stack Engineer"],
      locations: ["Remote"],
      minimumSalaryUsd: null,
      approvalMode: "review_before_submit",
      tailoringMode: "balanced",
    }),
    sources: [target],
    sourceInstructionArtifacts: [],
  };

  const oldDate = new Date(Date.now() - 45 * 86_400_000).toISOString();
  const activeOldCard: ListingCard = {
    url: "https://active-ats.example.test/board/jobs/1",
    title: "Senior Full-Stack Engineer",
    text: "Senior Full-Stack Engineer at Active Co",
    listingText: "Build distributed web platforms in TypeScript and Node.",
    cardFingerprint: "fp-active-1",
    sourceId: target.id,
    sourceLabel: target.label,
    sourceJobId: "1",
    postedAt: oldDate,
    listsOnlyActiveOpenings: true,
    providerFacts: {
      company: "Active Co",
      location: "Remote",
      workModes: ["remote"],
      employmentType: "Full-time",
      salaryText: null,
      applyUrl: "https://active-ats.example.test/board/jobs/1/apply",
      postedAt: oldDate,
    },
  };
  const unrelatedOldCard: ListingCard = {
    url: "https://active-ats.example.test/board/jobs/2",
    title: "Account Executive",
    text: "Account Executive at Active Co",
    cardFingerprint: "fp-active-2",
    sourceId: target.id,
    sourceLabel: target.label,
    sourceJobId: "2",
    postedAt: oldDate,
    listsOnlyActiveOpenings: true,
  };

  let screenedFreshCount = 0;
  const readListings = vi.fn<JobSearchEngine["readListings"]>(({ cards }) =>
    Promise.resolve({
      jobs: cards.map((entry) => ({
        title: entry.title,
        company: "Active Co",
        location: "Remote",
        workModes: ["remote"],
        url: entry.url,
        applyUrl: entry.providerFacts?.applyUrl ?? null,
        sourceId: entry.sourceId,
        sourceLabel: entry.sourceLabel,
        sourceJobId: entry.sourceJobId ?? null,
        postedAt: entry.postedAt ?? null,
        salaryText: null,
        salaryMin: null,
        salaryMax: null,
        salaryCurrency: null,
        seniority: null,
        employmentType: "Full-time",
        summary: null,
        description: entry.listingText ?? entry.text,
        facts: { fullListingRead: true },
        ...(entry.evidenceFingerprint
          ? {
              listingCardEvidence: {
                url: entry.url,
                sourceId: entry.sourceId,
                fingerprint: entry.evidenceFingerprint,
              },
            }
          : {}),
      })),
      failures: [],
    }),
  );
  const fitJobs = vi.fn<JobSearchEngine["fitJobs"]>(({ jobs }) =>
    Promise.resolve(
      jobs.map((job) => ({
        id: job.id,
        score: 84,
        summary: "Strong match.",
        reasons: ["Matches core stack"],
        gaps: [],
      })),
    ),
  );
  const screenCards = vi.fn<JobSearchEngine["screenCards"]>((input) => {
    const known = new Set(input.knownUrls(input.cards.map((c) => c.url)));
    const seen = new Set(
      input
        .seenCards(input.cards, "roles")
        .filter((c) => c.verdict === "unrelated")
        .map((c) => c.url),
    );
    const fresh = input.cards.filter(
      (c) =>
        input.refreshUrls?.includes(c.url) ||
        (!known.has(c.url) && !seen.has(c.url)),
    );
    screenedFreshCount += fresh.length;
    return Promise.resolve({
      related: fresh.filter((c) => c.title.includes("Engineer")),
      seen: fresh
        .filter((c) => !c.title.includes("Engineer"))
        .map((c) => ({
          url: c.url,
          cardFingerprint: c.cardFingerprint,
          roleGoalsKey: "roles",
          verdict: "unrelated" as const,
        })),
      skipped: input.cards.length - fresh.length,
    });
  });

  const runner = createJobSearchRunner({
    store,
    readContext: () => Promise.resolve(context),
    engine: {
      collectSource: vi.fn<JobSearchEngine["collectSource"]>(() =>
        Promise.resolve({
          cards: [activeOldCard, unrelatedOldCard],
          pagesRead: 1,
          complete: true,
          listsOnlyActiveOpenings: true,
          notes: [],
        }),
      ),
      screenCards,
      readListings,
      fitJobs,
    },
  });
  runners.push(runner);

  // Sync 1: ingests >7d active open posting even under postedWithin="week", scores it, and leaves it in found.
  const first = await runner.start({ depth: "quick", postedWithin: "week" });
  await vi.waitFor(
    () => expect(store.searches.get(first.id)?.finishedAt).not.toBeNull(),
    { timeout: 5_000 },
  );
  expect(store.listJobs({ stage: "found" }).rows).toHaveLength(1);
  expect(store.listJobs({ stage: "hidden" }).rows).toHaveLength(0);
  expect(store.listJobs({ stage: "found" }).rows[0]).toMatchObject({
    title: "Senior Full-Stack Engineer",
    fitScore: 84,
  });
  expect(
    store.getJob(store.listJobs({ stage: "found" }).rows[0]!.id)?.postedAt,
  ).toBe(oldDate);
  expect(screenedFreshCount).toBe(2);
  expect(readListings).toHaveBeenCalledTimes(1);
  expect(fitJobs).toHaveBeenCalledTimes(1);

  // Sync 2: repeat tick skips both already-saved and already-screened-unrelated postings with zero redundant reads/scoring.
  screenedFreshCount = 0;
  const second = await runner.start({ depth: "quick", postedWithin: "week" });
  await vi.waitFor(
    () => expect(store.searches.get(second.id)?.finishedAt).not.toBeNull(),
    { timeout: 5_000 },
  );
  expect(screenedFreshCount).toBe(0);
  expect(readListings).toHaveBeenCalledTimes(1);
  expect(fitJobs).toHaveBeenCalledTimes(1);
  expect(store.listJobs({ stage: "found" }).rows).toHaveLength(1);
});

test("listsOnlyActiveOpenings restores legacy age_retention hidden rows while preserving existing scores and user dismissals", async () => {
  const store = openJobStore(":memory:");
  stores.push(store);
  const target = JobDiscoveryTargetSchema.parse({
    id: "active-restore-board",
    label: "Active Restore Board",
    startingUrl: "https://boards.greenhouse.io/synthetic-restore",
  });
  const context: JobSearchContext = {
    profile: CandidateProfileSchema.parse({
      id: "synthetic",
      firstName: "Robin",
      lastName: "Ashford",
      fullName: "Robin Ashford",
      headline: "Full-Stack Engineer",
      summary: null,
      currentLocation: "Remote",
      yearsExperience: 7,
      baseResume: {
        id: "resume",
        fileName: "synthetic.txt",
        uploadedAt: "2026-11-30T00:00:00.000Z",
      },
    }),
    searchPreferences: JobSearchPreferencesSchema.parse({
      targetRoles: ["Full-Stack Engineer"],
      locations: ["Remote"],
      minimumSalaryUsd: null,
      approvalMode: "review_before_submit",
      tailoringMode: "balanced",
    }),
    sources: [target],
    sourceInstructionArtifacts: [],
  };

  const oldDate = new Date(Date.now() - 45 * 86_400_000).toISOString();
  const ageHiddenUrl = "https://boards.greenhouse.io/synthetic-restore/jobs/1";
  const userDismissedUrl =
    "https://boards.greenhouse.io/synthetic-restore/jobs/2";

  const seeded = store.saveFoundJobs({
    searchId: null,
    jobs: [
      {
        title: "Senior Full-Stack Engineer",
        company: "Restore Co",
        location: "Remote",
        workModes: ["remote"],
        url: ageHiddenUrl,
        applyUrl: null,
        sourceId: target.id,
        sourceLabel: target.label,
        sourceJobId: "r-1",
        postedAt: oldDate,
        salaryText: null,
        salaryMin: null,
        salaryMax: null,
        salaryCurrency: null,
        seniority: null,
        employmentType: null,
        summary: null,
        description: "Full-stack engineering role.",
        facts: { fullListingRead: true },
        hiddenReason:
          "Posted more than 30 days ago; this search kept newer listings. You can show it again.",
        hideOwner: "age_retention",
      },
      {
        title: "Principal Engineer",
        company: "Restore Co",
        location: "Remote",
        workModes: ["remote"],
        url: userDismissedUrl,
        applyUrl: null,
        sourceId: target.id,
        sourceLabel: target.label,
        sourceJobId: "r-2",
        postedAt: oldDate,
        salaryText: null,
        salaryMin: null,
        salaryMax: null,
        salaryCurrency: null,
        seniority: null,
        employmentType: null,
        summary: null,
        description: "Principal engineering role.",
        facts: { fullListingRead: true },
        hiddenReason: "Dismissed by person",
        hideOwner: "person",
      },
    ],
  });
  const [ageHiddenId, userDismissedId] = seeded.ids ?? [];
  // Give the legacy age_retention row a cached score.
  store.setFit([
    {
      id: ageHiddenId!,
      score: 86,
      short: "Strong full-stack match",
      summary: "Strong full-stack match.",
      reasons: ["TypeScript"],
      gaps: [],
      scoredAt: new Date().toISOString(),
    },
  ]);

  const readListings = vi.fn<JobSearchEngine["readListings"]>(() =>
    Promise.resolve({ jobs: [], failures: [] }),
  );
  const fitJobs = vi.fn<JobSearchEngine["fitJobs"]>(() => Promise.resolve([]));

  const runner = createJobSearchRunner({
    store,
    readContext: () => Promise.resolve(context),
    engine: {
      collectSource: vi.fn<JobSearchEngine["collectSource"]>(() =>
        Promise.resolve({
          cards: [
            {
              url: ageHiddenUrl,
              title: "Senior Full-Stack Engineer",
              text: "Senior Full-Stack Engineer",
              cardFingerprint: "fp-restore-1",
              sourceId: target.id,
              sourceLabel: target.label,
              postedAt: oldDate,
              listsOnlyActiveOpenings: true,
            },
            {
              url: userDismissedUrl,
              title: "Principal Engineer",
              text: "Principal Engineer",
              cardFingerprint: "fp-restore-2",
              sourceId: target.id,
              sourceLabel: target.label,
              postedAt: oldDate,
              listsOnlyActiveOpenings: true,
            },
          ],
          pagesRead: 1,
          complete: true,
          listsOnlyActiveOpenings: true,
          notes: [],
        }),
      ),
      screenCards: vi.fn<JobSearchEngine["screenCards"]>((input) => {
        const known = new Set(
          store.findKnownUrls(input.cards.map((c) => c.url)),
        );
        return Promise.resolve({
          related: input.cards.filter((c) => !known.has(c.url)),
          seen: [],
          skipped: input.cards.filter((c) => known.has(c.url)).length,
        });
      }),
      readListings,
      fitJobs,
    },
  });
  runners.push(runner);

  const started = await runner.start({ depth: "quick", postedWithin: "month" });
  await vi.waitFor(
    () => expect(store.searches.get(started.id)?.finishedAt).not.toBeNull(),
    { timeout: 5_000 },
  );

  // Legacy age_retention row restored to Found with its existing score preserved and zero redundant reads/scoring.
  const foundRows = store.listJobs({ stage: "found" }).rows;
  expect(foundRows).toHaveLength(1);
  expect(foundRows[0]).toMatchObject({
    id: ageHiddenId,
    fitScore: 86,
  });
  expect(readListings).not.toHaveBeenCalled();
  expect(fitJobs).not.toHaveBeenCalled();

  // User-dismissed row remains hidden.
  const hiddenRows = store.listJobs({ stage: "hidden" }).rows;
  expect(hiddenRows).toHaveLength(1);
  expect(hiddenRows[0]?.id).toBe(userDismissedId);
});

test.each(["provider", "card", "label only"])(
  "finishRead merges late %s geography and postedAt during an in-flight read even without a longer description",
  async (source) => {
    const store = openJobStore(":memory:");
    stores.push(store);
    const target = JobDiscoveryTargetSchema.parse({
      id: "late-date-board",
      label: "Late Date Board",
      startingUrl: "https://latedate.example.test/jobs",
    });
    const context: JobSearchContext = {
      profile: CandidateProfileSchema.parse({
        id: "synthetic",
        firstName: "Robin",
        lastName: "Ashford",
        fullName: "Robin Ashford",
        headline: "Platform Engineer",
        summary: null,
        currentLocation: "Remote",
        yearsExperience: 7,
        baseResume: {
          id: "resume",
          fileName: "synthetic.txt",
          uploadedAt: "2026-11-30T00:00:00.000Z",
        },
      }),
      searchPreferences: JobSearchPreferencesSchema.parse({
        targetRoles: ["Platform Engineer"],
        locations: ["Remote"],
        minimumSalaryUsd: null,
        approvalMode: "review_before_submit",
        tailoringMode: "balanced",
      }),
      sources: [target],
      sourceInstructionArtifacts: [],
    };

    const lateDate = "2026-10-15T00:00:00.000Z";
    const initialCard: ListingCard = {
      url: "https://latedate.example.test/jobs/1",
      title: "Platform Engineer",
      text: "Platform Engineer at LateDate Co",
      locationHint: "Salzburg",
      cardFingerprint: "fp-late-date",
      sourceId: target.id,
      sourceLabel: target.label,
    };

    let readStartedResolve!: () => void;
    const readStarted = new Promise<void>((resolve) => {
      readStartedResolve = resolve;
    });
    let releaseRead!: () => void;
    const readGate = new Promise<void>((resolve) => {
      releaseRead = resolve;
    });

    const runner = createJobSearchRunner({
      store,
      readContext: () => Promise.resolve(context),
      engine: {
        collectSource: vi.fn<JobSearchEngine["collectSource"]>(
          async ({ onCards }) => {
            await onCards?.([initialCard]);
            await readStarted;
            const datedCard: ListingCard = {
              ...initialCard,
              ...(source === "label only"
                ? {
                    postedAtText: "Posted: Yesterday",
                    postedAtObservedAt: "2026-12-12T07:00:00.000Z",
                  }
                : { postedAt: lateDate, locationHint: "Vienna" }),
              ...(source === "provider"
                ? {
                    listingText:
                      "Detailed platform role description from HTTP read.",
                    providerFacts: {
                      company: "LateDate Co",
                      location: "Austria",
                      workModes: ["hybrid"],
                      facts: {
                        listingLocation: "Styria",
                        listingCardText: "Three days in Graz",
                      },
                      applyUrl: null,
                      salaryText: null,
                      employmentType: null,
                      postedAt: lateDate,
                    },
                  }
                : {}),
            };
            if (source === "card") {
              await onCards?.([
                {
                  ...initialCard,
                  postedAtText: "Posted 30+ days ago",
                  postedAtObservedAt: "2026-12-12T06:00:00.000Z",
                },
              ]);
            }
            await onCards?.([datedCard]);
            releaseRead();
            return {
              cards: [datedCard],
              pagesRead: 1,
              complete: true,
              notes: [],
            };
          },
        ),
        screenCards: vi.fn<JobSearchEngine["screenCards"]>(({ cards }) =>
          Promise.resolve({ related: [...cards], seen: [], skipped: 0 }),
        ),
        readListings: vi.fn<JobSearchEngine["readListings"]>(
          async ({ cards }) => {
            readStartedResolve();
            await readGate;
            return {
              jobs: cards.map((card) => ({
                title: card.title,
                company: "LateDate Co",
                location: "Remote",
                workModes: ["remote"],
                url: card.url,
                applyUrl: null,
                sourceId: card.sourceId,
                sourceLabel: card.sourceLabel,
                sourceJobId: "ld-1",
                postedAt: null,
                salaryText: null,
                salaryMin: null,
                salaryMax: null,
                salaryCurrency: null,
                seniority: null,
                employmentType: null,
                summary: null,
                description:
                  "Detailed platform role description from HTTP read.",
                facts: {
                  fullListingRead: true,
                  listingLocation: "Salzburg",
                  postingDateEvidence: {
                    detail: {
                      text: "1 day ago",
                      observedAt: "2026-12-12T07:01:00.000Z",
                    },
                  },
                  listingCardText:
                    "Platform Engineer at LateDate Co\n\nListing card location: Salzburg\n\nListing travel: Quarterly",
                },
              })),
              failures: [],
            };
          },
        ),
        fitJobs: vi.fn<JobSearchEngine["fitJobs"]>(() => Promise.resolve([])),
      },
    });
    runners.push(runner);

    const started = await runner.start({
      depth: "quick",
      postedWithin: "week",
    });
    await vi.waitFor(
      () => expect(store.searches.get(started.id)?.finishedAt).not.toBeNull(),
      { timeout: 5_000 },
    );

    const foundRows = store.listJobs({ stage: "found" }).rows;
    expect(foundRows).toHaveLength(1);
    const saved = store.getJob(foundRows[0]!.id)!;
    if (source === "label only") {
      expect(saved.postedAt).toBeNull();
      expect(saved.facts.postingDateEvidence).toEqual({
        card: {
          text: "Posted: Yesterday",
          observedAt: "2026-12-12T07:00:00.000Z",
        },
        detail: { text: "1 day ago", observedAt: "2026-12-12T07:01:00.000Z" },
      });
      expect(saved.facts.listingCardText).toContain(
        "Listing travel: Quarterly",
      );
      return;
    }
    expect(saved).toMatchObject({
      postedAt: lateDate,
      location: source === "provider" ? "Austria" : "Remote",
      workModes: source === "provider" ? ["hybrid"] : ["remote"],
      facts: { listingLocation: "Vienna" },
    });
    expect(saved.facts.listingCardText).not.toContain("Salzburg");
    if (source === "provider") {
      expect(saved.facts.listingCardText).toContain("Three days in Graz");
      expect(saved.facts.listingCardText).toContain("Styria");
    } else {
      expect(saved.facts.postingDateEvidence?.card).toEqual({
        text: "Posted 30+ days ago",
        observedAt: "2026-12-12T06:00:00.000Z",
      });
      expect(saved.facts.listingCardText).toContain(
        "Listing travel: Quarterly",
      );
    }
  },
);

test("repeat sync skips fitJobs for unchanged cached and view-deferred (fit_stale=4) merged jobs while rescoring only changed content", async () => {
  const store = openJobStore(":memory:");
  stores.push(store);
  const target = JobDiscoveryTargetSchema.parse({
    id: "ats-repeat",
    label: "Synthetic ATS",
    startingUrl: "https://job-boards.greenhouse.io/synthetic-repeat",
  });
  const unchangedUrl = `${target.startingUrl}/jobs/1001`;
  const deferredUrl = `${target.startingUrl}/jobs/1002`;
  const changedUrl = `${target.startingUrl}/jobs/1003`;

  const initialSaved = store.saveFoundJobs({
    searchId: "prior-search",
    jobs: [
      {
        title: "Staff Platform Engineer",
        company: "Synthetic Repeat Co",
        location: "Remote",
        workModes: ["remote"],
        url: unchangedUrl,
        applyUrl: null,
        sourceId: target.id,
        sourceLabel: target.label,
        sourceJobId: "1001",
        postedAt: null,
        salaryText: null,
        salaryMin: null,
        salaryMax: null,
        salaryCurrency: null,
        seniority: null,
        employmentType: "Full-time",
        summary: null,
        description: "Unchanged cached posting text.",
        facts: { fullListingRead: true },
      },
      {
        title: "Solutions Engineer",
        company: "Synthetic Repeat Co",
        location: "Remote, US",
        workModes: ["remote"],
        url: deferredUrl,
        applyUrl: null,
        sourceId: target.id,
        sourceLabel: target.label,
        sourceJobId: "1002",
        postedAt: null,
        salaryText: null,
        salaryMin: null,
        salaryMax: null,
        salaryCurrency: null,
        seniority: null,
        employmentType: "Full-time",
        summary: null,
        description: "Old low-fit US-only posting text.",
        facts: { fullListingRead: true },
      },
      {
        title: "Backend Engineer",
        company: "Synthetic Repeat Co",
        location: "Remote",
        workModes: ["remote"],
        url: changedUrl,
        applyUrl: null,
        sourceId: target.id,
        sourceLabel: target.label,
        sourceJobId: "1003",
        postedAt: null,
        salaryText: null,
        salaryMin: null,
        salaryMax: null,
        salaryCurrency: null,
        seniority: null,
        employmentType: "Full-time",
        summary: null,
        description: "Original description before role edit.",
        facts: { fullListingRead: true },
      },
    ],
  });
  const [unchangedId, deferredId, changedId] = initialSaved.added as [
    number,
    number,
    number,
  ];
  store.setFit([
    { id: unchangedId, score: 82, summary: "Cached", reasons: [], gaps: [] },
    { id: deferredId, score: 22, summary: "US only", reasons: [], gaps: [] },
    { id: changedId, score: 68, summary: "Before edit", reasons: [], gaps: [] },
  ]);
  // Mark deferredId as view-deferred (fit_stale = 4), mimicking post-profile-edit state.
  store.sql("UPDATE jobs SET fit_stale = 4 WHERE id = ?").run(deferredId);

  const context: JobSearchContext = {
    profile: CandidateProfileSchema.parse({
      id: "synthetic-repeat",
      firstName: "Robin",
      lastName: "Ashford",
      fullName: "Robin Ashford",
      headline: "Backend Engineer",
      summary: null,
      currentLocation: "Remote",
      yearsExperience: 6,
      baseResume: {
        id: "resume",
        fileName: "synthetic.txt",
        uploadedAt: "2026-12-01T00:00:00.000Z",
      },
    }),
    searchPreferences: JobSearchPreferencesSchema.parse({
      targetRoles: ["Backend Engineer"],
      locations: ["Remote"],
      minimumSalaryUsd: null,
      approvalMode: "review_before_submit",
      tailoringMode: "balanced",
    }),
    sources: [target],
    sourceInstructionArtifacts: [],
  };
  const settings = JobSearchSettingsSchema.parse({
    depth: "quick",
    postedWithin: "month",
  });
  const search = store.searches.start(settings, 1);
  const source = sourceWork(target, true);
  createSearchSourcesStore(store).plan(search.id, target, true);

  const makeAtsCard = (
    url: string,
    title: string,
    location: string,
    sourceJobId: string,
    listingText: string,
  ): ListingCard => ({
    url,
    title,
    text: `${title}\nCompany: Synthetic Repeat Co\nLocation: ${location}\nEmployment type: Full-time`,
    cardFingerprint: title.toLowerCase(),
    sourceId: target.id,
    sourceLabel: target.label,
    locationHint: location,
    sourceJobId,
    listingText,
    providerFacts: {
      company: "Synthetic Repeat Co",
      location,
      workModes: ["remote"],
      employmentType: "Full-time",
      salaryText: null,
      applyUrl: null,
      postedAt: null,
    },
  });

  const cards: ListingCard[] = [
    makeAtsCard(
      unchangedUrl,
      "Staff Platform Engineer",
      "Remote",
      "1001",
      "Unchanged cached posting text.",
    ),
    makeAtsCard(
      deferredUrl,
      "Solutions Engineer",
      "Remote, US",
      "1002",
      "Old low-fit US-only posting text.",
    ),
    makeAtsCard(
      changedUrl,
      "Backend Engineer",
      "Remote",
      "1003",
      "Updated description with new Go and Kubernetes requirements.",
    ),
  ];

  const fitJobs = vi.fn<JobSearchEngine["fitJobs"]>(({ jobs }) =>
    Promise.resolve(
      jobs.map((job) => ({
        id: job.id,
        score: 88,
        summary: "Re-scored after real content change",
        reasons: [],
        gaps: [],
      })),
    ),
  );
  const screenCards = vi.fn<JobSearchEngine["screenCards"]>((input) => {
    const waveCards = input.cards;
    const known = new Set(input.knownUrls(waveCards.map((c) => c.url)));
    const refresh = new Set(input.refreshUrls ?? []);
    return Promise.resolve({
      related: waveCards.filter(
        (card) => refresh.has(card.url) || !known.has(card.url),
      ),
      seen: [],
      skipped: waveCards.filter(
        (card) => known.has(card.url) && !refresh.has(card.url),
      ).length,
    });
  });
  const readListings = vi.fn<JobSearchEngine["readListings"]>(({ cards }) =>
    Promise.resolve({
      jobs: cards.map((card) => ({
        title: card.title,
        company: card.providerFacts!.company,
        location: card.providerFacts!.location,
        workModes: [...card.providerFacts!.workModes],
        url: card.url,
        applyUrl: card.providerFacts!.applyUrl,
        sourceId: card.sourceId,
        sourceLabel: card.sourceLabel,
        sourceJobId: card.sourceJobId ?? null,
        postedAt: null,
        salaryText: null,
        salaryMin: null,
        salaryMax: null,
        salaryCurrency: null,
        seniority: null,
        employmentType: card.providerFacts!.employmentType,
        summary: null,
        description: card.listingText!,
        facts: { fullListingRead: true },
        ...(card.evidenceFingerprint
          ? {
              listingCardEvidence: {
                url: card.url,
                sourceId: card.sourceId,
                fingerprint: card.evidenceFingerprint,
              },
            }
          : {}),
      })),
      failures: [],
    }),
  );

  const deps: JobSearchRunnerDeps = {
    store,
    readContext: () => Promise.resolve(context),
    engine: {
      collectSource: vi.fn(),
      screenCards,
      readListings,
      fitJobs,
    },
  };
  const controller = new AbortController();
  controllers.push(controller);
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
  await pipeline.accept(source, cards);
  await pipeline.drain();
  await fits.drain();

  // Only changedUrl entered refreshUrls -> readListings -> fitJobs!
  expect(screenCards.mock.calls[0]?.[0].refreshUrls).toEqual([changedUrl]);
  expect(
    readListings.mock.calls.flatMap(([req]) => req.cards.map((c) => c.url)),
  ).toEqual([changedUrl]);
  expect(fitJobs).toHaveBeenCalledTimes(1);
  expect(fitJobs.mock.calls[0]![0].jobs.map((j) => j.id)).toEqual([changedId]);
  expect(store.getJob(unchangedId)).toMatchObject({
    fitScore: 82,
    fitStale: false,
  });
  expect(
    store.sql("SELECT fit_stale FROM jobs WHERE id = ?").get(deferredId),
  ).toEqual({ fit_stale: 4 });
  expect(store.getJob(changedId)).toMatchObject({
    fitScore: 88,
    fitStale: false,
  });
});

test("readInBrowser pre-read dedup skips already-applied, shortlisted/active-app, and unchanged-v3 found cards across HTTP deferral, resumed browserReads, and mid-run stage changes", async () => {
  const store = openJobStore(":memory:");
  stores.push(store);
  const settings = JobSearchSettingsSchema.parse({ postedWithin: "any" });
  const target = JobDiscoveryTargetSchema.parse({
    id: "browser-board",
    label: "Browser Board",
    startingUrl: "https://board.example.test/jobs",
  });
  const context: JobSearchContext = {
    profile: CandidateProfileSchema.parse({
      id: "synthetic",
      firstName: "Robin",
      lastName: "Ashford",
      fullName: "Robin Ashford",
      headline: "Full-Stack Engineer",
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
      targetRoles: ["Full-Stack Engineer"],
      locations: ["United States"],
      minimumSalaryUsd: null,
      approvalMode: "review_before_submit",
      tailoringMode: "balanced",
    }),
    sources: [target],
    sourceInstructionArtifacts: [],
  };

  const makeCard = (
    slug: string,
    sourceJobId: string,
    text?: string,
  ): ListingCard => ({
    url: `https://board.example.test/jobs/${slug}`,
    title: `Engineer ${slug}`,
    text: text ?? `Engineer ${slug}\nAcme Corp\nRemote`,
    cardFingerprint: `fp-${slug}`,
    sourceId: target.id,
    sourceLabel: target.label,
    sourceJobId,
    companyHint: "Acme Corp",
  });

  const appliedCard = makeCard(
    "applied-7422",
    "7422",
    "Paraphrased card for applied job",
  );
  const openAppCard = makeCard(
    "open-app-7423",
    "7423",
    "Paraphrased card for open app job",
  );
  const unchangedCard = makeCard("unchanged-7424", "7424");
  const midRunAppliedCard = makeCard(
    "midrun-7425",
    "7425",
    "Updated mid-run card",
  );
  const freshCard = makeCard("fresh-7426", "7426");
  const resumedAppliedCard = makeCard("resumed-applied-7427", "7427");

  const preparedUnchanged = store.prepareListingCards([unchangedCard]);
  const unchangedFp = preparedUnchanged.cards[0]!.evidenceFingerprint!;

  const mkStoredJob = (
    card: ListingCard,
    extra: Partial<FoundJob> = {},
  ): FoundJob => ({
    title: card.title,
    company: "Acme Corp",
    location: "Remote",
    workModes: ["remote"],
    url: card.url,
    applyUrl: card.url,
    sourceId: target.id,
    sourceLabel: target.label,
    sourceJobId: card.sourceJobId ?? null,
    postedAt: null,
    salaryText: null,
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    seniority: null,
    employmentType: "Full-time",
    summary: null,
    description: "Complete job description from earlier run.",
    facts: { fullListingRead: true },
    ...extra,
  });

  const saved = store.saveFoundJobs({
    searchId: "prior-search",
    jobs: [
      mkStoredJob(appliedCard, { applyUrl: null }),
      mkStoredJob(openAppCard, { applyUrl: null }),
      mkStoredJob(unchangedCard, {
        listingCardEvidence: {
          url: unchangedCard.url,
          sourceId: target.id,
          fingerprint: unchangedFp,
        },
      }),
      mkStoredJob(midRunAppliedCard, { applyUrl: null }),
      mkStoredJob(resumedAppliedCard, { applyUrl: null }),
    ],
  });
  const [appliedId, openAppId, , midRunId, resumedAppliedId] = saved.added as [
    number,
    number,
    number,
    number,
    number,
  ];
  store.sql("UPDATE jobs SET stage = 'applied' WHERE id = ?").run(appliedId);
  store
    .sql(
      `INSERT INTO applications(job_id, mode, state, queued_at, updated_at)
       VALUES (?, 'confirm_before_submit', 'needs_you', 1000, 1000)`,
    )
    .run(openAppId);
  store
    .sql("UPDATE jobs SET stage = 'applied' WHERE id = ?")
    .run(resumedAppliedId);

  const search = store.searches.start(settings, 1);
  const durable = createSearchSourcesStore(store);
  durable.plan(search.id, target, false);

  // Seed a pre-existing deferred browser_read=1 card for an already-applied job
  // (simulating a restart where the user applied before resume).
  const source = sourceWork(target, false);
  durable.cardQueue(search.id).push([resumedAppliedCard]);
  durable.deferBrowserReads(search.id, [resumedAppliedCard]);

  const browserReadUrls: string[] = [];
  const browserTasks: Array<() => Promise<void>> = [];
  let alreadySavedCount = 0;

  const deps: JobSearchRunnerDeps = {
    store,
    readContext: () => Promise.resolve(context),
    engine: {
      collectSource: vi.fn(),
      // Force all wave cards through to readRelated so we specifically exercise
      // the pre-read dedup guard right before durable.deferBrowserReads & readInBrowser.
      screenCards: vi.fn<JobSearchEngine["screenCards"]>(({ cards }) =>
        Promise.resolve({ related: [...cards], seen: [], skipped: 0 }),
      ),
      readListings: vi.fn<JobSearchEngine["readListings"]>(
        ({ cards, lane }) => {
          if (lane === "http") {
            return Promise.resolve({
              jobs: [],
              failures: cards.map((card) => ({
                url: card.url,
                reason: "Embedded iframe requires browser.",
                requiresBrowser: true,
              })),
            });
          }
          browserReadUrls.push(...cards.map((card) => card.url));
          return Promise.resolve({
            jobs: cards.map((card) => mkStoredJob(card)),
            failures: [],
          });
        },
      ),
      fitJobs: vi.fn<JobSearchEngine["fitJobs"]>(() => Promise.resolve([])),
    },
  };

  const controller = new AbortController();
  controllers.push(controller);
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
    count: (increments) => {
      alreadySavedCount += increments.alreadySaved ?? 0;
    },
    needsAccess: () => {},
    browser: (_src, work) => {
      // Hold browser tasks until we simulate a mid-run transition to `applied`
      // while the task is waiting in the browser queue.
      browserTasks.push(() => work(controller.signal));
    },
  });

  pipeline.restore(source);
  await pipeline.start();
  await pipeline.accept(source, [
    appliedCard,
    openAppCard,
    unchangedCard,
    midRunAppliedCard,
    freshCard,
  ]);
  await pipeline.drain();

  // Resumed already-applied card must have been skipped BEFORE acquiring a browser slot.
  expect(durable.deferredBrowserUrls(search.id, target.id).sort()).toEqual([
    freshCard.url,
    midRunAppliedCard.url,
  ]);

  // Simulate midRunAppliedCard moving to `applied` while queued for a browser tab.
  store.sql("UPDATE jobs SET stage = 'applied' WHERE id = ?").run(midRunId);
  for (const runTask of browserTasks) {
    await runTask();
  }
  await pipeline.drain();

  // ONLY the single brand-new card ran readListings({ lane: "browser" })!
  expect(browserReadUrls).toEqual([freshCard.url]);
  expect(durable.deferredBrowserUrls(search.id, target.id)).toEqual([]);
  expect(source.processed).toBe(6);
  expect(source.row.cards).toBe(6);
  expect(source.row.seen).toBe(5);
  expect(source.row.related).toBe(1);
  expect(alreadySavedCount).toBe(5);
});

test("search pipeline auto-hides Fit-blocked newly discovered jobs into Hidden while keeping stage counts and search counters consistent", async () => {
  const store = openJobStore(":memory:");
  stores.push(store);
  const target = JobDiscoveryTargetSchema.parse({
    id: "board-eligibility",
    label: "Board",
    startingUrl: "https://board.example.test/jobs",
  });
  const context: JobSearchContext = {
    profile: CandidateProfileSchema.parse({
      id: "synthetic",
      firstName: "Robin",
      lastName: "Taylor",
      fullName: "Robin Taylor",
      headline: "Senior Full-Stack Engineer",
      summary: "TypeScript and React engineer.",
      currentLocation: "Berlin, Germany",
      yearsExperience: 7,
      baseResume: {
        id: "resume",
        fileName: "synthetic.txt",
        uploadedAt: "2026-11-30T00:00:00.000Z",
      },
    }),
    searchPreferences: JobSearchPreferencesSchema.parse({
      targetRoles: ["Senior Full-Stack Engineer"],
      locations: ["Remote"],
      minimumSalaryUsd: null,
      approvalMode: "review_before_submit",
      tailoringMode: "balanced",
    }),
    sources: [target],
    sourceInstructionArtifacts: [],
  };
  const blockedCard: ListingCard = {
    url: "https://board.example.test/jobs/us-only",
    title: "US-Only Staff Engineer",
    text: "US-Only Staff Engineer at Stateside Co (Remote, US)",
    cardFingerprint: "fp-us-only",
    sourceId: target.id,
    sourceLabel: target.label,
    sourceJobId: "us-only",
  };
  const eligibleCard: ListingCard = {
    url: "https://board.example.test/jobs/eu-remote",
    title: "EU Remote Engineer",
    text: "EU Remote Engineer at EuroLabs (Remote, Europe)",
    cardFingerprint: "fp-eu-remote",
    sourceId: target.id,
    sourceLabel: target.label,
    sourceJobId: "eu-remote",
  };

  const runner = createJobSearchRunner({
    store,
    readContext: () => Promise.resolve(context),
    engine: {
      collectSource: vi.fn<JobSearchEngine["collectSource"]>(
        async ({ onCards }) => {
          const cards = [blockedCard, eligibleCard];
          await onCards?.(cards);
          return { cards, pagesRead: 1, complete: true, notes: [] };
        },
      ),
      screenCards: vi.fn<JobSearchEngine["screenCards"]>(({ cards }) =>
        Promise.resolve({ related: [...cards], seen: [], skipped: 0 }),
      ),
      readListings: vi.fn<JobSearchEngine["readListings"]>(({ cards }) =>
        Promise.resolve({
          jobs: cards.map((card) => ({
            title: card.title,
            company: card.url === blockedCard.url ? "Stateside Co" : "EuroLabs",
            location: card.url === blockedCard.url ? "Remote, US" : "Remote, Europe",
            workModes: ["remote"],
            url: card.url,
            applyUrl: null,
            sourceId: card.sourceId,
            sourceLabel: card.sourceLabel,
            sourceJobId: card.sourceJobId ?? null,
            postedAt: null,
            salaryText: null,
            salaryMin: null,
            salaryMax: null,
            salaryCurrency: null,
            seniority: null,
            employmentType: null,
            summary: null,
            description: `${card.title} description.`,
            facts: { fullListingRead: true },
          })),
          failures: [],
        }),
      ),
      fitJobs: vi.fn<JobSearchEngine["fitJobs"]>(async ({ jobs, onBatch }) => {
        const fits = jobs.map((job) =>
          job.url === blockedCard.url
            ? {
                id: job.id,
                score: 12,
                summary: "US work authorization required.",
                short: "US authorization required",
                reasons: ["Stack match"],
                gaps: ["US work authorization"],
                limit: { kind: "eligibility" as const, countries: ["US"] },
                eligibility: {
                  assessment: "blocked" as const,
                  explanation: "Requires US work authorization without sponsorship.",
                  quote: "US work authorization required",
                  kind: "country_remote",
                  countries: ["US"],
                },
              }
            : {
                id: job.id,
                score: 86,
                summary: "Strong match across Europe.",
                short: "Strong EU match",
                reasons: ["Stack match"],
                gaps: [],
                eligibility: {
                  assessment: "compatible" as const,
                  explanation: "Remote in Europe matches your authorization.",
                  quote: "Remote, Europe",
                  kind: "broader_remote",
                  countries: ["EU"],
                },
              },
        );
        await onBatch?.(fits);
        return fits;
      }),
    },
  });
  runners.push(runner);

  const started = await runner.start({ depth: "quick", postedWithin: "any" });
  await vi.waitFor(
    () => {
      const latest = store.searches.get(started.id);
      expect(latest?.finishedAt).not.toBeNull();
    },
    { timeout: 5_000 },
  );

  const foundRows = store.listJobs({ stage: "found" }).rows;
  const hiddenRows = store.listJobs({ stage: "hidden" }).rows;
  expect(foundRows.map((r) => r.title)).toEqual(["EU Remote Engineer"]);
  expect(hiddenRows).toHaveLength(1);
  expect(hiddenRows[0]).toMatchObject({
    title: "US-Only Staff Engineer",
    stage: "hidden",
    hideOwner: "ineligible_listing",
    stageNote: "Not eligible: Requires US work authorization without sponsorship.",
  });
  expect(store.stageCounts()).toMatchObject({ found: 1, hidden: 1 });
  expect(store.searches.get(started.id)).toMatchObject({
    found: 2,
    added: 2,
    scored: 2,
  });
  const actualCounts = store
    .sql("SELECT stage, COUNT(*) AS n FROM jobs GROUP BY stage ORDER BY stage")
    .all();
  const storedCounts = store
    .sql("SELECT stage, n FROM job_stage_counts WHERE n > 0 ORDER BY stage")
    .all();
  expect(storedCounts).toEqual(actualCounts);
});
