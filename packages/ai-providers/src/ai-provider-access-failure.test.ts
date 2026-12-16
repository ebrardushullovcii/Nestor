import { beforeEach, describe, expect, test, vi } from "vitest";
import { AgentTaskNonRetryableProviderError } from "@nestor/agent-runtime";
import {
  AI_ACCESS_MESSAGES,
  AI_MODEL_NOT_CONFIGURED_MESSAGE,
  AiProviderNotConfiguredError,
  NO_AI_PROVIDER_REASON,
  aiAccessBlocks,
  aiAccessNeedsYouBlocks,
  aiAccessStatus,
  getAiProviderAccessFailure,
  isAiServiceBusy,
  onAiAccessRefused,
  getRejectedModelRequest,
  isAiProviderRateLimited,
  resetAiAccessForTests,
} from "./ai-provider-access-failure";
import { createDynamicStageRoutedJobFinderAiClient } from "./stage-routed-client";
import {
  ModelRequestHttpError,
  ModelRequestTimeoutError,
  resetModelCredentialRejections,
} from "./model-request-transport";

beforeEach(() => {
  resetModelCredentialRejections();
  resetAiAccessForTests();
});
import { createJobFinderAiClientFromEnvironment } from "./openai-compatible";
import {
  createEnvironment,
  createJobPosting,
  createPreferences,
  createProfile,
  createSettings,
} from "./test-fixtures";

describe("AI provider access failures", () => {
  test.each([400, 413, 415, 422])(
    "classifies provider HTTP%i as a rejected Nestor request",
    (status) => {
      const rejected = new ModelRequestHttpError(
        "Provider error",
        status,
        null,
      );
      expect(
        getRejectedModelRequest(new Error("wrapped", { cause: rejected })),
      ).toBe(rejected);
    },
  );

  test.each([
    "Invalid request body",
    "Request is invalid",
    "invalid_request_error",
    "INVALID_ARGUMENT",
    "Malformed JSON",
    "Request validation failed",
  ])(
    "uses explicit request diagnostics on other 4xx responses: %s",
    (message) => {
      const error = new ModelRequestHttpError(message, 424, null);
      expect(getRejectedModelRequest(error)).toBe(error);
    },
  );

  test("leaves account, rate, route and transient errors in their existing flows", () => {
    for (const status of [401, 402, 403, 404, 408, 409, 425, 429, 500, 503])
      expect(
        getRejectedModelRequest(
          new ModelRequestHttpError("Invalid request", status, null),
        ),
      ).toBeNull();
    expect(
      getRejectedModelRequest(
        new ModelRequestHttpError("Resource gone", 410, null),
      ),
    ).toBeNull();
    expect(
      getRejectedModelRequest(
        Object.assign(new Error("Website error"), { status: 400 }),
      ),
    ).toBeNull();
  });
  test.each([
    [402, "funding"],
    [401, "authentication"],
    [403, "permission"],
  ] as const)(
    "recognizes a structured AI provider %i, says the person's step plainly and keeps the provider's words apart",
    (status, reason) => {
      const failure = getAiProviderAccessFailure(
        new ModelRequestHttpError("PROVIDER_WORDS", status, null),
      );
      expect(failure?.reason).toBe(reason);
      expect(failure?.message).toBe(AI_ACCESS_MESSAGES[reason]);
      expect(failure?.message).toContain("nothing was changed");
      expect(failure?.message).toContain("Needs you");
      expect(failure?.message).not.toContain("PROVIDER_WORDS");
      expect(failure?.providerMessage).toBe("PROVIDER_WORDS");
    },
  );

  test("finds insufficient funds through the actual agent wrapper and resume cause chain", () => {
    const provider = new ModelRequestHttpError(
      "Insufficient account funds",
      402,
      null,
    );
    const agent = new AgentTaskNonRetryableProviderError(
      "Provider request failed",
      { cause: provider },
    );
    const resume = new Error("The AI could not write this resume", {
      cause: agent,
    });
    expect(getAiProviderAccessFailure(resume)).toMatchObject({
      reason: "funding",
    });
  });

  test("does not identify website failures or forged status/name/message fields as provider access failures", () => {
    const website = Object.assign(
      new Error("Employer website rejected access"),
      { status: 403 },
    );
    const forged = Object.assign(new Error("Insufficient account funds"), {
      status: 402,
      name: "ModelRequestHttpError",
    });
    for (const error of [
      website,
      forged,
      { status: 401 },
      "Insufficient account funds",
      new Error("Research fetch failed with403"),
      new Error("Wrapped site failure", { cause: website }),
    ]) {
      expect(getAiProviderAccessFailure(error)).toBeNull();
    }
  });

  test.each([400, 408, 409, 425, 429, 500, 503])(
    "does not turn provider HTTP%i into an access failure",
    (status) => {
      expect(
        getAiProviderAccessFailure(
          new ModelRequestHttpError("Insufficient account funds", status, null),
        ),
      ).toBeNull();
    },
  );

  test("handles cyclic, overly deep and unreadable cause chains without throwing", () => {
    const cycle = new Error("Cycle");
    Object.defineProperty(cycle, "cause", { value: cycle });
    expect(getAiProviderAccessFailure(cycle)).toBeNull();
    let deep: Error = new ModelRequestHttpError(
      "Insufficient account funds",
      402,
      null,
    );
    for (let index = 0; index < 20; index += 1)
      deep = new Error("Wrapper", { cause: deep });
    expect(getAiProviderAccessFailure(deep)).toBeNull();
    const unreadable = new Error("Unreadable cause");
    Object.defineProperty(unreadable, "cause", {
      get() {
        throw new Error("Cannot read cause");
      },
    });
    expect(getAiProviderAccessFailure(unreadable)).toBeNull();
  });

  test.each([401, 402, 403])(
    "finds a provider %i among aggregated Fit failures",
    (status) => {
      const provider = new ModelRequestHttpError(
        "Access refused",
        status,
        null,
      );
      const batch = new AggregateError([], "Incomplete Fit batch");
      batch.errors.push(
        batch,
        new Error("Malformed judgment"),
        new Error("Repair failed", {
          cause: new AggregateError([provider]),
        }),
      );
      expect(
        getAiProviderAccessFailure(new Error("Fit failed", { cause: batch })),
      ).toEqual(getAiProviderAccessFailure(provider));
    },
  );

  test("keeps timeouts separate from provider access failures", () => {
    const timeout = new ModelRequestTimeoutError("total", 600_000);
    expect(
      getAiProviderAccessFailure(
        new Error("Wrapped timeout", { cause: timeout }),
      ),
    ).toBeNull();
  });

  test("the configured resume path reports insufficient funds and preserves the structured provider cause", async () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            error: { message: "Insufficient account funds" },
          }),
          { status: 402, headers: { "content-type": "application/json" } },
        ),
      ),
    );
    const logging = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    try {
      const client =
        createJobFinderAiClientFromEnvironment(createEnvironment());
      const failure = await client
        .createResumeDraft({
          profile: createProfile(),
          searchPreferences: createPreferences(),
          settings: createSettings(),
          job: createJobPosting(),
          resumeText: "Synthetic selected base resume",
        })
        .catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(Error);
      if (!(failure instanceof Error))
        throw new Error("Expected the resume request to fail");
      expect(failure.message).toBe(
        getAiProviderAccessFailure(failure)?.message,
      );
      expect(getAiProviderAccessFailure(failure)?.reason).toBe("funding");
      expect(failure.cause).toBeInstanceOf(AgentTaskNonRetryableProviderError);
      if (!(failure.cause instanceof Error))
        throw new Error("Expected the agent error cause");
      expect(failure.cause.cause).toBeInstanceOf(ModelRequestHttpError);
      expect(fetch).toHaveBeenCalledTimes(1);
    } finally {
      fetch.mockRestore();
      logging.mockRestore();
    }
  });

  test("the configured resume path retains its normal timeout message", async () => {
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new ModelRequestTimeoutError("total", 600_000));
    const logging = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    try {
      const client =
        createJobFinderAiClientFromEnvironment(createEnvironment());
      const failure = await client
        .createResumeDraft({
          profile: createProfile(),
          searchPreferences: createPreferences(),
          settings: createSettings(),
          job: createJobPosting(),
          resumeText: "Synthetic selected base resume",
        })
        .catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(Error);
      if (!(failure instanceof Error))
        throw new Error("Expected a timeout failure");
      expect(failure.message).toBe(
        "The AI could not write this resume in time, so nothing was changed. Try again.",
      );
      expect(getAiProviderAccessFailure(failure)).toBeNull();
      expect(failure.cause).toBeInstanceOf(AgentTaskNonRetryableProviderError);
      expect(fetch).toHaveBeenCalledTimes(1);
    } finally {
      fetch.mockRestore();
      logging.mockRestore();
    }
  });
});

describe("AI provider rate limits", () => {
  test("recognizes a 429 through wrapping errors and nothing else", () => {
    const limited = new ModelRequestHttpError("Too many requests", 429, 2_000);
    expect(isAiProviderRateLimited(limited)).toBe(true);
    expect(
      isAiProviderRateLimited(
        new Error("Resume writing failed", { cause: limited }),
      ),
    ).toBe(true);
    expect(
      isAiProviderRateLimited(new ModelRequestHttpError("Down", 503, null)),
    ).toBe(false);
    expect(isAiProviderRateLimited(new Error("429 Too Many Requests"))).toBe(
      false,
    );
    expect(isAiProviderRateLimited("429")).toBe(false);
  });
});

test("a request the service never finished answering counts as busy, not failed", async () => {
  const { ModelRequestTimeoutError } =
    await import("./model-request-transport");
  const { isAiServiceBusy } = await import("./ai-provider-access-failure");
  const wrapped = new Error("The AI could not write this resume in time.", {
    cause: new ModelRequestTimeoutError("total", 300_000),
  });
  expect(isAiServiceBusy(wrapped)).toBe(true);
  expect(isAiServiceBusy(new Error("Model returned a non-JSON response"))).toBe(
    false,
  );
});

test.each([
  [404, "Model muse-ember-1.1-free not found"],
  [400, "Upstream request failed: Model is unavailable."],
] as const)("an unavailable route (HTTP %i) parks work once with a Settings > AI message, never loops and never becomes a Needs you step", async (status, message) => {
  const fetchMock = vi.fn(() =>
    Promise.resolve(
      new Response(
        JSON.stringify({
          error: {
            message,
          },
        }),
        { status, headers: { "content-type": "application/json" } },
      ),
    ),
  );
  vi.stubGlobal("fetch", fetchMock);
  const refused: string[] = [];
  const unsubscribe = onAiAccessRefused((block) => refused.push(block.reason));
  try {
    const client = createJobFinderAiClientFromEnvironment(
      createEnvironment({
        NESTOR_AI_MODEL: "muse-ember-1.1-free",
        NESTOR_AI_API_MODE: "responses",
        NESTOR_AI_STREAMING: "false",
      }),
    );
    const turn = () =>
      client.chatWithTools!([{ role: "user", content: "Synthetic" }], [], {
        reasoningTask: "apply",
      });
    const error: unknown = await turn().catch((caught: unknown) => caught);
    // One request: an unavailable route is not retried.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const failure = getAiProviderAccessFailure(error);
    expect(failure).toMatchObject({ reason: "route", owner: "person" });
    expect(failure?.message).toBe(AI_ACCESS_MESSAGES.route);
    expect(failure?.message).toContain("Settings > AI");
    expect(failure?.message).not.toContain("Needs you");
    expect(failure?.providerMessage).toContain(message);
    // Queued work waits on the refusal: Daily run pauses, applications park.
    expect(aiAccessStatus()).toBe("blocked");
    expect(refused).toEqual(["route"]);
    expect(aiAccessBlocks()).toHaveLength(1);
    expect(aiAccessNeedsYouBlocks()).toEqual([]);

    // The next queued call answers from the pause instead of asking again.
    const again: unknown = await turn().catch((caught: unknown) => caught);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(getAiProviderAccessFailure(again)?.reason).toBe("route");
  } finally {
    unsubscribe();
    vi.unstubAllGlobals();
  }
});

test("an unconfigured model maps structurally to a Settings > AI route failure without claiming HTTP 404 or using string guesses", async () => {
  const unconfigured = createJobFinderAiClientFromEnvironment({});
  const draftError: unknown = await unconfigured
    .createResumeDraft({
      profile: createProfile(),
      searchPreferences: createPreferences(),
      settings: createSettings(),
      job: createJobPosting(),
      resumeText: "Synthetic selected base resume",
    })
    .catch((error: unknown) => error);
  expect(draftError).toBeInstanceOf(AiProviderNotConfiguredError);
  expect((draftError as Error).message).toBe(NO_AI_PROVIDER_REASON);

  const failure = getAiProviderAccessFailure(draftError);
  expect(failure).toEqual({
    reason: "route",
    owner: "person",
    message: AI_MODEL_NOT_CONFIGURED_MESSAGE,
    providerMessage: null,
    actionUrl: null,
  });
  expect(failure?.message).toContain("Settings > AI");
  expect(failure?.message).not.toContain("HTTP 404");
  expect(failure?.message).not.toContain("Needs you");
  expect(isAiServiceBusy(draftError)).toBe(false);
  expect(isAiProviderRateLimited(draftError)).toBe(false);
  expect(aiAccessStatus()).toBe("unknown");

  // Works through wrapping errors and AggregateError, never via a plain forged Error.
  expect(
    getAiProviderAccessFailure(new Error("Wrapped", { cause: draftError })),
  ).toEqual(failure);
  expect(
    getAiProviderAccessFailure(new AggregateError([draftError], "Batch")),
  ).toEqual(failure);
  expect(
    getAiProviderAccessFailure(new Error(NO_AI_PROVIDER_REASON)),
  ).toBeNull();

  // Stage-routed chatWithTools on an unconfigured client also throws AiProviderNotConfiguredError.
  const routed = createDynamicStageRoutedJobFinderAiClient(() => ({
    fingerprint: "unconfigured",
    useLegacyEnvClient: false,
    baseEnv: {},
    primary: {
      apiKey: "",
      baseUrl: "https://opencode.ai/zen/go/v1",
      apiMode: "chat_completions",
      model: "deepseek-v4.1-flash",
      reasoningEffort: "high",
    },
    stages: {},
  }));
  const toolError: unknown = await routed
    .chatWithTools!([{ role: "user", content: "Synthetic" }], [], {
      reasoningTask: "listing_read",
    })
    .catch((error: unknown) => error);
  expect(toolError).toBeInstanceOf(AiProviderNotConfiguredError);
  expect(getAiProviderAccessFailure(toolError)).toEqual(failure);
});
