import { afterEach, expect, test, vi } from "vitest";
import { deferred } from "../../test/deferred";
import { setup } from "../../test/question-fixture";

afterEach(() => {
  vi.useRealTimers();
});

function slowCall() {
  vi.useFakeTimers();
  const call = setup({ mode: "automatic", smart: true, waitForPauseMs: 500 });
  call.classify.mockReturnValue(deferred<string>().promise);
  async function say(text: string, gap = 1600) {
    call.advance(gap);
    call.hear(text);
    await vi.advanceTimersByTimeAsync(501);
  }
  return { ...call, say };
}

test("a false pause after a request verb waits for the object", async () => {
  const { say, state } = slowCall();
  await say("How would you design");
  expect(state().turns).toHaveLength(0);
  await say("A payment service that never charges a customer twice?");
  expect(state().turns.map((t) => t.question)).toEqual([
    "How would you design A payment service that never charges a customer twice?",
  ]);
});

test("a late question keeps its setup through a backchannel", async () => {
  const { say, state } = slowCall();
  await say("Suppose we have a million daily users.");
  await say("Okay.");
  await say("What would you cache to reduce latency?");
  expect(state().turns.map((t) => t.question)).toEqual([
    "Suppose we have a million daily users. What would you cache to reduce latency?",
  ]);
});

test("a prompt wait decision survives the same gap and acknowledgment", async () => {
  const { classify, say, state } = slowCall();
  for (const kind of ["wait", "ignore", "continue"])
    classify.mockResolvedValueOnce(JSON.stringify({ kind, visual: false }));
  await say("Suppose we have a million daily users.");
  await say("Okay.");
  expect(state().pendingQuestion).toBe(
    "Suppose we have a million daily users.",
  );
  await say("What would you cache to reduce latency?");
  expect(state().turns.map((t) => t.question)).toEqual([
    "Suppose we have a million daily users. What would you cache to reduce latency?",
  ]);
});

test("timeout on the last fragment still uses an unfinished setup", async () => {
  const { classify, say, state } = slowCall();
  classify.mockResolvedValueOnce('{"kind":"wait","visual":false}');
  await say("Suppose we have a million daily users.");
  await say("What would you cache to reduce latency?");
  expect(classify.mock.calls.at(-1)?.[0].signal.aborted).toBe(true);
  expect(state().turns.map((t) => t.question)).toEqual([
    "Suppose we have a million daily users. What would you cache to reduce latency?",
  ]);
});

test("a setup can span multiple fragments and a 40 second pause", async () => {
  const { state, say } = slowCall();
  await say("Imagine we have a database");
  await say("That receives a million writes per second.");
  expect(state().turns).toHaveLength(0);
  await say("How would you prevent duplicate records?", 40000);
  expect(state().turns.map((t) => t.question)).toEqual([
    "Imagine we have a database That receives a million writes per second. How would you prevent duplicate records?",
  ]);
});

test("after a minute the next question stands alone", async () => {
  const { state, say } = slowCall();
  await say("Imagine a cluster.");
  await say("How would you prevent duplicate records?", 60001);
  expect(state().turns.map((t) => t.question)).toEqual([
    "How would you prevent duplicate records?",
  ]);
});

test("a complete prompt stays actionable when a setup and question come together", async () => {
  const { state, say } = slowCall();
  await say("Suppose a payment times out. How would you handle it?");
  expect(state().turns).toHaveLength(1);
});

test("two questions from different speakers cannot share an unfinished setup", async () => {
  const { core, state, say, speaker } = slowCall();
  core.updateSettings({ questions: { speakerNames: true } });
  speaker.mockReturnValue("Sam");
  await say("Suppose we have a million users.");
  speaker.mockReturnValue("Alex");
  await say("What is a database index?");
  expect(state().turns.map((t) => t.question)).toEqual([
    "What is a database index?",
  ]);
  speaker.mockReturnValue("Sam");
  await say("What would you cache?");
  expect(state().turns.at(-1)?.question).toBe(
    "Suppose we have a million users. What would you cache?",
  );
});

test("Answer now bypasses a pending setup without a late extra turn", async () => {
  const { state, say, core } = slowCall();
  await say("How would you handle");
  expect(state().turns).toHaveLength(0);
  expect((await core.answerNow()).question).toBe("How would you handle");
  expect(state().turns).toHaveLength(1);
});

test("a fresh subject can replace the setup", async () => {
  const { state, say } = slowCall();
  await say("Imagine a cluster.");
  await say("Different question. What is a database index?");
  expect(state().turns.map((t) => t.question)).toEqual([
    "Different question. What is a database index?",
  ]);
});

test("a second final arriving before the first decision retains the partial question", async () => {
  const { hear, state, advance } = slowCall();
  hear("How would you handle");
  advance(250);
  await vi.advanceTimersByTimeAsync(250);
  hear("A network failure during a payment?");
  advance(250);
  await vi.advanceTimersByTimeAsync(501);
  expect(state().suggestions).toHaveLength(0);
  expect(state().turns.map((t) => t.question)).toEqual([
    "How would you handle A network failure during a payment?",
  ]);
});

test("disabling grouping stops an unfinished setup carrying into the next question", async () => {
  const { say, core, state } = slowCall();
  core.updateSettings({ questions: { joinFollowUps: false } });
  await say("Imagine a database.");
  await say("How do you prevent duplicate records?");
  expect(state().turns.map((t) => t.question)).toEqual([
    "How do you prevent duplicate records?",
  ]);
});
