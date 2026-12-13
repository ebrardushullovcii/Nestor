import {
  CandidateProfileSchema,
  JobDetailSchema,
  JobSearchPreferencesSchema,
  type ListingCard,
} from "@nestor/contracts";
import { expect, test, vi } from "vitest";
import type { LLMClient } from "../agent/contracts";
import type { AgentConfig } from "../types";
import { createJobSearchPrompts } from "./job-search-prompts";
import {
  collectSource,
  fitJobs,
  readListings,
  roleGoalsKey,
  screenCards,
} from "./listing-engine";
import {
  buildRoleScreenWorkPlaces,
  encodeScreeningEvidence,
  professionEvidence,
} from "./listing-screening";

const NOW = "2026-12-09T09:00:00.000Z";

function syntheticProfile(overrides: Record<string, unknown> = {}) {
  return CandidateProfileSchema.parse({
    id: "synthetic-cost-diet",
    firstName: "Robin",
    lastName: "Ashford",
    fullName: "Robin Ashford",
    headline: "Senior Full-Stack & Distributed Systems Engineer",
    summary:
      "Builds TypeScript, Node.js, React, PostgreSQL, and distributed backend platforms.",
    currentLocation: "Tirana, Albania",
    currentCity: "Tirana",
    currentCountry: "Albania",
    citizenshipCountries: ["Albania"],
    yearsExperience: 7,
    skills: ["TypeScript", "React", "Node.js", "PostgreSQL", "Go", "AWS"],
    spokenLanguages: [
      { id: "lang-en", language: "English", proficiency: "fluent" },
    ],
    workEligibility: {
      authorizedWorkCountries: ["Albania"],
      requiresVisaSponsorship: true,
      willingToRelocate: true,
      preferredRelocationRegions: ["Germany", "Netherlands", "United Kingdom"],
      remoteEligible: true,
      workAuthorizationInOwnWords:
        "Can work remotely worldwide or EMEA without sponsorship; relocation to EU/UK requires visa sponsorship.",
    },
    baseResume: {
      id: "resume-synthetic",
      fileName: "synthetic.txt",
      uploadedAt: NOW,
      textContent:
        "Robin Ashford — Senior Full-Stack Engineer. Shipped TypeScript/React/Node.js services at scale. ".repeat(
          30,
        ),
    },
    ...overrides,
  });
}

test("public ATS feeds emit clean multi-line card text without job IDs or raw JSON while preserving full listingText", async () => {
  const fullHtmlDescription =
    "<p>Own distributed backend APIs, data pipelines, and observability.</p>" +
    "<p>Requirements: TypeScript, Node.js, PostgreSQL, distributed systems.</p>" +
    `<p>${"Detailed engineering responsibilities and architecture context. ".repeat(60)}</p>`;
  const boardUrl = "https://job-boards.greenhouse.io/northwind";
  const payload = {
    jobs: [
      {
        id: 4001001,
        requisition_id: "REQ-9001",
        updated_at: "2026-12-09T01:12:00-05:00",
        first_published: "2026-11-10T10:00:00Z",
        title: "Account Executive",
        absolute_url: `${boardUrl}/jobs/4001001`,
        location: { name: "San Francisco, CA" },
        offices: [{ name: "SF HQ", location: "San Francisco, CA" }],
        departments: [{ name: "Sales" }],
        workplaceType: "Hybrid",
        employmentType: "Full-time",
        metadata: [
          { name: "Work Authorization", value: "United States required" },
        ],
        content: fullHtmlDescription,
      },
      {
        id: 4001002,
        requisition_id: "REQ-9002",
        updated_at: "2026-12-09T02:45:00-05:00",
        first_published: "2026-11-28T10:00:00Z",
        title: "Account Executive",
        absolute_url: `${boardUrl}/jobs/4001002`,
        location: { name: "San Francisco, CA" },
        offices: [{ name: "SF HQ", location: "San Francisco, CA" }],
        departments: [{ name: "Sales" }],
        workplaceType: "Hybrid",
        employmentType: "Full-time",
        metadata: [
          { name: "Work Authorization", value: "United States required" },
        ],
        content: fullHtmlDescription,
      },
      {
        id: 4001003,
        requisition_id: "REQ-9003",
        updated_at: "2026-12-09T03:00:00-05:00",
        first_published: "2026-12-05T10:00:00Z",
        title: "Senior Backend Engineer",
        absolute_url: `${boardUrl}/jobs/4001003`,
        location: { name: "Remote, EMEA" },
        departments: [{ name: "Engineering" }],
        workplaceType: "Remote",
        employmentType: "Full-time",
        content: fullHtmlDescription,
      },
    ],
  };
  const boardMetadata = JSON.stringify({
    name: "Northwind Systems",
    content: "<p>" + "Long company overview HTML boilerplate. ".repeat(40) + "</p>",
  });
  const readPage = vi.fn((url: string) =>
    Promise.resolve({
      finalUrl: url,
      html: url.includes("content=true") ? JSON.stringify(payload) : boardMetadata,
    }),
  );

  const inventory = await collectSource({
    source: { id: "gh-northwind", label: "Northwind", url: boardUrl },
    readPage,
  });

  expect(inventory.cards).toHaveLength(3);
  const [salesA, salesB, eng] = inventory.cards as [
    ListingCard,
    ListingCard,
    ListingCard,
  ];

  // Clean human-readable multi-line text: zero JSON wrapper, zero unique IDs,
  // zero updated_at timestamps, zero raw companyEvidence HTML.
  for (const card of [salesA, salesB, eng]) {
    expect(card.text.trimStart().startsWith("{")).toBe(false);
    expect(card.text).not.toContain("400100");
    expect(card.text).not.toContain("REQ-900");
    expect(card.text).not.toContain("2026-12-09T");
    expect(card.text).not.toContain("Long company overview HTML boilerplate");
    expect(card.text).toContain("Company: Northwind Systems");
    expect(card.text).toContain("Employment type: Full-time");
    expect(card.listingText).toContain(
      "Requirements: TypeScript, Node.js, PostgreSQL, distributed systems.",
    );
    expect(card.listingText!.length).toBeGreaterThan(3_500);
  }
  expect(salesA.text).toContain("Location: San Francisco, CA");
  expect(salesA.text).toContain("Department: Sales");
  expect(salesA.text).toContain("Work mode: Hybrid");
  expect(salesA.text).toContain("Posted: 2026-11-10");
  expect(salesA.text).toContain("Work Authorization: United States required");

  // Identical postings with different job IDs, updated_at, and publish dates
  // share identical professionEvidence -> deduplicate to ONE title in screenCards!
  expect(professionEvidence(salesA)).toBe(professionEvidence(salesB));

  // Dictionary compression deduplicates repeated lines across the batch.
  const encoded = encodeScreeningEvidence([
    [0, salesA.title, professionEvidence(salesA), undefined],
    [1, eng.title, professionEvidence(eng), undefined],
  ]);
  expect(
    encoded.evidenceBlocks.filter((line) => line === "Company: Northwind Systems"),
  ).toHaveLength(1);
  expect(
    encoded.evidenceBlocks.filter((line) => line === "Employment type: Full-time"),
  ).toHaveLength(1);

  // Stage-1 screenCards deduplicates salesA+salesB into ONE row and NEVER dumps
  // the 3.5KB+ full description into the Stage-1 prompt.
  const screenPayloads: string[] = [];
  const screenClient: LLMClient = {
    chatWithTools: vi.fn<LLMClient["chatWithTools"]>((messages) => {
      const content = String(messages[1]?.content ?? "");
      screenPayloads.push(content);
      const parsed = JSON.parse(content) as { titles: [number, string][] };
      return Promise.resolve({
        content: JSON.stringify({
          keep: parsed.titles.map(([index, title]) => ({
            index,
            verdict: title.includes("engineer") ? 1 : 0,
          })),
        }),
      });
    }),
  };
  const screened = await screenCards({
    cards: inventory.cards,
    client: screenClient,
    goals: {
      targetRoles: ["Backend Engineer"],
      relatedRoles: ["Full-Stack Engineer"],
      strategy: "related_roles",
      workPlaces: buildRoleScreenWorkPlaces({ profile: syntheticProfile() }),
    },
  });
  expect(screenPayloads).toHaveLength(1);
  const parsedStage1 = JSON.parse(screenPayloads[0]) as {
    titles: [number, string, number[], number[] | null][];
  };
  // 3 cards collapsed into 2 unique titleKeys (Account Executive deduped across IDs/dates).
  expect(parsedStage1.titles).toHaveLength(2);
  // Stage-1 never attaches fullListingDutyEvidence (index 3 is null).
  expect(parsedStage1.titles.every((row) => row[3] === null)).toBe(true);
  expect(screenPayloads[0]).not.toContain(
    "Detailed engineering responsibilities and architecture context",
  );
  // Full listingText stays 100% intact on related cards and flows straight into readListings -> FoundJob!
  expect(screened.related).toHaveLength(1);
  expect(screened.related[0]?.url).toBe(eng.url);
  expect(screened.seen).toHaveLength(2);
  const readResult = await readListings({
    cards: screened.related,
    client: screenClient,
    readPage: vi.fn(() =>
      Promise.reject(new Error("Provider-complete ATS card needs no HTTP fetch")),
    ),
  });
  expect(readResult.jobs).toHaveLength(1);
  expect(readResult.jobs[0]?.description).toContain(
    "Requirements: TypeScript, Node.js, PostgreSQL, distributed systems.",
  );
  expect(readResult.jobs[0]?.description.length).toBeGreaterThan(3_500);
});

test("the card screening key tracks the supplied time zone and omits missing zones", () => {
  const goals = (timeZone: string | null) => ({
    targetRoles: ["Backend Engineer"],
    relatedRoles: [],
    strategy: "target_roles" as const,
    workPlaces: buildRoleScreenWorkPlaces({
      profile: syntheticProfile({ timeZone }),
    }),
  });
  expect(goals(null).workPlaces).not.toHaveProperty("timeZone");
  expect(roleGoalsKey(goals(null))).not.toBe(roleGoalsKey(goals("UTC")));
  expect(roleGoalsKey(goals("UTC"))).not.toBe(roleGoalsKey(goals("UTC+1")));
});

test("consecutive listing_screen, fit_batch, and search prompt prefixes stay byte-identical for provider prompt caching", async () => {
  const profile = syntheticProfile({ timeZone: "Europe/Tirane" });
  const workPlacesA = buildRoleScreenWorkPlaces({
    profile,
    searchPreferences: {
      locations: ["Remote"],
      excludedLocations: ["Antarctica"],
      workModes: ["remote"],
    },
    remoteCountsAsAnyLocation: true,
    savedAnswers: [
      { question: "Need sponsorship?", answer: "Only for relocation" },
    ],
  });
  // Construct the same workPlaces with reversed top-level key insertion order.
  const workPlacesB = Object.fromEntries(
    Object.entries(workPlacesA).reverse(),
  ) as typeof workPlacesA;

  const screenCalls: Array<{
    system: string;
    user: string;
    stableLead?: string;
  }> = [];
  const screenClient: LLMClient = {
    chatWithTools: vi.fn<LLMClient["chatWithTools"]>(
      (messages, _tools, options) => {
        screenCalls.push({
          system: String(messages[0]?.content ?? ""),
          user: String(messages[1]?.content ?? ""),
          stableLead: options?.stableLead,
        });
        const parsed = JSON.parse(String(messages[1]?.content ?? "{}")) as {
          titles: [number, string][];
        };
        return Promise.resolve({
          content: JSON.stringify({
            keep: parsed.titles.map(([index]) => ({ index, verdict: 1 })),
          }),
        });
      },
    ),
  };

  const makeCard = (n: number): ListingCard => ({
    url: `https://board.example.test/jobs/${n}`,
    title: `Role ${n}`,
    text: `Role ${n}\nCompany: Synthetic Co\nLocation: Remote`,
    cardFingerprint: `fp-${n}`,
    sourceId: "board",
    sourceLabel: "Board",
  });

  await screenCards({
    cards: [makeCard(1), makeCard(2)],
    client: screenClient,
    goals: {
      targetRoles: ["Backend Engineer"],
      relatedRoles: ["Full-Stack Engineer"],
      strategy: "related_roles",
      workPlaces: workPlacesA,
    },
  });
  await screenCards({
    cards: [makeCard(3), makeCard(4)],
    client: screenClient,
    goals: {
      targetRoles: ["Backend Engineer"],
      relatedRoles: ["Full-Stack Engineer"],
      strategy: "related_roles",
      workPlaces: workPlacesB,
    },
  });
  expect(screenCalls).toHaveLength(2);
  expect(JSON.parse(screenCalls[0].user)).toMatchObject({
    goals: { workPlaces: { timeZone: "Europe/Tirane" } },
  });
  expect(screenCalls[0].system).toBe(screenCalls[1].system);
  const screenLead = screenCalls[0].stableLead ?? "";
  expect(screenLead.length).toBeGreaterThan(0);
  expect(screenCalls[0].stableLead).toBe(screenCalls[1].stableLead);
  expect(screenCalls[0].user.startsWith(screenLead)).toBe(true);
  expect(screenCalls[1].user.startsWith(screenLead)).toBe(true);

  // fit_batch: two consecutive batches with different dates/jobs share byte-identical
  // system prompt AND byte-identical stableLead + stableLeadEnd prefix.
  const fitCalls: Array<{
    system: string;
    user: string;
    prefix: string;
  }> = [];
  const fitClient: LLMClient = {
    chatWithTools: vi.fn<LLMClient["chatWithTools"]>(
      (messages, _tools, options) => {
        fitCalls.push({
          system: String(messages[0]?.content ?? ""),
          user: String(messages[1]?.content ?? ""),
          prefix: `${options?.stableLead ?? ""}${options?.stableLeadEnd ?? ""}`,
        });
        const parsed = JSON.parse(String(messages[1]?.content ?? "{}")) as {
          listings: { id: number }[];
        };
        return Promise.resolve({
          content: JSON.stringify({
            fits: parsed.listings.map(({ id }) => ({
              id,
              e: ["compatible", "Remote", "broader_remote", ""],
              s: 84,
              why: "Strong TypeScript and distributed backend alignment.",
              w: "Strong stack match",
              r: ["strong", "Exact backend role"],
              p: ["aligned", "Remote matches"],
              c: ["strong", "Direct evidence"],
              h: ["met", "No blockers"],
              pay: {
                minimum: null,
                maximum: null,
                currency: null,
                interval: null,
                basis: null,
                quote: "",
              },
            })),
          }),
        });
      },
    ),
  };
  const makeDetail = (id: number) =>
    JobDetailSchema.parse({
      id,
      stage: "found",
      stageNote: null,
      stageChangedAt: NOW,
      title: `Backend Engineer ${id}`,
      company: `Employer ${id}`,
      location: "Remote",
      workModes: ["remote"],
      salaryText: null,
      fitScore: null,
      fitSummary: null,
      postedAt: "2026-12-01T00:00:00.000Z",
      foundAt: NOW,
      searchId: null,
      sourceLabel: "Board",
      sourceCount: 1,
      url: `https://board.example.test/fit/${id}`,
      applyUrl: null,
      seenAt: NOW,
      description: `Build distributed TypeScript services for system ${id}.`,
      summary: null,
      seniority: "Senior",
      employmentType: "Full-time",
      salary: null,
      facts: { fullListingRead: true },
      fit: null,
      sightings: [],
    });

  await fitJobs({
    client: fitClient,
    profile,
    goals: { targetRoles: ["Backend Engineer"], locations: ["Remote"] },
    assessmentDate: "2026-12-08",
    postedWithin: "month",
    jobs: [makeDetail(101)],
  });
  await fitJobs({
    client: fitClient,
    profile: {
      ...profile,
      baseResume: Object.fromEntries(
        Object.entries(profile.baseResume).reverse(),
      ) as typeof profile.baseResume,
    },
    goals: { locations: ["Remote"], targetRoles: ["Backend Engineer"] },
    assessmentDate: "2026-12-09",
    postedWithin: "week",
    jobs: [makeDetail(102)],
  });
  expect(fitCalls).toHaveLength(2);
  expect(fitCalls[0].system).toBe(fitCalls[1].system);
  expect(fitCalls[0].prefix.length).toBeGreaterThan(200);
  expect(fitCalls[0].prefix).toBe(fitCalls[1].prefix);
  expect(fitCalls[0].prefix).not.toContain("2026-12-08");
  expect(fitCalls[1].prefix).not.toContain("2026-12-09");
  expect(fitCalls[0].user.startsWith(fitCalls[0].prefix)).toBe(true);
  expect(fitCalls[1].user.startsWith(fitCalls[1].prefix)).toBe(true);

  // createJobSearchPrompts: static instructions + candidate eligibility sit strictly
  // FIRST before the UTC date / site suffix across different days.
  const baseConfig: AgentConfig = {
    source: "target_site",
    navigationPolicy: { allowedHostnames: ["board.example.test"] },
    startingUrls: ["https://board.example.test/jobs/1"],
    userProfile: profile,
    searchPreferences: JobSearchPreferencesSchema.parse({
      targetRoles: ["Backend Engineer"],
      locations: ["Remote"],
      workModes: ["remote"],
      minimumSalaryUsd: null,
      approvalMode: "review_before_submit",
      tailoringMode: "balanced",
    }),
    promptContext: {
      siteLabel: "Synthetic Board",
      searchRequest: {
        intent: "",
        breadth: "wide",
        depth: "quick",
        postedWithin: "month",
        freshness: "recent",
        sourceIds: ["board"],
      },
    },
    requestedListing: {
      url: "https://board.example.test/jobs/1",
      title: "Backend Engineer",
      text: "Backend Engineer\nRemote",
      verifyEligibility: true,
    },
    targetJobCount: 1,
    maxSteps: 10,
  };
  const verifyDay1 = createJobSearchPrompts(baseConfig, "2026-12-08");
  const verifyDay2 = createJobSearchPrompts(baseConfig, "2026-12-09");
  const verifyDateIdx = verifyDay1.system.indexOf("Today's UTC date is ");
  expect(verifyDateIdx).toBeGreaterThan(verifyDay1.system.length - 40);
  expect(verifyDay1.system.slice(0, verifyDateIdx)).toBe(
    verifyDay2.system.slice(0, verifyDateIdx),
  );

  const searchConfig: AgentConfig = {
    ...baseConfig,
    requestedListing: undefined,
  };
  const searchDay1 = createJobSearchPrompts(searchConfig, "2026-12-08");
  const searchDay2 = createJobSearchPrompts(
    {
      ...searchConfig,
      promptContext: {
        ...searchConfig.promptContext,
        searchRequest: {
          ...searchConfig.promptContext.searchRequest!,
          intent: "Focus on backend APIs",
        },
      },
    },
    "2026-12-09",
  );
  const searchNoteIdx = searchDay2.system.indexOf("The person asked for: ");
  expect(searchNoteIdx).toBeGreaterThan(
    searchDay2.system.indexOf("Where they live, may work and would move"),
  );
  expect(searchDay1.system.slice(0, searchNoteIdx)).toBe(
    searchDay2.system.slice(0, searchNoteIdx),
  );
});

test("Stage-2 verdict 2 splits distinct duties on identical compact cards and never poisons later waves", async () => {
  const sharedCardText = "Specialist\nCompany: Northwind\nLocation: Remote";
  const engineeringCard: ListingCard = {
    url: "https://job-boards.greenhouse.io/northwind/jobs/901",
    title: "Specialist",
    text: sharedCardText,
    listingText:
      "Build TypeScript and Node.js backend APIs, PostgreSQL schemas, and distributed services.",
    cardFingerprint: "specialist-901",
    sourceId: "gh-northwind",
    sourceLabel: "Northwind",
  };
  const accountingCard: ListingCard = {
    url: "https://job-boards.greenhouse.io/northwind/jobs/902",
    title: "Specialist",
    text: sharedCardText,
    listingText:
      "Manage accounts payable ledgers, quarterly tax filings, and general ledger reconciliation.",
    cardFingerprint: "specialist-902",
    sourceId: "gh-northwind",
    sourceLabel: "Northwind",
  };
  const laterWaveEngineeringCard: ListingCard = {
    url: "https://job-boards.greenhouse.io/northwind/jobs/903",
    title: "Specialist",
    text: sharedCardText,
    listingText:
      "Own React and TypeScript web applications and cloud backend services.",
    cardFingerprint: "specialist-903",
    sourceId: "gh-northwind",
    sourceLabel: "Northwind",
  };

  const stageCalls: Array<{ stage: string; count: number }> = [];
  const client: LLMClient = {
    chatWithTools: vi.fn<LLMClient["chatWithTools"]>((messages) => {
      const system = String(messages[0]?.content ?? "");
      const payload = JSON.parse(String(messages[1]?.content ?? "{}")) as {
        evidenceBlocks: string[];
        titles: [number, string, number[] | null, number[] | null][];
      };
      const isDuties = system.includes("These are the titles you asked to check");
      stageCalls.push({
        stage: isDuties ? "duties" : "card",
        count: payload.titles.length,
      });
      if (!isDuties) {
        return Promise.resolve({
          content: JSON.stringify({
            keep: payload.titles.map(([index]) => ({ index, verdict: 2 })),
          }),
        });
      }
      return Promise.resolve({
        content: JSON.stringify({
          keep: payload.titles.map(([index, , , dutyIds]) => {
            const dutyText = (dutyIds ?? [])
              .map((id) => payload.evidenceBlocks[id] ?? "")
              .join("\n");
            return {
              index,
              verdict: dutyText.includes("TypeScript") ? 1 : 0,
            };
          }),
        }),
      });
    }),
  };

  const sharedDecisions = new Map<string, boolean>();
  const goals = {
    targetRoles: ["Software Engineer"],
    relatedRoles: ["Full-Stack Engineer"],
    strategy: "related_roles" as const,
  };

  // Wave 1: both cards share compact card text -> 1 Stage-1 row (verdict 2),
  // then Stage-2 splits into 2 distinct duty rows -> keeps engineering, rejects accounting!
  const wave1 = await screenCards({
    cards: [engineeringCard, accountingCard],
    client,
    goals,
    decisions: sharedDecisions,
  });
  expect(wave1.related.map((c) => c.url)).toEqual([engineeringCard.url]);
  expect(wave1.seen.map((c) => c.url)).toEqual([accountingCard.url]);
  expect(stageCalls).toEqual([
    { stage: "card", count: 1 },
    { stage: "duties", count: 2 },
  ]);

  // Wave 2: another engineering vacancy with the exact same compact card is NOT
  // poisoned by Wave 1's accounting rejection!
  const wave2 = await screenCards({
    cards: [laterWaveEngineeringCard],
    client,
    goals,
    decisions: sharedDecisions,
  });
  expect(wave2.related.map((c) => c.url)).toEqual([laterWaveEngineeringCard.url]);
  expect(wave2.seen).toEqual([]);
});

test("public ATS feeds preserve application deadlines, object-valued custom metadata, and itemized compensation without JSON noise", async () => {
  const boardUrl = "https://jobs.ashbyhq.com/northwind-meta";
  const payload = {
    jobs: [
      {
        id: "ashby-meta-1",
        title: "Staff Backend Engineer",
        jobUrl: `${boardUrl}/ashby-meta-1`,
        applyUrl: `${boardUrl}/ashby-meta-1/application`,
        location: "Remote",
        department: "Engineering",
        workplaceType: "Remote",
        employmentType: "Full-time",
        publishedAt: "2026-12-01T10:00:00.000Z",
        applicationDeadline: "2026-12-31",
        metadata: [
          {
            name: "Hiring Region",
            value: { id: 42, name: "European Union Only" },
          },
          {
            name: "Visa Policy",
            value: { sponsorship: false, country: "Germany" },
          },
        ],
        compensation: {
          summaryComponents: [
            {
              label: "Base Salary",
              minValue: 140000,
              maxValue: 185000,
              currencyCode: "EUR",
              interval: "1 YEAR",
            },
            {
              label: "Equity",
              minValue: 30000,
              maxValue: 50000,
              currencyCode: "EUR",
              interval: "1 YEAR",
            },
          ],
        },
        descriptionPlain: "Own high-throughput distributed services in TypeScript.",
      },
    ],
  };

  const inventory = await collectSource({
    source: { id: "ashby-meta", label: "Northwind Meta", url: boardUrl },
    readPage: (url) =>
      Promise.resolve({
        finalUrl: url,
        html:
          url === boardUrl
            ? "<title>Jobs at Northwind Meta</title>"
            : JSON.stringify(payload),
      }),
  });

  expect(inventory.cards).toHaveLength(1);
  const card = inventory.cards[0];
  expect(card.text.trimStart().startsWith("{")).toBe(false);
  expect(card.text).not.toContain("ashby-meta-1");
  expect(card.text).toContain("Application deadline: 2026-12-31");
  expect(card.text).toContain("Hiring Region: European Union Only");
  expect(card.text).toContain("Visa Policy: country: Germany, sponsorship: false");
  expect(card.text).toContain(
    "Compensation: Base Salary: EUR 140000–185000 (1 YEAR) — Equity: EUR 30000–50000 (1 YEAR)",
  );
  expect(card.providerFacts?.salaryText).toContain("EUR 140000–185000");
});

test("quantitative Batch-14-shaped synthetic ATS board benchmark proves >90% Stage-1 payload drop and >70% prefix cacheability", async () => {
  const boardUrl = "https://jobs.ashbyhq.com/synthetic-scale";
  const roles = [
    { title: "Account Executive", dept: "Sales", loc: "San Francisco, CA", mode: "Hybrid" },
    { title: "Enterprise Account Executive", dept: "Sales", loc: "New York, NY", mode: "Hybrid" },
    { title: "Solutions Architect", dept: "Sales Engineering", loc: "London, UK", mode: "Hybrid" },
    { title: "Technical Recruiter", dept: "People", loc: "San Francisco, CA", mode: "Onsite" },
    { title: "Legal Counsel", dept: "Legal", loc: "New York, NY", mode: "Onsite" },
    { title: "Customer Success Manager", dept: "Customer", loc: "Austin, TX", mode: "Hybrid" },
    { title: "Workplace Coordinator", dept: "Operations", loc: "San Francisco, CA", mode: "Onsite" },
    { title: "Finance Manager", dept: "Finance", loc: "New York, NY", mode: "Hybrid" },
    { title: "Security Analyst", dept: "Security", loc: "Remote, US", mode: "Remote" },
    { title: "Senior Software Engineer", dept: "Engineering", loc: "Remote, EMEA", mode: "Remote" },
    { title: "Staff Backend Engineer", dept: "Engineering", loc: "Remote", mode: "Remote" },
    { title: "Product Designer", dept: "Design", loc: "London, UK", mode: "Hybrid" },
    { title: "Data Scientist", dept: "Data", loc: "Berlin, Germany", mode: "Hybrid" },
    { title: "DevOps Engineer", dept: "Infrastructure", loc: "Remote, Europe", mode: "Remote" },
    { title: "Marketing Lead", dept: "Marketing", loc: "San Francisco, CA", mode: "Hybrid" },
    { title: "Sales Development Representative", dept: "Sales", loc: "Austin, TX", mode: "Onsite" },
    { title: "Product Manager", dept: "Product", loc: "San Francisco, CA", mode: "Hybrid" },
    { title: "IT Support Specialist", dept: "IT", loc: "New York, NY", mode: "Onsite" },
    { title: "Payroll Specialist", dept: "Finance", loc: "Dublin, Ireland", mode: "Hybrid" },
    { title: "Full-Stack Engineer", dept: "Engineering", loc: "Remote, Worldwide", mode: "Remote" },
    { title: "Field Marketing Manager", dept: "Marketing", loc: "London, UK", mode: "Hybrid" },
    { title: "Executive Assistant", dept: "Operations", loc: "San Francisco, CA", mode: "Onsite" },
    { title: "Partnerships Manager", dept: "Business Development", loc: "New York, NY", mode: "Hybrid" },
    { title: "Solutions Engineer", dept: "Sales Engineering", loc: "Berlin, Germany", mode: "Hybrid" },
    { title: "Research Scientist", dept: "Research", loc: "San Francisco, CA", mode: "Onsite" },
  ];
  const boilerplateDesc =
    "About the company: We build cloud infrastructure for global enterprises. ".repeat(
      22,
    ) +
    "\n\nResponsibilities:\n- Collaborate across global stakeholders and deliver measurable quarterly outcomes.\n".repeat(
      14,
    ) +
    "\n\nBenefits & Equal Opportunity:\n- Competitive compensation, equity, healthcare, and inclusive workplace policy.\n".repeat(
      10,
    );
  const ashbyRows = Array.from({ length: 100 }, (_, i) => {
    const role = roles[i % roles.length];
    return {
      id: `ashby-uuid-${1000 + i}`,
      title: role.title,
      jobUrl: `${boardUrl}/ashby-uuid-${1000 + i}`,
      applyUrl: `${boardUrl}/ashby-uuid-${1000 + i}/application`,
      location: role.loc,
      department: role.dept,
      workplaceType: role.mode,
      employmentType: "Full-time",
      publishedAt: `2026-11-${String((i % 28) + 1).padStart(2, "0")}T10:00:00.000Z`,
      updated_at: `2026-12-09T01:${String(i % 60).padStart(2, "0")}:00.000Z`,
      compensation: {
        compensationTierSummary: "$150K – $210K",
        summaryComponents: [
          {
            label: "Base Salary",
            minValue: 150000,
            maxValue: 210000,
            currencyCode: "USD",
            interval: "1 YEAR",
          },
        ],
        compensationTiers: [
          {
            id: `tier-${i}`,
            title: "Standard Tier",
            components: [
              {
                compensationType: "Salary",
                minValue: 150000,
                maxValue: 210000,
                currencyCode: "USD",
              },
            ],
          },
        ],
      },
      descriptionPlain: `${role.title} (${role.dept}) — ${boilerplateDesc}`,
    };
  });

  const inventory = await collectSource({
    source: { id: "ashby-scale", label: "Synthetic Scale", url: boardUrl },
    readPage: (url) =>
      Promise.resolve({
        finalUrl: url,
        html:
          url === boardUrl
            ? "<title>Jobs at Synthetic Scale</title>"
            : JSON.stringify({ jobs: ashbyRows }),
      }),
  });
  expect(inventory.cards).toHaveLength(100);

  const goals = {
    targetRoles: ["Software Engineer", "Backend Engineer", "Full-Stack Engineer"],
    relatedRoles: ["Platform Engineer", "DevOps Engineer"],
    strategy: "related_roles" as const,
    request: "",
    workPlaces: buildRoleScreenWorkPlaces({
      profile: syntheticProfile(),
      searchPreferences: {
        locations: ["Remote"],
        excludedLocations: [],
        workModes: ["remote"],
      },
      remoteCountsAsAnyLocation: true,
      countryOptionFallbacks: [
        {
          primary: "Albania",
          fallback: "Other / International",
          whenNeitherOffered: "skip_application",
        },
      ],
      savedAnswers: [
        {
          question: "Current work authorization",
          answer: "Authorized to work in Albania and remotely worldwide.",
        },
        {
          question: "Willing to relocate",
          answer: "Yes, open to relocating to Germany, Netherlands, or UK with visa sponsorship.",
        },
        {
          question: "Do you require visa sponsorship for EU/UK onsite roles?",
          answer: "Yes, visa sponsorship is required for EU/UK relocation.",
        },
        {
          question: "Do you require sponsorship for remote contractor roles?",
          answer: "No sponsorship required for remote contractor/EOR arrangements.",
        },
        {
          question: "Preferred working time zones",
          answer: "CET/CEST (UTC+1/+2), flexible overlap with UK and US East Coast.",
        },
      ],
    }),
  };

  // Measure AFTER (new implementation).
  const afterBatches: Array<{
    systemChars: number;
    userChars: number;
    prefixChars: number;
    titlesCount: number;
  }> = [];
  await screenCards({
    cards: inventory.cards,
    goals,
    client: {
      chatWithTools: (messages, _tools, options) => {
        const system = String(messages[0]?.content ?? "");
        const user = String(messages[1]?.content ?? "");
        const parsed = JSON.parse(user) as { titles: [number, string][] };
        afterBatches.push({
          systemChars: system.length,
          userChars: user.length,
          prefixChars: system.length + (options?.stableLead?.length ?? 0),
          titlesCount: parsed.titles.length,
        });
        return Promise.resolve({
          content: JSON.stringify({
            keep: parsed.titles.map(([index, title]) => ({
              index,
              verdict: title.includes("engineer") ? 1 : 0,
            })),
          }),
        });
      },
    },
  });

  // Compute BEFORE baseline (pre-fix: unique JSON blob card.text + full listingText
  // pre-attached to all 100 cards in 4 batches of 25).
  const preFixCardTextBytes = ashbyRows.reduce((sum, row) => {
    const oldCardText = JSON.stringify({
      id: row.id,
      title: row.title,
      location: row.location,
      locationSummary: row.location,
      metadata: {
        workplaceType: row.workplaceType,
        compensation: row.compensation,
        updatedAt: row.updated_at,
      },
      categories: {},
      workplaceType: row.workplaceType,
      employmentType: row.employmentType,
      compensation: row.compensation,
      salaryText: "$150K – $210K",
      companyEvidence: "<title>Jobs at Synthetic Scale</title>",
    });
    return sum + oldCardText.length;
  }, 0);
  const newCardTextBytes = inventory.cards.reduce(
    (sum, card) => sum + card.text.length,
    0,
  );
  const preFixTotalChars =
    afterBatches[0].prefixChars * 4 +
    preFixCardTextBytes +
    inventory.cards.reduce((sum, card) => sum + (card.listingText?.length ?? 0), 0);
  const afterTotalChars = afterBatches.reduce(
    (sum, batch) => sum + batch.systemChars + batch.userChars,
    0,
  );
  const preFixCacheShare =
    (afterBatches[0].prefixChars * 4) / preFixTotalChars;
  const afterCacheShare =
    afterBatches.reduce((sum, batch) => sum + batch.prefixChars, 0) /
    afterTotalChars;
  const totalScreenedTitles = afterBatches.reduce(
    (sum, batch) => sum + batch.titlesCount,
    0,
  );
  const payloadReductionPct =
    ((preFixTotalChars - afterTotalChars) / preFixTotalChars) * 100;
  const cardTextReductionPct =
    ((preFixCardTextBytes - newCardTextBytes) / preFixCardTextBytes) * 100;

  console.info(
    `[Track F1 Synthetic Batch-14 Benchmark] 100 ATS cards -> ${totalScreenedTitles} deduped titles (${afterBatches.length} call vs 4); ` +
      `Stage-1 chars: ${preFixTotalChars} -> ${afterTotalChars} (-${payloadReductionPct.toFixed(1)}%); ` +
      `prefix cache share: ${(preFixCacheShare * 100).toFixed(1)}% -> ${(afterCacheShare * 100).toFixed(1)}%; ` +
      `card.text bytes: ${preFixCardTextBytes} -> ${newCardTextBytes} (-${cardTextReductionPct.toFixed(1)}%)`,
  );

  // 100 cards across 25 distinct roles collapse cleanly into 25 titles (1 batch instead of 4!).
  expect(totalScreenedTitles).toBe(25);
  expect(afterBatches).toHaveLength(1);
  // >90% Stage-1 input reduction and >70% cacheable static prefix share!
  expect(payloadReductionPct).toBeGreaterThan(90);
  expect(preFixCacheShare).toBeLessThan(0.15);
  expect(afterCacheShare).toBeGreaterThan(0.7);
  expect(cardTextReductionPct).toBeGreaterThan(75);
});
