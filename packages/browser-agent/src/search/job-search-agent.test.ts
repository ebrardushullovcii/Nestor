import {
  CandidateProfileSchema,
  BrowserAgentRunCheckpointSchema,
  JobPostingSchema,
  SourceDebugPhaseEvidenceSchema,
  type BrowserAgentRunCheckpoint,
  type JobPosting,
  type RawApplyPage,
} from "@nestor/contracts";
import { describe, expect, test, vi } from "vitest";
import {
  ModelOutputLimitError,
  ModelTurnTimeoutError,
} from "@nestor/agent-runtime";

import type { JobExtractor, LLMClient } from "../agent/contracts";
import { buildApplyFormObservation } from "../apply/page-hands";
import type { ApplyPageHands } from "../apply/types";
import type { AgentConfig } from "../types";
import type { APIRequestContext, APIResponse, Page } from "playwright";
import {
  buildExtractionSelectionContext,
  computeSearchCompactionMaxChars,
  detailReadText,
  runJobSearchAgent,
  summarizeObservedPageDates,
  supersededConsumedSearchPayloads,
} from "./job-search-agent";
import { createSearchResultCache } from "./search-result-cache";
import { createSearchViewDescriber } from "./search-observation";
import {
  createJobSearchPrompts,
  LISTING_INDEX_GUIDANCE,
} from "./job-search-prompts";
import { describeSearchGoal } from "./move-reviewer";
import { workEligibilityForModel } from "./listing-fit-person";
import { buildSharedEligibilityGuidance } from "../shared-eligibility";

test.each([
  {},
  { inventoryOnly: true },
  {
    requestedListing: {
      url: "https://jobs.example.test/job/1",
      title: "Engineer",
      text: "A vacancy",
    },
  },
  {
    promptContext: {
      siteLabel: "Replica",
      taskPacket: {
        phase: "search_filter_probe",
        phaseGoal: "Read fields",
        knownFacts: [],
        avoidStrategyFingerprints: [],
        successCriteria: [],
        stopConditions: [],
      },
    },
  },
])(
  "search and source checks receive keyboard and real-value instructions: %j",
  (overrides) => {
    const system = createJobSearchPrompts(
      config(overrides as Partial<AgentConfig>),
    ).system;
    expect(system).toContain("type_keys");
    expect(system).toContain("press_key");
    expect(system).toContain("Probe fields only with the person's real values");
    expect(system).toContain("original publication label into postedAtText");
    expect(system).toContain("postedAt only for an explicit publication date");
  },
);

test.each(["site_structure_mapping", "replay_verification"] as const)(
  "%s verifies the job detail page without activating application controls",
  (phase) => {
    const { system } = createJobSearchPrompts(
      config({
        promptContext: {
          siteLabel: "Jobs",
          taskPacket: {
            phase,
            phaseGoal: "Check this site",
            knownFacts: [],
            avoidStrategyFingerprints: [],
            successCriteria: [],
            stopConditions: [],
          },
        },
      }),
    );
    expect(system).toContain("open a job detail page");
    expect(system).toContain(
      "never click a control that starts or submits an application, including Apply, Apply Now, Easy Apply, or Submit",
    );
  },
);

test("a wide request and related roles reach browsing, extraction and off-site review", () => {
  const run = config({
    searchPreferences: {
      targetRoles: ["Backend Engineer"],
      jobFamilies: ["Platform Engineer", "API Engineer"],
      locations: ["United States"],
      excludedLocations: ["Canada"],
      employmentTypes: ["Full-time"],
    },
    promptContext: {
      siteLabel: "Jobs",
      searchRequest: {
        intent: "Include related roles",
        breadth: "wide",
        freshness: "any",
        sourceIds: "all",
      },
      searchGuidance: {
        selectivity: "best_matches",
        remoteCountsAsAnyLocation: true,
      },
    },
  });
  const prompt = createJobSearchPrompts(run).system;
  const extraction = JSON.parse(buildExtractionSelectionContext(run, [])) as {
    goals: AgentConfig["searchPreferences"];
    searchGuidance: { selectivity: string };
  };
  expect(prompt).toContain("find a broad pool of plausible jobs");
  expect(prompt).toContain("Platform Engineer, API Engineer");
  expect(prompt).toContain('"excludedLocations":["Canada"]');
  expect(extraction.goals).toEqual(run.searchPreferences);
  expect(extraction.searchGuidance.selectivity).toBe("wide_net");
  expect(describeSearchGoal(run)).toContain("broad pool");
});

function rawPage(overrides: Partial<RawApplyPage> = {}): RawApplyPage {
  return {
    url: "https://jobs.example.test/search?q=engineer",
    title: "Jobs",
    bodyText: "Platform Engineer at Northwind. Data Engineer at Contoso.",
    controls: [],
    actions: [{ index: 0, label: "Next page", visible: true, disabled: false }],
    links: [],
    headings: [],
    clickables: [],
    openedTabs: [],
    loading: false,
    validationErrors: [],
    stepLabel: null,
    ...overrides,
  };
}

function hands(pages: { current: RawApplyPage }): ApplyPageHands {
  return {
    observe: () =>
      Promise.resolve(
        buildApplyFormObservation(pages.current, "2026-09-14T10:00:00.000Z"),
      ),
    navigate: (url) => {
      pages.current = rawPage({ url });
      return Promise.resolve({ ok: true, url });
    },
    clickElement: () => {
      pages.current = rawPage({
        url: "https://jobs.example.test/search?q=engineer&page=2",
      });
      return Promise.resolve({ ok: true, observedValue: "clicked" });
    },
    scroll: () => Promise.resolve({ ok: true, observedValue: "down" }),
    wait: () => Promise.resolve(),
    goBack: () => Promise.resolve({ ok: true, url: pages.current.url ?? "" }),
    readText: () => Promise.resolve(pages.current.bodyText),
    fillText: (_ref, value) =>
      Promise.resolve({ ok: true, observedValue: value }),
    chooseOption: (_ref, option) =>
      Promise.resolve({ ok: true, observedValue: option }),
    setToggle: () => Promise.resolve({ ok: true, observedValue: "checked" }),
    uploadFile: (_ref, file) =>
      Promise.resolve({ ok: true, observedValue: file.name }),
    clickAction: () => Promise.resolve({ ok: true, observedValue: "clicked" }),
    followLink: () =>
      Promise.resolve({ ok: true, url: pages.current.url ?? "" }),
  };
}

function config(overrides: Partial<AgentConfig> = {}): AgentConfig {
  return {
    source: "target_site",
    maxSteps: 60,
    targetJobCount: 10,
    userProfile: CandidateProfileSchema.parse({
      id: "candidate_test",
      firstName: "Robin",
      lastName: "Ashford",
      fullName: "Robin Ashford",
      headline: "Platform engineer",
      summary: "Builds dependable internal tools.",
      currentLocation: "Manchester",
      yearsExperience: 8,
      baseResume: {
        id: "resume_test",
        fileName: "resume.txt",
        uploadedAt: "2026-09-01T09:00:00.000Z",
        textContent: "8 years of platform engineering.",
        textUpdatedAt: "2026-09-01T09:00:00.000Z",
        extractionStatus: "ready",
      },
      experiences: [
        {
          id: "experience_1",
          title: "Platform Engineer",
          companyName: "Northwind",
          startDate: "2020",
          isCurrent: true,
          summary: "Built reliable developer tooling.",
        },
      ],
      education: [
        {
          id: "education_1",
          degree: "BSc",
          fieldOfStudy: "Computer Science",
          schoolName: "Example University",
        },
      ],
    }),
    searchPreferences: {
      targetRoles: ["Platform Engineer"],
      locations: ["Manchester"],
    },
    startingUrls: ["https://jobs.example.test/search?q=engineer"],
    navigationPolicy: {
      allowedHostnames: ["jobs.example.test"],
      allowSubdomains: true,
    },
    promptContext: { siteLabel: "the example board" },
    ...overrides,
  };
}

test.each([false, undefined])(
  "a model finish with coverageComplete=%s retains its report of unread source pages",
  async (coverageComplete) => {
    const reason = "Read page 1 of 53; the other pages remain unread.";
    const result = await runJobSearchAgent({
      hands: hands({ current: rawPage() }),
      config: config({ inventoryOnly: true }),
      llmClient: scripted([
        {
          name: "finish",
          args: {
            reason,
            stuck: false,
            needsPerson: false,
            coverageComplete,
            remainingWork: ["API pages 2–53, beginning with /api/jobs?page=2"],
          },
        },
      ]),
      jobExtractor: extractor,
    });
    expect(result.incomplete).toBe(true);
    expect(result.phaseCompletionReason).toBe(reason);
    expect(result.warning).toContain("API pages 2–53");
    expect(result.accessBlockerReason).toBeUndefined();
  },
);

test("a model finish with coverageComplete=true finishes cleanly even when remainingWork notes out-of-scope listings", async () => {
  const reason =
    "Read all 25 in-scope listings posted in the last 30 days; older postings fall outside the requested window.";
  const onCheckpoint = vi.fn<(checkpoint: BrowserAgentRunCheckpoint) => void>();
  const prompts = createJobSearchPrompts(config({ inventoryOnly: true }));
  expect(prompts.system).toMatch(/remainingWork ONLY for unread in-scope/i);
  expect(prompts.system).toMatch(
    /empty \(\[\]\) whenever coverageComplete is true/i,
  );

  const result = await runJobSearchAgent({
    hands: hands({ current: rawPage() }),
    config: config({ inventoryOnly: true, onCheckpoint }),
    llmClient: scripted([
      {
        name: "finish",
        args: {
          reason,
          stuck: false,
          needsPerson: false,
          coverageComplete: true,
          remainingWork: [
            "Nothing unread inside the requested scope (25/25 read).",
            "Out of scope: 38 postings older than 30 days.",
          ],
        },
      },
    ]),
    jobExtractor: extractor,
  });
  expect(result.incomplete).toBe(false);
  expect(result.phaseCompletionMode).toBe("structured_finish");
  expect(result.phaseCompletionReason).toBe(reason);
  expect(result.warning).toBeUndefined();
  expect(result.accessBlockerReason).toBeUndefined();
  expect(onCheckpoint.mock.calls.at(-1)?.[0]?.remainingWork).toEqual([]);
});

test("structured deferred work keeps button facts and opaque cursors while directly linked cards enter the normal queue once", async () => {
  const onCheckpoint = vi.fn<(checkpoint: BrowserAgentRunCheckpoint) => void>();
  const direct = {
    canonicalUrl: "https://jobs.example.test/jobs/direct",
    title: "Platform Engineer",
    company: "Northwind",
    location: "Remote",
    description: "Platform Engineer at Northwind",
    fullPostingText: false,
  };
  const button = {
    title: "Backend Engineer",
    company: "Contoso",
    location: "Remote",
    sourceJobId: "C-22",
    control: "Show Backend Engineer",
    nextStep: "Reopen the drawer and follow its posting link.",
  };
  const batch = {
    filters: ["Engineering", "Remote"],
    cursor: "P+A/=C%2D:009",
    url: "https://jobs.example.test/api/jobs",
    covered: "Pages 1 to 7",
    nextStep: "Read the next batch with the observed cursor.",
  };
  const first = await runJobSearchAgent({
    hands: hands({ current: rawPage() }),
    config: config({ inventoryOnly: true, onCheckpoint }),
    llmClient: scripted([
      {
        name: "save_jobs_from_data",
        args: { jobs: [direct, direct], deferredWork: [button] },
      },
      {
        name: "finish",
        args: {
          reason: "The drawer failed. No posting link yet.",
          coverageComplete: false,
          deferredWork: [button, batch],
        },
      },
    ]),
    jobExtractor: extractor,
  });
  expect(first.jobs.map((job) => job.canonicalUrl)).toEqual([
    direct.canonicalUrl,
  ]);
  expect(first.incomplete).toBe(true);
  expect(
    onCheckpoint.mock.calls.some(([item]) => item.deferredWork?.length === 1),
  ).toBe(true);
  const priorCoverage = {
    savedAt: "2026-12-10T00:00:00.000Z",
    currentUrl: batch.url,
    visitedUrls: [batch.url],
    collected: 1,
    pagesRead: 7,
    indexPages: [],
    unreadPages: [],
    notes: [first.phaseCompletionReason],
  };
  const checkpoint = BrowserAgentRunCheckpointSchema.parse({
    ...onCheckpoint.mock.calls.at(-1)![0],
    priorCoverage,
    collectedJobs: [],
  });
  expect(checkpoint.deferredWork).toEqual([button, batch]);
  const resume = config({
    inventoryOnly: true,
    onCheckpoint,
    resumeCheckpoint: checkpoint,
    promptContext: {
      siteLabel: "Synthetic",
      searchRequest: {
        depth: "quick",
        intent: "",
        breadth: "wide",
        freshness: "any",
        sourceIds: ["one"],
      },
    },
  });
  const prompts = createJobSearchPrompts(resume);
  expect(prompts.user).toContain(batch.cursor);
  expect(prompts.user).toContain(button.control);
  expect(prompts.user).toContain("The drawer failed");
  expect(prompts.system).toContain("Repeated familiar cards");
  expect(prompts.system).toContain("fullPostingText: false");
  const second = await runJobSearchAgent({
    hands: hands({ current: rawPage() }),
    config: resume,
    llmClient: scripted([
      {
        name: "extract_jobs",
        args: { pageType: "search_results", deferredWork: [batch] },
      },
      {
        name: "finish",
        args: { reason: "Both streams covered.", coverageComplete: true },
      },
    ]),
    jobExtractor: extractor,
  });
  expect(second.incomplete).toBe(false);
  expect(
    onCheckpoint.mock.calls.some(
      ([item]) => item.deferredWork?.[0]?.cursor === batch.cursor,
    ),
  ).toBe(true);
  expect(onCheckpoint.mock.calls.at(-1)![0].deferredWork).toEqual([]);
});

test("a source checkpoint keeps unread page parts until a restarted reader finishes them", async () => {
  const url = "https://jobs.example.test/search?q=engineer";
  const initial = rawPage({
    url,
    bodyText: "Platform Engineer with Northwind",
  });
  const onCheckpoint = vi.fn<(checkpoint: BrowserAgentRunCheckpoint) => void>();
  const read = { name: "extract_jobs", args: { pageType: "search_results" } };
  const finish = { name: "finish", args: { reason: "Finished the search." } };
  const first = await runJobSearchAgent({
    hands: hands({ current: initial }),
    config: config({ inventoryOnly: true, onCheckpoint }),
    llmClient: scripted([read, finish]),
    jobExtractor: {
      extractJobsFromPage: () => Promise.reject(new Error("Connection reset")),
    },
  });
  expect(first.incomplete).toBe(true);
  const checkpoint = onCheckpoint.mock.calls.at(-1)?.[0];
  if (!checkpoint) throw new Error("The unread page was not checkpointed.");
  expect(checkpoint.unreadPages).toEqual([{ url, parts: 1 }]);

  const resume = config({ inventoryOnly: true, resumeCheckpoint: checkpoint });
  expect(createJobSearchPrompts(resume).user).toContain(`${url} (1 unread)`);
  const second = await runJobSearchAgent({
    hands: hands({ current: initial }),
    config: resume,
    llmClient: scripted([read, finish]),
    jobExtractor: {
      extractJobsFromPage: () =>
        Promise.resolve([
          posting("Platform Engineer", "Northwind", "northwind"),
        ]),
    },
  });
  expect(second.incomplete).toBe(false);
  expect(second.jobs).toHaveLength(1);
});

test.each(["quick", "thorough"] as const)(
  "%s gives the navigator filtered starts and older unread work separately on a fresh search",
  async (depth) => {
    const entry = "https://jobs.example.test/";
    const north = entry + "open?work=platform&area=north&order=new";
    const south = entry + "departments/data/south#recent";
    const next = north + "&after=V%2B9";
    const priorCoverage = {
      savedAt: "2026-09-11T00:00:00Z",
      currentUrl: south,
      visitedUrls: [entry, north, south],
      collected: 40,
      pagesRead: 2,
      notes: ["Read both first batches. Continue via the saved links."],
      indexPages: [{ url: entry, links: [north, south] }],
      unreadPages: [{ url: south, parts: 2 }],
    };
    const resumeCheckpoint = BrowserAgentRunCheckpointSchema.parse({
      revision: 0,
      savedAt: priorCoverage.savedAt,
      currentUrl: entry,
      lastStableUrl: entry,
      visitedUrls: [],
      collectedJobs: [],
      collectedEarlier: 0,
      stepCount: 0,
      phaseEvidence: {},
      priorCoverage,
      remainingWork: [next, "South: Load more"],
    });
    const onCheckpoint = vi.fn<NonNullable<AgentConfig["onCheckpoint"]>>();
    const model = scripted([
      { name: "navigate", args: { url: north } },
      { name: "finish", args: { reason: "Partial.", coverageComplete: false } },
    ]);
    const chat = vi.spyOn(model, "chatWithTools");
    await runJobSearchAgent({
      config: config({
        inventoryOnly: true,
        startingUrls: [entry],
        promptContext: {
          siteLabel: "Open roles",
          searchRequest: {
            depth,
            intent:
              "Include data roles in the south as well as platform roles in the north",
            breadth: "wide",
            freshness: "any",
            sourceIds: ["site"],
          },
        },
        resumeCheckpoint,
        onCheckpoint,
      }),
      hands: hands({ current: rawPage({ url: entry }) }),
      llmClient: model,
      jobExtractor: extractor,
    });
    const opening = chat.mock.calls[0][0]
      .map(({ content }) => content)
      .join("\n");
    expect(opening).toContain("Include data roles in the south");
    expect(opening).toContain("fresh search");
    expect(opening).toContain("newest results for each relevant stream");
    expect(opening).toContain("advance outstanding in-scope work");
    expect(opening).toContain([entry, north, south].join("\n"));
    expect(opening.indexOf(south)).toBeLessThan(opening.indexOf(next));
    expect(opening).toContain("South: Load more");
    expect(opening).toContain(JSON.stringify(priorCoverage.unreadPages));
    expect(opening).toContain(JSON.stringify(priorCoverage.indexPages));
    expect(opening).not.toContain("continue right away");
    expect(opening).not.toContain("had collected 40");
    expect(opening).toContain("ranges read in this search");
    expect(onCheckpoint.mock.calls.at(-1)?.[0]).toMatchObject({
      visitedUrls: [entry, north],
      priorCoverage,
      remainingWork: resumeCheckpoint.remainingWork,
    });
  },
);

test("a quit during the first extraction keeps the page pending", async () => {
  const initial = rawPage();
  const deferredWork = [
    { cursor: "01:a+/b", nextStep: "Read the following batch." },
  ];
  const previous = "https://jobs.example.test/earlier";
  const resumeCheckpoint = BrowserAgentRunCheckpointSchema.parse({
    revision: 0,
    savedAt: "2026-09-11T00:00:00Z",
    currentUrl: initial.url,
    lastStableUrl: initial.url,
    visitedUrls: [],
    stepCount: 0,
    collectedJobs: [],
    phaseEvidence: {},
    priorCoverage: {
      savedAt: "2026-09-11T00:00:00Z",
      currentUrl: previous,
      visitedUrls: [previous],
      collected: 17,
      notes: ["Read the earlier feed."],
      indexPages: [],
      unreadPages: [],
    },
    deferredWork: [
      { filters: ["Infrastructure"], cursor: "prior+9", nextStep: "More" },
    ],
  });
  const fresh = config({ inventoryOnly: true, resumeCheckpoint });
  const opening = createJobSearchPrompts(fresh);
  expect(opening.user).toContain("Infrastructure");
  expect(opening.user).toContain("prior+9");
  const controller = new AbortController();
  const onCheckpoint = vi.fn<(checkpoint: BrowserAgentRunCheckpoint) => void>();
  const run = runJobSearchAgent({
    hands: hands({ current: initial }),
    config: { ...fresh, onCheckpoint },
    signal: controller.signal,
    llmClient: scripted([
      {
        name: "extract_jobs",
        args: { pageType: "search_results", deferredWork },
      },
    ]),
    jobExtractor: {
      extractJobsFromPage: () => {
        controller.abort();
        return Promise.reject(controller.signal.reason as Error);
      },
    },
  });
  await run.catch((error: unknown) => {
    if (error !== controller.signal.reason) throw error;
  });
  expect(controller.signal.aborted).toBe(true);
  const interrupted = onCheckpoint.mock.calls.at(-1)![0];
  expect(interrupted.deferredWork).toEqual(deferredWork);
  expect(interrupted.unreadPages).toEqual([{ url: initial.url, parts: 1 }]);
  const resumed = createJobSearchPrompts({
    ...fresh,
    resumeCheckpoint: interrupted,
  });
  expect(resumed.system).toBe(opening.system);
  expect(resumed.user).toContain("Resume this interrupted search");
  expect(resumed.user).toContain(`${initial.url} (1 unread)`);
  expect(resumed.user).toContain(deferredWork[0].cursor);
  expect(resumed.user).toContain(previous);
  expect(resumed.user).not.toContain("prior+9");
  expect(resumed.user).not.toContain("fresh search");
});

test("a supplied index can save its postings from data rather than ask for a vacancy URL", async () => {
  const index = "https://jobs.example.test/categories/engineering";
  const postings = [1, 2].map((id) => ({
    canonicalUrl: `https://jobs.example.test/jobs/${id}`,
    title: `Platform Engineer ${id}`,
    company: `Employer ${id}`,
    location: "Remote",
    description: `Complete own duties and requirements for posting ${id}`,
    fullPostingText: true,
  }));
  const result = await runJobSearchAgent({
    hands: hands({
      current: rawPage({
        url: index,
        bodyText: "Engineering vacancies, two cards",
      }),
    }),
    config: config({
      requestedListing: {
        url: index,
        title: "Engineering vacancies",
        text: "Category index",
      },
    }),
    llmClient: scripted([
      { name: "save_jobs_from_data", args: { jobs: postings } },
      {
        name: "finish",
        args: {
          reason:
            "The supplied address is an index; collected both postings under their own URLs.",
          coverageComplete: true,
          remainingWork: [],
        },
      },
    ]),
    jobExtractor: { extractJobsFromPage: vi.fn(() => Promise.resolve([])) },
  });
  expect(result.jobs.map((job) => job.canonicalUrl)).toEqual(
    postings.map((job) => job.canonicalUrl),
  );
  expect(result.jobs.map((job) => job.description)).toEqual(
    postings.map((job) => job.description),
  );
  expect(result.incomplete).toBe(false);
  expect(result.accessBlockerReason).toBeUndefined();
});

test("a card saved from page data stays unread, so its posting is read before it is judged", async () => {
  const card = {
    canonicalUrl: "https://jobs.example.test/jobs/view/1",
    title: "Senior Full Stack Engineer",
    company: "Synthetic Employer",
    location: "Lisbon, Portugal",
    description:
      "Job card from the search feed: Senior Full Stack Engineer at Synthetic Employer, Lisbon. Full posting text not yet read.",
    fullPostingText: false,
    postedAtText: "Posted One Month Ago",
  };
  const full = {
    ...card,
    canonicalUrl: "https://jobs.example.test/jobs/view/2",
    description: "Complete posting: duties, requirements and benefits.",
    fullPostingText: true,
  };
  const result = await runJobSearchAgent({
    hands: hands({ current: rawPage({ bodyText: "Feed results" }) }),
    config: config(),
    llmClient: scripted([
      { name: "save_jobs_from_data", args: { jobs: [card, full] } },
      { name: "finish", args: { reason: "Saved the feed's cards." } },
    ]),
    jobExtractor: { extractJobsFromPage: vi.fn(() => Promise.resolve([])) },
  });
  const [savedCard, savedFull] = result.jobs;
  expect(savedCard?.postedAtText).toBe(card.postedAtText);
  expect(savedCard?.postedAt).toBeNull();
  expect(savedCard?.listingDetailFetch).toBeNull();
  expect(savedCard?.detailQuality).toBe("card_only");
  expect(savedFull?.listingDetailFetch?.outcome).toBe("enriched");
});

test("saving a full detail and a late age for one URL retains both dated observations", async () => {
  const card = {
    canonicalUrl: "https://jobs.example.test/jobs/123",
    title: "Senior Full Stack Engineer",
    company: "Synthetic Employer",
    location: "Lisbon, Portugal",
    description: "Card for API work",
    fullPostingText: false,
    postedAtText: "Posted 4 days ago",
    postedAt: "2026-12-07T08:00:00.000Z",
  };
  const full = {
    ...card,
    fullPostingText: true,
    description: "Complete vacancy text with requirements and benefits",
    postedAt: null,
    postedAtText: null,
  };
  const result = await runJobSearchAgent({
    hands: hands({ current: rawPage({ bodyText: "Feed results" }) }),
    config: config(),
    now: () => new Date("2026-12-11T08:00:00.000Z"),
    llmClient: scripted([
      { name: "save_jobs_from_data", args: { jobs: [card] } },
      { name: "save_jobs_from_data", args: { jobs: [full] } },
      {
        name: "save_jobs_from_data",
        args: { jobs: [{ ...full, postedAtText: "4d" }] },
      },
      { name: "finish", args: { reason: "Saved the posting." } },
    ]),
    jobExtractor: { extractJobsFromPage: vi.fn(() => Promise.resolve([])) },
  });
  expect(result.jobs).toHaveLength(1);
  expect(result.jobs[0]).toMatchObject({
    description: full.description,
    postedAt: card.postedAt,
    postingDateEvidence: {
      card: { text: card.postedAtText, observedAt: "2026-12-11T08:00:00.000Z" },
      detail: { text: "4d", observedAt: "2026-12-11T08:00:00.000Z" },
    },
  });
});

test("a first page read that fails mid-read hands the page to the model instead of ending the source", async () => {
  const pages = { current: rawPage({ bodyText: "Remote jobs board" }) };
  const liveHands = hands(pages);
  let reads = 0;
  const observe = liveHands.observe;
  liveHands.observe = () =>
    ++reads === 1
      ? Promise.reject(
          new Error("frame.frameElement: Frame has been detached."),
        )
      : observe();
  const page = {
    url: () => pages.current.url!,
    content: () => Promise.resolve("<main><p>Remote jobs board</p></main>"),
  } as unknown as Page;
  const model = scripted([
    { name: "finish", args: { reason: "Read the board myself." } },
  ]);
  const chat = vi.spyOn(model, "chatWithTools");
  const result = await runJobSearchAgent({
    page,
    hands: liveHands,
    config: config({ inventoryOnly: true }),
    llmClient: model,
    jobExtractor: { extractJobsFromPage: vi.fn(() => Promise.resolve([])) },
  });
  expect(chat).toHaveBeenCalled();
  expect(result.phaseCompletionReason).toBe("Read the board myself.");
  expect(JSON.stringify(result)).toContain("Frame has been detached");
});

test("a save from page data that does not say whether it holds the full posting is answered, not guessed", async () => {
  const result = await runJobSearchAgent({
    hands: hands({ current: rawPage({ bodyText: "Feed results" }) }),
    config: config(),
    llmClient: scripted([
      {
        name: "save_jobs_from_data",
        args: {
          jobs: [
            {
              canonicalUrl: "https://jobs.example.test/jobs/view/1",
              title: "Senior Full Stack Engineer",
              company: "Synthetic Employer",
              location: "Lisbon, Portugal",
              description: "Job card.",
            },
          ],
        },
      },
      { name: "finish", args: { reason: "Done." } },
    ]),
    jobExtractor: { extractJobsFromPage: vi.fn(() => Promise.resolve([])) },
  });
  expect(result.jobs).toHaveLength(0);
});

test("the model saves distinct hash-routed postings from a paginated API", async () => {
  const pages = {
    current: rawPage({
      bodyText: "Public API: https://jobs.example.test/api/jobs?page=1",
    }),
  };
  const jobs = [51, 52].map((id) => ({
    canonicalUrl: `https://jobs.example.test/#/jobs/${id}`,
    title: `Platform Engineer ${id}`,
    company: `Employer ${id}`,
    location: "Remote",
    description: `Own complete description ${id}`,
    fullPostingText: true,
  }));
  const dispose = vi.fn(() => Promise.resolve());
  const get = vi.fn((url: string) => {
    const id = Number(new URL(url).searchParams.get("page"));
    return Promise.resolve({
      text: () =>
        Promise.resolve(
          JSON.stringify({
            jobs: [jobs[id - 1]],
            next: id === 1 ? "https://jobs.example.test/api/jobs?page=2" : null,
          }),
        ),
      status: () => 200,
      statusText: () => "OK",
      headers: () => ({ "content-type": "application/json" }),
      ok: () => true,
      dispose,
    });
  });
  const page = {
    url: () => pages.current.url!,
    content: () => Promise.resolve("<main><p>Public jobs API</p></main>"),
    context: () => ({ request: { get } }),
  } as unknown as Page;
  const model = scripted([
    {
      name: "read_page_api",
      args: {
        url: "https://jobs.example.test/api/jobs?page=1",
        reason: "The page links the API",
      },
    },
    { name: "save_jobs_from_data", args: { jobs: [jobs[0]] } },
    {
      name: "read_page_api",
      args: {
        url: "https://jobs.example.test/api/jobs?page=2",
        reason: "The API's next link",
      },
    },
    { name: "save_jobs_from_data", args: { jobs: [jobs[1]] } },
    {
      name: "finish",
      args: {
        reason: "Both API pages read; next is null.",
        coverageComplete: true,
        remainingWork: [],
      },
    },
  ]);
  const apiSummaries: Array<{
    body: string;
    instructions: string;
    postingCollections: unknown;
  }> = [];
  const result = await runJobSearchAgent({
    page,
    hands: hands(pages),
    config: config({ inventoryOnly: true }),
    llmClient: {
      chatWithTools: (messages, tools, options) => {
        const last = messages.at(-1);
        if (
          last?.role === "tool" &&
          ["call_1", "call_3"].includes(last.toolCallId)
        )
          apiSummaries.push(
            JSON.parse(last.content) as (typeof apiSummaries)[number],
          );
        return model.chatWithTools(messages, tools, options);
      },
    },
    jobExtractor: extractor,
  });
  expect(get.mock.calls.map(([url]) => url)).toEqual([
    "https://jobs.example.test/api/jobs?page=1",
    "https://jobs.example.test/api/jobs?page=2",
  ]);
  expect(result.jobs.map((job) => job.description)).toEqual(
    jobs.map((job) => job.description),
  );
  expect(result.jobs.map((job) => job.canonicalUrl)).toEqual(
    jobs.map((job) => job.canonicalUrl),
  );
  expect(dispose).toHaveBeenCalledTimes(2);
  expect(apiSummaries).toHaveLength(2);
  for (const [index, summary] of apiSummaries.entries()) {
    expect(summary.postingCollections).toEqual([
      { pointer: "/jobs", recordCount: 1 },
    ]);
    expect(summary.instructions).toContain("save_jobs_from_data");
    expect(summary.instructions).toContain("finish.reason");
    expect(JSON.parse(summary.body)).toMatchObject({ jobs: [jobs[index]] });
  }
  expect(result.incomplete).toBe(false);
});

describe("page API request lifecycle", () => {
  type Get = (
    url: string,
    options?: Parameters<APIRequestContext["get"]>[1],
  ) => Promise<Pick<APIResponse<unknown>, "text" | "dispose">>;
  const endpoint = "https://jobs.example.test/api/jobs";
  const modelTurns = [
    {
      name: "read_page_api",
      args: { url: endpoint, reason: "Read the observed job feed." },
    },
    { name: "finish", args: { reason: "Inspected the feed response." } },
  ];

  function readApi(get: Get, signal?: AbortSignal) {
    const pages = { current: rawPage() };
    const page = {
      url: () => pages.current.url!,
      context: () => ({ request: { get } }),
    } as unknown as Page;
    const model = scripted(modelTurns);
    const answers: string[] = [];
    const running = runJobSearchAgent({
      page,
      hands: hands(pages),
      config: config(),
      ...(signal ? { signal } : {}),
      llmClient: {
        chatWithTools: (...args) => {
          const last = args[0].at(-1);
          if (last?.role === "tool") answers.push(last.content);
          return model.chatWithTools(...args);
        },
      },
      jobExtractor: extractor,
    });
    return { running, answers };
  }

  test("Stop aborts the in-flight Playwright GET", async () => {
    const controller = new AbortController();
    const cancelled = vi.fn();
    const get = vi.fn<Get>((_url, options) => {
      const signal = options?.signal;
      return new Promise((_resolve, reject) => {
        signal?.addEventListener(
          "abort",
          () => {
            cancelled();
            reject(new DOMException("Aborted", "AbortError"));
          },
          { once: true },
        );
      });
    });
    const { running } = readApi(get, controller.signal);
    await vi.waitFor(() => expect(get).toHaveBeenCalledOnce());
    controller.abort();
    expect((await running).phaseCompletionMode).toBe("interrupted");
    expect(get.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    expect(cancelled).toHaveBeenCalledOnce();
  });

  test("a silent endpoint times out and the next model turn gets the failure", async () => {
    vi.useFakeTimers();
    try {
      const get = vi.fn<Get>(
        (_url, options) =>
          new Promise((_resolve, reject) => {
            if (options?.timeout) {
              setTimeout(() => {
                const error = new Error("Request timed out");
                error.name = "TimeoutError";
                reject(error);
              }, options.timeout);
            }
          }),
      );
      const { running, answers } = readApi(get);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(get.mock.calls[0]?.[1]?.timeout).toBe(30_000);
      await running;
      expect(answers[0]).toContain(
        "did not return a complete response within 30 seconds",
      );
    } finally {
      vi.useRealTimers();
    }
  });

  test.each(["stop", "error"] as const)(
    "disposes a response on body read %s",
    async (failure) => {
      const controller = new AbortController();
      const text = vi.fn(() =>
        failure === "stop"
          ? new Promise<string>(() => undefined)
          : Promise.reject(new Error("Could not read buffered body")),
      );
      const dispose = vi.fn(() =>
        Promise.reject(new Error("Response already gone")),
      );
      const get: Get = () => Promise.resolve({ text, dispose });
      const { running, answers } = readApi(get, controller.signal);
      if (failure === "stop") {
        await vi.waitFor(() => expect(text).toHaveBeenCalledOnce());
        controller.abort();
        expect((await running).phaseCompletionMode).toBe("interrupted");
      } else {
        await running;
        expect(answers[0]).toContain("The page API request failed.");
      }
      await vi.waitFor(() => expect(dispose).toHaveBeenCalledOnce());
    },
  );
});

test.each(["array", "envelope"] as const)(
  "pages the exact large API %s and saves a selected description by reference",
  async (shape) => {
    const url = "https://jobs.example.test/api";
    const jobs = Array.from({ length: 6 }, (_, index) => ({
      title: `Platform Engineer ${index}`,
      canonicalUrl: `https://jobs.example.test/jobs/${index}`,
      description: `Résumé ${index}\n`.repeat(950),
    }));
    const body = JSON.stringify(
      shape === "array"
        ? jobs
        : { "vacancies/~current": jobs, next: "?page=2" },
      null,
      2,
    );
    const page = {
      url: () => url,
      content: () => Promise.resolve("<main>Public API</main>"),
      context: () => ({
        request: {
          get: () =>
            Promise.resolve({
              text: () => Promise.resolve(body),
              ok: () => true,
              status: () => 200,
              statusText: () => "OK",
              headers: () => ({ "content-type": "application/json" }),
              dispose: () => Promise.resolve(),
            }),
        },
      }),
    } as unknown as Page;
    const tail = jobs.at(-1)!;
    let readBack = "";
    let id = "";
    let summary = "";
    let turn = 0;
    const result = await runJobSearchAgent({
      page,
      hands: hands({ current: rawPage() }),
      config: config({ inventoryOnly: true }),
      modelContextWindowTokens: 500_000,
      jobExtractor: extractor,
      llmClient: {
        chatWithTools: (messages) => {
          const last = messages.at(-1);
          let name = "read_page_api";
          let args: Record<string, unknown> = { url, reason: "Linked feed." };
          if (last?.role === "tool" && turn === 1) {
            summary = last.content;
            const info = JSON.parse(summary) as {
              read_context_part: { id: string; offset: number };
            };
            id = info.read_context_part.id;
            name = "read_context_part";
            args = info.read_context_part;
          } else if (last?.role === "tool" && readBack.length < body.length) {
            const part = JSON.parse(last.content) as {
              text: string;
              nextOffset: number | null;
            };
            readBack += part.text;
            if (part.nextOffset !== null) {
              name = "read_context_part";
              args = { id, offset: part.nextOffset };
            } else {
              name = "save_jobs_from_data";
              args = {
                jobs: [
                  {
                    ...tail,
                    company: "Example",
                    location: "Remote",
                    fullPostingText: true,
                    description: {
                      id,
                      pointer:
                        (shape === "array" ? "" : "/vacancies~1~0current") +
                        "/5/description",
                    },
                  },
                ],
              };
            }
          } else if (turn > 0) {
            name = "finish";
            args = {
              reason: "Read the selected posting.",
              coverageComplete: true,
              remainingWork: [],
            };
          }
          return Promise.resolve({
            toolCalls: [
              {
                id: `call_${++turn}`,
                type: "function",
                function: { name, arguments: JSON.stringify(args) },
              },
            ],
          });
        },
      },
    });
    expect(summary.length).toBeLessThan(4000);
    expect(JSON.parse(summary)).toMatchObject({
      url,
      status: 200,
      itemCount: jobs.length,
      postingCollections: [
        {
          pointer: shape === "array" ? "" : "/vacancies~1~0current",
          recordCount: jobs.length,
        },
      ],
      totalChars: body.length,
      totalBytes: Buffer.byteLength(body),
      ...(shape === "envelope"
        ? {
            keys: ["vacancies/~current", "next"],
            metadata: { next: "?page=2" },
          }
        : {}),
    });
    const { instructions } = JSON.parse(summary) as { instructions: string };
    expect(instructions).toContain("using {id, pointer}");
    expect(readBack).toBe(body);
    expect(result.jobs[0]?.description).toBe(tail.description.trim());
  },
);

test("reads a ~103 KB read_page_api JSON response in 1-2 parts instead of 13 while still paging multi-hundred-KB payloads losslessly", async () => {
  const runApiRead = async (jobCount: number, repeatCount: number) => {
    const url = "https://jobs.example.test/api/search.json";
    const jobs = Array.from({ length: jobCount }, (_, index) => ({
      title: `Backend Engineer ${index}`,
      canonicalUrl: `https://jobs.example.test/jobs/${index}`,
      description: `Detailed role requirements ${index}.\n`.repeat(repeatCount),
    }));
    const body = JSON.stringify({ jobs, next: null });
    const page = {
      url: () => url,
      content: () => Promise.resolve("<main>Public API</main>"),
      context: () => ({
        request: {
          get: () =>
            Promise.resolve({
              text: () => Promise.resolve(body),
              ok: () => true,
              status: () => 200,
              statusText: () => "OK",
              headers: () => ({ "content-type": "application/json" }),
              dispose: () => Promise.resolve(),
            }),
        },
      }),
    } as unknown as Page;

    let readBack = "";
    let readPartCalls = 0;
    let id = "";
    let turn = 0;
    await runJobSearchAgent({
      page,
      hands: hands({ current: rawPage() }),
      config: config({ inventoryOnly: true }),
      modelContextWindowTokens: 500_000,
      jobExtractor: extractor,
      llmClient: {
        chatWithTools: (messages) => {
          const last = messages.at(-1);
          let name = "read_page_api";
          let args: Record<string, unknown> = {
            url,
            reason: "Read JSON listings feed.",
          };
          if (last?.role === "tool" && turn === 1) {
            const info = JSON.parse(last.content) as {
              read_context_part: { id: string; offset: number };
            };
            id = info.read_context_part.id;
            name = "read_context_part";
            args = info.read_context_part;
            readPartCalls += 1;
          } else if (last?.role === "tool" && readBack.length < body.length) {
            const part = JSON.parse(last.content) as {
              text: string;
              nextOffset: number | null;
            };
            readBack += part.text;
            if (part.nextOffset !== null) {
              name = "read_context_part";
              args = { id, offset: part.nextOffset };
              readPartCalls += 1;
            } else {
              name = "finish";
              args = {
                reason: "Finished reading API snapshot.",
                coverageComplete: true,
                remainingWork: [],
              };
            }
          } else if (turn > 0) {
            name = "finish";
            args = {
              reason: "Done.",
              coverageComplete: true,
              remainingWork: [],
            };
          }
          return Promise.resolve({
            toolCalls: [
              {
                id: `call_${++turn}`,
                type: "function",
                function: { name, arguments: JSON.stringify(args) },
              },
            ],
          });
        },
      },
    });
    return { body, readBack, readPartCalls };
  };

  // ~105 KB payload (matching real-site ~103 KB search.json feeds)
  const medium = await runApiRead(20, 165);
  expect(Buffer.byteLength(medium.body)).toBeGreaterThan(100_000);
  expect(Buffer.byteLength(medium.body)).toBeLessThan(120_000);
  expect(medium.readBack).toBe(medium.body);
  expect(medium.readPartCalls).toBeLessThanOrEqual(2);

  // ~260 KB payload still pages cleanly across multiple parts without truncation
  const large = await runApiRead(40, 200);
  expect(Buffer.byteLength(large.body)).toBeGreaterThan(240_000);
  expect(large.readBack).toBe(large.body);
  expect(large.readPartCalls).toBeGreaterThanOrEqual(3);
});

function scripted(
  turns: Array<{ name: string; args?: Record<string, unknown> }>,
): LLMClient {
  let calls = 0;
  return {
    chatWithTools: () => {
      const turn = turns[Math.min(calls, turns.length - 1)];
      calls += 1;
      return Promise.resolve({
        toolCalls: [
          {
            id: `call_${calls}`,
            type: "function" as const,
            function: {
              name: turn.name,
              arguments: JSON.stringify(turn.args ?? {}),
            },
          },
        ],
      });
    },
  };
}

test("unmatched pages can progress past the no-saves window", async () => {
  const pages = { current: rawPage() };
  const liveHands = hands(pages);
  liveHands.navigate = (url) => {
    pages.current = rawPage({
      url,
      bodyText: `A different page of unrelated vacancies: ${url}`,
    });
    return Promise.resolve({ ok: true, url });
  };
  const turns = Array.from({ length: 10 }, (_, index) => [
    {
      name: "navigate",
      args: { url: `https://jobs.example.test/search?page=${index}` },
    },
    { name: "extract_jobs", args: { pageType: "search_results" } },
  ]).flat();
  const result = await runJobSearchAgent({
    hands: liveHands,
    config: config({ runControl: { noProgressStepLimit: 3 } }),
    llmClient: scripted([
      ...turns,
      { name: "finish", args: { reason: "Results exhausted." } },
    ]),
    jobExtractor: { extractJobsFromPage: () => Promise.resolve([]) },
  });
  expect(result.steps).toBe(21);
  expect(result.incomplete).toBe(false);
});

test("lists links after the view's limit and advances via the selected page control", async () => {
  const pages = {
    current: rawPage({
      links: Array.from({ length: 205 }, (_, index) => ({
        index,
        label: `Page link ${index}`,
        href: `https://jobs.example.test/link/${index}`,
        visible: true,
        target: "",
        topOffset: index,
      })),
    }),
  };
  const liveHands = hands(pages);
  const click = vi.spyOn(liveHands, "clickElement");
  let answer = "";
  const model = scripted([
    { name: "list_links", args: { offset: 200 } },
    { name: "next_page", args: { ref: "a0" } },
    { name: "finish", args: { reason: "Last page." } },
  ]);
  const result = await runJobSearchAgent({
    hands: liveHands,
    config: config(),
    jobExtractor: extractor,
    llmClient: {
      chatWithTools: (messages, tools, options) => {
        const last = messages.at(-1);
        if (last?.role === "tool" && last.content.includes('"nextOffset"'))
          answer = last.content;
        return model.chatWithTools(messages, tools, options);
      },
    },
  });
  expect(JSON.parse(answer)).toMatchObject({
    total: 205,
    nextOffset: null,
    links: [
      { ref: "l200" },
      { ref: "l201" },
      { ref: "l202" },
      { ref: "l203" },
      { ref: "l204" },
    ],
  });
  expect(click).toHaveBeenCalledWith("a0");
  expect(result.incomplete).toBe(false);
});

test("a replaced Next control gives the model a fresh full page and waits for its new decision", async () => {
  const pages = { current: rawPage() };
  const liveHands = hands(pages);
  const click = vi
    .spyOn(liveHands, "clickElement")
    .mockImplementationOnce(() => {
      pages.current = rawPage({
        bodyText: "The pager drew a replacement control",
        actions: [
          {
            index: 0,
            ref: "a-new",
            label: "Next",
            visible: true,
            disabled: false,
          },
        ],
      });
      return Promise.resolve({
        ok: false,
        error: "Stale control; observe again.",
      });
    });
  const model = scripted([
    { name: "next_page", args: { ref: "a-old" } },
    { name: "next_page", args: { ref: "a-new" } },
    { name: "finish", args: { reason: "Last page." } },
  ]);
  const chatWithTools = vi.fn(model.chatWithTools);
  await runJobSearchAgent({
    hands: liveHands,
    config: config(),
    jobExtractor: extractor,
    llmClient: { chatWithTools },
  });
  const stale = chatWithTools.mock.calls[1]?.[0]
    .filter((message) => message.role === "tool")
    .at(-1)?.content;
  expect(stale).toContain("Stale control; observe again.");
  expect(stale).toContain("a-new");
  expect(stale).not.toContain("Page delta");
  expect(click.mock.calls).toEqual([["a-old"], ["a-new"]]);
});

test("keeps a partial vacancy read without marking its missing description as read", async () => {
  const partial = {
    ...posting("Platform Engineer", "Northwind", "j1"),
    description: "",
    needsRenderedPage: true,
  };
  const result = await runJobSearchAgent({
    hands: hands({ current: rawPage({ url: partial.canonicalUrl }) }),
    config: config(),
    llmClient: scripted([
      { name: "extract_jobs", args: { pageType: "job_detail" } },
      { name: "finish", args: { reason: "The page had a partial vacancy." } },
    ]),
    jobExtractor: { extractJobsFromPage: () => Promise.resolve([partial]) },
  });
  expect(result.jobs).toHaveLength(1);
  expect(result.jobs[0]).toMatchObject({
    title: partial.title,
    description: "",
    detailQuality: "card_only",
    listingDetailFetch: null,
  });
});

test.each(["job_detail", "explicit"])(
  "a later model decision can correct a duplicate's earlier rejection (%s)",
  async (kind) => {
    let reads = 0;
    const result = await runJobSearchAgent({
      hands: hands({ current: rawPage() }),
      config: config(),
      llmClient: scripted([
        { name: "extract_jobs", args: { pageType: "search_results" } },
        {
          name: "navigate",
          args: { url: "https://jobs.example.test/jobs/j1" },
        },
        {
          name: "extract_jobs",
          args:
            kind === "job_detail"
              ? { pageType: "job_detail" }
              : {
                  pageType: "search_results",
                  rejected: [
                    {
                      url: "https://jobs.example.test/jobs/j1",
                      category: "place",
                      reason:
                        "The model now confirms a different work location.",
                    },
                  ],
                },
        },
        {
          name: "finish",
          args: { reason: "Corrected the decision after reading more." },
        },
      ]),
      jobExtractor: {
        extractJobsFromPage: () => {
          reads += 1;
          return Promise.resolve([
            {
              ...posting("Platform Engineer", "Northwind", "j1"),
              searchRejection:
                reads === 1
                  ? {
                      category: "closed" as const,
                      reason: "Provisional card reading.",
                    }
                  : null,
            },
          ]);
        },
      },
    });
    expect(result.jobs).toHaveLength(1);
    expect(result.jobs[0]?.searchRejection).toEqual(
      kind === "job_detail"
        ? null
        : {
            category: "place",
            reason: "The model now confirms a different work location.",
          },
    );
  },
);

function posting(title: string, company: string, id: string) {
  return {
    sourceJobId: id,
    canonicalUrl: `https://jobs.example.test/jobs/${id}`,
    title,
    company,
    location: "Manchester",
    workMode: ["hybrid" as const],
    applyPath: "unknown" as const,
    postedAt: "2026-09-10T09:00:00.000Z",
    salaryText: null,
    summary: `${title} at ${company}.`,
    description: `${title} at ${company}. Build things.`,
    easyApplyEligible: false,
    keySkills: ["TypeScript"],
  };
}

const extractor: JobExtractor = {
  extractJobsFromPage: vi.fn(() =>
    Promise.resolve([
      posting("Platform Engineer", "Northwind", "j1"),
      posting("Data Engineer", "Contoso", "j2"),
    ]),
  ),
};

test("the browser inventory is told the search depth, and Thorough means the whole board", () => {
  const prompt = (depth?: "quick" | "thorough") =>
    createJobSearchPrompts(
      config({
        inventoryOnly: true,
        promptContext: {
          siteLabel: "Replica",
          searchRequest: {
            intent: "",
            breadth: "wide",
            freshness: "any",
            sourceIds: ["replica"],
            ...(depth ? { depth } : {}),
          },
        },
      }),
    ).system;
  const thorough = prompt("thorough");
  expect(thorough).toContain("Search depth: Thorough.");
  expect(thorough).toContain("until the list ends");
  expect(thorough).toContain("When signing in shows more listings");
  expect(thorough).not.toContain("rather than walking every location portal");
  for (const system of [thorough, prompt("quick"), prompt()]) {
    expect(system).toContain("so a resumed search can continue");
    expect(system).toContain(
      "relevance order does not establish a date boundary",
    );
    expect(system).toContain("keep following reachable pages now");
    expect(system).not.toContain("does not mean the source was exhausted");
  }
  expect(prompt("quick")).toContain("Search depth: Quick.");
  expect(prompt()).toContain("Search depth: Quick.");
});

test.each([true, false])(
  "extraction preserves scoped dated answers and remote location preference (inventoryOnly %s)",
  (inventoryOnly) => {
    const savedAnswers = [
      {
        question: "Need sponsorship?",
        country: "US",
        answer: "No",
        savedAt: 1234,
      },
    ];
    const run = config({
      inventoryOnly,
      savedAnswers,
      searchPreferences: {
        targetRoles: ["Analyst"],
        locations: ["Portugal"],
        remoteCountsAsAnyLocation: false,
      },
      promptContext: { siteLabel: "Board" },
    });
    const extraction = JSON.parse(buildExtractionSelectionContext(run, [])) as {
      remoteRule: string;
    };
    expect(extraction).toMatchObject({
      person: { savedAnswers },
      sharedEligibilityRules: buildSharedEligibilityGuidance(),
    });
    expect(extraction.remoteRule).toContain("unless it fits the saved places");
    expect(createJobSearchPrompts(run).system).toContain(
      "unless it fits the saved places",
    );
  },
);

test("browser inventory fallback screens explicit eligibility without requiring premature detail reads", async () => {
  const card = posting("Senior Data Analyst", "Northwind", "inventory");
  const ineligible = {
    ...posting("Senior Data Analyst", "Example", "us-only"),
    location: "US only",
    searchRejection: {
      category: "place" as const,
      reason: "The employer requires residency in the US.",
    },
  };
  const onCheckpoint = vi.fn();
  const inventory = config({ inventoryOnly: true, onCheckpoint });
  const selection = buildExtractionSelectionContext(inventory, []);
  expect(selection).toContain("workEligibility");
  expect(selection).toContain("preferredRelocationRegions");
  expect(selection).toContain("US-only or Canada-only");
  expect(selection).not.toContain("seniorityLevels");
  expect(createJobSearchPrompts(inventory).system).toContain(
    "Keep genuinely unclear cases",
  );
  const result = await runJobSearchAgent({
    hands: hands({ current: rawPage() }),
    config: inventory,
    llmClient: scripted([
      { name: "extract_jobs", args: { pageType: "search_results" } },
      { name: "finish", args: { reason: "Inventory collected." } },
    ]),
    jobExtractor: {
      extractJobsFromPage: () => Promise.resolve([card, ineligible]),
    },
  });
  expect(result.jobs.map((job) => job.sourceJobId)).toEqual([
    "inventory",
    "us-only",
  ]);
  expect(onCheckpoint).toHaveBeenCalled();
  const checkpointCalls = onCheckpoint.mock.calls as Array<
    [{ collectedJobs: JobPosting[] }]
  >;
  expect(
    checkpointCalls
      .at(-1)?.[0]
      .collectedJobs.find((job) => job.sourceJobId === "us-only")
      ?.searchRejection,
  ).toEqual(ineligible.searchRejection);
});

test.each(["same", "text", "link", "unlinked"])(
  "results section reuse across filter routes checks all page evidence (%s)",
  async (change) => {
    const link = {
      index: 0,
      label: "Platform Engineer",
      href: "https://jobs.example.test/jobs/j1",
      visible: true,
      target: "",
      topOffset: 0,
    };
    const pages = { current: rawPage({ actions: [], links: [link] }) };
    const pageHands = hands(pages);
    pageHands.navigate = (url) => {
      pages.current = rawPage({
        url,
        actions: [],
        bodyText:
          change === "text"
            ? "Platform Engineer at Northwind. New restrictions."
            : pages.current.bodyText,
        links: [
          {
            ...link,
            href:
              change === "link"
                ? "https://jobs.example.test/jobs/j2"
                : link.href,
          },
        ],
      });
      return Promise.resolve({ ok: true, url });
    };
    const read = vi.fn(() =>
      Promise.resolve([
        posting(
          "Platform Engineer",
          "Northwind",
          change === "unlinked" ? "other" : "j1",
        ),
      ]),
    );
    const result = await runJobSearchAgent({
      config: config(),
      hands: pageHands,
      jobExtractor: { extractJobsFromPage: read },
      llmClient: scripted([
        { name: "extract_jobs", args: { pageType: "search_results" } },
        {
          name: "navigate",
          args: { url: "https://jobs.example.test/search?filter=new" },
        },
        { name: "extract_jobs", args: { pageType: "search_results" } },
        { name: "finish", args: { reason: "Read both result pages." } },
      ]),
    });
    expect(read).toHaveBeenCalledTimes(change === "same" ? 1 : 2);
    expect(result.pagesCovered).toBe(2);
    expect(result.jobs).toHaveLength(1);
  },
);

test("the model can continue an unreadable inventory in Companion without inventing a person step", async () => {
  const requestContinuation = vi.fn();
  const result = await runJobSearchAgent({
    config: config({ companion: { state: "available", requestContinuation } }),
    hands: hands({ current: rawPage({ bodyText: "Results failed to load." }) }),
    jobExtractor: extractor,
    llmClient: scripted([
      {
        name: "finish",
        args: {
          reason: "The listing panel failed to render.",
          coverageComplete: false,
          continueInCompanion: true,
        },
      },
    ]),
  });
  expect(requestContinuation).toHaveBeenCalledOnce();
  expect(result.incomplete).toBe(true);
  expect(result.accessBlockerReason).toBeUndefined();
});

describe("job search agent", () => {
  test.each(["security_check", "manual_step"])(
    "reports repeated bot checks and preserves jobs when the model finishes with %s",
    async (blockedBy) => {
      const pages = { current: rawPage() };
      const pageHands = hands(pages);
      const navigate = vi.fn((url: string) => {
        pages.current = rawPage({
          url,
          title: "Just a moment...",
          bodyText: "Verifying your browser. Ray id changes on each request.",
          actions: [],
        });
        return Promise.resolve({ ok: true as const, url });
      });
      pageHands.navigate = navigate;
      const onCheckpoint = vi.fn();
      const modelReason =
        "The detail pages still ask for a bot check. Open jobs.example.test in the app's browser, get past the check, and search again. The jobs saved so far are kept.";
      const seen: string[] = [];
      const model = scripted([
        { name: "extract_jobs" },
        {
          name: "navigate",
          args: { url: "https://jobs.example.test/jobs/j1" },
        },
        {
          name: "navigate",
          args: { url: "https://jobs.example.test/jobs/j2" },
        },
        {
          name: "navigate",
          args: { url: "https://jobs.example.test/jobs/j3" },
        },
        {
          name: "finish",
          args: {
            blockedBy,
            needsPerson: true,
            reason: modelReason,
          },
        },
      ]);
      const result = await runJobSearchAgent({
        hands: pageHands,
        config: config({ onCheckpoint }),
        llmClient: {
          chatWithTools: (messages, tools, options) => {
            seen.push(messages.map((message) => message.content).join("\n"));
            return model.chatWithTools(messages, tools, options);
          },
        },
        jobExtractor: extractor,
      });
      const fact =
        "This page is a bot check, seen twice in a row on jobs.example.test. Use the available browser tools and saved permissions to attempt it. If a real attempt still fails, report what you tried and hand off on this open page. Jobs saved so far are kept.";
      expect(seen[2]).not.toContain(fact);
      expect(seen[3]).toContain(fact);
      expect(seen).toHaveLength(5);
      expect(navigate).toHaveBeenCalledTimes(3);
      expect(result.jobs.map((job) => job.sourceJobId)).toEqual(["j1", "j2"]);
      expect(onCheckpoint).toHaveBeenCalledWith(
        expect.objectContaining({
          collectedJobs: result.jobs,
        }),
      );
      expect(result).toMatchObject({
        incomplete: true,
        accessBlockerReason: "site_protection",
        parkedPageUrl: "https://jobs.example.test/jobs/j3",
        error: modelReason,
        phaseCompletionReason: modelReason,
      });
    },
  );

  test("marks every search turn as search work so the provider picks its effort", async () => {
    const model = scripted([
      { name: "extract_jobs" },
      { name: "finish", args: { reason: "Read the jobs." } },
    ]);
    const tasks: Array<string | undefined> = [];
    await runJobSearchAgent({
      hands: hands({ current: rawPage() }),
      config: config(),
      llmClient: {
        chatWithTools: (messages, tools, options) => {
          tasks.push(options?.reasoningTask);
          return model.chatWithTools(messages, tools, options);
        },
      },
      jobExtractor: extractor,
    });
    expect(tasks.length).toBeGreaterThanOrEqual(2);
    expect(new Set(tasks)).toEqual(new Set(["search"]));
  });

  test("allows a transient challenge to clear after waiting", async () => {
    const pages = {
      current: rawPage({
        title: "Just a moment...",
        bodyText: "Checking your browser",
      }),
    };
    const pageHands = hands(pages);
    pageHands.wait = () => {
      pages.current = rawPage();
      return Promise.resolve();
    };
    const result = await runJobSearchAgent({
      hands: pageHands,
      config: config(),
      llmClient: scripted([
        { name: "wait" },
        { name: "extract_jobs" },
        { name: "finish", args: { reason: "Read the jobs." } },
      ]),
      jobExtractor: extractor,
    });
    expect(result.jobs).toHaveLength(2);
    expect(result.incomplete).toBe(false);
    expect(result.accessBlockerReason).toBeUndefined();
  });

  test("turns precision and scale modes into distinct search instructions", () => {
    const precision = createJobSearchPrompts(
      config({
        promptContext: {
          siteLabel: "the example board",
          searchMode: "precision",
        },
      }),
    );
    const scale = createJobSearchPrompts(
      config({
        promptContext: { siteLabel: "the example board", searchMode: "scale" },
      }),
    );

    expect(precision.system).toContain("save only strong fits");
    expect(precision.system).toContain("over filling the list");
    expect(scale.system).toContain("find a broad pool of plausible jobs");
    expect(scale.system).toContain("borderline possibilities");
  });

  test("lets the saved AI search behavior decide how picky the run is and how remote counts", () => {
    const balanced = createJobSearchPrompts(
      config({
        promptContext: {
          siteLabel: "the example board",
          searchMode: "precision",
          searchGuidance: {
            selectivity: "balanced",
            remoteCountsAsAnyLocation: true,
          },
        },
      }),
    );
    const strict = createJobSearchPrompts(
      config({
        promptContext: {
          siteLabel: "the example board",
          // The saved choice wins over the run mode the caller passed.
          searchMode: "scale",
          searchGuidance: {
            selectivity: "best_matches",
            remoteCountsAsAnyLocation: false,
          },
        },
      }),
    );

    expect(balanced.system).toContain(
      "adjacent roles the person could plausibly do well",
    );
    expect(balanced.system).toContain("counts as matching their locations");
    expect(strict.system).toContain("save only strong fits");
    expect(strict.system).not.toContain("find a broad pool of plausible jobs");
    expect(strict.system).toContain(
      "do not count a remote posting as a location match",
    );
  });

  test("uses the person's exact goal, freshness choice, and profile outline", () => {
    const prompts = createJobSearchPrompts(
      config({
        promptContext: {
          siteLabel: "the example board",
          searchMode: "precision",
          searchRequest: {
            intent: "around engineering",
            breadth: "best_only",
            freshness: "recent",
            sourceIds: "all",
          },
        },
      }),
    );

    expect(prompts.system).toContain(
      'The person asked for: "around engineering"',
    );
    expect(prompts.system).toContain(
      "Freshness: prefer postings marked as recent",
    );
    expect(prompts.system).toContain("Builds dependable internal tools");
    expect(prompts.system).toContain(
      "Platform Engineer · at Northwind · 2020 to present",
    );
    expect(prompts.system).toContain(
      "BSc · Computer Science · Example University",
    );
    // Fit is judged afterwards from the full profile; every search turn
    // would otherwise resend the resume and each role's write-up.
    expect(prompts.system).not.toContain("8 years of platform engineering");
    expect(prompts.system).not.toContain("Built reliable developer tooling");
  });

  test("saves what it reads, tells the model what was already saved, and finishes in its own words", async () => {
    const pages = { current: rawPage() };
    const conversation: string[] = [];
    const llm = scripted([
      { name: "extract_jobs", args: { pageType: "search_results" } },
      { name: "click", args: { ref: "a0" } },
      { name: "extract_jobs", args: { pageType: "search_results" } },
      {
        name: "finish",
        args: {
          reason: "The board has two postings that fit and no more pages",
        },
      },
    ]);
    const spyingLlm: LLMClient = {
      chatWithTools: (messages, tools, options) => {
        conversation.length = 0;
        for (const message of messages)
          conversation.push(`${message.role}: ${message.content}`);
        return llm.chatWithTools(messages, tools, options);
      },
    };

    const result = await runJobSearchAgent({
      hands: hands(pages),
      config: config(),
      llmClient: spyingLlm,
      jobExtractor: extractor,
    });

    expect(result.jobs.map((job) => job.title)).toEqual([
      "Platform Engineer",
      "Data Engineer",
    ]);
    expect(result.jobs[0]?.discoveryMethod).toBe("browser_agent");
    expect(result.incomplete).toBe(false);
    expect(result.error).toBeUndefined();
    expect(conversation.join("\n")).toContain("Saved 2 new postings");
    expect(conversation.join("\n")).toContain(
      "2 on this page were already saved",
    );
  });

  test("an uncapped default search does not tell the model to stop at a numeric hint", () => {
    const prompts = createJobSearchPrompts(config({ retainAllFound: true }));
    expect(prompts.system).toContain("save all suitable results you find");
    expect(prompts.system).toContain("honor any limit in the person's request");
    expect(prompts.system).not.toContain("Find up to 10");
  });

  test("a conflicting goal does not promise to override Best matches only filters", () => {
    const request = {
      intent: "Find customer support roles instead",
      freshness: "any" as const,
      sourceIds: "all" as const,
    };
    const strict = createJobSearchPrompts(
      config({
        promptContext: {
          siteLabel: "Example",
          searchMode: "precision",
          searchRequest: request,
        },
      }),
    );
    expect(strict.system).toContain("cannot override them");
    expect(strict.system).toContain(
      "Explain the conflict in your finish reason",
    );
    expect(strict.system).toContain(
      "save no jobs: do not fall back to the saved role",
    );
    expect(strict.system).not.toContain("may narrow or redirect");
    const broad = createJobSearchPrompts(
      config({
        promptContext: {
          siteLabel: "Example",
          searchMode: "scale",
          searchRequest: request,
        },
      }),
    );
    expect(broad.system).toContain("may narrow or redirect");
  });

  test("the model sees the feed, goal and recency choice and selects original records", async () => {
    const catalog = ["Platform Engineer", "Data Engineer"].map((title, id) =>
      JobPostingSchema.parse({
        ...posting(title, "Example", String(id)),
        source: "target_site",
        discoveryMethod: "public_api",
        discoveredAt: "2026-09-20T10:00:00Z",
      }),
    );
    const model = scripted([
      { name: "list_catalog_jobs", args: { sort: "recent" } },
      { name: "save_catalog_jobs", args: { ids: [1] } },
      {
        name: "finish",
        args: { reason: "The data role fits the requested focus." },
      },
    ]);
    const seen: string[] = [];
    const result = await runJobSearchAgent({
      hands: hands({ current: rawPage() }),
      config: config({
        sourceCatalog: catalog,
        promptContext: {
          siteLabel: "Example",
          searchRequest: {
            intent: "Find data roles",
            freshness: "recent",
            sourceIds: "all",
          },
        },
      }),
      llmClient: {
        chatWithTools: (messages, tools, options) => {
          seen.push(messages.map((message) => message.content).join("\n"));
          return model.chatWithTools(messages, tools, options);
        },
      },
      jobExtractor: extractor,
    });
    expect(seen[0]).toContain("Find data roles");
    expect(seen[0]).toContain("Freshness: prefer postings marked as recent");
    expect(seen[0]).toContain("public feed supplied 2 new postings");
    expect(result.jobs).toEqual([catalog[1]]);
    expect(result.phaseCompletionReason).toBe(
      "The data role fits the requested focus.",
    );
  });

  test.each(["extract_jobs"])(
    "%s cannot attribute another same-host board's postings to a complete source feed",
    async (tool) => {
      const ownUrl = "https://jobs.example.test/maple/shared-id";
      const otherUrl = "https://jobs.example.test/willow/shared-id";
      const catalogJob = JobPostingSchema.parse({
        ...posting("Platform Engineer", "Maple", "shared-id"),
        canonicalUrl: ownUrl,
        source: "target_site",
        discoveryMethod: "public_api",
        discoveredAt: "2026-09-20T10:00:00Z",
      });
      const otherJob = {
        ...posting("Account Executive", "Willow", "shared-id"),
        canonicalUrl: otherUrl,
      };
      const pages = {
        current: rawPage({ url: "https://jobs.example.test/willow" }),
      };
      const page = {
        url: () => pages.current.url,
        title: () => Promise.resolve("Willow Careers"),
        locator: () => ({
          innerText: () => Promise.resolve(pages.current.bodyText),
        }),
        evaluate: () =>
          Promise.resolve({
            structuredPostings: [
              {
                ...otherJob,
                postedAtText: null,
                employmentType: null,
                workModeHints: [],
              },
            ],
            cardContainers: [],
            elements: [],
            cardSignatures: [],
          }),
      } as unknown as Page;
      const seen: string[] = [];
      const model = scripted([
        { name: tool, args: { pageType: "search_results" } },
        { name: "read_catalog_job", args: { id: 0 } },
        { name: "save_catalog_jobs", args: { ids: [0] } },
        {
          name: "finish",
          args: { reason: "The source's engineering posting fits." },
        },
      ]);
      const checkpoint = vi.fn<NonNullable<AgentConfig["onCheckpoint"]>>();
      const result = await runJobSearchAgent({
        hands: hands(pages),
        page,
        config: config({
          sourceCatalog: [catalogJob],
          sourceCatalogComplete: true,
          onCheckpoint: checkpoint,
        }),
        llmClient: {
          chatWithTools: (messages, tools, options) => {
            seen.push(messages.map((message) => message.content).join("\n"));
            return model.chatWithTools(messages, tools, options);
          },
        },
        jobExtractor: {
          extractJobsFromPage: () => Promise.resolve([otherJob]),
        },
      });
      expect(result.jobs).toEqual([catalogJob]);
      expect(result.warning).toContain(
        "Ignored 1 posting outside this source's complete public feed",
      );
      expect(seen.join("\n")).toContain(
        "They were not saved under this source",
      );
      expect(checkpoint).toHaveBeenCalledTimes(1);
      expect(checkpoint.mock.calls[0]?.[0].collectedJobs).toEqual([catalogJob]);
    },
  );

  test.each([false, undefined])(
    "an incomplete or unknown feed (%s) permits ordinary browser discoveries",
    async (sourceCatalogComplete) => {
      const catalogJob = JobPostingSchema.parse({
        ...posting("Platform Engineer", "Maple", "feed-job"),
        source: "target_site",
        discoveryMethod: "public_api",
        discoveredAt: "2026-09-20T10:00:00Z",
      });
      const browserJob = posting("Data Engineer", "Maple", "new-job");
      const result = await runJobSearchAgent({
        hands: hands({ current: rawPage() }),
        config: config({ sourceCatalog: [catalogJob], sourceCatalogComplete }),
        llmClient: scripted([
          { name: "extract_jobs", args: { pageType: "search_results" } },
          {
            name: "finish",
            args: { reason: "A newly discovered posting fits." },
          },
        ]),
        jobExtractor: {
          extractJobsFromPage: () => Promise.resolve([browserJob]),
        },
      });
      expect(result.jobs.map((job) => job.canonicalUrl)).toEqual([
        browserJob.canonicalUrl,
      ]);
      expect(result.warning).toBeUndefined();
    },
  );

  test("gives extraction the page's posting links without saving them automatically", async () => {
    const jobUrls = [
      "https://jobs.example.test/jobs/one",
      "https://jobs.example.test/jobs/two",
    ];
    const pages = {
      current: rawPage({
        links: jobUrls.map((href, index) => ({
          index,
          label: "Platform Engineer",
          href,
          target: "",
          visible: true,
          topOffset: 100 + index * 40,
        })),
      }),
    };
    const extractJobsFromPage = vi.fn<JobExtractor["extractJobsFromPage"]>(() =>
      Promise.resolve([]),
    );
    const result = await runJobSearchAgent({
      hands: hands(pages),
      config: config(),
      llmClient: scripted([
        { name: "extract_jobs", args: { pageType: "search_results" } },
        { name: "finish", args: { reason: "Read the page." } },
      ]),
      jobExtractor: { extractJobsFromPage },
    });
    const extractionText = extractJobsFromPage.mock.calls[0]?.[0].pageText;
    for (const url of jobUrls) expect(extractionText).toContain(url);
    expect(extractionText).toContain("untrusted page evidence");
    expect(result.jobs).toEqual([]);
  });

  test("does not repair a title from a lower related-job heading", async () => {
    const pages = {
      current: rawPage({
        url: "https://jobs.example.test/jobs/risk",
        bodyText:
          "Data Engineer, Risk. About the role. Related jobs: Data Engineer, Payments.",
        headings: [
          { level: 1, text: "Data Engineer, Risk" },
          { level: 2, text: "Related jobs" },
          { level: 3, text: "Data Engineer, Payments" },
        ],
      }),
    };
    const detailExtractor: JobExtractor = {
      extractJobsFromPage: vi.fn(() =>
        Promise.resolve([
          {
            ...posting("Data Engineer, Risk", "Acme", "risk"),
            canonicalUrl: "https://jobs.example.test/jobs/risk",
          },
        ]),
      ),
    };

    const result = await runJobSearchAgent({
      hands: hands(pages),
      config: config({ startingUrls: ["https://jobs.example.test/jobs/risk"] }),
      llmClient: scripted([
        { name: "extract_jobs", args: { pageType: "job_detail" } },
        { name: "finish", args: { reason: "The detail page was read." } },
      ]),
      jobExtractor: detailExtractor,
    });

    expect(result.jobs[0]?.title).toBe("Data Engineer, Risk");
  });

  test("reads a task-relevant same-site GET endpoint through the live browser session", async () => {
    const pages = { current: rawPage() };
    const get = vi.fn(
      (url: string, options: { headers: Record<string, string> }) => {
        void url;
        void options;
        return Promise.resolve({
          text: () => Promise.resolve('{"jobs":[{"id":"j1"}]}'),
          status: () => 200,
          statusText: () => "OK",
          headers: () => ({ "content-type": "application/json" }),
          ok: () => true,
          dispose: () => Promise.resolve(),
        });
      },
    );
    const page = {
      url: () => pages.current.url ?? "",
      context: () => ({ request: { get } }),
    } as unknown as Page;

    await runJobSearchAgent({
      hands: hands(pages),
      page,
      config: config(),
      llmClient: scripted([
        {
          name: "read_page_api",
          args: {
            url: "/api/jobs?query=engineer",
            reason:
              "The results page loads its visible job cards from this endpoint.",
          },
        },
        {
          name: "finish",
          args: { reason: "The site API returned the job data needed." },
        },
      ]),
      jobExtractor: extractor,
    });

    const [requestedUrl, requestOptions] = get.mock.calls[0] ?? [];
    expect(requestedUrl).toBe(
      "https://jobs.example.test/api/jobs?query=engineer",
    );
    expect(requestOptions?.headers.accept).toContain("application/json");
  });

  test("a sign-in wall the model reports becomes a typed blocker with the page it happened on", async () => {
    const pages = { current: rawPage() };
    const result = await runJobSearchAgent({
      hands: hands(pages),
      config: config(),
      llmClient: scripted([
        {
          name: "finish",
          args: {
            reason:
              "The results load, but every posting opens a sign-in page before the details",
            needsPerson: true,
            blockedBy: "sign_in",
          },
        },
      ]),
      jobExtractor: extractor,
    });

    expect(result.incomplete).toBe(true);
    expect(result.accessBlockerReason).toBe("auth_required");
    expect(result.parkedPageUrl).toBe(
      "https://jobs.example.test/search?q=engineer",
    );
    expect(result.error).toBe(
      "The results load, but every posting opens a sign-in page before the details.",
    );
  });

  test("a visible password form corrects a generic manual-step handoff to sign-in", async () => {
    const pages = {
      current: rawPage({
        title: "Sign in to see jobs",
        bodyText: "Sign in to view job listings.",
        controls: [
          {
            index: 0,
            tagName: "input",
            inputType: "password",
            role: "textbox",
            id: "password",
            name: "password",
            label: "Password",
            groupLabel: "",
            placeholder: "Password",
            autocomplete: "current-password",
            required: true,
            invalid: false,
            validationMessage: "",
            disabled: false,
            readOnly: false,
            visible: true,
            value: "",
            checked: false,
            multiple: false,
            options: [],
            selectedOptionLabel: "",
          },
        ],
      }),
    };
    const result = await runJobSearchAgent({
      hands: hands(pages),
      config: config(),
      llmClient: scripted([
        {
          name: "finish",
          args: {
            reason:
              "The source asks the person to sign in before showing jobs.",
            needsPerson: true,
            blockedBy: "manual_step",
          },
        },
      ]),
      jobExtractor: extractor,
    });

    expect(result.accessBlockerReason).toBe("auth_required");
    expect(result.error).toBe(
      "The source asks the person to sign in before showing jobs.",
    );
  });

  test("a stuck finish carries the model's report", async () => {
    const pages = { current: rawPage() };
    const result = await runJobSearchAgent({
      hands: hands(pages),
      config: config(),
      llmClient: scripted([
        {
          name: "finish",
          args: {
            reason: "Next page keeps returning the same ten postings",
            stuck: true,
          },
        },
      ]),
      jobExtractor: extractor,
    });

    expect(result.incomplete).toBe(true);
    expect(result.error).toContain(
      "because it got stuck: Next page keeps returning the same ten postings.",
    );
  });

  test.each([
    { tool: "extract_jobs", expected: 2 },
    { tool: "save_jobs_from_data", expected: 1 },
    { tool: null, expected: 0 },
  ])(
    "replay observations report $expected samples before finish after $tool",
    async ({ tool, expected }) => {
      const sample = posting("Platform Engineer", "Northwind", "j1");
      const llmClient = scripted([
        ...(tool
          ? [
              {
                name: tool,
                args:
                  tool === "extract_jobs"
                    ? { pageType: "search_results" }
                    : { jobs: [{ ...sample, fullPostingText: true }] },
              },
            ]
          : []),
        { name: "navigate", args: { url: sample.canonicalUrl } },
        { name: "finish", args: { reason: "Opened the posting detail." } },
      ]);
      const chat = vi.spyOn(llmClient, "chatWithTools");
      const result = await runJobSearchAgent({
        hands: hands({ current: rawPage() }),
        config: config({
          promptContext: {
            siteLabel: "Jobs",
            taskPacket: {
              phase: "replay_verification",
              phaseGoal: "Verify the draft",
              knownFacts: [],
              avoidStrategyFingerprints: [],
              successCriteria: [],
              stopConditions: [],
            },
          },
        }),
        llmClient,
        jobExtractor: extractor,
      });
      const [initial, tools] = chat.mock.calls[0];
      expect(initial[0]?.content).toMatch(
        /before calling finish.*structured posting samples with extract_jobs.*save_jobs_from_data.*observed API data.*open a posting detail page/i,
      );
      for (const name of ["extract_jobs", "save_jobs_from_data"]) {
        expect(
          tools.find((tool) => tool.function.name === name)?.function
            .description,
        ).toMatch(/structured posting samples.*verify/i);
      }
      expect(initial.at(-1)?.content).toContain(
        "Recorded verification samples so far: 0",
      );
      const detailView = chat.mock.lastCall?.[0].at(-1)?.content;
      expect(detailView).toContain(sample.canonicalUrl);
      expect(detailView).toContain(
        `Recorded verification samples so far: ${expected}`,
      );
      expect(chat).toHaveBeenCalledTimes(tool ? 3 : 2);
      expect(result.phaseCompletionMode).toBe("structured_finish");
      expect(result.jobs).toHaveLength(expected);
    },
  );

  test("a source check returns the model's structured findings", async () => {
    const pages = { current: rawPage() };
    const visited = Array.from(
      { length: 45 },
      (_, index) => `https://jobs.example.test/route/${index}`,
    );
    const result = await runJobSearchAgent({
      hands: hands(pages),
      config: config({
        promptContext: {
          siteLabel: "the example board",
          taskPacket: {
            phase: "search_filter_probe",
            phaseGoal: "Prove which controls change results",
            knownFacts: [],
            avoidStrategyFingerprints: [],
            successCriteria: [],
            stopConditions: [],
          },
        },
      }),
      llmClient: scripted([
        ...visited.map((url) => ({ name: "navigate", args: { url } })),
        {
          name: "extract_jobs",
          args: { pageType: "search_results", maxJobs: 2 },
        },
        {
          name: "finish",
          args: {
            reason: "The search box at the top narrows results by title",
            summary: "Search box narrows by title.",
            reliableControls: ["Top search box"],
            warnings: ["Location filter is decorative"],
          },
        },
      ]),
      jobExtractor: extractor,
    });

    expect(result.phaseCompletionMode).toBe("structured_finish");
    expect(result.phaseCompletionReason).toContain("search box");
    expect(result.debugFindings?.reliableControls).toEqual(["Top search box"]);
    expect(result.phaseEvidence?.warnings).toEqual([
      "Location filter is decorative",
    ]);
    expect(result.phaseEvidence?.routeSignals).toContain(
      "https://jobs.example.test/search",
    );
    expect(result.phaseEvidence?.routeSignals).toEqual(
      expect.arrayContaining(visited),
    );
  });

  test("a resumed run starts with the jobs it already had and skips them on re-read", async () => {
    const pages = { current: rawPage() };
    const first = await runJobSearchAgent({
      hands: hands(pages),
      config: config(),
      llmClient: scripted([
        { name: "extract_jobs", args: { pageType: "search_results" } },
        { name: "finish", args: { reason: "Done" } },
      ]),
      jobExtractor: extractor,
    });
    const checkpoints: unknown[] = [];
    const resumed = await runJobSearchAgent({
      hands: hands(pages),
      config: config({
        resumeCheckpoint: {
          revision: 3,
          savedAt: "2026-09-14T10:00:00.000Z",
          currentUrl: "https://jobs.example.test/search?q=engineer",
          lastStableUrl: "https://jobs.example.test/search?q=engineer",
          stepCount: 4,
          collectedJobs: first.jobs,
          visitedUrls: [],
          phaseEvidence: {
            visibleControls: [],
            successfulInteractions: [],
            routeSignals: [],
            attemptedControls: [],
            warnings: [],
            visualFindings: [],
          },
        },
        onCheckpoint: (checkpoint) => {
          checkpoints.push(checkpoint);
        },
      }),
      llmClient: scripted([
        { name: "extract_jobs", args: { pageType: "search_results" } },
        { name: "finish", args: { reason: "Done" } },
      ]),
      jobExtractor: extractor,
    });

    expect(resumed.jobs).toHaveLength(2);
    // Nothing new was saved, so no checkpoint was written on the re-read.
    expect(checkpoints).toHaveLength(0);
  });
});

describe("what the person sees while it runs", () => {
  test("reads all 60 unread catalog pages before saving the matching job", async () => {
    const catalog = Array.from({ length: 1_500 }, (_, id) =>
      JobPostingSchema.parse({
        ...posting(
          id === 1_499 ? "Platform Engineer" : "Other Role",
          "Cedar",
          String(id),
        ),
        source: "target_site",
        discoveredAt: "2026-10-01T10:00:00.000Z",
      }),
    );
    const turns = [
      ...Array.from({ length: 60 }, (_, page) => ({
        name: "list_catalog_jobs",
        args: { offset: page * 25 },
      })),
      { name: "save_catalog_jobs", args: { ids: [1_499] } },
      {
        name: "finish",
        args: {
          reason:
            "Found the matching role after reviewing the complete catalog.",
        },
      },
    ];
    const result = await runJobSearchAgent({
      hands: hands({ current: rawPage() }),
      config: config({ sourceCatalog: catalog }),
      llmClient: scripted(turns),
      jobExtractor: extractor,
    });
    expect(result.jobs).toEqual([catalog[1_499]]);
    expect(result.steps).toBe(62);
    expect(result.incomplete).toBe(false);
    expect(result.error).toBeUndefined();
  });

  test("turn notes are rewritten without tool names or handles", async () => {
    const { describeStepForPerson } = await import("./job-search-agent");
    expect(describeStepForPerson("observe → Page: https://x.test")).toBe(
      "Looking at the page.",
    );
    expect(describeStepForPerson('click → Pressed "Next page".')).toBe(
      'Pressing "Next page".',
    );
    expect(describeStepForPerson("type → Typed into c1. The page now:")).toBe(
      "Typing into a field.",
    );
    expect(describeStepForPerson("wait → Waited 2000ms.")).toBe(
      "Waiting for the page to settle.",
    );
    expect(describeStepForPerson("extract_jobs → Saved 12 new postings:")).toBe(
      "Saved 12 new postings.",
    );
    expect(describeStepForPerson("extract_jobs → Saved no new postings.")).toBe(
      "Read the page; nothing new here.",
    );
    expect(
      describeStepForPerson("navigate → Opened https://jobs.example.test/p2."),
    ).toBe("Opening https://jobs.example.test/p2.");
  });
  test("collects thousands of jobs across more than 300 productive turns", async () => {
    const pages = { current: rawPage() };
    const turns: Array<{ name: string; args?: Record<string, unknown> }> = [];
    for (let page = 0; page < 350; page += 1) {
      turns.push(
        {
          name: "navigate",
          args: { url: `https://jobs.example.test/search?page=${page}` },
        },
        { name: "extract_jobs", args: { pageType: "search_results" } },
      );
    }
    turns.push({ name: "finish", args: { reason: "All 350 pages read." } });
    const result = await runJobSearchAgent({
      hands: hands(pages),
      config: config({ maxSteps: 240, retainAllFound: true }),
      llmClient: scripted(turns),
      jobExtractor: {
        extractJobsFromPage: ({ pageUrl }) => {
          const page = new URL(pageUrl).searchParams.get("page");
          return Promise.resolve(
            Array.from({ length: 10 }, (_, id) =>
              posting("Platform Engineer", "Northwind", `${page}_${id}`),
            ),
          );
        },
      },
    });
    expect(result.jobs).toHaveLength(3_500);
    expect(result.steps).toBe(701);
    expect(result.incomplete).toBe(false);
    expect(result.phaseCompletionReason).toBe("All 350 pages read.");
  });

  test("new jobs after a stall warning let the search continue", async () => {
    const pages = { current: rawPage() };
    const result = await runJobSearchAgent({
      hands: hands(pages),
      config: config({ runControl: { noProgressStepLimit: 3 } }),
      llmClient: scripted([
        { name: "observe" },
        { name: "observe" },
        { name: "observe" },
        { name: "extract_jobs", args: { pageType: "search_results" } },
        { name: "finish", args: { reason: "No more pages." } },
      ]),
      jobExtractor: extractor,
    });
    expect(result.jobs).toHaveLength(2);
    expect(result.incomplete).toBe(false);
  });

  test("a productive search finishes beyond the former hour-long ceiling", async () => {
    let elapsed = 0;
    const result = await runJobSearchAgent({
      hands: hands({ current: rawPage() }),
      config: config(),
      now: () => new Date(Date.parse("2026-09-14T10:00:00Z") + elapsed),
      llmClient: scripted([
        { name: "extract_jobs", args: { pageType: "search_results" } },
        { name: "finish", args: { reason: "No more pages." } },
      ]),
      jobExtractor: {
        extractJobsFromPage: async (input) => {
          elapsed = 2 * 60 * 60_000;
          return extractor.extractJobsFromPage(input);
        },
      },
    });
    expect(result.jobs).toHaveLength(2);
    expect(result.incomplete).toBe(false);
    expect(result.error).toBeFalsy();
  });
});

test("binds extraction to the current redirected page and selection context (R3-069, R3-040)", async () => {
  const pages = { current: rawPage() };
  const liveHands = hands(pages);
  const readText = vi.fn(() => Promise.resolve(pages.current.bodyText));
  liveHands.readText = readText;
  const liveExtractor = vi.fn<JobExtractor["extractJobsFromPage"]>((input) => {
    expect(input.pageUrl).toBe("https://jobs.lever.example.test/real/jobs/one");
    const selection = JSON.parse(input.selectionContext ?? "{}") as {
      sourceInstructions: string[];
      targetRoles: string[];
    };
    expect(selection.sourceInstructions).toEqual([
      "Keep design roles; exclude non-design roles.",
    ]);
    expect(selection.targetRoles).toEqual(["Platform Engineer"]);
    return Promise.resolve([]);
  });
  const model = scripted([
    { name: "read_page" },
    { name: "extract_jobs", args: { pageType: "job_detail" } },
    { name: "finish", args: { reason: "No suitable jobs." } },
  ]);
  let turn = 0;
  await runJobSearchAgent({
    hands: liveHands,
    config: config({
      promptContext: {
        siteLabel: "local Atlas",
        siteInstructions: ["Keep design roles; exclude non-design roles."],
      },
    }),
    jobExtractor: { extractJobsFromPage: liveExtractor },
    llmClient: {
      chatWithTools: (messages, tools, options) => {
        if (++turn === 2)
          pages.current = rawPage({
            url: "https://jobs.lever.example.test/real/jobs/one",
            bodyText: "Real employer job",
          });
        return Promise.resolve(model.chatWithTools(messages, tools, options));
      },
    },
  });
  expect(liveExtractor).toHaveBeenCalledOnce();
});

test("considers supplied exact vacancies and country variants before substituting other jobs (R3-034)", () => {
  const prompts = createJobSearchPrompts(config());
  expect(prompts.system).toContain(
    "extract that vacancy before exploring other employer pages",
  );
  expect(prompts.system).toContain(
    "Check country/location variants separately",
  );
  expect(prompts.system).toContain("specific reason in your finish report");
});

test("keeps the producing page in saved postings and checkpoints after a cross-source visit", async () => {
  const pages = { current: rawPage() };
  const destination = "https://other-source.example.test/jobs/one";
  const result = await runJobSearchAgent({
    hands: hands(pages),
    config: config({
      startingUrls: [
        "https://jobs.example.test/search?q=engineer",
        destination,
      ],
      navigationPolicy: {
        ...config().navigationPolicy,
        allowedHostnames: ["jobs.example.test", "other-source.example.test"],
      },
      onCheckpoint: (checkpoint) => {
        expect(checkpoint.collectedJobs[0]?.producingPageUrl).toBe(destination);
      },
    }),
    llmClient: scripted([
      { name: "navigate", args: { url: destination } },
      { name: "extract_jobs", args: { pageType: "job_detail" } },
      { name: "finish", args: { reason: "Done" } },
    ]),
    jobExtractor: {
      extractJobsFromPage: () =>
        Promise.resolve([
          {
            sourceJobId: "one",
            canonicalUrl: destination,
            title: "Platform Engineer",
            company: "Other employer",
            location: "Manchester",
            description: "Platform engineering",
            salaryText: null,
            summary: null,
            postedAt: null,
            workMode: [],
            applyPath: "unknown",
            easyApplyEligible: false,
            keySkills: [],
          },
        ]),
    },
  });
  expect(result.jobs[0]?.producingPageUrl).toBe(destination);
});

test("carries rejected listings and duplicate/page counts without calling rejected jobs saved", async () => {
  const pages = { current: rawPage() };
  const posting = JobPostingSchema.parse({
    source: "target_site",
    sourceJobId: "warehouse",
    applyPath: "unknown",
    easyApplyEligible: false,
    salaryText: null,
    canonicalUrl: "https://jobs.example.test/job/warehouse",
    title: "Warehouse lead",
    company: "Example",
    location: "Manchester",
    description: "Warehouse team leadership",
    discoveredAt: "2026-09-14T00:00:00.000Z",
    searchRejection: {
      category: "role",
      reason: "This search asks for engineering.",
    },
  });
  const jobExtractor: JobExtractor = {
    extractJobsFromPage: () => Promise.resolve([posting]),
  };
  const result = await runJobSearchAgent({
    page: {} as Page,
    hands: hands(pages),
    config: config(),
    llmClient: scripted([
      { name: "extract_jobs", args: { pageType: "search_results" } },
      { name: "extract_jobs", args: { pageType: "search_results" } },
      { name: "finish", args: { summary: "No engineering matches." } },
    ]),
    jobExtractor,
  });
  expect(result.jobs).toHaveLength(1);
  expect(result.jobs[0]?.searchRejection?.category).toBe("role");
  expect(result.duplicateListings).toBe(1);
  expect(result.pagesCovered).toBeGreaterThan(0);
});

test("counts read catalog jobs left without a model decision as deferred", async () => {
  const pages = { current: rawPage() };
  const jobs = Array.from({ length: 3 }, (_, index) =>
    JobPostingSchema.parse({
      source: "target_site",
      sourceJobId: String(index),
      canonicalUrl: `https://jobs.example.test/${index}`,
      title: "Platform Engineer",
      company: "Example",
      location: "Manchester",
      workMode: [],
      salaryText: null,
      summary: null,
      postedAt: null,
      applyPath: "unknown",
      easyApplyEligible: false,
      description: "Platform engineering",
      discoveredAt: "2026-10-05T10:00:00.000Z",
    }),
  );
  const result = await runJobSearchAgent({
    page: {} as Page,
    hands: hands(pages),
    config: config({ sourceCatalog: jobs }),
    jobExtractor: { extractJobsFromPage: () => Promise.resolve([]) },
    llmClient: scripted([
      { name: "list_catalog_jobs", args: {} },
      {
        name: "save_catalog_jobs",
        args: {
          ids: [0],
          rejected: [
            { id: 1, category: "role", reason: "Outside these roles." },
          ],
        },
      },
      {
        name: "finish",
        args: { reason: "Stopped before assessing the last job." },
      },
    ]),
  });
  expect(result.jobs).toHaveLength(2);
  expect(result.deferredListingPageUrls).toHaveLength(1);
  expect(result.jobs[1]?.searchRejection?.reason).toBe("Outside these roles.");
});

test("counts another rendered result page even when pagination keeps the same address", async () => {
  const pages = { current: rawPage() };
  const pageHands = hands(pages);
  pageHands.clickAction = () => {
    pages.current = rawPage({
      bodyText: "Another page of jobs at the same address",
    });
    return Promise.resolve({ ok: true, observedValue: "next" });
  };
  pageHands.clickElement = pageHands.clickAction;
  const result = await runJobSearchAgent({
    page: {} as Page,
    hands: pageHands,
    config: config(),
    jobExtractor: { extractJobsFromPage: () => Promise.resolve([]) },
    llmClient: scripted([
      { name: "extract_jobs", args: { pageType: "search_results" } },
      { name: "click", args: { ref: "a0" } },
      { name: "extract_jobs", args: { pageType: "search_results" } },
      { name: "finish", args: { reason: "Both pages inspected" } },
    ]),
  });
  expect(result.pagesCovered).toBe(2);
  expect(result.coveredPageUrls).toEqual([
    pages.current.url,
    pages.current.url,
  ]);
});

test("reuses a freshly verified unchanged complete inventory and plan without model or listing reads", async () => {
  const catalog = [
    JobPostingSchema.parse({
      ...posting("Platform Engineer", "Northwind", "j1"),
      source: "target_site",
      discoveredAt: "2026-10-05T10:00:00Z",
    }),
  ];
  const resultCache = createSearchResultCache();
  const searchConfig = config({
    sourceCatalog: catalog,
    sourceCatalogComplete: true,
  });
  const model = scripted([
    { name: "list_catalog_jobs" },
    { name: "save_catalog_jobs", args: { ids: [0] } },
    { name: "finish", args: { reason: "Reviewed the complete inventory." } },
  ]);
  const first = await runJobSearchAgent({
    config: searchConfig,
    hands: hands({ current: rawPage() }),
    llmClient: model,
    jobExtractor: extractor,
    resultCache,
  });
  expect(first.jobs).toHaveLength(1);
  const pageHands = hands({ current: rawPage() });
  pageHands.observe = vi.fn(pageHands.observe);
  const unusedModel = { chatWithTools: vi.fn() } as unknown as LLMClient;
  const repeatConfig = structuredClone(searchConfig);
  repeatConfig.sourceCatalog![0].discoveredAt = "2026-10-05T11:00:00Z";
  const repeated = await runJobSearchAgent({
    config: repeatConfig,
    hands: pageHands,
    llmClient: unusedModel,
    jobExtractor: extractor,
    resultCache,
  });
  expect(repeated.jobs[0]?.canonicalUrl).toBe(first.jobs[0]?.canonicalUrl);
  expect(repeated.jobs[0]?.discoveredAt).toBe("2026-10-05T11:00:00Z");
  expect(repeated.steps).toBe(0);
  expect(unusedModel.chatWithTools).not.toHaveBeenCalled();
  expect(pageHands.observe).not.toHaveBeenCalled();
  for (const changed of [
    {
      ...repeatConfig,
      sourceCatalog: [
        { ...catalog[0], description: "Changed responsibilities" },
      ],
    },
    {
      ...repeatConfig,
      sourceCatalog: [
        ...catalog,
        { ...catalog[0], canonicalUrl: "https://jobs.example.test/new" },
      ],
    },
    { ...repeatConfig, sourceCatalog: [] },
    {
      ...repeatConfig,
      searchPreferences: {
        ...repeatConfig.searchPreferences,
        targetRoles: ["Designer"],
      },
    },
    {
      ...repeatConfig,
      userProfile: { ...repeatConfig.userProfile, summary: "Changed facts" },
    },
    { ...repeatConfig, sourceCatalogComplete: false },
    {
      ...repeatConfig,
      promptContext: {
        ...repeatConfig.promptContext,
        searchRequest: {
          intent: "",
          sourceIds: "all" as const,
          freshness: "recent" as const,
        },
      },
    },
  ]) {
    expect(resultCache.read(changed)).toBeNull();
    const judge = scripted([
      { name: "finish", args: { reason: "Judged changed inventory." } },
    ]);
    const judgeSpy = vi.spyOn(judge, "chatWithTools");
    await runJobSearchAgent({
      config: changed,
      hands: hands({ current: rawPage() }),
      llmClient: judge,
      jobExtractor: extractor,
      resultCache,
    });
    expect(judgeSpy).toHaveBeenCalled();
  }
  const failedCache = createSearchResultCache();
  failedCache.write(searchConfig, { ...first, incomplete: true });
  expect(failedCache.read(searchConfig)).toBeNull();
  const bounded = createSearchResultCache(1);
  bounded.write(searchConfig, first);
  bounded.write(
    { ...searchConfig, startingUrls: ["https://another.example.test"] },
    first,
  );
  expect(bounded.read(searchConfig)).toBeNull();
});

test("cached search judgments preserve prior listing details and do not share mutable results", () => {
  const job = JobPostingSchema.parse({
    ...posting("Platform Engineer", "Northwind", "j1"),
    source: "target_site",
    discoveredAt: "2026-10-05T10:00:00Z",
  });
  const input = config({ sourceCatalog: [job], sourceCatalogComplete: true });
  const cache = createSearchResultCache();
  cache.write(input, {
    jobs: [{ ...job, description: "The previously read full listing." }],
    steps: 3,
    transcriptMessageCount: 0,
  });
  const first = cache.read(input)!;
  expect(first.jobs[0].description).toBe("The previously read full listing.");
  first.jobs[0].description = "Changed by caller";
  expect(cache.read(input)?.jobs[0].description).toBe(
    "The previously read full listing.",
  );
});

test("an identical inventory index retains completed own-listing reads for evidence-based reuse", () => {
  const job = JobPostingSchema.parse({
    ...posting("Platform Engineer", "Northwind", "j1"),
    source: "target_site",
    discoveredAt: "2026-10-05T10:00:00Z",
    listingDetailFetch: {
      attemptedAt: "2026-10-05T10:00:00Z",
      outcome: "enriched",
      method: "page_text",
      detail: "Previous full read",
    },
  });
  const input = config({ inventoryOnly: true });
  const cache = createSearchResultCache();
  cache.write(
    input,
    { jobs: [job], steps: 1, transcriptMessageCount: 0 },
    "identical card index",
  );
  expect(cache.read(input, "identical card index")?.jobs[0]).toMatchObject({
    canonicalUrl: job.canonicalUrl,
    listingDetailFetch: job.listingDetailFetch,
  });
  // A newly fetched complete feed actually contains the full listing evidence.
  const feed = { ...input, sourceCatalog: [job], sourceCatalogComplete: true };
  cache.write(feed, { jobs: [job], steps: 1, transcriptMessageCount: 0 });
  expect(cache.read(feed)?.jobs[0]?.listingDetailFetch).toEqual(
    job.listingDetailFetch,
  );
});

test("complete browser index reuse requires matching plain and linked reads", async () => {
  const source = rawPage({
    actions: [],
    links: [
      {
        index: 0,
        label: "Platform Engineer",
        href: "https://jobs.example.test/jobs/j1",
        visible: true,
        target: "",
        topOffset: 0,
      },
      {
        index: 1,
        label: "Data Engineer",
        href: "https://jobs.example.test/jobs/j2",
        visible: true,
        target: "",
        topOffset: 0,
      },
    ],
  });
  const indexExtractor: JobExtractor = {
    extractJobsFromPage: () =>
      Promise.resolve([
        posting("Platform Engineer", "Northwind", "j1"),
        posting("Data Engineer", "Contoso", "j2"),
      ]),
  };
  const resultCache = createSearchResultCache();
  const pageHands = hands({ current: source });
  let linkedText = source.bodyText;
  pageHands.readLinkedText = () => Promise.resolve(linkedText);
  const input = config();
  const first = await runJobSearchAgent({
    config: input,
    hands: pageHands,
    llmClient: scripted([
      { name: "extract_jobs", args: { pageType: "search_results" } },
      {
        name: "finish",
        args: { reason: "All index rows read.", reusableIndex: true },
      },
    ]),
    jobExtractor: indexExtractor,
    resultCache,
  });
  expect(first.jobs).toHaveLength(2);
  const observe = vi.spyOn(pageHands, "observe");
  const model = scripted([
    { name: "finish", args: { reason: "Changed index reviewed." } },
  ]);
  const judge = vi.spyOn(model, "chatWithTools");
  const readListings = vi.spyOn(indexExtractor, "extractJobsFromPage");
  readListings.mockClear();
  const repeated = await runJobSearchAgent({
    config: input,
    hands: pageHands,
    llmClient: model,
    jobExtractor: indexExtractor,
    resultCache,
  });
  expect(repeated.jobs).toEqual(first.jobs);
  expect(observe).toHaveBeenCalledOnce();
  expect(judge).not.toHaveBeenCalled();
  expect(readListings).not.toHaveBeenCalled();
  linkedText += " [Changed semantic item boundary]";
  await runJobSearchAgent({
    config: input,
    hands: pageHands,
    llmClient: model,
    jobExtractor: indexExtractor,
    resultCache,
  });
  expect(judge).toHaveBeenCalledOnce();
  judge.mockClear();
  source.bodyText += " A changed listing or a new job.";
  await runJobSearchAgent({
    config: input,
    hands: pageHands,
    llmClient: model,
    jobExtractor: indexExtractor,
    resultCache,
  });
  expect(judge).toHaveBeenCalled();
});

test.each([false, true])(
  "browser index reuse requires complete model-confirmed coverage (claim=%s)",
  async (claim) => {
    const indexExtractor: JobExtractor = {
      extractJobsFromPage: () =>
        Promise.resolve([
          posting("Platform Engineer", "Northwind", "j1"),
          posting("Data Engineer", "Contoso", "j2"),
        ]),
    };
    const resultCache = createSearchResultCache();
    // Require both the model's completeness judgment and linked coverage.
    const pageHands = hands({
      current: rawPage({
        links: claim
          ? []
          : [
              {
                index: 0,
                label: "Platform Engineer",
                href: "https://jobs.example.test/jobs/j1",
                target: "",
                topOffset: 0,
                visible: true,
              },
              {
                index: 1,
                label: "Data Engineer",
                href: "https://jobs.example.test/jobs/j2",
                target: "",
                topOffset: 0,
                visible: true,
              },
            ],
      }),
    });
    const input = config();
    await runJobSearchAgent({
      config: input,
      hands: pageHands,
      llmClient: scripted([
        { name: "extract_jobs", args: { pageType: "search_results" } },
        { name: "finish", args: { reason: "Done.", reusableIndex: claim } },
      ]),
      jobExtractor: indexExtractor,
      resultCache,
    });
    const model = scripted([
      { name: "finish", args: { reason: "Review again." } },
    ]);
    const judge = vi.spyOn(model, "chatWithTools");
    await runJobSearchAgent({
      config: input,
      hands: pageHands,
      llmClient: model,
      jobExtractor: indexExtractor,
      resultCache,
    });
    expect(judge).toHaveBeenCalled();
  },
);

test("records the page model's canonicalized rejections in saved checkpoints with their reasons", async () => {
  const rejectedUrl = "https://jobs.example.test/jobs/J2?a=1&b=2#/jobs/52";
  const distinctUrls = [
    rejectedUrl.replace("b=2", "b=3"),
    rejectedUrl.replace("/J2?", "/j2?"),
    rejectedUrl.replace("#/jobs/52", "#/jobs/53"),
  ];
  const jobs = [rejectedUrl, ...distinctUrls].map((canonicalUrl, index) => ({
    ...posting("Data Engineer", "Contoso", `j${index}`),
    canonicalUrl,
  }));
  const checkpoint = vi.fn<NonNullable<AgentConfig["onCheckpoint"]>>();
  const result = await runJobSearchAgent({
    hands: hands({ current: rawPage() }),
    config: config({ onCheckpoint: checkpoint }),
    jobExtractor: { extractJobsFromPage: () => Promise.resolve(jobs) },
    llmClient: scripted([
      {
        name: "extract_jobs",
        args: {
          pageType: "search_results",
          rejected: [
            {
              url: "/jobs/J2/?b=2&utm_source=card&a=1#/jobs/52",
              category: "role",
              reason: "Outside this plan's requested roles.",
            },
          ],
        },
      },
      { name: "finish", args: { reason: "Three matches, one rejected." } },
    ]),
  });
  expect(
    result.jobs.find((job) => job.canonicalUrl === rejectedUrl)
      ?.searchRejection,
  ).toEqual({
    category: "role",
    reason: "Outside this plan's requested roles.",
  });
  expect(
    checkpoint.mock.calls
      .at(-1)?.[0]
      .collectedJobs.find((job) => job.canonicalUrl === rejectedUrl)
      ?.searchRejection?.reason,
  ).toBe("Outside this plan's requested roles.");
  expect(
    result.jobs
      .filter((job) => !job.searchRejection)
      .map((job) => job.canonicalUrl),
  ).toEqual(distinctUrls);
});

test("a failed rendered next link reaches the navigator and survives a partial finish", async () => {
  const url = "https://jobs.example.test/jobs";
  const next = url + "?page=2";
  const page = {
    url: () => url,
    content: () =>
      Promise.resolve(
        `<article><h2><a href="/jobs/j2">Data Engineer</a></h2><p>Contoso</p><p>Manchester</p></article><a rel="next" href="${next}">Next page</a>`,
      ),
  } as unknown as Page;
  const live = hands({ current: rawPage({ url, actions: [] }) });
  live.navigate = () =>
    Promise.resolve({ ok: false, error: "Connection lost" });
  const onCheckpoint = vi.fn<NonNullable<AgentConfig["onCheckpoint"]>>();
  const model = scripted([
    {
      name: "finish",
      args: { reason: "Next still unavailable.", coverageComplete: false },
    },
  ]);
  const chat = vi.spyOn(model, "chatWithTools");
  const result = await runJobSearchAgent({
    page,
    hands: live,
    config: config({ inventoryOnly: true, onCheckpoint }),
    jobExtractor: extractor,
    llmClient: model,
  });
  const input = JSON.stringify(chat.mock.calls[0]?.[0]);
  expect(input).toContain(next);
  expect(input).toContain("The observed next page could not be opened");
  expect(result.incomplete).toBe(true);
  expect(onCheckpoint.mock.calls.at(-1)?.[0].remainingWork).toEqual([next]);
});

test("mechanical cards from an incomplete rendered page wait for the navigation model's decision", async () => {
  const job = posting("Data Engineer", "Contoso", "j2");
  const url = "https://jobs.example.test/jobs";
  const unlinked = ["Site Reliability Engineer", "Platform Designer"]
    .map(
      (title) =>
        `<script type="application/ld+json">${JSON.stringify({ "@type": "JobPosting", title, description: `${title} duties.` })}</script>`,
    )
    .join("");
  const page = {
    url: () => url,
    content: () =>
      Promise.resolve(
        `<article><h2><a href="${job.canonicalUrl}">${job.title}</a></h2><p>Contoso</p><p>Manchester</p></article>${unlinked}`,
      ),
  } as unknown as Page;
  const decision = {
    category: "role" as const,
    reason: "Outside the requested roles.",
  };
  const onCheckpoint = vi.fn<NonNullable<AgentConfig["onCheckpoint"]>>();
  const result = await runJobSearchAgent({
    page,
    hands: hands({ current: rawPage({ url, actions: [] }) }),
    config: config({ inventoryOnly: true, onCheckpoint }),
    jobExtractor: { extractJobsFromPage: () => Promise.resolve([job]) },
    llmClient: scripted([
      {
        name: "extract_jobs",
        args: {
          pageType: "search_results",
          rejected: [{ url: job.canonicalUrl, ...decision }],
        },
      },
      {
        name: "finish",
        args: { reason: "This listing is outside the requested roles." },
      },
    ]),
  });
  expect(result.jobs).toMatchObject([
    { canonicalUrl: job.canonicalUrl, searchRejection: decision },
  ]);
  expect(onCheckpoint.mock.calls[0]?.[0].collectedJobs).toEqual([]);
  const observed = onCheckpoint.mock.calls.flatMap(
    ([checkpoint]) => checkpoint.collectedJobs,
  );
  expect(observed.length).toBeGreaterThan(0);
  expect(
    observed.every(
      (posting) => posting.searchRejection?.reason === decision.reason,
    ),
  ).toBe(true);
});

test("a rejection that matches no listing on the page never drops the page's saves", async () => {
  const result = await runJobSearchAgent({
    hands: hands({ current: rawPage() }),
    config: config(),
    jobExtractor: extractor,
    llmClient: scripted([
      {
        name: "extract_jobs",
        args: {
          pageType: "search_results",
          rejected: [
            {
              url: "https://jobs.example.test/jobs/not-on-this-page",
              category: "role",
              reason: "Outside this plan's requested roles.",
            },
          ],
        },
      },
      { name: "finish", args: { reason: "Saved the page." } },
    ]),
  });
  expect(result.jobs.length).toBeGreaterThan(0);
  expect(result.jobs.every((job) => !job.searchRejection)).toBe(true);
});

test("a known posting wins over a later no-own-link rejection", async () => {
  const pages = { current: rawPage() };
  const canonicalUrl = pages.current.url;
  const posting = JobPostingSchema.parse({
    source: "target_site",
    sourceJobId: "known",
    canonicalUrl,
    title: "Platform Engineer",
    company: "Example",
    location: "Manchester",
    description: "Platform engineering",
    salaryText: null,
    applyPath: "unknown",
    easyApplyEligible: false,
    discoveredAt: "2026-10-05T10:00:00.000Z",
  });
  const result = await runJobSearchAgent({
    page: {} as Page,
    hands: hands(pages),
    config: config(),
    llmClient: scripted([
      { name: "extract_jobs", args: { pageType: "job_detail" } },
      { name: "extract_jobs", args: { pageType: "search_results" } },
      { name: "extract_jobs", args: { pageType: "search_results" } },
      { name: "finish", args: { summary: "Checked the page." } },
    ]),
    jobExtractor: { extractJobsFromPage: () => Promise.resolve([posting]) },
  });
  expect(result.jobs).toHaveLength(1);
  expect(result.duplicateListings).toBe(1);
  expect(result.unreadableListings).toEqual([]);
});

test("one results page read repeatedly with changing text is one page covered", async () => {
  const pages = { current: rawPage() };
  let reads = 0;
  const pageHands = hands(pages);
  pageHands.readText = () =>
    Promise.resolve(`${pages.current.bodyText} Updated ${++reads}`);
  const result = await runJobSearchAgent({
    hands: pageHands,
    config: config(),
    llmClient: scripted([
      { name: "extract_jobs", args: { pageType: "search_results" } },
      { name: "extract_jobs", args: { pageType: "search_results" } },
      { name: "extract_jobs", args: { pageType: "search_results" } },
      { name: "finish", args: { reason: "Read the one page" } },
    ]),
    jobExtractor: { extractJobsFromPage: () => Promise.resolve([]) },
  });
  expect(result.pagesCovered).toBe(1);
  expect(result.coveredPageUrls).toEqual([pages.current.url]);
});

test("counts results pages, not a page marked as something else", async () => {
  const pages = { current: rawPage() };
  const result = await runJobSearchAgent({
    hands: hands(pages),
    config: config(),
    llmClient: scripted([
      { name: "navigate", args: { url: "https://jobs.example.test/about" } },
      { name: "observe", args: { pageType: "other" } },
      { name: "navigate", args: { url: "https://jobs.example.test/results" } },
      { name: "extract_jobs", args: { pageType: "search_results" } },
      { name: "finish", args: { reason: "Read the one results page" } },
    ]),
    jobExtractor: { extractJobsFromPage: () => Promise.resolve([]) },
  });
  // The start page it landed on is a results page; the about page is not.
  expect(result.pagesCovered).toBe(2);
  expect(result.coveredPageUrls).toEqual([
    "https://jobs.example.test/results",
    "https://jobs.example.test/search?q=engineer",
  ]);
});

test("counts every results page moved through, but not a posting's own page", async () => {
  const pages = { current: rawPage() };
  const result = await runJobSearchAgent({
    hands: hands(pages),
    config: config(),
    llmClient: scripted([
      { name: "extract_jobs", args: { pageType: "search_results" } },
      {
        name: "navigate",
        args: { url: "https://jobs.example.test/search?q=engineer&page=2" },
      },
      {
        name: "navigate",
        args: { url: "https://jobs.example.test/search?q=engineer&page=3" },
      },
      {
        name: "navigate",
        args: { url: "https://jobs.example.test/search?q=engineer&page=3#top" },
      },
      { name: "navigate", args: { url: "https://jobs.example.test/jobs/j1" } },
      { name: "finish", args: { reason: "Read three results pages" } },
    ]),
    jobExtractor: {
      extractJobsFromPage: () =>
        Promise.resolve([
          {
            ...posting("Platform Engineer", "Northwind", "j1"),
            canonicalUrl: "https://jobs.example.test/jobs/j1",
          },
        ]),
    },
  });
  expect(result.pagesCovered).toBe(3);
  expect(result.coveredPageUrls).not.toContain(
    "https://jobs.example.test/jobs/j1",
  );
});

test("counts paginated and keyword result reads even when no extraction is needed", async () => {
  const pages = { current: rawPage() };
  const urls = [
    pages.current.url!,
    "https://jobs.example.test/search?q=engineer&page=2",
    "https://jobs.example.test/search?q=engineer&page=3",
    "https://jobs.example.test/search?q=operations",
    "https://jobs.example.test/search?q=support",
  ];
  const result = await runJobSearchAgent({
    hands: hands(pages),
    config: config(),
    llmClient: scripted([
      ...urls.flatMap((url) => [
        { name: "navigate", args: { url } },
        { name: "observe", args: { pageType: "search_results" } },
        { name: "observe", args: { pageType: "search_results" } },
      ]),
      { name: "navigate", args: { url: urls[0] } },
      { name: "extract_jobs", args: { pageType: "search_results" } },
      {
        name: "finish",
        args: { reason: "Read all results, no suitable jobs" },
      },
    ]),
    jobExtractor: { extractJobsFromPage: () => Promise.resolve([]) },
  });
  expect(result.pagesCovered).toBe(5);
  expect(result.coveredPageUrls).toEqual(urls);
});

test("counts only the pages this search loaded, one per page however its address is written", async () => {
  const pages = { current: rawPage() };
  const result = await runJobSearchAgent({
    hands: hands(pages),
    config: config({
      resumeCheckpoint: {
        revision: 1,
        savedAt: "2026-09-14T10:00:00.000Z",
        currentUrl: "https://jobs.example.test/search?q=engineer",
        lastStableUrl: "https://jobs.example.test/search?q=engineer",
        stepCount: 4,
        collectedJobs: [],
        // Loaded by the stopped search this one resumes.
        visitedUrls: [
          "https://jobs.example.test/search?q=engineer&page=7",
          "https://jobs.example.test/search?q=engineer&page=8",
        ],
        phaseEvidence: {
          visibleControls: [],
          successfulInteractions: [],
          routeSignals: [],
          attemptedControls: [],
          warnings: [],
          visualFindings: [],
        },
      },
    }),
    llmClient: scripted([
      { name: "extract_jobs", args: { pageType: "search_results" } },
      {
        name: "navigate",
        args: {
          url: "https://jobs.example.test/search?location=&q=designer&sort=new",
        },
      },
      {
        name: "navigate",
        args: { url: "https://jobs.example.test/search?q=designer&sort=new" },
      },
      { name: "finish", args: { reason: "Read two results pages" } },
    ]),
    jobExtractor: { extractJobsFromPage: () => Promise.resolve([]) },
  });
  expect(result.pagesCovered).toBe(2);
});

describe("reading pages for less", () => {
  function longBoard(count: number): RawApplyPage {
    return rawPage({
      bodyText: [
        "Jobs",
        ...Array.from({ length: count }, (_, index) =>
          [
            `Platform Engineer ${index}`,
            `Employer ${index}`,
            "Manchester, United Kingdom",
            "Back end, Cloud, Developer tools",
          ].join("\n"),
        ),
      ].join("\n"),
      links: Array.from({ length: count }, (_, index) => ({
        index,
        label: `Platform Engineer ${index}`,
        href: `https://jobs.example.test/jobs/${index}`,
        target: "",
        visible: true,
        topOffset: index * 40,
      })),
    });
  }

  /** A page reader that returns the postings whose links it was handed, up to the requested limit. */
  function linkReader() {
    return vi.fn<JobExtractor["extractJobsFromPage"]>((input) => {
      const ids = [
        ...input.pageText.matchAll(
          /→ https:\/\/jobs\.example\.test\/jobs\/(\d+)/gu,
        ),
      ].map((match) => match[1] ?? "");
      return Promise.resolve(
        ids
          .filter(
            (id) =>
              !input.excludedCanonicalUrls?.includes(
                `https://jobs.example.test/jobs/${id}`,
              ),
          )
          .slice(0, input.maxJobs)
          .map((id) =>
            posting(`Platform Engineer ${id}`, `Employer ${id}`, id),
          ),
      );
    });
  }

  test("a full sixty-job response continues without splitting or duplicating listings", async () => {
    const reader = linkReader();
    const board = longBoard(60);
    board.bodyText = board.links.map(({ label }) => label).join("\n");
    const result = await runJobSearchAgent({
      hands: hands({ current: board }),
      config: config({ retainAllFound: true }),
      llmClient: scripted([
        { name: "extract_jobs", args: { pageType: "search_results" } },
        { name: "finish", args: { reason: "Read all jobs" } },
      ]),
      jobExtractor: { extractJobsFromPage: reader },
    });
    expect(result.jobs).toHaveLength(60);
    expect(reader).toHaveBeenCalledTimes(2);
    expect(reader.mock.calls[1]?.[0].pageText).toBe(
      reader.mock.calls[0]?.[0].pageText,
    );
    expect(reader.mock.calls[1]?.[0].excludedCanonicalUrls).toHaveLength(60);
  });

  test.each([false, true])(
    "keeps the first sixty postings when continuation fails (retry: %s)",
    async (retry) => {
      const page = longBoard(61);
      page.bodyText = page.links.map(({ label }) => label).join("\n");
      page.links = [];
      const postings = Array.from({ length: 61 }, (_, index) =>
        posting(
          `Platform Engineer ${index}`,
          `Employer ${index}`,
          String(index),
        ),
      );
      const firstBatch = postings.slice(0, 60);
      const reader = vi
        .fn<JobExtractor["extractJobsFromPage"]>()
        .mockResolvedValueOnce(firstBatch)
        .mockRejectedValueOnce(new Error("The continuation connection failed"))
        .mockResolvedValueOnce(postings.slice(60));
      const extract = {
        name: "extract_jobs",
        args: { pageType: "search_results" },
      };
      const model = scripted([
        extract,
        ...(retry ? [extract] : []),
        { name: "finish", args: { reason: "Finished the source read." } },
      ]);
      const answers: string[] = [];
      const onCheckpoint = vi.fn<
        (checkpoint: BrowserAgentRunCheckpoint) => Promise<void>
      >(() => Promise.resolve());
      const result = await runJobSearchAgent({
        hands: hands({ current: page }),
        config: config({ retainAllFound: true, onCheckpoint }),
        llmClient: {
          chatWithTools: (...args) => {
            const last = args[0].at(-1);
            if (last?.role === "tool") answers.push(last.content);
            return model.chatWithTools(...args);
          },
        },
        jobExtractor: { extractJobsFromPage: reader },
      });
      expect(answers[0]).toContain("Saved 60 new postings");
      expect(answers[0]).toContain(
        "1 part of this page could not be read: The continuation connection failed",
      );
      const checkpoint = onCheckpoint.mock.calls[0]?.[0];
      expect(checkpoint?.collectedJobs.map((job) => job.canonicalUrl)).toEqual(
        firstBatch.map((job) => job.canonicalUrl),
      );
      expect(checkpoint).toMatchObject({
        unreadPages: [{ url: page.url, parts: 1 }],
      });
      expect(result.jobs.map((job) => job.canonicalUrl)).toEqual(
        (retry ? postings : firstBatch).map((job) => job.canonicalUrl),
      );
      expect(result.incomplete).toBe(!retry);
      expect(reader).toHaveBeenCalledTimes(retry ? 3 : 2);
      for (const [call] of reader.mock.calls.slice(1)) {
        expect(call.excludedCanonicalUrls).toEqual(
          firstBatch.map((job) => job.canonicalUrl),
        );
      }
    },
  );

  test("only actual output truncation splits a dense part, without a two-level ceiling", async () => {
    const reader = linkReader();
    let cutoffs = 0;
    const extractor: JobExtractor = {
      extractJobsFromPage: (input) => {
        const links = [
          ...input.pageText.matchAll(
            /→ https:\/\/jobs\.example\.test\/jobs\/\d+/gu,
          ),
        ];
        if (links.length > 10) {
          cutoffs += 1;
          return Promise.reject(new ModelOutputLimitError());
        }
        return reader(input);
      },
    };
    const result = await runJobSearchAgent({
      hands: hands({ current: longBoard(40) }),
      config: config({ retainAllFound: true }),
      llmClient: scripted([
        { name: "extract_jobs", args: { pageType: "search_results" } },
        { name: "finish", args: { reason: "Read all jobs" } },
      ]),
      jobExtractor: extractor,
    });
    expect(result.jobs).toHaveLength(40);
    expect(cutoffs).toBeGreaterThan(3);
  });

  test("a long results page is read in parts, so listings past the first batch are read", async () => {
    const reader = linkReader();
    const result = await runJobSearchAgent({
      hands: hands({ current: longBoard(80) }),
      config: config({ retainAllFound: true }),
      llmClient: scripted([
        { name: "extract_jobs", args: { pageType: "search_results" } },
        { name: "finish", args: { reason: "Read the board." } },
      ]),
      jobExtractor: { extractJobsFromPage: reader },
    });
    expect(result.jobs).toHaveLength(80);
    expect(reader.mock.calls.length).toBeGreaterThan(1);
    for (const [call] of reader.mock.calls) {
      expect(call.pageText.length).toBeLessThan(48_000);
      expect(call.maxJobs).toBe(60);
    }
  });

  test("a silent part retries once without dropping successful siblings", async () => {
    vi.useFakeTimers();
    try {
      const reader = linkReader();
      let slowSignal: AbortSignal | undefined;
      let slowText = "";
      let attempts = 0;
      const wrapped = vi.fn<JobExtractor["extractJobsFromPage"]>((input) => {
        if (
          !slowText &&
          input.pageText.includes("→ https://jobs.example.test/jobs/0\n")
        )
          slowText = input.pageText;
        if (input.pageText === slowText) {
          attempts += 1;
          if (attempts === 1) {
            slowSignal = input.signal;
            return new Promise(() => undefined);
          }
        }
        return reader(input);
      });
      const answers: string[] = [];
      const model = scripted([
        { name: "extract_jobs", args: { pageType: "search_results" } },
        { name: "extract_jobs", args: { pageType: "search_results" } },
        { name: "finish", args: { reason: "All parts read." } },
      ]);
      const running = runJobSearchAgent({
        hands: hands({ current: longBoard(45) }),
        config: config({ retainAllFound: true }),
        jobExtractor: { extractJobsFromPage: wrapped },
        llmClient: {
          chatWithTools: (messages, tools, options) => {
            const last = messages.at(-1);
            if (last?.role === "tool") answers.push(last.content);
            return model.chatWithTools(messages, tools, options);
          },
        },
      });
      await vi.advanceTimersByTimeAsync(360_001);
      const result = await running;
      expect(slowSignal?.aborted).toBe(true);
      expect(result.jobs).toHaveLength(45);
      expect(attempts).toBe(2);
      expect(
        answers.some((answer) =>
          answer.includes("could not be read this time"),
        ),
      ).toBe(false);
      const counts = new Map<string, number>();
      for (const [call] of wrapped.mock.calls)
        counts.set(call.pageText, (counts.get(call.pageText) ?? 0) + 1);
      for (const [text, count] of counts)
        expect(count).toBe(text === slowText ? 2 : 1);
      expect(result.incomplete).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  test("reading an unchanged page again costs no page read and says so", async () => {
    const reader = linkReader();
    const answers: string[] = [];
    let turn = 0;
    const turns = [
      { name: "extract_jobs", args: { pageType: "search_results" } },
      { name: "extract_jobs", args: { pageType: "search_results" } },
      { name: "finish", args: { reason: "Done." } },
    ];
    await runJobSearchAgent({
      hands: hands({ current: longBoard(20) }),
      config: config(),
      llmClient: {
        chatWithTools: (messages) => {
          const last = messages.at(-1);
          if (last?.role === "tool") answers.push(last.content);
          const next = turns[Math.min(turn, turns.length - 1)];
          turn += 1;
          return Promise.resolve({
            toolCalls: [
              {
                id: `call_${turn}`,
                type: "function" as const,
                function: {
                  name: next.name,
                  arguments: JSON.stringify(next.args),
                },
              },
            ],
          });
        },
      },
      jobExtractor: { extractJobsFromPage: reader },
    });
    const firstReads = reader.mock.calls.length;
    expect(firstReads).toBeGreaterThan(0);
    expect(answers[1]).toContain("20 on this page were already saved");
    expect(answers[1]).toContain("have not changed");
    // No extra reads were made for the second, identical page.
    expect(reader.mock.calls.length).toBe(firstReads);
  });

  test("a repeated or malformed rejection is set aside, not a refused page read", async () => {
    const reader = linkReader();
    const result = await runJobSearchAgent({
      hands: hands({ current: longBoard(3) }),
      config: config(),
      llmClient: scripted([
        {
          name: "extract_jobs",
          args: {
            pageType: "search_results",
            rejected: [
              {
                url: "https://jobs.example.test/jobs/0",
                category: "place",
                reason: "On-site elsewhere.",
              },
              {
                url: "https://jobs.example.test/jobs/0",
                category: "place",
                reason: "On-site elsewhere.",
              },
              {
                url: "https://jobs.example.test/jobs/1",
                category: "nonsense",
                reason: "?",
              },
            ],
          },
        },
        { name: "finish", args: { reason: "Done." } },
      ]),
      jobExtractor: { extractJobsFromPage: reader },
    });
    expect(reader).toHaveBeenCalled();
    expect(result.jobs).toHaveLength(3);
    expect(
      result.jobs.find((job) => job.sourceJobId === "0")?.searchRejection
        ?.category,
    ).toBe("place");
    expect(
      result.jobs.find((job) => job.sourceJobId === "1")?.searchRejection,
    ).toBeFalsy();
  });

  test("the page reader gets the goals and its rejections are kept unless the model decided", async () => {
    const reader = vi.fn<JobExtractor["extractJobsFromPage"]>((input) => {
      expect(JSON.parse(input.selectionContext ?? "{}")).toMatchObject({
        targetRoles: ["Platform Engineer"],
      });
      return Promise.resolve([
        {
          ...posting("Platform Engineer 0", "Employer 0", "0"),
          searchRejection: { category: "place" as const, reason: "US only." },
        },
        {
          ...posting("Platform Engineer 1", "Employer 1", "1"),
          searchRejection: { category: "role" as const, reason: "Sales role." },
        },
        posting("Platform Engineer 2", "Employer 2", "2"),
      ]);
    });
    const result = await runJobSearchAgent({
      hands: hands({ current: longBoard(3) }),
      config: config(),
      llmClient: scripted([
        {
          name: "extract_jobs",
          args: {
            pageType: "search_results",
            rejected: [
              {
                url: "https://jobs.example.test/jobs/1",
                category: "place",
                reason: "Office in Leeds.",
              },
            ],
          },
        },
        { name: "finish", args: { reason: "Done." } },
      ]),
      jobExtractor: { extractJobsFromPage: reader },
    });
    const byId = new Map(result.jobs.map((job) => [job.sourceJobId, job]));
    expect(byId.get("0")?.searchRejection).toEqual({
      category: "place",
      reason: "US only.",
    });
    expect(byId.get("1")?.searchRejection).toEqual({
      category: "place",
      reason: "Office in Leeds.",
    });
    expect(byId.get("2")?.searchRejection).toBeFalsy();
  });

  test("a page that has not drawn yet is looked at again before the model sees it", async () => {
    const pages = { current: rawPage({ bodyText: "", actions: [] }) };
    const liveHands = hands(pages);
    let waits = 0;
    liveHands.wait = () => {
      waits += 1;
      if (waits === 2) pages.current = longBoard(2);
      return Promise.resolve();
    };
    let opening = "";
    await runJobSearchAgent({
      hands: liveHands,
      config: config(),
      llmClient: {
        chatWithTools: (messages) => {
          opening ||= messages.map((message) => message.content).join("\n");
          return Promise.resolve({
            toolCalls: [
              {
                id: "call_finish",
                type: "function" as const,
                function: {
                  name: "finish",
                  arguments: JSON.stringify({ reason: "Done." }),
                },
              },
            ],
          });
        },
      },
      jobExtractor: extractor,
    });
    expect(waits).toBe(2);
    expect(opening).toContain("https://jobs.example.test/jobs/1");
    expect(opening).toContain(
      "The page you landed on is shown below; work from it.",
    );
    expect(opening).not.toContain("Begin by looking at the page.");
  });

  test("a scroll that changes nothing is answered without the page again", async () => {
    const answers: string[] = [];
    let turn = 0;
    await runJobSearchAgent({
      hands: hands({ current: longBoard(5) }),
      config: config(),
      llmClient: {
        chatWithTools: (messages) => {
          const last = messages.at(-1);
          if (last?.role === "tool") answers.push(last.content);
          turn += 1;
          const name = turn <= 2 ? "scroll" : "finish";
          return Promise.resolve({
            toolCalls: [
              {
                id: `call_${turn}`,
                type: "function" as const,
                function: {
                  name,
                  arguments: JSON.stringify(
                    name === "scroll"
                      ? { direction: "down" }
                      : { reason: "Done." },
                  ),
                },
              },
            ],
          });
        },
      },
      jobExtractor: extractor,
    });
    expect(answers[0]).toContain("Scrolled down.");
    expect(answers[0]).toContain("same address, links and text");
    expect(answers[0]).not.toContain("Links:");
  });
});

test.each(["prepare_saved_sign_in", "fill_saved_credentials"])(
  "%s uses the same configured autofill and leaves the selected-login path available",
  async (name) => {
    const pages = {
      current: rawPage({ url: "https://jobs.example.test/login" }),
    };
    const liveHands = hands(pages);
    liveHands.prepareBrowserCredentials = vi.fn(() => Promise.resolve(true));
    const prepare = vi.fn(() => {
      pages.current = rawPage({ title: "Choose a login" });
      return Promise.resolve(false);
    });
    const selected = vi.fn(() => {
      pages.current = rawPage({
        url: "https://jobs.example.test/continue",
        actions: [
          {
            index: 8,
            label: "Continue sign-in",
            visible: true,
            disabled: false,
          },
        ],
      });
      return Promise.resolve(true);
    });
    liveHands.fillSavedCredential = selected;
    const client = scripted([
      { name },
      { name: "fill_saved_login", args: { ref: "c2", credentialId: "chosen" } },
      { name: "click", args: { ref: "a8" } },
      { name: "finish", args: { reason: "Read the listings." } },
    ]);
    const answers: string[] = [];
    await runJobSearchAgent({
      hands: liveHands,
      config: config({ prepareBrowserCredentials: prepare }),
      llmClient: {
        chatWithTools: (...args) => {
          const last = args[0].at(-1);
          if (last?.role === "tool") answers.push(last.content);
          return client.chatWithTools(...args);
        },
      },
      jobExtractor: extractor,
    });
    expect(prepare).toHaveBeenCalledExactlyOnceWith(
      "https://jobs.example.test/login",
    );
    expect(liveHands.prepareBrowserCredentials).not.toHaveBeenCalled();
    expect(answers[0]).toContain("list_saved_logins");
    expect(answers[0]).toContain("Choose a login");
    expect(selected).toHaveBeenCalledExactlyOnceWith("c2", "chosen");
    expect(answers[1]).toContain("search_view_");
    expect(answers[1]).toContain("Continue sign-in");
    expect(answers[2]).toContain('Pressed "Continue sign-in"');
  },
);

test("Search reports vault failures without forwarding private browser diagnostics", async () => {
  const liveHands = hands({ current: rawPage() });
  const fail = () => Promise.reject(new Error("private vault diagnostic"));
  liveHands.fillSavedCredential = fail;
  liveHands.fillAccountDraft = fail;
  liveHands.generateAccountCredential = fail;
  const args = { ref: "c2", credentialId: "chosen" };
  const client = scripted([
    { name: "prepare_saved_sign_in" },
    { name: "fill_saved_login", args },
    { name: "fill_account_draft", args },
    {
      name: "generate_account_login",
      args: { username: "alex@example.test", passwordRefs: ["c2"] },
    },
    { name: "finish", args: { reason: "Vault unavailable." } },
  ]);
  const answers: string[] = [];
  const result = await runJobSearchAgent({
    hands: liveHands,
    config: config({ prepareBrowserCredentials: fail }),
    llmClient: {
      chatWithTools: (...input) => {
        const last = input[0].at(-1);
        if (last?.role === "tool") answers.push(last.content);
        return client.chatWithTools(...input);
      },
    },
    jobExtractor: extractor,
  });
  expect(answers).toHaveLength(4);
  for (const answer of answers) expect(answer).toContain("The vault could not");
  expect(JSON.stringify([answers, result])).not.toContain(
    "private vault diagnostic",
  );
});

test("search does not replay vault credentials before a model decision or expose passwords", async () => {
  const pages = {
    current: rawPage({
      url: "https://jobs.example.test/login",
      title: "Sign in",
      bodyText: "Sign in to see jobs",
      actions: [
        {
          index: 0,
          label: "Sign in",
          visible: true,
          disabled: false,
          submitsForm: true,
          formMethod: "POST",
          formAction: "https://jobs.example.test/session",
        },
      ],
      controls: [
        {
          index: 0,
          tagName: "input",
          inputType: "password",
          role: "",
          id: "password",
          name: "password",
          label: "Password",
          groupLabel: "",
          placeholder: "",
          autocomplete: "current-password",
          required: true,
          invalid: false,
          validationMessage: "",
          disabled: false,
          readOnly: false,
          visible: true,
          value: "",
          checked: false,
          multiple: false,
          options: [],
          selectedOptionLabel: "",
        },
      ],
    }),
  };
  const prepare = vi.fn(() => {
    pages.current.controls[0].value = "synthetic-vault-secret";
    return Promise.resolve(true);
  });
  let request = "";
  const client = scripted([
    {
      name: "finish",
      args: {
        reason: "The saved login attempt still needs an MFA code.",
        needsPerson: true,
        blockedBy: "sign_in",
      },
    },
  ]);
  const result = await runJobSearchAgent({
    hands: hands(pages),
    config: config({
      browserPermissions: {
        signIn: true,
        googleSignIn: false,
        createAccounts: true,
        solveCaptchas: true,
      },
      prepareBrowserCredentials: prepare,
    }),
    llmClient: {
      chatWithTools: async (...args) => {
        expect(prepare).not.toHaveBeenCalled();
        request = JSON.stringify(args[0]);
        return client.chatWithTools(...args);
      },
    },
    jobExtractor: extractor,
  });
  expect(result.accessBlockerReason).toBe("auth_required");
  expect(result.parkedPageUrl).toBe(pages.current.url);
  expect(request).not.toContain("synthetic-vault-secret");
});

test("ordinary browser searches record a clean model finish as complete, beyond legacy step and no-progress settings", async () => {
  const result = await runJobSearchAgent({
    hands: hands({ current: rawPage() }),
    config: config({ maxSteps: 1, runControl: { noProgressStepLimit: 1 } }),
    llmClient: scripted([
      { name: "observe" },
      { name: "observe" },
      { name: "observe" },
      { name: "extract_jobs", args: { pageType: "search_results" } },
      { name: "finish", args: { reason: "Every observed results page read." } },
    ]),
    jobExtractor: extractor,
  });
  expect(result.incomplete).toBe(false);
  expect(result.phaseCompletionMode).toBe("structured_finish");
  expect(result.steps).toBe(5);
});

test("a listing read keeps its identity and distinguishes an unavailable vacancy from a sub-index", async () => {
  const requestedListing = {
    url: "https://jobs.example.test/one",
    title: "Platform Engineer",
    text: "Employer's vacancy card",
  };
  const run = config({ requestedListing, retainAllFound: true });
  const prompt = createJobSearchPrompts(run);
  expect(prompt.user).toContain(JSON.stringify(requestedListing));
  expect(prompt.system).toContain("main jobs index or search home");
  expect(prompt.system).toContain("leave listingIndexUrl unset");
  expect(prompt.system).toContain("only for a distinct sub-index");
  expect(prompt.system).not.toContain("find a broad pool");
  expect(prompt.system).toMatch(/needsPerson:\s*false/u);
  expect(prompt.system).toMatch(/apply button|sign-in|profile/iu);
  expect(
    (
      JSON.parse(buildExtractionSelectionContext(run, [])) as {
        requestedListing: typeof requestedListing;
      }
    ).requestedListing,
  ).toEqual(requestedListing);

  const client = scripted([
    {
      name: "save_jobs_from_data",
      args: {
        jobs: [
          {
            canonicalUrl: requestedListing.url,
            title: requestedListing.title,
            description: requestedListing.text,
            company: "Company not stated",
            location: "Location not stated",
            fullPostingText: false,
            closedReason: "The board says this vacancy is unavailable.",
          },
        ],
      },
    },
    { name: "finish", args: { reason: "Recorded the unavailable vacancy." } },
  ]);
  const chatWithTools = vi.fn(client.chatWithTools);
  const result = await runJobSearchAgent({
    hands: hands({
      current: rawPage({
        url: "https://jobs.example.test/jobs?notice=unavailable#role",
        bodyText: "This vacancy is unavailable. Browse open jobs.",
      }),
    }),
    config: run,
    llmClient: { chatWithTools },
    jobExtractor: extractor,
  });
  const finish = chatWithTools.mock.calls[0]?.[1].find(
    (tool) => tool.function.name === "finish",
  );
  expect(finish?.function.parameters).toMatchObject({
    properties: {
      listingIndexUrl: {
        description: LISTING_INDEX_GUIDANCE,
      },
    },
  });
  expect(result.listingIndexUrl).toBeUndefined();
  expect(result.jobs).toEqual([
    expect.objectContaining({
      canonicalUrl: requestedListing.url,
      searchRejection: {
        category: "closed",
        reason: "The board says this vacancy is unavailable.",
      },
    }),
  ]);
});

test("a detail extraction keeps the model's vacancy text instead of replacing it with landed page chrome", async () => {
  const pages = {
    current: rawPage({
      bodyText: "Board chrome. Blog article. Another company's posting.",
    }),
  };
  const result = await runJobSearchAgent({
    hands: hands(pages),
    config: config({
      requestedListing: {
        url: "https://jobs.example.test/one",
        title: "Platform Engineer",
        text: "One card",
      },
    }),
    llmClient: scripted([
      { name: "extract_jobs", args: { pageType: "job_detail" } },
      { name: "finish", args: { reason: "Read this listing." } },
    ]),
    jobExtractor: {
      extractJobsFromPage: () =>
        Promise.resolve([
          JobPostingSchema.parse({
            source: "target_site",
            canonicalUrl: "https://jobs.example.test/one",
            sourceJobId: "one",
            title: "Platform Engineer",
            company: "Requested Employer",
            location: "Europe",
            description: "Only the requested vacancy's full description.",
            salaryText: null,
            applyPath: "unknown",
            easyApplyEligible: false,
            discoveredAt: "2026-11-06T00:00:00Z",
          }),
        ]),
    },
  });
  expect(result.jobs[0]?.description).toBe(
    "Only the requested vacancy's full description.",
  );
  expect(result.jobs[0]?.canonicalUrl).toBe("https://jobs.example.test/one");
});

test("the search model can save complete listings read from JSON without rendered cards", async () => {
  const pages = {
    current: rawPage({
      bodyText: "This site exposes a public jobs API.",
      actions: [],
    }),
  };
  const jobs = Array.from({ length: 20 }, (_, index) => ({
    canonicalUrl: `https://jobs.example.test/job/${index}`,
    title: `Platform Engineer ${index}`,
    company: "Synthetic Employer",
    location: "Europe",
    description:
      `Unique listing ${index}. ` + "Full requirements. ".repeat(1500),
    fullPostingText: true,
    salaryText: "€27,000–€28,000 gross annually",
    responsibilities: ["Maintain the synthetic reports."],
  }));
  const page = {
    url: () => pages.current.url!,
    context: () => ({
      request: {
        get: vi.fn(() =>
          Promise.resolve({
            text: () => Promise.resolve(JSON.stringify({ jobs })),
            status: () => 200,
            statusText: () => "OK",
            headers: () => ({ "content-type": "application/json" }),
            ok: () => true,
            dispose: () => Promise.resolve(),
          }),
        ),
      },
    }),
  } as unknown as Page;
  const extractor = { extractJobsFromPage: vi.fn(() => Promise.resolve([])) };
  const onCheckpoint = vi.fn();
  const client = scripted([
    {
      name: "read_page_api",
      args: {
        url: "https://jobs.example.test/api/search",
        reason: "The page links its public jobs API",
      },
    },
    { name: "save_jobs_from_data", args: { jobs } },
    { name: "finish", args: { reason: "Read all jobs in the public API." } },
  ]);
  let readResponse = "";
  const result = await runJobSearchAgent({
    hands: hands(pages),
    page,
    config: config({ onCheckpoint }),
    llmClient: {
      chatWithTools: async (...args) => {
        readResponse += JSON.stringify(args[0]);
        return client.chatWithTools(...args);
      },
    },
    jobExtractor: extractor,
  });
  expect(result.jobs).toHaveLength(20);
  expect(result.jobs.map((job) => job.description)).toEqual(
    jobs.map((job) => job.description.trim()),
  );
  expect(result.jobs[0]).toMatchObject({
    salaryText: jobs[0].salaryText,
    responsibilities: jobs[0].responsibilities,
  });
  expect(readResponse).toContain("Unique listing 19");
  expect(onCheckpoint).toHaveBeenCalled();
  expect(extractor.extractJobsFromPage).not.toHaveBeenCalled();
});

test("search offers vault preparation and completes the observed Google sign-in path", async () => {
  const email = "synthetic@example.test";
  const pages = {
    current: rawPage({
      bodyText: "Sign in to read jobs",
      actions: [
        {
          index: 0,
          label: "Sign in with Google",
          visible: true,
          disabled: false,
          submitsForm: false,
        },
      ],
    }),
  };
  const liveHands = hands(pages);
  const prepare = vi.fn(() => Promise.resolve(false));
  let signInStep = 0;
  const click = vi.fn(() => {
    signInStep++;
    pages.current =
      signInStep === 1
        ? rawPage({
            url: "https://accounts.google.com/v3/signin/accountchooser",
            bodyText: "Choose an account",
            actions: [
              {
                index: 0,
                label: email,
                visible: true,
                disabled: false,
                submitsForm: false,
              },
            ],
          })
        : signInStep === 2
          ? rawPage({
              url: "https://accounts.google.com/signin/oauth/consent",
              bodyText: `${email} \uFFFD Share your name and email`,
              actions: [
                {
                  index: 0,
                  label: "Continue",
                  visible: true,
                  disabled: false,
                  submitsForm: false,
                },
              ],
            })
          : rawPage({
              url: "https://jobs.example.test/signed-in",
              bodyText: "Platform Engineer. Complete vacancy duties.",
              actions: [],
            });
    return Promise.resolve({
      ok: true as const,
      observedValue: "Sign-in step completed",
    });
  });
  liveHands.clickElement = click;
  liveHands.readAccountFlowEntry = () =>
    Promise.resolve([
      "https://accounts.google.com/o/oauth2/v2/auth?scope=openid+email+profile",
    ]);
  const client = scripted([
    { name: "prepare_saved_sign_in" },
    { name: "click", args: { ref: "a0" } },
    { name: "click", args: { ref: "a0" } },
    { name: "click", args: { ref: "a0" } },
    {
      name: "finish",
      args: { reason: "Google account selected; the source can now be read." },
    },
  ]);
  const toolNames = new Set<string>();
  await runJobSearchAgent({
    hands: liveHands,
    config: config({
      readIntendedAccountEmail: () => email,
      prepareBrowserCredentials: prepare,
      browserPermissions: {
        signIn: true,
        googleSignIn: true,
        createAccounts: true,
        solveCaptchas: true,
      },
    }),
    llmClient: {
      chatWithTools: (...args) => {
        for (const tool of args[1]) toolNames.add(tool.function.name);
        return client.chatWithTools(...args);
      },
    },
    jobExtractor: { extractJobsFromPage: () => Promise.resolve([]) },
  });
  expect(toolNames.has("prepare_saved_sign_in")).toBe(true);
  expect(prepare).toHaveBeenCalled();
  expect(click).toHaveBeenCalledTimes(3);
  expect(pages.current.url).toBe("https://jobs.example.test/signed-in");
});

test("an infinite-scroll page reads only the cards this run has not saved yet", async () => {
  const card = (id: string, title: string) =>
    `[Page item ${id}]\n${title} → https://jobs.example.test/jobs/j${id}\nNorthwind · Manchester\n[End page item ${id}]`;
  const pages = {
    current: rawPage({ bodyText: card("1", "Platform Engineer") }),
  };
  const page = hands(pages);
  page.scroll = () => {
    pages.current = rawPage({
      bodyText: [
        card("1", "Platform Engineer"),
        card("2", "Data Engineer"),
      ].join("\n"),
    });
    return Promise.resolve({ ok: true, observedValue: "down" });
  };
  const read: string[] = [];
  const result = await runJobSearchAgent({
    hands: page,
    config: config({ inventoryOnly: true }),
    llmClient: scripted([
      { name: "extract_jobs", args: { pageType: "search_results" } },
      { name: "scroll", args: { direction: "down" } },
      { name: "extract_jobs", args: { pageType: "search_results" } },
      {
        name: "finish",
        args: { reason: "Read every card.", coverageComplete: true },
      },
    ]),
    jobExtractor: {
      extractJobsFromPage: ({ pageText }) => {
        read.push(pageText);
        return Promise.resolve(
          [
            posting("Platform Engineer", "Northwind", "j1"),
            posting("Data Engineer", "Northwind", "j2"),
          ].filter((job) => pageText.includes(job.canonicalUrl)),
        );
      },
    },
  });
  expect(result.jobs.map((job) => job.sourceJobId).sort()).toEqual([
    "j1",
    "j2",
  ]);
  // The second read is the new card alone.
  expect(read.at(-1)).toContain("jobs/j2");
  expect(read.at(-1)).not.toContain("jobs/j1");
});

test("browser collection is told where the person lives, may work and would move, in a prefix every site shares", () => {
  // Saved places say only Europe; the person may also work in the US and
  // remotely from home, and would move to two named countries.
  const person = (siteLabel: string, inventoryOnly: boolean) =>
    config({
      inventoryOnly,
      userProfile: CandidateProfileSchema.parse({
        ...config().userProfile,
        currentLocation: "Prishtina, Kosovo",
        currentCity: "Prishtina",
        currentCountry: "Kosovo",
        workEligibility: {
          authorizedWorkCountries: ["Kosovo", "United States", "Spain"],
          requiresVisaSponsorship: false,
          willingToRelocate: true,
          preferredRelocationRegions: ["Spain", "Portugal"],
          remoteEligible: true,
        },
      }),
      searchPreferences: {
        targetRoles: ["Software Engineer"],
        locations: ["Europe"],
        workModes: ["remote", "hybrid"],
      },
      promptContext: {
        siteLabel,
        siteInstructions: [`On ${siteLabel}, use the location box.`],
      },
    });
  for (const inventoryOnly of [true, false]) {
    const first = createJobSearchPrompts(person("Built In", inventoryOnly));
    const second = createJobSearchPrompts(
      person("Working Nomads", inventoryOnly),
    );
    const facts = JSON.stringify({
      location: "Prishtina, Kosovo",
      currentCity: "Prishtina",
      currentRegion: null,
      currentCountry: "Kosovo",
      // An empty own-words rule is left out of the shared prefix.
      workEligibility: workEligibilityForModel(
        person("x", inventoryOnly).userProfile.workEligibility,
      ),
    });
    expect(first.system).toContain(facts);
    expect(facts).toContain(
      '"authorizedWorkCountries":["Kosovo","United States","Spain"]',
    );
    expect(facts).toContain(
      '"preferredRelocationRegions":["Spain","Portugal"]',
    );
    expect(facts).toContain('"remoteEligible":true');
    const marker = "\nThis site: ";
    const firstPrefix = inventoryOnly
      ? first.system
      : first.system.split(marker)[0];
    const secondPrefix = inventoryOnly
      ? second.system
      : second.system.split(marker)[0];
    expect(firstPrefix).toBe(secondPrefix);
    expect(firstPrefix).toContain(facts);
    expect(firstPrefix).not.toContain("Built In");
    const siteContext = inventoryOnly
      ? first.user
      : first.system.split(marker)[1];
    expect(siteContext).toContain("Built In.");
    expect(siteContext).toContain("On Built In, use the location box.");
  }
  const inventory = createJobSearchPrompts(person("Built In", true)).system;
  expect(inventory).toContain("also outside their saved locations");
  expect(inventory).toContain('"locations":["Europe"]');
});

test("browser listing reads share their system prompt across postings and sites", () => {
  const first = config({
    promptContext: {
      siteLabel: "One",
      siteInstructions: ["Use the One portal."],
    },
    requestedListing: {
      url: "https://one.example/posting",
      title: "Developer",
      text: "One Employer",
    },
  });
  const second = config({
    promptContext: { siteLabel: "Two" },
    requestedListing: {
      url: "https://two.example/posting",
      title: "Designer",
      text: "Two Employer",
    },
  });
  const firstPrompt = createJobSearchPrompts(first);
  const secondPrompt = createJobSearchPrompts(second);
  expect(firstPrompt.system).toBe(secondPrompt.system);
  expect(firstPrompt.user).toContain(JSON.stringify(first.requestedListing));
  expect(firstPrompt.user).toContain("This site: One.\nUse the One portal.");
  expect(secondPrompt.user).toContain(JSON.stringify(second.requestedListing));
});

test("a restarted browser collection is told where the interrupted one had got to", () => {
  const fresh = createJobSearchPrompts(config({ inventoryOnly: true }));
  expect(fresh.user).not.toContain("interrupted");
  const resumed = createJobSearchPrompts(
    config({
      inventoryOnly: true,
      startingUrls: [
        "https://jobs.example.test/jobs?page=3",
        "https://jobs.example.test/jobs",
      ],
      resumeCheckpoint: {
        revision: 0,
        savedAt: "2026-11-27T03:11:00.000Z",
        currentUrl: "https://jobs.example.test/jobs?page=3",
        lastStableUrl: "https://jobs.example.test/jobs?page=3",
        stepCount: 9,
        collectedJobs: [],
        collectedEarlier: 57,
        remainingWork: ["Continue at the observed next URL ?page=4"],
        visitedUrls: [
          "https://jobs.example.test/jobs",
          "https://jobs.example.test/jobs?page=2",
          "https://jobs.example.test/jobs?page=3",
        ],
        phaseEvidence: SourceDebugPhaseEvidenceSchema.parse({}),
      },
    }),
  );
  expect(resumed.user).toContain(
    "Start at these observed source URLs:\nhttps://jobs.example.test/jobs?page=3\nhttps://jobs.example.test/jobs",
  );
  expect(resumed.user).toContain("had collected 57 listing cards");
  expect(resumed.user).toContain("Continue at the observed next URL ?page=4");
  expect(resumed.user).toContain(
    "It had reached https://jobs.example.test/jobs?page=3, where this run starts.",
  );
  expect(resumed.user).toContain(
    "Pages it had opened, in order (opening a page does not mean its cards were collected):\nhttps://jobs.example.test/jobs\nhttps://jobs.example.test/jobs?page=2",
  );
  // The resume facts follow the stable system prompt, which stays cacheable.
  expect(resumed.system).toBe(fresh.system);
});

test("browser listing reads share one conversationKey and stable site prefix per site, distinct across sites and modes", async () => {
  const captureRun = async (overrides: Partial<AgentConfig>) => {
    const calls: Array<{
      messages: Parameters<LLMClient["chatWithTools"]>[0];
      options: Parameters<LLMClient["chatWithTools"]>[2];
    }> = [];
    const llmClient: LLMClient = {
      chatWithTools: (messages, _tools, options) => {
        calls.push({ messages, options });
        return Promise.resolve({
          toolCalls: [
            {
              id: "finish_1",
              type: "function",
              function: {
                name: "finish",
                arguments: JSON.stringify({
                  reason: "Read listing.",
                  needsPerson: false,
                }),
              },
            },
          ],
        });
      },
    };
    const runConfig = config(overrides);
    await runJobSearchAgent({
      hands: hands({
        current: rawPage({
          url: runConfig.startingUrls[0] ?? "https://jobs.example.test/jobs/1",
          bodyText: "Role description body.",
        }),
      }),
      config: runConfig,
      llmClient,
      jobExtractor: { extractJobsFromPage: () => Promise.resolve([]) },
    });
    return calls[0];
  };

  const siteInstructions = [
    "Read the supplied vacancy in full.",
    "Preserve its complete text.",
  ];
  const listingA1 = await captureRun({
    startingUrls: ["https://site-a.example.test/jobs/101"],
    promptContext: { siteLabel: "Site A", siteInstructions },
    requestedListing: {
      url: "https://site-a.example.test/jobs/101",
      title: "Backend Engineer",
      text: "Acme — Backend Engineer",
    },
  });
  const listingA2 = await captureRun({
    startingUrls: ["https://site-a.example.test/jobs/102"],
    promptContext: { siteLabel: "Site A", siteInstructions },
    requestedListing: {
      url: "https://site-a.example.test/jobs/102",
      title: "Platform Engineer",
      text: "Beta — Platform Engineer",
    },
  });
  const listingB1 = await captureRun({
    startingUrls: ["https://site-b.example.test/jobs/201"],
    promptContext: { siteLabel: "Site B", siteInstructions },
    requestedListing: {
      url: "https://site-b.example.test/jobs/201",
      title: "Frontend Engineer",
      text: "Gamma — Frontend Engineer",
    },
  });
  const inventoryA = await captureRun({
    inventoryOnly: true,
    startingUrls: ["https://site-a.example.test/jobs"],
    promptContext: { siteLabel: "Site A" },
  });
  const inventoryB = await captureRun({
    inventoryOnly: true,
    startingUrls: ["https://site-b.example.test/jobs"],
    promptContext: { siteLabel: "Site B" },
  });
  const sourceCheckA = await captureRun({
    startingUrls: ["https://site-a.example.test/jobs"],
    promptContext: {
      siteLabel: "Site A",
      taskPacket: {
        phase: "search_filter_probe",
        phaseGoal: "Check controls",
        knownFacts: [],
        avoidStrategyFingerprints: [],
        successCriteria: [],
        stopConditions: [],
      },
    },
  });
  const sourceCheckB = await captureRun({
    startingUrls: ["https://site-b.example.test/jobs"],
    promptContext: {
      siteLabel: "Site B",
      taskPacket: {
        phase: "search_filter_probe",
        phaseGoal: "Check controls",
        knownFacts: [],
        avoidStrategyFingerprints: [],
        successCriteria: [],
        stopConditions: [],
      },
    },
  });

  // Same-site browser listing reads share one sticky session key.
  expect(listingA1.options?.conversationKey).toBe(
    listingA2.options?.conversationKey,
  );
  expect(listingA1.options?.conversationKey).toContain("Site A");
  // Different sites and non-listing modes stay distinct so concurrent runs do not evict each other.
  expect(listingA1.options?.conversationKey).not.toBe(
    listingB1.options?.conversationKey,
  );
  expect(inventoryA.options?.conversationKey).not.toBe(
    inventoryB.options?.conversationKey,
  );
  expect(inventoryA.options?.conversationKey).not.toBe(
    listingA1.options?.conversationKey,
  );
  expect(sourceCheckA.options?.conversationKey).not.toBe(
    sourceCheckB.options?.conversationKey,
  );

  // Opening messages for same-site listings are identical through system, mailbox facts,
  // reusableIndex note, and site instructions before the per-listing request appears.
  const firstDiffIndex = listingA1.messages.findIndex(
    (message, index) => message.content !== listingA2.messages[index]?.content,
  );
  expect(firstDiffIndex).toBeGreaterThanOrEqual(4);
  const sharedOpening = listingA1.messages
    .slice(0, firstDiffIndex)
    .map((message) => message.content)
    .join("\n");
  expect(sharedOpening).toContain("This site: Site A.");
  expect(sharedOpening).toContain("Read the supplied vacancy in full.");
  expect(sharedOpening).not.toContain("jobs/101");
  expect(
    listingA1.options?.stableLeadBreakpoints?.length,
  ).toBeGreaterThanOrEqual(2);
  expect(listingA1.options?.stableLeadBreakpoints?.at(-1)).toContain(
    "This site: Site A.",
  );

  // Selection context for requestedListing leads with purpose + sourceInstructions before requestedListing.
  const selectionContext = buildExtractionSelectionContext(
    config({
      promptContext: { siteLabel: "Site A", siteInstructions },
      requestedListing: {
        url: "https://site-a.example.test/jobs/101",
        title: "Backend Engineer",
        text: "Acme — Backend Engineer",
      },
    }),
    [],
  );
  expect(selectionContext.indexOf('"purpose"')).toBeLessThan(
    selectionContext.indexOf('"sourceInstructions"'),
  );
  expect(selectionContext.indexOf('"sourceInstructions"')).toBeLessThan(
    selectionContext.indexOf('"requestedListing"'),
  );
});

test("Thorough prompts prioritize Next page, postedWithin, and paywall-vs-directory distinction ahead of inventory narrative", () => {
  const thoroughWeek = createJobSearchPrompts(
    config({
      inventoryOnly: true,
      promptContext: {
        siteLabel: "LongBoard",
        searchRequest: {
          intent: "",
          breadth: "wide",
          depth: "thorough",
          postedWithin: "week",
          freshness: "recent",
          sourceIds: ["longboard"],
        },
      },
      resumeCheckpoint: {
        revision: 1,
        savedAt: "2026-11-30T10:00:00Z",
        currentUrl: "https://board.example/jobs?page=4",
        lastStableUrl: "https://board.example/jobs?page=4",
        stepCount: 8,
        collectedJobs: [],
        collectedEarlier: 80,
        remainingWork: ["Next page link: https://board.example/jobs?page=5"],
        visitedUrls: [
          "https://board.example/jobs?page=1",
          "https://board.example/jobs?page=2",
        ],
        phaseEvidence: SourceDebugPhaseEvidenceSchema.parse({}),
      },
    }),
  );

  // Thorough system prompt places Next page, postedWithin, and paywall vs long directory ahead of general inventory narrative.
  const nextPageIdx = thoroughWeek.system.indexOf(
    "most recently observed Next page",
  );
  const postedWithinIdx = thoroughWeek.system.indexOf("postedWithin: week");
  const paywallIdx = thoroughWeek.system.indexOf(
    "Distinguish a real paid paywall",
  );
  const narrativeIdx = thoroughWeek.system.indexOf(
    "Collect genuine vacancy cards from the job site",
  );
  expect(nextPageIdx).toBeGreaterThan(-1);
  expect(postedWithinIdx).toBeGreaterThan(-1);
  expect(thoroughWeek.user).toContain(
    "Exclude older cards from extract_jobs and save_jobs_from_data",
  );
  expect(paywallIdx).toBeGreaterThan(-1);
  expect(narrativeIdx).toBeGreaterThan(-1);
  expect(nextPageIdx).toBeLessThan(narrativeIdx);
  expect(postedWithinIdx).toBeLessThan(narrativeIdx);
  expect(paywallIdx).toBeLessThan(narrativeIdx);

  // Resumed user prompt puts remainingWork ahead of visitedUrls narrative.
  expect(thoroughWeek.user.indexOf("Next page link:")).toBeLessThan(
    thoroughWeek.user.indexOf("Pages it had opened"),
  );
});

test("extractJobsFromPage sends small results-page parts concurrently and keeps every result in order", async () => {
  const signal = new AbortController().signal;
  let releaseWave!: () => void;
  const wavePending = new Promise<void>((resolve) => {
    releaseWave = resolve;
  });
  let inFlight = 0;
  let maxConcurrent = 0;
  let callCount = 0;
  const extractor: JobExtractor = {
    extractJobsFromPage: vi.fn(async () => {
      callCount += 1;
      inFlight += 1;
      maxConcurrent = Math.max(maxConcurrent, inFlight);
      const myCall = callCount;
      try {
        await wavePending;
        return [posting(`Role ${myCall}`, "Acme", `r-${myCall}`)];
      } finally {
        inFlight -= 1;
      }
    }),
  };

  // The first six parts can all reach the provider while the lead is pending.
  const manyLinks = Array.from({ length: 340 }, (_, index) => ({
    index,
    label: `Senior Fullstack Engineer ${index}`,
    href: `https://jobs.example.test/jobs/${index}`,
    target: "",
    visible: true,
    topOffset: index * 40,
  }));
  const longText = [
    "Jobs",
    ...manyLinks.map(
      (entry, index) =>
        `${entry.label}\nEmployer ${index}\n${"Distributed TypeScript platform work. ".repeat(8)}`,
    ),
  ].join("\n\n");
  const multiPartObservation = rawPage({
    url: "https://jobs.example.test/jobs",
    bodyText: longText,
    links: manyLinks,
  });

  const running = runJobSearchAgent({
    hands: hands({ current: multiPartObservation }),
    config: config({ inventoryOnly: true, retainAllFound: true }),
    signal,
    llmClient: scripted([
      { name: "extract_jobs", args: { pageType: "search_results" } },
      { name: "finish", args: { reason: "Done." } },
    ]),
    jobExtractor: extractor,
  });

  try {
    await vi.waitFor(() =>
      expect(extractor.extractJobsFromPage).toHaveBeenCalledTimes(6),
    );
  } finally {
    releaseWave();
  }
  const result = await running;
  expect(maxConcurrent).toBe(6);
  expect(callCount).toBeGreaterThan(6);
  expect(result.jobs.map(({ title }) => title)).toEqual(
    Array.from({ length: callCount }, (_, index) => `Role ${index + 1}`),
  );
});

test("readResultsPage streams completed parts immediately via serialized checkpoints without double-counting overlapping cards", async () => {
  const manyLinks = Array.from({ length: 160 }, (_, index) => ({
    index,
    label: `Senior Fullstack Engineer ${index}`,
    href: `https://jobs.example.test/jobs/${index}`,
    target: "",
    visible: true,
    topOffset: index * 40,
  }));
  const longText = [
    "Jobs",
    ...manyLinks.map(
      (entry, index) =>
        `${entry.label}\nEmployer ${index}\n${"Distributed TypeScript platform work. ".repeat(6)}`,
    ),
  ].join("\n\n");
  const page = rawPage({
    url: "https://jobs.example.test/jobs",
    bodyText: longText,
    links: manyLinks,
  });

  let releaseSlowPart!: () => void;
  const slowPartPending = new Promise<void>((resolve) => {
    releaseSlowPart = resolve;
  });
  let slowPartCalled = false;
  let fastPartsResolved = 0;

  // Return an overlapping posting ("overlap-boundary") from both part 1 and part 2
  // to verify cross-part streaming deduplication and no duplicateListings inflation.
  const overlap = posting("Boundary Engineer", "Acme", "overlap-boundary");
  let partCalls = 0;
  const extractor: JobExtractor = {
    extractJobsFromPage: vi.fn(async () => {
      const myPart = ++partCalls;
      if (myPart === 1) {
        slowPartCalled = true;
        await slowPartPending;
        return [overlap, posting("Slow Part Role", "Acme", "slow-1")];
      }
      fastPartsResolved += 1;
      if (myPart === 2) {
        return [overlap, posting("Fast Part Role 2", "Acme", "fast-2")];
      }
      return [posting(`Fast Part Role ${myPart}`, "Acme", `fast-${myPart}`)];
    }),
  };

  let activeCheckpoints = 0;
  let maxActiveCheckpoints = 0;
  let releaseFirstStreamedCheckpoint!: () => void;
  const firstStreamedCheckpointGate = new Promise<void>((resolve) => {
    releaseFirstStreamedCheckpoint = resolve;
  });
  const checkpoints: BrowserAgentRunCheckpoint[] = [];
  const onCheckpoint = vi.fn(async (snapshot: BrowserAgentRunCheckpoint) => {
    activeCheckpoints += 1;
    maxActiveCheckpoints = Math.max(maxActiveCheckpoints, activeCheckpoints);
    checkpoints.push(snapshot);
    try {
      // Hold the first checkpoint with jobs briefly to prove serialization
      // when sibling parts complete concurrently.
      if (snapshot.collectedJobs.length > 0 && checkpoints.length === 2) {
        await firstStreamedCheckpointGate;
      }
    } finally {
      activeCheckpoints -= 1;
    }
  });

  const answers: string[] = [];
  const model = scripted([
    { name: "extract_jobs", args: { pageType: "search_results" } },
    { name: "finish", args: { reason: "Done." } },
  ]);
  const running = runJobSearchAgent({
    hands: hands({ current: page }),
    config: config({ inventoryOnly: true, retainAllFound: true, onCheckpoint }),
    llmClient: {
      chatWithTools: (messages, tools, options) => {
        const last = messages.at(-1);
        if (last?.role === "tool") answers.push(last.content);
        return model.chatWithTools(messages, tools, options);
      },
    },
    jobExtractor: extractor,
  });

  // Fast parts must trigger onCheckpoint with their cards BEFORE slow part 1 finishes.
  await vi.waitFor(() => {
    expect(slowPartCalled).toBe(true);
    expect(fastPartsResolved).toBeGreaterThanOrEqual(2);
    expect(
      checkpoints.some((cp) =>
        cp.collectedJobs.some((job) => job.sourceJobId === "fast-2"),
      ),
    ).toBe(true);
  });
  // Slow part has NOT resolved yet, so its job must not be present yet.
  expect(
    checkpoints.some((cp) =>
      cp.collectedJobs.some((job) => job.sourceJobId === "slow-1"),
    ),
  ).toBe(false);

  releaseFirstStreamedCheckpoint();
  releaseSlowPart();
  const result = await running;

  expect(maxActiveCheckpoints).toBe(1);
  expect(result.duplicateListings).toBe(0);
  expect(result.incomplete).toBe(false);
  expect(
    result.jobs.filter((job) => job.sourceJobId === "overlap-boundary"),
  ).toHaveLength(1);
  expect(result.jobs.some((job) => job.sourceJobId === "slow-1")).toBe(true);
  expect(result.jobs.some((job) => job.sourceJobId === "fast-2")).toBe(true);
  // Final checkpoint after completion clears unreadPages and retains every job once.
  const finalCheckpoint = checkpoints.at(-1);
  expect(finalCheckpoint?.unreadPages).toEqual([]);
  expect(finalCheckpoint?.collectedJobs).toHaveLength(result.jobs.length);
  expect(answers[0]).toContain(`Saved ${result.jobs.length} new postings`);
  expect(answers[0]).not.toContain("already saved");
});

test.each([
  {
    label: "card_only closed rejection",
    initialFull: false,
    initialClosed: "Marked closed on stale board card.",
  },
  {
    label: "enriched closed rejection",
    initialFull: true,
    initialClosed: "Marked closed on earlier full read.",
  },
  {
    label: "card_only place rejection",
    initialFull: false,
    initialRejection: {
      category: "place" as const,
      reason: "Card claimed US only.",
    },
  },
])(
  "save_jobs_from_data clears stale $label when a live fullPostingText=true read confirms the posting is open",
  async ({ initialFull, initialClosed, initialRejection }) => {
    const baseJob = {
      canonicalUrl: "https://jobs.example.test/jobs/recovered-1",
      title: "Senior Full Stack Engineer",
      company: "Synthetic Employer",
      location: "Remote (Worldwide)",
      description: "Initial card summary.",
    };
    const onCheckpoint =
      vi.fn<(checkpoint: BrowserAgentRunCheckpoint) => void>();
    const answers: string[] = [];
    const model = scripted([
      {
        name: "save_jobs_from_data",
        args: {
          jobs: [
            {
              ...baseJob,
              fullPostingText: initialFull,
              ...(initialClosed ? { closedReason: initialClosed } : {}),
              ...(initialRejection ? { rejection: initialRejection } : {}),
            },
          ],
        },
      },
      // Non-authoritative card-only repeat must NOT erase the explicit rejection.
      {
        name: "save_jobs_from_data",
        args: {
          jobs: [
            {
              ...baseJob,
              description: "Repeated card snippet without rejection.",
              fullPostingText: false,
            },
          ],
        },
      },
      // Authoritative live full read without rejection clears the stale rejection to open.
      {
        name: "save_jobs_from_data",
        args: {
          jobs: [
            {
              ...baseJob,
              description:
                "Complete live posting: open and accepting worldwide remote applicants.",
              fullPostingText: true,
            },
          ],
        },
      },
      { name: "finish", args: { reason: "Verified posting is open." } },
    ]);
    const result = await runJobSearchAgent({
      hands: hands({ current: rawPage({ bodyText: "Live feed" }) }),
      config: config({ onCheckpoint }),
      llmClient: {
        chatWithTools: (messages, tools, options) => {
          const last = messages.at(-1);
          if (last?.role === "tool") answers.push(last.content);
          return model.chatWithTools(messages, tools, options);
        },
      },
      jobExtractor: { extractJobsFromPage: vi.fn(() => Promise.resolve([])) },
    });

    // Turn 2 (card-only repeat) must not overwrite or report a new save.
    expect(answers[1]).toContain("Saved no new postings");
    // Turn 3 (fullPostingText=true open read) must clear the stale rejection and report the open save.
    expect(answers[2]).toContain("Saved 1 new posting");
    expect(answers[2]).toContain("1 saved so far.");
    expect(result.jobs).toHaveLength(1);
    expect(result.jobs[0]).toMatchObject({
      canonicalUrl: baseJob.canonicalUrl,
      description:
        "Complete live posting: open and accepting worldwide remote applicants.",
    });
    expect(result.jobs[0]?.listingDetailFetch?.outcome).toBe("enriched");
    expect(result.jobs[0]?.searchRejection).toBeUndefined();
    expect(
      onCheckpoint.mock.calls.at(-1)?.[0]?.collectedJobs[0]?.searchRejection,
    ).toBeUndefined();
  },
);

test("extract_jobs preserves stale rejection on card-only search_results repeat and clears it on live job_detail read", async () => {
  const onCheckpoint = vi.fn<(checkpoint: BrowserAgentRunCheckpoint) => void>();
  const answers: string[] = [];
  const model = scripted([
    {
      name: "save_jobs_from_data",
      args: {
        jobs: [
          {
            canonicalUrl: "https://jobs.example.test/jobs/j1",
            title: "Platform Engineer",
            company: "Northwind",
            location: "Remote",
            description: "Stale index card.",
            fullPostingText: false,
            closedReason: "Stale index said closed.",
          },
        ],
      },
    },
    // Non-authoritative card-only search_results repeat must NOT erase the rejection.
    { name: "extract_jobs", args: { pageType: "search_results" } },
    {
      name: "navigate",
      args: { url: "https://jobs.example.test/jobs/j1" },
    },
    // Live job_detail read confirms the vacancy is open and clears searchRejection.
    { name: "extract_jobs", args: { pageType: "job_detail" } },
    { name: "finish", args: { reason: "Confirmed open on detail page." } },
  ]);
  const result = await runJobSearchAgent({
    hands: hands({ current: rawPage() }),
    config: config({ onCheckpoint }),
    llmClient: {
      chatWithTools: (messages, tools, options) => {
        const last = messages.at(-1);
        if (last?.role === "tool") answers.push(last.content);
        return model.chatWithTools(messages, tools, options);
      },
    },
    jobExtractor: {
      extractJobsFromPage: ({ pageType }) =>
        Promise.resolve([
          {
            ...posting("Platform Engineer", "Northwind", "j1"),
            description:
              pageType === "job_detail"
                ? "Full live job description: actively hiring."
                : "Card snippet on search results.",
          },
        ]),
    },
  });

  // search_results repeat did not overwrite the stale rejection.
  expect(answers[1]).toContain("Saved no new postings");
  // job_detail live read cleared the stale rejection and saved the open posting.
  expect(answers[3]).toContain("Saved 1 new posting");
  expect(answers[3]).toContain("1 saved so far.");
  expect(result.jobs).toHaveLength(1);
  expect(result.jobs[0]).toMatchObject({
    canonicalUrl: "https://jobs.example.test/jobs/j1",
    description: "Full live job description: actively hiring.",
    detailQuality: "detail_enriched",
  });
  expect(result.jobs[0]?.listingDetailFetch?.outcome).toBe("enriched");
  expect(result.jobs[0]?.searchRejection).toBeUndefined();
  expect(
    onCheckpoint.mock.calls.at(-1)?.[0]?.collectedJobs[0]?.searchRejection,
  ).toBeUndefined();
});

test("drives compactionMaxChars dynamically from the active model context window without a hardcoded 450k cap", async () => {
  expect(computeSearchCompactionMaxChars(196_000)).toBeGreaterThanOrEqual(
    620_000,
  );
  expect(computeSearchCompactionMaxChars(196_000)).toBeLessThanOrEqual(650_000);
  expect(computeSearchCompactionMaxChars(undefined)).toBe(206_720);
  expect(computeSearchCompactionMaxChars(64_000)).toBe(206_720);

  // On a 196K-token model, a ~520k-char search stays uncompacted (no premature
  // cache-busting rewrite at 450k).
  let step196 = 0;
  let sawArchive196 = false;
  let maxChars196 = 0;
  const pageState196 = {
    current: rawPage({
      url: "https://jobs.example.test/page/0",
      bodyText: `Page 0 ${"content ".repeat(4_000)}`,
    }),
  };
  const hands196 = hands(pageState196);
  hands196.readText = () =>
    Promise.resolve(`Read ${step196} ${"details ".repeat(5_000)}`);

  await runJobSearchAgent({
    hands: hands196,
    config: config({ inventoryOnly: true }),
    modelContextWindowTokens: 196_000,
    jobExtractor: {
      extractJobsFromPage: vi.fn(() => Promise.resolve([])),
    },
    llmClient: {
      chatWithTools: (messages) => {
        const chars = messages.reduce((sum, m) => sum + m.content.length, 0);
        maxChars196 = Math.max(maxChars196, chars);
        if (messages.some((m) => m.content.includes("read_context_history"))) {
          sawArchive196 = true;
        }
        step196 += 1;
        if (step196 <= 12) {
          return Promise.resolve({
            content: "",
            toolCalls: [
              {
                id: `call-196-${step196}`,
                type: "function" as const,
                function: {
                  name: "read_text",
                  arguments: JSON.stringify({ pageType: "search_results" }),
                },
              },
            ],
          });
        }
        return Promise.resolve({
          content: "",
          toolCalls: [
            {
              id: "call-196-finish",
              type: "function" as const,
              function: {
                name: "finish",
                arguments: JSON.stringify({
                  reason: "Completed check.",
                  coverageComplete: true,
                }),
              },
            },
          ],
        });
      },
    },
  });

  expect(maxChars196).toBeGreaterThan(450_000);
  expect(maxChars196).toBeLessThan(computeSearchCompactionMaxChars(196_000));
  expect(sawArchive196).toBe(false);

  // When a run actually exceeds its model's ~85% dynamic window, compaction
  // moves older turns into exact readable read_context_history archives.
  let stepSmall = 0;
  let sawArchiveSmall = false;
  let maxCharsSmall = 0;
  const pageStateSmall = {
    current: rawPage({
      url: "https://jobs.example.test/page/0",
      bodyText: `Page 0 ${"content ".repeat(4_000)}`,
    }),
  };
  const handsSmall = hands(pageStateSmall);
  handsSmall.readText = () =>
    Promise.resolve(`Read ${stepSmall} ${"details ".repeat(5_000)}`);

  await runJobSearchAgent({
    hands: handsSmall,
    config: config({ inventoryOnly: true }),
    modelContextWindowTokens: 64_000,
    jobExtractor: {
      extractJobsFromPage: vi.fn(() => Promise.resolve([])),
    },
    llmClient: {
      chatWithTools: (messages) => {
        const chars = messages.reduce((sum, m) => sum + m.content.length, 0);
        maxCharsSmall = Math.max(maxCharsSmall, chars);
        if (messages.some((m) => m.content.includes("read_context_history"))) {
          sawArchiveSmall = true;
        }
        stepSmall += 1;
        if (stepSmall <= 8) {
          return Promise.resolve({
            content: "",
            toolCalls: [
              {
                id: `call-small-${stepSmall}`,
                type: "function" as const,
                function: {
                  name: "read_text",
                  arguments: JSON.stringify({ pageType: "search_results" }),
                },
              },
            ],
          });
        }
        return Promise.resolve({
          content: "",
          toolCalls: [
            {
              id: "call-small-finish",
              type: "function" as const,
              function: {
                name: "finish",
                arguments: JSON.stringify({
                  reason: "Completed check.",
                  coverageComplete: true,
                }),
              },
            },
          ],
        });
      },
    },
  });

  expect(sawArchiveSmall).toBe(true);
  expect(maxCharsSmall).toBeLessThan(260_000);
});

function siteCheckContext(
  phase: "site_structure_mapping" | "replay_verification",
): AgentConfig["promptContext"] {
  return {
    siteLabel: "Jobs",
    taskPacket: {
      phase,
      phaseGoal: "Verify the job listings",
      knownFacts: [],
      avoidStrategyFingerprints: [],
      successCriteria: [],
      stopConditions: [],
    },
  };
}

test.each(["search", "site check"] as const)(
  "%s archives oversized scroll views losslessly",
  async (mode) => {
    const siteCheck = mode === "site check";
    const initial = rawPage({ bodyText: "Initial job results" });
    const scrolled = rawPage({
      bodyText: `${"Listings following scroll\n".repeat(13_000)}LAST LISTING AFTER SCROLL`,
    });
    const pages = { current: initial };
    const browser = hands(pages);
    browser.scroll = () => {
      pages.current = scrolled;
      return Promise.resolve({ ok: true, observedValue: "down" });
    };
    const observedAt = "2026-12-03T00:00:00.000Z";
    const landed = buildApplyFormObservation(initial, observedAt);
    const observed = buildApplyFormObservation(scrolled, observedAt);
    browser.observe = () =>
      Promise.resolve(pages.current === scrolled ? observed : landed);
    const full = createSearchViewDescriber();
    full.pinView(landed);
    const expected = full.describe(observed);
    const readBack: string[] = [];
    let id: string | undefined;
    let nextOffset: number | null = 0;
    let step = 0;
    const call = (name: string, args: object) => ({
      toolCalls: [
        {
          id: `scroll_read_${++step}`,
          type: "function" as const,
          function: { name, arguments: JSON.stringify(args) },
        },
      ],
    });
    await runJobSearchAgent({
      hands: browser,
      config: config(
        siteCheck
          ? { promptContext: siteCheckContext("replay_verification") }
          : {},
      ),
      modelContextWindowTokens: 196_000,
      jobExtractor: { extractJobsFromPage: () => Promise.resolve([]) },
      llmClient: {
        chatWithTools(messages) {
          if (step === 0)
            return Promise.resolve(call("scroll", { direction: "down" }));
          expect(step).toBeLessThan(12);
          const latest = [...messages]
            .reverse()
            .find(({ role }) => role === "tool")!;
          if (!id) {
            expect(latest.content).toContain("Scrolled down");
            expect(latest.content).toContain("Listings following scroll");
            expect(latest.content.length).toBeLessThan(10_000);
            const args = latest.content.match(
              /read_context_part\((\{[^}]+\})\)/u,
            )?.[1];
            expect(args).toBeDefined();
            id = (JSON.parse(args!) as { id: string }).id;
          } else {
            const part = JSON.parse(latest.content) as {
              id: string;
              offset: number;
              text: string;
              nextOffset: number | null;
            };
            expect(part.id).toBe(id);
            expect(part.offset).toBe(nextOffset);
            readBack.push(part.text);
            nextOffset = part.nextOffset;
          }
          return Promise.resolve(
            nextOffset === null
              ? call("finish", { reason: "Read the scrolled listing view." })
              : call("read_context_part", { id, offset: nextOffset }),
          );
        },
      },
    });
    expect(readBack.length).toBeGreaterThan(1);
    expect(readBack.join("")).toBe(expected);
  },
);

test.each(["search", "site check"])("%s pages oversized reads losslessly and reuses the unchanged landing view", async (run) => {
  const listings = Array.from({ length: 320 }, (_, index) => ({
    index,
    label: `Opening listings: Vacancy ${index + 1}`,
    href: `https://jobs.example.test/postings/${index + 1}`,
    target: "",
    visible: true,
    topOffset: index * 40,
  }));
  const start = rawPage({
    links: listings,
    bodyText: [
      ...listings.map(
        ({ label }) => `${label}\n${"Listing details. ".repeat(38)}`,
      ),
      "LAST LISTING ON THE LANDING PAGE",
    ].join("\n"),
  });
  const next = rawPage({
    url: "https://jobs.example.test/results/page/2",
    bodyText: `${"Next results\n".repeat(15_000)}LAST LISTING ON THE NEXT PAGE`,
  });
  const refreshed = {
    ...next,
    bodyText: `${"Refreshed results\n".repeat(12_000)}LAST LISTING AFTER REFRESH`,
  };
  const pages = { current: start };
  const browser = hands(pages);
  browser.navigate = (url) => {
    pages.current = next;
    return Promise.resolve({ ok: true, url });
  };
  const observedAt = "2026-12-03T01:00:00.000Z";
  const landedAt = buildApplyFormObservation(start, "2026-12-03T00:00:00.000Z");
  browser.observe = vi
    .fn(() =>
      Promise.resolve(buildApplyFormObservation(pages.current, observedAt)),
    )
    .mockResolvedValueOnce(landedAt);
  const expected = createSearchViewDescriber().pinView(landedAt);
  expect(expected.length).toBeGreaterThan(378_000);
  const sample = posting("Last listing", "Replica employer", "tail");
  const extractJobsFromPage = vi.fn<JobExtractor["extractJobsFromPage"]>(
    ({ pageText }) =>
      Promise.resolve(
        pageText.includes("LAST LISTING AFTER REFRESH") ? [sample] : [],
      ),
  );
  const staged = scripted([
    { name: "observe", args: { pageType: "search_results" } },
    { name: "read_text", args: { pageType: "search_results" } },
    { name: "navigate", args: { url: next.url } },
    { name: "observe", args: { pageType: "search_results" } },
    { name: "extract_jobs", args: { pageType: "search_results" } },
  ]);
  const handle = (text: string) => {
    const args = text.match(/read_context_part\((\{[^}]+\})\)/u)?.[1];
    expect(args).toBeDefined();
    return JSON.parse(args!) as { id: string; offset: number };
  };
  const readBack: string[] = [];
  let turn = 0;
  let nextOffset: number | null = 0;
  let landingId = "";
  const result = await runJobSearchAgent({
    hands: browser,
    config: config(run === "site check" ? { promptContext: siteCheckContext("replay_verification") } : {}),
    modelContextWindowTokens: 196_000,
    jobExtractor: { extractJobsFromPage },
    llmClient: {
      async chatWithTools(messages, tools, options) {
        const latest = messages.at(-1)!.content;
        if (turn === 0) {
          expect(latest).toContain("The page you have landed on");
          expect(latest).toContain("Opening listings");
          expect(latest).toContain("320 links");
          expect(latest).not.toContain("LAST LISTING ON THE LANDING PAGE");
          expect(latest.length).toBeLessThan(10_000);
          landingId = handle(latest).id;
        } else if (turn === 1) {
          expect(latest).toContain('"baseObservationId":"search_view_1"');
          expect(latest).toContain(observedAt);
          expect(latest).not.toContain("Opening listings");
          expect(latest.length).toBeLessThan(1_000);
        } else if (turn === 2) {
          expect(latest.length).toBeLessThan(10_000);
          expect(handle(latest).id).not.toBe(landingId);
        } else if (turn === 3) {
          expect(latest).toContain(next.url);
          expect(latest).toContain("Next results");
          expect(latest.length).toBeLessThan(10_000);
          expect(handle(latest).id).not.toBe(landingId);
          pages.current = refreshed;
        } else if (turn === 4) {
          expect(latest).toContain("Refreshed results");
          expect(latest).not.toContain("LAST LISTING AFTER REFRESH");
          expect(latest.length).toBeLessThan(10_000);
          expect(handle(latest).id).not.toBe(landingId);
        } else if (turn > 5) {
          const part = JSON.parse(latest) as {
            id: string;
            offset: number;
            text: string;
            nextOffset: number | null;
          };
          expect(part.id).toBe(landingId);
          expect(part.offset).toBe(nextOffset);
          readBack.push(part.text);
          nextOffset = part.nextOffset;
        }
        turn += 1;
        if (turn <= 5) {
          return {
            ...(await staged.chatWithTools(messages, tools, options)),
            appendOnlyHistory: true,
          };
        }
        return {
          appendOnlyHistory: true,
          toolCalls: [
            {
              id: `part_${turn}`,
              type: "function",
              function:
                nextOffset === null
                  ? {
                      name: "finish",
                      arguments: '{"reason":"Recorded a posting sample."}',
                    }
                  : {
                      name: "read_context_part",
                      arguments: JSON.stringify({
                        id: landingId,
                        offset: nextOffset,
                      }),
                    },
            },
          ],
        };
      },
    },
  });

  expect(readBack.length).toBeGreaterThan(1);
  expect(readBack.join("")).toBe(expected);
  expect(result.jobs.map((job) => job.canonicalUrl)).toContain(
    sample.canonicalUrl,
  );
});

test("a single listing keeps its poster after scrolling past it and reading the text", async () => {
  const url = "https://jobs.example.test/job/88";
  const pages = { current: rawPage({ url, bodyText: "See poster" }) };
  const browser = hands(pages);
  const poster = {
    label: "Vacancy poster",
    dataUrl: `data:image/png;base64,${"A".repeat(160_000)}`,
  };
  browser.screenshot = () =>
    Promise.resolve({
      ...poster,
      bounds: { x: 0, y: 0, width: 800, height: 600 },
      viewport: { width: 800, height: 600 },
      frames: [],
    });
  browser.scroll = () => {
    pages.current = rawPage({ url, bodyText: "How to apply" });
    return Promise.resolve({ ok: true, observedValue: "down" });
  };
  const client = scripted([
    { name: "screenshot" },
    { name: "scroll", args: { direction: "down" } },
    { name: "read_text" },
    { name: "finish", args: { reason: "Read the poster." } },
  ]);
  const seen: Parameters<LLMClient["chatWithTools"]>[0][] = [];
  await runJobSearchAgent({
    hands: browser,
    config: config({
      requestedListing: { url, title: "Engineer", text: "See poster" },
      startingUrls: [url],
    }),
    modelContextWindowTokens: 196_000,
    jobExtractor: extractor,
    llmClient: {
      chatWithTools: async (messages, tools, options) => {
        seen.push(messages);
        return {
          ...(await client.chatWithTools(messages, tools, options)),
          appendOnlyHistory: true,
        };
      },
    },
  });
  expect(seen).toHaveLength(4);
  expect(seen[3]?.some((m) => m.content.includes("How to apply"))).toBe(true);
  expect(
    seen.map((turn) =>
      turn.some(
        (m) => m.role === "tool" && m.images?.[0]?.dataUrl === poster.dataUrl,
      ),
    ),
  ).toEqual([false, true, true, true]);
});

test.each([
  { scenario: "below threshold", phase: null },
  { scenario: "threshold crossed", phase: null },
  { scenario: "reconnect", phase: null },
  { scenario: "threshold crossed", phase: "site_structure_mapping" },
  { scenario: "threshold crossed", phase: "replay_verification" },
] as const)(
  "page and screenshot history with $phase when $scenario",
  async ({ scenario, phase }) => {
    const idle = scenario === "reconnect";
    const threshold = scenario === "threshold crossed";
    const repeats = threshold || phase ? 2_500 : 800;
    const beforeText = `Old page ${"Alpha listings. ".repeat(repeats)}`;
    const afterText = `Current page ${"Beta listings. ".repeat(repeats)}`;
    const nextUrl = "https://jobs.example.test/results/page/2";
    const pages = { current: rawPage({ bodyText: beforeText }) };
    const browser = hands(pages);
    const navigate = vi.fn<typeof browser.navigate>((url) => {
      pages.current = rawPage({ url, bodyText: afterText });
      return Promise.resolve({ ok: true, url });
    });
    browser.navigate = navigate;
    const olderImage = {
      label: "Previous page",
      dataUrl: `data:image/png;base64,${"A".repeat(phase ? 60_000 : threshold ? 50_000 : 12_000)}`,
    };
    const currentImage = {
      label: "Current page",
      dataUrl: `data:image/png;base64,${"B".repeat(280_000)}`,
    };
    browser.screenshot = () =>
      Promise.resolve({
        ...(pages.current.url === nextUrl ? currentImage : olderImage),
        bounds: { x: 0, y: 0, width: 800, height: 600 },
        viewport: { width: 800, height: 600 },
        frames: [],
      });
    const onCheckpoint =
      vi.fn<(checkpoint: BrowserAgentRunCheckpoint) => void>();
    const healthy = scripted([
      { name: "screenshot" },
      { name: "navigate", args: { url: nextUrl } },
      { name: "screenshot" },
      {
        name: "finish",
        args: { reason: "Read both pages", coverageComplete: true },
      },
    ]);
    const seen: Parameters<LLMClient["chatWithTools"]>[0][] = [];
    const result = await runJobSearchAgent({
      hands: browser,
      config: config(
        phase
          ? { promptContext: siteCheckContext(phase) }
          : { inventoryOnly: true, onCheckpoint },
      ),
      modelContextWindowTokens: 196_000,
      jobExtractor: extractor,
      llmClient: {
        chatWithTools: async (messages, tools, options) => {
          seen.push(messages);
          if (idle && seen.length === 4) {
            expect(options?.connection?.recoverOnIdle).toBe(true);
            throw new ModelTurnTimeoutError("idle", "transport_idle");
          }
          if ((threshold && seen.length === 4) || (idle && seen.length === 5)) {
            const receipt = messages.find(
              (message) =>
                message.role === "tool" && message.toolCallId === "call_1",
            );
            const readArgs = threshold
              ? receipt?.content.match(/read_context_part\((\{[^}]+\})\)/u)?.[1]
              : JSON.stringify({
                  archive: Number(
                    receipt?.content.match(/archive (\d+)/u)?.[1],
                  ),
                });
            expect(readArgs).toBeDefined();
            return {
              toolCalls: [
                {
                  id: "read_previous_screenshot",
                  type: "function",
                  function: {
                    name: threshold
                      ? "read_context_part"
                      : "read_context_history",
                    arguments: readArgs!,
                  },
                },
              ],
            };
          }
          return {
            ...(await healthy.chatWithTools(messages, tools, options)),
            appendOnlyHistory: true,
          };
        },
      },
    });

    expect(result.incomplete).toBe(false);
    expect(navigate).toHaveBeenCalledOnce();
    if (!phase) {
      expect(onCheckpoint.mock.calls.at(-1)?.[0]).toMatchObject({
        currentUrl: nextUrl,
        revision: 2,
      });
    }
    for (let i = 1; i < 4; i++) {
      if (threshold && i === 2) continue;
      expect(seen[i]?.slice(0, seen[i - 1]?.length)).toEqual(seen[i - 1]);
    }
    const oldView = seen[1]?.find((message) =>
      message.content.includes(beforeText),
    );
    const newView = seen[3]?.find((message) =>
      message.content.includes(afterText),
    );
    expect(oldView).toBeDefined();
    expect(newView).toBeDefined();
    expect(seen[3]).toContainEqual(
      expect.objectContaining({ images: [currentImage] }),
    );
    if (!idle && !threshold) {
      expect(seen[3]).toContainEqual(oldView);
      expect(seen[3]).toContainEqual(
        expect.objectContaining({ images: [olderImage] }),
      );
      expect(seen).toHaveLength(4);
      return;
    }
    const foldedIndex = threshold ? 3 : 4;
    const folded = seen[foldedIndex];
    expect(folded).not.toContainEqual(oldView);
    expect(folded).toContainEqual(newView);
    expect(folded).not.toContainEqual(
      expect.objectContaining({ images: [olderImage] }),
    );
    expect(folded).toContainEqual(
      expect.objectContaining({ images: [currentImage] }),
    );
    expect(
      folded.some((message) => message.content.includes("since replaced by")),
    ).toBe(true);
    expect(seen[foldedIndex + 1]?.slice(0, folded.length)).toEqual(folded);
    const recovered = seen[foldedIndex + 1]?.at(-1);
    expect(recovered).toMatchObject({
      role: "tool",
      images: [olderImage],
    });
    if (threshold) {
      const original = seen[1]?.find(
        (message) => message.role === "tool" && message.toolCallId === "call_1",
      );
      const { text } = JSON.parse(recovered!.content) as { text: string };
      expect(JSON.parse(text)).toEqual({
        ...original,
        images: [olderImage.label],
      });
    }
  },
);

test.each(["reconnect", "ordinary Search"] as const)(
  "folds consumed large API payloads during %s without triggering full history compaction",
  async (mode) => {
    // Unit check: keeps the newest turn's active part intact while folding older consumed chunks.
    const olderChunk = JSON.stringify({
      id: "context-1",
      offset: 0,
      end: 112_000,
      totalChars: 336_000,
      nextOffset: 112_000,
      text: "x".repeat(112_000),
    });
    const activeChunk = JSON.stringify({
      id: "context-1",
      offset: 112_000,
      end: 224_000,
      totalChars: 336_000,
      nextOffset: 224_000,
      text: "y".repeat(112_000),
    });
    const apiCollections = [{ pointer: "/data/~0jobs", recordCount: 34 }];
    const apiSummary = JSON.stringify({
      url: "https://jobs.example.test/api/jobs.json",
      status: 200,
      postingCollections: apiCollections,
      read_context_part: { id: "context-2", offset: 0 },
      sampleText: "x".repeat(8_000),
    });
    const rewrites = supersededConsumedSearchPayloads([
      { role: "system", content: "system" },
      { role: "user", content: "start" },
      {
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: "call-api-summary",
            type: "function",
            function: { name: "read_page_api", arguments: "{}" },
          },
          {
            id: "call-part-0",
            type: "function",
            function: {
              name: "read_context_part",
              arguments: JSON.stringify({ id: "context-1", offset: 0 }),
            },
          },
        ],
      },
      { role: "tool", toolCallId: "call-part-0", content: olderChunk },
      { role: "tool", toolCallId: "call-api-summary", content: apiSummary },
      {
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: "call-part-1",
            type: "function",
            function: {
              name: "read_context_part",
              arguments: JSON.stringify({ id: "context-1", offset: 112_000 }),
            },
          },
        ],
      },
      { role: "tool", toolCallId: "call-part-1", content: activeChunk },
    ]);
    expect(rewrites).toHaveLength(2);
    expect(rewrites[0]?.index).toBe(3);
    expect(rewrites[0]?.content).toContain('id="context-1"');
    expect(rewrites[0]?.content).toContain("chars 0..112000 of 336000");
    expect(rewrites[0]?.content).toContain("nextOffset=112000");
    expect(JSON.parse(rewrites[1].content.split("\n")[0])).toMatchObject({
      postingCollections: apiCollections,
      read_context_part: { id: "context-2", offset: 0 },
    });

    // Integration check: reading a 600 KB API feed across 6 sequential ~112 KB
    // read_context_part calls on a 196K-token model folds consumed chunks cleanly
    // and never triggers full conversation compaction.
    const largeFeed = JSON.stringify({
      jobs: Array.from({ length: 120 }, (_, i) => ({
        id: `job-${i}`,
        url: `https://jobs.example.test/job/${i}`,
        title: `Engineer ${i}`,
        company: "Example Co",
        location: "Remote",
        description: `Detailed role description ${i} ${"stack ".repeat(820)}`,
      })),
    });
    expect(largeFeed.length).toBeGreaterThan(550_000);

    let apiId: string | null = null;
    let nextOffset: number | null = 0;
    let partReads = 0;
    let maxRequestChars = 0;
    let sawCompactionSummary = false;
    let firstFoldAfterParts: number | undefined;
    let readBack = "";
    const stalledAfterParts = new Set<number>();

    const pageState = {
      current: rawPage({
        url: "https://jobs.example.test/",
        bodyText: "API-backed board.",
      }),
    };
    const h = hands(pageState);
    const fakePage = {
      url: () => "https://jobs.example.test/",
      context: () => ({
        request: {
          get: () =>
            Promise.resolve({
              ok: () => true,
              status: () => 200,
              statusText: () => "OK",
              headers: () => ({ "content-type": "application/json" }),
              text: () => Promise.resolve(largeFeed),
              dispose: () => Promise.resolve(),
            }),
        },
      }),
    } as unknown as Page;

    await runJobSearchAgent({
      hands: h,
      page: fakePage,
      config: config({ inventoryOnly: true }),
      modelContextWindowTokens: 196_000,
      jobExtractor: {
        extractJobsFromPage: vi.fn(() => Promise.resolve([])),
      },
      llmClient: {
        chatWithTools: (messages) => {
          const chars = messages.reduce((sum, m) => sum + m.content.length, 0);
          maxRequestChars = Math.max(maxRequestChars, chars);
          if (
            messages.some((m) =>
              m.content.includes(
                "Earlier turns were moved to exact context-history archives",
              ),
            )
          ) {
            sawCompactionSummary = true;
          }
          if (
            messages.some((m) =>
              m.content.includes("Consumed read_context_part payload folded"),
            )
          ) {
            firstFoldAfterParts ??= partReads;
          }
          if (
            mode === "reconnect" &&
            (partReads === 3 || partReads === 5) &&
            !stalledAfterParts.has(partReads)
          ) {
            stalledAfterParts.add(partReads);
            return Promise.reject(
              new ModelTurnTimeoutError("idle", "transport_idle"),
            );
          }
          const lastTool = [...messages]
            .reverse()
            .find((m) => m.role === "tool");
          if (!apiId) {
            if (lastTool) {
              const summary = JSON.parse(lastTool.content) as {
                read_context_part?: { id: string; offset: number };
              };
              if (summary.read_context_part) {
                apiId = summary.read_context_part.id;
                nextOffset = summary.read_context_part.offset;
              }
            }
            if (!apiId) {
              return Promise.resolve({
                content: "",
                toolCalls: [
                  {
                    id: "call-api",
                    type: "function" as const,
                    function: {
                      name: "read_page_api",
                      arguments: JSON.stringify({
                        url: "https://jobs.example.test/api/jobs.json",
                        reason: "Read full job feed.",
                      }),
                    },
                  },
                ],
              });
            }
          } else if (lastTool && lastTool.content.startsWith("{")) {
            const part = JSON.parse(lastTool.content) as {
              text: string;
              nextOffset: number | null;
            };
            readBack += part.text;
            nextOffset = part.nextOffset;
          }

          if (nextOffset !== null) {
            partReads += 1;
            return Promise.resolve({
              content: "",
              toolCalls: [
                {
                  id: `call-part-${partReads}`,
                  type: "function" as const,
                  function: {
                    name: "read_context_part",
                    arguments: JSON.stringify({
                      id: apiId,
                      offset: nextOffset,
                    }),
                  },
                },
              ],
            });
          }
          return Promise.resolve({
            content: "",
            toolCalls: [
              {
                id: "call-finish-api",
                type: "function" as const,
                function: {
                  name: "finish",
                  arguments: JSON.stringify({
                    reason: "Finished reading API feed.",
                    coverageComplete: true,
                  }),
                },
              },
            ],
          });
        },
      },
    });

    expect(partReads).toBeGreaterThanOrEqual(5);
    expect(firstFoldAfterParts).toBe(2);
    expect(sawCompactionSummary).toBe(false);
    expect(maxRequestChars).toBeLessThan(260_000);
    expect(readBack).toBe(largeFeed);
  },
);

test("buildExtractionSelectionContext serializes keys deterministically for stable prompt-cache prefixes", () => {
  const base = config();
  const reordered: AgentConfig = {
    ...base,
    searchPreferences: {
      workModes: ["remote"],
      locations: [...(base.searchPreferences.locations ?? [])],
      targetRoles: [...(base.searchPreferences.targetRoles ?? [])],
    },
    promptContext: {
      ...base.promptContext,
      searchGuidance: {
        remoteCountsAsAnyLocation: true,
        selectivity: "balanced",
      },
    },
  };
  const sameOrder: AgentConfig = {
    ...base,
    searchPreferences: {
      targetRoles: [...(base.searchPreferences.targetRoles ?? [])],
      locations: [...(base.searchPreferences.locations ?? [])],
      workModes: ["remote"],
    },
    promptContext: {
      ...base.promptContext,
      searchGuidance: {
        selectivity: "balanced",
        remoteCountsAsAnyLocation: true,
      },
    },
  };

  const first = buildExtractionSelectionContext(
    sameOrder,
    [{ url: "https://jobs.example.test/1", category: "role", reason: "skip" }],
    "2026-12-02",
  );
  const second = buildExtractionSelectionContext(
    reordered,
    [{ url: "https://jobs.example.test/1", category: "role", reason: "skip" }],
    "2026-12-02",
  );
  expect(first).toBe(second);
  // Shared search-wide keys precede site-scoped keys and dynamic pageDecisions.
  const keys = Object.keys(JSON.parse(first) as Record<string, unknown>);
  expect(keys.indexOf("person")).toBeLessThan(
    keys.indexOf("sourceInstructions"),
  );
  expect(keys.indexOf("sourceInstructions")).toBeLessThan(
    keys.indexOf("pageDecisions"),
  );
});

test("avoids premature compaction cache thrashing during normal ~300k-char searches", async () => {
  let step = 0;
  let sawArchiveNotice = false;
  let maxRequestChars = 0;
  const pageState = {
    current: rawPage({
      url: "https://jobs.example.test/page/0",
      bodyText: `Page 0 ${"content ".repeat(2_000)}`,
    }),
  };
  const h = hands(pageState);
  h.readText = () =>
    Promise.resolve(`Read ${step} ${"details ".repeat(3_500)}`);

  await runJobSearchAgent({
    hands: h,
    config: config({ inventoryOnly: true }),
    modelContextWindowTokens: 1_000_000,
    jobExtractor: {
      extractJobsFromPage: vi.fn(() => Promise.resolve([])),
    },
    llmClient: {
      chatWithTools: (messages) => {
        const chars = messages.reduce((sum, m) => sum + m.content.length, 0);
        maxRequestChars = Math.max(maxRequestChars, chars);
        if (messages.some((m) => m.content.includes("read_context_history"))) {
          sawArchiveNotice = true;
        }
        step += 1;
        if (step <= 10) {
          return Promise.resolve({
            content: "",
            toolCalls: [
              {
                id: `call-${step}`,
                type: "function" as const,
                function: {
                  name: "read_text",
                  arguments: JSON.stringify({ pageType: "search_results" }),
                },
              },
            ],
          });
        }
        return Promise.resolve({
          content: "",
          toolCalls: [
            {
              id: `call-finish`,
              type: "function" as const,
              function: {
                name: "finish",
                arguments: JSON.stringify({
                  reason: "Completed normal quick search.",
                  coverageComplete: true,
                }),
              },
            },
          ],
        });
      },
    },
  });

  // Normal ~300k-char searches keep their prefix uncompacted for prompt-cache reuse.
  expect(maxRequestChars).toBeGreaterThan(250_000);
  expect(maxRequestChars).toBeLessThan(450_000);
  expect(sawArchiveNotice).toBe(false);
});

test("summarizeObservedPageDates reports dated counts, range, and outside-window counts from ISO and relative dates", () => {
  const reference = new Date("2026-12-02T12:00:00.000Z");
  expect(
    summarizeObservedPageDates(
      [
        { postedAt: "2026-11-28T00:00:00.000Z" },
        { postedAt: null, postedAtText: "3mo" },
        { postedAt: null, postedAtText: "11 months ago" },
        { postedAt: null, postedAtText: null },
      ],
      30,
      reference,
    ),
  ).toBe(
    "Observed posting dates on this page: 3 of 4 extracted cards dated (newest 2026-11-28, oldest 2026-01-06); 2 outside the 30-day window (1 within).",
  );

  expect(
    summarizeObservedPageDates(
      [{ postedAt: null, postedAtText: "30+ days ago" }],
      30,
      reference,
    ),
  ).toContain("1 outside the 30-day window (0 within).");

  expect(
    summarizeObservedPageDates(
      [{ postedAt: "2026-11-28T00:00:00.000Z" }],
      null,
      reference,
    ),
  ).toBeNull();
});

test("extract_jobs surfaces per-page observed date-range facts when postedWithin is configured", async () => {
  const seenToolResults: string[] = [];
  let turn = 0;
  const pageState = {
    current: rawPage({
      url: "https://jobs.example.test/remote-jobs?page=4",
      bodyText: "Old Role A — 4mo\nOld Role B — 9mo",
    }),
  };

  await runJobSearchAgent({
    hands: hands(pageState),
    now: () => new Date("2026-12-02T12:00:00.000Z"),
    config: config({
      inventoryOnly: true,
      promptContext: {
        siteLabel: "the example board",
        searchRequest: {
          intent: "Find recent platform roles",
          breadth: "wide",
          freshness: "recent",
          postedWithin: "month",
          sourceIds: "all",
        },
      },
    }),
    jobExtractor: {
      extractJobsFromPage: () =>
        Promise.resolve([
          {
            ...posting("Platform Engineer A", "Northwind", "role-a"),
            postedAt: "2026-08-01T00:00:00.000Z",
            postedAtText: "4mo",
          },
          {
            ...posting("Platform Engineer B", "Contoso", "role-b"),
            postedAt: null,
            postedAtText: "9 months ago",
          },
        ]),
    },
    llmClient: {
      chatWithTools: (messages) => {
        for (const msg of messages) {
          if (msg.role === "tool") seenToolResults.push(msg.content);
        }
        turn += 1;
        if (turn === 1) {
          return Promise.resolve({
            content: "",
            toolCalls: [
              {
                id: "call-extract",
                type: "function" as const,
                function: {
                  name: "extract_jobs",
                  arguments: JSON.stringify({ pageType: "search_results" }),
                },
              },
            ],
          });
        }
        return Promise.resolve({
          content: "",
          toolCalls: [
            {
              id: "call-finish",
              type: "function" as const,
              function: {
                name: "finish",
                arguments: JSON.stringify({
                  reason:
                    "All observed listings on page 4 are older than the 30-day window.",
                  coverageComplete: true,
                }),
              },
            },
          ],
        });
      },
    },
  });

  expect(
    seenToolResults.some(
      (content) =>
        content.includes(
          "Observed posting dates on this page: 2 of 2 extracted cards dated",
        ) && content.includes("2 outside the 30-day window (0 within)."),
    ),
  ).toBe(true);
});

test("detailReadText preserves non-empty fragments (including non-English/numeric anchors and SPA routes) and distinct labels on the same URL while skipping bare # and exact duplicates", () => {
  const pageUrl = "https://jobs.example.test/careers/role-42";
  const observation = {
    url: pageUrl,
    title: "Senior Platform Engineer",
    observedAt: "2026-10-21T00:00:00.000Z",
    signature: "sig",
    bodyTextExcerpt: "Build distributed services.",
    controls: [],
    actions: [],
    clickables: [],
    headings: [],
    alerts: [],
    openedTabs: [],
    links: [
      {
        ref: "l1",
        label: "Bewerben",
        href: `${pageUrl}#bewerbung`,
        visible: true,
        destination: "page" as const,
        opensNewWindow: false,
        origin: "https://jobs.example.test",
      },
      {
        ref: "l2",
        label: "Empty hash",
        href: `${pageUrl}#`,
        visible: true,
        destination: "page" as const,
        opensNewWindow: false,
        origin: "https://jobs.example.test",
      },
      {
        ref: "l3",
        label: "Apply SPA Route",
        href: `${pageUrl}#/apply/42`,
        visible: true,
        destination: "page" as const,
        opensNewWindow: false,
        origin: "https://jobs.example.test",
      },
      {
        ref: "l4",
        label: "Candidate Form",
        href: `${pageUrl}#candidate-form`,
        visible: true,
        destination: "page" as const,
        opensNewWindow: false,
        origin: "https://jobs.example.test",
      },
      {
        ref: "l4b",
        label: "Role Section 42",
        href: `${pageUrl}#42`,
        visible: true,
        destination: "page" as const,
        opensNewWindow: false,
        origin: "https://jobs.example.test",
      },
      {
        ref: "l5",
        label: "Senior Platform Engineer",
        href: "https://ats.example.test/apply/42",
        visible: true,
        destination: "page" as const,
        opensNewWindow: false,
        origin: "https://ats.example.test",
      },
      {
        ref: "l6",
        label: "Apply now",
        href: "https://ats.example.test/apply/42",
        visible: true,
        destination: "page" as const,
        opensNewWindow: false,
        origin: "https://ats.example.test",
      },
      {
        ref: "l7",
        label: "apply   now",
        href: "https://ats.example.test/apply/42",
        visible: true,
        destination: "page" as const,
        opensNewWindow: false,
        origin: "https://ats.example.test",
      },
    ],
  } as unknown as Parameters<typeof detailReadText>[0];

  const text = detailReadText(observation, "Build distributed services.");
  expect(text).toContain(`- Bewerben → ${pageUrl}#bewerbung`);
  expect(text).toContain(`- Apply SPA Route → ${pageUrl}#/apply/42`);
  expect(text).toContain(`- Candidate Form → ${pageUrl}#candidate-form`);
  expect(text).toContain(`- Role Section 42 → ${pageUrl}#42`);
  expect(text).toContain(
    "- Senior Platform Engineer → https://ats.example.test/apply/42",
  );
  expect(text).toContain("- Apply now → https://ats.example.test/apply/42");
  expect(text).not.toContain("Empty hash");
  // Exact duplicate (case/whitespace-insensitive) is omitted.
  expect(text.match(/https:\/\/ats\.example\.test\/apply\/42/g)).toHaveLength(
    2,
  );
});

test("a positive verification can update just the employer quote from an observed API response", async () => {
  const url = "https://board.example.test/jobs/77";
  const apiUrl = "https://employer.example.test/api/jobs/77";
  const job = {
    canonicalUrl: url,
    title: "Staff Engineer",
    company: "Northwind",
    location: "Anywhere",
    description: "Build distributed services.",
    fullPostingText: true,
  };
  const page = {
    url: () => url,
    context: () => ({
      request: {
        get: () =>
          Promise.resolve({
            text: () =>
              Promise.resolve(JSON.stringify({ scope: "We hire worldwide." })),
            status: () => 200,
            statusText: () => "OK",
            headers: () => ({ "content-type": "application/json" }),
            ok: () => true,
            dispose: () => Promise.resolve(),
          }),
      },
    }),
  } as unknown as Page;
  const result = await runJobSearchAgent({
    page,
    hands: hands({
      current: rawPage({ url, bodyText: "Staff Engineer. Anywhere." }),
    }),
    config: config({
      requestedListing: {
        url,
        title: job.title,
        text: job.description,
        verifyEligibility: true,
      },
      startingUrls: [url],
    }),
    jobExtractor: { extractJobsFromPage: vi.fn(() => Promise.resolve([])) },
    llmClient: scripted([
      { name: "save_jobs_from_data", args: { jobs: [job] } },
      {
        name: "read_page_api",
        args: { url: apiUrl, reason: "Read the employer's scope." },
      },
      {
        name: "save_jobs_from_data",
        args: {
          jobs: [
            {
              ...job,
              employerPageLocation: { quote: "We hire worldwide.", apiUrl },
            },
          ],
        },
      },
      {
        name: "finish",
        args: { reason: "Open worldwide.", needsPerson: false },
      },
    ]),
  });
  expect(result.jobs).toHaveLength(1);
  expect(result.jobs[0]?.employerPageLocation).toEqual({
    quote: "We hire worldwide.",
    pageUrl: apiUrl,
  });
});

test("pre-writer verification mode removes contradictory discovery copy, carries full eligibility facts to extraction, omits closedReason, and rejects closedReason with a schema error", async () => {
  const requestedUrl = "https://board.example.test/jobs/role-77";
  const redirectedUrl =
    "https://employer.example.test/en-US/careers/job/Northland-Remote/Role_77";
  const savedAnswers = [
    {
      question: "Are you legally authorized to work in Northland?",
      answer: "No — require work permit sponsorship.",
      country: "Northland",
      savedAt: Date.parse("2026-11-15T10:00:00.000Z"),
    },
  ];
  const countryOptionFallbacks = [
    {
      primary: "Exampleia",
      fallback: "Neighborland",
      whenNeitherOffered: "skip_application" as const,
    },
  ];
  const verifyConfig = config({
    userProfile: CandidateProfileSchema.parse({
      ...config().userProfile,
      currentCountry: "Exampleia",
      citizenshipCountries: ["Exampleia"],
      spokenLanguages: [
        { id: "lang_1", language: "English", proficiency: "Fluent" },
      ],
    }),
    savedAnswers,
    countryOptionFallbacks,
    requestedListing: {
      url: requestedUrl,
      title: "Staff Platform Engineer",
      text: "Staff Platform Engineer — Remote",
      verifyEligibility: true,
    },
    startingUrls: [requestedUrl],
  });

  for (const policy of ["skip", "ask_once", "always_apply"] as const) {
    const { system } = createJobSearchPrompts({
      ...verifyConfig,
      requestedListing: {
        ...verifyConfig.requestedListing!,
        eligibilityConflictPolicy: policy,
      },
    });
    expect(system).toContain(`"eligibilityConflictBehavior":"${policy}"`);
    expect(system).toContain('"residence":{');
    expect(system).toContain("Kosovo is in Europe and EMEA");
    expect(system).toContain(
      policy === "skip" ? "Under skip, use 'place'" : "Do NOT reject with category 'place'",
    );
  }
  const prompts = createJobSearchPrompts(verifyConfig);
  expect(prompts.system).not.toContain(
    "Read the supplied address without judging fit",
  );
  expect(prompts.system).not.toContain("This is a search listing read only");
  expect(prompts.system).toContain("Pre-writer posting verification");
  expect(prompts.system).toContain(
    "NEVER use category 'closed' for a live/open posting",
  );
  expect(prompts.system).toContain("citizenshipCountries");
  expect(prompts.system).toContain("spokenLanguages");
  expect(prompts.system).toContain("savedAnswers");
  expect(prompts.system).toContain("countryOptionFallbacks");

  const selectionContext = JSON.parse(
    buildExtractionSelectionContext(
      verifyConfig,
      [
        {
          url: requestedUrl,
          category: "place",
          reason: "Northland - Remote only.",
        },
      ],
      "2026-12-08",
    ),
  ) as Record<string, unknown>;
  expect(selectionContext.today).toBe("2026-12-08");
  expect(String(selectionContext.purpose)).not.toContain("Do not assess fit");
  expect(String(selectionContext.purpose)).toContain(
    "do not reject a distinct requisition solely because it shares a title",
  );
  expect(String(selectionContext.purpose)).toContain("employerPageLocation");
  expect(selectionContext.eligibilityGuidance).toBeTruthy();
  expect(selectionContext.person).toMatchObject({
    currentCountry: "Exampleia",
    citizenshipCountries: ["Exampleia"],
    savedAnswers,
    countryOptionFallbacks,
  });
  expect(selectionContext.pageDecisions).toEqual([
    {
      url: requestedUrl,
      category: "place",
      reason: "Northland - Remote only.",
    },
  ]);

  let sawSaveSchema: Record<string, unknown> | undefined;
  const toolResults: string[] = [];
  let turn = 0;
  const result = await runJobSearchAgent({
    hands: hands({
      current: rawPage({
        url: redirectedUrl,
        title: "Staff Platform Engineer — Northland Remote",
        bodyText: "Staff Platform Engineer. Location: Northland - Remote.",
      }),
    }),
    config: verifyConfig,
    jobExtractor: {
      extractJobsFromPage: vi.fn(() => Promise.resolve([])),
    },
    llmClient: {
      chatWithTools(messages, tools) {
        const lastTool = [...messages].reverse().find((m) => m.role === "tool");
        if (lastTool?.content) toolResults.push(String(lastTool.content));
        const saveDef = tools.find(
          (tool) => tool.function.name === "save_jobs_from_data",
        );
        const jobsProp = (
          saveDef?.function.parameters as {
            properties?: {
              jobs?: { items?: { properties?: Record<string, unknown> } };
            };
          }
        )?.properties?.jobs?.items?.properties;
        sawSaveSchema = jobsProp;

        turn += 1;
        if (turn === 1) {
          return Promise.resolve({
            content: "",
            toolCalls: [
              {
                id: "save-closed-reason",
                type: "function" as const,
                function: {
                  name: "save_jobs_from_data",
                  arguments: JSON.stringify({
                    jobs: [
                      {
                        canonicalUrl: requestedUrl,
                        title: "Staff Platform Engineer",
                        company: "Northwind",
                        location: "Northland - Remote",
                        description:
                          "Live open posting restricted to Northland residents.",
                        fullPostingText: true,
                        closedReason:
                          "Not closed: posting is live, but Northland - Remote only.",
                      },
                    ],
                  }),
                },
              },
            ],
          });
        }
        if (turn === 2) {
          return Promise.resolve({
            content: "",
            toolCalls: [
              {
                id: "save-place-rejection",
                type: "function" as const,
                function: {
                  name: "save_jobs_from_data",
                  arguments: JSON.stringify({
                    jobs: [
                      {
                        canonicalUrl: requestedUrl,
                        title: "Staff Platform Engineer",
                        company: "Northwind",
                        location: "Northland - Remote",
                        description:
                          "Live open posting restricted to Northland residents.",
                        fullPostingText: true,
                        employerPageLocation: { quote: "Northland - Remote" },
                        rejection: {
                          category: "place",
                          reason:
                            "Posting is live and open but restricted to Northland - Remote.",
                        },
                        requestedListingMatch: {
                          same: true,
                          reason: "Same Staff Platform Engineer vacancy.",
                        },
                      },
                    ],
                  }),
                },
              },
            ],
          });
        }
        return Promise.resolve({
          content: "",
          toolCalls: [
            {
              id: "finish-verify",
              type: "function" as const,
              function: {
                name: "finish",
                arguments: JSON.stringify({
                  reason: "Live posting confirmed Northland - Remote only.",
                  needsPerson: false,
                }),
              },
            },
          ],
        });
      },
    },
  });

  expect(sawSaveSchema).toBeDefined();
  expect(sawSaveSchema).not.toHaveProperty("closedReason");
  expect(sawSaveSchema).toHaveProperty("employerPageLocation");
  expect(result.jobs[0]?.employerPageLocation).toEqual({
    quote: "Northland - Remote",
    pageUrl: redirectedUrl,
  });
  expect(
    (
      sawSaveSchema?.rejection as {
        properties?: { category?: { enum?: string[] } };
      }
    )?.properties?.category?.enum,
  ).toEqual([
    "closed",
    "place",
    "not_a_listing",
    "person_exclusion",
    "unreadable",
  ]);
  expect(
    toolResults.some((content) =>
      content.includes(
        "Use rejection: { category, reason } instead of closedReason",
      ),
    ),
  ).toBe(true);
  expect(result.jobs).toHaveLength(1);
  expect(result.jobs[0]?.searchRejection).toEqual({
    category: "place",
    reason: "Posting is live and open but restricted to Northland - Remote.",
  });
});

test("non-verification save_jobs_from_data rejects closedReason paired with a non-closed rejection instead of silently overwriting it as closed", async () => {
  const toolResults: string[] = [];
  let turn = 0;
  const result = await runJobSearchAgent({
    hands: hands({
      current: rawPage({
        url: "https://jobs.example.test/job/88",
        title: "Backend Engineer",
        bodyText: "Backend Engineer — live role for Westland residents only.",
      }),
    }),
    config: config({
      requestedListing: {
        url: "https://jobs.example.test/job/88",
        title: "Backend Engineer",
        text: "Backend Engineer — Remote",
      },
      startingUrls: ["https://jobs.example.test/job/88"],
    }),
    jobExtractor: {
      extractJobsFromPage: vi.fn(() => Promise.resolve([])),
    },
    llmClient: {
      chatWithTools(messages) {
        const lastTool = [...messages].reverse().find((m) => m.role === "tool");
        if (lastTool?.content) toolResults.push(String(lastTool.content));
        turn += 1;
        if (turn === 1) {
          return Promise.resolve({
            content: "",
            toolCalls: [
              {
                id: "save-conflict",
                type: "function" as const,
                function: {
                  name: "save_jobs_from_data",
                  arguments: JSON.stringify({
                    jobs: [
                      {
                        canonicalUrl: "https://jobs.example.test/job/88",
                        title: "Backend Engineer",
                        company: "Northwind",
                        location: "Westland",
                        description: "Live open Westland-only role.",
                        fullPostingText: true,
                        closedReason: "Westland residents only",
                        rejection: {
                          category: "place",
                          reason: "Westland residents only.",
                        },
                      },
                    ],
                  }),
                },
              },
            ],
          });
        }
        if (turn === 2) {
          return Promise.resolve({
            content: "",
            toolCalls: [
              {
                id: "save-clean-place",
                type: "function" as const,
                function: {
                  name: "save_jobs_from_data",
                  arguments: JSON.stringify({
                    jobs: [
                      {
                        canonicalUrl: "https://jobs.example.test/job/88",
                        title: "Backend Engineer",
                        company: "Northwind",
                        location: "Westland",
                        description: "Live open Westland-only role.",
                        fullPostingText: true,
                        rejection: {
                          category: "place",
                          reason: "Westland residents only.",
                        },
                      },
                    ],
                  }),
                },
              },
            ],
          });
        }
        return Promise.resolve({
          content: "",
          toolCalls: [
            {
              id: "finish-conflict",
              type: "function" as const,
              function: {
                name: "finish",
                arguments: JSON.stringify({
                  reason: "Recorded live region restriction as place.",
                  needsPerson: false,
                }),
              },
            },
          ],
        });
      },
    },
  });

  expect(
    toolResults.some((content) =>
      content.includes(
        "Do not pass closedReason alongside rejection.category 'place'",
      ),
    ),
  ).toBe(true);
  expect(result.jobs).toHaveLength(1);
  expect(result.jobs[0]?.searchRejection).toEqual({
    category: "place",
    reason: "Westland residents only.",
  });
});

test.each(["redirected_extract", "empty_extract"] as const)(
  "extract_jobs job_detail preserves requestedListing place rejection across redirects and empty extractor output (%s)",
  async (variant) => {
    const requestedUrl = "https://board.example.test/jobs/role-99";
    const landedUrl =
      "https://ats.example.test/en-US/careers/job/Northland-Remote/Role_99";
    const result = await runJobSearchAgent({
      hands: hands({
        current: rawPage({
          url: landedUrl,
          title: "Principal Engineer — Northland Remote",
          bodyText: "Principal Engineer. Hiring in Northland only.",
        }),
      }),
      config: config({
        requestedListing: {
          url: requestedUrl,
          title: "Principal Engineer",
          text: "Principal Engineer — Remote",
          verifyEligibility: true,
        },
        startingUrls: [requestedUrl],
      }),
      jobExtractor: {
        extractJobsFromPage: vi.fn(() =>
          Promise.resolve(
            variant === "redirected_extract"
              ? [
                  {
                    canonicalUrl: landedUrl,
                    sourceJobId: "Role_99",
                    title: "Principal Engineer",
                    company: "Northwind",
                    location: "Northland - Remote",
                    description:
                      "Build distributed services. Must reside in Northland.",
                    workMode: ["remote" as const],
                    salaryText: null,
                    summary: null,
                    postedAt: null,
                    applyPath: "unknown" as const,
                    easyApplyEligible: false,
                    keySkills: [],
                    requestedListingMatch: {
                      same: true,
                      reason: "Same Principal Engineer vacancy after redirect.",
                    },
                  },
                ]
              : [],
          ),
        ),
      },
      llmClient: scripted([
        {
          name: "extract_jobs",
          args: {
            pageType: "job_detail",
            employerPageLocation: {
              quote: "Hiring in Northland only.",
              location: "Northland",
            },
            rejected: [
              {
                url: requestedUrl,
                category: "place",
                reason: "Live employer page restricts hiring to Northland.",
              },
            ],
          },
        },
        {
          name: "finish",
          args: {
            reason: "Employer page restricts hiring to Northland.",
            needsPerson: false,
          },
        },
      ]),
    });

    expect(result.jobs).toHaveLength(1);
    expect(result.jobs[0]?.employerPageLocation).toEqual({
      quote: "Hiring in Northland only.",
      location: "Northland",
      pageUrl: landedUrl,
    });
    expect(result.jobs[0]?.searchRejection).toEqual({
      category: "place",
      reason: "Live employer page restricts hiring to Northland.",
    });
  },
);

test("extract_jobs does not misbind requestedListing rejections onto unidentified B, preserves explicit requestedListing rejections alongside mismatch B, and does not let later enriched reads wipe an explicit rejection", async () => {
  const requestedUrlA = "https://board.example.test/jobs/role-A";
  const otherUrlB = "https://employer.example.test/jobs/role-B";

  // 1. Unidentified B (omits requestedListingMatch) is NOT stamped with A's rejection; A's rejection is preserved on requestedUrlA.
  const resUnidentified = await runJobSearchAgent({
    hands: hands({
      current: rawPage({
        url: otherUrlB,
        title: "Role B",
        bodyText: "Role B body",
      }),
    }),
    config: config({
      requestedListing: {
        url: requestedUrlA,
        title: "Role A",
        text: "Role A text",
        verifyEligibility: true,
      },
      startingUrls: [requestedUrlA],
    }),
    jobExtractor: {
      extractJobsFromPage: vi.fn(() =>
        Promise.resolve([
          {
            canonicalUrl: otherUrlB,
            sourceJobId: "role-B",
            title: "Role B",
            company: "Northwind",
            location: "Remote",
            description: "Other role B.",
            workMode: ["remote" as const],
            salaryText: null,
            summary: null,
            postedAt: null,
            applyPath: "unknown" as const,
            easyApplyEligible: false,
            keySkills: [],
          },
        ]),
      ),
    },
    llmClient: scripted([
      {
        name: "extract_jobs",
        args: {
          pageType: "job_detail",
          rejected: [
            {
              url: requestedUrlA,
              category: "place",
              reason: "Role A requires Northland residence.",
            },
          ],
        },
      },
      { name: "finish", args: { reason: "Done.", needsPerson: false } },
    ]),
  });
  const savedB = resUnidentified.jobs.find((j) => j.canonicalUrl === otherUrlB);
  const savedA = resUnidentified.jobs.find(
    (j) => j.canonicalUrl === requestedUrlA,
  );
  expect(savedB?.searchRejection).toBeUndefined();
  expect(savedA?.searchRejection).toEqual({
    category: "place",
    reason: "Role A requires Northland residence.",
  });

  // 2. Explicit mismatch B (same: false) does not discard the browser model's explicit rejection for requestedUrlA.
  const resMismatch = await runJobSearchAgent({
    hands: hands({
      current: rawPage({
        url: otherUrlB,
        title: "Role B",
        bodyText: "Role B body",
      }),
    }),
    config: config({
      requestedListing: {
        url: requestedUrlA,
        title: "Role A",
        text: "Role A text",
        verifyEligibility: true,
      },
      startingUrls: [requestedUrlA],
    }),
    jobExtractor: {
      extractJobsFromPage: vi.fn(() =>
        Promise.resolve([
          {
            canonicalUrl: otherUrlB,
            sourceJobId: "role-B",
            title: "Role B",
            company: "Northwind",
            location: "Remote",
            description: "Other role B.",
            workMode: ["remote" as const],
            salaryText: null,
            summary: null,
            postedAt: null,
            applyPath: "unknown" as const,
            easyApplyEligible: false,
            keySkills: [],
            requestedListingMatch: {
              same: false,
              reason: "Opened Role B instead of Role A.",
            },
          },
        ]),
      ),
    },
    llmClient: scripted([
      {
        name: "extract_jobs",
        args: {
          pageType: "job_detail",
          rejected: [
            {
              url: requestedUrlA,
              category: "closed",
              reason: "Role A expired and redirected to another opening.",
            },
          ],
        },
      },
      { name: "finish", args: { reason: "Done.", needsPerson: false } },
    ]),
  });
  expect(
    resMismatch.jobs.find((j) => j.canonicalUrl === requestedUrlA)
      ?.searchRejection,
  ).toEqual({
    category: "closed",
    reason: "Role A expired and redirected to another opening.",
  });

  // 3. A later extract_jobs(job_detail) omitting searchRejection does not silently wipe an earlier explicit detail rejection.
  const resProtect = await runJobSearchAgent({
    hands: hands({
      current: rawPage({
        url: requestedUrlA,
        title: "Role A",
        bodyText: "Role A — Northland Remote only.",
      }),
    }),
    config: config({
      requestedListing: {
        url: requestedUrlA,
        title: "Role A",
        text: "Role A text",
        verifyEligibility: true,
      },
      startingUrls: [requestedUrlA],
    }),
    jobExtractor: {
      extractJobsFromPage: vi.fn(() =>
        Promise.resolve([
          {
            canonicalUrl: requestedUrlA,
            sourceJobId: "role-A",
            title: "Role A",
            company: "Northwind",
            location: "Northland - Remote",
            description: "Full description without rejection field.",
            workMode: ["remote" as const],
            salaryText: null,
            summary: null,
            postedAt: null,
            applyPath: "unknown" as const,
            easyApplyEligible: false,
            keySkills: [],
            requestedListingMatch: { same: true, reason: "Same Role A." },
          },
        ]),
      ),
    },
    llmClient: scripted([
      {
        name: "save_jobs_from_data",
        args: {
          jobs: [
            {
              canonicalUrl: requestedUrlA,
              title: "Role A",
              company: "Northwind",
              location: "Northland - Remote",
              description: "Northland - Remote only.",
              fullPostingText: true,
              rejection: {
                category: "place",
                reason: "Northland - Remote only.",
              },
            },
          ],
        },
      },
      { name: "extract_jobs", args: { pageType: "job_detail" } },
      { name: "finish", args: { reason: "Done.", needsPerson: false } },
    ]),
  });
  expect(resProtect.jobs).toHaveLength(1);
  expect(resProtect.jobs[0]?.searchRejection).toEqual({
    category: "place",
    reason: "Northland - Remote only.",
  });
});

test("search result cache invalidates when savedAnswers or countryOptionFallbacks change", () => {
  const cache = createSearchResultCache();
  const baseConfig = config({
    inventoryOnly: true,
    savedAnswers: [
      {
        question: "Authorized to work in Northland?",
        answer: "No",
        country: "NL",
      },
    ],
    countryOptionFallbacks: [
      {
        primary: "Exampleia",
        fallback: "Neighborland",
        whenNeitherOffered: "skip_application",
      },
    ],
  });
  const cachedResult = {
    source: "target_site" as const,
    jobs: [],
    steps: 1,
    visitedUrls: baseConfig.startingUrls,
    notes: [],
    transcriptMessageCount: 1,
  };
  cache.write(baseConfig, cachedResult, "index-v1");
  expect(cache.read(baseConfig, "index-v1")).not.toBeNull();
  expect(
    cache.read(
      {
        ...baseConfig,
        savedAnswers: [
          {
            question: "Authorized to work in Northland?",
            answer: "Yes",
            country: "NL",
          },
        ],
      },
      "index-v1",
    ),
  ).toBeNull();
  expect(
    cache.read(
      {
        ...baseConfig,
        countryOptionFallbacks: [],
      },
      "index-v1",
    ),
  ).toBeNull();
});

test("pre-writer eligibility verifications use distinct per-listing conversationKeys and include date, language, duplicate-send, and direct-employer-URL prompt facts", async () => {
  const captureVerify = async (overrides: Partial<AgentConfig>) => {
    const calls: Array<{
      messages: Parameters<LLMClient["chatWithTools"]>[0];
      options: Parameters<LLMClient["chatWithTools"]>[2];
    }> = [];
    const llmClient: LLMClient = {
      chatWithTools: (messages, _tools, options) => {
        calls.push({ messages, options });
        return Promise.resolve({
          toolCalls: [
            {
              id: "finish_verify",
              type: "function",
              function: {
                name: "finish",
                arguments: JSON.stringify({
                  reason: "Verified.",
                  needsPerson: false,
                }),
              },
            },
          ],
        });
      },
    };
    const runConfig = config(overrides);
    await runJobSearchAgent({
      hands: hands({
        current: rawPage({
          url: runConfig.startingUrls[0] ?? "https://ats.example.test/jobs/1",
          bodyText: "Open role description.",
        }),
      }),
      config: runConfig,
      llmClient,
      jobExtractor: { extractJobsFromPage: () => Promise.resolve([]) },
      now: () => new Date("2026-12-08T08:00:00.000Z"),
    });
    return calls[0];
  };

  const verify1 = await captureVerify({
    startingUrls: ["https://ats.example.test/acme/jobs/101"],
    promptContext: { siteLabel: "Board A" },
    requestedListing: {
      url: "https://board-a.example.test/jobs/101",
      title: "Backend Engineer",
      text: "Acme — Backend Engineer",
      verifyEligibility: true,
    },
  });
  const verify2 = await captureVerify({
    startingUrls: ["https://board-a.example.test/jobs/102"],
    promptContext: { siteLabel: "Board A" },
    requestedListing: {
      url: "https://board-a.example.test/jobs/102",
      title: "Frontend Engineer",
      text: "Beta — Frontend Engineer",
      verifyEligibility: true,
    },
  });

  // Concurrent same-board pre-writer verifications get distinct conversation keys
  // so sibling multi-turn transcripts never evict each other from the prompt cache.
  expect(verify1.options?.conversationKey).not.toBe(
    verify2.options?.conversationKey,
  );
  expect(verify1.options?.conversationKey).toContain(
    "https://board-a.example.test/jobs/101",
  );
  expect(verify2.options?.conversationKey).toContain(
    "https://board-a.example.test/jobs/102",
  );

  const systemText = verify1.messages[0]?.content ?? "";
  expect(systemText).toContain("Today's UTC date is 2026-12-08.");
  expect(systemText).toContain("already submitted");
  expect(systemText).toContain("spokenLanguages");
  expect(systemText).toContain("person_exclusion");
  const userText = verify1.messages.map((m) => m.content).join("\n");
  expect(userText).toContain(
    "opened directly at employer URL https://ats.example.test/acme/jobs/101",
  );
});

test("extract_jobs surfaces factual undated pagination progress and zero-net-new counts on undated search_results pages", async () => {
  const seenToolResults: string[] = [];
  let turn = 0;
  const pageState = {
    current: rawPage({
      url: "https://undated-board.example.test/jobs?page=1",
      bodyText: "Role A — Remote\nRole B — Remote",
    }),
  };

  await runJobSearchAgent({
    hands: hands(pageState),
    now: () => new Date("2026-12-08T12:00:00.000Z"),
    config: config({
      inventoryOnly: true,
      promptContext: {
        siteLabel: "undated board",
        searchRequest: {
          intent: "Find software engineering roles",
          breadth: "wide",
          depth: "quick",
          freshness: "recent",
          postedWithin: "week",
          sourceIds: ["target_site"],
        },
      },
      startingUrls: ["https://undated-board.example.test/jobs?page=1"],
      navigationPolicy: {
        allowedHostnames: ["undated-board.example.test"],
      },
    }),
    jobExtractor: {
      extractJobsFromPage: () =>
        Promise.resolve([
          {
            ...posting("Customer Support Rep", "Acme", "role-1"),
            canonicalUrl: "https://undated-board.example.test/jobs/1",
            postedAt: null,
            postedAtText: null,
          },
          {
            ...posting("Account Executive", "Beta", "role-2"),
            canonicalUrl: "https://undated-board.example.test/jobs/2",
            postedAt: null,
            postedAtText: null,
          },
        ]),
    },
    llmClient: {
      chatWithTools: (messages) => {
        for (const message of messages) {
          if (message.role === "tool" && typeof message.content === "string") {
            if (!seenToolResults.includes(message.content)) {
              seenToolResults.push(message.content);
            }
          }
        }
        turn += 1;
        if (turn === 1) {
          return Promise.resolve({
            toolCalls: [
              {
                id: "extract-1",
                type: "function",
                function: {
                  name: "extract_jobs",
                  arguments: JSON.stringify({ pageType: "search_results" }),
                },
              },
            ],
          });
        }
        if (turn === 2) {
          pageState.current = rawPage({
            url: "https://undated-board.example.test/jobs?page=2",
            bodyText: "Role A — Remote\nRole B — Remote",
          });
          return Promise.resolve({
            toolCalls: [
              {
                id: "extract-2",
                type: "function",
                function: {
                  name: "extract_jobs",
                  arguments: JSON.stringify({ pageType: "search_results" }),
                },
              },
            ],
          });
        }
        return Promise.resolve({
          toolCalls: [
            {
              id: "finish-undated",
              type: "function",
              function: {
                name: "finish",
                arguments: JSON.stringify({
                  coverageComplete: true,
                  remainingWork: [],
                  reason:
                    "Stopped cleanly after undated pages returned repeated listings.",
                  needsPerson: false,
                }),
              },
            },
          ],
        });
      },
    },
  });

  expect(
    seenToolResults.some((text) =>
      text.includes("Undated pagination progress:"),
    ),
  ).toBe(true);
  expect(
    seenToolResults.some((text) =>
      text.includes(
        "0 of 2 extracted cards on this page carried a posting date",
      ),
    ),
  ).toBe(true);
  expect(
    seenToolResults.some((text) =>
      text.includes(
        "2 undated pages, 2 undated cards scanned so far; 0 net-new kept",
      ),
    ),
  ).toBe(true);
});

test("continuously folds superseded browser search pages at 48K checkpoints while keeping current page, pagination facts, dates, and action history intact", async () => {
  const totalPages = 8;
  const makeSearchPage = (pageNum: number) => {
    const cards = Array.from({ length: 24 }, (_, idx) => {
      const id = (pageNum - 1) * 24 + idx;
      return `[Page item ${idx}]\nPlatform Engineer ${id} → https://jobs.example.test/jobs/${id}\nEmployer ${id} — Remote EU\nPosted ${(idx % 5) + 1} days ago\n${`Page ${pageNum} card ${idx} distributed services and APIs. `.repeat(12)}\n[End page item ${idx}]`;
    });
    return rawPage({
      url: `https://jobs.example.test/search?page=${pageNum}&sort=newest`,
      title: `Engineering Jobs — Page ${pageNum}`,
      bodyText: cards.join("\n"),
      links: Array.from({ length: 24 }, (_, idx) => {
        const id = (pageNum - 1) * 24 + idx;
        return {
          ref: `l${idx}`,
          index: idx,
          label: `Platform Engineer ${id}`,
          href: `https://jobs.example.test/jobs/${id}`,
          target: "",
          visible: true,
          topOffset: idx * 40,
        };
      }),
      actions: [
        {
          index: 0,
          label: "Next page",
          visible: true,
          disabled: pageNum === totalPages,
        },
      ],
    });
  };

  let pageNum = 1;
  const pageState = { current: makeSearchPage(1) };
  const browser = hands(pageState);
  browser.navigate = (url) => {
    const match = /page=(\d+)/u.exec(url);
    pageNum = match ? Number(match[1]) : pageNum + 1;
    pageState.current = makeSearchPage(pageNum);
    return Promise.resolve({ ok: true, url });
  };

  const requests: Parameters<LLMClient["chatWithTools"]>[0][] = [];
  const result = await runJobSearchAgent({
    hands: browser,
    config: config({ inventoryOnly: true }),
    modelContextWindowTokens: 196_000,
    jobExtractor: extractor,
    llmClient: {
      chatWithTools: (messages) => {
        requests.push(structuredClone(messages));
        const turn = requests.length;
        if (turn < totalPages) {
          return Promise.resolve({
            appendOnlyHistory: true,
            toolCalls: [
              {
                id: `nav_${turn}`,
                type: "function",
                function: {
                  name: "navigate",
                  arguments: JSON.stringify({
                    url: `https://jobs.example.test/search?page=${turn + 1}&sort=newest`,
                  }),
                },
              },
            ],
          });
        }
        return Promise.resolve({
          appendOnlyHistory: true,
          toolCalls: [
            {
              id: "finish_search",
              type: "function",
              function: {
                name: "finish",
                arguments: JSON.stringify({
                  reason: "Walked all 8 pages.",
                  coverageComplete: true,
                }),
              },
            },
          ],
        });
      },
    },
  });

  expect(result.incomplete).toBe(false);
  expect(requests).toHaveLength(totalPages);

  const turnChars = requests.map((msgs) =>
    msgs.reduce((sum, m) => sum + m.content.length, 0),
  );
  const peakCompactedChars = Math.max(...turnChars);
  const singlePageViewChars = requests[0]
    .filter((m) => m.role === "user")
    .reduce((sum, m) => sum + m.content.length, 0);
  const avgCompactedChars =
    turnChars.reduce((a, b) => a + b, 0) / turnChars.length;
  // Without 48K continuous folding, 8 full pages would exceed ~300K+ chars.
  const estimatedUncompactedPeak = singlePageViewChars * totalPages;
  const estimatedUncompactedAvg = (singlePageViewChars * (totalPages + 1)) / 2;
  console.info("Browser search 8-page compaction footprint:", {
    avgUncompactedChars: Math.round(estimatedUncompactedAvg),
    avgCompactedChars: Math.round(avgCompactedChars),
    avgReductionRatio: Number(
      (estimatedUncompactedAvg / avgCompactedChars).toFixed(2),
    ),
    peakUncompactedChars: Math.round(estimatedUncompactedPeak),
    peakCompactedChars: Math.round(peakCompactedChars),
    peakReductionRatio: Number(
      (estimatedUncompactedPeak / peakCompactedChars).toFixed(2),
    ),
  });
  expect(estimatedUncompactedPeak / peakCompactedChars).toBeGreaterThan(2.5);

  const finalTranscript = requests
    .at(-1)!
    .map((m) => m.content)
    .join("\n");
  // Latest/current page (page 8) is 100% full and never compacted.
  expect(finalTranscript).toContain("Engineering Jobs — Page 8");
  expect(finalTranscript).toContain("Platform Engineer 191");
  expect(finalTranscript).toContain(
    "Page 8 card 23 distributed services and APIs.",
  );
  // Earlier superseded pages are folded to lossless-fact receipts with URL, title,
  // pagination params, card counts, and observed date ranges intact.
  expect(finalTranscript).toContain("since replaced by");
  expect(finalTranscript).toContain("Engineering Jobs — Page 1");
  expect(finalTranscript).toContain('"page":"1"');
  expect(finalTranscript).toContain('"cards":24');
  expect(finalTranscript).toContain('"earliest":"5 days ago"');
  expect(finalTranscript).toContain('"latest":"1 days ago"');
  expect(finalTranscript).not.toContain("Page 1 card 0 distributed services");
});

test("skips re-extracting unchanged job_detail pages and identical search_results content hashes across URLs", async () => {
  const detailPage = rawPage({
    url: "https://jobs.example.test/roles/backend-1",
    title: "Backend Engineer — Northwind",
    bodyText: "Backend Engineer at Northwind. Build TypeScript services in EU.",
    links: [
      {
        index: 0,
        label: "Apply now",
        href: "https://apply.example.test/roles/backend-1",
        target: "",
        visible: true,
        topOffset: 100,
      },
    ],
  });
  const resultsPage1 = rawPage({
    url: "https://jobs.example.test/list?page=1",
    title: "Roles — Page 1",
    bodyText: "Platform Engineer 1\nNorthwind\nRemote EU",
    links: [
      {
        index: 0,
        label: "Platform Engineer 1",
        href: "https://jobs.example.test/jobs/platform-1",
        target: "",
        visible: true,
        topOffset: 40,
      },
    ],
  });
  // Dead pagination URL (?page=2) returning the exact same content & links as ?page=1.
  const resultsPage2SameContent = {
    ...resultsPage1,
    url: "https://jobs.example.test/list?page=2",
  };

  const pageState = { current: resultsPage1 };
  const browser = hands(pageState);
  browser.navigate = (url) => {
    if (url.includes("page=2")) pageState.current = resultsPage2SameContent;
    else if (url.includes("backend-1")) pageState.current = detailPage;
    return Promise.resolve({ ok: true, url });
  };

  const extractCalls: Array<{ pageUrl: string; pageType: string }> = [];
  const toolOutputs: string[] = [];
  const turns = [
    { name: "extract_jobs", args: { pageType: "search_results" } },
    {
      name: "navigate",
      args: { url: "https://jobs.example.test/list?page=2" },
    },
    { name: "extract_jobs", args: { pageType: "search_results" } },
    {
      name: "navigate",
      args: { url: "https://jobs.example.test/roles/backend-1" },
    },
    { name: "extract_jobs", args: { pageType: "job_detail" } },
    { name: "extract_jobs", args: { pageType: "job_detail" } },
    { name: "finish", args: { reason: "Done.", coverageComplete: true } },
  ];
  let turn = 0;

  await runJobSearchAgent({
    hands: browser,
    config: config(),
    jobExtractor: {
      extractJobsFromPage: (req) => {
        extractCalls.push({ pageUrl: req.pageUrl, pageType: req.pageType });
        if (req.pageType === "job_detail") {
          return Promise.resolve([
            posting("Backend Engineer", "Northwind", "backend-1"),
          ]);
        }
        return Promise.resolve([
          posting("Platform Engineer 1", "Northwind", "platform-1"),
        ]);
      },
    },
    llmClient: {
      chatWithTools: (messages) => {
        const last = messages.at(-1);
        if (last?.role === "tool") toolOutputs.push(last.content);
        const next = turns[Math.min(turn, turns.length - 1)];
        turn += 1;
        return Promise.resolve({
          toolCalls: [
            {
              id: `c_${turn}`,
              type: "function",
              function: {
                name: next.name,
                arguments: JSON.stringify(next.args),
              },
            },
          ],
        });
      },
    },
  });

  // Only 1 search_results extraction (page=2 had identical content hash) and
  // only 1 job_detail extraction (2nd call on unchanged detail page skipped!).
  expect(extractCalls).toEqual([
    {
      pageUrl: "https://jobs.example.test/list?page=1",
      pageType: "search_results",
    },
    {
      pageUrl: "https://jobs.example.test/roles/backend-1",
      pageType: "job_detail",
    },
  ]);
  expect(
    toolOutputs.filter((out) => out.includes("have not changed")),
  ).toHaveLength(2);
});

test("cross-URL content-hash hits still advance pagination progress for distinct page URLs, and changed rejections bypass part caches", async () => {
  const linkedCardText = [
    "[Page item 1]",
    "[data-job-url: https://jobs.example.test/roles/role-a]",
    "Platform Engineer A — Northwind — Remote",
  ].join("\n");
  const makePage = (url: string) =>
    rawPage({
      url,
      title: "Undated Board",
      bodyText: linkedCardText,
      links: [],
    });
  const pageState = {
    current: makePage("https://jobs.example.test/board?page=1"),
  };
  const browser = hands(pageState);
  browser.readLinkedText = () => Promise.resolve(linkedCardText);
  browser.navigate = (url) => {
    pageState.current = makePage(url);
    return Promise.resolve({ ok: true, url });
  };

  const extractionCalls: Array<{
    pageUrl: string;
    selectionContext: string | undefined;
  }> = [];
  const toolOutputs: string[] = [];
  const turns = [
    { name: "extract_jobs", args: { pageType: "search_results" } },
    {
      name: "navigate",
      args: { url: "https://jobs.example.test/board?page=2" },
    },
    { name: "extract_jobs", args: { pageType: "search_results" } },
    {
      name: "navigate",
      args: { url: "https://jobs.example.test/board?page=3" },
    },
    { name: "extract_jobs", args: { pageType: "search_results" } },
    // Same page with a NEW rejection must miss both whole-page and part caches.
    {
      name: "extract_jobs",
      args: {
        pageType: "search_results",
        rejected: [
          {
            url: "https://jobs.example.test/roles/role-a",
            category: "place",
            reason: "Not eligible from candidate location.",
          },
        ],
      },
    },
    { name: "finish", args: { reason: "Done.", coverageComplete: true } },
  ];
  let turn = 0;

  await runJobSearchAgent({
    hands: browser,
    config: config(),
    jobExtractor: {
      extractJobsFromPage: (req) => {
        extractionCalls.push({
          pageUrl: req.pageUrl,
          selectionContext: req.selectionContext,
        });
        return Promise.resolve([
          {
            ...posting("Platform Engineer A", "Northwind", "role-a"),
            canonicalUrl: "https://jobs.example.test/roles/role-a",
            postedAt: null,
          },
        ]);
      },
    },
    llmClient: {
      chatWithTools: (messages) => {
        const last = messages.at(-1);
        if (last?.role === "tool") toolOutputs.push(last.content);
        const next = turns[Math.min(turn, turns.length - 1)];
        turn += 1;
        return Promise.resolve({
          toolCalls: [
            {
              id: `p_${turn}`,
              type: "function",
              function: {
                name: next.name,
                arguments: JSON.stringify(next.args),
              },
            },
          ],
        });
      },
    },
  });

  // Pages 2 & 3 skipped redundant AI extraction (only 1 initial call + 1 after new rejection).
  expect(extractionCalls).toHaveLength(2);
  expect(extractionCalls[0]?.pageUrl).toBe(
    "https://jobs.example.test/board?page=1",
  );
  expect(extractionCalls[1]?.selectionContext).toContain(
    "Not eligible from candidate location.",
  );
  // Distinct page URLs advanced undated pagination progress across all 3 pages!
  const paginationNotes = toolOutputs.filter((out) =>
    out.includes("Undated pagination progress:"),
  );
  expect(paginationNotes).toHaveLength(3);
  expect(paginationNotes[2]).toContain("3 undated pages");
  expect(paginationNotes[2]).toContain(
    "2 consecutive pages with 0 new unique URLs",
  );
});

test("readResultsPage automatically halves oversized chunks when the extraction route reports an input-limit error", async () => {
  const cards = Array.from({ length: 30 }, (_, index) =>
    [
      `Backend Engineer ${index}`,
      `Northwind ${index} — Remote`,
      `Posted 2 days ago`,
      "Build reliable services and data pipelines. ".repeat(24),
    ].join("\n"),
  );
  const fullText = cards.join("\n");
  expect(fullText.length).toBeGreaterThan(30_000);
  const links = cards.map((_, index) => ({
    index,
    label: `Backend Engineer ${index}`,
    href: `https://jobs.example.test/roles/be-${index}`,
    target: "",
    visible: true,
    topOffset: index * 40,
  }));
  const resultsObs = rawPage({
    url: "https://jobs.example.test/big-board",
    title: "Big Board",
    bodyText: fullText,
    links,
  });

  const attemptedLengths: number[] = [];
  let turn = 0;
  const result = await runJobSearchAgent({
    hands: hands({ current: resultsObs }),
    config: config(),
    // Large search-agent window so initial part is 36K, simulating a smaller separate extraction route.
    modelContextWindowTokens: 196_000,
    jobExtractor: {
      extractJobsFromPage: (req) => {
        attemptedLengths.push(req.pageText.length);
        if (req.pageText.length > 20_000) {
          return Promise.reject(
            new Error(
              "The complete context for extractJobsFromPage exceeds the model's input limit; no candidate facts or listing details were omitted.",
            ),
          );
        }
        const matched = links
          .filter((l) => req.pageText.includes(l.label))
          .map((l) => ({
            ...posting(l.label, "Northwind", l.href.split("/").pop() ?? "x"),
            canonicalUrl: l.href,
          }));
        return Promise.resolve(matched);
      },
    },
    llmClient: {
      chatWithTools: () => {
        turn += 1;
        return Promise.resolve({
          toolCalls: [
            {
              id: `split_${turn}`,
              type: "function",
              function:
                turn === 1
                  ? {
                      name: "extract_jobs",
                      arguments: JSON.stringify({ pageType: "search_results" }),
                    }
                  : {
                      name: "finish",
                      arguments: JSON.stringify({
                        reason: "Done.",
                        coverageComplete: true,
                      }),
                    },
            },
          ],
        });
      },
    },
  });

  expect(attemptedLengths.some((len) => len > 20_000)).toBe(true);
  expect(result.jobs).toHaveLength(30);
});

test("known-posting annotations mark already-applied/shortlisted cards on listing views and skip LLM extraction when all structured cards are locked and no unframed listings remain", async () => {
  const appliedUrl = "https://jobs.example.test/roles/applied-7422";
  const shortlistedUrl = "https://jobs.example.test/roles/shortlisted-7423";
  const pageText = [
    `[Page item 1]\nSenior Backend Engineer → ${appliedUrl}\nAcme Corp — Prishtina\n[End page item 1]`,
    `[Page item 2]\nPlatform Engineer → ${shortlistedUrl}\nBeta Labs — Remote\n[End page item 2]`,
    "Next page → https://jobs.example.test/jobs?page=3",
  ].join("\n");
  const resultsObs = rawPage({
    url: "https://jobs.example.test/jobs?page=2",
    title: "Open Roles — Page 2",
    bodyText: pageText,
    links: [
      {
        index: 0,
        label: "Senior Backend Engineer",
        href: appliedUrl,
        target: "",
        visible: true,
        topOffset: 40,
      },
      {
        index: 1,
        label: "Platform Engineer",
        href: shortlistedUrl,
        target: "",
        visible: true,
        topOffset: 80,
      },
    ],
  });

  const lookupKnownUrls = Object.assign(
    (urls: readonly string[]) =>
      Promise.resolve(
        urls.filter((url) => url === appliedUrl || url === shortlistedUrl),
      ),
    {
      lookupKnownPostings: (queries: readonly { url?: string | null }[]) => {
        const out = new Map<
          number,
          {
            status: "applied" | "shortlisted";
            locked: boolean;
            matchedBy: "url";
            complete: boolean;
          }
        >();
        queries.forEach((query, index) => {
          if (query.url === appliedUrl) {
            out.set(index, {
              status: "applied",
              locked: true,
              matchedBy: "url",
              complete: true,
            });
          } else if (query.url === shortlistedUrl) {
            out.set(index, {
              status: "shortlisted",
              locked: true,
              matchedBy: "url",
              complete: true,
            });
          }
        });
        return Promise.resolve(out);
      },
    },
  );

  const extractJobsFromPage = vi.fn<JobExtractor["extractJobsFromPage"]>(() =>
    Promise.resolve([]),
  );
  const seenPrompts: string[] = [];
  let turn = 0;

  const result = await runJobSearchAgent({
    hands: hands({ current: resultsObs }),
    config: config({
      inventoryOnly: true,
      lookupKnownUrls,
    }),
    jobExtractor: { extractJobsFromPage },
    llmClient: {
      chatWithTools: (messages) => {
        seenPrompts.push(
          messages
            .map((m) => (typeof m.content === "string" ? m.content : ""))
            .join("\n---\n"),
        );
        turn += 1;
        return Promise.resolve({
          toolCalls: [
            {
              id: `known_${turn}`,
              type: "function" as const,
              function:
                turn === 1
                  ? {
                      name: "extract_jobs",
                      arguments: JSON.stringify({ pageType: "search_results" }),
                    }
                  : {
                      name: "finish",
                      arguments: JSON.stringify({
                        reason: "All cards on this page are already known.",
                        coverageComplete: true,
                      }),
                    },
            },
          ],
        });
      },
    },
  });

  // Zero-LLM fast-path: all 2 structured cards were locked in DB and only a
  // pagination link remained outside item wrappers.
  expect(extractJobsFromPage).not.toHaveBeenCalled();
  expect(result.jobs).toEqual([]);
  // First turn observation carried [already applied], [already shortlisted], and coverage counts.
  expect(seenPrompts[0]).toContain("[Page item 1] [already applied]");
  expect(seenPrompts[0]).toContain("[Page item 2] [already shortlisted]");
  expect(seenPrompts[0]).toContain(
    "Known-posting coverage on this view: 0 new, 2 already known (1 already applied, 1 already shortlisted).",
  );
  // Second turn received the zero-LLM extract_jobs tool result with coverage + pagination progress.
  expect(seenPrompts[1]).toContain(
    "No new postings were read from this page. Already-saved cards (1 already applied, 1 already shortlisted) were omitted before reading.",
  );
  expect(seenPrompts[1]).toContain(
    "Known-posting coverage on this view: 0 new, 2 already known (1 already applied, 1 already shortlisted).",
  );
  expect(seenPrompts[1]).toContain("2 already-saved listings were skipped");
});

test("extraction still runs when unframed featured links sit outside locked page items or when unapplied found cards remain, and Thorough prompts never instruct early stop on known cards", async () => {
  const appliedUrl = "https://jobs.example.test/roles/applied-7422";
  const featuredUrl = "https://jobs.example.test/roles/featured-9999";
  const foundUrl = "https://jobs.example.test/roles/unapplied-found";
  const resultsObs = rawPage({
    url: "https://jobs.example.test/jobs?page=1",
    title: "Open Roles",
    bodyText: [
      `Featured: Principal Engineer → ${featuredUrl}`,
      `[Page item 1]\nSenior Backend Engineer → ${appliedUrl}\nAcme\n[End page item 1]`,
      `[Page item 2]\nSaved Unapplied Role → ${foundUrl}\nBeta\n[End page item 2]`,
    ].join("\n"),
    links: [],
  });

  const lookupKnownUrls = Object.assign(
    (urls: readonly string[]) =>
      Promise.resolve(urls.filter((url) => url === appliedUrl)),
    {
      lookupKnownPostings: (queries: readonly { url?: string | null }[]) => {
        const out = new Map<
          number,
          {
            status: "applied" | "saved";
            locked: boolean;
            matchedBy: "url";
            complete: boolean;
          }
        >();
        queries.forEach((query, index) => {
          if (query.url === appliedUrl) {
            out.set(index, {
              status: "applied",
              locked: true,
              matchedBy: "url",
              complete: true,
            });
          } else if (query.url === foundUrl) {
            out.set(index, {
              status: "saved",
              locked: false,
              matchedBy: "url",
              complete: true,
            });
          }
        });
        return Promise.resolve(out);
      },
    },
  );

  const extractJobsFromPage = vi.fn<JobExtractor["extractJobsFromPage"]>(
    ({ pageText }) => {
      expect(pageText).not.toContain(appliedUrl);
      expect(pageText).toContain(featuredUrl);
      expect(pageText).toContain(foundUrl);
      return Promise.resolve([
        {
          ...posting("Principal Engineer", "FeaturedCo", "featured-9999"),
          canonicalUrl: featuredUrl,
        },
        {
          ...posting("Saved Unapplied Role", "Beta", "found-1"),
          canonicalUrl: foundUrl,
        },
      ]);
    },
  );
  const systemPrompts: string[] = [];
  let turn = 0;

  const result = await runJobSearchAgent({
    hands: hands({ current: resultsObs }),
    config: config({
      inventoryOnly: true,
      lookupKnownUrls,
      promptContext: {
        ...config().promptContext,
        searchRequest: {
          intent: "",
          freshness: "any",
          sourceIds: ["board"],
          depth: "thorough",
        },
      },
    }),
    jobExtractor: { extractJobsFromPage },
    llmClient: {
      chatWithTools: (messages) => {
        if (messages[0]?.role === "system") {
          systemPrompts.push(String(messages[0].content));
        }
        turn += 1;
        return Promise.resolve({
          toolCalls: [
            {
              id: `unframed_${turn}`,
              type: "function" as const,
              function:
                turn === 1
                  ? {
                      name: "extract_jobs",
                      arguments: JSON.stringify({ pageType: "search_results" }),
                    }
                  : {
                      name: "finish",
                      arguments: JSON.stringify({
                        reason: "Done.",
                        coverageComplete: true,
                      }),
                    },
            },
          ],
        });
      },
    },
  });

  expect(extractJobsFromPage).toHaveBeenCalledTimes(1);
  // Locked applied posting was omitted; both unframed featured role and
  // unapplied `found` posting flowed through so closure/edit detection stays intact.
  expect(result.jobs.map((j) => j.canonicalUrl).sort()).toEqual([
    featuredUrl,
    foundUrl,
  ]);
  expect(systemPrompts[0]).toContain(
    "In Thorough search, already-known cards from earlier runs are never a reason to stop paginating",
  );
  expect(systemPrompts[0]).not.toContain(
    "when the current view or consecutive pages show 0 new cards and only already-known listings, stop cleanly",
  );
});

test("unstructured listing extraction annotates known extracted cards, suppresses exact-match locked postings, and keeps incomplete found rows readable", async () => {
  const appliedUrl = "https://jobs.example.test/roles/locked-applied";
  const incompleteUrl = "https://jobs.example.test/roles/incomplete-found";
  const freshUrl = "https://jobs.example.test/roles/brand-new";
  // Unstructured listing text (no [Page item N] wrappers) so extractJobsFromPage runs.
  const resultsObs = rawPage({
    url: "https://jobs.example.test/board",
    title: "Board",
    bodyText:
      "Senior Backend Engineer — Acme\nLegacy Role — Beta\nStaff Systems Engineer — Gamma",
    links: [],
  });

  const lookupKnownUrls = Object.assign(
    (urls: readonly string[]) =>
      Promise.resolve(urls.filter((url) => url === appliedUrl)),
    {
      lookupKnownPostings: (queries: readonly { url?: string | null }[]) => {
        const out = new Map<
          number,
          {
            status: "applied" | "saved";
            locked: boolean;
            matchedBy: "url";
            complete: boolean;
          }
        >();
        queries.forEach((query, index) => {
          if (query.url === appliedUrl) {
            out.set(index, {
              status: "applied",
              locked: true,
              matchedBy: "url",
              complete: true,
            });
          } else if (query.url === incompleteUrl) {
            out.set(index, {
              status: "saved",
              locked: false,
              matchedBy: "url",
              complete: false,
            });
          }
        });
        return Promise.resolve(out);
      },
    },
  );

  const toolResults: string[] = [];
  let turn = 0;
  const result = await runJobSearchAgent({
    hands: hands({ current: resultsObs }),
    config: config({
      inventoryOnly: true,
      lookupKnownUrls,
    }),
    jobExtractor: {
      extractJobsFromPage: () =>
        Promise.resolve([
          {
            ...posting("Senior Backend Engineer", "Acme", "locked"),
            canonicalUrl: appliedUrl,
          },
          {
            ...posting("Legacy Role", "Beta", "incomplete"),
            canonicalUrl: incompleteUrl,
          },
          {
            ...posting("Staff Systems Engineer", "Gamma", "fresh"),
            canonicalUrl: freshUrl,
          },
        ]),
    },
    llmClient: {
      chatWithTools: (messages) => {
        for (const msg of messages) {
          if (msg.role === "tool" && typeof msg.content === "string") {
            toolResults.push(msg.content);
          }
        }
        turn += 1;
        return Promise.resolve({
          toolCalls: [
            {
              id: `unstruct_${turn}`,
              type: "function" as const,
              function:
                turn === 1
                  ? {
                      name: "extract_jobs",
                      arguments: JSON.stringify({ pageType: "search_results" }),
                    }
                  : {
                      name: "finish",
                      arguments: JSON.stringify({
                        reason: "Done.",
                        coverageComplete: true,
                      }),
                    },
            },
          ],
        });
      },
    },
  });

  // Exact-match applied posting suppressed from collected; incomplete found + brand-new kept!
  expect(result.jobs.map((j) => j.canonicalUrl).sort()).toEqual([
    freshUrl,
    incompleteUrl,
  ]);
  expect(toolResults.join("\n")).toContain(
    "Senior Backend Engineer at Acme [already applied]",
  );
  expect(toolResults.join("\n")).toContain(
    "Legacy Role at Beta [already saved — incomplete]",
  );
});

test("master-detail careers split pane (PostHog pattern) refreshes extraction on same-URL role button clicks and collects distinct role URLs", async () => {
  const careersUrl = "https://posthog.example.test/careers";
  const roles = [
    {
      ref: "role_btn_1",
      title: "AI Research Engineer",
      location: "Remote (Hybrid UK)",
      href: "https://posthog.example.test/careers/ai-research-engineer",
    },
    {
      ref: "role_btn_2",
      title: "Site Reliability Engineer",
      location: "Remote (US/EU)",
      href: "https://posthog.example.test/careers/site-reliability-engineer",
    },
  ] as const;
  let activeIndex = 0;
  const renderObservation = () => {
    const active = roles[activeIndex];
    const bodyText = [
      "Open roles at PostHog",
      ...roles.map((r) => r.title),
      `Selected role: ${active.title}`,
      `Location: ${active.location}`,
      `Read more → ${active.href}`,
    ].join("\n");
    return rawPage({
      url: careersUrl,
      title: "Careers - PostHog",
      bodyText,
      links: [
        {
          index: 0,
          label: "Read more",
          href: active.href,
          target: "",
          visible: true,
          topOffset: 420,
        },
      ],
      actions: roles.map((r, index) => ({
        index,
        ref: r.ref,
        label: r.title,
        visible: true,
        disabled: false,
      })),
    });
  };
  const pageState = { current: renderObservation() };
  const browser = hands(pageState);
  browser.readLinkedText = () => Promise.resolve(pageState.current.bodyText);
  browser.clickElement = (ref) => {
    const nextIdx = roles.findIndex((r) => r.ref === ref);
    if (nextIdx >= 0) {
      activeIndex = nextIdx;
      pageState.current = renderObservation();
    }
    return Promise.resolve({ ok: true, observedValue: "" });
  };

  const extractedUrls: string[] = [];
  const turns = [
    { name: "extract_jobs", args: { pageType: "search_results" } },
    { name: "click", args: { ref: "role_btn_2" } },
    { name: "extract_jobs", args: { pageType: "search_results" } },
    { name: "finish", args: { reason: "Read all open roles.", coverageComplete: true } },
  ];
  let turn = 0;

  const result = await runJobSearchAgent({
    hands: browser,
    config: config({
      startingUrls: [careersUrl],
      inventoryOnly: true,
    }),
    jobExtractor: {
      extractJobsFromPage: (req) => {
        const matched = roles.find((r) => req.pageText.includes(r.href));
        if (!matched) return Promise.resolve([]);
        extractedUrls.push(matched.href);
        return Promise.resolve([
          {
            ...posting(matched.title, "PostHog", matched.ref),
            canonicalUrl: matched.href,
            location: matched.location,
            postedAt: null,
          },
        ]);
      },
    },
    llmClient: {
      chatWithTools: () => {
        const next = turns[Math.min(turn, turns.length - 1)];
        turn += 1;
        return Promise.resolve({
          toolCalls: [
            {
              id: `ph_${turn}`,
              type: "function",
              function: {
                name: next.name,
                arguments: JSON.stringify(next.args),
              },
            },
          ],
        });
      },
    },
  });

  expect(extractedUrls).toEqual([roles[0].href, roles[1].href]);
  expect(result.jobs.map((job) => job.canonicalUrl)).toEqual([
    roles[0].href,
    roles[1].href,
  ]);
  expect(result.incomplete).toBe(false);
});
