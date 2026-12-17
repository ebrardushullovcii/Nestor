import { expect, test, vi } from "vitest";
import { packet, setup } from "../../test/meeting-fixture";

function deferred() {
  let resolve!: (text: string) => void;
  const promise = new Promise<string>((finish) => {
    resolve = finish;
  });
  return { resolve, promise };
}

function interview(enabled = true) {
  const { assistant, answer, captions } = setup();
  assistant.updateSettings({
    autoCompact: enabled,
    questions: { mode: "manual" },
    transcription: { streaming: true },
    answer: { instructions: "Private instructions" },
  });
  const call = assistant.startSession({
    jobId: 42,
    includeResume: true,
    context: "Private notes",
  });
  const chunk = packet(call.id);
  assistant.receiveAudio(chunk);
  let seq = 0;
  function say(count: number) {
    for (let n = 0; n < count; n++)
      captions.at(-1)?.(
        { ...chunk, endOfUtterance: true },
        "Line " + ++seq + ".",
      );
  }
  const summaryCalls = () =>
    answer.mock.calls
      .map(([r]) => r)
      .filter((r) => r.conversationKey.startsWith("live-compaction:"));
  const context = () => assistant.getState().answerContext;
  const status = () => context()?.compaction;
  return { assistant, answer, call, say, summaryCalls, context, status };
}

test("disabled by default, enabling mid-call summarizes older text without changing Review", async () => {
  const { assistant, answer, call, say, summaryCalls, context, status } =
    interview(false);
  say(61);
  await Promise.resolve();
  expect(answer).not.toHaveBeenCalled();
  assistant.updateSettings({ autoCompact: true });
  await vi.waitFor(() =>
    expect(status()).toEqual({ state: "ready", lines: 31, turns: 0 }),
  );
  const [request] = summaryCalls();
  expect(request?.messages[0]?.text).toContain("Line 1.");
  expect(request?.messages[0]?.text).toContain("Line 31.");
  expect(JSON.stringify(request)).not.toMatch(
    /Line 32\.|Private|private CV|posting|image\/png/,
  );
  expect(JSON.stringify(context())).not.toContain("Summary text");
  await assistant.ask({ question: "What was the constraint?" });
  const prompt = answer.mock.calls.at(-1)?.[0];
  expect(prompt?.messages[0]?.text).toContain("Rolling summary of this call");
  expect(prompt?.messages[0]?.text).toContain("Summary text");
  expect(prompt?.messages[0]?.text).not.toContain("Line 1.");
  expect(context()?.last?.usedSummary).toBe(true);
  assistant.updateSettings({ autoCompact: false });
  expect(status()).toBeUndefined();
  await assistant.ask({ question: "Anything else?" });
  expect(context()?.last?.usedSummary).toBe(false);
  expect(JSON.stringify(answer.mock.calls.at(-1))).not.toContain(
    "Rolling summary",
  );
  await assistant.endSession();
  // Ending the call also flushes one final pending caption from the speech fixture.
  const text = assistant.getSession(call.id)?.lines.map((line) => line.text);
  expect(text).toEqual([
    ...Array.from({ length: 61 }, (_, i) => "Line " + (i + 1) + "."),
    "How do you test?",
  ]);
  expect(assistant.getSession(call.id)?.summary).toBeFalsy();
});

test("slow updates never block answers, coalesce work, and advance without gaps", async () => {
  const { assistant, answer, say, summaryCalls, context, status } = interview();
  const first = deferred();
  answer.mockImplementationOnce(() => first.promise);
  say(59);
  await Promise.resolve();
  expect(answer).not.toHaveBeenCalled();
  say(1);
  await Promise.resolve();
  expect(status()?.state).toBe("updating");
  assistant.updateSettings({ answer: { instructions: "Be more concise." } });
  assistant.updateSettings({ answer: { vision: { model: "other-vision" } } });
  assistant.updateSettings({ answer: { summary: { model: "post-call" } } });
  expect(summaryCalls()[0]?.signal.aborted).toBe(false);
  say(32);
  await assistant.ask({ question: "Right now" });
  expect(context()?.last?.usedSummary).toBe(false);
  expect(summaryCalls()).toHaveLength(1);
  first.resolve("Keep a 15ms latency target.");
  await vi.waitFor(() =>
    expect(status()).toEqual({ state: "ready", lines: 62, turns: 0 }),
  );
  const second = summaryCalls()[1]?.messages[0]?.text;
  expect(second).toContain("15ms");
  expect(second).toContain("Line 31.");
  expect(second).toContain("Line 62.");
  expect(second).not.toMatch(/Line 30\.|Line 63\./);
  expect(summaryCalls()).toHaveLength(2);
});

test("only successful Q&As enter compaction, without image metadata or bytes", async () => {
  const { assistant, answer, summaryCalls, status, context } = interview();
  answer.mockRejectedValueOnce(new Error("unavailable"));
  await assistant.ask({ question: "Failed question" });
  answer.mockResolvedValueOnce("NO_ANSWER: small talk");
  await assistant.ask({ question: "Skipped question" });
  await assistant.ask({
    question: "Chart?",
    images: [
      {
        name: "sensitive.png",
        mimeType: "image/png",
        bytes: Uint8Array.of(12),
      },
    ],
  });
  for (const question of ["Second", "Third"]) await assistant.ask({ question });
  expect(summaryCalls()).toHaveLength(0);
  await assistant.ask({ question: "Fourth" });
  await vi.waitFor(() => expect(status()?.turns).toBe(3));
  const payload = JSON.stringify(summaryCalls()[0]);
  expect(payload).toContain("Chart?");
  expect(payload).toContain("Third");
  expect(payload).not.toMatch(
    /Failed question|Skipped question|Fourth|sensitive|image\/png|private CV/,
  );
  await assistant.ask({ question: "Fifth" });
  expect(context()?.last).toMatchObject({ usedSummary: true, turns: 3 });
  const messages = answer.mock.calls.at(-1)?.[0].messages;
  expect(messages).toHaveLength(7);
  expect(messages?.[0]?.text).toContain("Second");
  expect(messages?.[4]?.text).toContain("Fourth");
});

test("failed update keeps last successful summary and avoids repeated requests", async () => {
  const { assistant, answer, say, status, summaryCalls } = interview();
  answer.mockResolvedValueOnce("Original constraints");
  say(60);
  await vi.waitFor(() => expect(status()?.state).toBe("ready"));
  answer.mockRejectedValueOnce(new Error("sensitive upstream failure"));
  say(30);
  await vi.waitFor(() => expect(status()?.state).toBe("failed"));
  say(10);
  await assistant.ask({ question: "What is the limit?" });
  expect(summaryCalls()).toHaveLength(2);
  expect(status()?.lines).toBe(30);
  expect(JSON.stringify(status())).not.toContain("sensitive");
  expect(answer.mock.calls.at(-1)?.[0].messages[0]?.text).toContain(
    "Original constraints",
  );
});

test.each(["pause", "disable", "end"] as const)(
  "abort on %s and discard a provider reply even if cancellation is ignored",
  async (action) => {
    const { assistant, answer, say, status, summaryCalls } = interview();
    const work = deferred();
    answer.mockImplementationOnce(() => work.promise);
    say(60);
    await Promise.resolve();
    const request = summaryCalls()[0];
    expect(request?.signal.aborted).toBe(false);
    if (action === "pause") assistant.togglePause();
    if (action === "disable") assistant.updateSettings({ autoCompact: false });
    if (action === "end") {
      await assistant.endSession();
      assistant.startSession({});
    }
    expect(request?.signal.aborted).toBe(true);
    work.resolve("Do not reuse");
    await Promise.resolve();
    expect(status()?.lines ?? 0).toBe(0);
    if (action === "pause") {
      assistant.togglePause();
      await vi.waitFor(() => expect(status()?.lines).toBe(30));
    }
    await assistant.ask({ question: "New question" });
    expect(JSON.stringify(answer.mock.calls.at(-1))).not.toContain(
      "Do not reuse",
    );
  },
);

test("a long call catches up in bounded batches and keeps the most recent 60 lines", async () => {
  const { assistant, answer, say, status, summaryCalls } = interview();
  say(300);
  await vi.waitFor(() => expect(status()?.lines).toBe(270));
  const batches = summaryCalls().map(
    (request) =>
      JSON.parse(request.messages[0]!.text) as {
        lines: Array<{ seq: number }>;
      },
  );
  expect(batches.map((batch) => batch.lines.length)).toEqual([
    60, 60, 60, 60, 30,
  ]);
  expect(
    batches.flatMap((batch) => batch.lines.map((line) => line.seq)),
  ).toEqual(Array.from({ length: 270 }, (_, i) => i));
  await assistant.ask({ question: "Follow up" });
  const text = answer.mock.calls.at(-1)?.[0].messages.at(-1)?.text;
  expect(text).toContain("Line 241.");
  expect(text).toContain("Line 300.");
  expect(text).not.toContain("Line 240.");
});

test("a separate compaction route can recover without interrupting chat", async () => {
  const answer = vi.fn().mockResolvedValue("Live answer");
  const summary = vi.fn().mockResolvedValue("Summary of earlier material");
  const { assistant } = setup(({ model }) =>
    model === "offline"
      ? { ok: false, label: "Offline", detail: "Not connected" }
      : {
          ok: true,
          label: model,
          value: {
            model,
            reasoningEffort: "low",
            answer: model === "summarizer" ? summary : answer,
          },
        },
  );
  assistant.updateSettings({
    autoCompact: true,
    answer: { compaction: { model: "offline" } },
  });
  assistant.startSession({});
  for (let i = 0; i < 4; i++) await assistant.ask({ question: "Ask " + i });
  expect(assistant.getState().answerContext?.compaction?.state).toBe(
    "unavailable",
  );
  expect(answer).toHaveBeenCalledTimes(4);
  assistant.updateSettings({ answer: { compaction: { model: "summarizer" } } });
  await vi.waitFor(() => expect(summary).toHaveBeenCalledOnce());
  expect(JSON.stringify(summary.mock.calls[0])).toContain("Ask 0");
  await assistant.ask({ question: "Follow up" });
  expect(JSON.stringify(answer.mock.calls.at(-1))).toContain(
    "Summary of earlier material",
  );
  expect(assistant.getState().answerContext?.last?.usedSummary).toBe(true);
});

test("chat, live compaction and the post-call report use independent models", async () => {
  const seen: string[] = [];
  const { assistant } = setup(({ model }) => ({
    ok: true,
    label: model,
    value: {
      model,
      reasoningEffort: "low",
      answer: ({ conversationKey }) => {
        seen.push(model + "/" + conversationKey.split(":")[0]);
        return Promise.resolve(model + " result");
      },
    },
  }));
  assistant.updateSettings({
    autoCompact: true,
    autoSummary: true,
    answer: {
      model: "fast-chat",
      compaction: { model: "small" },
      summary: { model: "deep" },
    },
  });
  const call = assistant.startSession({});
  for (let i = 0; i < 4; i++)
    await assistant.ask({ question: "Question " + i });
  await vi.waitFor(() =>
    expect(assistant.getState().answerContext?.compaction?.state).toBe("ready"),
  );
  await assistant.endSession();
  await vi.waitFor(() =>
    expect(assistant.getSession(call.id)?.summary?.text).toBe("deep result"),
  );
  expect(seen).toEqual([
    ...Array<string>(4).fill("fast-chat/live-assistant"),
    "small/live-compaction",
    "deep/live-summary",
  ]);
});
