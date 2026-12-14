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
});
