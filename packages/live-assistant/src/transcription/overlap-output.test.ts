import { expect, test, vi } from "vitest";
import { deferred } from "../../test/deferred";
import { setup } from "../../test/question-fixture";

const original = "How would you build a secure reliable queue?";
const pair = [
  { speakerName: "Sam", text: "How do you secure a queue?" },
  { speakerName: "Alex", text: "What happens when the network fails?" },
];
function start(failure = false) {
  const pending = deferred<{ text: string; speakerName?: string }[]>();
  const overlap = {
    recover: vi.fn<
      (chunk: unknown, signal: AbortSignal) => typeof pending.promise
    >(() =>
      failure
        ? Promise.reject(new Error("worker unavailable"))
        : pending.promise,
    ),
    write: vi.fn(),
    clear: vi.fn(),
  };
  const overlapping = vi.fn<() => string[] | undefined>(() => ["Sam", "Alex"]);
  const call = setup(
    { speakerNames: true, recoverOverlap: true, smart: true },
    { overlap, overlapping },
  );
  call.speaker.mockReturnValue({ mixed: true });
  return { ...call, overlap, overlapping, pending };
}
test.each([true, false])(
  "holds both overlapping questions for review, names available = %s",
  async (named) => {
    const { state, hear, core, overlap, pending, classify, capture, answer } =
      start();
    hear("How would you", false);
    expect(overlap.write).toHaveBeenCalledOnce();
    expect(overlap.recover).not.toHaveBeenCalled();
    hear(original);
    expect(state().lines).toHaveLength(0);
    expect(overlap.recover).toHaveBeenCalledWith(
      expect.anything(),
      expect.any(AbortSignal),
      ["Sam", "Alex"],
    );
    pending.resolve(named ? pair : pair.map(({ text }) => ({ text })));
    await vi.waitFor(() => expect(state().lines).toHaveLength(2));
    const { lines, suggestions } = state();
    expect(lines.map((l) => l.speakerName)).toEqual(
      named ? ["Sam", "Alex"] : [undefined, undefined],
    );
    expect(lines.map((l) => l.text)).toEqual(pair.map((l) => l.text));
    expect(new Set(lines.map((l) => l.utteranceId)).size).toBe(2);
    expect(suggestions).toHaveLength(2);
    expect(suggestions.every((s) => s.mixed)).toBe(true);
    expect(classify).not.toHaveBeenCalled();
    expect(answer).not.toHaveBeenCalled();
    expect(capture).not.toHaveBeenCalled();
    await core.sendSuggestion({
      id: suggestions[0]!.id,
      question: "What if the network is down?",
    });
    expect(state().turns[0]?.question).toBe("What if the network is down?");
    const id = state().session!.id;
    await core.endSession();
    expect(core.getSession(id)?.lines.map((l) => l.speakerName)).toEqual(
      lines.map((l) => l.speakerName),
    );
  },
);
test.each(["error", "duplicate", "disable", "silent"])(
  "keeps the original once on %s",
  async (reason) => {
    const { state, hear, pending, core, answer } = start(reason === "error");
    hear(original);
    if (reason === "disable")
      core.updateSettings({ questions: { recoverOverlap: false } });
    pending.resolve(
      reason === "duplicate"
        ? [pair[0]!, pair[0]!]
        : reason === "silent"
          ? []
          : pair,
    );
    await vi.waitFor(() => expect(state().lines).toHaveLength(1));
    expect(state().lines[0]?.text).toBe(original);
    expect(state().suggestions[0]?.mixed).toBe(true);
    expect(answer).not.toHaveBeenCalled();
  },
);
test.each(["pause", "answer", "next"])(
  "ignores a late result after %s",
  async (action) => {
    const { state, hear, pending, core, overlap, overlapping } = start();
    hear(original);
    if (action === "pause") core.togglePause();
    if (action === "answer") await core.answerNow();
    if (action === "next") {
      overlapping.mockReturnValue(undefined);
      hear("And why?");
    }
    expect(overlap.recover.mock.calls[0]?.[1].aborted).toBe(true);
    pending.resolve(pair);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(state().lines.map((l) => l.text)).toEqual(
      action === "next" ? [original, "And why?"] : [original],
    );
    expect(state().turns).toHaveLength(action === "answer" ? 1 : 0);
  },
);
test("disabled recovery skips buffering and processing", () => {
  const { core, hear, overlap } = start();
  core.updateSettings({ questions: { recoverOverlap: false } });
  hear(original);
  expect(overlap.write).not.toHaveBeenCalled();
  expect(overlap.recover).not.toHaveBeenCalled();
});

test("ending stores an in-flight pair without launching an answer", async () => {
  const { state, hear, core, pending, answer, classify } = start();
  const id = state().session!.id;
  hear(original);
  const ending = core.endSession();
  pending.resolve(pair);
  await ending;
  expect(core.getSession(id)?.lines.map((l) => l.text)).toEqual(
    pair.map((v) => v.text),
  );
  expect(state().session).toBeNull();
  expect(answer).not.toHaveBeenCalled();
  expect(classify).not.toHaveBeenCalled();
});
