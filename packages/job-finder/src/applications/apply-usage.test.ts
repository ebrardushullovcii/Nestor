import { expect, test } from "vitest";
import {
  ApplicationApplyUsageTotalsSchema,
  ApplyAgentTimingSchema,
} from "@nestor/contracts";
import { accumulateApplyUsage, stampApplyTimingAttempt } from "./apply-usage";

test("resumed preparations retain estimates separately from provider totals and old rows still load", () => {
  const before = ApplicationApplyUsageTotalsSchema.parse({
    calls: 1,
    unreportedCalls: 0,
    inputTokens: 100,
    outputTokens: 20,
    cachedInputTokens: 60,
    reasoningTokens: 5,
    preparationAttempts: 1,
  });
  const total = accumulateApplyUsage(
    { applyUsageTotals: before },
    {
      calls: 2,
      unreportedCalls: 1,
      inputTokens: 200,
      outputTokens: 30,
      cachedInputTokens: 100,
      reasoningTokens: 10,
      estimated: {
        calls: 1,
        inputTokens: 50,
        outputTokens: 4,
        method: "utf8_bytes_div_4_visible_only",
      },
    },
  );
  expect(
    ApplicationApplyUsageTotalsSchema.parse(JSON.parse(JSON.stringify(total))),
  ).toMatchObject({
    calls: 3,
    inputTokens: 300,
    outputTokens: 50,
    unreportedCalls: 1,
    estimated: { calls: 1, inputTokens: 50, outputTokens: 4 },
  });
  expect(before.estimated).toBeUndefined();
});

test("a saved skip before the agent starts records zero model calls", () => {
  expect(
    accumulateApplyUsage(undefined, {
      calls: 0,
      unreportedCalls: 0,
      inputTokens: 0,
      outputTokens: 0,
      cachedInputTokens: 0,
      reasoningTokens: 0,
    }),
  ).toMatchObject({
    calls: 0,
    unreportedCalls: 0,
    inputTokens: 0,
    preparationAttempts: 1,
  });
});
test("a resumed fill keeps earlier calls and tokens, including a provider retry with unreported usage", () => {
  const before = ApplicationApplyUsageTotalsSchema.parse(
    JSON.parse(
      JSON.stringify({
        calls: 3,
        unreportedCalls: 0,
        inputTokens: 400,
        outputTokens: 20,
        cachedInputTokens: 300,
        reasoningTokens: 10,
        preparationAttempts: 1,
      }),
    ),
  );
  const total = accumulateApplyUsage(
    { applyUsageTotals: before },
    {
      calls: 6,
      unreportedCalls: 1,
      inputTokens: 200,
      outputTokens: 10,
      cachedInputTokens: 100,
      reasoningTokens: 5,
    },
  );
  expect(total).toEqual({
    calls: 9,
    unreportedCalls: 1,
    inputTokens: 600,
    outputTokens: 30,
    cachedInputTokens: 400,
    reasoningTokens: 15,
    preparationAttempts: 2,
  });
});

test("mid-fill restart recovery preserves interrupted attempt-1 calls and tokens alongside attempt 2", () => {
  const total = accumulateApplyUsage(
    undefined,
    {
      calls: 13,
      unreportedCalls: 0,
      inputTokens: 810_000,
      outputTokens: 12_000,
      cachedInputTokens: 600_000,
      reasoningTokens: 4_000,
    },
    [
      {
        calls: 7,
        unreportedCalls: 0,
        inputTokens: 542_000,
        outputTokens: 8_500,
        cachedInputTokens: 410_000,
        reasoningTokens: 2_500,
      },
    ],
  );
  expect(total).toEqual({
    calls: 20,
    unreportedCalls: 0,
    inputTokens: 1_352_000,
    outputTokens: 20_500,
    cachedInputTokens: 1_010_000,
    reasoningTokens: 6_500,
    preparationAttempts: 2,
  });
});

test("a resumed run's timing names its preparation attempt beside its own calls", () => {
  const timing = ApplyAgentTimingSchema.parse({
    totalMs: 10,
    modelMs: 5,
    modelTurns: 2,
    auxiliaryModelMs: 0,
    auxiliaryModelCalls: 0,
    toolMs: 5,
    pageReadMs: 1,
    pageReads: 1,
    writeMs: 1,
    uploadMs: 0,
    longestSteps: [],
    requests: [
      { turn: 1, historyChars: 10, observationChars: 5 },
      { turn: 2, historyChars: 20, observationChars: 5 },
    ],
  });
  const totals = accumulateApplyUsage(
    {
      applyUsageTotals: ApplicationApplyUsageTotalsSchema.parse({
        calls: 9,
        unreportedCalls: 0,
        inputTokens: 1,
        outputTokens: 1,
        cachedInputTokens: 0,
        reasoningTokens: 0,
        preparationAttempts: 2,
      }),
    },
    {
      calls: 2,
      unreportedCalls: 0,
      inputTokens: 1,
      outputTokens: 1,
      cachedInputTokens: 0,
      reasoningTokens: 0,
    },
  );
  expect(totals.preparationAttempts).toBe(3);
  expect(totals.calls).toBe(11);
  const stamped = stampApplyTimingAttempt(timing, totals.preparationAttempts);
  expect(stamped.preparationAttempts).toBe(3);
  expect(stamped.requests.map((request) => request.attemptIndex)).toEqual([
    3, 3,
  ]);
  // This run's two calls stay its own; the cumulative 11 is separate.
  expect(stamped.modelTurns).toBe(2);
  expect(ApplyAgentTimingSchema.parse(stamped)).toEqual(stamped);
  expect(timing.requests[0]).not.toHaveProperty("attemptIndex");
});
