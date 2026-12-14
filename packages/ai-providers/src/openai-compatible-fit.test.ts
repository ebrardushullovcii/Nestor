import { buildSharedEligibilityGuidance } from "@nestor/core";
import { describe, expect, test, vi } from "vitest";
import * as contracts from "@nestor/contracts";
import {
  createJobFinderAiClientFromEnvironment,
  createOpenAiCompatibleJobFinderAiClient,
} from "./openai-compatible";
import { normalizeExtractedJobs } from "./openai-compatible-jobs";

import {
  JOB_FIT_JUDGING_BATCH_SIZE,
  buildFitEvidenceInstructions,
  buildFitVerdictContext,
  buildFitScoringInstructions,
  buildJobFitAssessmentPayload,
  buildJobFitJudgingPayload,
  buildJobFitJudgingRequest,
  buildJobFitJudgingPrompt,
  buildJobFitJudgingResponseSchema,
  computeListingAgeFacts,
  normalizeJobFitJudgments,
} from "./openai-compatible-fit";

import {
  createProfile,
  createPreferences,
  createJobPosting,
  mockCapturingJsonFetch,
} from "./test-fixtures";

test.each([
  [
    "https://opencode.ai/zen/go/v1",
    "muse-spark-1.3-contributor",
    "responses",
    0,
  ],
  ["https://opencode.ai/zen/go/v1", "other-model", "responses", undefined],
  [
    "https://example.com/v1",
    "muse-spark-1.3-contributor",
    "responses",
    undefined,
  ],
  [
    "https://opencode.ai/zen/go/v1",
    "muse-spark-1.3-contributor",
    "chat_completions",
    undefined,
  ],
] as const)(
  "fit sampling on %s / %s / %s",
  async (baseUrl, model, apiMode, temperature) => {
    const verdict = {
      score: 58,
      recommendation: "review_before_applying",
      reasons: ["Check a requirement"],
      gaps: [],
    };
    const jobs = Array.from(
      { length: JOB_FIT_JUDGING_BATCH_SIZE },
      (_, index) => ({
        jobId: `workspace-${index}`,
        posting: createJobPosting(),
      }),
    );
    const result = {
      ...verdict,
      judgments: jobs
        .map((_, index) => ({ ...verdict, jobId: String(index) }))
        .reverse(),
    };
    const mock = mockCapturingJsonFetch({
      output_text: JSON.stringify(result),
      choices: [{ message: { content: JSON.stringify(result) } }],
    });
    try {
      const client = createOpenAiCompatibleJobFinderAiClient({
        apiKey: "synthetic-key",
        baseUrl,
        model,
        apiMode,
        reasoningEffort: "medium",
        streaming: false,
      });
      const input = {
        assessmentDate: "2026-10-23",
        profile: createProfile(),
        searchPreferences: createPreferences(),
      };
      const batch = await client.judgeJobFits!({ ...input, jobs });
      const batchBody = JSON.parse(mock.getCapturedBody()) as Record<
        string,
        unknown
      >;
      if (temperature === 0) {
        expect(batchBody.text).toMatchObject({
          format: {
            type: "json_schema",
            strict: true,
            ...buildJobFitJudgingResponseSchema(),
          },
        });
      } else {
        expect(JSON.stringify(batchBody)).not.toContain('"json_schema"');
      }
      const full = await client.assessJobFit({
        ...input,
        job: createJobPosting(),
      });
      const fullBody = JSON.parse(mock.getCapturedBody()) as Record<
        string,
        unknown
      >;
      for (const body of [batchBody, fullBody]) {
        expect(body.temperature).toBe(temperature);
        expect(body).not.toHaveProperty("seed");
        const messages = (body.input ?? body.messages) as Array<{
          content: string;
        }>;
        expect(messages[0]!.content).toContain(buildFitScoringInstructions());
        expect(messages[0]!.content).toContain(
          "When all parts are required, show partial support if only some are evidenced",
        );
        expect(messages[0]!.content).toContain(
          "When the employer accepts alternatives, one supported option suffices.",
        );
        expect(messages[0]!.content).toContain(
          "Never assume willingness or current proficiency.",
        );
        expect(messages[0]!.content).toContain(
          "attribute material alternatives to the employer and say when the person's willingness is unknown.",
        );
        expect(messages[0]!.content).toContain(
          "Do not list an unused option as a required gap.",
        );
        expect(messages[0]!.content).toContain(
          "Attribute material location evidence in your explanation to the employer's text or the job board's label.",
        );
        expect(messages[0]!.content).toContain(
          "An explicit employer hiring or residence rule for this role takes precedence over a conflicting board label.",
        );
        expect(messages[0]!.content).toContain(
          "If every employer location excludes home and accepted moves, or requires unmet residence or presence, apply step 2 even with work authorization and no sponsorship needed.",
        );
        expect(messages[0]!.content).toContain(
          "say that the hiring scope is unverified and weigh that uncertainty in the score",
        );
        expect(messages[0]!.content).toContain(
          "a founder- or direct-employer posting platform, or state an explicit employer hiring-scope header",
        );
        expect(messages[0]!.content).toContain(
          "that country mismatch is a material eligibility tradeoff (apply step 5, never apply_with_original or strong_fit)",
        );
        expect(messages[0]!.content).toContain(
          buildSharedEligibilityGuidance(),
        );
        expect(messages[0]!.content).toContain(
          "infer the posting country's local currency when the posting makes that the natural reading, and state the assumption",
        );
        expect(messages[0]!.content).toContain(
          "use a reasonable approximate exchange rate and state the rate and converted amount as estimates in preferencesExplanation",
        );
        expect(messages[0]!.content).toContain(
          "the pay still cannot be compared after using the posting context and reasonable conversions, or the uncertainty in the estimate could change whether the floor is met",
        );
        expect(messages[0]!.content).not.toContain(
          "without a supplied conversion",
        );
      }
      // The rubric guides the model; the app does not replace its verdict.
      expect(batch.map(({ jobId, score }) => ({ jobId, score }))).toEqual(
        jobs.map(({ jobId }) => ({ jobId, score: 58 })).reverse(),
      );
      expect(full?.score).toBe(58);
    } finally {
      mock.restore();
    }
  },
);

// Muse Ember 1.1 (the default route) keeps high on bundled fit; the medium
// fit_batch default applies only to DeepSeek routes.
test.each([
  [undefined, "high"],
  ["low", "low"],
  ["medium", "medium"],
] as const)(
  "bundled fit effort honors %s while a full read keeps its own effort",
  async (override, expected) => {
    const verdict = {
      score: 60,
      reasons: [],
      gaps: [],
      judgments: [
        { jobId: "0", score: 60, recommendation: "review_before_applying" },
      ],
    };
    const mock = mockCapturingJsonFetch({
      status: "completed",
      output: [
        {
          type: "message",
          content: [{ type: "output_text", text: JSON.stringify(verdict) }],
        },
      ],
    });
    try {
      const client = createJobFinderAiClientFromEnvironment({
        NESTOR_AI_API_KEY: "synthetic-key",
        NESTOR_AI_STREAMING: "0",
        NESTOR_AI_MAX_ATTEMPTS: "1",
        ...(override ? { NESTOR_AI_FIT_REASONING_EFFORT: override } : {}),
      });
      const input = {
        profile: createProfile(),
        searchPreferences: createPreferences(),
      };
      await client.judgeJobFits!({
        ...input,
        assessmentDate: "2026-10-23",
        jobs: [{ jobId: "one", posting: createJobPosting() }],
      });
      expect(JSON.parse(mock.getCapturedBody())).toMatchObject({
        model: "muse-ember-1.1-free",
        reasoning: { effort: expected },
      });
      await client.assessJobFit({ ...input, job: createJobPosting() });
      expect(JSON.parse(mock.getCapturedBody())).toMatchObject({
        model: "muse-ember-1.1-free",
        reasoning: { effort: "high" },
      });
    } finally {
      mock.restore();
    }
  },
);

describe("batch fit judging", () => {
  test("card evidence reaches fit judging before the full listing read", () => {
    const [posting] = normalizeExtractedJobs({
      payload: {
        jobs: [
          {
            canonicalUrl: "https://jobs.example.test/jobs/card",
            title: "Platform Engineer",
            company: "Northwind",
            location: "Remote, Canada",
            description:
              "Build platforms. Canadian work authorization and French C1 required.",
            keySkills: ["TypeScript"],
            responsibilities: ["Build platforms"],
            minimumQualifications: ["French C1"],
            preferredQualifications: ["Cloud experience"],
            seniority: "senior",
            employmentType: "full_time",
          },
        ],
      },
      pageHostLabel: "jobs.example.test",
      pageUrl: "https://jobs.example.test/search",
      pageType: "search_results",
      effectiveMaxJobs: 12,
    });
    const payload = buildJobFitJudgingPayload({
      assessmentDate: "2026-10-23",
      profile: createProfile(),
      searchPreferences: createPreferences(),
      jobs: [{ jobId: "card", posting: posting! }],
    });
    expect(payload.jobs[0]).toMatchObject({
      keySkills: ["TypeScript"],
      responsibilities: ["Build platforms"],
      requirements: ["French C1"],
      preferredQualifications: ["Cloud experience"],
      seniority: "senior",
      employmentType: "full_time",
    });
    expect(payload.jobs[0]?.description).toContain(
      "Canadian work authorization",
    );
  });
  test("binds keyed structured verdicts to their keys and accepts only asked jobs", () => {
    const judgments = normalizeJobFitJudgments(
      {
        judgments: {
          second: {
            jobId: "first",
            score: 60,
            recommendation: "review_before_applying",
          },
          first: null,
          outside: { score: 90, recommendation: "strong_fit" },
        },
      },
      new Set(["first", "second"]),
    );
    expect(judgments).toMatchObject([
      { jobId: "second", score: 60, recommendation: "review_before_applying" },
    ]);
  });

  test("reuses one judgment row schema with an explicit job id and the original rubric", () => {
    const { schema } = buildJobFitJudgingResponseSchema();
    const judgments = schema.properties.judgments;
    expect(judgments.type).toBe("array");
    expect(judgments.items.required).toEqual(
      Object.keys(judgments.items.properties),
    );
    expect(judgments.items.properties.jobId).toEqual({ type: "string" });
    expect(judgments.items.additionalProperties).toBe(false);
    expect(judgments.items.properties.score).toEqual({
      type: "integer",
      minimum: 0,
      maximum: 100,
    });
    expect(judgments.items.properties.recommendation.enum).toEqual([
      "skip",
      "review_before_applying",
      "apply_with_original",
      "strong_fit",
    ]);
  });

  test.each([null, "CET (UTC+1)"])(
    "batch and full reads share the verdict context's saved time zone (%s)",
    (timeZone) => {
      const profile = { ...createProfile(), timeZone };
      const searchPreferences = createPreferences();
      const input = { profile, searchPreferences, assessmentDate: "2026-12-10" };
      const batch = buildJobFitJudgingRequest({ ...input, jobs: [] });
      const full = buildJobFitAssessmentPayload({
        ...input,
        job: createJobPosting(),
      });
      const context = buildFitVerdictContext(profile, searchPreferences);
      for (const person of [batch.person, full.profile, context.person]) {
        if (timeZone) expect(person).toHaveProperty("timeZone", timeZone);
        else expect(person).not.toHaveProperty("timeZone");
      }
    },
  );

  test("gives both judges explicit country and office constraints (R3-017)", () => {
    const prompt = buildJobFitJudgingPrompt();
    expect(prompt).toContain(buildFitEvidenceInstructions());
    expect(prompt).toContain("never overrides a country restriction");
    expect(prompt).toContain("actual office city");
    const profile = createProfile();
    profile.currentCountry = "France";
    profile.currentCity = "Paris";
    profile.workEligibility.authorizedWorkCountries = ["Canada"];
    profile.workEligibility.requiresVisaSponsorship = true;
    const searchPreferences = createPreferences();
    searchPreferences.discovery.remoteCountsAsAnyLocation = false;
    const input = {
      assessmentDate: "2026-10-04",
      profile,
      searchPreferences,
      savedAnswers: [
        {
          question: "Need sponsorship?",
          country: "CA",
          answer: "No",
          savedAt: 1234,
        },
      ],
    };
    const payload = buildJobFitJudgingRequest({ ...input, jobs: [] });
    const full = buildJobFitAssessmentPayload({
      ...input,
      job: createJobPosting(),
    });
    for (const facts of [payload.person, full.profile]) {
      expect(facts).toMatchObject({
        currentCountry: "France",
        currentCity: "Paris",
      });
    }
    for (const goals of [payload.goals, full.searchPreferences]) {
      expect(goals["Reachable remote work matches any preferred place"]).toBe(
        "No",
      );
    }
    expect(payload.savedAnswers).toEqual(input.savedAnswers);
    expect(full.savedAnswers).toEqual(input.savedAnswers);
    expect(payload.person.workEligibility).toMatchObject({
      "Countries with legal work authorization (independent of physical location)":
        profile.workEligibility.authorizedWorkCountries,
      "Need visa sponsorship":
        profile.workEligibility.requiresVisaSponsorship === null
          ? "Not known"
          : profile.workEligibility.requiresVisaSponsorship
            ? "Yes"
            : "No",
    });
  });

  test("the fit instructions distinguish an authorization conflict from an old posting and resolve the stale-repost contradiction", () => {
    expect(buildFitEvidenceInstructions()).toContain(
      "no existing authorization in any offered country",
    );
    expect(buildFitEvidenceInstructions()).toContain(
      "unless a confirmed single-country relocation exception permits this person to apply",
    );
    expect(buildFitEvidenceInstructions()).toContain(
      "Unresolved conflicting location evidence also needs review.",
    );
    expect(buildFitEvidenceInstructions()).not.toContain("step 2 below 60");
    const scoring = buildFitScoringInstructions();
    expect(scoring).toContain("ageDays");
    expect(scoring).toContain("olderThanPostedWithin");
    expect(scoring).toContain(
      "posting or repost from many months or years ago with no evidence of a recent refresh",
    );
    expect(scoring).toContain("step 5 (review_before_applying)");
    expect(scoring).toContain("never in step 6, 7 or 8");
    expect(scoring).not.toContain("mid-70s+");
    expect(scoring).not.toContain("Age alone does not establish closure.");
    const stalePosting = {
      ...createJobPosting(),
      postedAt: "2026-09-21T12:00:00.000Z",
    };
    const freshPosting = {
      ...createJobPosting(),
      postedAt: "2026-11-26T08:00:00.000Z",
    };
    const undatedPosting = {
      ...createJobPosting(),
      postedAt: null,
    };
    const payload = buildJobFitJudgingPayload({
      assessmentDate: "2026-11-30",
      postedWithin: "week",
      profile: createProfile(),
      searchPreferences: createPreferences(),
      jobs: [
        { jobId: "undated", posting: undatedPosting },
        { jobId: "stale", posting: stalePosting },
        { jobId: "fresh", posting: freshPosting },
      ],
    });
    expect(payload.postedWithin).toBe("week");
    expect(payload.assessmentDate).toBe("2026-11-30");
    expect(payload.jobs[0]).not.toHaveProperty("ageDays");
    expect(payload.jobs[0]).not.toHaveProperty("olderThanPostedWithin");
    expect(payload.jobs[1]).toMatchObject({
      ageDays: 70,
      olderThanPostedWithin: true,
    });
    expect(payload.jobs[2]).toMatchObject({ ageDays: 4 });
    expect(payload.jobs[2]).not.toHaveProperty("olderThanPostedWithin");

    // Wire columnar request preserves optional age columns even when jobs[0] is undated.
    const wire = buildJobFitJudgingRequest({
      assessmentDate: "2026-11-30",
      postedWithin: "week",
      profile: createProfile(),
      searchPreferences: createPreferences(),
      jobs: [
        { jobId: "undated", posting: undatedPosting },
        { jobId: "stale", posting: stalePosting },
        { jobId: "fresh", posting: freshPosting },
      ],
    });
    const ageIdx = wire.jobColumns.indexOf("ageDays");
    const olderIdx = wire.jobColumns.indexOf("olderThanPostedWithin");
    expect(ageIdx).toBeGreaterThan(-1);
    expect(olderIdx).toBeGreaterThan(-1);
    expect(wire.jobs[0]?.[ageIdx]).toBeNull();
    expect(wire.jobs[0]?.[olderIdx]).toBeNull();
    expect(wire.jobs[1]?.[ageIdx]).toBe(70);
    expect(wire.jobs[1]?.[olderIdx]).toBe(true);
    expect(wire.jobs[2]?.[ageIdx]).toBe(4);
    expect(wire.jobs[2]?.[olderIdx]).toBeNull();

    // Boundary checks for postedWithin windows.
    expect(
      computeListingAgeFacts("2026-11-23T00:00:00.000Z", "2026-11-30", "week"),
    ).toEqual({ ageDays: 7 });
    expect(
      computeListingAgeFacts("2026-11-22T23:00:00.000Z", "2026-11-30", "week"),
    ).toEqual({ ageDays: 8, olderThanPostedWithin: true });
    expect(
      computeListingAgeFacts("2026-10-31T00:00:00.000Z", "2026-11-30", "month"),
    ).toEqual({ ageDays: 30 });
    expect(
      computeListingAgeFacts("2026-10-30T12:00:00.000Z", "2026-11-30", "month"),
    ).toEqual({ ageDays: 31, olderThanPostedWithin: true });
    expect(
      computeListingAgeFacts("2026-09-21T00:00:00.000Z", "2026-11-30", "any"),
    ).toEqual({ ageDays: 70 });
  });

  test("consecutive batch fit judging requests keep a byte-identical shared prefix across varying jobs, dates and postedWithin", () => {
    const profile = createProfile();
    const searchPreferences = createPreferences();
    const first = JSON.stringify(
      buildJobFitJudgingRequest({
        assessmentDate: "2026-11-30",
        postedWithin: "week",
        profile,
        searchPreferences,
        jobs: [
          {
            jobId: "0",
            posting: {
              ...createJobPosting(),
              title: "Senior Platform Engineer",
              postedAt: "2026-09-21T00:00:00.000Z",
            },
          },
        ],
      }),
    );
    const second = JSON.stringify(
      buildJobFitJudgingRequest({
        assessmentDate: "2026-12-01",
        postedWithin: "month",
        profile,
        searchPreferences,
        jobs: [
          {
            jobId: "0",
            posting: {
              ...createJobPosting(),
              title: "Staff Data Engineer",
              postedAt: "2026-11-29T00:00:00.000Z",
            },
          },
        ],
      }),
    );
    const marker = ',"assessmentDate":';
    const firstPrefix = first.split(marker)[0];
    const secondPrefix = second.split(marker)[0];
    expect(firstPrefix).toBe(secondPrefix);
    expect(firstPrefix).not.toContain("ageDays");
    expect(firstPrefix).not.toContain("olderThanPostedWithin");
    expect(firstPrefix).not.toContain("postedWithin");
    expect(buildJobFitJudgingPrompt(true)).toBe(buildJobFitJudgingPrompt(true));
  });
  test("keeps late requirements and labels sparse evidence provisional (R3-018)", () => {
    const posting = createJobPosting();
    posting.description =
      "About our company. ".repeat(100) + "Java and Dutch C1 are required.";
    const payload = buildJobFitJudgingPayload({
      assessmentDate: "2026-10-04",
      profile: createProfile(),
      searchPreferences: createPreferences(),
      jobs: [{ jobId: "one", posting }],
    });
    expect(payload.jobs[0]?.description).toContain("Java and Dutch C1");
    expect(payload.jobs[0]?.detailQuality).toBe(posting.detailQuality);
    expect(buildFitEvidenceInstructions()).toContain("do not claim strong fit");
  });
  test("includes saved availability and requires comparison of immediate starts (R3-052)", () => {
    const profile = createProfile();
    profile.workEligibility.availableStartDate = "2026-09-01";
    const payload = buildJobFitJudgingPayload({
      assessmentDate: "2026-10-04",
      profile,
      searchPreferences: createPreferences(),
      jobs: [],
    });
    expect(payload.person.workEligibility["Available start date"]).toBe(
      "2026-09-01",
    );
    expect(buildFitEvidenceInstructions()).toContain(
      "ambiguous month without a year",
    );
  });
  test("sends the person's own work rule as the country-specific condition, and nothing when empty (R10)", () => {
    const profile = createProfile();
    const empty = buildJobFitJudgingPayload({
      assessmentDate: "2026-10-04",
      profile,
      searchPreferences: createPreferences(),
      jobs: [],
    });
    expect(JSON.stringify(empty.person.workEligibility)).not.toContain(
      "own words",
    );
    profile.workEligibility.workAuthorizationInOwnWords =
      "Remote from Kosovo I need no sponsorship. To work in the UK I would.";
    const payload = buildJobFitJudgingPayload({
      assessmentDate: "2026-10-04",
      profile,
      searchPreferences: createPreferences(),
      jobs: [],
    });
    expect(Object.entries(payload.person.workEligibility)).toContainEqual([
      "The person's rule in their own words (country-specific; wins for each country or arrangement it names)",
      "Remote from Kosovo I need no sponsorship. To work in the UK I would.",
    ]);
    expect(buildFitEvidenceInstructions()).toContain(
      "wins over the general country list and sponsorship answer there",
    );
  });
  test("sends saved citizenship with work eligibility, and nothing when none is saved", () => {
    const profile = createProfile();
    const empty = buildJobFitJudgingPayload({
      assessmentDate: "2026-10-04",
      profile,
      searchPreferences: createPreferences(),
      jobs: [],
    });
    expect(JSON.stringify(empty.person.workEligibility)).not.toContain(
      "Citizenship",
    );
    const payload = buildJobFitJudgingPayload({
      assessmentDate: "2026-10-04",
      profile: { ...profile, citizenshipCountries: ["Kosovo", "Albania"] },
      searchPreferences: createPreferences(),
      jobs: [],
    });
    expect(Object.entries(payload.person.workEligibility)).toContainEqual([
      "Citizenship (countries; passport country first)",
      ["Kosovo", "Albania"],
    ]);
  });
  test("does not infer a junior level from missing seniority (R3-204)", () => {
    expect(buildFitEvidenceInstructions()).toContain(
      "Missing seniority means level not confirmed",
    );
  });
  test("keeps the model's verdict as returned", () => {
    const [judgment] = normalizeJobFitJudgments(
      {
        judgments: [
          {
            jobId: "job_1",
            score: 81.6,
            recommendation: "strong_fit",
            role: "exact",
            roleExplanation:
              "This is the product design work you are looking for.",
            preferences: "aligned",
            locationReach: "in_area",
            reasons: ["Berlin, Germany is one of your places"],
            gaps: ["German C1 is required"],
            summary: "A product design role in Berlin that asks for German C1.",
          },
        ],
      },
      new Set(["job_1"]),
    );

    expect(judgment).toEqual({
      jobId: "job_1",
      score: 82,
      recommendation: "strong_fit",
      role: "exact",
      roleExplanation: "This is the product design work you are looking for.",
      preferences: "aligned",
      preferencesExplanation: null,
      locationReach: "in_area",
      reasons: ["Berlin, Germany is one of your places"],
      gaps: ["German C1 is required"],
      summary: "A product design role in Berlin that asks for German C1.",
      listingClosed: false,
      listingClosedEvidence: null,
    });
  });

  test("reads the job id under the key names models use", () => {
    const judgments = normalizeJobFitJudgments(
      {
        judgments: [
          { job_id: "job_1", score: 70, recommendation: "strong_fit" },
          { id: "job_2", score: 40, recommendation: "skip" },
        ],
      },
      new Set(["job_1", "job_2"]),
    );

    expect(judgments.map((judgment) => judgment.jobId)).toEqual([
      "job_1",
      "job_2",
    ]);
  });

  test("reads a closed listing with the words that say so", () => {
    const [judgment] = normalizeJobFitJudgments(
      {
        judgments: [
          {
            jobId: "job_1",
            score: 5,
            recommendation: "skip",
            listingClosed: true,
            listingClosedEvidence: "This position has been filled.",
          },
        ],
      },
      new Set(["job_1"]),
    );
    expect(judgment).toMatchObject({
      listingClosed: true,
      listingClosedEvidence: "This position has been filled.",
    });
  });

  test("drops entries for jobs it was not asked about or without a verdict", () => {
    const judgments = normalizeJobFitJudgments(
      {
        judgments: [
          { jobId: "job_other", score: 70, recommendation: "skip" },
          { jobId: "job_1", score: 70 },
          { jobId: "job_2", score: "64", recommendation: "skip", role: "x" },
          { jobId: "job_2", score: 99, recommendation: "strong_fit" },
        ],
      },
      new Set(["job_1", "job_2"]),
    );

    expect(judgments).toEqual([
      expect.objectContaining({ jobId: "job_2", score: 64, role: "unknown" }),
    ]);
  });

  test("reads a malformed answer as no verdicts", () => {
    expect(normalizeJobFitJudgments({ jobs: [] }, new Set(["job_1"]))).toEqual(
      [],
    );
    expect(normalizeJobFitJudgments(null, new Set(["job_1"]))).toEqual([]);
  });
});

test("bounds twenty-job batch evidence while keeping eligibility facts", () => {
  const profile = createProfile();
  profile.baseResume.textContent = "Synthetic imported resume. ".repeat(500);
  const posting = createJobPosting();
  posting.description =
    "Build reliable product interfaces. ".repeat(150) +
    "Java and Dutch C1 are required.";
  posting.minimumQualifications = Array.from(
    { length: 30 },
    (_, i) => `Requirement ${i}`,
  );
  posting.responsibilities = Array.from(
    { length: 20 },
    (_, i) => `Responsibility ${i}`,
  );
  posting.preferredQualifications = Array.from(
    { length: 20 },
    (_, i) => `Preferred ${i}`,
  );
  profile.projects = Array.from({ length: 20 }, (_, i) => ({
    id: `project_${i}`,
    name: "Project",
    projectType: null,
    summary: "Project facts ".repeat(200),
    role: "Developer",
    outcome: null,
    skills: ["React"],
    projectUrl: null,
    repositoryUrl: null,
    caseStudyUrl: null,
  }));
  profile.proofBank = Array.from({ length: 20 }, (_, i) => ({
    id: `proof_${i}`,
    title: "Proof",
    claim: "Saved facts ".repeat(100),
    heroMetric: null,
    supportingContext: null,
    experienceId: null,
    employerName: null,
    roleTitle: null,
    roleFamilies: [],
    projectIds: [],
    linkIds: [],
  }));
  const payload = buildJobFitJudgingPayload({
    assessmentDate: "2026-10-04",
    profile,
    searchPreferences: createPreferences(),
    jobs: Array.from({ length: 20 }, (_, i) => ({
      jobId: `job_${i}`,
      posting,
    })),
  });
  expect(payload.jobs).toHaveLength(20);
  expect(payload.jobs[0]).toMatchObject({
    canonicalUrl: posting.canonicalUrl,
    source: posting.source,
  });
  expect(payload.jobs[0]?.description.length).toBeLessThanOrEqual(3000);
  expect(payload.jobs[0]?.description).toContain("Java and Dutch C1");
  expect(payload.jobs[0]?.evidenceOmitted).toBe(true);
  expect(payload.jobs[0]?.requirements).toHaveLength(12);
  expect(payload.jobs[0]?.responsibilities).toHaveLength(8);
  expect(payload.jobs[0]?.preferredQualifications).toHaveLength(8);
  expect(payload.person).not.toHaveProperty("importedResumeText");
  expect(payload.person.projects).toHaveLength(8);
  expect(payload.person.proofBank).toHaveLength(8);
  expect(payload.person.workEligibility).toMatchObject({
    "Countries with legal work authorization (independent of physical location)":
      profile.workEligibility.authorizedWorkCountries,
    "Need visa sponsorship":
      profile.workEligibility.requiresVisaSponsorship === null
        ? "Not known"
        : profile.workEligibility.requiresVisaSponsorship
          ? "Yes"
          : "No",
  });
  expect(buildJobFitJudgingPrompt()).toContain("bounded excerpts");
});

test("fit resolves only visible distinct proof evidence and refreshes edited sources", () => {
  const profile = contracts.CandidateProfileSchema.parse({
    ...createProfile(),
    projects: [{ id: "p", name: "Atlas" }],
    experiences: [{ id: "e", companyName: "Northwind" }],
    proofBank: Array.from({ length: 9 }, (_, i) => ({
      id: `proof_${i}`,
      title: "Launch",
      claim: "Shipped the first release.",
      projectIds: i < 7 ? ["p"] : [],
      experienceId: i === 7 ? "e" : null,
    })),
  });
  const input = {
    assessmentDate: "2026-10-04",
    profile,
    searchPreferences: createPreferences(),
    jobs: [{ jobId: "job_1", posting: createJobPosting() }],
  };
  const batch = () => buildJobFitJudgingPayload(input).person.proofBank;
  const full = () =>
    buildFitVerdictContext(profile, input.searchPreferences).person.proofBank;
  const resolve = vi.spyOn(contracts, "resolveProofBankProvenance");
  try {
    const first = batch();
    expect(first).toHaveLength(8);
    expect(first[0]?.provenance.projects?.[0]?.name).toBe("Atlas");
    expect(first[7]?.provenance.employerName).toBe("Northwind");
    expect(batch()).toEqual(first);
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(resolve.mock.calls[0]![0].proofBank).toHaveLength(2);

    const all = full();
    expect(all.map((proof) => proof.id)).toEqual(
      profile.proofBank.map((proof) => proof.id),
    );
    expect(resolve).toHaveBeenCalledTimes(2);
    expect(resolve.mock.calls[1]![0].proofBank).toHaveLength(1);
    all[0]!.provenance.projects![0]!.name = "Changed output";
    expect(batch()).toEqual(first);

    profile.projects[0]!.name = "Atlas II";
    expect(batch()[0]?.provenance.projects?.[0]?.name).toBe("Atlas II");
    profile.experiences[0]!.companyName = "Contoso";
    expect(full()[7]?.provenance.employerName).toBe("Contoso");
    profile.proofBank[0]!.projectIds = [];
    expect(batch()[0]?.provenance.attribution).toBe("unattributed");
  } finally {
    resolve.mockRestore();
  }
});

test("the fit prompt has the model estimate pay across tax bases itself", () => {
  expect(buildJobFitJudgingPrompt()).toContain(
    "When they differ, estimate it on the listing's basis yourself and say so.",
  );
});

test("measures the twenty-job request against the previous uncapped shape", () => {
  const profile = createProfile();
  profile.baseResume.textContent =
    "Synthetic experience building accessible React interfaces and improving frontend delivery. ".repeat(
      120,
    );
  const posting = createJobPosting();
  posting.description =
    "Build product interfaces for customer workflows. Own the React component library, partner with design on accessibility, instrument usage analytics, and lead migration away from the legacy checkout surface. ".repeat(
      24,
    );
  const payload = buildJobFitJudgingPayload({
    assessmentDate: "2026-10-04",
    profile,
    searchPreferences: createPreferences(),
    jobs: Array.from({ length: 20 }, (_, i) => ({
      jobId: `job_${i}`,
      posting,
    })),
  });
  const previous = {
    ...payload,
    person: {
      ...payload.person,
      projects: profile.projects,
      proofBank: profile.proofBank,
      importedResumeText: profile.baseResume.textContent,
    },
    jobs: payload.jobs.map(({ evidenceOmitted, ...job }) => {
      expect(evidenceOmitted).toBe(true);
      return {
        ...job,
        description: posting.description,
        responsibilities: posting.responsibilities,
        requirements: posting.minimumQualifications,
        preferredQualifications: posting.preferredQualifications,
      };
    }),
  };
  const before = new TextEncoder().encode(JSON.stringify(previous)).length;
  const after = new TextEncoder().encode(JSON.stringify(payload)).length;
  console.info(
    `20-job synthetic batch JSON bytes: before=${before}, after=${after}`,
  );
  expect(after).toBeLessThan(before);
});

test("R3-065, R3-105 and R3-138 give the judge permit, schedule and OTE facts", () => {
  const profile = createProfile();
  profile.workEligibility.limitedWorkPermissions = [
    {
      country: "Germany",
      conditions: "Student work, 20 hours during term",
      requiresFutureSponsorship: true,
    },
  ];
  const preferences = createPreferences();
  preferences.shiftPreference = "day";
  preferences.weeklyHours = { minimum: 20, maximum: 30 };
  preferences.compensation = {
    ...preferences.compensation,
    basis: "total_ote",
    minimum: 160000,
  };
  const posting = createJobPosting();
  posting.salaryText = "$80,000 base; $160,000 OTE";
  const payload = buildJobFitJudgingPayload({
    assessmentDate: "2026-10-05",
    profile,
    searchPreferences: preferences,
    jobs: [{ jobId: "ote", posting }],
  });
  expect(payload.person.workEligibility["Limited work permissions"]).toEqual([
    {
      Country: "Germany",
      Conditions: profile.workEligibility.limitedWorkPermissions[0]!.conditions,
      "Will need sponsorship later": "Yes",
    },
  ]);
  expect(payload.goals).toMatchObject({
    "Shift preference": "day",
    "Weekly hours": { Minimum: 20, Maximum: 30 },
    "Pay preference": {
      "Pay basis": "Total on-target earnings",
      "Tax basis": "Not stated",
      Minimum: 160000,
    },
  });
  for (const [taxBasis, label] of [
    ["after_tax", "After tax (net)"],
    ["before_tax", "Before tax (gross)"],
  ] as const) {
    expect(
      buildJobFitJudgingPayload({
        assessmentDate: "2026-10-05",
        profile,
        searchPreferences: {
          ...preferences,
          compensation: { ...preferences.compensation, taxBasis },
        },
        jobs: [{ jobId: "ote", posting }],
      }).goals["Pay preference"]["Tax basis"],
    ).toBe(label);
  }
  expect(payload.jobs[0]?.salaryText).toBe(posting.salaryText);
  const instructions = buildFitEvidenceInstructions();
  expect(instructions).toContain("Will need sponsorship later");
  expect(instructions).toContain("Explain conflicting shifts or weekly hours");
  expect(instructions).toContain(
    "meets a 160,000 total on-target earnings floor, but not a 160,000 base salary floor",
  );
});

test("fit inputs label personal facts and preferences in plain words", () => {
  const profile = createProfile();
  profile.workEligibility.willingToRelocate = false;
  profile.workEligibility.limitedWorkPermissions = [
    {
      country: "Germany",
      conditions: "Part-time study permit",
      requiresFutureSponsorship: true,
    },
  ];
  const payload = buildJobFitJudgingPayload({
    assessmentDate: "2026-10-05",
    profile,
    searchPreferences: createPreferences(),
    jobs: [],
  });
  expect(payload.person.workEligibility["Willing to relocate"]).toBe("No");
  expect(
    payload.person.workEligibility["Limited work permissions"][0]?.[
      "Will need sponsorship later"
    ],
  ).toBe("Yes");
  expect(JSON.stringify(payload)).not.toMatch(
    /willingToRelocate|requiresFutureSponsorship|remoteCountsAsAnyLocation/,
  );
  expect(buildJobFitJudgingPrompt()).toContain(
    "never field names, key=value text or true/false flags",
  );
});

test("batch dates and jobs follow the reusable person and goals prefix", () => {
  const input = {
    assessmentDate: "2026-10-21",
    profile: createProfile(),
    searchPreferences: createPreferences(),
    jobs: [{ jobId: "first", posting: createJobPosting() }],
  };
  const first = JSON.stringify(buildJobFitJudgingPayload(input));
  const next = JSON.stringify(
    buildJobFitJudgingPayload({
      ...input,
      assessmentDate: "2026-10-22",
      jobs: [{ jobId: "second", posting: createJobPosting() }],
    }),
  );
  const prefix = first.slice(0, first.indexOf(',"assessmentDate"'));
  expect(prefix).toContain('"person"');
  expect(prefix).toContain('"goals"');
  expect(next.startsWith(prefix)).toBe(true);
});

test("columnar batch inputs keep every job field and all supplied evidence", () => {
  const first = createJobPosting();
  first.postedAt = "2026-02-21T00:00:00Z";
  first.postedAtText = "Reposted eight months ago";
  first.minimumQualifications = ["Dutch C1", "Java", "Security clearance"];
  first.description =
    "Read this complete listing, including its last condition.";
  const input = {
    assessmentDate: "2026-10-21",
    profile: createProfile(),
    searchPreferences: createPreferences(),
    jobs: Array.from({ length: 20 }, (_, index) => ({
      jobId: String(index),
      posting: {
        ...first,
        title: `Role ${index}`,
        salaryText: index ? null : "$90,000",
      },
    })),
  };
  const { jobs, ...context } = buildJobFitJudgingPayload(input);
  expect(jobs[0]).toMatchObject({
    postedAt: first.postedAt,
    postedAtText: first.postedAtText,
  });
  const {
    jobColumns,
    jobs: rows,
    ...wireContext
  } = buildJobFitJudgingRequest(input);
  expect(wireContext).toEqual(context);
  expect(
    rows.map((row) =>
      Object.fromEntries(
        jobColumns.map((column, index) => [column, row[index]]),
      ),
    ),
  ).toEqual(jobs);
  expect(JSON.stringify(buildJobFitJudgingRequest(input)).length).toBeLessThan(
    JSON.stringify(buildJobFitJudgingPayload(input)).length,
  );
  expect(buildJobFitJudgingRequest({ ...input, jobs: [] }).jobs).toEqual([]);
});

test("short batch ids map only to this request's jobs without changing verdicts", async () => {
  const verdict = {
    jobId: "1",
    score: 43,
    recommendation: "skip",
    role: "adjacent",
    roleExplanation: "You have related experience.",
    preferences: "conflict",
    preferencesExplanation: "You cannot work from this country.",
    locationReach: "outside_area",
    reasons: ["You know the required tools."],
    gaps: ["You lack permission to work there."],
    summary: "Your work permission does not cover this country.",
    listingClosed: true,
    listingClosedEvidence: "This listing is closed.",
  };
  const mock = mockCapturingJsonFetch({
    choices: [
      {
        message: {
          content: JSON.stringify({
            judgments: [
              verdict,
              { ...verdict, score: 99 }, // Duplicate, first answer stands.
              { ...verdict, jobId: "2" }, // Outside this batch.
              { ...verdict, jobId: "workspace_id_one" }, // No id aliasing.
            ],
          }),
        },
      },
    ],
  });
  try {
    const client = createOpenAiCompatibleJobFinderAiClient({
      apiKey: "synthetic-key",
      baseUrl: "https://example.com/v1",
      model: "synthetic-model",
      streaming: false,
    });
    const input = {
      assessmentDate: "2026-10-21",
      profile: createProfile(),
      searchPreferences: createPreferences(),
      jobs: [
        { jobId: "workspace_id_one", posting: createJobPosting() },
        { jobId: "workspace_id_two", posting: createJobPosting() },
      ],
    };
    const result = await client.judgeJobFits!(input);
    const body = JSON.parse(mock.getCapturedBody()) as {
      messages: Array<{ role: string; content: string }>;
    };
    const sent = JSON.parse(
      body.messages.find((message) => message.role === "user")!.content,
    ) as ReturnType<typeof buildJobFitJudgingRequest>;
    expect(sent).toEqual(
      buildJobFitJudgingRequest({
        ...input,
        jobs: input.jobs.map((job, index) => ({
          ...job,
          jobId: String(index),
        })),
      }),
    );
    expect(result).toEqual([{ ...verdict, jobId: "workspace_id_two" }]);
    const next = await client.judgeJobFits!({
      ...input,
      jobs: input.jobs.map((job) => ({ ...job, jobId: `next_${job.jobId}` })),
    });
    expect(next).toEqual([{ ...verdict, jobId: "next_workspace_id_two" }]);
  } finally {
    mock.restore();
  }
});

test("an oversized batch fails before sending rather than truncating column positions", async () => {
  const mock = mockCapturingJsonFetch({});
  try {
    const client = createOpenAiCompatibleJobFinderAiClient({
      apiKey: "synthetic-key",
      baseUrl: "https://example.com/v1",
      model: "synthetic-model",
      contextWindowTokens: 18_000,
      streaming: false,
    });
    await expect(
      client.judgeJobFits!({
        assessmentDate: "2026-10-21",
        profile: createProfile(),
        searchPreferences: createPreferences(),
        jobs: Array.from({ length: 20 }, (_, index) => ({
          jobId: `job_${index}`,
          posting: {
            ...createJobPosting(),
            description: "Complete listing evidence. ".repeat(120),
          },
        })),
      }),
    ).rejects.toThrow("no candidate facts or listing details were omitted");
    expect(mock.getCapturedBody()).toBe("");
  } finally {
    mock.restore();
  }
});

test("the full listing judge gets plain preferences and keeps all listing and profile evidence", () => {
  const profile = createProfile();
  profile.workEligibility.willingToRelocate = false;
  profile.workEligibility.limitedWorkPermissions = [
    {
      country: "Germany",
      conditions: "20 hours during term",
      requiresFutureSponsorship: true,
    },
  ];
  const preferences = createPreferences();
  preferences.companyBlacklist = ["Synthetic excluded company"];
  const job = createJobPosting();
  const payload = buildJobFitAssessmentPayload({
    assessmentDate: "2026-10-05",
    profile,
    searchPreferences: preferences,
    job,
  });
  expect(payload.profile.workEligibility["Willing to relocate"]).toBe("No");
  expect(
    payload.profile.workEligibility["Limited work permissions"][0]?.[
      "Will need sponsorship later"
    ],
  ).toBe("Yes");
  expect(payload.searchPreferences["Companies to exclude"]).toEqual(
    preferences.companyBlacklist,
  );
  expect(payload).toEqual(JSON.parse(JSON.stringify(payload)));
  expect({
    ...payload.job,
    sourceIntelligence: job.sourceIntelligence,
    listingDetailFetch: job.listingDetailFetch,
  }).toEqual({
    ...job,
    ageDays: 199,
  });
  const kept = profile.experiences.filter((experience) => !experience.isDraft);
  expect(payload.profile.experiences).toHaveLength(kept.length);
  for (const [index, experience] of kept.entries())
    expect(payload.profile.experiences[index]).toMatchObject({
      id: experience.id,
      title: experience.title,
      achievements: experience.achievements,
      skills: experience.skills,
    });
  expect(payload.profile.resumeText).toBe(profile.baseResume.textContent);
  expect(JSON.stringify(payload)).not.toMatch(
    /willingToRelocate|requiresFutureSponsorship|remoteCountsAsAnyLocation/,
  );
  expect(buildFitEvidenceInstructions()).toContain(
    "never field names, key=value text or true/false flags",
  );
});

test("a full fit request keeps current evidence and goals while excluding saved sightings and source diagnostics", async () => {
  const profile = createProfile();
  profile.summary = "Full saved candidate fact. ".repeat(100);
  profile.baseResume.textContent = "Full imported resume fact. ".repeat(300);
  const preferences = createPreferences();
  preferences.locations = ["Kosovo"];
  const job = {
    ...createJobPosting(),
    description:
      "Complete current listing. ".repeat(500) + "Required: Dutch C1.",
    minimumQualifications: Array.from(
      { length: 25 },
      (_, index) => `Current qualification ${index}`,
    ),
    sourceIntelligence: contracts.SourceIntelligenceArtifactSchema.parse({
      reliability: {
        failureFingerprints: ["SOURCE_DIAGNOSTICS_ONLY".repeat(100)],
      },
    }),
    id: "saved_job",
    campaignIds: ["campaign_one"],
    matchAssessment: { summary: "OLD_ASSESSMENT_ONLY", score: 99 },
    provenance: Array.from({ length: 12 }, (_, index) => ({
      targetId: `source_${index}`,
      adapterKind: "auto",
      startingUrl: `https://example.com/${index}`,
      discoveredAt: "2026-10-13T10:00:00.000Z",
      listingFacts: {
        title: "Old title",
        company: "Old company",
        location: "Old place",
        salaryText: null,
        seniority: null,
        summary: null,
        description: "OLD_SOURCE_HISTORY_ONLY".repeat(1_000),
      },
    })),
  };
  const mock = mockCapturingJsonFetch({
    choices: [
      {
        message: {
          content: JSON.stringify({
            score: 81,
            reasons: ["Current model verdict"],
            gaps: [],
          }),
        },
      },
    ],
  });
  try {
    const client = createOpenAiCompatibleJobFinderAiClient({
      apiKey: "synthetic-key",
      baseUrl: "https://example.com/v1",
      model: "synthetic-model",
      apiMode: "chat_completions",
      streaming: false,
    });
    const result = await client.assessJobFit({
      assessmentDate: "2026-10-13",
      profile,
      searchPreferences: preferences,
      job,
    });
    const body = JSON.parse(mock.getCapturedBody()) as {
      messages: Array<{ role: string; content: string }>;
    };
    const payload = JSON.parse(
      body.messages.find((message) => message.role === "user")!.content,
    ) as {
      profile: { summary: string; resumeText: string | null };
      job: typeof job;
      searchPreferences: Record<string, unknown>;
    };
    expect(payload.profile.summary).toBe(profile.summary);
    expect(payload.profile.resumeText).toBe(profile.baseResume.textContent);
    expect(payload.job.description).toBe(job.description);
    expect(payload.job.minimumQualifications).toEqual(
      job.minimumQualifications,
    );
    expect(payload.searchPreferences["Preferred places"]).toEqual(["Kosovo"]);
    expect(payload.searchPreferences).not.toHaveProperty("discovery");
    expect(JSON.stringify(payload)).not.toMatch(
      /SEARCH_CATALOG_ONLY|SOURCE_DIAGNOSTICS_ONLY|OLD_ASSESSMENT_ONLY|OLD_SOURCE_HISTORY_ONLY/,
    );
    expect(payload.job).not.toHaveProperty("provenance");
    expect(payload.job).not.toHaveProperty("sourceIntelligence");
    expect(payload.job).not.toHaveProperty("listingDetailFetch");
    expect(result?.score).toBe(81);
  } finally {
    mock.restore();
  }
});

test("buildJobFitJudgingRequest keeps canonical jobColumns order regardless of which batch row carries optional fields", () => {
  const withOptionals = {
    ...createJobPosting(),
    producingPageUrl: "https://board.example.test/search?page=1",
    postedAt: "2026-09-01T00:00:00.000Z",
  };
  const withoutOptionals = {
    ...createJobPosting(),
    producingPageUrl: undefined,
    postedAt: null,
  };
  const batchA = buildJobFitJudgingRequest({
    assessmentDate: "2026-10-21",
    postedWithin: "month",
    profile: createProfile(),
    searchPreferences: createPreferences(),
    jobs: [
      { jobId: "0", posting: withOptionals },
      { jobId: "1", posting: withoutOptionals },
    ],
  });
  const batchB = buildJobFitJudgingRequest({
    assessmentDate: "2026-10-21",
    postedWithin: "month",
    profile: createProfile(),
    searchPreferences: createPreferences(),
    jobs: [
      { jobId: "0", posting: withoutOptionals },
      { jobId: "1", posting: withOptionals },
    ],
  });
  expect(batchA.jobColumns).toEqual(batchB.jobColumns);
  expect(JSON.stringify({ person: batchA.person, goals: batchA.goals })).toBe(
    JSON.stringify({ person: batchB.person, goals: batchB.goals }),
  );
});

test("buildJobFitJudgingRequest serializes valid Dates, nullifies invalid Dates, and replaces circular references with [Circular] so JSON.stringify succeeds", () => {
  const createdAt = new Date("2026-10-15T12:30:00.000Z");
  const invalidDate = new Date("invalid");
  const cyclicRecord: Record<string, unknown> = {
    label: "cycle-root",
    badDate: invalidDate,
  };
  cyclicRecord.self = cyclicRecord;

  const profile = createProfile();
  const profileWithDatesAndCycle = {
    ...profile,
    workEligibility: {
      ...profile.workEligibility,
      availableStartDate: createdAt as unknown as string,
      securityClearance: cyclicRecord as unknown as string,
    },
  };

  const built = buildJobFitJudgingRequest({
    assessmentDate: "2026-10-21",
    profile: profileWithDatesAndCycle,
    searchPreferences: createPreferences(),
    jobs: [{ jobId: "0", posting: createJobPosting() }],
  });

  const serialized = JSON.stringify(built);
  expect(serialized).toContain("2026-10-15T12:30:00.000Z");
  expect(serialized).toContain('"badDate":null');
  expect(serialized).toContain('"self":"[Circular]"');
});

test("buildJobFitJudgingRequest and fit instructions preserve known vs unknown atsProvider and posting-date attribution", () => {
  const atsJob = {
    ...createJobPosting(),
    canonicalUrl: "https://jobs.ashbyhq.com/exampleco/eu-req",
    atsProvider: "ashby",
    location: "Europe",
  };
  const unknownSourceJob = {
    ...createJobPosting(),
    canonicalUrl: "https://board.example.test/jobs/99",
    atsProvider: null,
    location: "Europe",
  };
  const built = buildJobFitJudgingRequest({
    assessmentDate: "2026-12-13",
    profile: createProfile(),
    searchPreferences: createPreferences(),
    jobs: [
      { jobId: "ats", posting: atsJob },
      { jobId: "board", posting: unknownSourceJob },
    ],
  });
  const atsCol = built.jobColumns.indexOf("atsProvider");
  expect(atsCol).toBeGreaterThanOrEqual(0);
  expect(built.jobs[0]![atsCol]).toBe("ashby");
  expect(built.jobs[1]![atsCol]).toBeNull();

  const evidence = buildFitEvidenceInstructions();
  const scoring = buildFitScoringInstructions();
  expect(evidence).toContain("atsProvider");
  expect(evidence).toContain(
    "Do not dismiss an employer ATS header as a board label or let broader body boilerplate copied across sibling requisitions override a narrower requisition title or ATS location.",
  );
  expect(evidence).toContain(
    "Evaluate time-zone limits independently against home and timeZone even when a location list includes home's country.",
  );
  expect(scoring).toContain("only when a date is this posting's publication");
});
