import {
  createOpenAiCompatibleJobFinderAiClient,
  resetAiAccessForTests,
} from "@nestor/ai-providers";
import {
  buildApplyFormObservation,
  runApplyAgent,
  type ApplyAgentConfig,
  type ApplyPageHands,
} from "@nestor/browser-agent";
import {
  CandidateProfileSchema,
  type ApplicationAttemptProgress,
  type RawApplyControl,
  type RawApplyPage,
} from "@nestor/contracts";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

beforeEach(() => {
  resetAiAccessForTests();
  vi.useFakeTimers();
  vi.spyOn(Math, "random").mockReturnValue(0);
});

afterEach(() => {
  resetAiAccessForTests();
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function nameControl(value = ""): RawApplyControl {
  return {
    index: 0,
    tagName: "input",
    inputType: "text",
    role: "",
    id: "full_name",
    name: "full_name",
    label: "Full name",
    groupLabel: "",
    placeholder: "",
    autocomplete: "",
    required: true,
    invalid: false,
    validationMessage: "",
    disabled: false,
    readOnly: false,
    visible: true,
    value,
    checked: false,
    multiple: false,
    options: [],
    selectedOptionLabel: "",
  };
}

function makePage(id: string): RawApplyPage {
  return {
    url: `https://apply-${id}.example.test/form`,
    title: `Apply ${id}`,
    bodyText: "Complete the application form.",
    controls: [nameControl()],
    actions: [
      {
        index: 0,
        label: "Submit application",
        visible: true,
        disabled: false,
      },
    ],
    links: [],
    headings: [],
    clickables: [],
    openedTabs: [],
    loading: false,
    validationErrors: [],
    stepLabel: null,
  };
}

function makeHands(source: RawApplyPage, onFill?: (value: string) => void): ApplyPageHands {
  const pageUrl = source.url ?? "";
  return {
    observe: () =>
      Promise.resolve(
        buildApplyFormObservation(source, "2026-12-15T00:00:00.000Z"),
      ),
    navigate: () => Promise.resolve({ ok: true, url: pageUrl }),
    clickElement: () => Promise.resolve({ ok: true, observedValue: "clicked" }),
    scroll: () => Promise.resolve({ ok: true, observedValue: "down" }),
    wait: () => Promise.resolve(),
    goBack: () => Promise.resolve({ ok: true, url: pageUrl }),
    readText: () => Promise.resolve(source.bodyText),
    fillText: (ref, value) => {
      const control = source.controls.find(
        (entry) => (entry.ref ?? `c${entry.index}`) === ref,
      );
      if (!control) {
        return Promise.resolve({
          ok: false,
          error: "Stale control; observe again.",
        });
      }
      control.value = value;
      onFill?.(value);
      return Promise.resolve({ ok: true, observedValue: value });
    },
    chooseOption: (_ref, option) =>
      Promise.resolve({ ok: true, observedValue: option }),
    setToggle: () => Promise.resolve({ ok: true, observedValue: "checked" }),
    uploadFile: (_ref, file) =>
      Promise.resolve({ ok: true, observedValue: file.name }),
    clickAction: () => Promise.resolve({ ok: true, observedValue: "clicked" }),
    followLink: () => Promise.resolve({ ok: true, url: pageUrl }),
  };
}

function makeConfig(
  id: string,
  source: RawApplyPage,
  overrides: Partial<ApplyAgentConfig> = {},
  onFill?: (value: string) => void,
): ApplyAgentConfig {
  return {
    hands: makeHands(source, onFill),
    authority: {
      mode: "prepare_only",
      submitAuthorized: false,
      preApprovedAttestationKinds: [],
      salaryDisclosure: "pause_for_user",
      allowedOrigins: [],
    },
    sources: {
      profile: CandidateProfileSchema.parse({
        id: "candidate_synthetic",
        firstName: "Robin",
        lastName: "Ashford",
        fullName: "Robin Ashford",
        headline: "Platform engineer",
        summary: "Builds dependable internal tools.",
        currentLocation: "Manchester",
        workEligibility: {
          authorizedWorkCountries: ["United Kingdom"],
        },
        yearsExperience: 8,
        baseResume: {
          id: "resume_synthetic",
          fileName: "resume.txt",
          uploadedAt: "2026-09-01T09:00:00.000Z",
          textContent: "8 years of platform engineering.",
          textUpdatedAt: "2026-09-01T09:00:00.000Z",
          extractionStatus: "ready",
        },
      }),
      resumeText: null,
      posting: {
        title: "Platform Engineer",
        company: `Employer ${id}`,
        location: "Manchester",
        description: "Own the internal platform.",
      },
      reusableAnswers: [],
      documents: [],
    },
    application: {
      jobId: `job_${id}`,
      applicationId: `application_${id}`,
      startingUrl: source.url ?? "",
    },
    siteLabel: `Employer ${id}`,
    now: () => new Date(),
    intermediateWritesAuthorized: true,
    ...overrides,
  };
}

function toolReply(
  id: string,
  name: string,
  args: Record<string, unknown>,
): Response {
  return new Response(
    JSON.stringify({
      choices: [
        {
          message: {
            tool_calls: [
              {
                id,
                type: "function",
                function: { name, arguments: JSON.stringify(args) },
              },
            ],
          },
          finish_reason: "tool_calls",
        },
      ],
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

function jsonError(
  status: number,
  message: string,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify({ error: { message } }), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

function incompleteSse(): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(
        encoder.encode(
          `data: ${JSON.stringify({ choices: [{ delta: { content: "partial" } }] })}\n\n`,
        ),
      );
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

function requestHasToolResult(init?: RequestInit): boolean {
  const raw = typeof init?.body === "string" ? init.body : "{}";
  const body = JSON.parse(raw) as { messages?: Array<{ role?: string }> };
  return (body.messages ?? []).some((message) => message.role === "tool");
}

function makeClient(baseUrl: string) {
  const client = createOpenAiCompatibleJobFinderAiClient({
    baseUrl,
    model: "synthetic-apply-model",
    apiKey: "synthetic-key",
    apiMode: "chat_completions",
    streaming: true,
  });
  return { chatWithTools: client.chatWithTools.bind(client) };
}

describe("Apply retry pacing with a controlled synthetic provider", () => {
  test.each([
    ["Retry-After: 0", { "Retry-After": "0" }],
    ["past HTTP-date Retry-After", { "Retry-After": "Thu, 01 Jan 1970 00:00:00 GMT" }],
  ] as const)(
    "backs off exponentially on repeated %s instead of spinning in a 0ms loop, then recovers",
    async (_label, headers) => {
      let failing = true;
      let calls = 0;
      const callTimes: number[] = [];
      const start = Date.now();
      const fetchImpl = vi.fn((_url: unknown, init?: RequestInit) => {
        calls += 1;
        callTimes.push(Date.now() - start);
        if (failing && calls < 70) {
          return Promise.resolve(
            jsonError(503, "Service temporarily overloaded", headers),
          );
        }
        return Promise.resolve(
          requestHasToolResult(init)
            ? toolReply(`finish_${calls}`, "finish", {
                reason: "Form prepared",
                forPerson: [],
              })
            : toolReply(`type_${calls}`, "type", {
                ref: "c0",
                text: "Robin Ashford",
              }),
        );
      });
      vi.stubGlobal("fetch", fetchImpl);

      const source = makePage("zero-retry");
      const fills: string[] = [];
      const pending = runApplyAgent(
        makeConfig("zero-retry", source, {}, (value) => fills.push(value)),
        makeClient("https://synthetic-zero-retry.example.test/v1"),
      );

      // 30s outage with Retry-After: 0 must NOT spin; attempt 0 retries once,
      // then exponential backoff paces subsequent retries (2s, 4s, 8s, 16s).
      await vi.advanceTimersByTimeAsync(29_999);
      expect(calls).toBeLessThanOrEqual(6);
      expect(callTimes).toEqual([0, 0, 2_000, 6_000, 14_000]);
      expect(fills).toEqual([]);

      failing = false;
      await vi.advanceTimersByTimeAsync(25_000);
      const result = await pending;
      expect(result.outcome).toBe("prepared");
      expect(result.pauses).toEqual([]);
      expect(fills).toEqual(["Robin Ashford"]);
      expect(source.controls[0]?.value).toBe("Robin Ashford");
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  test.each([
    [
      "HTTP 503 outage",
      async () => {
        await new Promise((resolve) => setTimeout(resolve, 50));
        return jsonError(503, "Bad gateway");
      },
    ],
    [
      "incomplete SSE stream outage",
      async () => {
        await new Promise((resolve) => setTimeout(resolve, 50));
        return incompleteSse();
      },
    ],
    [
      "network failure outage",
      async () => {
        await new Promise((resolve) => setTimeout(resolve, 50));
        throw new TypeError("fetch failed");
      },
    ],
  ] as const)(
    "serializes three concurrent Apply attempts during a %s and recovers all three",
    async (label, failResponse) => {
      let failing = true;
      let calls = 0;
      const start = Date.now();
      const failureTimes: number[] = [];
      const fetchImpl = vi.fn(async (_url: unknown, init?: RequestInit) => {
        calls += 1;
        if (failing) {
          failureTimes.push(Date.now() - start);
          return await failResponse();
        }
        return requestHasToolResult(init)
          ? toolReply(`finish_${calls}`, "finish", {
              reason: "Form prepared",
              forPerson: [],
            })
          : toolReply(`type_${calls}`, "type", {
              ref: "c0",
              text: "Robin Ashford",
            });
      });
      vi.stubGlobal("fetch", fetchImpl);

      const url = `https://synthetic-${label.replace(/\W+/gu, "-")}.example.test/v1`;
      const pages = ["703", "704", "705"].map((id) => ({
        id,
        page: makePage(id),
        fills: [] as string[],
      }));
      const runs = pages.map((entry) =>
        runApplyAgent(
          makeConfig(entry.id, entry.page, {}, (value) =>
            entry.fills.push(value),
          ),
          makeClient(url),
        ),
      );

      // During a 60s outage across 3 concurrent Apply runs:
      // wave 0 has the 3 already-in-flight calls, then at most 1 recovery probe
      // per backoff interval (~1s, ~3s, ~7s, ~15s, ~31s, ~51s -> <= 10 total,
      // not 21+ lockstep calls across all 3 runs).
      await vi.advanceTimersByTimeAsync(60_000);
      expect(failureTimes.length).toBeLessThanOrEqual(10);
      const probeGaps = failureTimes
        .slice(3)
        .map((time, index) => time - failureTimes[index + 2]!);
      expect(probeGaps.length).toBeGreaterThanOrEqual(5);
      expect(probeGaps[0]).toBeGreaterThanOrEqual(1_000);
      expect(probeGaps[1]).toBeGreaterThanOrEqual(2_000);
      expect(probeGaps[2]).toBeGreaterThanOrEqual(4_000);
      expect(probeGaps[3]).toBeGreaterThanOrEqual(8_000);
      expect(probeGaps[4]).toBeGreaterThanOrEqual(16_000);
      for (const entry of pages) {
        expect(entry.fills).toEqual([]);
      }

      // Provider recovers -> all 3 concurrent Apply runs finish cleanly.
      failing = false;
      // Allow the outstanding sustained-outage probe to wake, then
      // exercise every queued caller against the recovered provider.
      await vi.advanceTimersByTimeAsync(121_000);
      const results = await Promise.all(runs);
      for (let index = 0; index < results.length; index += 1) {
        expect(results[index]?.outcome).toBe("prepared");
        expect(results[index]?.pauses).toEqual([]);
        expect(pages[index]?.fills).toEqual(["Robin Ashford"]);
        expect(pages[index]?.page.controls[0]?.value).toBe("Robin Ashford");
      }
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  test("Stop cancels a backing-off Apply run immediately without starving a peer waiting on the same route", async () => {
    let failing = true;
    let calls = 0;
    const fetchImpl = vi.fn((_url: unknown, init?: RequestInit) => {
      calls += 1;
      if (failing) {
        return Promise.resolve(jsonError(503, "Upstream unavailable"));
      }
      return Promise.resolve(
        requestHasToolResult(init)
          ? toolReply(`finish_${calls}`, "finish", {
              reason: "Form prepared",
              forPerson: [],
            })
          : toolReply(`type_${calls}`, "type", {
              ref: "c0",
              text: "Robin Ashford",
            }),
      );
    });
    vi.stubGlobal("fetch", fetchImpl);

    const url = "https://synthetic-stop-peer.example.test/v1";
    const stop1 = new AbortController();
    const page1 = makePage("stop1");
    const page2 = makePage("stop2");
    const fills2: string[] = [];

    const run1 = runApplyAgent(
      makeConfig("stop1", page1, { signal: stop1.signal }),
      makeClient(url),
    );
    const run2 = runApplyAgent(
      makeConfig("stop2", page2, {}, (value) => fills2.push(value)),
      makeClient(url),
    );

    // Let wave 0 fail and both enter backoff/wait.
    await vi.advanceTimersByTimeAsync(100);
    const callsBeforeStop = calls;
    stop1.abort();
    const result1 = await run1;
    expect(result1.outcome).toBe("interrupted");
    expect(calls).toBe(callsBeforeStop);

    // Provider recovers -> peer run2 completes without being starved.
    failing = false;
    await vi.advanceTimersByTimeAsync(5_000);
    const result2 = await run2;
    expect(result2.outcome).toBe("prepared");
    expect(fills2).toEqual(["Robin Ashford"]);
    expect(vi.getTimerCount()).toBe(0);
  });

  test("preserves already-filled fields across a mid-run provider outage on both recovery and Stop", async () => {
    // Subcase A: Recovery preserves turn-1 work without replaying it.
    {
      let turn2FailuresRemaining = 3;
      let calls = 0;
      const fetchImpl = vi.fn((_url: unknown, init?: RequestInit) => {
        calls += 1;
        if (!requestHasToolResult(init)) {
          return Promise.resolve(
            toolReply(`type_${calls}`, "type", {
              ref: "c0",
              text: "Robin Ashford",
            }),
          );
        }
        if (turn2FailuresRemaining > 0) {
          turn2FailuresRemaining -= 1;
          return Promise.resolve(jsonError(503, "Temporary outage"));
        }
        return Promise.resolve(
          toolReply(`finish_${calls}`, "finish", {
            reason: "Form prepared after recovery",
            forPerson: [],
          }),
        );
      });
      vi.stubGlobal("fetch", fetchImpl);

      const source = makePage("preserve-recover");
      const fills: string[] = [];
      const savedProgress: ApplicationAttemptProgress[] = [];
      const pending = runApplyAgent(
        makeConfig(
          "preserve-recover",
          source,
          { saveAttemptProgress: (progress) => savedProgress.push(progress) },
          (value) => fills.push(value),
        ),
        makeClient("https://synthetic-preserve-recover.example.test/v1"),
      );

      await vi.advanceTimersByTimeAsync(20_000);
      const result = await pending;
      expect(result.outcome).toBe("prepared");
      expect(fills).toEqual(["Robin Ashford"]);
      expect(result.reviewFilled?.map((entry) => entry.answer.value)).toContain(
        "Robin Ashford",
      );
      expect(savedProgress.at(-1)?.filledFields).toContain("Full name");
      expect(vi.getTimerCount()).toBe(0);
    }

    // Subcase B: Stop during a turn-2 outage preserves turn-1 filled work and stops immediately.
    {
      let calls = 0;
      const fetchImpl = vi.fn((_url: unknown, init?: RequestInit) => {
        calls += 1;
        if (!requestHasToolResult(init)) {
          return Promise.resolve(
            toolReply(`type_${calls}`, "type", {
              ref: "c0",
              text: "Robin Ashford",
            }),
          );
        }
        return Promise.resolve(jsonError(503, "Temporary outage"));
      });
      vi.stubGlobal("fetch", fetchImpl);

      const source = makePage("preserve-stop");
      const fills: string[] = [];
      const savedProgress: ApplicationAttemptProgress[] = [];
      const stop = new AbortController();
      const pending = runApplyAgent(
        makeConfig(
          "preserve-stop",
          source,
          {
            signal: stop.signal,
            saveAttemptProgress: (progress) => savedProgress.push(progress),
          },
          (value) => fills.push(value),
        ),
        makeClient("https://synthetic-preserve-stop.example.test/v1"),
      );

      // Turn 1 fills Full name; turn 2 hits 503 and enters backoff.
      await vi.advanceTimersByTimeAsync(100);
      expect(fills).toEqual(["Robin Ashford"]);
      const callsBeforeStop = calls;
      stop.abort();
      const result = await pending;
      expect(result.outcome).toBe("interrupted");
      expect(calls).toBe(callsBeforeStop);
      expect(source.controls[0]?.value).toBe("Robin Ashford");
      expect(result.reviewFilled?.map((entry) => entry.answer.value)).toContain(
        "Robin Ashford",
      );
      expect(savedProgress.at(-1)?.filledFields).toContain("Full name");
      expect(vi.getTimerCount()).toBe(0);
    }
  });
});
