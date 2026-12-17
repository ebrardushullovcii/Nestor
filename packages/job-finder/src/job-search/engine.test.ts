import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type {
  AgentDiscoveryOptions,
  BrowserSessionRuntime,
} from "@nestor/browser-runtime";
import { readRenderedPageHtml } from "@nestor/browser-runtime";
import { chromium } from "playwright";
import {
  createDeterministicJobFinderAiClient,
  createJobFinderAiClientFromEnvironment,
  type JobFinderAiClient,
} from "@nestor/ai-providers";
import {
  DiscoveryPageReadError,
  DiscoveryRunResultSchema,
  JobDiscoveryTargetSchema,
  JobSearchSettingsSchema,
  SourceDebugPhaseEvidenceSchema,
} from "@nestor/contracts";
import { openJobStore } from "@nestor/db/job-store";
import { expect, test, vi } from "vitest";
import { createSeed } from "../test-fixtures";
import { createListingSearchEngine } from "./engine";
import { createJobSearchRunner } from "./runner";
import { fitContextFingerprint } from "./fit-input";

test("rejected fallback cards are recorded without entering the related detail-read queue", async () => {
  const seed = createSeed();
  const target = JobDiscoveryTargetSchema.parse({
    id: "board",
    label: "Board",
    startingUrl: "https://board.example.test/jobs",
  });
  const rejected = new URL("/jobs/rejected", target.startingUrl).href;
  const kept = new URL("/jobs/kept", target.startingUrl).href;
  const decision = {
    category: "role" as const,
    reason: "This is a sales role.",
  };
  const now = new Date().toISOString();
  const context = {
    profile: seed.profile,
    searchPreferences: seed.searchPreferences,
    sources: [target],
    sourceInstructionArtifacts: [],
  };
  const settings = JobSearchSettingsSchema.parse({
    depth: "thorough",
    postedWithin: "any",
  });
  const engine = createListingSearchEngine({
    aiClient: {
      ...createDeterministicJobFinderAiClient(),
      chatWithTools: (messages, _tools, options) => {
        expect(options?.reasoningTask).toBe("listing_screen");
        expect(JSON.stringify(messages)).not.toContain("Sales Representative");
        return Promise.resolve({ content: '{"keep":{"0":1}}' });
      },
    },
    browserRuntime: {
      readRenderedPage: () =>
        Promise.resolve({
          html: '<script src="/shell.js"></script>',
          finalUrl: target.startingUrl,
        }),
      runAgentDiscovery: () =>
        Promise.resolve(
          DiscoveryRunResultSchema.parse({
            source: "target_site",
            startedAt: now,
            completedAt: now,
            inventoryCompleteness: "complete",
            querySummary: "One retained listing and one rejected listing",
            warning: null,
            jobs: [
              {
                ...seed.savedJobs[0],
                canonicalUrl: rejected,
                applicationUrl: null,
                title: "Sales Representative",
                searchRejection: decision,
              },
              {
                ...seed.savedJobs[0],
                canonicalUrl: kept,
                applicationUrl: null,
                title: "Engineer",
              },
            ],
          }),
        ),
    },
  });
  const signal = new AbortController().signal;
  const inventory = await engine.collectSource({
    target,
    lane: "browser",
    context,
    settings,
    signal,
    message: () => {},
    knownUrls: () => [],
  });
  expect(inventory.cards).toContainEqual(
    expect.objectContaining({ url: rejected, searchRejection: decision }),
  );
  const onRelated = vi.fn(() => Promise.resolve());
  const seenCards = vi.fn(() => []);
  const screened = await engine.screenCards({
    cards: inventory.cards,
    signal,
    context,
    settings,
    onRelated,
    seenCards,
    knownUrls: () => [],
    refreshUrls: [rejected],
  });
  expect(seenCards).toHaveBeenCalledWith(
    [expect.objectContaining({ url: kept })],
    expect.any(String),
  );
  expect(screened.related.map(({ url }) => url)).toEqual([kept]);
  expect(onRelated).toHaveBeenCalledExactlyOnceWith([
    expect.objectContaining({ url: kept }),
  ]);
});

test("browser checkpoints let a later detail recover a provisionally rejected posting", async () => {
  const seed = createSeed();
  const target = JobDiscoveryTargetSchema.parse({
    id: "board",
    label: "Board",
    startingUrl: "https://board.example.test/jobs",
  });
  const now = new Date().toISOString();
  const url = `${target.startingUrl}/engineer`;
  const rejection = {
    category: "place" as const,
    reason: "The card only mentions the office.",
  };
  const provisional = {
    ...seed.savedJobs[0]!,
    canonicalUrl: url,
    applicationUrl: null,
    searchRejection: rejection,
  };
  const stillRejected = {
    ...provisional,
    canonicalUrl: `${target.startingUrl}/other`,
  };
  const recovered = {
    ...provisional,
    searchRejection: null,
    description: "The full posting confirms this role can be done remotely.",
    listingDetailFetch: {
      attemptedAt: now,
      outcome: "enriched" as const,
      method: "page_text" as const,
      detail: "Read the complete role.",
    },
  };
  const onCards = vi.fn(() => Promise.resolve());
  const engine = createListingSearchEngine({
    aiClient: {
      ...createDeterministicJobFinderAiClient(),
      chatWithTools: vi.fn(),
    },
    browserRuntime: {
      runAgentDiscovery: async (_source, { onCheckpoint }) => {
        const checkpoint = {
          savedAt: now,
          currentUrl: target.startingUrl,
          lastStableUrl: target.startingUrl,
          visitedUrls: [target.startingUrl],
          phaseEvidence: SourceDebugPhaseEvidenceSchema.parse({}),
        };
        await onCheckpoint?.({
          ...checkpoint,
          revision: 1,
          stepCount: 1,
          collectedJobs: [provisional, stillRejected],
        });
        expect(onCards).not.toHaveBeenCalled();
        await onCheckpoint?.({
          ...checkpoint,
          revision: 2,
          stepCount: 2,
          collectedJobs: [recovered, stillRejected],
        });
        expect(onCards).toHaveBeenCalledExactlyOnceWith([
          expect.objectContaining({ url, listingText: recovered.description }),
        ]);
        return DiscoveryRunResultSchema.parse({
          source: "target_site",
          startedAt: now,
          completedAt: now,
          inventoryCompleteness: "complete",
          querySummary: "Recovered one posting after reading its details",
          warning: null,
          jobs: [recovered, stillRejected],
        });
      },
    },
  });
  const inventory = await engine.collectSource({
    target,
    lane: "browser",
    signal: new AbortController().signal,
    onCards,
    settings: JobSearchSettingsSchema.parse({ depth: "thorough" }),
    context: {
      profile: seed.profile,
      searchPreferences: seed.searchPreferences,
      sources: [target],
      sourceInstructionArtifacts: [],
    },
    navigation: { read: () => null, save: () => {} },
    message: () => {},
    knownUrls: () => [],
  });
  expect(inventory.cards).toMatchObject([
    { url, listingText: recovered.description },
    { url: stillRejected.canonicalUrl, searchRejection: rejection },
  ]);
  expect(onCards).toHaveBeenLastCalledWith(inventory.cards);
});

test("a client-rendered detail page needs one low-effort page_read and no interactive agent", async () => {
  const seed = createSeed();
  const card = {
    url: "https://board.example.test/jobs/engineer",
    title: "Frontend Engineer",
    text: "Frontend Engineer at Northwind",
    cardFingerprint: "engineer",
    sourceId: "board",
    sourceLabel: "Board",
  };
  const duty =
    "Own the design system and build accessible interfaces for the entire platform.";
  const applyUrl = `${card.url}/apply`;
  const shell =
    '<main id="job"></main><script defer src="/detail.js"></script>';
  type ProviderRequest = { reasoning_effort: string; messages: unknown[] };
  const requests: ProviderRequest[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      if (url === card.url) return Promise.resolve(new Response(shell));
      expect(url).toBe("https://model.example.test/v1/chat/completions");
      if (typeof init?.body !== "string") throw new Error("Missing JSON body");
      requests.push(JSON.parse(init.body) as ProviderRequest);
      return Promise.resolve(
        Response.json({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  jobs: [
                    {
                      id: 0,
                      title: card.title,
                      company: "Northwind",
                      location: "Remote",
                      workModes: ["remote"],
                      sourceJobId: null,
                      employmentType: null,
                      seniority: null,
                      salaryText: null,
                      applyUrl,
                      fullListingRead: true,
                    },
                  ],
                }),
              },
              finish_reason: "stop",
            },
          ],
        }),
      );
    }),
  );
  try {
    const browser = await chromium.launch();
    try {
      const session = await browser.newContext();
      await session.route("https://board.example.test/**", (route) => {
        if (route.request().url() === card.url)
          return route.fulfill({ contentType: "text/html", body: shell });
        expect(route.request().url()).toBe(
          "https://board.example.test/detail.js",
        );
        const markup = `<article><h1>${card.title}</h1><p>${duty}</p><a href="${applyUrl}">Apply</a></article>`;
        return route.fulfill({
          contentType: "text/javascript",
          body: `document.querySelector('main').innerHTML = ${JSON.stringify(markup)};`,
        });
      });
      const runAgentDiscovery =
        vi.fn<NonNullable<BrowserSessionRuntime["runAgentDiscovery"]>>();
      const readRenderedPage = vi.fn<
        NonNullable<BrowserSessionRuntime["readRenderedPage"]>
      >((url, options) => readRenderedPageHtml(session, url, options));
      const engine = createListingSearchEngine({
        aiClient: createJobFinderAiClientFromEnvironment({
          NESTOR_AI_API_KEY: "synthetic-key",
          NESTOR_AI_BASE_URL: "https://model.example.test/v1",
          // The low page_read default belongs to DeepSeek routes.
          NESTOR_AI_MODEL: "deepseek-v4.1-flash",
          NESTOR_AI_API_MODE: "chat_completions",
          NESTOR_AI_REASONING_EFFORT: "high",
        }),
        browserRuntime: { readRenderedPage, runAgentDiscovery },
      });
      const input = {
        cards: [card],
        context: {
          profile: seed.profile,
          searchPreferences: seed.searchPreferences,
          sources: [],
          sourceInstructionArtifacts: [],
        },
        signal: new AbortController().signal,
      };
      expect(
        await engine.readListings({ ...input, lane: "http" }),
      ).toMatchObject({
        failures: [{ url: card.url, requiresBrowser: true }],
      });
      const onRead = vi.fn();
      const result = await engine.readListings({
        ...input,
        lane: "browser",
        onRead,
      });
      expect(result.failures).toEqual([]);
      expect(result.jobs).toMatchObject([
        { url: card.url, applyUrl, facts: { fullListingRead: true } },
      ]);
      expect(result.jobs[0]?.description).toContain(duty);
      expect(onRead).toHaveBeenCalledExactlyOnceWith([card], result);
      expect(readRenderedPage).toHaveBeenCalledOnce();
      expect(runAgentDiscovery).not.toHaveBeenCalled();
      expect(requests).toHaveLength(1);
      expect(requests[0]?.reasoning_effort).toBe("low");
      expect(JSON.stringify(requests[0]?.messages.at(-1))).toContain(duty);
      expect(JSON.stringify(requests[0]?.messages.at(-1))).toContain(applyUrl);
    } finally {
      await browser.close();
    }
  } finally {
    vi.unstubAllGlobals();
  }
}, 30_000);

test.each([
  {
    name: "a vacancy whose duties are printed on an inline poster",
    requiresInteraction: true,
    emptyShell: false,
    escalate: true,
    poster: true,
  },
  {
    name: "a rendered reveal control",
    requiresInteraction: true,
    emptyShell: false,
    escalate: true,
  },
  {
    name: "an incomplete rendered read with omitted interaction",
    requiresInteraction: undefined,
    emptyShell: false,
    escalate: true,
  },
  {
    name: "an incomplete rendered read with interaction ruled out",
    requiresInteraction: false,
    emptyShell: false,
    escalate: false,
  },
  {
    name: "an empty unhydrated script shell",
    requiresInteraction: undefined,
    emptyShell: true,
    escalate: true,
  },
])(
  "handles $name in the browser detail lane",
  async ({ requiresInteraction, emptyShell, escalate, poster = false }) => {
    const seed = createSeed();
    const steps: string[] = [];
    let pageFacts = "";
    let instructions = "";
    const card = {
      url: "https://board.example.test/jobs/engineer",
      title: "Engineer",
      text: "Engineer",
      sourceId: "board",
      sourceLabel: "Board",
      cardFingerprint: "engineer",
    };
    const engine = createListingSearchEngine({
      aiClient: {
        ...createDeterministicJobFinderAiClient(),
        chatWithTools: (messages, _tools, options) => {
          steps.push(options?.reasoningTask ?? "");
          expect(options?.oneShot).toBe(true);
          expect(messages[0]?.content).toContain(
            '"requiresInteraction":boolean',
          );
          pageFacts = messages[1]?.content ?? "";
          return Promise.resolve({
            content: JSON.stringify({
              jobs: [
                {
                  id: 0,
                  title: "Engineer",
                  company: "",
                  location: "",
                  workModes: [],
                  sourceJobId: null,
                  employmentType: null,
                  seniority: null,
                  salaryText: null,
                  fullListingRead: false,
                  requiresInteraction,
                },
              ],
            }),
          });
        },
      },
      browserRuntime: {
        readRenderedPage: () =>
          Promise.resolve({
            html: poster
              ? '<nav><img alt="discarded logo"></nav><main><h1>Engineer</h1><img src="/private-link" alt="Engineering vacancy poster"><p>Apply today</p></main>'
              : emptyShell
              ? '<main id="app"></main><script src="/app.js"></script>'
              : "<main><button>Reveal description</button></main>",
            finalUrl: card.url,
          }),
        runAgentDiscovery: (_, options) => {
          instructions = options.siteInstructions?.join(" ") ?? "";
          steps.push("interactive search");
          return Promise.resolve(
            DiscoveryRunResultSchema.parse({
              source: "target_site",
              startedAt: new Date().toISOString(),
              completedAt: new Date().toISOString(),
              querySummary: "Revealed description",
              warning: null,
              jobs: [
                {
                  ...seed.savedJobs[0],
                  canonicalUrl: card.url,
                  applicationUrl: card.url,
                  listingDetailFetch: {
                    attemptedAt: new Date().toISOString(),
                    outcome: "enriched",
                    method: "page_text",
                    detail: "Read after revealing description.",
                  },
                },
              ],
            }),
          );
        },
      },
    });
    const result = await engine.readListings({
      cards: [card],
      lane: "browser",
      signal: new AbortController().signal,
      context: {
        profile: seed.profile,
        searchPreferences: seed.searchPreferences,
        sources: [],
        sourceInstructionArtifacts: [],
      },
    });
    if (poster) {
      expect(JSON.parse(pageFacts)).toMatchObject({
        listings: [{ inlineImages: [{ alt: "Engineering vacancy poster" }] }],
      });
      expect(pageFacts).not.toContain("private-link");
      expect(instructions).toContain("screenshot");
      expect(instructions).toContain(
        "read_text and extract_jobs cannot read the pixels",
      );
      expect(instructions).toContain("original language");
    }
    expect(steps).toEqual([
      ...(emptyShell ? [] : ["page_read"]),
      ...(escalate ? ["interactive search"] : []),
    ]);
    if (escalate) {
      expect(result).toMatchObject({
        jobs: [{ url: card.url, facts: { fullListingRead: true } }],
        failures: [],
      });
    } else {
      expect(result.jobs).toEqual([]);
      expect(result.failures).toHaveLength(1);
      expect(result.failures[0]?.requiresBrowser).toBeUndefined();
    }
  },
);

test("screening, full reads and fit use the selected million-token route's real window", async () => {
  const seed = createSeed();
  const base = createDeterministicJobFinderAiClient();
  const text = "Published duty. ".repeat(22000) + "FINAL FACT";
  const card = {
    url: "https://board.example/jobs/one",
    title: "Frontend Engineer",
    text,
    listingText: text,
    cardFingerprint: "one",
    sourceId: "board",
    sourceLabel: "Board",
  };
  const stages: string[] = [];
  const engine = createListingSearchEngine({
    aiClient: {
      ...base,
      getStatus: () => ({
        ...base.getStatus(),
        modelContextWindowTokens: 1_000_000,
      }),
      chatWithTools: (messages, _tools, options) => {
        stages.push(options?.reasoningTask ?? "");
        expect(JSON.stringify(messages)).not.toContain(
          "Exact content in ordered parts:",
        );
        expect(JSON.stringify(messages)).toContain("FINAL FACT");
        if (options?.reasoningTask === "listing_screen")
          return Promise.resolve({ content: '{"keep":{"0":1}}' });
        if (options?.reasoningTask === "page_read")
          return Promise.resolve({
            content: JSON.stringify({
              jobs: [
                {
                  id: 0,
                  title: card.title,
                  company: "Synthetic Employer",
                  location: "Remote",
                  workModes: ["remote"],
                  fullListingRead: true,
                  sourceJobId: null,
                  employmentType: null,
                  seniority: null,
                  salaryText: null,
                  closed: false,
                },
              ],
            }),
          });
        return Promise.resolve({
          content: JSON.stringify({
            fits: [
              {
                id: 1,
                s: 72,
                why: "Synthetic",
                r: ["related", "Synthetic"],
                p: ["aligned", "Synthetic"],
                c: ["partial", "Synthetic"],
              },
            ],
          }),
        });
      },
    },
    browserRuntime: {},
  });
  const store = openJobStore(":memory:");
  const context = {
    profile: seed.profile,
    searchPreferences: seed.searchPreferences,
    sources: [],
    sourceInstructionArtifacts: [],
  };
  const signal = new AbortController().signal;
  try {
    const screened = await engine.screenCards({
      cards: [card],
      context,
      settings: JobSearchSettingsSchema.parse({}),
      signal,
      knownUrls: () => [],
      seenCards: () => [],
    });
    expect(screened.related).toHaveLength(1);
    const read = await engine.readListings({ cards: [card], signal });
    expect(read.failures).toEqual([]);
    expect(read.jobs).toHaveLength(1);
    const saved = store.saveFoundJobs({ searchId: null, jobs: read.jobs });
    await engine.fitJobs({
      jobs: [store.getJob(saved.ids[0]!)!],
      context,
      signal,
    });
    expect(stages).toEqual(["listing_screen", "page_read", "fit_batch"]);
  } finally {
    store.close();
  }
});

test("a repeated search does not read or rescore an unchanged saved posting", async () => {
  const seed = createSeed();
  const store = openJobStore(":memory:");
  const url = "https://board.example/jobs/interface-engineer-101";
  const source = JobDiscoveryTargetSchema.parse({
    id: "board",
    label: "Board",
    startingUrl: "https://board.example/",
  });
  const context = {
    profile: seed.profile,
    searchPreferences: seed.searchPreferences,
    sources: [source],
    sourceInstructionArtifacts: [],
    remoteCountsAsAnyLocation: true,
  };
  const fetchPage = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation((requested) => {
      expect(requested).toBe(source.startingUrl);
      return Promise.resolve(
        new Response(
          '<main><article><p class="company">Own Employer</p><h2><a href="/jobs/interface-engineer-101">Interface Engineer</a></h2><p class="job-location">Remote, Worldwide</p></article></main>',
        ),
      );
    });
  const chatWithTools = vi.fn<NonNullable<JobFinderAiClient["chatWithTools"]>>(
    () =>
      Promise.reject(Error("Unchanged saved work must not need a model turn")),
  );
  const engine = createListingSearchEngine({
    aiClient: { ...createDeterministicJobFinderAiClient(), chatWithTools },
    browserRuntime: {},
  });
  const read = vi.spyOn(engine, "readListings"),
    fit = vi.spyOn(engine, "fitJobs");
  const runner = createJobSearchRunner({
    store,
    engine,
    readContext: () => Promise.resolve(context),
  });
  try {
    const [id] = store.saveFoundJobs({
      searchId: "old",
      jobs: [
        {
          title: "Interface Engineer",
          company: "Own Employer",
          location: "Remote, Worldwide",
          workModes: ["remote"],
          url,
          applyUrl: url,
          sourceId: "board",
          sourceLabel: "Board",
          sourceJobId: "101",
          postedAt: null,
          salaryText: null,
          salaryMin: null,
          salaryMax: null,
          salaryCurrency: null,
          seniority: null,
          employmentType: null,
          summary: null,
          description: "Own complete posting duties.",
          facts: { fullListingRead: true },
        },
      ],
    }).added;
    store.syncFitContext(fitContextFingerprint(context));
    store.setFit([
      {
        id: id!,
        score: 82,
        summary: "Existing valid fit",
        reasons: [],
        gaps: [],
      },
    ]);
    for (let repeat = 0; repeat < 2; repeat++) {
      await runner.start({ depth: "thorough", postedWithin: "any" });
      await vi.waitFor(() =>
        expect(runner.status().search?.state).toBe("done"),
      );
      expect(store.getJob(id!)).toMatchObject({
        fitScore: 82,
        fitStale: false,
      });
    }
    expect(fetchPage).toHaveBeenCalledTimes(2);
    expect(read).not.toHaveBeenCalled();
    expect(fit).not.toHaveBeenCalled();
    expect(chatWithTools).not.toHaveBeenCalled();
  } finally {
    runner.stop();
    store.close();
    fetchPage.mockRestore();
  }
});

test("a saved crossed row is refreshed from browser data without losing its own posting facts or partial coverage report", async () => {
  const seed = createSeed();
  const store = openJobStore(":memory:");
  const url = "https://board.example/jobs/one";
  const applyUrl = "https://employer.example/forms/one";
  const report = "Read API page 1; pages 2–53 remain unread.";
  const job = {
    ...seed.savedJobs[0]!,
    canonicalUrl: url,
    company: "Own Employer",
    location: "Remote, Worldwide",
    applicationUrl: applyUrl,
    salaryText: "EUR 100,000 / year",
    description: "Own employer's complete duties and requirements.",
    listingDetailFetch: {
      attemptedAt: new Date().toISOString(),
      outcome: "enriched",
      method: "page_text",
      detail: "Complete text read from API",
    },
  };
  const chatWithTools = vi.fn<NonNullable<JobFinderAiClient["chatWithTools"]>>(
    () =>
      Promise.reject(
        Error("No extra model read is needed for these already-read facts"),
      ),
  );
  const engine = createListingSearchEngine({
    aiClient: { ...createDeterministicJobFinderAiClient(), chatWithTools },
    browserRuntime: {
      readRenderedPage: (finalUrl) =>
        Promise.resolve({
          finalUrl,
          html: '<main>Loading</main><script src="/app.js"></script>',
        }),
      runAgentDiscovery: () =>
        Promise.resolve(
          DiscoveryRunResultSchema.parse({
            source: "target_site",
            startedAt: new Date().toISOString(),
            completedAt: new Date().toISOString(),
            querySummary: "Synthetic API read",
            warning: null,
            inventoryCompleteness: "partial",
            jobs: [job],
            agentMetadata: {
              incomplete: true,
              pagesCovered: 1,
              phaseCompletionMode: "structured_finish",
              phaseCompletionReason: report,
            },
          }),
        ),
    },
  });
  const context = {
    profile: seed.profile,
    searchPreferences: seed.searchPreferences,
    sources: [],
    sourceInstructionArtifacts: [],
  };
  const settings = JobSearchSettingsSchema.parse({ depth: "thorough" });
  const signal = new AbortController().signal;
  try {
    const inventory = await engine.collectSource({
      context,
      settings,
      signal,
      lane: "browser",
      target: JobDiscoveryTargetSchema.parse({
        id: "source",
        label: "Synthetic",
        startingUrl: "https://board.example/",
      }),
      message: () => {},
      knownUrls: (urls) => [...urls],
    });
    expect(inventory.complete).toBe(false);
    expect(inventory.notes).toContain(report);
    expect(inventory.pagesRead).toBeGreaterThanOrEqual(1);
    const current = await engine.readListings({
      context,
      cards: inventory.cards,
      signal,
      lane: "http",
    });
    expect(current.failures).toEqual([]);
    const crossed = {
      ...current.jobs[0]!,
      description: "Other employer's description",
      location: "Wrong country",
      applyUrl: "https://board.example/blog/applying",
    };
    const [id] = store.saveFoundJobs({
      searchId: "old",
      jobs: [crossed],
    }).added;
    const prepared = store.prepareListingCards(inventory.cards);
    expect(prepared.refreshUrls).toEqual([url]);
    const screened = await engine.screenCards({
      cards: prepared.cards,
      refreshUrls: prepared.refreshUrls,
      context,
      settings,
      signal,
      knownUrls: (urls) => store.findKnownUrls(urls),
      seenCards: () => [],
    });
    expect(screened.related).toHaveLength(1);
    const reread = await engine.readListings({
      context,
      cards: screened.related,
      signal,
      lane: "http",
    });
    store.saveFoundJobs({ searchId: "new", jobs: reread.jobs });
    expect(store.getJob(id!)).toMatchObject({
      description: job.description,
      location: job.location,
      applyUrl,
      salaryText: job.salaryText,
    });
    expect(chatWithTools).not.toHaveBeenCalled();
    expect(store.prepareListingCards(inventory.cards).refreshUrls).toEqual([]);
  } finally {
    store.close();
  }
});

test("passes remote location policy into fit and retains the model's changed score", async () => {
  const seed = createSeed();
  const store = openJobStore(":memory:");
  try {
    const [id] = store.saveFoundJobs({
      searchId: null,
      jobs: [
        {
          title: "Frontend Engineer",
          company: "Synthetic Lab",
          location: "Remote, worldwide",
          workModes: ["remote"],
          url: "https://synthetic.test/job",
          applyUrl: null,
          sourceId: "test",
          sourceLabel: "Synthetic",
          sourceJobId: null,
          postedAt: null,
          salaryText: null,
          salaryMin: null,
          salaryMax: null,
          salaryCurrency: null,
          seniority: null,
          employmentType: null,
          summary: null,
          description:
            "Build React and TypeScript products. Fully remote worldwide.",
        },
      ],
    }).added;
    const chatWithTools = vi.fn<
      NonNullable<JobFinderAiClient["chatWithTools"]>
    >((messages) => {
      const data = JSON.parse(messages[1]!.content) as {
        goals: { remoteCountsAsAnyLocation?: boolean };
      };
      const off = data.goals.remoteCountsAsAnyLocation === false;
      expect(messages[0]!.content).toContain(
        "If goals.remoteCountsAsAnyLocation is false, assess remote against preferred places and report a different place as a preferences conflict.",
      );
      return Promise.resolve({
        content: JSON.stringify({
          fits: [
            {
              id,
              s: off ? 45 : 92,
              why: off
                ? "Saved place does not match."
                : "Matching remote work.",
              r: ["strong", "Requested work."],
              p: [off ? "conflict" : "aligned", "Location preference."],
              c: ["strong", "React and TypeScript experience."],
              e: ["compatible", "Fully remote worldwide", "broader_remote", ""],
              h: ["met", "No unmet mandatory requirements."],
              pay: {
                minimum: null,
                maximum: null,
                currency: null,
                interval: null,
                basis: null,
                quote: "",
              },
            },
          ],
        }),
      });
    });
    const engine = createListingSearchEngine({
      aiClient: { ...createDeterministicJobFinderAiClient(), chatWithTools },
      browserRuntime: {},
    });
    const context = {
      profile: seed.profile,
      searchPreferences: { ...seed.searchPreferences, locations: ["Berlin"] },
      sources: [],
      sourceInstructionArtifacts: [],
    };
    const judge = (remoteCountsAsAnyLocation: boolean) =>
      engine.fitJobs({
        jobs: [store.getJob(id!)!],
        context: { ...context, remoteCountsAsAnyLocation },
        signal: new AbortController().signal,
      });
    const modelFit = await judge(true);
    expect(modelFit[0]?.score).toBe(92);
    expect((await judge(false))[0]).toMatchObject({
      score: 45,
      preferences: { assessment: "conflict" },
    });
    expect(chatWithTools).toHaveBeenCalledTimes(2);
    const [firstPrompt, secondPrompt] = chatWithTools.mock.calls.map(
      ([messages]) => messages[0]?.content,
    );
    expect(firstPrompt).toBe(secondPrompt);
    store.setFit(modelFit);
    const visible = store.listJobs({ stage: "found", sort: "best_fit" })
      .rows[0];
    expect(visible).toMatchObject({
      fitScore: 92,
      fitSummary: "Matching remote work.",
    });
    expect(store.getJob(id!)?.fit).toMatchObject({
      score: 92,
      summary: "Matching remote work.",
    });
    expect(
      chatWithTools.mock.calls.map((call) => call[2]?.conversationKey),
    ).toEqual([
      `fit-judging:${seed.profile.id}`,
      `fit-judging:${seed.profile.id}`,
    ]);
  } finally {
    store.close();
  }
});

// A 429 is the site asking us to wait: the page reader paces it per host
// (http-page-reader.test.ts) instead of handing it to the browser.
test.each([999, 403, 503])(
  "HTTP %s continues through browser navigation and reads the full listing",
  async (status) => {
    const seed = createSeed();
    const sourceUrl = "https://board.example/jobs";
    const target = JobDiscoveryTargetSchema.parse({
      id: "1",
      label: "Synthetic board",
      startingUrl: sourceUrl,
    });
    const fullText =
      "Complete requirements: TypeScript and Albanian. " +
      "Full duties. ".repeat(4000);
    const job = {
      ...seed.savedJobs[0]!,
      canonicalUrl: "https://board.example/vacancy/one",
      applicationUrl: null,
      source: "target_site",
      description: fullText,
    };
    const runAgentDiscovery = vi.fn<
      NonNullable<BrowserSessionRuntime["runAgentDiscovery"]>
    >(() =>
      Promise.resolve(
        DiscoveryRunResultSchema.parse({
          source: "target_site",
          startedAt: new Date().toISOString(),
          completedAt: new Date().toISOString(),
          querySummary: "Synthetic search",
          warning: null,
          jobs: [job],
          inventoryCompleteness: "complete",
          agentMetadata: {
            incomplete: false,
            phaseCompletionMode: "structured_finish",
          },
        }),
      ),
    );
    const readRenderedPage = vi.fn(() => {
      throw new DiscoveryPageReadError(status);
    });
    const request = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(() =>
        Promise.resolve(new Response("Site refusal", { status })),
      );
    const engine = createListingSearchEngine({
      aiClient: {
        ...createDeterministicJobFinderAiClient(),
        chatWithTools: () => Promise.resolve({ content: "{}" }),
      },
      browserRuntime: { readRenderedPage, runAgentDiscovery },
    });
    const context = {
      profile: seed.profile,
      searchPreferences: seed.searchPreferences,
      sources: [],
      sourceInstructionArtifacts: [],
      browserPermissions: {
        signIn: true,
        googleSignIn: true,
        createAccounts: true,
        solveCaptchas: true,
      },
    };
    const input = {
      target,
      context,
      settings: JobSearchSettingsSchema.parse({ depth: "thorough" }),
      signal: new AbortController().signal,
      message: () => {},
      knownUrls: () => [],
    };
    try {
      const http = await engine.collectSource({ ...input, lane: "http" });
      expect(http.requiresBrowser).toBe(true);
      const browser = await engine.collectSource({ ...input, lane: "browser" });
      expect(browser.complete).toBe(true);
      expect(browser.needsYou).not.toBe(true);
      expect(runAgentDiscovery).toHaveBeenCalledOnce();
      const read = await engine.readListings({
        cards: browser.cards,
        context,
        lane: "browser",
        signal: input.signal,
      });
      expect(read.failures).toEqual([]);
      expect(read.jobs[0]?.description).toBe(fullText.trim());
      expect(runAgentDiscovery).toHaveBeenCalledTimes(2);
      expect(runAgentDiscovery.mock.calls[0]?.[1]).toMatchObject({
        browserPermissions: context.browserPermissions,
        dedicatedPage: true,
      });
      expect(runAgentDiscovery.mock.calls[1]?.[1].requestedListing).toEqual({
        url: browser.cards[0]!.url,
        title: browser.cards[0]!.title,
        text: browser.cards[0]!.text,
      });
    } finally {
      request.mockRestore();
    }
  },
);

test.each(["http", "browser"] as const)(
  "saved %s rereads replace and withdraw published geography independently of the body",
  async (lane) => {
    const seed = createSeed();
    const store = openJobStore(":memory:");
    const url = "https://board.example/jobs/evidence";
    const title = "Engineer";
    const description =
      "Engineer building payment services and deployment tooling.";
    const context = {
      profile: seed.profile,
      searchPreferences: seed.searchPreferences,
      sources: [],
      sourceInstructionArtifacts: [],
    };
    const chatWithTools =
      vi.fn<NonNullable<JobFinderAiClient["chatWithTools"]>>();
    const engine = createListingSearchEngine({
      aiClient: { ...createDeterministicJobFinderAiClient(), chatWithTools },
      browserRuntime: {
        runAgentDiscovery: () =>
          Promise.resolve(
            DiscoveryRunResultSchema.parse({
            source: "target_site",
            startedAt: new Date().toISOString(),
            completedAt: new Date().toISOString(),
            querySummary: "Synthetic read",
            warning: null,
            jobs: [
              {
                ...seed.savedJobs[0]!,
                canonicalUrl: url,
                applicationUrl: null,
                title,
                description,
                location: "Remote",
                workMode: ["remote"],
                listingDetailFetch: {
                  attemptedAt: new Date().toISOString(),
                  outcome: "enriched",
                  method: "page_text",
                  detail: "Read the vacancy.",
                },
              },
            ],
          }),
          ),
      },
    });
    const read = async (
      locationHint?: string,
      workModes: ("remote" | "hybrid")[] = ["remote"],
    ) => {
      const card = {
        url,
        title,
        text: title,
        sourceId: "board",
        sourceLabel: "Board",
        cardFingerprint: "title",
        ...(locationHint ? { locationHint } : {}),
        ...(lane === "http"
          ? {
              listingText: description,
              providerFacts: {
                company: "Synthetic",
                location: "",
                workModes,
                employmentType: null,
                salaryText: null,
                applyUrl: null,
                postedAt: null,
              },
            }
          : {}),
      };
      const prepared = store.prepareListingCards([card]);
      const result = await engine.readListings({
        cards: prepared.cards,
        lane,
        context,
        signal: new AbortController().signal,
      });
      expect(result.failures).toEqual([]);
      const saved = store.saveFoundJobs({ searchId: null, jobs: result.jobs });
      expect(store.prepareListingCards([card]).refreshUrls).toEqual([]);
      return saved.ids[0]!;
    };
    try {
      const id = await read("Vienna only");
      const score = { id, score: 70, summary: "Prior", reasons: [], gaps: [] };
      store.setFit([score]);
      expect(await read("Prague only")).toBe(id);
      expect
        .soft(store.getJobForFit(id)?.facts.listingLocation)
        .toBe("Prague only");
      expect
        .soft(JSON.stringify(store.getJob(id)?.facts))
        .not.toContain("Vienna");
      store.setFit([score]);
      expect(await read()).toBe(id);
      expect.soft(store.getJobForFit(id)?.description).toBe(description);
      expect.soft(store.getJob(id)?.facts.listingLocation).toBeUndefined();
      expect.soft(store.getJob(id)?.facts.listingCardText).toBe("");
      if (lane === "http") {
        store.setFit([score]);
        await read(undefined, ["hybrid"]);
        expect(store.getJobForFit(id)?.workModes).toEqual(["hybrid"]);
        store.setFit([score]);
        await read(undefined, []);
        expect(store.getJobForFit(id)?.workModes).toEqual([]);
      }
      expect(chatWithTools).not.toHaveBeenCalled();
    } finally {
      store.close();
    }
  },
);

test("a browser listing read marks only postings it read in full", async () => {
  // TeamSystem: a results card's title was saved as a complete posting.
  const seed = createSeed();
  const read = {
    ...seed.savedJobs[0]!,
    canonicalUrl: "https://board.example/jobs/read",
    applicationUrl: null,
    description: "Complete duties and requirements of the requested vacancy.",
    salaryText: "€27,000–€28,000 gross annually",
    responsibilities: ["Maintain the reporting service."],
    listingDetailFetch: {
      attemptedAt: new Date().toISOString(),
      outcome: "enriched",
      method: "page_text",
      detail: "Read this listing page in full.",
    },
  };
  const card = {
    ...seed.savedJobs[0]!,
    canonicalUrl: "https://board.example/jobs/card",
    applicationUrl: null,
    sourceJobId: "card",
    title: "DevOps Lead",
    description: "DevOps Lead",
    listingDetailFetch: null,
  };
  const engine = createListingSearchEngine({
    aiClient: {
      ...createDeterministicJobFinderAiClient(),
      chatWithTools: vi.fn<NonNullable<JobFinderAiClient["chatWithTools"]>>(),
    },
    browserRuntime: {
      runAgentDiscovery: () =>
        Promise.resolve(
          DiscoveryRunResultSchema.parse({
            source: "target_site",
            startedAt: new Date().toISOString(),
            completedAt: new Date().toISOString(),
            querySummary: "Synthetic listing read",
            warning: null,
            jobs: [read, card],
          }),
        ),
    },
  });
  const result = await engine.readListings({
    lane: "browser",
    context: {
      profile: seed.profile,
      searchPreferences: seed.searchPreferences,
      sources: [],
      sourceInstructionArtifacts: [],
    },
    cards: [
      {
        url: read.canonicalUrl,
        title: read.title,
        text: read.title,
        cardFingerprint: "read",
        sourceId: "board",
        sourceLabel: "Board",
      },
    ],
    signal: new AbortController().signal,
  });
  expect(
    result.jobs.map((job) => [job.url, job.facts?.fullListingRead]),
  ).toEqual([
    [read.canonicalUrl, true],
    [card.canonicalUrl, false],
  ]);
  expect(result.jobs[0]).toMatchObject({
    salaryText: read.salaryText,
    facts: { responsibilities: read.responsibilities },
  });
});

test("a card saved from page data is read from its own URL before it counts as a read posting", async () => {
  // LinkedIn (R8): 37 of 38 feed cards were saved as full postings.
  const seed = createSeed();
  const target = JobDiscoveryTargetSchema.parse({
    id: "1",
    label: "Synthetic board",
    startingUrl: "https://board.example/jobs",
  });
  const posting = (url: string, description: string, read: boolean) => ({
    ...seed.savedJobs[0]!,
    canonicalUrl: url,
    applicationUrl: null,
    sourceJobId: url,
    source: "target_site",
    description,
    discoveredAt: read
      ? "2026-12-11T09:00:00.000Z"
      : "2026-12-11T08:30:00.000Z",
    postedAt: null,
    postedAtText: read ? "Posted: 🕒 Yesterday" : "1d",
    detailQuality: read ? "detail_enriched" : "card_only",
    listingDetailFetch: read
      ? {
          attemptedAt: new Date().toISOString(),
          outcome: "enriched",
          method: "page_text",
          detail:
            "The model supplied this listing's complete text from read data.",
        }
      : null,
  });
  const cardUrl = "https://board.example/jobs/view/1";
  const fullUrl = "https://board.example/jobs/view/2";
  const cardText =
    "Job card from the search feed. Full posting text not yet read.";
  const postingText =
    "Complete posting: TypeScript platform duties, requirements and benefits.";
  const runAgentDiscovery = vi.fn<
    NonNullable<BrowserSessionRuntime["runAgentDiscovery"]>
  >((_source, options) =>
    Promise.resolve(
      DiscoveryRunResultSchema.parse({
        source: "target_site",
        startedAt: new Date().toISOString(),
        completedAt: new Date().toISOString(),
        querySummary: "Synthetic search",
        warning: null,
        jobs: options.requestedListing
          ? [posting(cardUrl, postingText, true)]
          : [
              posting(cardUrl, cardText, false),
              posting(fullUrl, postingText, true),
            ],
        inventoryCompleteness: "complete",
        agentMetadata: {
          incomplete: false,
          phaseCompletionMode: "structured_finish",
        },
      }),
    ),
  );
  const engine = createListingSearchEngine({
    aiClient: {
      ...createDeterministicJobFinderAiClient(),
      chatWithTools: () => Promise.resolve({ content: "{}" }),
    },
    browserRuntime: { runAgentDiscovery },
  });
  const context = {
    profile: seed.profile,
    searchPreferences: seed.searchPreferences,
    sources: [],
    sourceInstructionArtifacts: [],
  };
  const signal = new AbortController().signal;
  const browser = await engine.collectSource({
    target,
    context,
    settings: JobSearchSettingsSchema.parse({ depth: "thorough" }),
    signal,
    message: () => {},
    knownUrls: () => [],
    lane: "browser",
  });
  const card = browser.cards.find((entry) => entry.url === cardUrl);
  expect(card?.listingText).toBeUndefined();
  expect(card?.postedAtText).toBe("1d");
  expect(
    browser.cards.find((entry) => entry.url === fullUrl)?.listingText,
  ).toBe(postingText);
  const read = await engine.readListings({
    cards: [card!],
    context,
    lane: "browser",
    signal,
  });
  expect(runAgentDiscovery).toHaveBeenCalledTimes(2);
  expect(runAgentDiscovery.mock.calls[1]?.[1].requestedListing?.url).toBe(
    cardUrl,
  );
  const detail = {
    text: "Posted: 🕒 Yesterday",
    observedAt: "2026-12-11T09:00:00.000Z",
  };
  expect(read.jobs).toMatchObject([
    {
      description: postingText,
      postedAt: null,
      facts: {
        fullListingRead: true,
        postingDateEvidence: {
          card: { text: "1d", observedAt: "2026-12-11T08:30:00.000Z" },
          detail,
        },
      },
    },
  ]);
  const enriched = await engine.readListings({
    cards: browser.cards.filter((entry) => entry.url === fullUrl),
    context,
    lane: "http",
    signal,
  });
  expect(enriched.jobs[0]?.facts?.postingDateEvidence).toEqual({ detail });
});

test("a browser listing read that already read the requested vacancy in full does not emit a needsYou failure", async () => {
  const seed = createSeed();
  const cardUrl = "https://board.example/companies/acme/jobs/full-stack";
  const enriched = {
    ...seed.savedJobs[0]!,
    canonicalUrl: cardUrl,
    // The fake posting has no separate destination. Don't follow an unrelated
    // live Apply link inherited from the seed vacancy.
    applicationUrl: cardUrl,
    title: "Full-Stack Engineer",
    description: "Complete vacancy description and requirements.",
    listingDetailFetch: {
      attemptedAt: new Date().toISOString(),
      outcome: "enriched",
      method: "page_text",
      detail: "Read this listing page in full.",
    },
  };
  const runAgentDiscovery = vi
    .fn<NonNullable<BrowserSessionRuntime["runAgentDiscovery"]>>()
    .mockResolvedValueOnce(
      DiscoveryRunResultSchema.parse({
        source: "target_site",
        startedAt: new Date().toISOString(),
        completedAt: new Date().toISOString(),
        querySummary: "Read vacancy in full; apply button is behind sign-in",
        warning:
          "Read the requested vacancy in full. Apply now is a sign-up gate.",
        jobs: [enriched],
        agentMetadata: {
          incomplete: true,
          phaseCompletionMode: "blocked_auth",
          accessBlockerReason: "auth_required",
        },
      }),
    )
    .mockResolvedValueOnce(
      DiscoveryRunResultSchema.parse({
        source: "target_site",
        startedAt: new Date().toISOString(),
        completedAt: new Date().toISOString(),
        querySummary: "Blocked behind sign-in wall",
        warning: "Sign in to view this job description.",
        jobs: [],
        agentMetadata: {
          incomplete: true,
          phaseCompletionMode: "blocked_auth",
          accessBlockerReason: "auth_required",
        },
      }),
    )
    .mockResolvedValueOnce(
      DiscoveryRunResultSchema.parse({
        source: "target_site",
        startedAt: new Date().toISOString(),
        completedAt: new Date().toISOString(),
        querySummary: "Only card stub visible before sign-in wall",
        warning: "Sign in to read the full job description.",
        jobs: [
          {
            ...enriched,
            canonicalUrl: "https://board.example/companies/acme/jobs/partial",
            listingDetailFetch: null,
          },
        ],
        agentMetadata: {
          incomplete: true,
          phaseCompletionMode: "blocked_auth",
          accessBlockerReason: "auth_required",
        },
      }),
    );
  const engine = createListingSearchEngine({
    aiClient: {
      ...createDeterministicJobFinderAiClient(),
      chatWithTools: vi.fn<NonNullable<JobFinderAiClient["chatWithTools"]>>(),
    },
    browserRuntime: { runAgentDiscovery },
  });
  const context = {
    profile: seed.profile,
    searchPreferences: seed.searchPreferences,
    sources: [],
    sourceInstructionArtifacts: [],
  };
  const readableCard = {
    url: cardUrl,
    title: "Full-Stack Engineer",
    text: "Full-Stack Engineer",
    cardFingerprint: "readable",
    sourceId: "board",
    sourceLabel: "Board",
  };
  const gatedCard = {
    ...readableCard,
    url: "https://board.example/companies/acme/jobs/gated",
    cardFingerprint: "gated",
  };

  const readable = await engine.readListings({
    lane: "browser",
    context,
    cards: [readableCard],
    signal: new AbortController().signal,
  });
  expect(readable.jobs).toHaveLength(1);
  expect(readable.failures).toEqual([]);
  expect(
    runAgentDiscovery.mock.calls[0]?.[1].siteInstructions?.join("\n"),
  ).toMatch(/needsPerson:\s*false/u);

  const gated = await engine.readListings({
    lane: "browser",
    context,
    cards: [gatedCard],
    signal: new AbortController().signal,
  });
  expect(gated.jobs).toEqual([]);
  expect(gated.failures).toEqual([
    {
      url: gatedCard.url,
      reason: "Sign in to view this job description.",
      needsYou: true,
      blockedBy: "sign_in",
    },
  ]);

  const partialCard = {
    ...readableCard,
    url: "https://board.example/companies/acme/jobs/partial",
    cardFingerprint: "partial",
  };
  const partial = await engine.readListings({
    lane: "browser",
    context,
    cards: [partialCard],
    signal: new AbortController().signal,
  });
  expect(partial.failures).toEqual([
    {
      url: partialCard.url,
      reason: "Sign in to read the full job description.",
      needsYou: true,
      blockedBy: "sign_in",
    },
  ]);
  runAgentDiscovery.mockRejectedValueOnce(new Error("Page disconnected"));
  const failed = await engine.readListings({
    lane: "browser",
    context,
    cards: [gatedCard],
    signal: new AbortController().signal,
  });
  expect(failed.failures).toEqual([
    { url: gatedCard.url, reason: "Page disconnected" },
  ]);
});

test("a browser listing read carries the requested card URL as alternateUrls when redirected, without attaching it to sibling postings", async () => {
  const seed = createSeed();
  const oldUrl = "https://board.example/acme/full-stack-engineer";
  const newUrl = "https://board.example/jobs?id=72023";
  const siblingUrl = "https://board.example/jobs?id=99999";
  const engine = createListingSearchEngine({
    aiClient: {
      ...createDeterministicJobFinderAiClient(),
      chatWithTools: vi.fn<NonNullable<JobFinderAiClient["chatWithTools"]>>(),
    },
    browserRuntime: {
      runAgentDiscovery: () =>
        Promise.resolve(
          DiscoveryRunResultSchema.parse({
            source: "target_site",
            startedAt: new Date().toISOString(),
            completedAt: new Date().toISOString(),
            querySummary: "Redirected listing read",
            warning: null,
            jobs: [
              {
                ...seed.savedJobs[0]!,
                canonicalUrl: newUrl,
                applicationUrl: null,
                postedAt: null,
                postedAtText: null,
                title: "Full-Stack Engineer",
                description: "Full vacancy description.",
                requestedListingMatch: {
                  same: true,
                  reason: "Redirected to canonical vacancy ID.",
                },
                listingDetailFetch: {
                  attemptedAt: new Date().toISOString(),
                  outcome: "enriched",
                  method: "page_text",
                  detail: "Read this listing page in full.",
                },
              },
              {
                ...seed.savedJobs[0]!,
                canonicalUrl: siblingUrl,
                applicationUrl: null,
                sourceJobId: "99999",
                postedAt: null,
                postedAtText: null,
                title: "Unrelated Sibling Role",
                description: "Sibling card.",
                requestedListingMatch: {
                  same: false,
                  reason: "Different role listed on the page.",
                },
                listingDetailFetch: null,
              },
            ],
          }),
        ),
    },
  });
  const result = await engine.readListings({
    lane: "browser",
    context: {
      profile: seed.profile,
      searchPreferences: seed.searchPreferences,
      sources: [],
      sourceInstructionArtifacts: [],
    },
    cards: [
      {
        url: oldUrl,
        postedAt: "2026-12-02T01:00:00.000Z",
        postedAtText: "10 days ago",
        postedAtObservedAt: "2026-12-12T01:00:00.000Z",
        title: "Full-Stack Engineer",
        text: "Full-Stack Engineer",
        cardFingerprint: "fp",
        evidenceFingerprint: "ev",
        sourceId: "board",
        sourceLabel: "Board",
      },
    ],
    signal: new AbortController().signal,
  });
  expect(result.jobs[0]).toMatchObject({
    url: newUrl,
    alternateUrls: [oldUrl],
    postedAt: "2026-12-02T01:00:00.000Z",
    facts: { postingDateEvidence: { card: { text: "10 days ago" } } },
    listingCardEvidence: { url: oldUrl, sourceId: "board", fingerprint: "ev" },
  });
  expect(result.jobs[1]?.postedAt).toBeNull();
  expect(result.jobs[1]?.facts?.postingDateEvidence).toBeUndefined();
  expect(result.jobs[1]?.alternateUrls).toBeUndefined();
  expect(result.jobs[1]?.listingCardEvidence).toBeUndefined();
});

test("detail publication dates and authored ages survive repeat reads and SQLite merges", async () => {
  const store = openJobStore(":memory:");
  const url = "https://board.example/jobs/123";
  const card = {
    url,
    title: "API Engineer",
    text: "API Engineer at Example\nPosted One Month Ago",
    cardFingerprint: "card",
    sourceId: "board",
    sourceLabel: "Board",
    postedAtObservedAt: "2026-12-11T10:00:00.000Z",
  };
  let postedAt: string | null = null;
  const engine = createListingSearchEngine({
    aiClient: {
      ...createDeterministicJobFinderAiClient(),
      chatWithTools: (messages, _tools, options) => {
        expect(options?.reasoningTask).toBe("page_read");
        expect(messages[0]?.content).toContain("postedAtText");
        return Promise.resolve({
          content: JSON.stringify({
            jobs: [
              {
                id: 0,
                title: card.title,
                company: "Example",
                location: "Remote",
                workModes: ["remote"],
                sourceJobId: "123",
                employmentType: null,
                seniority: null,
                salaryText: null,
                fullListingRead: true,
                postedAt,
                postedAtText: "Posted 30+ days ago",
                cardPostedAtText: "Posted One Month Ago",
              },
            ],
          }),
        });
      },
    },
    browserRuntime: {},
  });
  const read = async () => {
    const result = await engine.readListings({
      cards: [
        {
          ...card,
          listingPage: {
            finalUrl: url,
            html: `<main><h1>API Engineer</h1><p>Posted 30+ days ago</p>
          <p>Build data systems and maintain APIs for reporting.</p>
          ${postedAt ? "<p>Published " + postedAt + "</p>" : ""}
          <p>Applications close 2027-01-31</p></main>`,
          },
        },
      ],
      signal: new AbortController().signal,
    });
    expect(result.failures).toEqual([]);
    expect(result.jobs).toHaveLength(1);
    return store.saveFoundJobs({ searchId: null, jobs: result.jobs });
  };
  try {
    const [id] = (await read()).added;
    const original = store.getJob(id!)!;
    expect(original.postedAt).toBeNull();
    expect(original.facts.postingDateEvidence).toMatchObject({
      card: {
        text: "Posted One Month Ago",
        observedAt: card.postedAtObservedAt,
      },
      detail: { text: "Posted 30+ days ago" },
    });
    expect(original.facts.postingDateEvidence?.detail?.observedAt).toBeTypeOf(
      "string",
    );
    postedAt = "2026-11-04";
    expect((await read()).merged).toEqual([id]);
    expect(store.getJob(id!)?.postedAt).toBe("2026-11-04T00:00:00.000Z");
    postedAt = null;
    expect((await read()).merged).toEqual([id]);
    const saved = store.getJob(id!)!;
    expect(saved.postedAt).toBe("2026-11-04T00:00:00.000Z");
    expect(saved.facts.postingDateEvidence?.card).toEqual(
      original.facts.postingDateEvidence?.card,
    );
    expect(store.listJobs({ stage: "found" }).total).toBe(1);
  } finally {
    store.close();
  }
});

test("screenCards and HTTP readListings route to distinct conversation keys", async () => {
  const seed = createSeed();
  const chatWithTools = vi
    .fn<NonNullable<JobFinderAiClient["chatWithTools"]>>()
    .mockImplementation((_messages, _tools, options) => {
      if (options?.reasoningTask === "listing_screen") {
        return Promise.resolve({
          content: JSON.stringify({ keep: [{ index: 0, verdict: 1 }] }),
        });
      }
      return Promise.resolve({
        content: JSON.stringify({
          jobs: [
            {
              id: 0,
              title: "Backend Engineer",
              company: "Northwind",
              location: "Remote",
              workModes: ["remote"],
              sourceJobId: "job-1",
              employmentType: "Full-time",
              seniority: "Senior",
              salaryText: null,
              canonicalUrl: "https://board.example/jobs/1",
              applyUrl: null,
              closed: false,
              isListing: true,
              index: false,
              fullListingRead: true,
              descriptionSupplement: null,
            },
          ],
        }),
      });
    });
  const engine = createListingSearchEngine({
    aiClient: {
      ...createDeterministicJobFinderAiClient(),
      chatWithTools,
    },
    browserRuntime: {},
  });
  const card = {
    url: "https://board.example/jobs/1",
    title: "Backend Engineer",
    text: "Northwind — Backend Engineer",
    listingText:
      "Northwind is hiring a Senior Backend Engineer. Build reliable distributed backend services in TypeScript, PostgreSQL, and Node.js.",
    cardFingerprint: "fp-1",
    evidenceFingerprint: "ev-1",
    sourceId: "board",
    sourceLabel: "Board",
  };
  await engine.screenCards({
    cards: [card],
    knownUrls: () => [],
    seenCards: () => [],
    settings: JobSearchSettingsSchema.parse({}),
    context: {
      profile: seed.profile,
      searchPreferences: seed.searchPreferences,
      sources: [],
      sourceInstructionArtifacts: [],
    },
    signal: new AbortController().signal,
  });
  await engine.readListings({
    lane: "http",
    cards: [card],
    signal: new AbortController().signal,
  });

  const keys = chatWithTools.mock.calls.map((call) => call[2]?.conversationKey);
  expect(keys).toEqual([
    `listing-screening:${seed.profile.id}`,
    "listing-page-reading",
  ]);
});

test("engine.screenCards forwards workPlaces eligibility facts and savedAnswers into listing_screen", async () => {
  const seed = createSeed();
  const capturedPayloads: string[] = [];
  const chatWithTools = vi
    .fn<NonNullable<JobFinderAiClient["chatWithTools"]>>()
    .mockImplementation((messages) => {
      capturedPayloads.push(String(messages[1]?.content ?? ""));
      return Promise.resolve({
        content: JSON.stringify({ keep: [{ index: 0, verdict: 1 }] }),
      });
    });
  const engine = createListingSearchEngine({
    aiClient: {
      ...createDeterministicJobFinderAiClient(),
      chatWithTools,
    },
    browserRuntime: {},
  });

  await engine.screenCards({
    cards: [
      {
        url: "https://board.example/jobs/remote-1",
        title: "Full-Stack Engineer",
        text: "Northwind — Full-Stack Engineer",
        locationHint: "Remote - EMEA",
        cardFingerprint: "fp-remote-1",
        sourceId: "board",
        sourceLabel: "Board",
      },
    ],
    knownUrls: () => [],
    seenCards: () => [],
    settings: JobSearchSettingsSchema.parse({}),
    context: {
      profile: {
        ...seed.profile,
        currentCountry: "Albania",
        workEligibility: {
          ...seed.profile.workEligibility,
          authorizedWorkCountries: ["Albania"],
          preferredRelocationRegions: ["United Kingdom"],
          willingToTravel: true,
          willingToRelocate: true,
          requiresVisaSponsorship: true,
          remoteEligible: true,
        },
      },
      searchPreferences: seed.searchPreferences,
      sources: [],
      sourceInstructionArtifacts: [],
      savedAnswers: [
        {
          question: "Are you authorized to work in the EU?",
          answer: "No",
          country: "EU",
          savedAt: 1750000000000,
        },
      ],
    },
    signal: new AbortController().signal,
  });

  expect(capturedPayloads).toHaveLength(1);
  expect(capturedPayloads[0]).toContain('"workPlaces"');
  expect(capturedPayloads[0]).toContain('"Albania"');
  expect(capturedPayloads[0]).toContain('"United Kingdom"');
  expect(capturedPayloads[0]).toContain('"willingToTravel":true');
  expect(capturedPayloads[0]).toContain('"savedAt":1750000000000');
  expect(capturedPayloads[0]).toContain(
    "Are you authorized to work in the EU?",
  );
  expect(capturedPayloads[0]).toContain("Location: Remote - EMEA");
});

test("engine.collectSource hands undated pagination progress and screeningYield to the model in Quick mode and never imposes a hardcoded cap in Thorough mode", async () => {
  const server = createServer((req, res) => {
    const parsed = new URL(req.url ?? "/jobs", "http://127.0.0.1");
    const page = Number(parsed.searchParams.get("page") ?? "1");
    const cards = [page * 2 - 1, page * 2]
      .map(
        (id) =>
          `<article class="job"><p class="company">Co ${id}</p><h2><a href="/jobs/${id}">Support Specialist ${id}</a></h2><p>Remote - US</p></article>`,
      )
      .join("");
    const nextLink =
      page < 10 ? `<a href="/jobs?page=${page + 1}" rel="next">Next</a>` : "";
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(
      `<!doctype html><html><body><main>${cards}${nextLink}</main></body></html>`,
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}/jobs`;

  try {
    const seed = createSeed();
    const target = JobDiscoveryTargetSchema.parse({
      id: "undated-http",
      label: "Undated Board",
      startingUrl: baseUrl,
    });
    const context = {
      profile: seed.profile,
      searchPreferences: seed.searchPreferences,
      sources: [target],
      sourceInstructionArtifacts: [],
    };
    const capturedPrompts: string[] = [];
    const chatWithTools = vi
      .fn<NonNullable<JobFinderAiClient["chatWithTools"]>>()
      .mockImplementation((messages, _tools, options) => {
        expect(options?.reasoningTask).toBe("search");
        capturedPrompts.push(String(messages[1]?.content ?? ""));
        return Promise.resolve({
          content: JSON.stringify({
            continue: false,
            reason:
              "Zero relevant engineering roles across the first 5 undated pages.",
          }),
        });
      });

    const engine = createListingSearchEngine({
      aiClient: {
        ...createDeterministicJobFinderAiClient(),
        chatWithTools,
      },
      browserRuntime: {},
    });

    const quick = await engine.collectSource({
      target,
      lane: "http",
      context,
      settings: JobSearchSettingsSchema.parse({
        depth: "quick",
        postedWithin: "week",
      }),
      signal: new AbortController().signal,
      message: () => {},
      knownUrls: () => [],
      screeningProgress: () => ({
        screened: 10,
        related: 0,
        unrelated: 10,
        seen: 0,
      }),
    });

    expect(chatWithTools).toHaveBeenCalledTimes(1);
    expect(capturedPrompts[0]).toContain('"undatedCardsScanned":10');
    expect(capturedPrompts[0]).toContain('"netNewRelatedSinceLastCheck":0');
    expect(capturedPrompts[0]).toContain('"consecutiveZeroNewRelatedChecks":1');
    expect(quick.stoppedAtBoundary).toBe(true);
    expect(quick.pagesRead).toBe(5);
    expect(quick.cards).toHaveLength(10);

    // Thorough + postedWithin=any reads all 10 pages with zero model checks and zero cap.
    chatWithTools.mockClear();
    const thorough = await engine.collectSource({
      target,
      lane: "http",
      context,
      settings: JobSearchSettingsSchema.parse({
        depth: "thorough",
        postedWithin: "any",
      }),
      signal: new AbortController().signal,
      message: () => {},
      knownUrls: () => [],
    });
    expect(chatWithTools).not.toHaveBeenCalled();
    expect(thorough.pagesRead).toBe(10);
    expect(thorough.cards).toHaveLength(20);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("browser navigateFallback always supplies DB-backed lookupKnownUrls and attached lookupKnownPostings on fresh runs", async () => {
  const seed = createSeed();
  const appliedUrl = "https://board.example.test/jobs/applied-7422";
  const incompleteUrl = "https://board.example.test/jobs/incomplete-7423";
  const newUrl = "https://board.example.test/jobs/new-7424";
  let capturedLookup:
    | (NonNullable<AgentDiscoveryOptions["lookupKnownUrls"]> & {
        lookupKnownPostings?: (
          queries: readonly { url?: string | null; sourceId?: string | null }[],
        ) => Promise<
          ReadonlyMap<
            number,
            {
              status: string;
              locked: boolean;
              matchedBy: string;
              complete?: boolean;
            }
          >
        >;
      })
    | undefined;

  const engine = createListingSearchEngine({
    aiClient: {
      ...createDeterministicJobFinderAiClient(),
      chatWithTools: vi.fn<NonNullable<JobFinderAiClient["chatWithTools"]>>(),
    },
    browserRuntime: {
      readRenderedPage: () =>
        Promise.resolve({
          url: "https://board.example.test/jobs",
          finalUrl: "https://board.example.test/jobs",
          html: "<main><p>Loading...</p><script src='/app.js'></script></main>",
        }),
      runAgentDiscovery: (_source, options) => {
        expect(options.searchPreferences.remoteCountsAsAnyLocation).toBe(false);
        capturedLookup = options.lookupKnownUrls as typeof capturedLookup;
        return Promise.resolve(
          DiscoveryRunResultSchema.parse({
            source: "target_site",
            startedAt: new Date().toISOString(),
            completedAt: new Date().toISOString(),
            querySummary: "Fresh browser discovery",
            warning: null,
            jobs: [],
            agentMetadata: {
              pagesCovered: 1,
              phaseCompletionMode: "structured_finish",
              incomplete: false,
            },
          }),
        );
      },
    },
  });

  const target = JobDiscoveryTargetSchema.parse({
    id: "board-browser",
    label: "Board Browser",
    startingUrl: "https://board.example.test/jobs",
  });

  await engine.collectSource({
    target,
    lane: "browser",
    context: {
      profile: seed.profile,
      searchPreferences: seed.searchPreferences,
      remoteCountsAsAnyLocation: false,
      sources: [target],
      sourceInstructionArtifacts: [],
    },
    settings: JobSearchSettingsSchema.parse({
      depth: "quick",
      postedWithin: "any",
    }),
    signal: new AbortController().signal,
    message: () => {},
    knownUrls: (urls) =>
      urls.filter((u) => u === appliedUrl || u === incompleteUrl),
    lookupKnownPostings: (queries) => {
      const matches = new Map<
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
          matches.set(index, {
            status: "applied",
            locked: true,
            matchedBy: "url",
            complete: true,
          });
        } else if (query.url === incompleteUrl) {
          matches.set(index, {
            status: "saved",
            locked: false,
            matchedBy: "url",
            complete: false,
          });
        }
      });
      return Promise.resolve(matches);
    },
  });

  expect(capturedLookup).toBeTypeOf("function");
  expect(capturedLookup?.lookupKnownPostings).toBeTypeOf("function");
  // Plain URL fallback skips locked/complete postings but keeps incomplete found rows readable.
  expect(await capturedLookup!([appliedUrl, incompleteUrl, newUrl])).toEqual([
    appliedUrl,
  ]);
  const details = await capturedLookup!.lookupKnownPostings!([
    { url: appliedUrl, sourceId: target.id },
    { url: incompleteUrl, sourceId: target.id },
    { url: newUrl, sourceId: target.id },
  ]);
  expect(details.get(0)).toMatchObject({ status: "applied", locked: true });
  expect(details.get(1)).toMatchObject({
    status: "saved",
    locked: false,
    complete: false,
  });
  expect(details.has(2)).toBe(false);
});

test("collectSource marks security_check needsYou=true only when interactive site_protection parked a tab", async () => {
  const seed = createSeed();
  const target = JobDiscoveryTargetSchema.parse({
    id: "site-protected",
    label: "Protected Board",
    startingUrl: "https://protected.example.test/jobs",
  });
  const at = "2026-12-16T10:00:00.000Z";
  const cases = [
    {
      name: "parked interactive site_protection",
      agentMetadata: {
        incomplete: true,
        accessBlockerReason: "site_protection" as const,
        phaseCompletionMode: "blocked_site_protection" as const,
        phaseCompletionReason: "Cloudflare verification remained after attempt.",
        parkedTab: {
          tabId: "tab-parked-1",
          url: target.startingUrl,
          title: "Just a moment...",
        },
      },
      expectedNeedsYou: true,
      expectedBlockedBy: "security_check" as const,
    },
    {
      name: "unparked site_protection (missing parkedTab)",
      agentMetadata: {
        incomplete: true,
        accessBlockerReason: "site_protection" as const,
        phaseCompletionMode: "blocked_site_protection" as const,
        phaseCompletionReason: "Cloudflare verification remained after attempt.",
      },
      expectedNeedsYou: false,
      expectedBlockedBy: "security_check" as const,
    },
    {
      name: "unparked site_protection (null tabId)",
      agentMetadata: {
        incomplete: true,
        accessBlockerReason: "site_protection" as const,
        phaseCompletionMode: "blocked_site_protection" as const,
        phaseCompletionReason: "Cloudflare verification remained after attempt.",
        parkedTab: {
          tabId: null,
          url: target.startingUrl,
          title: "Just a moment...",
        },
      },
      expectedNeedsYou: false,
      expectedBlockedBy: "security_check" as const,
    },
    {
      name: "runtime_failed with parkedTab must not create a ticket",
      agentMetadata: {
        incomplete: true,
        accessBlockerReason: "site_protection" as const,
        phaseCompletionMode: "runtime_failed" as const,
        phaseCompletionReason: "Browser disconnected during check.",
        parkedTab: {
          tabId: "tab-parked-2",
          url: target.startingUrl,
          title: "Just a moment...",
        },
      },
      expectedNeedsYou: false,
      expectedBlockedBy: "security_check" as const,
    },
  ];

  for (const scenario of cases) {
    const engine = createListingSearchEngine({
      aiClient: {
        ...createDeterministicJobFinderAiClient(),
        chatWithTools: vi.fn<NonNullable<JobFinderAiClient["chatWithTools"]>>(),
      },
      browserRuntime: {
        readRenderedPage: () =>
          Promise.reject(new Error("HTTP 403 challenge page")),
        runAgentDiscovery: () =>
          Promise.resolve(
            DiscoveryRunResultSchema.parse({
              source: "target_site",
              startedAt: at,
              completedAt: at,
              querySummary: scenario.name,
              warning: null,
              jobs: [],
              agentMetadata: scenario.agentMetadata,
            }),
          ),
      },
    });
    const inventory = await engine.collectSource({
      target,
      lane: "browser",
      context: {
        profile: seed.profile,
        searchPreferences: seed.searchPreferences,
        sources: [target],
        sourceInstructionArtifacts: [],
      },
      settings: JobSearchSettingsSchema.parse({
        depth: "thorough",
        postedWithin: "any",
      }),
      signal: new AbortController().signal,
      message: () => {},
      knownUrls: () => [],
    });
    expect(inventory.blockedBy, scenario.name).toBe(scenario.expectedBlockedBy);
    expect(inventory.needsYou, scenario.name).toBe(scenario.expectedNeedsYou);
    expect(inventory.complete, scenario.name).toBe(false);
  }
});

test("batches passive browser readListings chunks (lead 2 then 4) to reuse site chrome and escalates only individual requiresInteraction failures", async () => {
  const seed = createSeed();
  const batchSizes: number[] = [];
  const escalatedUrls: string[] = [];
  const streamedBatches: number[] = [];
  const nav =
    '<nav><a href="https://board.example.test/jobs">Jobs</a><a href="https://board.example.test/about">About</a></nav>';
  const cards = Array.from({ length: 6 }, (_, index) => ({
    url: `https://board.example.test/jobs/role-${index + 1}`,
    title: `Engineer ${index + 1}`,
    text: `Engineer ${index + 1}\nNorthwind\nRemote`,
    sourceId: "board",
    sourceLabel: "Board",
    cardFingerprint: `fp-${index + 1}`,
  }));

  const engine = createListingSearchEngine({
    aiClient: {
      ...createDeterministicJobFinderAiClient(),
      chatWithTools: (messages) => {
        const parsed = JSON.parse(messages[1]?.content ?? "{}") as {
          listings: Array<{ id: number; title: string; url: string }>;
        };
        batchSizes.push(parsed.listings.length);
        return Promise.resolve({
          content: JSON.stringify({
            jobs: parsed.listings.map((item) => {
              const needsInteractive = item.url.endsWith("/role-4");
              return {
                id: item.id,
                title: item.title,
                company: "Northwind",
                location: "Remote",
                workModes: ["remote"],
                sourceJobId: null,
                employmentType: "Full-time",
                seniority: null,
                salaryText: null,
                canonicalUrl: item.url,
                applyUrl: null,
                closed: false,
                isListing: true,
                index: false,
                fullListingRead: !needsInteractive,
                requiresInteraction: needsInteractive,
              };
            }),
          }),
        });
      },
    },
    browserRuntime: {
      readRenderedPage: (url) =>
        Promise.resolve({
          finalUrl: url,
          html: `<html><body>${nav}<main><h1>${url}</h1><p>Build reliable backend services for ${url}.</p></main></body></html>`,
          visibleText: `Northwind Board\nJobs\nAbout\n${url}\nBuild reliable backend services for ${url}.\nPrivacy\nTerms`,
        }),
      runAgentDiscovery: (_source, options) => {
        const requestedUrl = options.requestedListing?.url ?? "";
        escalatedUrls.push(requestedUrl);
        return Promise.resolve(
          DiscoveryRunResultSchema.parse({
            source: "target_site",
            startedAt: new Date().toISOString(),
            completedAt: new Date().toISOString(),
            querySummary: "Interactive detail read",
            warning: null,
            jobs: [
              {
                ...seed.savedJobs[0],
                canonicalUrl: requestedUrl,
                applicationUrl: null,
                title: "Engineer 4",
                company: "Northwind",
                location: "Remote",
                description: "Revealed description after clicking show more.",
                listingDetailFetch: {
                  attemptedAt: new Date().toISOString(),
                  outcome: "enriched",
                  method: "page_text",
                  detail: "Read interactively.",
                },
              },
            ],
          }),
        );
      },
    },
  });

  const result = await engine.readListings({
    cards,
    lane: "browser",
    signal: new AbortController().signal,
    onRead: (readCards) => {
      streamedBatches.push(readCards.length);
      return Promise.resolve();
    },
    context: {
      profile: seed.profile,
      searchPreferences: seed.searchPreferences,
      sources: [],
      sourceInstructionArtifacts: [],
    },
  });

  // 6 cards run as 2 passive page_read chunks (lead 2, then 4) instead of 6 single-card calls.
  expect(batchSizes).toEqual([2, 4]);
  // Only role-4 escalated to interactive browser agent discovery.
  expect(escalatedUrls).toEqual(["https://board.example.test/jobs/role-4"]);
  // Settled cards stream immediately (2 from lead chunk, 3 non-escalating from second chunk, then 1 escalated).
  expect(streamedBatches).toEqual([2, 3, 1]);
  expect(result.jobs).toHaveLength(6);
  expect(result.failures).toEqual([]);
});
