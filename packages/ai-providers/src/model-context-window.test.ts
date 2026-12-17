import { afterEach, expect, test, vi } from "vitest";
import {
  runProfileCopilotAgentTask,
  runResumeGenerationAgentTask,
} from "./agent-capabilities";
import { createDeterministicJobFinderAiClient } from "./deterministic";
import { createJobFinderAiClientFromEnvironment } from "./openai-compatible";
import { resolveModelContextWindowTokens } from "./openai-compatible-transport";
import type { AgentCapableJobFinderAiClient } from "./shared";
import {
  createEnvironment,
  createJobPosting,
  createPreferences,
  createProfile,
  createSettings,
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

test("agent-capabilities honors the client's advertised context window without hardcoding or inflating 196_000", async () => {
  const deterministic = createDeterministicJobFinderAiClient();
  const makeAgentClient = (
    modelContextWindowTokens: number,
    onMessages?: (messages: ReadonlyArray<{ content?: string | null }>) => void,
  ): AgentCapableJobFinderAiClient => ({
    ...deterministic,
    getStatus: () => ({
      ...deterministic.getStatus(),
      ready: true,
      model: "synthetic-model",
      modelContextWindowTokens,
    }),
    chatWithTools(messages) {
      onMessages?.(messages);
      return Promise.resolve({
        toolCalls: [
          {
            id: "compose_1",
            type: "function",
            function: {
              name: "compose_resume_proposal",
              arguments: JSON.stringify({
                proposal: { summary: "Builds reliable software." },
              }),
            },
          },
        ],
      });
    },
  });

  // ~520k chars: past a 196k-token compaction budget (~411k chars), well inside a 1M route.
  const longDescription = `${"Detailed engineering scope and platform architecture. ".repeat(10_000)}END_OF_LONG_LISTING`;
  const resumeRequest = {
    profile: createProfile(),
    searchPreferences: createPreferences(),
    settings: createSettings(),
    job: { ...createJobPosting(), description: longDescription },
    resumeText: "Saved base resume text",
    renderPreview: () =>
      Promise.resolve({
        templateId: "classic_ats",
        pageCount: 1,
        warnings: [],
        fileName: "preview.pdf",
        requiredModelRepairs: [],
      }),
  };

  // 1M route sends the full payload without failing at a hardcoded 196k ceiling.
  const capturedLarge: string[] = [];
  const draft = await runResumeGenerationAgentTask({
    client: makeAgentClient(1_048_576, (messages) => {
      capturedLarge.push(messages.map((m) => m.content ?? "").join("\n"));
    }),
    substantivePrompt: "Write the resume.",
    request: resumeRequest,
  });
  expect(draft.summary).toBe("Builds reliable software.");
  expect(capturedLarge[0]).toContain("END_OF_LONG_LISTING");

  // Smaller 16k route must NOT inflate its budget to 196k: preserveFullPayload fails closed.
  const smallResumeCalls = vi.fn();
  await expect(
    runResumeGenerationAgentTask({
      client: makeAgentClient(16_000, smallResumeCalls),
      substantivePrompt: "Write the resume.",
      request: {
        ...resumeRequest,
        job: {
          ...createJobPosting(),
          description: "Detailed requirement line. ".repeat(2_000),
        },
      },
    }),
  ).rejects.toThrow(/exceeds the model's input limit/iu);
  expect(smallResumeCalls).not.toHaveBeenCalled();

  // Smaller 16k route compacts Profile Copilot context to fit 16k instead of inflating to 196k.
  let capturedCopilotUserLength = 0;
  let copilotTurn = 0;
  const copilotClient: AgentCapableJobFinderAiClient = {
    ...deterministic,
    getStatus: () => ({
      ...deterministic.getStatus(),
      ready: true,
      model: "synthetic-small-model",
      modelContextWindowTokens: 16_000,
    }),
    chatWithTools(messages) {
      copilotTurn += 1;
      if (copilotTurn === 1) {
        capturedCopilotUserLength = (messages[1]?.content ?? "").length;
        return Promise.resolve({
          toolCalls: [
            {
              id: "resp_1",
              type: "function",
              function: {
                name: "set_response_content",
                arguments: JSON.stringify({ content: "Reviewed." }),
              },
            },
            {
              id: "finish_1",
              type: "function",
              function: { name: "finish_task", arguments: "{}" },
            },
          ],
        });
      }
      return Promise.resolve({
        toolCalls: [
          {
            id: "finish_2",
            type: "function",
            function: { name: "finish_task", arguments: "{}" },
          },
        ],
      });
    },
  };
  await runProfileCopilotAgentTask({
    client: copilotClient,
    request: {
      profile: {
        ...createProfile(),
        summary: "Detailed synthetic profile summary. ".repeat(2_500),
      },
      searchPreferences: createPreferences(),
      context: { surface: "profile", section: "basics" },
      relevantReviewItems: [],
      request: "Summarize my profile.",
    },
  });
  // 16k * 0.72 - 2048 = ~9472 tokens (~28.4k chars); must be compacted well under the ~90k raw input.
  expect(capturedCopilotUserLength).toBeGreaterThan(0);
  expect(capturedCopilotUserLength).toBeLessThan(32_000);
});
