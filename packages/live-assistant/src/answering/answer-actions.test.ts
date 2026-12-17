import { afterEach, expect, test, vi } from "vitest";
import type { LiveTurn } from "@nestor/contracts";
import { setup, image } from "../../test/question-fixture";
import { deferred } from "../../test/deferred";
import { questionParts } from "./question-parts";

afterEach(() => {
  vi.useRealTimers();
});
const retry = (turn: LiveTurn) => ({
  sessionId: turn.sessionId,
  turnId: turn.id,
  action: "retry" as const,
});
test("retry uses the original screenshot, never recaptures, and leaves only metadata in history", async () => {
  const { core, capture, answer } = setup();
  answer.mockRejectedValueOnce(new Error("offline"));
  const failed = await core.screenshotAndAnswer("Read this");
  const done = await core.answerAction(retry(failed));
  expect(done.status).toBe("done");
  expect(capture).toHaveBeenCalledOnce();
  expect(answer.mock.calls.at(-1)?.[0].messages.at(-1)?.images).toEqual([
    image,
  ]);
  expect(
    core.getSession(done.sessionId)?.turns[0]?.attachments[0],
  ).not.toHaveProperty("bytes");
  expect(() => core.answerAction(retry(failed))).toThrow(/expired/);
});
test.each(["pause", "timeout", "privacy"])(
  "image retry expires on %s, including late failures",
  async (reason) => {
    vi.useFakeTimers();
    const { core, answer } = setup();
    const request = deferred<string>();
    answer.mockImplementationOnce(async () => {
      await request.promise;
      throw new Error("offline");
    });
    const result = core.ask({ question: "Read", images: [image] });
    if (reason === "pause") core.togglePause();
    if (reason === "privacy")
      core.updateSettings({ speechContext: { general: false } });
    request.resolve("");
    const failed = await result;
    if (reason === "timeout") vi.advanceTimersByTime(90001);
    expect(() => core.answerAction(retry(failed))).toThrow(
      /expired|speech settings/,
    );
    expect(answer).toHaveBeenCalledOnce();
  },
);
test("retry of a failed revision remains anchored to the selected older answer", async () => {
  const { core, answer } = setup();
  answer.mockResolvedValueOnce("Old topic 17");
  const selected = await core.ask({
    question: "How do you test? How would you deploy?",
  });
  await core.ask({ question: "Unrelated" });
  answer.mockRejectedValueOnce(new Error("offline"));
  const failed = await core.answerAction({
    ...retry(selected),
    action: "part",
    part: 1,
  });
  await core.ask({ question: "Another topic" });
  const result = await core.answerAction(retry(failed));
  expect(result.question).toBe("Expand on How would you deploy?");
  expect(answer.mock.calls.at(-1)?.[0].messages.at(-1)?.text).toContain(
    "Old topic 17",
  );
  core.updateSettings({ speechContext: { general: false } });
  expect(() =>
    core.answerAction({ ...retry(selected), action: "example" }),
  ).toThrow(/speech settings/);
});
test("an action never interrupts streaming or operates across sessions", async () => {
  const { core, answer } = setup();
  const done = await core.ask({ question: "First" });
  const request = deferred<string>();
  answer.mockReturnValueOnce(request.promise);
  const active = core.ask({ question: "Second" });
  expect(() =>
    core.answerAction({ ...retry(done), action: "shorter" }),
  ).toThrow(/finish/);
  request.resolve("answer");
  expect((await active).status).toBe("done");
  await core.endSession();
  core.startSession({});
  expect(() => core.answerAction(retry(done))).toThrow(/ended/);
});
test("explicit multiple requests are tracked without splitting compound nouns or unrelated statements", () => {
  expect(questionParts("Design a cache and explain eviction")).toEqual([
    "Design a cache",
    "explain eviction",
  ]);
  expect(questionParts("What about reads and writes?")).toEqual([]);
  expect(questionParts("What is the complexity? Great.")).toEqual([]);
});
test("a closing invitation becomes one optional suggestion with no screenshot", async () => {
  vi.useFakeTimers();
  const { core, hear, state, capture, answer } = setup({
    mode: "suggest",
    smart: true,
    waitForPauseMs: 500,
  });
  hear("Before we finish, do you have any questions for us?");
  await vi.advanceTimersByTimeAsync(1200);
  expect(state().suggestions).toMatchObject([{ closing: true }]);
  expect(capture).not.toHaveBeenCalled();
  expect(answer).not.toHaveBeenCalled();
  core.updateSettings({ interviewTools: { closingQuestions: false } });
  await core.sendSuggestion();
  expect(answer.mock.calls.at(-1)?.[0].system).not.toContain(
    "suggest two short",
  );
});

test("checklist updates reach both windows and survive pause, without touching chat or history", async () => {
  const { core, answer } = setup();
  const { sessionId, id: turnId } = await core.ask({
    question: "How would you design it? How would you test it?",
  });
  const events: unknown[] = [];
  core.subscribe((e) => {
    if (e.type === "checklists") events.push(e.checklists);
  });
  const check = { sessionId, turnId, part: 1, checked: true };
  core.markPart(check);
  core.togglePause();
  expect(core.getState().checklists).toEqual({ [turnId]: [1] });
  expect(() => core.markPart({ ...check, part: 2 })).toThrow();
  core.markPart({ ...check, checked: false });
  expect(events).toEqual([{ [turnId]: [1] }, {}]);
  core.markPart(check);
  expect(answer).toHaveBeenCalledOnce();
  await core.endSession();
  expect(core.getState().checklists).toEqual({});
  expect(() => core.markPart(check)).toThrow(/ended/);
  expect(core.getSession(sessionId)).not.toHaveProperty("checklists");
});
