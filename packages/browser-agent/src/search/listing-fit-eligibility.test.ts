import { CandidateProfileSchema, JobDetailSchema } from "@nestor/contracts";
import { expect, test, vi } from "vitest";
import type { LLMClient } from "../agent/contracts";
import { createApplySystemPrompt } from "../apply/apply-prompts";
import {
  buildSharedEligibilityGuidance,
  LANGUAGE_REQUIREMENT_RULE,
  SHARED_WORK_ELIGIBILITY_RULES,
} from "../shared-eligibility";
import { createJobSearchPrompts } from "./job-search-prompts";
import { fitJobs, readListings } from "./listing-engine";

const profile = CandidateProfileSchema.parse({
  id: "synthetic",
  fullName: "Synthetic Applicant",
  headline: "Software engineer",
  yearsExperience: 8,
  currentLocation: "Pristina",
  currentCity: "Pristina",
  currentRegion: "Pristina",
  currentCountry: "Kosovo",
  skills: ["TypeScript"],
  workEligibility: {
    authorizedWorkCountries: ["Kosovo"],
    remoteEligible: true,
  },
  baseResume: {
    id: "synthetic",
    fileName: "synthetic.txt",
    uploadedAt: "2026-10-27T00:00:00Z",
  },
});
const job = JobDetailSchema.parse({
  id: 1,
  stage: "found",
  stageNote: null,
  stageChangedAt: "2026-10-27T00:00:00Z",
  title: "Software Engineer",
  company: "Synthetic Lab",
  location: "Remote, US only",
  workModes: ["remote"],
  url: "https://synthetic.test/job",
  applyUrl: null,
  description:
    "Build TypeScript products. Applicants must reside in the United States.",
  foundAt: "2026-10-27T00:00:00Z",
  seenAt: "2026-10-27T00:00:00Z",
  sourceLabel: "Synthetic",
  sourceCount: 1,
  postedAt: null,
  searchId: null,
  fitScore: null,
  fitSummary: null,
  salaryText: null,
  seniority: null,
  employmentType: null,
  salary: null,
  facts: {},
  fit: null,
  sightings: [],
  summary: null,
});

test("fit preserves strict requirements and employer alternatives without assuming willingness", async () => {
  const descriptions = [
    "A degree or comparable experience is required.",
    "Experience with the platform or willingness to learn it is required.",
    "Both a degree and current platform certification are mandatory.",
  ];
  const chatWithTools = vi.fn<LLMClient["chatWithTools"]>().mockResolvedValue({
    content: JSON.stringify({
      fits: descriptions.map((_, index) => ({
        id: index + 1,
        s: 50,
        why: "Model assessment",
        r: ["related", "Related duties"],
        p: ["unknown", "Unknown terms"],
        c: ["partial", "Some evidence"],
      })),
    }),
  });
  await fitJobs({
    client: { chatWithTools },
    profile,
    goals: { targetRoles: [], locations: [] },
    jobs: descriptions.map((description, i) => ({
      ...job,
      id: i + 1,
      description,
    })),
  });
  const [messages] = chatWithTools.mock.calls[0];
  expect(JSON.parse(messages[1].content)).toMatchObject({
    listings: descriptions.map((description) => ({ description })),
  });
  expect(messages[0].content).toContain(
    "Keep mandatory qualifications separate from alternatives.",
  );
  expect(messages[0].content).toContain(
    "When the employer accepts alternatives, one supported option suffices.",
  );
  expect(messages[0].content).toContain(
    "Never report a missing preference or an unused option as a required gap.",
  );
  expect(messages[0].content).toContain(
    "Weigh concrete transferable evidence when the employer explicitly accepts comparable education or experience, or willingness to learn or switch.",
  );
  expect(messages[0].content).toContain(
    "Never assume willingness or current proficiency. In why, attribute material alternatives to the employer and say when the person's willingness is unknown.",
  );
  expect(messages[0].content).toContain(
    "lacking a primary skill required from day one with no accepted alternative",
  );
});

test("fit gets thin card evidence even when an older record says it was fully read", async () => {
  const description = "Software Engineer. Full posting text not yet read.";
  const chatWithTools = vi.fn<LLMClient["chatWithTools"]>(() =>
    Promise.resolve({
      content: JSON.stringify({
        fits: [1, 2].map((id) => ({
          id,
          s: 32,
          why: "The card does not establish which duties match your experience.",
          w: "Duties unread",
          r: ["unknown", "Duties unread"],
          p: ["unknown", "Work terms unread"],
          c: ["unknown", "Requirements unread"],
        })),
      }),
    }),
  );
  const result = await fitJobs({
    client: { chatWithTools },
    profile,
    jobs: [
      { ...job, description, facts: { ...job.facts, fullListingRead: true } },
      {
        ...job,
        id: 2,
        description,
        facts: { ...job.facts, fullListingRead: false },
      },
    ],
    goals: { targetRoles: [], locations: [] },
  });
  const [messages] = chatWithTools.mock.calls[0];
  expect(messages[0]?.content).toContain(
    "A card, title-only result or stub without duties can't establish Good or Strong even if marked complete.",
  );
  const { listings } = JSON.parse(messages[1].content) as { listings: unknown };
  expect(listings).toMatchObject([
    { id: 1, description, fullListingRead: true },
    { id: 2, description, fullListingRead: false },
  ]);
  expect(result.map(({ id, score }) => [id, score])).toEqual([
    [1, 32],
    [2, 32],
  ]);
});

test.each(["compatible", "review", "blocked"] as const)(
  "the model's score and reason survive its %s eligibility verdict",
  async (status) => {
    const [fit] = await fitJobs({
      profile,
      jobs: [job],
      goals: { targetRoles: [], locations: [] },
      client: {
        chatWithTools: () =>
          Promise.resolve({
            content: JSON.stringify({
              fits: [
                {
                  id: 1,
                  s: 92,
                  why: "The model's own overall reason.",
                  w: "Model reason",
                  r: ["strong", "Requested work"],
                  p: ["mixed", "Model preference reason"],
                  c: ["strong", "Experience"],
                  h: ["conflict", "Model requirement reason"],
                  e: [status, "US only", "country_remote", "US"],
                },
              ],
            }),
          }),
      },
    });
    if (status === "blocked") {
      expect(fit.eligibility).toMatchObject({
        assessment: "blocked",
        explanation: "The model's own overall reason.",
      });
    }
    expect(fit).toMatchObject({
      score: 92,
      summary: "The model's own overall reason.",
      short: "Model reason",
      preferences: {
        assessment: "mixed",
        explanation: "Model preference reason",
      },
    });
  },
);

test("fit gets explicit residence and saved country-list rules, without changing work permission", async () => {
  const rule = {
    primary: "Kosovo",
    fallback: "Albania",
    whenNeitherOffered: "skip_application" as const,
  };
  const chatWithTools = vi.fn<LLMClient["chatWithTools"]>(() =>
    Promise.resolve({
      content: JSON.stringify({
        fits: [
          {
            id: 1,
            s: 95,
            why: "Your listed country choice is accepted",
            r: ["strong", "Requested work"],
            p: ["aligned", "Your saved rule matches"],
            c: ["strong", "Direct evidence"],
            e: [
              "compatible",
              "Albania, Serbia and Montenegro",
              "offered_list",
              "AL,RS,ME",
            ],
          },
        ],
      }),
    }),
  );
  await fitJobs({
    client: { chatWithTools },
    profile,
    jobs: [
      {
        ...job,
        location: "Remote",
        description: "Offered country choices: Albania, Serbia and Montenegro.",
      },
    ],
    eligibilityConflictBehavior: "always_apply",
    countryOptionFallbacks: [rule],
    goals: { targetRoles: [], locations: [] },
  });
  const [messages] = chatWithTools.mock.calls[0];
  const data = JSON.parse(messages[1].content) as {
    person: {
      currentCountry: string;
      currentCity: string;
      currentRegion: string;
      workEligibility: { authorizedWorkCountries: string[] };
    };
    countryOptionFallbacks: Array<typeof rule>;
  };
  expect(data.person).toMatchObject({
    currentCountry: "Kosovo",
    currentCity: "Pristina",
    currentRegion: "Pristina",
  });
  expect(data.person.workEligibility.authorizedWorkCountries).toEqual([
    "Kosovo",
  ]);
  expect(data).toMatchObject({
    candidateEligibility: {
      residence: { country: "Kosovo", city: "Pristina" },
      ...profile.workEligibility,
      eligibilityConflictBehavior: "always_apply",
    },
  });
  expect(data.countryOptionFallbacks).toEqual([rule]);
  expect(messages[0].content).toContain("Neither choice offered is a conflict");
  expect(messages[0].content).toContain(
    "fit label never grants work permission",
  );
});

test("fit gets where the person lives, may work and would move, and the remote setting in both states", async () => {
  const relocating = CandidateProfileSchema.parse({
    ...profile,
    workEligibility: {
      authorizedWorkCountries: ["Kosovo", "United States"],
      requiresVisaSponsorship: false,
      willingToRelocate: true,
      preferredRelocationRegions: ["Spain", "Portugal"],
      remoteEligible: true,
    },
  });
  const prompts: string[] = [];
  const people: unknown[] = [];
  const client: LLMClient = {
    chatWithTools: (messages) => {
      prompts.push(messages[0].content);
      people.push(
        (JSON.parse(messages[1].content) as { person: unknown }).person,
      );
      return Promise.resolve({
        content: JSON.stringify({
          fits: [
            {
              id: 1,
              s: 40,
              why: "The work matches, but the role needs US residence and you would not move there.",
              w: "Stack fits; US residence required",
              r: ["strong", "Requested work"],
              p: ["conflict", "US residence"],
              c: ["strong", "Direct evidence"],
              e: [
                "blocked",
                "must reside in the United States",
                "country_remote",
                "US",
              ],
            },
          ],
        }),
      });
    },
  };
  for (const remoteCountsAsAnyLocation of [true, false]) {
    const [fit] = await fitJobs({
      client,
      profile: relocating,
      jobs: [job],
      goals: {
        targetRoles: [],
        locations: ["Europe"],
        remoteCountsAsAnyLocation,
      },
    });
    // The model's own few words stay, even past the length it aims for.
    expect(fit).toMatchObject({
      score: 40,
      short: "Stack fits; US residence required",
    });
  }
  expect(people[0]).toMatchObject({
    currentCountry: "Kosovo",
    workEligibility: {
      authorizedWorkCountries: ["Kosovo", "United States"],
      willingToRelocate: true,
      preferredRelocationRegions: ["Spain", "Portugal"],
    },
  });
  expect(prompts[0]).toContain(
    "authorization never satisfies current residence",
  );
  expect(prompts[0]).toContain(
    "When preferredRelocationRegions is non-empty, relocation covers only those places",
  );
  expect(prompts[0]).toContain("Use title, listingUrl, sourceLabel");
  expect(prompts[0]).not.toContain("may still be Good or Strong");
  expect(prompts[0]).toContain("If goals.remoteCountsAsAnyLocation is false");
  expect(prompts[1]).toBe(prompts[0]);
});

test("fit gets saved eligibility facts and is told to weigh location evidence by source", async () => {
  const savedAnswers = [
    {
      question: "Are you legally authorized to work in the United States?*",
      savedAt: 1750000000000,
      answer: "Yes",
    },
    {
      question:
        "United States work authorization and citizenship status (both questions on one form, or either one)",
      answer:
        "I am legally authorized to work in the US (Yes). I am not a US citizen or permanent resident.",
    },
  ];
  const listings = [
    {
      title: "Software Engineer (US Remote)",
      location: "Worldwide",
      description: "Build APIs on a remote team.",
    },
    {
      title: "Software Engineer",
      location: "Anywhere in the World",
      description:
        "US or Canada residents required. Join monthly onsite sessions.",
    },
    {
      title: "Software Engineer",
      location: "US",
      description: "Remote team. Occasional travel.",
    },
    {
      title: "Software Engineer",
      location: "US",
      description: "We hire contractors worldwide, including across Europe.",
    },
    {
      title: "Software Engineer (EMEA)",
      location: "Remote",
      description: "Work from anywhere in EMEA with CET overlap.",
    },
    {
      title: "Software Engineer",
      location: "United States / Canada",
      description:
        "Location: Remote. Most employees live in the US. Pay ranges for the US and Canada follow.",
    },
  ];
  const chatWithTools = vi.fn<LLMClient["chatWithTools"]>().mockResolvedValue({
    content: JSON.stringify({
      fits: listings.map((_, i) => ({
        id: i + 1,
        s: 50,
        why: "Model assessment",
        r: ["related", "Related duties"],
        p: ["unknown", "Unknown terms"],
        c: ["partial", "Some evidence"],
      })),
    }),
  });
  await fitJobs({
    client: { chatWithTools },
    profile: {
      ...profile,
      workEligibility: {
        ...profile.workEligibility,
        requiresVisaSponsorship: false,
        willingToTravel: true,
        willingToRelocate: true,
        preferredRelocationRegions: ["Spain", "Portugal"],
      },
    },
    jobs: listings.map((listing, i) => ({ ...job, ...listing, id: i + 1 })),
    savedAnswers,
    goals: { targetRoles: [], locations: [] },
  });
  const [messages] = chatWithTools.mock.calls[0];
  expect(JSON.parse(messages[1].content)).toMatchObject({
    person: {
      currentCountry: "Kosovo",
      workEligibility: {
        requiresVisaSponsorship: false,
        willingToTravel: true,
        preferredRelocationRegions: ["Spain", "Portugal"],
      },
    },
    savedAnswers,
    listings: listings.map(({ location, ...listing }) => ({
      ...listing,
      savedLocationSummary: location,
      listingUrl: job.url,
      sourceLabel: job.sourceLabel,
    })),
  });
  expect(messages[0].content).toContain("'US Remote' means work from the US");
  expect(messages[0].content).toContain(
    "Where most employees live, regional pay tables and benefits can raise doubts but cannot establish a hiring boundary.",
  );
  expect(messages[0].content).toContain(
    "Do not use savedLocationSummary as an employer quote or a hiring boundary.",
  );
  expect(messages[0].content).toContain(
    "Check willingToTravel for trips separately from relocation and required recurring onsite attendance. Travel alone proves neither.",
  );
  expect(messages[0].content).toContain(
    "keep otherwise Good or Strong work competitive",
  );
  expect(messages[0].content).not.toContain("existing residence/right to work");
  expect(messages[0].content).toContain(
    "Work authorization, citizenship, permanent residence, visas, sponsorship and clearance answers inform e and h",
  );
  expect(messages[0].content).toContain(
    "Attribute material location evidence in why to the employer or board.",
  );
  expect(messages[0].content).toContain(
    "An explicit employer hiring or residence rule for this role takes precedence over a conflicting board label.",
  );
  expect(messages[0].content).toContain(
    "Treat unverified scope as review and note it in why/w.",
  );
  expect(messages[0].content).toContain(
    "A board label alone cannot confirm or exclude any country",
  );
  expect(messages[0].content).toContain("hiring list even without 'only'");
  expect(messages[0].content).toContain(
    "set e.status blocked even with authorization and no sponsorship needed.",
  );
  expect(messages[0].content).toContain(
    "Generic remote prose, global teams and travel do not broaden them.",
  );
  expect(messages[0].content).toContain(
    "Board-only visa or relocation tags cannot prove an exception.",
  );
  expect(messages[0].content).toContain(
    "Distinguish learnable skills and preferred or bonus qualifications from requirements.",
  );
  expect(messages[0].content).toContain(
    "A company site, its ATS, a founder/direct-employer platform or an employer header such as 'Hiring Remotely in <Country>' can establish scope.",
  );
  expect(messages[0].content).toContain(
    "A board-only country outside home and accepted destinations plus generic remote prose or travel remains review, below Good (Stretch or Low), never compatible.",
  );
  // A board-only outside-options country never outranks a reachable role.
  expect(messages[0].content).toContain(
    "Where a board alone places a generic remote job in a country outside home and every accepted relocation destination, explain the conflict and score Lower Stretch (40–48) until resolved, or Poor with a core stack or role gap too; never above a comparable reachable role.",
  );
  expect(messages[0].content).toContain(
    "generic remote that only a board places in a country outside home and accepted moves (40–48)",
  );
  expect(messages[0].content).not.toContain("score in Stretch until resolved");
  expect(messages[0].content).toContain("Keep genuinely broad openings competitive.");
  expect(messages[0].content).toContain(
    "A move cannot satisfy residence required now or grant work permission.",
  );
  expect(messages[0].content).toContain(
    "Explain neutral unknowns on otherwise reachable jobs and weigh their significance without an automatic score penalty.",
  );
  expect(messages[0].content).toContain(
    "For country-limited remote excluding home, also block if every reachable destination needs sponsorship or lacks authorization and the employer offers no solution.",
  );
  expect(messages[0].content).toContain(
    "For a chosen destination with genuinely unlisted remote authorization",
  );
  expect(messages[0].content).toContain(
    "onsite/hybrid relocation lacking existing authorization with sponsorship unstated, absent another blocker use review and score 40–48 (lower Stretch / Tradeoff)",
  );
  expect(messages[0].content).toContain(
    "Treat age on an active open listing as a modest tie-breaker (a few points, never a cap below Good)",
  );
  expect(messages[0].content).toContain(
    "This leniency does not apply to narrow country restrictions excluding home.",
  );
  expect(messages[0].content).toContain(
    "Evaluate named geographic regions and stated time-zone bands independently",
  );
  expect(messages[0].content).toContain(
    "Europe and EMEA include non-EU/EEA European countries unless narrowed.",
  );
  expect(messages[0].content).toContain(
    "Keep genuine worldwide or regional remote work covering home and eligible B2B/contractor work competitive",
  );
  expect(messages[0].content).toContain(
    "is below the required level, treat that unmet language requirement as a hard conflict (h.status conflict) and score 0–39 (Poor / Blocker), naming the language conflict in why and w.",
  );
  // An unlisted language is unknown, never a blocker: the same rule Apply gets.
  expect(messages[0].content).toContain(LANGUAGE_REQUIREMENT_RULE);
  expect(messages[0].content).toContain(
    "When a required working language is missing from spokenLanguages and the resume, keep that requirement unknown, name it in why, and weigh it as an open question, never as a blocker.",
  );
  expect(messages[0].content).not.toContain("non-profile language conflict");
  expect(messages[0].content).toContain(
    "mandatory language required above the person's recorded proficiency",
  );
  expect(messages[0].content).toContain("undisclosed pay carries no deduction");
  expect(messages[0].content).toContain(
    "Do not set p.status conflict or deduct score points just because pay is unpublished.",
  );
  expect(messages[0].content).toContain(
    "a prior application to a different role without an exhausted cap or cooldown",
  );
  expect(messages[0].content).toContain(
    "An explicit employer country list (even under a region header such as 'Remote EMEA') is an offered_list, never broader_remote",
  );
  expect(messages[0].content).toContain("85–100 Strong:");
  expect(messages[0].content).toContain(
    "65–84 Good (65–74 solid Good, 75–84 high Good):",
  );
  expect(messages[0].content).toContain("50–64 Upper Stretch:");
  expect(messages[0].content).toContain(
    "40–49 Lower Stretch / Major Tradeoff:",
  );
  expect(messages[0].content).toContain("0–39 Poor / Explicit Blocker:");
  expect(messages[0].content).not.toContain(
    "Do not assume an old or undated role is closed.",
  );
});

test("fit scoring and Apply share the exact same unified eligibility decision rules and surface hard mismatches in why/w", async () => {
  const chatWithTools = vi.fn<LLMClient["chatWithTools"]>(() =>
    Promise.resolve({
      content: JSON.stringify({
        fits: [
          {
            id: 1,
            s: 28,
            why: "Matches TypeScript stack, but requires EU residence and work permit you do not hold.",
            w: "Stack fits; EU permit required",
            r: ["strong", "TypeScript duties match"],
            p: ["conflict", "EU-only remote"],
            c: ["strong", "Direct evidence"],
            h: ["conflict", "Requires EU work permit"],
            e: ["blocked", "Must reside in EU", "country_remote", "EU"],
          },
        ],
      }),
    }),
  );
  await fitJobs({
    client: { chatWithTools },
    profile,
    jobs: [job],
    goals: { targetRoles: [], locations: [] },
  });
  const fitSystemPrompt = chatWithTools.mock.calls[0]?.[0]?.[0]?.content ?? "";
  const applySystemPrompt = createApplySystemPrompt({
    hands: {} as never,
    authority: {
      mode: "autonomous_submit",
      submitAuthorized: true,
      preApprovedAttestationKinds: [],
      salaryDisclosure: "answer_from_profile",
      allowedOrigins: [],
    },
    sources: {} as never,
    application: {
      jobId: "job-1",
      applicationId: "app-1",
      startingUrl: "https://jobs.example.test/apply/1",
    },
    siteLabel: "Example ATS",
  });
  for (const sharedRule of SHARED_WORK_ELIGIBILITY_RULES) {
    expect(fitSystemPrompt).toContain(sharedRule);
    expect(applySystemPrompt).toContain(sharedRule);
  }
  const boardConfirmationRule =
    "A board label alone cannot confirm or exclude any country.";
  expect(fitSystemPrompt).toContain(boardConfirmationRule);
  expect(applySystemPrompt).toContain(boardConfirmationRule);
  expect(fitSystemPrompt).toContain(
    "State hard country, residence or permit conflicts in both why and w.",
  );
  expect(fitSystemPrompt).toContain("recordedOutcomes");
  expect(fitSystemPrompt).toContain("recordedUrls");
});

test("fit batches emit byte-identical stable prompt prefixes regardless of caller property insertion order", async () => {
  const requests: Parameters<LLMClient["chatWithTools"]>[] = [];
  const client: LLMClient = {
    chatWithTools: (...args) => {
      requests.push(args);
      return Promise.resolve({
        content: JSON.stringify({
          fits: [
            {
              id: 1,
              s: 88,
              why: "Matching work",
              w: "Matching work",
              r: ["strong", "Direct work"],
              p: ["aligned", "Remote"],
              c: ["strong", "Evidence"],
              e: ["compatible", "Worldwide remote", "broader_remote", ""],
            },
          ],
        }),
      });
    },
  };
  await fitJobs({
    client,
    profile: {
      ...profile,
      baseResume: { ...profile.baseResume, textContent: "Synthetic CV" },
    },
    goals: {
      targetRoles: ["Software Engineer"],
      locations: ["Europe"],
      remoteCountsAsAnyLocation: true,
    },
    savedAnswers: [{ question: "US work auth?", answer: "Yes" }],
    jobs: [job],
    assessmentDate: "2026-12-02",
  });
  await fitJobs({
    client,
    profile: {
      ...profile,
      baseResume: { ...profile.baseResume, textContent: "Synthetic CV" },
    },
    goals: {
      remoteCountsAsAnyLocation: true,
      locations: ["Europe"],
      targetRoles: ["Software Engineer"],
    },
    savedAnswers: [{ answer: "Yes", question: "US work auth?" }],
    jobs: [job],
    assessmentDate: "2026-12-02",
  });

  expect(requests[0]?.[0]?.[0]?.content).toBe(requests[1]?.[0]?.[0]?.content);
  expect(requests[0]?.[2]?.stableLead).toBe(requests[1]?.[2]?.stableLead);
  expect(requests[0]?.[2]?.stableLeadEnd).toBe(requests[1]?.[2]?.stableLeadEnd);
  expect(requests[0]?.[0]?.[1]?.content).toBe(requests[1]?.[0]?.[1]?.content);
});

test("different fit batches retain the exact context prefix and response schema", async () => {
  const requests: Parameters<LLMClient["chatWithTools"]>[] = [];
  const cloud = {
    company: "Open Compute",
    title: "Cloud Engineer",
    url: "https://cloud.example.test/jobs/engineer",
    applyUrl: "https://ats.example.test/open-compute-cloud/engineer",
  };
  const fintech = {
    company: "Open compute",
    title: "Payments Engineer",
    url: "https://payments.example.test/jobs/engineer",
    applyUrl: "https://ats.example.test/open-compute-payments/engineer",
  };
  const companyApplicationHistory = {
    priorPostingReads: [
      {
        ...cloud,
        category: "place" as const,
        updatedAt: "2026-11-29T00:00:00.000Z",
        reason: "The application lists three eligible countries.",
      },
    ],
    priorSends: [
      { ...cloud, submittedAt: "2026-11-29T00:00:00.000Z" },
      { ...fintech, submittedAt: "2026-11-20T00:00:00.000Z" },
    ],
    priorStops: [
      {
        ...fintech,
        updatedAt: "2026-11-30T00:00:00.000Z",
        reason: "This employer allows two applications per month.",
      },
    ],
  };
  const client: LLMClient = {
    chatWithTools: (...args) => {
      requests.push(args);
      const { listings } = JSON.parse(args[0][1].content) as {
        listings: { id: number }[];
      };
      return Promise.resolve({
        content: JSON.stringify({
          fits: listings.map(({ id }) => ({
            id,
            s: 90,
            why: "Matching work",
            r: ["strong", "Direct work"],
            p: ["aligned", "Remote"],
            c: ["strong", "Evidence"],
            e: ["compatible", "Worldwide remote", "broader_remote", ""],
          })),
        }),
      });
    },
  };
  for (const ids of [[1], [20, 21]]) {
    await fitJobs({
      client,
      profile,
      goals: { targetRoles: ["Software Engineer"], locations: ["Europe"] },
      countryOptionFallbacks: [
        {
          primary: "Kosovo",
          fallback: "Albania",
          whenNeitherOffered: "skip_application",
        },
      ],
      request: "Hands-on product work",
      jobs: ids.map((id) => ({
        ...job,
        id,
        description: `Complete listing ${id}. Worldwide remote.`,
        ...(id === 20
          ? {
              ...cloud,
              companyApplicationHistory,
              facts: {
                ...job.facts,
                listingLocation: "United States",
                listingCardText: "Remote hire · USA Only",
              },
            }
          : {}),
      })),
    });
  }
  expect(requests[0][0][0]).toEqual(requests[1][0][0]);
  expect(requests[0][0][0].content).toContain(
    "When a company-wide cap is exhausted or a cooldown still applies, score 0–39 (Poor / Blocker) and name the cap or cooldown in both why and w.",
  );
  expect(requests[0][0][0].content).not.toContain(
    companyApplicationHistory.priorStops[0].reason,
  );
  expect(requests[1][0][0].content).toContain(
    "organization in a shared ATS URL",
  );
  expect(requests[1][0][0].content).toContain("A card restriction");
  expect(requests[1][0][0].content).toContain("priorPostingReads");
  expect(requests[1][0][0].content).not.toContain(
    companyApplicationHistory.priorPostingReads[0].reason,
  );
  expect(JSON.parse(requests[1][0][1].content)).toMatchObject({
    listings: [
      {
        id: 20,
        applyUrl: cloud.applyUrl,
        listingLocation: "United States",
        listingCardText: "Remote hire · USA Only",
        companyApplicationHistory,
      },
      { id: 21 },
    ],
  });
  expect(requests[0][2]?.stableLead).toBe(requests[1][2]?.stableLead);
  expect(requests[0][2]?.stableLeadEnd).toBe(requests[1][2]?.stableLeadEnd);
  expect(requests[0][2]?.jsonSchema).toEqual(requests[1][2]?.jsonSchema);
  const prefixes = requests.map(
    ([messages]) => messages[1].content.split(',"listings":')[0],
  );
  expect(prefixes[0]).toBe(prefixes[1]);
  expect(Object.keys(JSON.parse(requests[0][0][1].content) as object)).toEqual([
    "person",
    "candidateEligibility",
    "goals",
    "countryOptionFallbacks",
    "request",
    "assessmentDate",
    "listings",
  ]);
  expect(requests[0][0][1].content).not.toBe(requests[1][0][1].content);
  const listings = requests.flatMap(([[, message]]) => {
    const payload = JSON.parse(message.content) as {
      listings: { id: number; companyApplicationHistory?: unknown }[];
    };
    return payload.listings;
  });
  expect(listings.map(({ id }) => id)).toEqual([1, 20, 21]);
  expect(listings[0]).not.toHaveProperty("companyApplicationHistory");
  expect(listings[1].companyApplicationHistory).toEqual(
    companyApplicationHistory,
  );
  expect(listings[2]).not.toHaveProperty("companyApplicationHistory");
});

test("a stable schema still rejects a verdict for a job outside the batch", async () => {
  let calls = 0;
  const fits = await fitJobs({
    profile,
    jobs: [job],
    goals: { targetRoles: [], locations: [] },
    client: {
      chatWithTools: () =>
        Promise.resolve({
          content: JSON.stringify({
            fits: [
              {
                id: ++calls === 1 ? 999 : job.id,
                s: 90,
                why: "Matching work",
                r: ["strong", "Work"],
                p: ["aligned", "Remote"],
                c: ["strong", "Evidence"],
                e: ["compatible", "Worldwide", "broader_remote", ""],
              },
            ],
          }),
        }),
    },
  });
  expect(calls).toBe(2);
  expect(fits.map(({ id }) => id)).toEqual([job.id]);
});

test("fit batches send the person's facts as the request's stable lead", async () => {
  const chatWithTools = vi.fn<LLMClient["chatWithTools"]>(() =>
    Promise.resolve({ content: JSON.stringify({ fits: [] }) }),
  );
  await fitJobs({
    client: { chatWithTools },
    profile: {
      ...profile,
      baseResume: { ...profile.baseResume, textContent: "Synthetic CV" },
    },
    jobs: [job],
    goals: { targetRoles: [], locations: [] },
    assessmentDate: "2026-11-27",
  }).catch(() => undefined); // Only the request matters here.
  const [messages, , options] = chatWithTools.mock.calls[0];
  expect(options).toMatchObject({ oneShot: true });
  const resumeLead = options?.stableLead;
  const lead = (resumeLead ?? "") + (options?.stableLeadEnd ?? "");
  // The lead opens the very text every route reads, and ends before the batch.
  expect(messages[1].content.startsWith(lead)).toBe(true);
  expect(resumeLead).toBe('{"person":{"resume":"Synthetic CV"');
  expect(lead).toContain('"goals":');
  expect(messages[1].content.slice(lead.length)).toMatch(
    /^,"assessmentDate":"2026-11-27","listings":/u,
  );
});

test("simultaneous fit calls wait for the first response before sending the next", async () => {
  const verdict = (id: number) => ({
    content: JSON.stringify({
      fits: [
        {
          id,
          s: 90,
          why: "Matching work",
          r: ["strong", "Work"],
          p: ["aligned", "Remote"],
          c: ["strong", "Evidence"],
          e: ["compatible", "Worldwide", "broader_remote", ""],
        },
      ],
    }),
  });
  let finishFirst: (reply: ReturnType<typeof verdict>) => void = () => {};
  const first = new Promise<ReturnType<typeof verdict>>((resolve) => {
    finishFirst = resolve;
  });
  const chatWithTools = vi
    .fn<LLMClient["chatWithTools"]>()
    .mockReturnValueOnce(first)
    .mockResolvedValueOnce(verdict(2));
  const input = {
    profile,
    client: { chatWithTools },
    signal: new AbortController().signal,
    onStreamEvent: vi.fn(),
    goals: { targetRoles: [], locations: [] },
  };
  const firstFit = fitJobs({ ...input, jobs: [job] });
  const secondFit = fitJobs({ ...input, jobs: [{ ...job, id: 2 }] });
  expect(chatWithTools).toHaveBeenCalledTimes(1);
  const stream = chatWithTools.mock.calls[0][2]?.onStreamEvent;
  expect(stream).toBeTypeOf("function");
  stream?.({ type: "text_delta", text: "{" });
  await Promise.resolve();
  expect(chatWithTools).toHaveBeenCalledTimes(1);
  finishFirst(verdict(1));
  await expect(firstFit).resolves.toMatchObject([{ id: 1 }]);
  await expect(secondFit).resolves.toMatchObject([{ id: 2 }]);
});

test.each(["advertised window", "provider rejection"])(
  "fit sends each complete listing once after a batch exceeds the %s",
  async (limit) => {
    const descriptions = [
      "TypeScript duties ".repeat(200),
      "SQL requirements ".repeat(200),
    ];
    const jobs = descriptions.map((description, index) => ({
      ...job,
      id: index + 1,
      description,
    }));
    const attempts: number[][] = [];
    const fits = await fitJobs({
      profile,
      jobs,
      // Leave room for the prompt and either listing, but not both together.
      contextWindowTokens: limit === "advertised window" ? 11_000 : 64_000,
      goals: { targetRoles: [], locations: [] },
      client: {
        chatWithTools: (messages) => {
          const { listings } = JSON.parse(messages[1].content) as {
            listings: { id: number; description: string }[];
          };
          attempts.push(listings.map(({ id }) => id));
          if (listings.length > 1)
            return Promise.reject(new Error("maximum context length exceeded"));
          expect(listings[0].description).toBe(
            descriptions[listings[0].id - 1],
          );
          return Promise.resolve({
            content: JSON.stringify({
              fits: listings.map(({ id }) => ({
                id,
                s: 80,
                why: "Matching work",
                r: ["strong", "Work"],
                p: ["aligned", "Remote"],
                c: ["strong", "Evidence"],
                e: ["compatible", "Worldwide", "broader_remote", ""],
              })),
            }),
          });
        },
      },
    });
    expect(attempts).toEqual(
      limit === "advertised window" ? [[1], [2]] : [[1, 2], [1], [2]],
    );
    expect(fits.map(({ id }) => id)).toEqual([1, 2]);
  },
);

test("pre-writer listing reader embeds shared-eligibility.ts verbatim", () => {
  const shared = buildSharedEligibilityGuidance();
  const prompts = createJobSearchPrompts({
    requestedListing: {
      url: "https://jobs.example.test/role-1",
      title: "Senior Engineer",
      text: "Remote role",
    },
    startingUrls: ["https://jobs.example.test/role-1"],
    userProfile: profile,
    searchPreferences: {
      targetRoles: ["Software Engineer"],
      locations: ["Remote"],
    },
    promptContext: { siteLabel: "Example" },
    maxSteps: 10,
    targetJobCount: 1,
  } as Parameters<typeof createJobSearchPrompts>[0]);
  expect(prompts.system).toContain(shared);
  for (const rule of SHARED_WORK_ELIGIBILITY_RULES) {
    expect(prompts.system).toContain(rule);
  }
});

test("inventoryOnly and standard search prompts both embed shared-eligibility.ts verbatim", () => {
  const shared = buildSharedEligibilityGuidance();
  const base = {
    startingUrls: ["https://jobs.example.test/roles"],
    userProfile: profile,
    searchPreferences: {
      targetRoles: ["Software Engineer"],
      locations: ["Remote"],
    },
    promptContext: {
      siteLabel: "Example",
      searchRequest: {
        intent: "",
        depth: "quick" as const,
        postedWithin: "week" as const,
      },
    },
    maxSteps: 10,
    targetJobCount: 25,
  };
  const inventoryPrompts = createJobSearchPrompts({
    ...base,
    inventoryOnly: true,
  } as Parameters<typeof createJobSearchPrompts>[0]);
  expect(inventoryPrompts.system).toContain(shared);
  expect(inventoryPrompts.system).toContain("Quick");
  expect(inventoryPrompts.system).toContain(
    "organic (non-pinned/non-featured)",
  );

  const standardPrompts = createJobSearchPrompts(
    base as Parameters<typeof createJobSearchPrompts>[0],
  );
  expect(standardPrompts.system).toContain(shared);
});

test("fit guidance addresses explicit time-zone limits, distinct core disciplines, and transferable hands-on Staff IC scope", async () => {
  const chatWithTools = vi.fn<LLMClient["chatWithTools"]>().mockResolvedValue({
    content: JSON.stringify({
      fits: [
        {
          id: 1,
          s: 78,
          why: "Model assessment",
          w: "Good match",
          r: ["strong", "Matched duties"],
          p: ["aligned", "Remote US"],
          c: ["strong", "Direct evidence"],
          e: ["compatible", "Remote - US", "country_remote", "US"],
        },
      ],
    }),
  });
  await fitJobs({
    client: { chatWithTools },
    profile,
    goals: { targetRoles: ["Senior Frontend Engineer"], locations: ["Remote"] },
    jobs: [job],
  });
  const systemPrompt = chatWithTools.mock.calls[0]?.[0]?.[0]?.content ?? "";
  expect(systemPrompt).toContain(
    "When person.timeZone is omitted, use home's time zone.",
  );
  expect(systemPrompt).toContain("in e.quote:");
  expect(systemPrompt).toContain("A country header and a required time zone both apply.");
  expect(systemPrompt).toContain("quote the qualifier including any parenthetical wording");
  expect(systemPrompt).not.toContain("Quote employerPosting.jobLocations or an employer ATS header directly when present.");
  expect(systemPrompt).toContain(
    "Collaborating with another craft or implementing its outputs does not prove proficiency in it",
  );
  expect(systemPrompt).toContain(
    "Treat goals.seniorityLevels as target preferences, not an exclusion of an adjacent hands-on IC level",
  );
  expect(systemPrompt).toContain(
    "Do not dismiss an employer ATS header as a board label or let broader body boilerplate copied across sibling requisitions override a narrower requisition title or ATS location.",
  );
  expect(systemPrompt).toContain(
    "only when a date is this posting's publication",
  );
});

test("readListings and fitJobs attribute direct employer ATS headers separately from unknown/board cards across geographies, sibling requisitions, and rescore", async () => {
  const sharedSiblingBody =
    "This role is fully remote based in Americas or European timezones, building scalable backend services and APIs.";
  const sharedCanadaUsBody =
    "This is a remote opportunity and we are looking for candidates from the U.S. or Canada. Build observability pipelines.";
  const workableTzBody =
    "Build serverless developer platforms. Requirements: Go, distributed systems, European time zone.";
  const boardBody = "Remote engineering role building modern web products.";

  const read = await readListings({
    cards: [
      {
        url: "https://jobs.ashbyhq.com/exampleco/eu-req-1",
        title: "Backend Engineer",
        text: JSON.stringify({
          id: "eu-req-1",
          title: "Backend Engineer",
          location: "Europe",
          workplaceType: "Remote",
        }),
        listingText: `Backend Engineer\n\nEurope\n\n${sharedSiblingBody}`,
        cardFingerprint: "ashby-eu",
        sourceId: "exampleco",
        sourceLabel: "ExampleCo",
        sourceJobId: "eu-req-1",
        providerFacts: {
          company: "ExampleCo",
          location: "Europe",
          workModes: ["remote"],
          employmentType: "FullTime",
          salaryText: null,
          applyUrl: "https://jobs.ashbyhq.com/exampleco/eu-req-1/application",
          postedAt: "2026-09-18T15:02:39.701+00:00",
        },
      },
      {
        url: "https://job-boards.greenhouse.io/exampleobs/jobs/1002",
        title: "Senior Backend Engineer - Analytics | Canada | Remote",
        text: JSON.stringify({
          id: 1002,
          title: "Senior Backend Engineer - Analytics | Canada | Remote",
          location: { name: "Canada (Remote)" },
        }),
        listingText: `Senior Backend Engineer - Analytics | Canada | Remote\n\nCanada (Remote)\n\n${sharedCanadaUsBody}`,
        cardFingerprint: "gh-ca",
        sourceId: "exampleobs",
        sourceLabel: "ExampleObs",
        sourceJobId: "1002",
        providerFacts: {
          company: "ExampleObs",
          location: "Canada (Remote)",
          workModes: ["remote"],
          employmentType: null,
          salaryText: null,
          applyUrl: null,
          postedAt: null,
        },
      },
      {
        url: "https://apply.workable.com/examplecloud/j/AB12CD34",
        title: "Senior Software Engineer - Serverless",
        locationHint: "United States; France; Germany; Spain; Netherlands",
        text: "Senior Software Engineer - Serverless\nUnited States; France; Germany; Spain; Netherlands\nRemote",
        listingText: `Senior Software Engineer - Serverless\n\n${workableTzBody}`,
        cardFingerprint: "wk-tz",
        sourceId: "examplecloud",
        sourceLabel: "ExampleCloud",
        sourceJobId: "AB12CD34",
        providerFacts: {
          company: "ExampleCloud",
          location: "United States; France; Germany; Spain; Netherlands",
          workModes: ["remote"],
          employmentType: "Full-time",
          salaryText: null,
          applyUrl: null,
          postedAt: "2026-10-21T00:00:00.000Z",
        },
      },
      {
        url: "https://board.example.test/jobs/42",
        title: "Senior Software Engineer",
        locationHint: "Germany",
        text: "Senior Software Engineer\nGermany\nRemote",
        listingText: boardBody,
        cardFingerprint: "board-42",
        sourceId: "remoteboard",
        sourceLabel: "RemoteBoard",
        providerFacts: {
          company: "UnknownSiteCo",
          location: "Germany",
          workModes: ["remote"],
          employmentType: "Full-time",
          salaryText: null,
          applyUrl: null,
          postedAt: null,
        },
      },
    ],
    readPage: () => Promise.reject(new Error("should not fetch cached text")),
    client: {
      chatWithTools: () =>
        Promise.reject(new Error("should not call model on providerFacts")),
    },
  });

  expect(read.jobs).toHaveLength(4);
  const [ashbyEu, greenhouseCa, workableTz, boardUnknown] = read.jobs;

  // Direct employer ATS jobs carry explicit atsProvider + employerPosting.jobLocations
  // and never mislabel their ATS header as a third-party "Listing card location".
  expect(ashbyEu?.facts?.atsProvider).toBe("ashby");
  expect(ashbyEu?.facts?.employerPosting).toMatchObject({
    pageUrl: "https://jobs.ashbyhq.com/exampleco/eu-req-1",
    jobLocations: ["Europe"],
    company: "ExampleCo",
  });
  expect(ashbyEu?.facts?.listingCardText).toContain(
    "Employer ATS location (ashby): Europe",
  );
  expect(ashbyEu?.facts?.listingCardText).not.toContain(
    "Listing card location: Europe",
  );

  expect(greenhouseCa?.facts?.atsProvider).toBe("greenhouse");
  expect(greenhouseCa?.facts?.employerPosting).toMatchObject({
    pageUrl: "https://job-boards.greenhouse.io/exampleobs/jobs/1002",
    jobLocations: ["Canada (Remote)"],
    company: "ExampleObs",
  });
  expect(greenhouseCa?.facts?.listingCardText).toContain(
    "Employer ATS location (greenhouse): Canada (Remote)",
  );

  expect(workableTz?.facts?.atsProvider).toBe("workable");
  expect(workableTz?.facts?.employerPosting?.jobLocations).toEqual([
    "United States; France; Germany; Spain; Netherlands",
  ]);
  expect(workableTz?.facts?.listingCardText).toContain(
    "Employer ATS location (workable): United States; France; Germany; Spain; Netherlands",
  );

  // Unknown / third-party board provenance stays honestly unattributed as non-ATS.
  expect(boardUnknown?.facts?.atsProvider).toBeUndefined();
  expect(boardUnknown?.facts?.employerPosting).toBeUndefined();
  expect(boardUnknown?.facts?.listingCardText).toContain(
    "Listing card location: Germany",
  );
  expect(boardUnknown?.facts?.listingCardText).not.toContain(
    "Employer ATS location",
  );

  // Also simulate a legacy saved ATS row being rescored (facts.atsProvider = null,
  // facts.employerPosting = undefined) alongside fresh reads across multiple home profiles.
  const legacyRescoreRow = JobDetailSchema.parse({
    ...job,
    id: 5,
    title: "Backend Engineer",
    company: "ExampleCo",
    location: "Europe",
    url: "https://jobs.ashbyhq.com/exampleco/eu-legacy-rescore",
    sourceLabel: "ExampleCo",
    description: sharedSiblingBody,
    facts: {
      fullListingRead: true,
      listingLocation: "Europe",
      listingCardText: "Listing card location: Europe",
      atsProvider: null,
    },
  });

  const detailJobs = [
    ...read.jobs.map((found, index) =>
      JobDetailSchema.parse({
        ...found,
        id: index + 1,
        stage: "found",
        stageNote: null,
        stageChangedAt: "2026-12-13T00:00:00.000Z",
        foundAt: "2026-12-13T00:00:00.000Z",
        seenAt: "2026-12-13T00:00:00.000Z",
        fitScore: null,
        fitSummary: null,
        searchId: null,
        sourceCount: 1,
        salary: null,
        facts: found.facts ?? {},
        fit: null,
        sightings: [],
      }),
    ),
    legacyRescoreRow,
  ];

  // Verify matched payloads across different candidate home locations (US CST, Kosovo CET, Canada EST).
  const candidateHomes = [
    {
      currentLocation: "Chicago, Illinois, United States",
      currentCity: "Chicago",
      currentRegion: "Illinois",
      currentCountry: "United States",
      authorizedWorkCountries: ["United States"],
    },
    {
      currentLocation: "Pristina, Kosovo",
      currentCity: "Pristina",
      currentRegion: "Pristina",
      currentCountry: "Kosovo",
      authorizedWorkCountries: ["Kosovo"],
    },
    {
      currentLocation: "Toronto, Ontario, Canada",
      currentCity: "Toronto",
      currentRegion: "Ontario",
      currentCountry: "Canada",
      authorizedWorkCountries: ["Canada"],
    },
  ];

  for (const home of candidateHomes) {
    const captured: Array<{ system: string; payload: Record<string, unknown> }> =
      [];
    await fitJobs({
      profile: CandidateProfileSchema.parse({
        ...profile,
        currentLocation: home.currentLocation,
        currentCity: home.currentCity,
        currentRegion: home.currentRegion,
        currentCountry: home.currentCountry,
        workEligibility: {
          authorizedWorkCountries: home.authorizedWorkCountries,
          requiresVisaSponsorship: false,
          willingToRelocate: false,
          remoteEligible: true,
        },
      }),
      goals: { targetRoles: ["Backend Engineer"], locations: ["Remote"] },
      jobs: detailJobs,
      assessmentDate: "2026-12-13",
      client: {
        chatWithTools: (messages) => {
          const payload = JSON.parse(messages[1].content) as Record<
            string,
            unknown
          >;
          captured.push({ system: messages[0].content, payload });
          return Promise.resolve({
            content: JSON.stringify({
              fits: detailJobs.map(({ id }) => ({
                id,
                s: 50,
                why: "Model decision",
                w: "Model note",
                r: ["related", "Related duties"],
                p: ["mixed", "Location check"],
                c: ["partial", "Evidence"],
                h: ["unknown", "Checked"],
                e: ["review", "Europe", "offered_list", ""],
              })),
            }),
          });
        },
      },
    });
    expect(captured).toHaveLength(1);
    const listings = captured[0].payload.listings as Array<
      Record<string, unknown>
    >;
    expect(listings[0]).toMatchObject({
      atsProvider: "ashby",
      employerPosting: { jobLocations: ["Europe"] },
    });
    expect(listings[1]).toMatchObject({
      atsProvider: "greenhouse",
      employerPosting: { jobLocations: ["Canada (Remote)"] },
    });
    expect(listings[2]).toMatchObject({
      atsProvider: "workable",
      employerPosting: {
        jobLocations: ["United States; France; Germany; Spain; Netherlands"],
      },
    });
    expect(listings[3]).not.toHaveProperty("atsProvider");
    expect(listings[3]).not.toHaveProperty("employerPosting");
    // Legacy saved ATS row being rescored still recovers atsProvider from listingUrl.
    expect(listings[4]).toMatchObject({ atsProvider: "ashby" });
  }
});

test("Fit sees the candidate's seasonal offsets for the recorded assessment date", async () => {
  const chatWithTools = vi.fn<LLMClient["chatWithTools"]>().mockResolvedValue({
    content: JSON.stringify({
      fits: [
        {
          id: 1,
          s: 52,
          why: "Confirm which time zones are accepted.",
          w: "Remote, scope unclear",
          r: ["strong", "Matched duties"],
          p: ["mixed", "Conflicting location text"],
          c: ["strong", "Direct evidence"],
          e: ["review", "GMT-8 to GMT-6", "country_remote", "US"],
        },
      ],
    }),
  });
  await fitJobs({
    client: { chatWithTools },
    profile: {
      ...profile,
      currentLocation: "Austin, TX",
      currentCity: "Austin",
      currentRegion: "Texas",
      currentCountry: "United States",
      timeZone: "America/Chicago",
    },
    assessmentDate: "2025-11-20",
    goals: { targetRoles: [], locations: [] },
    jobs: [{ ...job, description: "US remote, GMT-8 to GMT-6." }],
  });
  const [messages] = chatWithTools.mock.calls[0];
  expect(JSON.parse(messages[1].content)).toMatchObject({
    person: { timeZone: "America/Chicago" },
    candidateOffsetsAtUtcNoon: {
      "2025-01-15": "GMT-06:00",
      "2025-07-15": "GMT-05:00",
      "2025-11-20": "GMT-06:00",
    },
  });
});
