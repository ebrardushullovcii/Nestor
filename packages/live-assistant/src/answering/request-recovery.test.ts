import { expect, test } from "vitest";
import { setup, image } from "../../test/question-fixture";
import { setup as meeting, packet } from "../../test/meeting-fixture";
import { deferred } from "../../test/deferred";

test.each(["retry", "shorter"] as const)(
  "a newer %s cancels a delayed screenshot before upload",
  async (action) => {
    const { core, capture, answer, state } = setup();
    if (action === "retry") answer.mockRejectedValueOnce(new Error("offline"));
    const old = await core.ask({ question: "First" });
    const late = deferred<typeof image>();
    capture.mockReturnValueOnce(late.promise);
    const shot = core.screenshotAndAnswer("Stale screenshot");
    const stream = deferred<string>();
    answer.mockReturnValueOnce(stream.promise);
    const revision = core.answerAction({
      sessionId: old.sessionId,
      turnId: old.id,
      action,
    });
    late.resolve(image);
    await expect(shot).rejects.toThrow("Request changed");
    stream.resolve("latest");
    expect((await revision).status).toBe("done");
    expect(answer).toHaveBeenCalledTimes(2);
    expect(state().turns).toHaveLength(2);
  },
);

test.each(["manual", "suggest", "automatic"] as const)(
  "missing route preserves %s question until an answer can start",
  async (mode) => {
    const { assistant: a, captions } = meeting(({ model }) =>
      model === "missing"
        ? { ok: false, label: "missing", detail: "No route" }
        : {
            ok: true,
            label: "ready",
            value: {
              model,
              reasoningEffort: "low",
              answer: () => Promise.resolve("ok"),
            },
          },
    );
    a.updateSettings({
      transcription: { streaming: true },
      questions: { mode, smart: false },
      answer: { model: "missing" },
      capture: { systemAudio: true },
    });
    const { id } = a.startSession({});
    const chunk = packet(id);
    a.receiveAudio(chunk);
    const question = "How would you design a database?";
    captions[0]!({ ...chunk, endOfUtterance: true }, question);
    await new Promise((resolve) => setImmediate(resolve));
    if (mode === "suggest")
      await expect(a.sendSuggestion()).rejects.toThrow("No route");
    await expect(a.answerNow()).rejects.toThrow("No route");
    expect(a.getState().turns).toHaveLength(0);
    if (mode === "manual") expect(a.getState().questionPreview).toBe(question);
    else expect(a.getState().suggestions[0]?.text).toBe(question);
    a.updateSettings({ answer: { model: "ready" } });
    expect((await a.answerNow()).question).toBe(question);
    expect(a.getState().suggestions).toHaveLength(0);
  },
);
test("Smart questions measures captured gaps despite a late transcript and a long second phrase", async () => {
  const { hear, advance, classify } = setup({ mode: "suggest", smart: true });
  const start = Date.now();
  hear("How do you test?", true, { start, end: start + 2000 });
  await new Promise((resolve) => setImmediate(resolve));
  advance(45000);
  hear("And what about integration?", true, {
    start: start + 2600,
    end: start + 11000,
  });
  await new Promise((resolve) => setImmediate(resolve));
  expect(
    JSON.parse(classify.mock.calls[1]![0].messages[0]!.text),
  ).toMatchObject({ gapMs: 600, previous: "How do you test?" });
});
