import { afterEach, expect, test, vi } from "vitest";
import { deferred } from "../../test/deferred";
import { setup } from "../../test/question-fixture";

afterEach(() => {
  vi.useRealTimers();
});

test.each([
  [undefined, 500],
  [300, 300],
  [850, 850],
  [30000, 2000],
] as const)(
  "the saved pause %s bounds the Smart questions decision to %i ms",
  async (pause, limit) => {
    vi.useFakeTimers();
    const { hear, classify, state } = setup({
      smart: true,
      mode: "suggest",
      ...(pause ? { waitForPauseMs: pause } : {}),
    });
    expect(state().settings.questions.waitForPauseMs).toBe(pause ?? 500);
    const late = deferred<string>();
    classify.mockReturnValueOnce(late.promise);
    hear("How would you scale this?");
    await vi.advanceTimersByTimeAsync(limit - 1);
    expect(state().suggestions).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(classify.mock.calls[0]?.[0].signal?.aborted).toBe(true);
    expect(state().suggestions[0]?.text).toBe("How would you scale this?");
    late.resolve('{"kind":"ignore","visual":false}');
    await vi.advanceTimersByTimeAsync(0);
    expect(state().suggestions).toHaveLength(1);
  },
);

test("time in the classifier queue counts toward the same limit", async () => {
  vi.useFakeTimers();
  const { hear, advance, classify, state } = setup({
    smart: true,
    mode: "suggest",
  });
  classify.mockReturnValue(deferred<string>().promise);
  hear("What is a queue?");
  advance(200);
  await vi.advanceTimersByTimeAsync(200);
  hear("How does it scale?");
  await vi.advanceTimersByTimeAsync(0);
  advance(300);
  await vi.advanceTimersByTimeAsync(300);
  expect(classify).toHaveBeenCalledTimes(2);
  expect(state().suggestions).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(200);
  expect(state().suggestions[0]?.text).toBe("How does it scale?");
});

test("a follow-up can use the full pause when the prior decision is stuck", async () => {
  vi.useFakeTimers();
  const { hear, advance, classify, state, capture } = setup({
    smart: true,
    mode: "suggest",
  });
  const stale = deferred<string>();
  classify
    .mockReturnValueOnce(stale.promise)
    .mockImplementationOnce(
      () =>
        new Promise((resolve) =>
          setTimeout(() => resolve('{"kind":"continue","visual":false}'), 350),
        ),
    );
  hear("How would you design a queue?");
  advance(200);
  await vi.advanceTimersByTimeAsync(200);
  hear("What happens under load?");
  await vi.advanceTimersByTimeAsync(350);
  expect(classify.mock.calls[0]?.[0].signal?.aborted).toBe(true);
  expect(state().suggestions.map((s) => s.text)).toEqual([
    "How would you design a queue? What happens under load?",
  ]);
  stale.resolve('{"kind":"new","visual":true}');
  await vi.advanceTimersByTimeAsync(500);
  expect(state().suggestions).toHaveLength(1);
  expect(capture).not.toHaveBeenCalled();
});

test("Answer now bypasses a pending decision and ignores its late reply", async () => {
  const { core, hear, classify, answer, state } = setup({ smart: true });
  const late = deferred<string>();
  classify.mockReturnValueOnce(late.promise);
  hear("How does it work?");
  await core.answerNow();
  expect(classify.mock.calls[0]?.[0].signal?.aborted).toBe(true);
  late.resolve('{"kind":"new","visual":false}');
  await new Promise((resolve) => setImmediate(resolve));
  expect(answer).toHaveBeenCalledOnce();
  expect(state().turns[0]?.trigger).toBe("answer_now");
  expect(state().suggestions).toEqual([]);
});

test("changing the pause keeps an open caption and its Answer now deduplication", async () => {
  const { core, hear, classify, answer, state } = setup({ smart: true });
  hear("What is a queue", false);
  core.updateSettings({ questions: { waitForPauseMs: 300 } });
  expect((await core.answerNow()).question).toBe("What is a queue");
  core.updateSettings({ questions: { waitForPauseMs: 850 } });
  hear("What is a queue?");
  expect(classify).not.toHaveBeenCalled();
  expect(answer).toHaveBeenCalledOnce();
  expect(state().lines[0]?.text).toBe("What is a queue?");
});

test("a shorter pause cannot leave the next question stuck behind a longer decision", async () => {
  vi.useFakeTimers();
  const { core, hear, classify, state } = setup({
    mode: "suggest",
    smart: true,
    waitForPauseMs: 1800,
  });
  classify.mockReturnValue(deferred<string>().promise);
  hear("How do you debug a service?");
  core.updateSettings({ questions: { waitForPauseMs: 300 } });
  hear("Which tools would you use?");
  expect(classify.mock.calls[0]?.[0].signal?.aborted).toBe(true);
  await vi.advanceTimersByTimeAsync(300);
  expect(state().suggestions).toMatchObject([
    { text: "How do you debug a service? Which tools would you use?" },
  ]);
});
