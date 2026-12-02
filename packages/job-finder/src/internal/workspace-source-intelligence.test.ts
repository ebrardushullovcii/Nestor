import { readFileSync } from "node:fs";

import { afterEach, describe, expect, test, vi } from "vitest";

import {
  DISCOVERY_READER_LOST_ERROR,
  JobDiscoveryTargetSchema,
  SourceDebugWorkerAttemptSchema,
  SourceInstructionArtifactSchema,
  type JobDiscoveryTarget,
  type JobSource,
} from "@nestor/contracts";

import {
  buildDiscoveryStartingUrls,
  buildSourceIntelligenceArtifact,
  canonicalizeRouteForReuse,
  collectPublicProviderJobs,
  inferSourceIntelligenceFromTarget,
  resolveRouteKindForReuse,
  shouldKeepRouteForReuse,
} from "./workspace-source-intelligence";
import { setDiscoveryFeedExecutor } from "./discovery-feed-executor";
import { createSourceInstructionArtifact } from "../test-fixtures";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function createGreenhouseTarget(): JobDiscoveryTarget {
  return {
    id: "greenhouse_remote",
    label: "Remote Greenhouse",
    startingUrl: "https://job-boards.greenhouse.io/remote",
    enabled: true,
    adapterKind: "auto",
    customInstructions: null,
    instructionStatus: "missing",
    validatedInstructionId: null,
    draftInstructionId: null,
    lastDebugRunId: null,
    lastVerifiedAt: null,
    staleReason: null,
  };
}

function createLeverTarget(): JobDiscoveryTarget {
  return {
    id: "lever_aircall",
    label: "Aircall Lever",
    startingUrl: "https://jobs.lever.co/aircall",
    enabled: true,
    adapterKind: "auto",
    customInstructions: null,
    instructionStatus: "missing",
    validatedInstructionId: null,
    draftInstructionId: null,
    lastDebugRunId: null,
    lastVerifiedAt: null,
    staleReason: null,
  };
}

function createEuropeanLeverTarget(): JobDiscoveryTarget {
  return {
    ...createLeverTarget(),
    id: "lever_olx_europe",
    label: "OLX Lever Europe",
    startingUrl: "https://jobs.eu.lever.co/olx",
  };
}

function createAshbyTarget(): JobDiscoveryTarget {
  return {
    ...createGreenhouseTarget(),
    id: "ashby_constructor",
    label: "Constructor Ashby",
    startingUrl: "https://jobs.ashbyhq.com/constructor/ashby_job_1",
  };
}

function createWorkdayTarget(): JobDiscoveryTarget {
  return {
    ...createGreenhouseTarget(),
    id: "workday_amat",
    label: "Applied Materials Workday",
    startingUrl:
      "https://amat.wd1.myworkdayjobs.com/en-US/External/job/SingaporeSGP/Software-Engineer_R2612079",
  };
}

function createUnknownCareersTarget(): JobDiscoveryTarget {
  return {
    id: "unknown_careers",
    label: "Unknown Careers",
    startingUrl: "https://example.com/careers",
    enabled: true,
    adapterKind: "auto",
    customInstructions: null,
    instructionStatus: "missing",
    validatedInstructionId: null,
    draftInstructionId: null,
    lastDebugRunId: null,
    lastVerifiedAt: null,
    staleReason: null,
  };
}

function createSearchSurfaceTarget(): JobDiscoveryTarget {
  return {
    id: "linkedin_default",
    label: "LinkedIn Jobs",
    startingUrl: "https://www.linkedin.com/jobs/",
    enabled: true,
    adapterKind: "auto",
    customInstructions: null,
    instructionStatus: "missing",
    validatedInstructionId: null,
    draftInstructionId: null,
    lastDebugRunId: null,
    lastVerifiedAt: null,
    staleReason: null,
  };
}

async function collectGreenhouseJobs(
  updatedAt: string | null,
  content = "<p>Teach software engineering.</p>",
  firstPublished: string | null = null,
) {
  const target = createGreenhouseTarget();
  const intelligence = inferSourceIntelligenceFromTarget({
    target,
    currentArtifact: null,
  });
  const source: JobSource = "target_site";

  vi.spyOn(globalThis, "fetch").mockResolvedValue({
    ok: true,
    json: () =>
      Promise.resolve({
        jobs: [
          {
            id: 4622190,
            title: "SEI Instructor Lead",
            absolute_url:
              "https://job-boards.greenhouse.io/remote/jobs/4622190",
            location: { name: "New York, NY" },
            updated_at: updatedAt,
            first_published: firstPublished,
            content,
          },
        ],
      }),
  } as Response);

  return collectPublicProviderJobs({
    target,
    artifact: { intelligence },
    source,
  });
}

describe("collectPublicProviderJobs", () => {
  test("reads a feed again on this thread when its reader is lost", async () => {
    const executor = vi.fn(() =>
      Promise.reject(
        Object.assign(new Error("Feed reader exited (1)."), {
          name: DISCOVERY_READER_LOST_ERROR,
        }),
      ),
    );
    setDiscoveryFeedExecutor(executor);
    try {
      const result = await collectGreenhouseJobs(null);
      expect(executor).toHaveBeenCalledOnce();
      expect(globalThis.fetch).toHaveBeenCalledTimes(2);
      expect(result.warning).toBeNull();
      expect(result.jobs.map((job) => job.sourceJobId)).toEqual(["4622190"]);
    } finally {
      setDiscoveryFeedExecutor(null);
    }
  });
  test("an unreadable feed from a live reader is not fetched again", async () => {
    setDiscoveryFeedExecutor(() =>
      Promise.reject(new Error("Unreadable feed")),
    );
    try {
      const result = await collectGreenhouseJobs(null);
      expect(globalThis.fetch).toHaveBeenCalledOnce();
      expect(result.jobs).toEqual([]);
      expect(result.warning).not.toBeNull();
    } finally {
      setDiscoveryFeedExecutor(null);
    }
  });
  test("decodes escaped provider markup before summarizing the job", async () => {
    const result = await collectGreenhouseJobs(
      null,
      "&lt;div class=&quot;content-intro&quot;&gt;&lt;strong&gt;About the role:&lt;/strong&gt;&lt;/div&gt;" +
        "&lt;p&gt;Build React &amp;amp; TypeScript interfaces. Ship &#8220;accessible&#8221; UI.&lt;/p&gt;" +
        "&lt;script&gt;ignore this script&lt;/script&gt;",
    );
    expect(result.jobs[0]?.description).toBe(
      "About the role:\n\nBuild React & TypeScript interfaces. Ship “accessible” UI.",
    );
    expect(result.jobs[0]?.summary).toBe(
      "About the role: Build React & TypeScript interfaces. Ship “accessible” UI.",
    );
  });
  test("collects current Ashby board jobs through the reusable posting API", async () => {
    const target = createAshbyTarget();
    const intelligence = inferSourceIntelligenceFromTarget({
      target,
      currentArtifact: null,
    });
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve({
          jobs: [
            {
              id: "ashby_job_1",
              title: "Software Engineer: Core",
              location: "Remote - EMEA",
              publishedAt: "2026-06-04T12:01:47.857+02:00",
              workplaceType: "Remote",
              employmentType: "FullTime",
              department: "Engineering",
              team: "Core",
              jobUrl: "https://jobs.ashbyhq.com/constructor/ashby_job_1",
              applyUrl:
                "https://jobs.ashbyhq.com/constructor/ashby_job_1/application",
              descriptionPlain: "Build high-availability backend systems.",
            },
          ],
        }),
    } as Response);

    const result = await collectPublicProviderJobs({
      target,
      artifact: { intelligence },
      source: "target_site",
    });

    expect(intelligence.provider).toMatchObject({
      key: "ashby",
      apiAvailability: "available",
      boardSlug: "constructor",
      publicApiUrlTemplate:
        "https://api.ashbyhq.com/posting-api/job-board/constructor",
    });
    expect(result.warning).toBeNull();
    expect(result.jobs[0]).toMatchObject({
      sourceJobId: "ashby_job_1",
      company: "Constructor",
      canonicalUrl: target.startingUrl,
      applicationUrl:
        "https://jobs.ashbyhq.com/constructor/ashby_job_1/application",
      providerKey: "ashby",
      workMode: ["remote"],
      employerDomain: null,
    });
  });

  test("collects an exact Workday job through its public candidate-experience endpoint", async () => {
    const target = createWorkdayTarget();
    const intelligence = inferSourceIntelligenceFromTarget({
      target,
      currentArtifact: null,
    });
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve({
          jobPostingInfo: {
            jobReqId: "R2612079",
            title: "Software Engineer",
            location: "Singapore,SGP",
            externalUrl:
              "https://amat.wd1.myworkdayjobs.com/External/job/SingaporeSGP/Software-Engineer_R2612079",
            jobDescription: "<p>Build software for semiconductor systems.</p>",
            startDate: "2026-02-02",
            timeType: "Full time",
          },
        }),
    } as Response);

    const result = await collectPublicProviderJobs({
      target,
      artifact: { intelligence },
      source: "target_site",
    });

    expect(intelligence.provider).toMatchObject({
      key: "workday",
      apiAvailability: "available",
      boardSlug: "External",
      publicApiUrlTemplate:
        "https://amat.wd1.myworkdayjobs.com/wday/cxs/amat/External/job/SingaporeSGP/Software-Engineer_R2612079",
    });
    expect(result.warning).toBeNull();
    expect(result.jobs[0]).toMatchObject({
      sourceJobId: "R2612079",
      canonicalUrl: target.startingUrl,
      providerKey: "workday",
      description: "Build software for semiconductor systems.",
      employerDomain: null,
    });
  });

  test("prioritizes an exact provider job URL before applying collection caps", async () => {
    const target = {
      ...createGreenhouseTarget(),
      startingUrl:
        "https://job-boards.greenhouse.io/remote/jobs/target_job?gh_src=test",
    };
    const intelligence = inferSourceIntelligenceFromTarget({
      target,
      currentArtifact: null,
    });

    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve({
          jobs: [
            {
              id: "unrelated_job",
              title: "Unrelated role",
              absolute_url:
                "https://job-boards.greenhouse.io/remote/jobs/unrelated_job",
              location: { name: "Remote" },
              content: "<p>Unrelated role.</p>",
            },
            {
              id: "target_job",
              title: "Software Engineer",
              absolute_url:
                "https://job-boards.greenhouse.io/remote/jobs/target_job",
              location: { name: "Remote" },
              content: "<p>Build software.</p>",
            },
          ],
        }),
    } as Response);

    const result = await collectPublicProviderJobs({
      target,
      artifact: { intelligence },
      source: "target_site",
    });

    expect(result.jobs.map((job) => job.sourceJobId)).toEqual([
      "target_job",
      "unrelated_job",
    ]);
  });

  test("maps Greenhouse updated_at to providerUpdatedAt without claiming a posted date", async () => {
    const result = await collectGreenhouseJobs("2024-07-24T16:08:01-04:00");

    expect(result.warning).toBeNull();
    expect(result.jobs).toHaveLength(1);
    expect(result.jobs[0]?.postedAt).toBeNull();
    expect(result.jobs[0]?.providerUpdatedAt).toBe("2024-07-24T20:08:01.000Z");
  });

  test("keeps Greenhouse publication and update timestamps separate", async () => {
    const result = await collectGreenhouseJobs(
      "2026-11-19T10:12:25-05:00",
      undefined,
      "2025-08-27T10:34:20-04:00",
    );
    expect(result.jobs[0]).toMatchObject({
      postedAt: "2025-08-27T14:34:20.000Z",
      providerUpdatedAt: "2026-11-19T15:12:25.000Z",
    });
  });

  test.each(["boards.eu.greenhouse.io", "job-boards.eu.greenhouse.io"])(
    "infers the Greenhouse provider from %s",
    (host) => {
      const target = {
        ...createGreenhouseTarget(),
        startingUrl: `https://${host}/remote`,
      };
      expect(
        inferSourceIntelligenceFromTarget({ target, currentArtifact: null })
          .provider,
      ).toMatchObject({
        key: "greenhouse",
        publicApiUrlTemplate:
          "https://boards-api.greenhouse.io/v1/boards/remote/jobs?content=true",
      });
    },
  );

  test("keeps Greenhouse jobs when provider timestamps are invalid", async () => {
    const result = await collectGreenhouseJobs("not-a-date");

    expect(result.warning).toBeNull();
    expect(result.jobs).toHaveLength(1);
    expect(result.jobs[0]?.postedAt).toBeNull();
    expect(result.jobs[0]?.providerUpdatedAt).toBeNull();
  });

  test("keeps Lever posting dates on postedAt with providerUpdatedAt untouched", async () => {
    const target = createLeverTarget();
    const intelligence = inferSourceIntelligenceFromTarget({
      target,
      currentArtifact: null,
    });

    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve([
          {
            id: "lever_job_1",
            text: "Senior Engineer",
            createdAt: "2024-07-24T16:08:01-04:00",
            hostedUrl: "https://jobs.lever.co/aircall/lever_job_1",
            applyUrl: null,
            descriptionPlain: "Build platform features.",
            categories: {
              location: "Remote",
            },
          },
        ]),
    } as Response);

    const result = await collectPublicProviderJobs({
      target,
      artifact: { intelligence },
      source: "target_site",
    });

    expect(result.warning).toBeNull();
    expect(result.jobs[0]?.postedAt).toBe("2024-07-24T20:08:01.000Z");
    expect(result.jobs[0]?.providerUpdatedAt).toBeNull();
  });

  test("skips isolated malformed records while collecting the rest of the board", async () => {
    const target = createGreenhouseTarget();
    const intelligence = inferSourceIntelligenceFromTarget({
      target,
      currentArtifact: null,
    });
    const records: Array<Record<string, unknown> | string | null> = Array.from(
      { length: 49 },
      (_, index) => ({
        id: index + 1,
        title: `Software Engineer ${index + 1}`,
        absolute_url: `https://job-boards.greenhouse.io/remote/jobs/${index + 1}`,
        location: { name: "Remote" },
        content: "<p>Build software.</p>",
      }),
    );
    records.splice(7, 0, "malformed-provider-record");
    expect(records).toHaveLength(50);

    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ jobs: records }),
    } as Response);

    const result = await collectPublicProviderJobs({
      target,
      artifact: { intelligence },
      source: "target_site",
    });

    expect(result.jobs).toHaveLength(49);
    expect(result.jobs.find((job) => job.sourceJobId === "8")?.title).toBe(
      "Software Engineer 8",
    );
    expect(result.warning).toBe(
      "1 job in this board's list could not be read and was skipped.",
    );
  });

  test("fails collection when every record in the payload is malformed", async () => {
    const target = createGreenhouseTarget();
    const intelligence = inferSourceIntelligenceFromTarget({
      target,
      currentArtifact: null,
    });

    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve({ jobs: [null, 42, "malformed-provider-record"] }),
    } as Response);

    const result = await collectPublicProviderJobs({
      target,
      artifact: { intelligence },
      source: "target_site",
    });

    expect(result.jobs).toEqual([]);
    expect(result.warning).toBe("The job board's job list could not be read.");
  });

  test("normalizes stringified numeric provider timestamps", async () => {
    const target = createLeverTarget();
    const intelligence = inferSourceIntelligenceFromTarget({
      target,
      currentArtifact: null,
    });

    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve([
          {
            id: "lever_job_1",
            text: "Senior Engineer",
            createdAt: "1721851681000",
            hostedUrl: "https://jobs.lever.co/aircall/lever_job_1",
            applyUrl: null,
            descriptionPlain: "Build platform features.",
            additionalPlain: "Remote-friendly engineering culture.",
            workplaceType: "hybrid",
            lists: [
              {
                text: "What we're looking for",
                content:
                  "<p>Production experience with React and TypeScript.</p>",
              },
            ],
            categories: {
              location: "Madrid Office",
            },
          },
        ]),
    } as Response);

    const result = await collectPublicProviderJobs({
      target,
      artifact: { intelligence },
      source: "target_site",
    });

    expect(result.warning).toBeNull();
    expect(result.jobs).toHaveLength(1);
    expect(result.jobs[0]?.postedAt).toBe("2024-07-24T20:08:01.000Z");
    expect(result.jobs[0]?.description).toContain(
      "Production experience with React and TypeScript.",
    );
    expect(result.jobs[0]?.workMode).toContain("hybrid");
  });

  test.each([
    ["onsite", ["onsite"]],
    ["on-site", ["onsite"]],
    ["on site", ["onsite"]],
    ["hybrid / on-site", ["hybrid"]],
    ["remote or on-site", ["remote"]],
    ["not onsite", []],
    ["not on-site", []],
    ["not an on site role", []],
  ])(
    "preserves explicit provider work mode %s",
    async (workplaceType, expected) => {
      const target = createLeverTarget();
      const intelligence = inferSourceIntelligenceFromTarget({
        target,
        currentArtifact: null,
      });
      vi.spyOn(globalThis, "fetch").mockResolvedValue(
        Response.json([
          {
            id: "paris-onsite",
            text: "Frontend Engineer",
            hostedUrl: "https://jobs.lever.co/aircall/paris-onsite",
            categories: { location: "Paris, France" },
            workplaceType,
            descriptionPlain:
              "Build accessible React and TypeScript interfaces.",
          },
        ]),
      );
      const result = await collectPublicProviderJobs({
        target,
        artifact: { intelligence },
        source: "target_site",
      });
      const posting = result.jobs[0]!;
      expect(posting.workMode).toEqual(expected);
    },
  );

  test("uses the European Lever API for EU-hosted boards", () => {
    const intelligence = inferSourceIntelligenceFromTarget({
      target: createEuropeanLeverTarget(),
      currentArtifact: null,
    });
    const provider = intelligence.provider;

    expect(provider).not.toBeNull();
    if (!provider) {
      throw new Error("Expected EU Lever source intelligence.");
    }

    expect(provider.key).toBe("lever");
    expect(provider.publicApiUrlTemplate).toBe(
      "https://api.eu.lever.co/v0/postings/olx?mode=json",
    );
  });

  test("returns a dropped connection to the deciding lane without holding the source", async () => {
    const target = createGreenhouseTarget();
    const intelligence = inferSourceIntelligenceFromTarget({
      target,
      currentArtifact: null,
    });
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(
        new TypeError("fetch failed", { cause: new Error("ENOTFOUND") }),
      );

    const result = await collectPublicProviderJobs({
      target,
      artifact: { intelligence },
      source: "target_site",
    });

    expect(fetchSpy).toHaveBeenCalledOnce();
    expect(result.warning).toContain("could not be reached");
    expect(result.jobs).toEqual([]);
  });

  test("does not ask a provider again after it answers with an error", async () => {
    const target = createGreenhouseTarget();
    const intelligence = inferSourceIntelligenceFromTarget({
      target,
      currentArtifact: null,
    });
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response("not found", { status: 404 }));

    const result = await collectPublicProviderJobs({
      target,
      artifact: { intelligence },
      source: "target_site",
    });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(result.warning).toBe(
      "No job list was found at this board's address (HTTP 404). Check the address with Edit.",
    );
  });

  test("does not time out a feed whose bytes arrived while the process was busy", async () => {
    vi.useFakeTimers({
      toFake: [
        "Date",
        "setTimeout",
        "clearTimeout",
        "setImmediate",
        "clearImmediate",
      ],
    });
    const target = createGreenhouseTarget();
    const intelligence = inferSourceIntelligenceFromTarget({
      target,
      currentArtifact: null,
    });
    const response = new Response(
      JSON.stringify({
        jobs: [
          {
            id: 5501,
            title: "Platform Engineer",
            absolute_url: "https://boards.greenhouse.io/acme/jobs/5501",
            location: { name: "Remote" },
            content: "<p>Build the platform.</p>",
          },
        ],
      }),
      { status: 200 },
    );
    let deliverFeed!: (response: Response) => void;
    const feed = new Promise<Response>((resolve) => {
      deliverFeed = resolve;
    });
    vi.spyOn(globalThis, "fetch").mockReturnValue(feed);

    const collecting = collectPublicProviderJobs({
      target,
      artifact: { intelligence },
      source: "target_site",

      timeoutMs: 30,
    });
    // Queue the quiet-time check, then deliver the response before its
    // setImmediate abort decision. No real event-loop delay is required.
    vi.advanceTimersByTime(30);
    deliverFeed(response);
    await vi.runAllTimersAsync();
    const result = await collecting;

    expect(result.warning).toBeNull();
    expect(result.jobs.map((job) => job.sourceJobId)).toEqual(["5501"]);
  });

  test("normalizes Lever createdAt timestamps when present", async () => {
    const target = createLeverTarget();
    const intelligence = inferSourceIntelligenceFromTarget({
      target,
      currentArtifact: null,
    });

    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve([
          {
            id: "lever_job_1",
            text: "Senior Engineer",
            createdAt: "2024-07-24T16:08:01-04:00",
            hostedUrl: "https://jobs.lever.co/aircall/lever_job_1",
            applyUrl: null,
            descriptionPlain: "Build platform features.",
            categories: {
              location: "Remote",
            },
          },
        ]),
    } as Response);

    const result = await collectPublicProviderJobs({
      target,
      artifact: { intelligence },
      source: "target_site",
    });

    expect(result.warning).toBeNull();
    expect(result.jobs).toHaveLength(1);
    expect(result.jobs[0]?.postedAt).toBe("2024-07-24T20:08:01.000Z");
  });

  test("infers a route-backed no-artifact collection method from the target URL", () => {
    const intelligence = inferSourceIntelligenceFromTarget({
      target: createUnknownCareersTarget(),
      currentArtifact: null,
    });

    expect(intelligence.collection.preferredMethod).toBe("careers_page");
  });

  test("prefers learned discovery routes before the raw target starting URL", () => {
    const target = createUnknownCareersTarget();
    const artifact = createSourceInstructionArtifact({
      id: "instruction_unknown_careers_learned_routes",
      targetId: target.id,
      status: "draft",
      createdAt: "2026-03-20T10:04:00.000Z",
      updatedAt: "2026-03-20T10:05:00.000Z",
      acceptedAt: null,
      basedOnRunId: "debug_run_unknown_careers",
      basedOnAttemptIds: ["debug_attempt_unknown_careers"],
      notes:
        "Prefer learned jobs routes before the generic careers landing page.",
      navigationGuidance: [],
      searchGuidance: [],
      detailGuidance: [],
      applyGuidance: [],
      warnings: [],
      versionInfo: {
        promptProfileVersion: "v1",
        toolsetVersion: "v1",
        adapterVersion: "v1",
        appSchemaVersion: "v1",
      },
      verification: null,
      intelligence: {
        provider: null,
        collection: {
          preferredMethod: "listing_route",
          rankedMethods: ["listing_route", "careers_page", "fallback_search"],
          startingRoutes: [
            {
              url: target.startingUrl,
              label: "Starting URL",
              kind: "listing",
              confidence: 0.6,
            },
            {
              url: "https://example.com/jobs/recommended",
              label: "Learned jobs collection",
              kind: "collection",
              confidence: 0.88,
            },
          ],
          searchRouteTemplates: [
            {
              url: "https://example.com/jobs/search",
              label: "Learned search route",
              kind: "search",
              confidence: 0.95,
            },
          ],
          detailRoutePatterns: [],
          listingMarkers: [],
        },
        apply: {
          applyPath: "unknown",
          authMarkers: [],
          consentMarkers: [],
          questionSurfaceHints: [],
          resumeUploadHints: [],
        },
        reliability: {
          selectorFingerprints: [],
          stableControlNames: [],
          failureFingerprints: [],
          verifiedAt: null,
          freshnessNotes: [],
        },
        overrides: {
          forceMethod: null,
          deniedRoutePatterns: [],
          extraStartingRoutes: ["https://example.com/jobs/curated"],
        },
      },
    });

    expect(buildDiscoveryStartingUrls(target, artifact)).toEqual([
      "https://example.com/jobs/curated",
      "https://example.com/jobs/search",
      "https://example.com/jobs/recommended",
      "https://example.com/careers",
    ]);
  });

  test("filters broken and templated learned routes before reusing discovery starting urls", () => {
    const target = createUnknownCareersTarget();
    const artifact = createSourceInstructionArtifact({
      id: "instruction_unknown_careers_filtered_routes",
      targetId: target.id,
      status: "draft",
      createdAt: "2026-03-20T10:04:00.000Z",
      updatedAt: "2026-03-20T10:05:00.000Z",
      acceptedAt: null,
      basedOnRunId: "debug_run_unknown_careers_filtered_routes",
      basedOnAttemptIds: ["debug_attempt_unknown_careers_filtered_routes"],
      notes: "Broken and templated routes should not be reused.",
      navigationGuidance: [],
      searchGuidance: [],
      detailGuidance: [],
      applyGuidance: [],
      warnings: [],
      versionInfo: {
        promptProfileVersion: "v1",
        toolsetVersion: "v1",
        adapterVersion: "v1",
        appSchemaVersion: "v1",
      },
      verification: null,
      intelligence: {
        provider: null,
        collection: {
          preferredMethod: "listing_route",
          rankedMethods: ["listing_route", "careers_page", "fallback_search"],
          startingRoutes: [
            {
              url: target.startingUrl,
              label: "Starting URL",
              kind: "listing",
              confidence: 0.6,
            },
            {
              url: "https://example.com/jobs/search?currentJobId=123",
              label: "Search route with unstable query",
              kind: "search",
              confidence: 0.9,
            },
            {
              url: "https://example.com/{slug}",
              label: "Templated route",
              kind: "listing",
              confidence: 0.4,
            },
            {
              url: "https://example.com/404",
              label: "Broken route",
              kind: "listing",
              confidence: 0.2,
            },
            {
              url: "https://example.com/jobs/view/123",
              label: "Detail route",
              kind: "detail",
              confidence: 0.5,
            },
          ],
          searchRouteTemplates: [
            {
              url: "https://example.com/jobs/search?selectedJobId=456",
              label: "Search template with unstable query",
              kind: "search",
              confidence: 0.95,
            },
          ],
          detailRoutePatterns: [],
          listingMarkers: [],
        },
        apply: {
          applyPath: "unknown",
          authMarkers: [],
          consentMarkers: [],
          questionSurfaceHints: [],
          resumeUploadHints: [],
        },
        reliability: {
          selectorFingerprints: [],
          stableControlNames: [],
          failureFingerprints: [],
          verifiedAt: null,
          freshnessNotes: [],
        },
        overrides: {
          forceMethod: null,
          deniedRoutePatterns: [],
          extraStartingRoutes: [],
        },
      },
    });

    expect(buildDiscoveryStartingUrls(target, artifact)).toEqual([
      "https://example.com/jobs/search",
      "https://example.com/careers",
    ]);
  });

  test("starts from the learned routes; no search address is built from the person's goals (ADR 0041)", () => {
    const target = createSearchSurfaceTarget();
    const artifact = createSourceInstructionArtifact({
      id: "instruction_guided_query_first",
      targetId: target.id,
      status: "draft",
      createdAt: "2026-03-20T10:04:00.000Z",
      updatedAt: "2026-03-20T10:05:00.000Z",
      acceptedAt: null,
      basedOnRunId: "debug_run_guided_query_first",
      basedOnAttemptIds: ["debug_attempt_guided_query_first"],
      notes: "Prefer concrete query entry over generic collections.",
      navigationGuidance: [],
      searchGuidance: [
        "URL-based search works with parameters like ?keywords=frontend&location=kosovo.",
      ],
      detailGuidance: [],
      applyGuidance: [],
      warnings: [],
      versionInfo: {
        promptProfileVersion: "v1",
        toolsetVersion: "v1",
        adapterVersion: "v1",
        appSchemaVersion: "v1",
      },
      verification: null,
      intelligence: {
        provider: {
          key: "linkedin",
          label: "LinkedIn Jobs",
          confidence: 0.98,
          apiAvailability: "not_supported",
          publicApiUrlTemplate: null,
          boardToken: null,
          boardSlug: null,
          providerIdentifier: "linkedin_jobs",
        },
        collection: {
          preferredMethod: "listing_route",
          rankedMethods: ["listing_route", "careers_page", "fallback_search"],
          startingRoutes: [
            {
              url: "https://www.linkedin.com/jobs/collections/recommended/",
              label: "Recommended collection",
              kind: "collection",
              confidence: 0.92,
            },
            {
              url: "https://www.linkedin.com/jobs/search/",
              label: "Generic search route",
              kind: "search",
              confidence: 0.9,
            },
          ],
          searchRouteTemplates: [
            {
              url: "https://www.linkedin.com/jobs/search/",
              label: "Generic search template",
              kind: "search",
              confidence: 0.95,
            },
          ],
          detailRoutePatterns: [],
          listingMarkers: [],
        },
        apply: {
          applyPath: "unknown",
          authMarkers: [],
          consentMarkers: [],
          questionSurfaceHints: [],
          resumeUploadHints: [],
        },
        reliability: {
          selectorFingerprints: [],
          stableControlNames: [],
          failureFingerprints: [],
          verifiedAt: null,
          freshnessNotes: [],
        },
        overrides: {
          forceMethod: null,
          deniedRoutePatterns: [],
          extraStartingRoutes: [],
        },
      },
    });

    expect(buildDiscoveryStartingUrls(target, artifact)).toEqual([
      "https://www.linkedin.com/jobs/search/",
      "https://www.linkedin.com/jobs/collections/recommended/",
      "https://www.linkedin.com/jobs/",
    ]);
  });

  test("falls back to only the configured starting url when no learned source guidance exists", () => {
    const target = createSearchSurfaceTarget();

    expect(buildDiscoveryStartingUrls(target, null)).toEqual([
      "https://www.linkedin.com/jobs/",
    ]);
  });

  test("does not reuse search routes that the instruction guidance explicitly disproved", () => {
    const target = {
      id: "kosovajob",
      label: "KosovaJob",
      startingUrl: "https://kosovajob.com/",
      enabled: true,
      adapterKind: "auto",
      customInstructions: null,
      instructionStatus: "draft",
      validatedInstructionId: null,
      draftInstructionId: null,
      lastDebugRunId: null,
      lastVerifiedAt: null,
      staleReason: null,
    } satisfies JobDiscoveryTarget;
    const artifact = createSourceInstructionArtifact({
      id: "instruction_kosovajob_disproved_search_route",
      targetId: target.id,
      status: "draft",
      createdAt: "2026-04-23T03:00:00.000Z",
      updatedAt: "2026-04-23T03:01:00.000Z",
      acceptedAt: null,
      basedOnRunId: "debug_run_kosovajob_disproved_search_route",
      basedOnAttemptIds: ["debug_attempt_kosovajob_disproved_search_route"],
      notes: null,
      navigationGuidance: [],
      searchGuidance: [
        "Filter note: /search route returns 404 - not a working search endpoint",
      ],
      detailGuidance: [],
      applyGuidance: [],
      warnings: [],
      versionInfo: {
        promptProfileVersion: "v1",
        toolsetVersion: "v1",
        adapterVersion: "v1",
        appSchemaVersion: "v1",
      },
      verification: null,
      intelligence: {
        provider: null,
        collection: {
          preferredMethod: "listing_route",
          rankedMethods: ["listing_route", "careers_page", "fallback_search"],
          startingRoutes: [
            {
              url: target.startingUrl,
              label: "Starting URL",
              kind: "anchor",
              confidence: 0.6,
            },
            {
              url: "https://kosovajob.com/search",
              label: "Observed route",
              kind: "search",
              confidence: 0.84,
            },
            {
              url: "https://kosovajob.com/jobs",
              label: "Observed route",
              kind: "listing",
              confidence: 0.84,
            },
          ],
          searchRouteTemplates: [
            {
              url: "https://kosovajob.com/search",
              label: "Observed route",
              kind: "search",
              confidence: 0.84,
            },
          ],
          detailRoutePatterns: [],
          listingMarkers: [],
        },
        apply: {
          applyPath: "unknown",
          authMarkers: [],
          consentMarkers: [],
          questionSurfaceHints: [],
          resumeUploadHints: [],
        },
        reliability: {
          selectorFingerprints: [],
          stableControlNames: [],
          failureFingerprints: [],
          verifiedAt: null,
          freshnessNotes: [],
        },
        overrides: {
          forceMethod: null,
          deniedRoutePatterns: [],
          extraStartingRoutes: [],
        },
      },
    });

    expect(buildDiscoveryStartingUrls(target, artifact)).toEqual([
      "https://kosovajob.com/jobs",
      "https://kosovajob.com/",
    ]);
  });

  test("does not re-add the starting url when it is denied by learned guidance", () => {
    const target = createUnknownCareersTarget();
    const artifact = createSourceInstructionArtifact({
      id: "instruction_unknown_careers_denied_starting_url",
      targetId: target.id,
      status: "draft",
      createdAt: "2026-04-24T00:00:00.000Z",
      updatedAt: "2026-04-24T00:01:00.000Z",
      acceptedAt: null,
      basedOnRunId: "debug_run_unknown_careers_denied_starting_url",
      basedOnAttemptIds: ["debug_attempt_unknown_careers_denied_starting_url"],
      notes: null,
      navigationGuidance: [],
      searchGuidance: [
        "https://example.com/careers returns 404 and should not be reused.",
      ],
      detailGuidance: [],
      applyGuidance: [],
      warnings: [],
      versionInfo: {
        promptProfileVersion: "v1",
        toolsetVersion: "v1",
        adapterVersion: "v1",
        appSchemaVersion: "v1",
      },
      verification: null,
      intelligence: {
        provider: null,
        collection: {
          preferredMethod: "listing_route",
          rankedMethods: ["listing_route", "careers_page", "fallback_search"],
          startingRoutes: [],
          searchRouteTemplates: [
            {
              url: "https://example.com/jobs/search",
              label: "Search route",
              kind: "search",
              confidence: 0.9,
            },
          ],
          detailRoutePatterns: [],
          listingMarkers: [],
        },
        apply: {
          applyPath: "unknown",
          authMarkers: [],
          consentMarkers: [],
          questionSurfaceHints: [],
          resumeUploadHints: [],
        },
        reliability: {
          selectorFingerprints: [],
          stableControlNames: [],
          failureFingerprints: [],
          verifiedAt: null,
          freshnessNotes: [],
        },
        overrides: {
          forceMethod: null,
          deniedRoutePatterns: [],
          extraStartingRoutes: [],
        },
      },
    });

    expect(buildDiscoveryStartingUrls(target, artifact)).toEqual([
      "https://example.com/jobs/search",
    ]);
  });

  test("returns no discovery starting urls when every learned route and the target starting url are denied", () => {
    const target = createUnknownCareersTarget();
    const artifact = createSourceInstructionArtifact({
      id: "instruction_unknown_careers_all_routes_denied",
      targetId: target.id,
      status: "draft",
      createdAt: "2026-04-24T00:00:00.000Z",
      updatedAt: "2026-04-24T00:01:00.000Z",
      acceptedAt: null,
      basedOnRunId: "debug_run_unknown_careers_all_routes_denied",
      basedOnAttemptIds: ["debug_attempt_unknown_careers_all_routes_denied"],
      notes: null,
      navigationGuidance: [],
      searchGuidance: [
        "https://example.com/careers returns 404 and should not be reused.",
        "https://example.com/jobs/search returns 404 and should not be reused.",
      ],
      detailGuidance: [],
      applyGuidance: [],
      warnings: [],
      versionInfo: {
        promptProfileVersion: "v1",
        toolsetVersion: "v1",
        adapterVersion: "v1",
        appSchemaVersion: "v1",
      },
      verification: null,
      intelligence: {
        provider: null,
        collection: {
          preferredMethod: "listing_route",
          rankedMethods: ["listing_route", "careers_page", "fallback_search"],
          startingRoutes: [],
          searchRouteTemplates: [
            {
              url: "https://example.com/jobs/search",
              label: "Search route",
              kind: "search",
              confidence: 0.9,
            },
          ],
          detailRoutePatterns: [],
          listingMarkers: [],
        },
        apply: {
          applyPath: "unknown",
          authMarkers: [],
          consentMarkers: [],
          questionSurfaceHints: [],
          resumeUploadHints: [],
        },
        reliability: {
          selectorFingerprints: [],
          stableControlNames: [],
          failureFingerprints: [],
          verifiedAt: null,
          freshnessNotes: [],
        },
        overrides: {
          forceMethod: null,
          deniedRoutePatterns: [],
          extraStartingRoutes: [],
        },
      },
    });

    expect(buildDiscoveryStartingUrls(target, artifact)).toEqual([]);
  });

  test("keeps discovery starting-url building free of board-specific host gates and query policy", () => {
    const moduleSource = readFileSync(
      new URL("./workspace-source-intelligence.ts", import.meta.url),
      "utf8",
    );

    expect(moduleSource).not.toMatch(/geoId|f_WT/);
    expect(moduleSource).not.toMatch(/new URL\("\/jobs\/search/u);
  });

  test("does not classify kosovajob-style same-host slug detail routes as reusable listing routes", () => {
    expect(
      resolveRouteKindForReuse(
        "https://kosovajob.com/shopaz/category-manager-fashion-sports-outdoor-e-commerce",
      ),
    ).toBe("anchor");
  });
});

test("public feed honors a server Retry-After beyond sixty seconds then reads the feed", async () => {
  vi.useFakeTimers();
  const target = createGreenhouseTarget();
  const intelligence = inferSourceIntelligenceFromTarget({
    target,
    currentArtifact: null,
  });
  const fetchSpy = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(
      new Response("busy", { status: 503, headers: { "retry-after": "120" } }),
    )
    .mockResolvedValueOnce(new Response('{"jobs":[]}', { status: 200 }));
  const pending = collectPublicProviderJobs({
    target,
    artifact: { intelligence },
    source: "target_site",
  });
  await vi.advanceTimersByTimeAsync(119999);
  expect(fetchSpy).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(1);
  expect((await pending).warning).toBeNull();
  expect(fetchSpy).toHaveBeenCalledTimes(2);
});

test("Stop interrupts a public feed server wait", async () => {
  vi.useFakeTimers();
  const stop = new AbortController();
  const target = createGreenhouseTarget();
  const intelligence = inferSourceIntelligenceFromTarget({
    target,
    currentArtifact: null,
  });
  const fetchSpy = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(
      new Response("busy", { status: 429, headers: { "retry-after": "120" } }),
    );
  const pending = expect(
    collectPublicProviderJobs({
      target,
      artifact: { intelligence },
      source: "target_site",
      signal: stop.signal,
    }),
  ).rejects.toMatchObject({ name: "AbortError" });
  await vi.advanceTimersByTimeAsync(1);
  stop.abort();
  await pending;
  expect(fetchSpy).toHaveBeenCalledOnce();
});

describe("buildSourceIntelligenceArtifact route filtering and reliability", () => {
  test("excludes auth/sign-up/login/account URLs containing 'job' from startingRoutes and rejects ?page=N / ?p=N templates", () => {
    const target: JobDiscoveryTarget = {
      id: "landing_jobs",
      label: "Landing.jobs",
      startingUrl: "https://landing.jobs/jobs",
      enabled: true,
      adapterKind: "auto",
      customInstructions: null,
      instructionStatus: "missing",
      validatedInstructionId: null,
      draftInstructionId: null,
      lastDebugRunId: null,
      lastVerifiedAt: null,
      staleReason: null,
    };
    const anchor = new URL(target.startingUrl);

    expect(
      resolveRouteKindForReuse("https://landing.jobs/sign-up/job-seeker"),
    ).toBe("anchor");
    expect(
      shouldKeepRouteForReuse({
        url: "https://landing.jobs/sign-up/job-seeker",
        kind: "listing",
        targetStartingUrl: target.startingUrl,
      }),
    ).toBe(false);
    expect(
      canonicalizeRouteForReuse("https://landing.jobs/jobs?page=N", anchor),
    ).toBeNull();
    expect(
      canonicalizeRouteForReuse("https://landing.jobs/jobs?p=N", anchor),
    ).toBeNull();
    expect(
      canonicalizeRouteForReuse("https://landing.jobs/jobs?page=2", anchor),
    ).toBe("https://landing.jobs/jobs?page=2");

    const structureAttempt = SourceDebugWorkerAttemptSchema.parse({
      id: "attempt_structure",
      runId: "run_1",
      targetId: target.id,
      phase: "site_structure_mapping",
      startedAt: "2026-12-01T10:00:00.000Z",
      completedAt: "2026-12-01T10:01:00.000Z",
      outcome: "succeeded",
      completionMode: "structured_finish",
      strategyLabel: "Site Structure Mapping",
      strategyFingerprint: "site_structure_mapping",
      resultSummary:
        "Apply starts on the employer's site via external redirect after clicking Apply.",
      confirmedFacts: [
        "Visited https://landing.jobs/sign-up/job-seeker and https://landing.jobs/login?next=/jobs.",
        "Pagination uses https://landing.jobs/jobs?page=N and https://landing.jobs/jobs?p=N.",
        "Search surface lives at https://landing.jobs/jobs/search.",
      ],
      phaseEvidence: {
        routeSignals: [
          "https://landing.jobs/sign-up/job-seeker",
          "https://landing.jobs/account/register",
          "https://landing.jobs/jobs?page=N",
          "https://landing.jobs/jobs/search?p=N",
          "https://landing.jobs/jobs/search",
        ],
        warnings: [
          "Informational note: some roles display salary only after sign-in.",
        ],
      },
    });
    const replayAttempt = SourceDebugWorkerAttemptSchema.parse({
      id: "attempt_replay",
      runId: "run_1",
      targetId: target.id,
      phase: "replay_verification",
      startedAt: "2026-12-01T10:02:00.000Z",
      completedAt: "2026-12-01T10:03:00.000Z",
      outcome: "succeeded",
      completionMode: "structured_finish",
      strategyLabel: "Replay Verification",
      strategyFingerprint: "replay_verification",
      resultSummary: "Replayed successfully from scratch.",
      confirmedFacts: ["Reached https://landing.jobs/jobs/search cleanly."],
      phaseEvidence: {
        warnings: ["Benign note: pagination loads 20 cards per page."],
      },
    });

    const intelligence = buildSourceIntelligenceArtifact({
      target,
      attempts: [structureAttempt, replayAttempt],
      currentArtifact: null,
    });

    const startingUrls = intelligence.collection.startingRoutes.map(
      (route) => route.url,
    );
    const searchUrls = intelligence.collection.searchRouteTemplates.map(
      (route) => route.url,
    );

    expect(startingUrls).toEqual([
      "https://landing.jobs/jobs",
      "https://landing.jobs/jobs/search",
    ]);
    expect(searchUrls).toEqual(["https://landing.jobs/jobs/search"]);
    expect(intelligence.reliability.verifiedAt).toBe(
      "2026-12-01T10:03:00.000Z",
    );
    expect(intelligence.reliability.failureFingerprints).toEqual([]);
    expect(intelligence.reliability.freshnessNotes).toContain(
      "Replay verification succeeded.",
    );
    expect(intelligence.apply.applyPath).toBe("external_redirect");
  });

  test("does not misclassify negated redirect prose as external_redirect and prefers on-site wizard facts", () => {
    const target = JobDiscoveryTargetSchema.parse({
      id: "target_onsite_wizard",
      label: "On-site Wizard Board",
      startingUrl: "https://board.example.test/jobs",
      enabled: true,
      adapterKind: "auto",
      customInstructions: null,
      instructionStatus: "draft",
      validatedInstructionId: null,
      draftInstructionId: null,
      lastDebugRunId: null,
      lastVerifiedAt: null,
      staleReason: null,
    });

    const negatedOnlyAttempt = SourceDebugWorkerAttemptSchema.parse({
      id: "attempt_negated_only",
      runId: "run_neg",
      targetId: target.id,
      phase: "apply_path_validation",
      startedAt: "2026-12-01T10:00:00.000Z",
      completedAt: "2026-12-01T10:01:00.000Z",
      outcome: "succeeded",
      completionMode: "structured_finish",
      strategyLabel: "Apply Path Validation",
      strategyFingerprint: "apply_path_validation",
      resultSummary: "Checked apply action on job details.",
      confirmedFacts: [
        "Apply note: Clicking Apply is not an employer redirect and stays within the platform instead of redirecting to the company site.",
      ],
    });

    const negatedOnlyIntelligence = buildSourceIntelligenceArtifact({
      target,
      attempts: [negatedOnlyAttempt],
      currentArtifact: null,
    });
    expect(negatedOnlyIntelligence.apply.applyPath).not.toBe(
      "external_redirect",
    );

    const onSiteWizardAttempt = SourceDebugWorkerAttemptSchema.parse({
      id: "attempt_wizard",
      runId: "run_wizard",
      targetId: target.id,
      phase: "replay_verification",
      startedAt: "2026-12-01T10:02:00.000Z",
      completedAt: "2026-12-01T10:03:00.000Z",
      outcome: "succeeded",
      completionMode: "structured_finish",
      strategyLabel: "Replay Verification",
      strategyFingerprint: "replay_verification",
      resultSummary: "Verified on-site wizard flow.",
      confirmedFacts: [
        "Apply note: Opens an on-site 6-step application wizard at https://board.example.test/jobs/999/application/profile, not an employer redirect.",
      ],
    });

    const wizardIntelligence = buildSourceIntelligenceArtifact({
      target,
      attempts: [onSiteWizardAttempt],
      currentArtifact: null,
    });
    expect(wizardIntelligence.apply.applyPath).toBe("easy_apply");

    const negatedEasyApplyAttempt = SourceDebugWorkerAttemptSchema.parse({
      id: "attempt_no_easy_apply",
      runId: "run_ext",
      targetId: target.id,
      phase: "apply_path_validation",
      startedAt: "2026-12-01T10:04:00.000Z",
      completedAt: "2026-12-01T10:05:00.000Z",
      outcome: "succeeded",
      completionMode: "structured_finish",
      strategyLabel: "Apply Path Validation",
      strategyFingerprint: "apply_path_validation",
      resultSummary: "Checked apply action.",
      confirmedFacts: [
        "Apply note: Does not support easy apply; redirects to the employer site.",
      ],
    });
    const externalIntelligence = buildSourceIntelligenceArtifact({
      target,
      attempts: [negatedEasyApplyAttempt],
      currentArtifact: null,
    });
    expect(externalIntelligence.apply.applyPath).toBe("external_redirect");
  });

  test("rejects truncated/encoded placeholder query URLs and excludes /application and /apply form routes from startingRoutes", () => {
    const target = JobDiscoveryTargetSchema.parse({
      id: "target_template_and_apply_filter",
      label: "Template Filter Board",
      startingUrl: "https://board.example.test/jobs",
      enabled: true,
      adapterKind: "auto",
      customInstructions: null,
      instructionStatus: "draft",
      validatedInstructionId: null,
      draftInstructionId: null,
      lastDebugRunId: null,
      lastVerifiedAt: null,
      staleReason: null,
    });

    const attempt = SourceDebugWorkerAttemptSchema.parse({
      id: "attempt_filter",
      runId: "run_filter",
      targetId: target.id,
      phase: "site_structure_mapping",
      startedAt: "2026-12-01T10:00:00.000Z",
      completedAt: "2026-12-01T10:01:00.000Z",
      outcome: "succeeded",
      completionMode: "structured_finish",
      strategyLabel: "Site Structure Mapping",
      strategyFingerprint: "site_structure_mapping",
      resultSummary: "Mapped search and apply routes.",
      confirmedFacts: [
        "Search API template https://board.example.test/jobs/search.json?query=<term> returns JSON.",
        "Also saw https://board.example.test/jobs/search.json?query=%3Cterm and https://board.example.test/jobs/search?q={query and https://board.example.test/jobs/search?q=%7Bterm and https://board.example.test/jobs/search?q=[term.",
        "Individual apply forms: https://board.example.test/jobs/12345/application/profile, https://board.example.test/jobs/12345/application, https://board.example.test/application/profile, https://board.example.test/application, and https://board.example.test/apply.",
        "Runnable search page is https://board.example.test/jobs/search.",
      ],
      phaseEvidence: {
        routeSignals: [
          "https://board.example.test/jobs/search.json?query=%3Cterm",
          "https://board.example.test/jobs/12345/application/profile",
          "https://board.example.test/application",
          "https://board.example.test/apply",
          "https://board.example.test/jobs/search",
        ],
      },
    });

    const staleArtifact = SourceInstructionArtifactSchema.parse({
      id: "stale_artifact",
      targetId: target.id,
      status: "draft",
      createdAt: "2026-12-01T09:00:00.000Z",
      updatedAt: "2026-12-01T09:00:00.000Z",
      acceptedAt: null,
      basedOnRunId: "run_old",
      basedOnAttemptIds: [],
      notes: null,
      navigationGuidance: [],
      searchGuidance: [],
      detailGuidance: [],
      applyGuidance: [],
      warnings: [],
      intelligence: {
        provider: null,
        collection: {
          preferredMethod: "listing_route",
          rankedMethods: ["listing_route"],
          startingRoutes: [
            {
              url: "https://board.example.test/jobs/999/application/profile",
              label: "Stale polluted route",
              kind: "listing",
              confidence: 0.8,
            },
            {
              url: "https://board.example.test/jobs/search.json?query=%3Cterm",
              label: "Stale template route",
              kind: "search",
              confidence: 0.8,
            },
          ],
          searchRouteTemplates: [],
          detailRoutePatterns: [],
          listingMarkers: [],
        },
        apply: {
          applyPath: "unknown",
          authMarkers: [],
          consentMarkers: [],
          questionSurfaceHints: [],
          resumeUploadHints: [],
        },
        reliability: {
          selectorFingerprints: [],
          stableControlNames: [],
          failureFingerprints: [],
          verifiedAt: null,
          freshnessNotes: [],
        },
        overrides: {
          forceMethod: null,
          deniedRoutePatterns: [],
          extraStartingRoutes: [],
        },
      },
      versionInfo: {
        promptProfileVersion: "v1",
        toolsetVersion: "v1",
        adapterVersion: "v1",
        appSchemaVersion: "v1",
      },
      verification: null,
    });

    const intelligence = buildSourceIntelligenceArtifact({
      target,
      attempts: [attempt],
      currentArtifact: staleArtifact,
    });

    const startingUrls = intelligence.collection.startingRoutes.map(
      (route) => route.url,
    );
    const searchUrls = intelligence.collection.searchRouteTemplates.map(
      (route) => route.url,
    );

    expect(startingUrls).toEqual([
      "https://board.example.test/jobs",
      "https://board.example.test/jobs/search",
    ]);
    expect(searchUrls).toEqual(["https://board.example.test/jobs/search"]);
  });

  test("populates structured detailRoutePatterns, concise controls, distinct selectorFingerprints, markers, hints, and preserves easy_apply alongside authMarkers", () => {
    const target = JobDiscoveryTargetSchema.parse({
      id: "target_structured_intel",
      label: "Structured Intel Board",
      startingUrl: "https://careers.example.test/jobs",
      enabled: true,
      adapterKind: "auto",
      customInstructions: null,
      instructionStatus: "draft",
      validatedInstructionId: null,
      draftInstructionId: null,
      lastDebugRunId: null,
      lastVerifiedAt: null,
      staleReason: null,
    });

    const structureAttempt = SourceDebugWorkerAttemptSchema.parse({
      id: "attempt_struct_intel",
      runId: "run_intel",
      targetId: target.id,
      phase: "site_structure_mapping",
      startedAt: "2026-12-01T10:00:00.000Z",
      completedAt: "2026-12-01T10:01:00.000Z",
      outcome: "succeeded",
      completionMode: "structured_finish",
      strategyLabel: "Site Structure Mapping",
      strategyFingerprint: "site_structure_mapping",
      resultSummary: "Mapped listing cards and detail routes.",
      confirmedFacts: [
        "Navigation note: Job detail pages live at /at/<company-slug>/<job-slug>.",
        "Navigation note: Listing cards render inside the results grid with Load more pagination.",
        "Reliable control: Keyword search input and Remote toggle filter listings.",
        "A CookieYes consent banner appears late and covers bottom controls.",
      ],
      phaseEvidence: {
        routeSignals: [
          "https://careers.example.test/jobs",
          "https://careers.example.test/at/northwind/senior-backend-engineer",
          "https://careers.example.test/jobs/88412",
        ],
        warnings: [
          "A CookieYes consent banner appears late and covers bottom controls.",
        ],
      },
    });

    const applyAttempt = SourceDebugWorkerAttemptSchema.parse({
      id: "attempt_apply_intel",
      runId: "run_intel",
      targetId: target.id,
      phase: "apply_path_validation",
      startedAt: "2026-12-01T10:01:00.000Z",
      completedAt: "2026-12-01T10:02:00.000Z",
      outcome: "succeeded",
      completionMode: "structured_finish",
      strategyLabel: "Apply Path Validation",
      strategyFingerprint: "apply_path_validation",
      resultSummary:
        "On-site application wizard requires creating a job-seeker account at /sign-up/job-seeker before submitting.",
      confirmedFacts: [
        "Apply note: Clicking Apply opens an on-site application wizard, but a job-seeker account (or Google sign-in) is required before anything is submitted (/sign-up/job-seeker).",
        "Apply note: Application steps include CV PDF upload and work authorization screening questions.",
      ],
    });

    const replayAttempt = SourceDebugWorkerAttemptSchema.parse({
      id: "attempt_replay_intel",
      runId: "run_intel",
      targetId: target.id,
      phase: "replay_verification",
      startedAt: "2026-12-01T10:02:00.000Z",
      completedAt: "2026-12-01T10:04:00.000Z",
      outcome: "succeeded",
      completionMode: "structured_finish",
      strategyLabel: "Replay Verification",
      strategyFingerprint: "replay_verification",
      resultSummary: "Verified /at/<company-slug>/<job-slug> detail route and apply wall.",
      confirmedFacts: [
        "Consent banner (CookieYes) appears late on page load.",
        "Apply note: On-site application wizard requires a job-seeker account (or Google sign-in) before anything is submitted via /sign-up/job-seeker.",
      ],
      phaseEvidence: {
        routeSignals: [
          "https://careers.example.test/jobs",
          "https://careers.example.test/at/contoso/staff-engineer",
        ],
        warnings: ["Consent banner (CookieYes) appears late on page load."],
      },
    });

    const intelligence = buildSourceIntelligenceArtifact({
      target,
      attempts: [structureAttempt, applyAttempt, replayAttempt],
      currentArtifact: null,
    });

    expect(
      intelligence.collection.detailRoutePatterns.map((entry) => entry.pattern),
    ).toEqual(["/at/{company-slug}/{job-slug}", "/jobs/{id}"]);
    expect(intelligence.collection.listingMarkers.length).toBeGreaterThan(0);
    expect(intelligence.reliability.stableControlNames).toEqual([
      "Keyword search input",
      "Remote toggle",
    ]);
    expect(intelligence.reliability.selectorFingerprints).not.toEqual(
      intelligence.reliability.stableControlNames,
    );
    expect(intelligence.reliability.selectorFingerprints).toContain(
      "input:Keyword search",
    );
    expect(intelligence.reliability.selectorFingerprints).toContain(
      "toggle:Remote",
    );
    expect(intelligence.reliability.selectorFingerprints).toContain(
      "route:/at/{company-slug}/{job-slug}",
    );
    expect(intelligence.apply.consentMarkers).toEqual([
      "Consent banner (CookieYes) appears late on page load.",
    ]);
    expect(intelligence.apply.questionSurfaceHints.length).toBeGreaterThan(0);
    expect(intelligence.apply.resumeUploadHints.length).toBeGreaterThan(0);
    expect(intelligence.apply.authMarkers.length).toBeGreaterThan(0);
    expect(intelligence.apply.applyPath).toBe("easy_apply");
  });

  test("keeps stableControlNames concise and selectorFingerprints structural rather than copying long guidance paragraphs", () => {
    const target = JobDiscoveryTargetSchema.parse({
      id: "target_concise_controls",
      label: "Concise Controls Board",
      startingUrl: "https://board.example.test/jobs",
      enabled: true,
      adapterKind: "auto",
      customInstructions: null,
      instructionStatus: "draft",
      validatedInstructionId: null,
      draftInstructionId: null,
      lastDebugRunId: null,
      lastVerifiedAt: null,
      staleReason: null,
    });

    const longGuidance =
      'Reliable control: Use the "Location" dropdown (#location-filter) and "Remote only" toggle with [data-testid="remote-switch"]; clicking "Load more" fetches 20 additional cards from /jobs/search.json without reloading the whole page.';
    const attempt = SourceDebugWorkerAttemptSchema.parse({
      id: "attempt_concise",
      runId: "run_concise",
      targetId: target.id,
      phase: "site_structure_mapping",
      startedAt: "2026-12-01T10:00:00.000Z",
      completedAt: "2026-12-01T10:01:00.000Z",
      outcome: "succeeded",
      completionMode: "structured_finish",
      strategyLabel: "Site Structure Mapping",
      strategyFingerprint: "site_structure_mapping",
      resultSummary: "Observed controls and JSON search endpoint.",
      confirmedFacts: [
        longGuidance,
        "Apply note: 5-step on-site Quick Apply wizard requires creating a candidate account (/sign-up/job-seeker).",
      ],
      phaseEvidence: {
        visibleControls: ['button:Show all', 'role="combobox"'],
      },
    });

    const intelligence = buildSourceIntelligenceArtifact({
      target,
      attempts: [attempt],
      currentArtifact: null,
    });

    expect(intelligence.reliability.stableControlNames).toContain("Show all");
    expect(intelligence.reliability.stableControlNames).toContain("Location");
    expect(intelligence.reliability.stableControlNames).toContain("Remote only");
    expect(intelligence.reliability.stableControlNames).toContain("Load more");
    for (const control of intelligence.reliability.stableControlNames) {
      expect(control.length).toBeLessThanOrEqual(80);
    }
    expect(intelligence.reliability.selectorFingerprints).toContain(
      "button:Show all",
    );
    expect(intelligence.reliability.selectorFingerprints).toContain(
      "#location-filter",
    );
    expect(intelligence.reliability.selectorFingerprints).toContain(
      '[data-testid="remote-switch"]',
    );
    expect(intelligence.reliability.selectorFingerprints).toContain(
      'role="combobox"',
    );
    expect(intelligence.reliability.selectorFingerprints).toContain(
      "route:/jobs/search.json",
    );
    expect(intelligence.reliability.selectorFingerprints).not.toContain(
      longGuidance.replace(/^Reliable control:\s*/i, ""),
    );
    expect(intelligence.apply.applyPath).toBe("easy_apply");
    expect(intelligence.apply.authMarkers.length).toBeGreaterThan(0);
  });

  test("prefers observed attempt phase, model-reported route role, and detailRoutePatterns over URL-keyword heuristics", () => {
    const target = JobDiscoveryTargetSchema.parse({
      id: "target_observed_routes",
      label: "Observed Routes Board",
      startingUrl: "https://acme.example.test/",
      enabled: true,
      adapterKind: "auto",
      customInstructions: null,
      instructionStatus: "draft",
      validatedInstructionId: null,
      draftInstructionId: null,
      lastDebugRunId: null,
      lastVerifiedAt: null,
      staleReason: null,
    });

    const mappingAttempt = SourceDebugWorkerAttemptSchema.parse({
      id: "attempt_map_routes",
      runId: "run_routes",
      targetId: target.id,
      phase: "site_structure_mapping",
      startedAt: "2026-12-01T10:00:00.000Z",
      completedAt: "2026-12-01T10:01:00.000Z",
      outcome: "succeeded",
      completionMode: "structured_finish",
      strategyLabel: "Site Structure Mapping",
      strategyFingerprint: "site_structure_mapping",
      resultSummary: "Mapped non-English/custom listing route and detail URLs.",
      confirmedFacts: [
        "Navigation note: Start future discovery from https://acme.example.test/en/open-roles as the listing page.",
        "Filter note: https://acme.example.test/en/open-roles?remote=true filters remote roles.",
      ],
    });

    const detailAttempt = SourceDebugWorkerAttemptSchema.parse({
      id: "attempt_detail_routes",
      runId: "run_routes",
      targetId: target.id,
      phase: "job_detail_validation",
      startedAt: "2026-12-01T10:01:00.000Z",
      completedAt: "2026-12-01T10:02:00.000Z",
      outcome: "succeeded",
      completionMode: "structured_finish",
      strategyLabel: "Job Detail Validation",
      strategyFingerprint: "job_detail_validation",
      resultSummary: "Confirmed full job description on detail page.",
      confirmedFacts: [
        "Detail note: Opening a posting loads https://acme.example.test/careers/senior-backend-42 with full requirements.",
      ],
      phaseEvidence: {
        routeSignals: [
          "https://acme.example.test/careers/senior-backend-42",
        ],
      },
    });

    const intelligence = buildSourceIntelligenceArtifact({
      target,
      attempts: [mappingAttempt, detailAttempt],
      currentArtifact: null,
    });

    expect(
      intelligence.collection.startingRoutes.map((route) => ({
        url: route.url,
        kind: route.kind,
      })),
    ).toEqual([
      { url: "https://acme.example.test/", kind: "anchor" },
      { url: "https://acme.example.test/en/open-roles", kind: "listing" },
      {
        url: "https://acme.example.test/en/open-roles?remote=true",
        kind: "search",
      },
    ]);
    expect(
      intelligence.collection.startingRoutes.some((route) =>
        route.url.includes("senior-backend-42"),
      ),
    ).toBe(false);
    expect(
      intelligence.collection.detailRoutePatterns.map((entry) => entry.pattern),
    ).toContain("/careers/{slug}");
  });

  test("does not treat a same-site sign-up redirect as external_redirect, but preserves confirmed external_redirect even when authMarkers exist", () => {
    const target = JobDiscoveryTargetSchema.parse({
      id: "target_auth_redirect_paths",
      label: "Auth Redirect Board",
      startingUrl: "https://jobs.example.test/jobs",
      enabled: true,
      adapterKind: "auto",
      customInstructions: null,
      instructionStatus: "draft",
      validatedInstructionId: null,
      draftInstructionId: null,
      lastDebugRunId: null,
      lastVerifiedAt: null,
      staleReason: null,
    });

    const signUpWallAttempt = SourceDebugWorkerAttemptSchema.parse({
      id: "attempt_signup_wall",
      runId: "run_wall",
      targetId: target.id,
      phase: "apply_path_validation",
      startedAt: "2026-12-01T10:00:00.000Z",
      completedAt: "2026-12-01T10:01:00.000Z",
      outcome: "succeeded",
      completionMode: "structured_finish",
      strategyLabel: "Apply Path Validation",
      strategyFingerprint: "apply_path_validation",
      resultSummary: "Clicking Apply redirects to /sign-up/job-seeker.",
      confirmedFacts: [
        "Apply note: Clicking Apply redirects to /sign-up/job-seeker because an account is required before submitting.",
      ],
    });

    const signUpWallIntel = buildSourceIntelligenceArtifact({
      target,
      attempts: [signUpWallAttempt],
      currentArtifact: null,
    });
    expect(signUpWallIntel.apply.authMarkers.length).toBeGreaterThan(0);
    expect(signUpWallIntel.apply.applyPath).toBe("unknown");

    const externalWithAuthAttempt = SourceDebugWorkerAttemptSchema.parse({
      id: "attempt_ext_with_auth",
      runId: "run_ext_auth",
      targetId: target.id,
      phase: "apply_path_validation",
      startedAt: "2026-12-01T10:00:00.000Z",
      completedAt: "2026-12-01T10:01:00.000Z",
      outcome: "succeeded",
      completionMode: "structured_finish",
      strategyLabel: "Apply Path Validation",
      strategyFingerprint: "apply_path_validation",
      resultSummary: "Redirects externally to employer ATS.",
      confirmedFacts: [
        "Apply note: Clicking Apply performs an external redirect to the employer site, which requires creating an account.",
      ],
    });

    const externalWithAuthIntel = buildSourceIntelligenceArtifact({
      target,
      attempts: [externalWithAuthAttempt],
      currentArtifact: null,
    });
    expect(externalWithAuthIntel.apply.authMarkers.length).toBeGreaterThan(0);
    expect(externalWithAuthIntel.apply.applyPath).toBe("external_redirect");
  });

  test("trims trailing punctuation from detailRoutePatterns, prunes broad hub/category prefixes, and keeps non-apply notes out of questionSurfaceHints", () => {
    const target = JobDiscoveryTargetSchema.parse({
      id: "target_site_check_hygiene",
      label: "Hygiene Board",
      startingUrl: "https://board.example.test/jobs",
      enabled: true,
      adapterKind: "auto",
      customInstructions: null,
      instructionStatus: "draft",
      validatedInstructionId: null,
      draftInstructionId: null,
      lastDebugRunId: null,
      lastVerifiedAt: null,
      staleReason: null,
    });

    const structureAttempt = SourceDebugWorkerAttemptSchema.parse({
      id: "attempt_hygiene_map",
      runId: "run_hygiene",
      targetId: target.id,
      phase: "site_structure_mapping",
      startedAt: "2026-12-01T10:00:00.000Z",
      completedAt: "2026-12-01T10:01:00.000Z",
      outcome: "succeeded",
      completionMode: "structured_finish",
      strategyLabel: "Site Structure Mapping",
      strategyFingerprint: "site_structure_mapping",
      resultSummary:
        "Mapped category pages at /jobs/<category>, company hubs at /at/<company-slug>, and detail pages at /at/<company-slug>/<job-slug>.",
      confirmedFacts: [
        "Navigation note: Category pages live at /categories/<slug>, filter form fields update listing results, and footer FAQ questions link to /help.",
        "Filter note: Location hub routes use /locations/<slug> and /jobs/<location>.",
        "Detail note: Job detail pages use /offers/:id., /jobs/{slug}, and https://board.example.test/at/<company-slug>/<job-slug>).",
        "Detail note: Job description mentions work authorization and salary expectations in the body.",
      ],
      phaseEvidence: {
        routeSignals: [
          "https://board.example.test/jobs",
          "https://board.example.test/jobs/remote-jobs",
          "https://board.example.test/jobs/software-engineering",
          "https://board.example.test/at/acme-corp",
          "https://board.example.test/categories/frontend-dev",
          "https://board.example.test/at/acme-corp/senior-frontend-engineer",
        ],
      },
    });

    const applyAttempt = SourceDebugWorkerAttemptSchema.parse({
      id: "attempt_hygiene_apply",
      runId: "run_hygiene",
      targetId: target.id,
      phase: "apply_path_validation",
      startedAt: "2026-12-01T10:01:00.000Z",
      completedAt: "2026-12-01T10:02:00.000Z",
      outcome: "succeeded",
      completionMode: "structured_finish",
      strategyLabel: "Apply Path Validation",
      strategyFingerprint: "apply_path_validation",
      resultSummary:
        "On-site application wizard shows screening questions for work authorization and salary expectations.",
      confirmedFacts: [
        "Navigation note: Clicking Back returns to the listing grid with filter form fields.",
        "Apply note: Step 2 of the apply form asks a custom motivation prompt and cover letter field.",
      ],
    });

    const priorArtifact = SourceInstructionArtifactSchema.parse({
      id: "artifact_prior_dirty",
      targetId: target.id,
      status: "draft",
      createdAt: "2026-11-30T10:00:00.000Z",
      updatedAt: "2026-11-30T10:00:00.000Z",
      acceptedAt: null,
      basedOnRunId: "run_prior_dirty",
      basedOnAttemptIds: ["attempt_prior_dirty"],
      notes: "Prior draft with dirty patterns.",
      navigationGuidance: [],
      searchGuidance: [],
      detailGuidance: [],
      applyGuidance: [],
      warnings: [],
      versionInfo: {
        promptProfileVersion: "v1",
        toolsetVersion: "v1",
        adapterVersion: "v1",
        appSchemaVersion: "v1",
      },
      intelligence: {
        provider: null,
        collection: {
          preferredMethod: "careers_page",
          rankedMethods: ["careers_page", "fallback_search"],
          startingRoutes: [],
          searchRouteTemplates: [],
          detailRoutePatterns: [
            {
              pattern: "/vacancies/{id.}.",
              label: "Legacy dirty pattern",
              confidence: 0.8,
            },
            {
              pattern: "/categories/{slug}",
              label: "Legacy hub pattern",
              confidence: 0.7,
            },
          ],
          listingMarkers: [],
        },
        apply: {
          applyPath: "easy_apply",
          authMarkers: [],
          consentMarkers: [],
          questionSurfaceHints: [
            "Filter form fields update listing cards on the results page.",
          ],
          resumeUploadHints: [],
        },
        reliability: {
          selectorFingerprints: [],
          stableControlNames: [],
          failureFingerprints: [],
          verifiedAt: null,
          freshnessNotes: [],
        },
        overrides: {
          forceMethod: null,
          deniedRoutePatterns: [],
          extraStartingRoutes: [],
        },
      },
      verification: null,
    });

    const intelligence = buildSourceIntelligenceArtifact({
      target,
      attempts: [structureAttempt, applyAttempt],
      currentArtifact: priorArtifact,
    });

    const patterns = intelligence.collection.detailRoutePatterns.map(
      (entry) => entry.pattern,
    );
    expect(patterns).toContain("/at/{company-slug}/{job-slug}");
    expect(patterns).toContain("/offers/{id}");
    expect(patterns).toContain("/vacancies/{id}");
    // No trailing punctuation on any detail route pattern.
    for (const pattern of patterns) {
      expect(pattern).not.toMatch(/[.,;:!?)\]"']$/u);
      expect(pattern).not.toContain("{id.}");
    }
    // Broad listing/hub/category route prefixes are excluded when specific detail patterns exist.
    expect(patterns).not.toContain("/at/{company-slug}");
    expect(patterns).not.toContain("/at/{slug}");
    expect(patterns).not.toContain("/jobs/{category}");
    expect(patterns).not.toContain("/jobs/{location}");
    expect(patterns).not.toContain("/jobs/{slug}");
    expect(patterns).not.toContain("/categories/{slug}");
    expect(patterns).not.toContain("/locations/{slug}");

    // questionSurfaceHints only holds application-question/form surface guidance.
    expect(intelligence.apply.questionSurfaceHints).toEqual([
      "Step 2 of the apply form asks a custom motivation prompt and cover letter field.",
      "On-site application wizard shows screening questions for work authorization and salary expectations.",
    ]);
  });
});
