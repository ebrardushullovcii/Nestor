import { expect, test } from "vitest";
import { deferred } from "../../test/deferred";
import { setup } from "../../test/question-fixture";

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
const modes = ["manual", "suggest", "automatic"] as const;

for (const from of modes) {
  test.each(modes.filter((mode) => mode !== from))(
    `switching from ${from} to %s updates the next question without replaying speech`,
    async (mode) => {
      const { core, state, hear, answer } = setup({ mode: from, smart: true });
      const id = state().session?.id;
      hear("What is a queue?");
      await settle();
      const sent = answer.mock.calls.length;
      core.updateSettings({ questions: { mode, waitForPauseMs: 1250 } });
      await settle();
      expect(answer).toHaveBeenCalledTimes(sent);
      expect(state().suggestions).toHaveLength(0);
      if (mode !== "manual") expect(state().questionPreview).toBe("");
      hear("Explain a database index.");
      await settle();
      expect(state().session?.id).toBe(id);
      expect(state().lines).toHaveLength(2);
      expect(state().suggestions).toHaveLength(mode === "suggest" ? 1 : 0);
      expect(answer).toHaveBeenCalledTimes(
        sent + (mode === "automatic" ? 1 : 0),
      );
      if (mode === "manual")
        expect((await core.answerNow()).question).toBe(
          "Explain a database index.",
        );
    },
  );
}

test.each(["continue", "wait"])(
  "manual keeps the full grouped question after %s",
  async (kind) => {
    const { core, state, hear, classify } = setup({
      mode: "suggest",
      smart: true,
    });
    if (kind === "wait")
      classify.mockResolvedValueOnce('{"kind":"wait","visual":false}');
    hear("How would you design a queue?");
    await settle();
    classify.mockResolvedValueOnce(JSON.stringify({ kind, visual: false }));
    hear("Assume ten million users.");
    await settle();
    const question = "How would you design a queue? Assume ten million users.";
    core.updateSettings({ questions: { mode: "manual" } });
    expect(state().questionPreview).toBe(question);
    expect((await core.answerNow()).question).toBe(question);
  },
);

test("manual cancels a pending decision and preserves an open caption", async () => {
  const { core, state, hear, classify } = setup({ smart: true });
  const late = deferred<string>();
  classify.mockReturnValueOnce(late.promise);
  hear("How do you debug?");
  hear("Explain the logs", false);
  core.updateSettings({ questions: { mode: "manual" } });
  late.resolve('{"kind":"new","visual":false}');
  await settle();
  expect(state().turns).toHaveLength(0);
  expect(state().questionPreview).toBe("Explain the logs");
  expect((await core.answerNow()).question).toBe("Explain the logs");
});

test("manual lets an answer already streaming finish", async () => {
  const { core, state, hear, answer } = setup({ mode: "automatic" });
  const pending = deferred<string>();
  answer.mockReturnValueOnce(pending.promise);
  hear("How do you debug?");
  await settle();
  expect(state().turns[0]?.status).toBe("streaming");
  core.updateSettings({ questions: { mode: "manual" } });
  pending.resolve("Here is the answer.");
  await settle();
  expect(state().turns[0]?.status).toBe("done");
  hear("What would you do next?");
  await settle();
  expect(answer).toHaveBeenCalledTimes(1);
});

test("editing automation settings in manual keeps Answer now available", async () => {
  const { core, hear, state } = setup({ mode: "manual" });
  hear("Explain the logs.");
  core.updateSettings({ questions: { smart: true, joinFollowUps: false } });
  expect(state().questionPreview).toBe("Explain the logs.");
  expect((await core.answerNow()).question).toBe("Explain the logs.");
});

test("manual uses the unfinished setup while the next decision is in flight", async () => {
  const { core, hear, classify, state } = setup({ smart: true });
  const late = deferred<string>();
  classify
    .mockResolvedValueOnce('{"kind":"wait","visual":false}')
    .mockReturnValueOnce(late.promise);
  hear("Suppose we have ten million users.");
  await settle();
  hear("How would you design a queue?");
  core.updateSettings({ questions: { mode: "manual" } });
  late.resolve('{"kind":"continue","visual":false}');
  await settle();
  const full =
    "Suppose we have ten million users. How would you design a queue?";
  expect(state().questionPreview).toBe(full);
  expect((await core.answerNow()).question).toBe(full);
  expect(state().turns).toHaveLength(1);
});
