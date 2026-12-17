import {
  CandidateProfileSchema,
  DiscoveryPageReadError,
  JobDiscoveryTargetSchema,
  JobSearchPreferencesSchema,
  JobSearchSettingsSchema,
  type FoundJob,
  type ListingCard,
  type ReadDiscoveryPostingPage,
} from "@nestor/contracts";
import { createSearchSourcesStore, openJobStore, type JobStore } from "@nestor/db/job-store";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { JobSearchEngine } from "./engine";
import { createFitQueue } from "./fit-queue";
import { followBoardApplyLinks } from "./follow-apply-links";
import { createSearchPipeline } from "./pipeline";
import { sourceWork } from "./source-work";
import type { JobSearchContext, JobSearchRunnerDeps } from "./types";

const stores: JobStore[] = [];
const controllers: AbortController[] = [];
afterEach(() => {
  for (const controller of controllers.splice(0)) controller.abort();
  for (const store of stores.splice(0)) store.close();
});

function boardListing(url: string, applyUrl: string | null): FoundJob {
  return {
    title: "Senior Engineer",
    company: "Acme",
    location: "Remote",
    workModes: ["remote"],
    url,
    applyUrl,
    sourceId: "board-1",
    sourceLabel: "Board",
    sourceJobId: null,
    postedAt: "2026-12-10T00:00:00.000Z",
    salaryText: null,
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    seniority: null,
    employmentType: null,
    summary: null,
    description: "Build scalable systems.",
    facts: { fullListingRead: true },
  };
}

describe("followBoardApplyLinks closure, availability, and redirect evidence (Items 6, 7, 8)", () => {
  it("propagates providerClosed for Workday canApply=false and Workable state!=published through closure path", async () => {
    const workdayUrl =
      "https://acme.wd5.myworkdayjobs.com/External/job/Berlin/Senior-Engineer_JR100";
    const workableUrl = "https://apply.workable.com/acme/j/ABC12345";
    const readPage = vi.fn<ReadDiscoveryPostingPage>((url) => {
      if (url.includes("/wday/cxs/")) {
        return Promise.resolve({
          finalUrl: url,
          html: JSON.stringify({
            jobPostingInfo: {
              title: "Senior Engineer",
              location: "Berlin",
              jobDescription: "<p>Build backend systems.</p>",
              canApply: false,
              jobReqId: "JR100",
            },
            hiringOrganization: { name: "Acme" },
          }),
        });
      }
      return Promise.resolve({
        finalUrl: url,
        html: JSON.stringify({
          title: "Senior Engineer",
          company: { name: "Acme" },
          description: "<p>Build backend systems.</p>",
          state: "closed",
          shortcode: "ABC12345",
        }),
      });
    });

    const wdJob = boardListing("https://board.test/jobs/wd-1", workdayUrl);
    const wkJob = boardListing("https://board.test/jobs/wk-1", workableUrl);
    const result = await followBoardApplyLinks(
      { jobs: [wdJob, wkJob], failures: [] },
      readPage,
      undefined,
    );

    expect(result.closed?.sort()).toEqual([wdJob.url, wkJob.url].sort());
    for (const job of result.jobs) {
      expect(job.hiddenReason).toMatch(/^Closed:/u);
      expect(job.hideOwner).toBe("closed_listing");
    }
  });

  it("distinguishes employer 404 from transient 503 network errors without auto-closing", async () => {
    const gh404 = "https://boards.greenhouse.io/acme/jobs/111111";
    const gh503 = "https://boards.greenhouse.io/acme/jobs/222222";
    const readPage = vi.fn<ReadDiscoveryPostingPage>((url) => {
      if (url.endsWith("/111111")) {
        return Promise.reject(new DiscoveryPageReadError(404, url));
      }
      return Promise.reject(new DiscoveryPageReadError(503, url));
    });

    const result = await followBoardApplyLinks(
      {
        jobs: [
          boardListing("https://board.test/jobs/1", gh404),
          boardListing("https://board.test/jobs/2", gh503),
        ],
        failures: [],
      },
      readPage,
      undefined,
    );

    expect(result.closed).toBeUndefined();
    expect(result.jobs[0]?.hiddenReason).toBeUndefined();
    expect(result.jobs[0]?.facts?.atsAvailabilityEvidence).toMatchObject({
      provider: "greenhouse",
      reason: "http_not_found",
      status: 404,
    });
    expect(result.jobs[1]?.facts?.atsAvailabilityEvidence).toBeUndefined();
  });

  it("preserves redirect evidence without clobbering applyUrl when redirecting to a generic jobs index on another host or same host", async () => {
    const readPage = vi.fn<ReadDiscoveryPostingPage>((url) => {
      if (url === "https://board.test/go/generic-offsite") {
        return Promise.resolve({
          finalUrl: "https://acme.test/careers/open-positions",
          html: "",
        });
      }
      if (url === "https://board.test/go/generic-samehost") {
        return Promise.resolve({
          finalUrl: "https://board.test/remote-development-jobs",
          html: "",
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const jobA = boardListing(
      "https://board.test/jobs/a",
      "https://board.test/go/generic-offsite",
    );
    const jobB = boardListing(
      "https://board.test/jobs/b",
      "https://board.test/go/generic-samehost",
    );

    const result = await followBoardApplyLinks(
      { jobs: [jobA, jobB], failures: [] },
      readPage,
      undefined,
    );

    expect(result.jobs[0]?.applyUrl).toBe("https://board.test/go/generic-offsite");
    expect(result.jobs[0]?.facts?.applyLinkRedirectEvidence).toMatchObject({
      requestedUrl: "https://board.test/go/generic-offsite",
      landedUrl: "https://acme.test/careers/open-positions",
      differentHost: true,
      genericOrNonPosting: true,
    });

    expect(result.jobs[1]?.applyUrl).toBe("https://board.test/go/generic-samehost");
    expect(result.jobs[1]?.facts?.applyLinkRedirectEvidence).toMatchObject({
      requestedUrl: "https://board.test/go/generic-samehost",
      landedUrl: "https://board.test/remote-development-jobs",
      differentHost: false,
      genericOrNonPosting: true,
    });
  });
});

describe("pipeline active-feed lastSeenAt evidence and counter consistency (Item 9 & remoteok counter bug)", () => {
  it("records active-feed lastSeenAt/absence in finishCollection and keeps per-source found >= added + merged on late refreshes", async () => {
    const store = openJobStore(":memory:");
    stores.push(store);
    const settings = JobSearchSettingsSchema.parse({ postedWithin: "any" });
    const target = JobDiscoveryTargetSchema.parse({
      id: "remoteok-1",
      label: "RemoteOK",
      startingUrl: "https://remoteok.example.test/jobs",
    });
    const search = store.searches.start(settings, 1);
    const source = sourceWork(target, false);
    createSearchSourcesStore(store).plan(search.id, target, false);

    // Pre-save an older active-feed sighting that will be absent from the complete read.
    const {
      added: [absentId],
    } = store.saveFoundJobs({
      searchId: "older-search",
      jobs: [
        {
          ...boardListing("https://remoteok.example.test/jobs/old-1", null),
          sourceId: target.id,
          sourceLabel: target.label,
        },
      ],
    });

    const context: JobSearchContext = {
      profile: CandidateProfileSchema.parse({
        id: "synthetic",
        firstName: "Robin",
        lastName: "Ashford",
        fullName: "Robin Ashford",
        headline: "Engineer",
        summary: null,
        currentLocation: "United States",
        yearsExperience: 6,
        baseResume: {
          id: "r1",
          fileName: "resume.txt",
          uploadedAt: "2026-12-01T00:00:00.000Z",
        },
      }),
      searchPreferences: JobSearchPreferencesSchema.parse({
        targetRoles: ["Engineer"],
        locations: ["Remote"],
        minimumSalaryUsd: null,
        approvalMode: "review_before_submit",
        tailoringMode: "balanced",
      }),
      sources: [target],
      sourceInstructionArtifacts: [],
    };

    const card1: ListingCard = {
      url: "https://remoteok.example.test/jobs/live-1",
      title: "Backend Engineer",
      text: "Backend Engineer\nAcme\nRemote",
      cardFingerprint: "fp-live-1",
      sourceId: target.id,
      sourceLabel: target.label,
    };

    const deps: JobSearchRunnerDeps = {
      store,
      readContext: () => Promise.resolve(context),
      engine: {
        collectSource: vi.fn<JobSearchEngine["collectSource"]>(),
        screenCards: vi.fn<JobSearchEngine["screenCards"]>(({ cards }) =>
          Promise.resolve({ related: [...cards], seen: [], skipped: 0 }),
        ),
        readListings: vi.fn<JobSearchEngine["readListings"]>(({ cards }) =>
          Promise.resolve({
            jobs: cards.map((c) => ({
              ...boardListing(c.url, null),
              title: c.title,
              sourceId: c.sourceId,
              sourceLabel: c.sourceLabel,
            })),
            failures: [],
          }),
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
      count: () => {},
      needsAccess: () => {},
      browser: () => {},
    });

    await pipeline.start();
    await pipeline.accept(source, [card1]);
    await pipeline.drain();
    // Simulate a late card update for the already-saved card in the same run
    // (previously incremented source.row.merged without incrementing source.row.found!).
    await pipeline.accept(source, [
      {
        ...card1,
        listingText:
          "Backend Engineer\nAcme\nRemote\nExpanded description from late feed update.",
      },
    ]);
    await pipeline.drain();

    expect(source.row.added + (source.row.merged ?? 0) + source.row.hidden).toBeLessThanOrEqual(
      source.row.found,
    );
    expect(source.row.found).toBe(2);
    expect(source.row.added).toBe(1);
    expect(source.row.merged).toBe(1);

    await pipeline.finishCollection(source, new Set([card1.url]), {
      listsOnlyActiveOpenings: true,
    });
    const absentJob = store.getJob(absentId!)!;
    expect(absentJob.stage).toBe("found");
    expect(absentJob.facts.activeFeedEvidence?.absentFromLatestCompleteRead).toBe(
      true,
    );
  });

  it("enriches only screened postings, records verified_open_at on live HTML 200, retires Fit-confirmed 404s, and makes zero destination fetches for rejected junk cards", async () => {
    const store = openJobStore(":memory:");
    stores.push(store);
    const settings = JobSearchSettingsSchema.parse({ postedWithin: "any" });
    const target = JobDiscoveryTargetSchema.parse({
      id: "agg-1",
      label: "EU Remote Jobs",
      startingUrl: "https://aggregator.example.test/jobs",
    });
    const search = store.searches.start(settings, 1);
    const source = sourceWork(target, false);
    createSearchSourcesStore(store).plan(search.id, target, false);

    const context: JobSearchContext = {
      profile: CandidateProfileSchema.parse({
        id: "synthetic",
        firstName: "Robin",
        lastName: "Ashford",
        fullName: "Robin Ashford",
        headline: "Senior Software Engineer",
        summary: null,
        currentLocation: "Germany",
        yearsExperience: 7,
        baseResume: {
          id: "r1",
          fileName: "resume.txt",
          uploadedAt: "2026-12-01T00:00:00.000Z",
        },
      }),
      searchPreferences: JobSearchPreferencesSchema.parse({
        targetRoles: ["Senior Software Engineer"],
        locations: ["Remote"],
        minimumSalaryUsd: null,
        approvalMode: "review_before_submit",
        tailoringMode: "balanced",
      }),
      sources: [target],
      sourceInstructionArtifacts: [],
    };

    const liveDest = "https://careers.evri.test/jobs/senior-eng-1";
    const deadDest = "https://acme.breezy.test/p/closed-2";
    const blockedDest = "https://waf.employer.test/jobs/blocked-3";
    const junkDest = "https://junk.employer.test/jobs/rejected-4";

    const readPage = vi.fn<ReadDiscoveryPostingPage>((url) => {
      if (url === liveDest) {
        return Promise.resolve({
          finalUrl: liveDest,
          html: `<html><body><main><h1>Senior Engineer</h1><p>Remote UK with occasional travel to Morley HQ. Build TypeScript services.</p></main></body></html>`,
        });
      }
      if (url === deadDest) {
        return Promise.reject(new DiscoveryPageReadError(404, deadDest));
      }
      if (url === blockedDest) {
        return Promise.reject(new DiscoveryPageReadError(403, blockedDest));
      }
      throw new Error(`Unexpected destination fetch: ${url}`);
    });

    const cards: ListingCard[] = [
      {
        url: "https://aggregator.example.test/jobs/live-1",
        title: "Senior Engineer",
        text: "Senior Engineer\nEvri\nRemote",
        cardFingerprint: "fp-1",
        sourceId: target.id,
        sourceLabel: target.label,
      },
      {
        url: "https://aggregator.example.test/jobs/dead-2",
        title: "Backend Engineer",
        text: "Backend Engineer\nAcme\nRemote",
        cardFingerprint: "fp-2",
        sourceId: target.id,
        sourceLabel: target.label,
      },
      {
        url: "https://aggregator.example.test/jobs/blocked-3",
        title: "Platform Engineer",
        text: "Platform Engineer\nWafCo\nRemote",
        cardFingerprint: "fp-3",
        sourceId: target.id,
        sourceLabel: target.label,
      },
      {
        url: "https://aggregator.example.test/jobs/junk-4",
        title: "Account Executive",
        text: "Account Executive\nJunkCo\nSales",
        cardFingerprint: "fp-4",
        sourceId: target.id,
        sourceLabel: target.label,
      },
    ];

    const destByCardUrl: Record<string, string> = {
      [cards[0]!.url]: liveDest,
      [cards[1]!.url]: deadDest,
      [cards[2]!.url]: blockedDest,
      [cards[3]!.url]: junkDest,
    };

    const deps: JobSearchRunnerDeps = {
      store,
      readContext: () => Promise.resolve(context),
      engine: {
        collectSource: vi.fn<JobSearchEngine["collectSource"]>(),
        screenCards: vi.fn<JobSearchEngine["screenCards"]>(({ cards: batch }) => {
          const related = batch.filter((c) => !c.url.endsWith("junk-4"));
          const seen = batch
            .filter((c) => c.url.endsWith("junk-4"))
            .map((c) => ({
              url: c.url,
              cardFingerprint: c.cardFingerprint,
              roleGoalsKey: "goals",
              verdict: "unrelated" as const,
            }));
          return Promise.resolve({ related, seen, skipped: 0 });
        }),
        readListings: vi.fn<JobSearchEngine["readListings"]>(({ cards: batch, signal }) =>
          followBoardApplyLinks(
            {
              jobs: batch.map((c) => ({
                ...boardListing(c.url, destByCardUrl[c.url] ?? null),
                title: c.title,
                sourceId: c.sourceId,
                sourceLabel: c.sourceLabel,
              })),
              failures: [],
            },
            readPage,
            signal,
          ),
        ),
        fitJobs: vi.fn<JobSearchEngine["fitJobs"]>(({ jobs: batch }) =>
          Promise.resolve(
            batch.map((job) =>
              job.facts.atsAvailabilityEvidence?.reason === "http_not_found"
                ? {
                    id: job.id,
                    score: 0,
                    closed: true,
                    summary: "Employer destination returned HTTP 404.",
                    short: "Closed; HTTP 404",
                    reasons: [],
                    gaps: ["Closed"],
                  }
                : {
                    id: job.id,
                    score: 72,
                    summary: "Open posting.",
                    short: "Good match",
                    reasons: ["Matching stack"],
                    gaps: [],
                  },
            ),
          ),
        ),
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

    // Zero destination HTTP fetches for the rejected junk card.
    const fetchedUrls = readPage.mock.calls.map(([url]) => url);
    expect(fetchedUrls).not.toContain(junkDest);
    expect(fetchedUrls.sort()).toEqual([blockedDest, deadDest, liveDest].sort());

    const rowFor = (url: string) =>
      store
        .sql(
          "SELECT id, stage, hide_owner AS hideOwner, verified_open_at AS verifiedOpenAt FROM jobs WHERE url = ?",
        )
        .get(url) as
        | {
            id: number;
            stage: string;
            hideOwner: string | null;
            verifiedOpenAt: number | null;
          }
        | undefined;

    // Live HTML 200 -> employerPosting attached + verified_open_at recorded.
    const liveRow = rowFor(cards[0]!.url)!;
    expect(liveRow.stage).toBe("found");
    expect(liveRow.verifiedOpenAt).toEqual(expect.any(Number));
    const liveDetail = store.getJob(liveRow.id)!;
    expect(liveDetail.facts.employerPosting?.pageUrl).toBe(liveDest);
    expect(liveDetail.description).toContain("occasional travel to Morley HQ");

    // Non-API 404 -> atsAvailabilityEvidence persisted, Fit emits closed:true and retires it.
    const deadRow = rowFor(cards[1]!.url)!;
    expect(deadRow.stage).toBe("hidden");
    expect(deadRow.hideOwner).toBe("closed_listing");
    expect(deadRow.verifiedOpenAt).toBeNull();
    const deadDetail = store.getJob(deadRow.id)!;
    expect(deadDetail.facts.atsAvailabilityEvidence).toMatchObject({
      reason: "http_not_found",
      status: 404,
    });

    // Non-API 403 -> gracefully unverified, stays open in Found, verified_open_at stays null.
    const blockedRow = rowFor(cards[2]!.url)!;
    expect(blockedRow.stage).toBe("found");
    expect(blockedRow.verifiedOpenAt).toBeNull();

    // Rejected junk card -> never saved at all.
    expect(rowFor(cards[3]!.url)).toBeUndefined();
  });

  it("finishCollection on an active-only feed immediately enqueues newly absent Found jobs for Fit so stale high scores are retired", async () => {
    const store = openJobStore(":memory:");
    stores.push(store);
    const settings = JobSearchSettingsSchema.parse({ postedWithin: "any" });
    const target = JobDiscoveryTargetSchema.parse({
      id: "active-ats-1",
      label: "Active Employer ATS",
      startingUrl: "https://jobs.example.test/acme",
    });
    const search = store.searches.start(settings, 1);
    const source = sourceWork(target, false);
    createSearchSourcesStore(store).plan(search.id, target, false);

    const [keepId, goneId] = store.saveFoundJobs({
      searchId: search.id,
      jobs: [
        {
          ...boardListing("https://jobs.example.test/acme/keep-1", null),
          title: "Senior Engineer",
          sourceId: target.id,
          sourceLabel: target.label,
        },
        {
          ...boardListing("https://jobs.example.test/acme/gone-2", null),
          title: "Staff Engineer",
          sourceId: target.id,
          sourceLabel: target.label,
        },
      ],
    }).added as [number, number];

    const context: JobSearchContext = {
      profile: CandidateProfileSchema.parse({
        id: "synthetic",
        firstName: "Robin",
        lastName: "Ashford",
        fullName: "Robin Ashford",
        headline: "Senior Software Engineer",
        summary: null,
        currentLocation: "Germany",
        yearsExperience: 7,
        baseResume: {
          id: "r1",
          fileName: "resume.txt",
          uploadedAt: "2026-12-01T00:00:00.000Z",
        },
      }),
      searchPreferences: JobSearchPreferencesSchema.parse({
        targetRoles: ["Senior Software Engineer"],
        locations: ["Remote"],
        minimumSalaryUsd: null,
        approvalMode: "review_before_submit",
        tailoringMode: "balanced",
      }),
      sources: [target],
      sourceInstructionArtifacts: [],
    };

    const fitCalls: number[][] = [];
    const deps: JobSearchRunnerDeps = {
      store,
      readContext: () => Promise.resolve(context),
      engine: {
        collectSource: vi.fn<JobSearchEngine["collectSource"]>(),
        screenCards: vi.fn<JobSearchEngine["screenCards"]>(),
        readListings: vi.fn<JobSearchEngine["readListings"]>(),
        fitJobs: vi.fn<JobSearchEngine["fitJobs"]>(({ jobs: batch }) => {
          fitCalls.push(batch.map((job) => job.id));
          return Promise.resolve(
            batch.map((job) =>
              job.facts.activeFeedEvidence?.absentFromLatestCompleteRead
                ? {
                    id: job.id,
                    score: 0,
                    closed: true,
                    summary: "Absent from employer active-only openings feed.",
                    short: "Closed; removed from feed",
                    reasons: [],
                    gaps: ["Closed"],
                  }
                : {
                    id: job.id,
                    score: 88,
                    summary: "Strong fit.",
                    short: "Strong match",
                    reasons: ["Matching stack"],
                    gaps: [],
                  },
            ),
          );
        }),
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

    // Initial Fit scores both jobs at 88.
    fits.enqueue([keepId, goneId]);
    await fits.drain();
    expect(store.getJob(keepId)?.fitScore).toBe(88);
    expect(store.getJob(goneId)?.fitScore).toBe(88);

    // Complete active-only feed read drops gone-2 -> pipeline enqueues Fit and retires gone-2.
    await pipeline.finishCollection(
      source,
      new Set(["https://jobs.example.test/acme/keep-1"]),
      { listsOnlyActiveOpenings: true },
    );
    await fits.drain();

    expect(fitCalls.at(-1)).toEqual([goneId]);
    expect(store.getJob(keepId)).toMatchObject({
      stage: "found",
      fitScore: 88,
    });
    expect(store.getJob(goneId)).toMatchObject({
      stage: "hidden",
      hideOwner: "closed_listing",
      fitScore: 0,
    });
  });
});
