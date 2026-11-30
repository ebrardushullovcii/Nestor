import {
  CandidateProfileSchema,
  JobDiscoveryTargetSchema,
  JobSearchPreferencesSchema,
  JobSearchSettingsSchema,
  type ListingCard,
} from "@nestor/contracts";
import { openJobStore, createSearchSourcesStore } from "@nestor/db/job-store";
import { afterEach, expect, test, vi } from "vitest";
import type { JobSearchEngine } from "./engine";
import { createFitQueue } from "./fit-queue";
import { createSearchPipeline } from "./pipeline";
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
