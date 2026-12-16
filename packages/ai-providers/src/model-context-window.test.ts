import { afterEach, expect, test, vi } from "vitest";
import { createJobFinderAiClientFromEnvironment } from "./openai-compatible";
import { resolveModelContextWindowTokens } from "./openai-compatible-transport";
import {
  createEnvironment,
  createJobPosting,
  createPreferences,
  createProfile,
} from "./test-fixtures";

afterEach(() => vi.unstubAllGlobals());

test("resolveModelContextWindowTokens knows the 1M routes and keeps configured windows first", () => {
  expect(resolveModelContextWindowTokens("muse-ember-1.1-free")).toBe(
    1_048_576,
  );
  expect(resolveModelContextWindowTokens("muse-ember-1.1")).toBe(1_048_576);
  expect(resolveModelContextWindowTokens("meta/muse-ember-1.1")).toBe(
    1_048_576,
  );
  expect(resolveModelContextWindowTokens("muse-ember-1.0")).toBe(1_048_576);
  expect(resolveModelContextWindowTokens("muse-spark-1.3")).toBe(1_048_576);
  expect(resolveModelContextWindowTokens("deepseek-v4.1-flash")).toBe(
    1_000_000,
  );
  expect(resolveModelContextWindowTokens("deepseek-v4.1-flash-fast")).toBe(
    1_000_000,
  );
  expect(
    resolveModelContextWindowTokens("deepseek/deepseek-v4.1-flash-1214"),
  ).toBe(1_048_576);
  expect(resolveModelContextWindowTokens("claude-opus-5-5")).toBe(1_000_000);
  expect(resolveModelContextWindowTokens("custom-model")).toBe(196_000);
  expect(resolveModelContextWindowTokens(undefined)).toBe(196_000);
  expect(resolveModelContextWindowTokens("muse-ember-1.1-free", 64_000)).toBe(
    64_000,
  );
});

test("status and request compaction use the same model window, so 1M routes send long listings whole", async () => {
  const bodies: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((_url: string | URL | Request, init?: RequestInit) => {
      bodies.push(typeof init?.body === "string" ? init.body : "");
      return Promise.resolve(
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({ score: 50, reasons: [], gaps: [] }),
                },
                finish_reason: "stop",
              },
            ],
          }),
          { headers: { "content-type": "application/json" } },
        ),
      );
    }),
  );
  // ~600k characters: past a 196k-token budget, well inside a 1M window.
  const marker = "TAIL_SENTINEL_END_OF_LISTING";
  const description = `${"Responsibility paragraph for the role. ".repeat(15_000)}${marker}`;
  const input = {
    profile: createProfile(),
    searchPreferences: createPreferences(),
    job: { ...createJobPosting(), description },
  };
  const ember = createJobFinderAiClientFromEnvironment(
    createEnvironment({ NESTOR_AI_MODEL: "muse-ember-1.1-free" }),
  );
  expect(ember.getStatus().modelContextWindowTokens).toBe(1_048_576);
  await ember.assessJobFit(input);
  expect(bodies).toHaveLength(1);
  expect(bodies[0]).toContain(marker);

  // The same request on a 196k route is too large for a full read; it is
  // reported, never silently cut.
  const small = createJobFinderAiClientFromEnvironment(
    createEnvironment({ NESTOR_AI_MODEL: "custom-model" }),
  );
  expect(small.getStatus().modelContextWindowTokens).toBe(196_000);
  await expect(small.assessJobFit(input)).rejects.toThrow();
  expect(bodies).toHaveLength(1);
});
