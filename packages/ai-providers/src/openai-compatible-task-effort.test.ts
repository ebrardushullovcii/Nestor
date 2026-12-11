import { afterEach, expect, test, vi } from "vitest";
import { createJobFinderAiClientFromEnvironment } from "./openai-compatible";
import {
  DEFAULT_OPENCODE_GO_BASE_URL,
  resolveTaskReasoningEffortsFromEnvironment,
  type ModelReasoningTask,
} from "./openai-compatible-transport";
import {
  createEnvironment,
  createJobPosting,
  createPreferences,
  createProfile,
} from "./test-fixtures";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test("preserves a recalled tool call for runtime validation instead of reporting empty output", async () => {
  const recalled = {
    id: "old-send",
    type: "function",
    function: { name: "send_application", arguments: '{"id":1}' },
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            choices: [
              {
                message: { tool_calls: [recalled] },
                finish_reason: "tool_calls",
              },
            ],
          }),
          { headers: { "content-type": "application/json" } },
        ),
      ),
    ),
  );
  const client = createJobFinderAiClientFromEnvironment(createEnvironment());
  const result = await client.chatWithTools!(
    [
      {
        role: "user",
        content: "Send my ready application now; I authorize it.",
      },
    ],
    [
      {
        type: "function",
        function: {
          name: "load_tools",
          description: "Load tools",
          parameters: { type: "object", properties: {} },
        },
      },
    ],
  );
  expect(result.toolCalls).toEqual([recalled]);
  expect(result.finishReason).toBe("tool_calls");
});

test("batch callers can require valid JSON from the provider", async () => {
  const fetch = vi.fn((_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(
      typeof init?.body === "string" ? init.body : "{}",
    ) as { response_format?: unknown };
    expect(body.response_format).toEqual({ type: "json_object" });
    return Promise.resolve(
      new Response(
        JSON.stringify({
          choices: [
            { message: { content: '{"fits":[]}' }, finish_reason: "stop" },
          ],
        }),
        { headers: { "content-type": "application/json" } },
      ),
    );
  });
  vi.stubGlobal("fetch", fetch);
  const client = createJobFinderAiClientFromEnvironment(createEnvironment());
  expect(
    (
      await client.chatWithTools!([], [], {
        jsonOutput: true,
        jsonSchema: { name: "fits", schema: { type: "object" } },
      })
    ).content,
  ).toBe('{"fits":[]}');
});

test("batch callers use strict response schemas only on the verified route", async () => {
  const schema = {
    name: "fits",
    schema: {
      type: "object",
      properties: {},
      additionalProperties: false,
      required: [],
    },
  };
  vi.stubGlobal(
    "fetch",
    vi.fn((_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(
        typeof init?.body === "string" ? init.body : "{}",
      ) as { text: { format: unknown } };
      expect(body.text.format).toEqual({
        type: "json_schema",
        strict: true,
        ...schema,
      });
      return Promise.resolve(
        new Response(
          JSON.stringify({
            status: "completed",
            output: [
              {
                type: "message",
                role: "assistant",
                content: [{ type: "output_text", text: "{}" }],
              },
            ],
          }),
          { headers: { "content-type": "application/json" } },
        ),
      );
    }),
  );
  const client = createJobFinderAiClientFromEnvironment(
    createEnvironment({
      NESTOR_AI_BASE_URL: DEFAULT_OPENCODE_GO_BASE_URL,
      NESTOR_AI_MODEL: "muse-spark-1.3-contributor",
      NESTOR_AI_API_MODE: "responses",
    }),
  );
  expect(
    (
      await client.chatWithTools!([], [], {
        jsonOutput: true,
        jsonSchema: schema,
      })
    ).content,
  ).toBe("{}");
});

test("application callers can request actual token usage without a stream listener", async () => {
  const fetch = vi.fn((_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(
      typeof init?.body === "string" ? init.body : "{}",
    ) as { stream_options?: unknown };
    expect(body.stream_options).toEqual({ include_usage: true });
    return Promise.resolve(
      new Response(
        JSON.stringify({
          choices: [{ message: { content: "Done" }, finish_reason: "stop" }],
          usage: {
            prompt_tokens: 1200,
            completion_tokens: 30,
            prompt_tokens_details: { cached_tokens: 1000 },
          },
        }),
        { headers: { "content-type": "application/json" } },
      ),
    );
  });
  vi.stubGlobal("fetch", fetch);
  const client = createJobFinderAiClientFromEnvironment(createEnvironment());
  const result = await client.chatWithTools!([], [], { includeUsage: true });
  expect(result.usage).toEqual({
    inputTokens: 1200,
    outputTokens: 30,
    cachedInputTokens: 1000,
    reasoningTokens: 0,
  });
  expect(fetch).toHaveBeenCalledOnce();
});

/** Records the effort each request asked for; answers every call with `{}`-ish JSON. */
function captureEfforts(): Array<{ model: string; effort: string | null }> {
  const requests: Array<{ model: string; effort: string | null }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(
        typeof init?.body === "string" ? init.body : "{}",
      ) as {
        model: string;
        reasoning_effort?: string;
        reasoning?: { effort?: string };
      };
      requests.push({
        model: body.model,
        effort: body.reasoning?.effort ?? body.reasoning_effort ?? null,
      });
      const content = JSON.stringify({
        jobs: [],
        judgments: [],
        checks: [],
        score: 50,
        reasons: [],
        gaps: [],
      });
      return Promise.resolve(
        new Response(
          JSON.stringify({
            choices: [{ message: { content }, finish_reason: "stop" }],
          }),
          { headers: { "content-type": "application/json" } },
        ),
      );
    }),
  );
  return requests;
}

// The owner's dogfood settings: everything at high before per-task effort.
const ownerEnvironment = {
  NESTOR_AI_MODEL: "deepseek-v4.1-flash",
  NESTOR_AI_REASONING_EFFORT: "high",
  NESTOR_AI_AGENT_REASONING_EFFORT: "high",
  NESTOR_AI_AGGRESSIVE_MODEL: "aggressive-model",
  NESTOR_AI_AGGRESSIVE_API_MODE: "chat_completions",
  NESTOR_AI_AGGRESSIVE_REASONING_EFFORT: "high",
};

const claimInput = {
  tailoringStrength: "balanced",
  job: { title: "Data Analyst", company: "Northwind", description: "SQL." },
  evidence: [{ id: "experience:1", text: "Built SQL dashboards." }],
  resumeText: null,
  claims: [{ id: "a", section: "Experience", text: "Built SQL dashboards." }],
};

test.each(["high", "medium"])(
  "high-stakes decision tasks inherit main effort %s while bulk extraction/triage default to low/medium",
  async (effort) => {
    const requests = captureEfforts();
    const client = createJobFinderAiClientFromEnvironment(
      createEnvironment({
        ...ownerEnvironment,
        NESTOR_AI_REASONING_EFFORT: effort,
      }),
    );
    const turn = (reasoningTask: ModelReasoningTask | undefined) =>
      client.chatWithTools!(
        [{ role: "user", content: "Synthetic turn" }],
        [],
        reasoningTask ? { reasoningTask } : {},
      );

    await turn("search");
    await turn("listing_screen");
    await turn("apply");
    await turn("resume_import");
    await turn("claim_check");
    await turn("resume_writer");
    await turn("listing_read");
    await turn(undefined);
    await client.extractJobsFromPage({
      pageText: "Analyst at Northwind",
      pageUrl: "https://jobs.example.test/search",
      pageType: "search_results",
      maxJobs: 5,
    });
    await client.judgeJobFits!({
      assessmentDate: "2026-10-21",
      profile: createProfile(),
      searchPreferences: createPreferences(),
      jobs: [{ jobId: "job_1", posting: createJobPosting() }],
    });
    await client.checkResumeClaims!(claimInput);
    await client.assessJobFit({
      profile: createProfile(),
      searchPreferences: createPreferences(),
      job: createJobPosting(),
    });

    expect(requests.map((request) => request.effort)).toEqual([
      effort, // search (including browser vetting)
      "low", // bulk listing_screen triage
      effort, // apply
      effort, // resume import
      effort, // claim check
      effort, // resume writer
      effort, // listing_read (including structured ATS vetting)
      "high", // untagged turn
      "low", // mechanical page extraction (page_read default)
      "medium", // bulk fit_batch scoring
      effort, // resume claim check
      effort, // individual fit assessment
    ]);
  },
);

test.each([undefined, "high"])(
  "Muse writing has its own effort while full reads and untagged turns keep theirs (override %s)",
  async (override) => {
    const requests = captureEfforts();
    const client = createJobFinderAiClientFromEnvironment(
      createEnvironment({
        ...ownerEnvironment,
        NESTOR_AI_MODEL: "muse-spark-1.3-contributor",
        NESTOR_AI_API_MODE: "chat_completions",
        ...(override
          ? { NESTOR_AI_RESUME_WRITER_REASONING_EFFORT: override }
          : {}),
      }),
    );
    for (const reasoningTask of [
      "resume_writer",
      "listing_read",
      undefined,
    ] as const)
      await client.chatWithTools!(
        [{ role: "user", content: "Synthetic turn" }],
        [],
        reasoningTask ? { reasoningTask } : {},
      );
    expect(requests.map((request) => request.effort)).toEqual([
      override ?? "high",
      "high",
      "high",
    ]);
  },
);

test("every task effort can be overridden by its own variable", async () => {
  const requests = captureEfforts();
  const client = createJobFinderAiClientFromEnvironment(
    createEnvironment({
      ...ownerEnvironment,
      NESTOR_AI_SEARCH_REASONING_EFFORT: "medium",
      NESTOR_AI_APPLY_REASONING_EFFORT: "medium",
      NESTOR_AI_PAGE_READ_REASONING_EFFORT: "none",
      NESTOR_AI_FIT_REASONING_EFFORT: "high",
      NESTOR_AI_LISTING_SCREEN_REASONING_EFFORT: "low",
      NESTOR_AI_CLAIM_CHECK_REASONING_EFFORT: "high",
      NESTOR_AI_LISTING_READ_REASONING_EFFORT: "medium",
      NESTOR_AI_REASONING_EFFORT: "xhigh",
    }),
  );
  for (const reasoningTask of [
    "search",
    "apply",
    "resume_writer",
    "listing_screen",
  ] as const) {
    await client.chatWithTools!(
      [{ role: "user", content: "Synthetic turn" }],
      [],
      { reasoningTask },
    );
  }
  await client.extractJobsFromPage({
    pageText: "Analyst at Northwind",
    pageUrl: "https://jobs.example.test/search",
    pageType: "search_results",
    maxJobs: 5,
  });
  await client.judgeJobFits!({
    assessmentDate: "2026-10-21",
    profile: createProfile(),
    searchPreferences: createPreferences(),
    jobs: [{ jobId: "job_1", posting: createJobPosting() }],
  });
  await client.checkResumeClaims!(claimInput);
  await client.assessJobFit({
    profile: createProfile(),
    searchPreferences: createPreferences(),
    job: createJobPosting(),
  });
  expect(requests.map((request) => request.effort)).toEqual([
    "medium",
    "medium",
    "xhigh",
    "low",
    "none",
    "high",
    "high",
    "medium",
  ]);
});

test("the aggressive route keeps its model, but its fact checks use the check effort", async () => {
  const requests = captureEfforts();
  const client = createJobFinderAiClientFromEnvironment(
    createEnvironment({
      ...ownerEnvironment,
      NESTOR_AI_AGGRESSIVE_REASONING_EFFORT: "max",
    }),
  );
  await client.checkResumeClaims!({
    ...claimInput,
    tailoringStrength: "aggressive",
  });
  expect(requests).toEqual([{ model: "aggressive-model", effort: "max" }]);
});

test("a full listing read nobody waits on runs at the fit-check effort", async () => {
  const requests = captureEfforts();
  const client = createJobFinderAiClientFromEnvironment(
    createEnvironment({
      ...ownerEnvironment,
      NESTOR_AI_FIT_REASONING_EFFORT: "low",
    }),
  );
  const input = {
    profile: createProfile(),
    searchPreferences: createPreferences(),
    job: createJobPosting(),
  };
  await client.assessJobFit({ ...input, background: true });
  await client.assessJobFit(input);
  expect(requests.map((request) => request.effort)).toEqual([
    "low", // background work uses the batch fit effort
    "high", // the person pressed "Judge fit"
  ]);
});

test("card and detail extraction use the page-read default and its override", async () => {
  const requests = captureEfforts();
  for (const overrides of [
    {},
    {
      NESTOR_AI_PAGE_READ_REASONING_EFFORT: "medium",
      NESTOR_AI_LISTING_READ_REASONING_EFFORT: "medium",
    },
  ]) {
    const client = createJobFinderAiClientFromEnvironment(
      createEnvironment({ ...ownerEnvironment, ...overrides }),
    );
    for (const pageType of ["search_results", "job_detail"] as const) {
      await client.extractJobsFromPage({
        pageText: "Analyst at Northwind",
        pageUrl: "https://jobs.example.test/job/1",
        pageType,
        maxJobs: 1,
      });
    }
  }
  expect(requests.map((request) => request.effort)).toEqual([
    "low",
    "low",
    "medium",
    "medium",
  ]);
});

test("extractJobsFromPage uses page_read low effort by default (with or without selectionContext) and honors NESTOR_AI_PAGE_READ_REASONING_EFFORT", async () => {
  const requests = captureEfforts();
  const defaultClient = createJobFinderAiClientFromEnvironment(
    createEnvironment(ownerEnvironment),
  );
  await defaultClient.extractJobsFromPage({
    pageText: "Analyst at Northwind",
    pageUrl: "https://jobs.example.test/search",
    pageType: "search_results",
    maxJobs: 5,
  });
  await defaultClient.extractJobsFromPage({
    pageText: "Analyst at Northwind",
    pageUrl: "https://jobs.example.test/search",
    pageType: "search_results",
    maxJobs: 5,
    selectionContext: JSON.stringify({
      purpose: "Keep matching postings in the requested scope.",
      goals: { targetRoles: ["Data Analyst"] },
    }),
  });
  await defaultClient.extractJobsFromPage({
    pageText: "Analyst at Northwind",
    pageUrl: "https://jobs.example.test/job/1",
    pageType: "job_detail",
    maxJobs: 1,
    selectionContext: JSON.stringify({
      requestedListing: { url: "https://jobs.example.test/job/1" },
    }),
  });

  const overriddenClient = createJobFinderAiClientFromEnvironment(
    createEnvironment({
      ...ownerEnvironment,
      NESTOR_AI_PAGE_READ_REASONING_EFFORT: "high",
    }),
  );
  await overriddenClient.extractJobsFromPage({
    pageText: "Analyst at Northwind",
    pageUrl: "https://jobs.example.test/search",
    pageType: "search_results",
    maxJobs: 5,
    selectionContext: JSON.stringify({
      purpose: "Keep matching postings.",
    }),
  });

  expect(requests.map((request) => request.effort)).toEqual([
    "low",
    "low",
    "low",
    "high",
  ]);
});

test("resolveTaskReasoningEffortsFromEnvironment scopes the benchmarked low/medium bulk defaults to DeepSeek, keeps Muse Ember 1.1 on its main effort for every task, and honors explicit env overrides on both", () => {
  // The default route is Muse Ember 1.1: no task default lowers its effort.
  expect(resolveTaskReasoningEffortsFromEnvironment({})).toEqual({});
  for (const model of ["muse-ember-1.1-free", "muse-ember-1.1"])
    expect(resolveTaskReasoningEffortsFromEnvironment({}, model)).toEqual({});
  expect(
    resolveTaskReasoningEffortsFromEnvironment({
      NESTOR_AI_MODEL: "deepseek-v4.1-flash",
    }),
  ).toEqual({
    page_read: "low",
    fit_batch: "medium",
    listing_screen: "low",
  });
  const overrides = {
    NESTOR_AI_PAGE_READ_REASONING_EFFORT: "high",
    NESTOR_AI_RESUME_IMPORT_REASONING_EFFORT: "medium",
    NESTOR_AI_FIT_REASONING_EFFORT: "low",
    NESTOR_AI_LISTING_SCREEN_REASONING_EFFORT: "none",
  };
  for (const model of ["deepseek-v4.1-flash", "muse-ember-1.1-free"])
    expect(
      resolveTaskReasoningEffortsFromEnvironment(overrides, model),
    ).toEqual({
      page_read: "high",
      resume_import: "medium",
      fit_batch: "low",
      listing_screen: "none",
    });
});

test("Muse Ember 1.1 resolves page_read, listing_screen and fit_batch to high while DeepSeek resolves them to low/low/medium", async () => {
  const requests = captureEfforts();
  for (const model of ["muse-ember-1.1-free", "deepseek-v4.1-flash"]) {
    const client = createJobFinderAiClientFromEnvironment(
      createEnvironment({ ...ownerEnvironment, NESTOR_AI_MODEL: model }),
    );
    for (const reasoningTask of [
      "page_read",
      "listing_screen",
      "fit_batch",
      "apply",
    ] as const)
      await client.chatWithTools!(
        [{ role: "user", content: "Synthetic turn" }],
        [],
        { reasoningTask },
      );
    await client.extractJobsFromPage({
      pageText: "Analyst at Northwind",
      pageUrl: "https://jobs.example.test/search",
      pageType: "search_results",
      maxJobs: 5,
    });
  }
  expect(requests.map((request) => request.effort)).toEqual([
    "high",
    "high",
    "high",
    "high",
    "high",
    "low",
    "low",
    "medium",
    "high",
    "low",
  ]);
});

test("right-sizing bulk triage effort never injects task-level max_output_tokens or max_tokens caps (ADR 0079)", async () => {
  const bodies: Record<string, unknown>[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((_url: string | URL | Request, init?: RequestInit) => {
      bodies.push(
        JSON.parse(typeof init?.body === "string" ? init.body : "{}") as Record<
          string,
          unknown
        >,
      );
      return Promise.resolve(
        new Response(
          JSON.stringify({
            choices: [{ message: { content: "{}" }, finish_reason: "stop" }],
          }),
          { headers: { "content-type": "application/json" } },
        ),
      );
    }),
  );

  // Use a model without a published route ceiling so neither max_tokens nor
  // max_output_tokens is sent; the explicit task variables stand in for the
  // DeepSeek defaults, which apply only to DeepSeek models.
  const client = createJobFinderAiClientFromEnvironment(
    createEnvironment({
      ...ownerEnvironment,
      NESTOR_AI_MODEL: "custom-model-no-fixed-limit",
      NESTOR_AI_PAGE_READ_REASONING_EFFORT: "low",
      NESTOR_AI_LISTING_SCREEN_REASONING_EFFORT: "low",
      NESTOR_AI_FIT_REASONING_EFFORT: "medium",
    }),
  );
  for (const reasoningTask of [
    "listing_screen",
    "page_read",
    "fit_batch",
    "apply",
    "resume_writer",
    "listing_read",
  ] as const) {
    await client.chatWithTools!(
      [{ role: "user", content: "Synthetic request" }],
      [],
      { reasoningTask },
    );
  }
  expect(bodies.map((body) => body.reasoning_effort)).toEqual([
    "low",
    "low",
    "medium",
    "high",
    "high",
    "high",
  ]);
  for (const body of bodies) {
    expect(body).not.toHaveProperty("max_tokens");
    expect(body).not.toHaveProperty("max_output_tokens");
  }

  // On configured routes, every task keeps the full model output limit with zero task-level caps.
  bodies.length = 0;
  const configuredClient = createJobFinderAiClientFromEnvironment(
    createEnvironment({
      ...ownerEnvironment,
      NESTOR_AI_MODEL: "deepseek-v4.1-flash",
    }),
  );
  for (const reasoningTask of [
    "listing_screen",
    "page_read",
    "fit_batch",
    "apply",
    "resume_writer",
    "listing_read",
  ] as const) {
    await configuredClient.chatWithTools!(
      [{ role: "user", content: "Synthetic request" }],
      [],
      { reasoningTask },
    );
  }
  expect(bodies.map((body) => body.max_tokens)).toEqual([
    384_000, 384_000, 384_000, 384_000, 384_000, 384_000,
  ]);
});
