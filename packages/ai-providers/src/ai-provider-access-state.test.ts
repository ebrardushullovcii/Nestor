import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { aiRoutingChanged } from "./ai-provider-access-state";
import type { ResolvedAiRouteConfig } from "./route-env";
import {
  AI_ACCESS_MESSAGES,
  AI_MODEL_NOT_CONFIGURED_MESSAGE,
  NO_AI_PROVIDER_REASON,
  aiAccessBlocks,
  aiAccessStatus,
  aiProviderAccessReasonFromMessage,
  checkAiAccessAgain,
  formatRetryAfterDuration,
  getAiProviderAccessFailure,
  isAiProviderAccessMessage,
  isAiProviderRateLimited,
  isAiServiceBusy,
  LONG_RETRY_AFTER_ACCOUNT_PAUSE_MS,
  onAiAccessChange,
  onAiAccessRecheck,
  onAiAccessRefused,
  AI_SERVICE_PAUSED_MESSAGE,
  markAiKeyAsNestors,
  letAiCallsThroughNow,
  resetAiAccessForTests,
} from "./ai-provider-access-failure";
import {
  ModelRequestHttpError,
  ModelRequestTimeoutError,
  performModelRequest,
} from "./model-request-transport";

// A scripted provider: no real service or account is ever called.
const URL = "https://model.example.test/v1/chat/completions";
const TOP_UP =
  "https://model.example.test/console/account-test/billing?credits=1";
const OUT_OF_CREDIT = `Insufficient balance. Top up at ${TOP_UP}.`;

function reply(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}
const answered = () =>
  reply(200, {
    choices: [{ message: { content: "ok" }, finish_reason: "stop" }],
  });

function call(fetchImpl: typeof fetch, key = "scripted-key") {
  return performModelRequest({
    url: URL,
    headers: { Authorization: `Bearer ${key}` },
    body: { model: "scripted", messages: [] },
    apiMode: "chat_completions",
    streaming: false,
    fetchImpl,
    retryBaseDelayMs: 1,
    retryMaxDelayMs: 1,
  });
}

beforeEach(() => resetAiAccessForTests());
afterEach(() => {
  resetAiAccessForTests();
  vi.useRealTimers();
});

describe("an AI account that refuses calls", () => {
  const route = (
    apiKey: string | null,
    model = "scripted",
  ): ResolvedAiRouteConfig => ({
    apiKey,
    baseUrl: "https://model.example.test/v1",
    apiMode: "chat_completions",
    model,
    reasoningEffort: "high",
  });

  test("a late reply from the replaced key cannot block a working replacement or claim it succeeded", async () => {
    let decline!: (response: Response) => void;
    let accept!: (response: Response) => void;
    const declined = call(
      () =>
        new Promise((resolve) => {
          decline = resolve;
        }),
    );
    const accepted = call(
      () =>
        new Promise((resolve) => {
          accept = resolve;
        }),
    );
    const old = { primary: route("scripted-key"), stages: {} };
    const next = { primary: route("replacement"), stages: {} };
    aiRoutingChanged(old, next);
    accept(answered());
    await accepted;
    expect(aiAccessStatus()).toBe("unknown");
    await call(() => Promise.resolve(answered()), "replacement");
    decline(reply(402, { error: { message: OUT_OF_CREDIT } }));
    await expect(declined).rejects.toMatchObject({ status: 402 });
    expect(aiAccessStatus()).toBe("available");
    expect(aiAccessBlocks()).toEqual([]);
    // Reusing the original route in the future still records new refusals.
    aiRoutingChanged(next, old);
    await expect(
      call(() => Promise.resolve(reply(402, { error: { message: OUT_OF_CREDIT } }))),
    ).rejects.toThrow();
    expect(aiAccessStatus()).toBe("blocked");
  });

  test("preserves an account in use by another stage and only asks waiting work on a changed route", async () => {
    const provider = vi.fn<typeof fetch>(() =>
      Promise.resolve(reply(402, { error: { message: OUT_OF_CREDIT } })),
    );
    await expect(call(provider)).rejects.toThrow();
    const writing = vi.fn(() => true);
    const apply = vi.fn(() => true);
    onAiAccessRecheck(writing, ["writing"]);
    onAiAccessRecheck(apply, ["apply"]);
    const original = { primary: route("scripted-key"), stages: {} };
    const split = { ...original, stages: { apply: route("new-key") } };
    aiRoutingChanged(original, split);
    expect(writing).not.toHaveBeenCalled();
    expect(apply).toHaveBeenCalledOnce();
    await call(() => Promise.resolve(answered()), "new-key");
    expect(aiAccessStatus()).toBe("blocked");
    await expect(call(provider)).rejects.toThrow();
    expect(provider).toHaveBeenCalledOnce();
    aiRoutingChanged(split, { primary: route(null), stages: split.stages });
    expect(aiAccessBlocks()).toEqual([]);
    expect(aiAccessStatus()).toBe("unknown");
    expect(writing).not.toHaveBeenCalled();
    expect(apply).toHaveBeenCalledOnce();
  });

  test("using a replacement model on the same key lets a real request through and waits for its answer", async () => {
    const provider = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        reply(404, { error: { message: "Model not found" } }),
      )
      .mockResolvedValueOnce(answered());
    await expect(call(provider)).rejects.toThrow();
    const writing = vi.fn(() => true);
    onAiAccessRecheck(writing, ["writing"]);
    aiRoutingChanged(
      { primary: route("scripted-key"), stages: {} },
      { primary: route("scripted-key", "new-model"), stages: {} },
    );
    expect(writing).toHaveBeenCalledOnce();
    expect(aiAccessStatus()).toBe("blocked");
    await call(provider);
    expect(provider).toHaveBeenCalledTimes(2);
    expect(aiAccessStatus()).toBe("available");
  });

  test.each([0, -60_000])(
    "only a request started after the refusal recovers the account even if the clock moves by %i ms",
    async (offset) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      const outage = Date.parse("2026-12-03T02:22:03.368Z");
      vi.setSystemTime(outage);
      const changes = vi.fn();
      onAiAccessChange(changes);
      let finish!: () => void;
      const held = new Promise<void>((resolve) => {
        finish = resolve;
      });
      const slowFetch = vi.fn<typeof fetch>(async () => {
        await held;
        return answered();
      });
      const inFlight = Array.from({ length: 8 }, () => call(slowFetch));
      expect(slowFetch).toHaveBeenCalledTimes(8);

      vi.setSystemTime(outage);
      const fetchImpl = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(
          reply(402, { error: { message: OUT_OF_CREDIT } }),
        )
        .mockImplementation(() => Promise.resolve(answered()));
      await expect(call(fetchImpl)).rejects.toMatchObject({ status: 402 });
      const blocked = aiAccessBlocks();
      expect(blocked).toEqual([
        expect.objectContaining({ since: new Date(outage).toISOString() }),
      ]);

      vi.setSystemTime(outage + offset);
      finish();
      await Promise.all(inFlight);
      await expect(call(fetchImpl)).rejects.toMatchObject({ status: 402 });
      expect(fetchImpl).toHaveBeenCalledOnce();
      expect(aiAccessBlocks()).toEqual(blocked);
      expect(changes.mock.calls).toEqual([["blocked"]]);

      // A recovery listener immediately resumes work on the original transport.
      let resumed: ReturnType<typeof call> | undefined;
      onAiAccessChange((status) => {
        if (status === "available") resumed = call(fetchImpl);
      });
      await call(slowFetch);
      await expect(resumed).resolves.toBeTruthy();
      expect(fetchImpl).toHaveBeenCalledTimes(2);
      expect(aiAccessBlocks()).toEqual([]);
      expect(changes.mock.calls).toEqual([["blocked"], ["available"]]);
    },
  );

  test.each(["manual recheck", "cooldown expiry"])(
    "a fresh refusal after %s supersedes earlier requests but a cached refusal does not",
    async (mode) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      const refuse = () => reply(402, { error: { message: OUT_OF_CREDIT } });
      const provider = vi.fn<typeof fetch>(() => Promise.resolve(refuse()));
      await expect(call(provider)).rejects.toMatchObject({ status: 402 });
      const [initial] = aiAccessBlocks();
      if (mode === "manual recheck") letAiCallsThroughNow();
      else vi.setSystemTime(Date.now() + 6 * 60_000);
      let finish!: () => void;
      const probe = () =>
        new Promise<Response>((resolve) => {
          finish = () => resolve(answered());
        });
      const earlier = call(probe);
      await expect(call(provider)).rejects.toMatchObject({ status: 402 });
      expect(provider).toHaveBeenCalledTimes(2);
      finish();
      await earlier;
      expect(aiAccessBlocks()).toEqual([initial]);
      const later = call(probe);
      await expect(call(provider)).rejects.toMatchObject({ status: 402 });
      expect(provider).toHaveBeenCalledTimes(2);
      finish();
      await later;
      expect(aiAccessStatus()).toBe("available");
    },
  );

  test("a 402 with the provider's words reaches the person once, with its top-up link, and clears when a call goes through", async () => {
    const changes: string[] = [];
    const refusals: string[] = [];
    onAiAccessChange((status) => changes.push(status));
    onAiAccessRefused((block) => refusals.push(block.reason));
    const fetchImpl = vi.fn<typeof fetch>(() =>
      Promise.resolve(reply(402, { error: { message: OUT_OF_CREDIT } })),
    );

    const failure = await call(fetchImpl).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ModelRequestHttpError);
    expect(getAiProviderAccessFailure(failure)).toEqual({
      reason: "funding",
      owner: "person",
      message: AI_ACCESS_MESSAGES.funding,
      providerMessage: OUT_OF_CREDIT,
      actionUrl: TOP_UP,
    });
    expect(aiAccessStatus()).toBe("blocked");
    expect(aiAccessBlocks()).toEqual([
      expect.objectContaining({
        provider: "https://model.example.test",
        reason: "funding",
        providerMessage: OUT_OF_CREDIT,
        actionUrl: TOP_UP,
      }),
    ]);
    // The key never appears in what the person or the renderer sees.
    expect(JSON.stringify(aiAccessBlocks())).not.toContain("scripted-key");

    // Later calls in the transport's pause are refused without reaching the
    // service, and the person's item is not raised again.
    await expect(call(fetchImpl)).rejects.toThrow(OUT_OF_CREDIT);
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(aiAccessBlocks()).toHaveLength(1);
    expect(changes).toEqual(["blocked"]);
    expect(refusals).toEqual(["funding", "funding"]);

    // The person topped up and says so: the waiting work's check goes now.
    fetchImpl.mockImplementation(() => Promise.resolve(answered()));
    const check = vi.fn(() => {
      void call(fetchImpl);
      return true;
    });
    onAiAccessRecheck(check);
    expect(checkAiAccessAgain()).toBe(true);
    await vi.waitFor(() => expect(aiAccessStatus()).toBe("available"));
    expect(aiAccessBlocks()).toEqual([]);
    expect(changes).toEqual(["blocked", "available"]);
  });

  test.each([
    [401, "authentication", "Invalid API key."],
    [403, "permission", "This key has no access to model scripted."],
  ] as const)(
    "a %i says its own plain step and keeps the provider's words",
    async (status, reason, words) => {
      const fetchImpl = vi.fn<typeof fetch>(() =>
        Promise.resolve(reply(status, { error: { message: words } })),
      );
      const failure = await call(fetchImpl).catch((error: unknown) => error);
      expect(getAiProviderAccessFailure(failure)).toEqual({
        reason,
        owner: "person",
        message: AI_ACCESS_MESSAGES[reason],
        providerMessage: words,
        actionUrl: null,
      });
      expect(AI_ACCESS_MESSAGES[reason]).not.toBe(AI_ACCESS_MESSAGES.funding);
      expect(aiAccessBlocks()).toEqual([
        expect.objectContaining({ reason, providerMessage: words }),
      ]);
    },
  );

  test("an ordinary outage or timeout stays a retry and never becomes an account step", async () => {
    const refusals = vi.fn();
    onAiAccessRefused(refusals);
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(reply(503, { error: { message: "Overloaded" } }))
      .mockResolvedValueOnce(answered());
    await expect(call(fetchImpl)).resolves.toBeTruthy();
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(refusals).not.toHaveBeenCalled();
    expect(aiAccessBlocks()).toEqual([]);
    expect(aiAccessStatus()).toBe("available");

    for (const error of [
      new ModelRequestHttpError("Overloaded", 503, null),
      new ModelRequestHttpError("Too many requests", 429, 1_000),
      new ModelRequestTimeoutError("idle", 180_000),
    ]) {
      expect(getAiProviderAccessFailure(error)).toBeNull();
      expect(isAiServiceBusy(error)).toBe(true);
    }
  });

  test("an OpenAI-style quota refusal sent as 429 is out of credit, not a busy service", () => {
    const quota = new ModelRequestHttpError(
      "[insufficient_quota] You exceeded your current quota.",
      429,
      null,
    );
    expect(getAiProviderAccessFailure(quota)).toMatchObject({
      reason: "funding",
      providerMessage: "You exceeded your current quota.",
    });
    expect(isAiServiceBusy(quota)).toBe(false);
  });

  test("usage limit refusals and >=30m Retry-After 429s classify as funding with formatted reset duration", () => {
    expect(formatRetryAfterDuration(423_090_000)).toBe("4d 21h");
    expect(formatRetryAfterDuration(7_200_000)).toBe("2h");
    expect(formatRetryAfterDuration(5_400_000)).toBe("1h 30m");
    expect(formatRetryAfterDuration(LONG_RETRY_AFTER_ACCOUNT_PAUSE_MS)).toBe(
      "30m",
    );

    const goUsage = new ModelRequestHttpError(
      "[GoUsageLimitError] Plan usage limit reached (weekly, resets in 4d 21h).",
      429,
      423_090_000,
    );
    expect(getAiProviderAccessFailure(goUsage)).toMatchObject({
      reason: "funding",
      providerMessage: "Plan usage limit reached (weekly, resets in 4d 21h).",
    });
    expect(isAiServiceBusy(goUsage)).toBe(false);
    expect(isAiProviderRateLimited(goUsage)).toBe(false);

    const emptyLong429 = new ModelRequestHttpError(
      "Model request failed with status 429",
      429,
      423_090_000,
    );
    expect(getAiProviderAccessFailure(emptyLong429)).toMatchObject({
      reason: "funding",
      providerMessage:
        "AI provider usage limit reached — resets in 4d 21h. Update your AI plan or switch models in Settings > AI.",
    });

    const short429 = new ModelRequestHttpError(
      "Too many requests",
      429,
      60_000,
    );
    expect(getAiProviderAccessFailure(short429)).toBeNull();
    expect(isAiServiceBusy(short429)).toBe(true);
    expect(isAiProviderRateLimited(short429)).toBe(true);
  });

  test("Nestor's own bundled key out of credit asks nothing of the person: it says the AI is paused and shows none of the account's words or links", async () => {
    markAiKeyAsNestors("nestor-bundled-key");
    const fetchImpl = vi.fn<typeof fetch>(() =>
      Promise.resolve(reply(402, { error: { message: OUT_OF_CREDIT } })),
    );
    const failure = await call(fetchImpl, "nestor-bundled-key").catch(
      (error: unknown) => error,
    );
    expect(getAiProviderAccessFailure(failure)).toEqual({
      reason: "funding",
      owner: "nestor",
      message: AI_SERVICE_PAUSED_MESSAGE,
      providerMessage: null,
      actionUrl: null,
    });
    expect(aiAccessStatus()).toBe("blocked");
    expect(aiAccessBlocks()).toEqual([
      expect.objectContaining({
        owner: "nestor",
        message: AI_SERVICE_PAUSED_MESSAGE,
        providerMessage: null,
        actionUrl: null,
      }),
    ]);
    expect(JSON.stringify(aiAccessBlocks())).not.toContain("account-test");
    // Work recorded with the paused sentence waits on the account too.
    expect(isAiProviderAccessMessage(AI_SERVICE_PAUSED_MESSAGE)).toBe(true);
    // A cached refusal in the transport's pause keeps the owner.
    expect(
      getAiProviderAccessFailure(
        await call(fetchImpl, "nestor-bundled-key").catch(
          (error: unknown) => error,
        ),
      )?.owner,
    ).toBe("nestor");
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  test("an empty balance sent as 401 is the top-up, not a key to fix", () => {
    expect(
      getAiProviderAccessFailure(
        new ModelRequestHttpError(OUT_OF_CREDIT, 401, null),
      ),
    ).toMatchObject({ reason: "funding", actionUrl: TOP_UP });
  });

  test("a service that sent no words gives the plain step alone", () => {
    expect(
      getAiProviderAccessFailure(
        new ModelRequestHttpError(
          "Model request failed with status 402",
          402,
          null,
        ),
      ),
    ).toMatchObject({ providerMessage: null, actionUrl: null });
  });

  test("while it refuses, the waiting work is checked once the transport's pause ends", async () => {
    vi.useFakeTimers();
    const fetchImpl = vi.fn<typeof fetch>(() =>
      Promise.resolve(reply(402, { error: { message: OUT_OF_CREDIT } })),
    );
    await call(fetchImpl).catch(() => undefined);
    const check = vi.fn(() => true);
    const second = vi.fn(() => true);
    onAiAccessRecheck(check);
    onAiAccessRecheck(second);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(check).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_000);
    // One item of waiting work is the check; the next waits for its answer.
    expect(check).toHaveBeenCalledOnce();
    expect(second).not.toHaveBeenCalled();
  });

  test("work recorded with this or the earlier refusal sentence is recognized as waiting on the account", () => {
    for (const message of Object.values(AI_ACCESS_MESSAGES)) {
      expect(isAiProviderAccessMessage(message)).toBe(true);
      expect(
        isAiProviderAccessMessage(
          `The resume could not be written: ${message}`,
        ),
      ).toBe(true);
    }
    expect(
      isAiProviderAccessMessage(
        `The resume could not be written: ${AI_SERVICE_PAUSED_MESSAGE}`,
      ),
    ).toBe(true);
    expect(
      isAiProviderAccessMessage(
        "The AI service is unavailable right now. Nothing was changed. Try again after the service is restored.",
      ),
    ).toBe(true);
    expect(
      isAiProviderAccessMessage(
        "The resume could not be written: The AI service is unavailable right now. Nothing was changed. Try again after the service is restored.",
      ),
    ).toBe(true);
    expect(isAiProviderAccessMessage("The model returned nothing.")).toBe(
      false,
    );
    expect(
      isAiProviderAccessMessage(
        "The resume could not be written: The model returned nothing.",
      ),
    ).toBe(false);
    expect(isAiProviderAccessMessage(null)).toBe(false);

    expect(isAiProviderAccessMessage(AI_MODEL_NOT_CONFIGURED_MESSAGE)).toBe(
      true,
    );
    expect(isAiProviderAccessMessage(NO_AI_PROVIDER_REASON)).toBe(true);
    expect(
      isAiProviderAccessMessage(
        `The resume could not be written: ${NO_AI_PROVIDER_REASON}`,
      ),
    ).toBe(true);
    expect(aiProviderAccessReasonFromMessage(AI_ACCESS_MESSAGES.funding)).toBe(
      "funding",
    );
    expect(
      aiProviderAccessReasonFromMessage(AI_ACCESS_MESSAGES.authentication),
    ).toBe("authentication");
    expect(
      aiProviderAccessReasonFromMessage(AI_ACCESS_MESSAGES.permission),
    ).toBe("permission");
    expect(aiProviderAccessReasonFromMessage(AI_ACCESS_MESSAGES.route)).toBe(
      "route",
    );
    expect(
      aiProviderAccessReasonFromMessage(AI_MODEL_NOT_CONFIGURED_MESSAGE),
    ).toBe("route");
    expect(aiProviderAccessReasonFromMessage(NO_AI_PROVIDER_REASON)).toBe(
      "route",
    );
    expect(
      aiProviderAccessReasonFromMessage(AI_SERVICE_PAUSED_MESSAGE),
    ).toBeUndefined();
    expect(
      aiProviderAccessReasonFromMessage("The model returned nothing."),
    ).toBeUndefined();
  });
});
