import { expect, test, vi } from "vitest";
import { writeFileSync } from "node:fs";
import { ApplyAgentTimingSchema } from "@nestor/contracts";
import type { RawApplyPage, ModelRequestUsage } from "@nestor/contracts";
import type { ApplyPageHands } from "./types";
import { buildApplyFormObservation } from "./page-hands";
import recordedPage from "./synthetic-page.snapshot.json";
import { applyPageStepHash, createApplyTiming } from "./apply-timing";

test("opt-in model profiling reports purpose, retries and tokens without prompt or response text", async () => {
  vi.stubEnv("NESTOR_APPLY_PROFILE", "1");
  const log = vi.spyOn(console, "info").mockImplementation(() => undefined);
  try {
    let ms = 0;
    const timing = createApplyTiming(() => new Date(ms));
    await timing
      .model({
        chatWithTools: (_messages, _tools, options) => {
          options?.onRequestAttempt?.({ attempt: 0 });
          options?.onRequestAttempt?.({ attempt: 1 });
          ms += 20;
          return Promise.resolve({
            content: "PRIVATE_RESPONSE",
            usage: {
              inputTokens: 12,
              outputTokens: 4,
              reasoningTokens: 2,
              cachedInputTokens: 0,
            },
          });
        },
      })
      .chatWithTools(
        [{ role: "user", content: "PRIVATE_PROMPT" }],
        [
          {
            type: "function",
            function: {
              name: "report_answer_checks",
              description: "PRIVATE_TOOL",
              parameters: { type: "object", properties: {} },
            },
          },
        ],
      );
    const lines = log.mock.calls
      .flat()
      .filter((value): value is string => typeof value === "string")
      .join("\n");
    expect(lines).not.toMatch(/PRIVATE_/u);
    expect(lines).toContain('"purpose":"fact_check"');
    expect(lines).toContain('"attempt":1');
    expect(lines).toContain('"durationMs":20');
    expect(lines).toContain('"usageReported":true');
    expect(lines).toContain('"reasoningTokens":2');
  } finally {
    log.mockRestore();
    vi.unstubAllEnvs();
  }
});

test("apply profiling is silent unless explicitly enabled", async () => {
  vi.stubEnv("NESTOR_APPLY_PROFILE", "0");
  const log = vi.spyOn(console, "info").mockImplementation(() => undefined);
  try {
    await createApplyTiming(() => new Date(0))
      .model({ chatWithTools: () => Promise.resolve({}) })
      .chatWithTools([], []);
    expect(log).not.toHaveBeenCalled();
  } finally {
    log.mockRestore();
    vi.unstubAllEnvs();
  }
});

const requestUsage = (
  patch: Partial<ModelRequestUsage> = {},
): ModelRequestUsage => ({
  requestId: "synthetic",
  startedAt: "2026-10-01T00:00:00Z",
  finishedAt: "2026-10-01T00:00:01Z",
  provider: "https://model.example.test",
  model: "synthetic-model",
  purpose: "apply:report_question_kinds",
  attempt: 0,
  outcome: "completed",
  inputTokens: 100,
  outputTokens: 20,
  cachedInputTokens: 60,
  reasoningTokens: 5,
  ...patch,
});

test("a rejected classification keeps usage reported before the client threw", async () => {
  const timing = createApplyTiming(() => new Date(0));
  const client = timing.model({
    chatWithTools: (_messages, _tools, options) => {
      options?.onRequestAttempt?.({ attempt: 0 });
      options?.onRequestUsage?.(requestUsage({ outcome: "failed" }));
      return Promise.reject(new Error("Incomplete response"));
    },
  });
  await expect(client.chatWithTools([], [])).rejects.toThrow(
    "Incomplete response",
  );
  expect(timing.snapshot().tokenUsage).toMatchObject({
    reportedCalls: 1,
    unreportedCalls: 0,
    inputTokens: 100,
    outputTokens: 20,
  });
});

test("retry events separate estimated tokens and never add the final reply's usage twice", async () => {
  const timing = createApplyTiming(() => new Date(0));
  const client = timing.model({
    chatWithTools: (_messages, _tools, options) => {
      options?.onRequestAttempt?.({ attempt: 0 });
      options?.onRequestUsage?.(
        requestUsage({
          outcome: "failed",
          inputTokens: 0,
          outputTokens: 0,
          cachedInputTokens: 0,
          reasoningTokens: 0,
          estimated: {
            calls: 1,
            inputTokens: 40,
            outputTokens: 3,
            method: "utf8_bytes_div_4_visible_only",
          },
        }),
      );
      options?.onRequestAttempt?.({ attempt: 1 });
      options?.onRequestUsage?.(requestUsage({ attempt: 1 }));
      return Promise.resolve({ usage: requestUsage() });
    },
  });
  await client.chatWithTools([], [], { parallelToolCalls: true });
  const first = timing.snapshot();
  expect(first).toMatchObject({
    modelTurns: 1,
    transportCalls: 2,
    transportRetries: 1,
    tokenUsage: {
      reportedCalls: 1,
      unreportedCalls: 1,
      inputTokens: 100,
      outputTokens: 20,
      estimated: { calls: 1, inputTokens: 40, outputTokens: 3 },
    },
  });
  await client.chatWithTools([], [], { parallelToolCalls: true });
  expect(timing.snapshot().tokenUsage?.estimated?.inputTokens).toBe(80);
  expect(first.tokenUsage?.estimated?.inputTokens).toBe(40);
});

test("counts provider tokens for filling and checks, and exposes calls without usage", async () => {
  const timing = createApplyTiming(() => new Date(0));
  let call = 0;
  const client = timing.model({
    chatWithTools: (_messages, _tools, options) => {
      expect(options?.includeUsage).toBe(true);
      if (++call === 3) return Promise.resolve({});
      return Promise.resolve({
        usage: {
          inputTokens: 100,
          outputTokens: 20,
          cachedInputTokens: 60,
          reasoningTokens: 5,
        },
      });
    },
  });
  await client.chatWithTools([], [], { parallelToolCalls: true });
  const first = timing.snapshot();
  await client.chatWithTools([], []);
  await client.chatWithTools([], []);
  expect(first.tokenUsage?.inputTokens).toBe(100);
  expect(ApplyAgentTimingSchema.parse(timing.snapshot()).tokenUsage).toEqual({
    reportedCalls: 2,
    unreportedCalls: 1,
    inputTokens: 200,
    outputTokens: 40,
    cachedInputTokens: 120,
    reasoningTokens: 10,
  });
  if (process.env.NESTOR_APPLY_EVAL_METRICS_PATH)
    writeFileSync(
      process.env.NESTOR_APPLY_EVAL_METRICS_PATH,
      JSON.stringify({
        calls:
          timing.snapshot().modelTurns + timing.snapshot().auxiliaryModelCalls,
        ...timing.snapshot().tokenUsage,
        cachedTokensArePartOfInputTokens: true,
        retriesAreIncluded: true,
      }),
    );
});

test("measures decisions, auxiliary checks, reads, writes, uploads and longest steps without storing content", async () => {
  let ms = 0;
  const timing = createApplyTiming(() => new Date(ms));
  timing.setObservationChars(100);
  const model = timing.model({
    chatWithTools: () => {
      ms += 50;
      return Promise.resolve({});
    },
  });
  await model.chatWithTools([{ role: "user", content: "synthetic page" }], [], {
    parallelToolCalls: true,
  });
  await model.chatWithTools(
    [{ role: "user", content: "synthetic fact check" }],
    [],
  );
  timing.onToolTiming({ toolName: "fill_fields", durationMs: 80 });
  const snapshot = ApplyAgentTimingSchema.parse(timing.snapshot());
  expect(snapshot).toMatchObject({
    totalMs: 100,
    modelMs: 50,
    modelTurns: 1,
    auxiliaryModelMs: 50,
    auxiliaryModelCalls: 1,
    toolMs: 80,
  });
  expect(snapshot.requests).toEqual([
    {
      turn: 1,
      historyChars: JSON.stringify([
        { role: "user", content: "synthetic page" },
      ]).length,
      observationChars: 100,
      fieldsAttempted: 0,
      fieldsFilled: 0,
      storedFactFills: 0,
      answersWaited: 0,
      stepsAdvanced: 0,
      uploadsAttached: 0,
      toolNames: [],
      toolStatuses: [],
      unattemptedCount: 0,
      reconnected: false,
      noToolReply: false,
    },
  ]);
  expect(snapshot.longestSteps[0]).toEqual({
    toolName: "fill_fields",
    durationMs: 80,
  });
  expect(JSON.stringify(snapshot)).not.toContain("synthetic page");
});

test("a failed model attempt is counted and active calls are included on stop", async () => {
  let ms = 0;
  const timing = createApplyTiming(() => new Date(ms));
  const model = timing.model({
    chatWithTools: () => {
      ms += 20;
      return Promise.reject(new Error("Synthetic failure"));
    },
  });
  await expect(
    model.chatWithTools([], [], { parallelToolCalls: true }),
  ).rejects.toThrow("Synthetic failure");
  expect(timing.snapshot()).toMatchObject({ modelTurns: 1, modelMs: 20 });
  let resolve:
    | ((
        value: Awaited<
          ReturnType<Parameters<typeof timing.model>[0]["chatWithTools"]>
        >,
      ) => void)
    | undefined;
  const slowModel = timing.model({
    chatWithTools: () =>
      new Promise((done) => {
        resolve = done;
      }),
  });
  const work = slowModel.chatWithTools([], [], { parallelToolCalls: true });
  ms += 30;
  expect(timing.snapshot()).toMatchObject({ modelTurns: 2, modelMs: 50 });
  resolve?.({});
  await work;
  expect(timing.snapshot()).toMatchObject({ modelTurns: 2, modelMs: 50 });
});

test("provider retries count as additional calls with unknown tokens until the provider reports them", async () => {
  const timing = createApplyTiming(() => new Date(0));
  const model = timing.model({
    chatWithTools: (_messages, _tools, options) => {
      options?.onRequestAttempt?.({ attempt: 0 });
      options?.onRequestAttempt?.({ attempt: 1 });
      return Promise.resolve({
        usage: {
          inputTokens: 100,
          outputTokens: 10,
          cachedInputTokens: 60,
          reasoningTokens: 0,
        },
      });
    },
  });
  await model.chatWithTools([], [], { parallelToolCalls: true });
  expect(timing.snapshot()).toMatchObject({
    modelTurns: 1,
    transportCalls: 2,
    transportRetries: 1,
    tokenUsage: {
      inputTokens: 100,
      cachedInputTokens: 60,
      reportedCalls: 1,
      unreportedCalls: 1,
    },
  });
});

test("counts every safety read and measures uploads, writes and failed reads", async () => {
  let ms = 0;
  const timing = createApplyTiming(() => new Date(ms));
  const ok = () =>
    Promise.resolve({ ok: true as const, observedValue: "Synthetic" });
  const page = buildApplyFormObservation(
    recordedPage as RawApplyPage,
    "2026-10-05T07:40:00.000Z",
  );
  const base: ApplyPageHands = {
    observe: () => {
      ms += 10;
      return Promise.resolve(page);
    },
    readText: () => {
      ms += 5;
      return Promise.resolve("Synthetic");
    },
    fillText: () => {
      ms += 20;
      return Promise.resolve({ ok: true, observedValue: "Synthetic" });
    },
    uploadFile: () => {
      ms += 30;
      return Promise.resolve({ ok: true, observedValue: "synthetic.pdf" });
    },
    chooseOption: ok,
    setToggle: ok,
    clickElement: ok,
    clickAction: ok,
    scroll: ok,
    navigate: () =>
      Promise.resolve({
        ok: true,
        url: "http://127.0.0.1:47950/clientnest/apply/4",
      }),
    followLink: () =>
      Promise.resolve({
        ok: true,
        url: "http://127.0.0.1:47950/clientnest/apply/4",
      }),
    goBack: () =>
      Promise.resolve({
        ok: true,
        url: "http://127.0.0.1:47950/clientnest/apply/4",
      }),
    wait: () => Promise.resolve(),
  };
  const hands = timing.hands(base);
  await hands.observe();
  await hands.observe();
  await hands.readText();
  await hands.fillText("c0", "Synthetic");
  await hands.uploadFile("c1", {
    name: "synthetic.pdf",
    mimeType: "application/pdf",
    bytes: new Uint8Array(),
  });
  await expect(
    timing
      .hands({
        ...base,
        observe: () => {
          ms += 10;
          return Promise.reject(new Error("Synthetic read failure"));
        },
      })
      .observe(),
  ).rejects.toThrow("Synthetic read failure");
  expect(timing.snapshot()).toMatchObject({
    pageReads: 4,
    pageReadMs: 35,
    writeMs: 20,
    uploadMs: 30,
    totalMs: 85,
  });
});

test("field counts belong to their decision turn and snapshots do not change later", async () => {
  const timing = createApplyTiming(() => new Date(0));
  const model = timing.model({ chatWithTools: () => Promise.resolve({}) });
  await model.chatWithTools([], [], { parallelToolCalls: true });
  timing.onFieldAttempt();
  timing.onFieldFilled();
  timing.onStepAdvanced();
  timing.trackUpload()();
  const first = timing.snapshot();
  timing.onFieldAttempt(); // refused field
  await model.chatWithTools([], []); // auxiliary check is not a new turn
  timing.onFieldAttempt();
  timing.onFieldFilled();
  await model.chatWithTools([], [], { parallelToolCalls: true });
  const snapshot = ApplyAgentTimingSchema.parse(timing.snapshot());
  expect(first.requests[0]).toMatchObject({
    fieldsAttempted: 1,
    fieldsFilled: 1,
    stepsAdvanced: 1,
    uploadsAttached: 1,
  });
  expect(snapshot.requests).toMatchObject([
    {
      turn: 1,
      fieldsAttempted: 3,
      fieldsFilled: 2,
      stepsAdvanced: 1,
      uploadsAttached: 1,
    },
    {
      turn: 2,
      fieldsAttempted: 0,
      fieldsFilled: 0,
      storedFactFills: 0,
      answersWaited: 0,
      stepsAdvanced: 0,
      uploadsAttached: 0,
    },
  ]);
});

test("each operation's outcome counts on the request that decided it", async () => {
  const page = (stepLabel: string): RawApplyPage => ({
    url: "https://apply.example.test/form",
    title: "Apply",
    bodyText: "Apply",
    controls: [],
    actions: [{ index: 0, label: "Continue", visible: true, disabled: false }],
    links: [],
    headings: [],
    clickables: [],
    openedTabs: [],
    loading: false,
    validationErrors: [],
    stepLabel,
  });
  const first = buildApplyFormObservation(
    page("Step 1"),
    "2026-09-14T10:00:00.000Z",
  );
  const second = buildApplyFormObservation(
    page("Step 2"),
    "2026-09-14T10:00:00.000Z",
  );
  const advance = first.actions[0];
  expect(advance.kind).toBe("advance");
  const filled = (sourceKind: "profile" | "generated") => ({
    kind: "filled" as const,
    filled: {
      ref: "c0",
      label: "Name",
      questionKind: "personal_info" as const,
      answer: {
        value: "x",
        kind: "personal_info" as const,
        sourceId: "s",
        sourceKind,
        provenanceLabel: "p",
        groundedIn: [],
      },
      at: "2026-09-14T10:00:00.000Z",
    },
    observation: first,
  });
  const timing = createApplyTiming(() => new Date(0));
  const model = timing.model({ chatWithTools: () => Promise.resolve({}) });
  await model.chatWithTools([], [], { parallelToolCalls: true });
  const type = { tool: "type" as const, ref: "c0", text: "x" };
  timing.onProposalStart(type);
  timing.onProposalOutcome(type, first, filled("profile"));
  timing.onProposalStart(type);
  timing.onProposalOutcome(type, first, filled("generated"));
  // A write on a clickable ref reports "moved" and still went through.
  timing.onProposalStart(type);
  timing.onProposalOutcome(type, first, {
    kind: "moved",
    note: "",
    observation: first,
    progress: false,
  });
  timing.onProposalStart(type);
  timing.onProposalOutcome(type, first, {
    kind: "refused",
    reason: "no",
    observation: first,
  });
  const upload = { tool: "upload" as const, ref: "c1", documentId: "d" };
  timing.onProposalStart(upload);
  timing.onProposalOutcome(upload, first, {
    kind: "attached",
    attachment: {
      documentId: "d",
      fileName: "cv.pdf",
      label: "CV",
      controlLabel: "Resume",
      at: "2026-09-14T10:00:00.000Z",
    },
    observation: first,
  });
  // A browser selection alone is not an attachment receipt.
  expect(timing.snapshot().requests.at(-1)?.uploadsAttached).toBe(0);
  timing.trackUpload()();
  const click = { tool: "click" as const, ref: advance.ref };
  timing.onProposalStart(click);
  timing.onProposalOutcome(click, first, {
    kind: "moved",
    note: "",
    observation: first,
    progress: false,
  });
  timing.onProposalOutcome(click, first, {
    kind: "moved",
    note: "",
    observation: second,
    progress: true,
  });
  await model.chatWithTools([], [], { parallelToolCalls: true });
  expect(
    ApplyAgentTimingSchema.parse(timing.snapshot()).requests,
  ).toMatchObject([
    {
      fieldsAttempted: 4,
      fieldsFilled: 3,
      storedFactFills: 1,
      uploadsAttached: 1,
      stepsAdvanced: 1,
    },
    {
      fieldsAttempted: 0,
      fieldsFilled: 0,
      uploadsAttached: 0,
      stepsAdvanced: 0,
    },
  ]);
  expect(timing.answerSourcesPerTurn()[0]?.storedFactFills).toBe(1);
});

test("records question reading separately from answer checks and persists stored fills per turn", async () => {
  let ms = 0;
  const timing = createApplyTiming(() => new Date(ms));
  const client = timing.model({
    chatWithTools: () => {
      ms += 25;
      return Promise.resolve({});
    },
  });
  await client.chatWithTools([], [], { parallelToolCalls: true });
  timing.onStoredFactFilled();
  timing.onStoredFactFilled();
  timing.onAnswerWaited();
  const tool = (name: string) => [
    {
      type: "function" as const,
      function: {
        name,
        description: "Synthetic check",
        parameters: { type: "object" as const, properties: {} },
      },
    },
  ];
  await client.chatWithTools([], tool("report_question_kinds"));
  await client.chatWithTools([], tool("report_question_kinds"));
  await client.chatWithTools([], tool("report_answer_checks"));
  const recorded = ApplyAgentTimingSchema.parse(timing.snapshot());
  expect(recorded).toMatchObject({
    auxiliaryModelCalls: 3,
    questionReadingCalls: 2,
    questionReadingMs: 50,
    answerCheckCalls: 1,
    answerCheckMs: 25,
  });
  expect(recorded.requests[0]).toMatchObject({
    storedFactFills: 2,
    answersWaited: 1,
  });
});

test("records each request's calls, skipped entries, words-only replies and reconnects by page fingerprint, never values", async () => {
  const timing = createApplyTiming(() => new Date(0));
  const loop = timing.model({
    chatWithTools: () => Promise.resolve({ content: "" }),
  });
  const finishTool = {
    type: "function" as const,
    function: {
      name: "finish",
      description: "finish",
      parameters: { type: "object" as const, properties: {} },
    },
  };
  const observation = buildApplyFormObservation(
    {
      url: "https://apply.example.test/form?token=secret-value",
      title: "Apply",
      bodyText: "Robin Ashford private text",
      controls: [],
      actions: [],
      links: [],
      headings: [],
      clickables: [],
      openedTabs: [],
      loading: false,
      validationErrors: [],
      stepLabel: "Contact details",
    },
    "2026-09-14T10:00:00.000Z",
  );
  timing.setPage(observation);
  await loop.chatWithTools([{ role: "user", content: "page" }], [finishTool]);
  timing.onTurnEvent({
    type: "tool_call",
    toolName: "fill_fields",
    status: "failed",
  });
  timing.onEntriesNotAttempted(2);
  timing.onTurnEvent({
    type: "tool_call",
    toolName: "observe",
    status: "not_attempted",
  });
  await loop.chatWithTools([{ role: "user", content: "page" }], [finishTool]);
  timing.onTurnEvent({ type: "no_tool_reply" });
  await loop.chatWithTools([{ role: "user", content: "page" }], [finishTool]);
  timing.onTurnEvent({ type: "reconnected" });

  const snapshot = ApplyAgentTimingSchema.parse(timing.snapshot());
  const hash = applyPageStepHash(observation);
  expect(hash).toMatch(/^[0-9a-f]{16}$/u);
  // The query string is not part of the page fingerprint.
  expect(
    applyPageStepHash({
      ...observation,
      url: "https://apply.example.test/form?token=other",
    }),
  ).toBe(hash);
  expect(
    snapshot.requests.map((request) => ({
      toolNames: request.toolNames,
      toolStatuses: request.toolStatuses,
      unattemptedCount: request.unattemptedCount,
      noToolReply: request.noToolReply,
      reconnected: request.reconnected,
      pageStepHash: request.pageStepHash,
    })),
  ).toEqual([
    {
      toolNames: ["fill_fields", "observe"],
      toolStatuses: ["failed", "not_attempted"],
      unattemptedCount: 3,
      noToolReply: false,
      reconnected: false,
      pageStepHash: hash,
    },
    {
      toolNames: [],
      toolStatuses: [],
      unattemptedCount: 0,
      noToolReply: true,
      reconnected: false,
      pageStepHash: hash,
    },
    {
      toolNames: [],
      toolStatuses: [],
      unattemptedCount: 0,
      noToolReply: false,
      reconnected: true,
      pageStepHash: hash,
    },
  ]);
  const serialized = JSON.stringify(snapshot);
  expect(serialized).not.toContain("secret-value");
  expect(serialized).not.toContain("Robin");
  expect(serialized).not.toContain("apply.example.test");
});
