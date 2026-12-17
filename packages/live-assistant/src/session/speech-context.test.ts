import { expect, test, vi } from "vitest";
import type { LiveStartSessionInput, LiveSpeaker } from "@nestor/contracts";
import { packet, setup } from "../../test/meeting-fixture";

function call(input: LiveStartSessionInput = { interview: "technical" }) {
  const { assistant, captions, answer } = setup();
  assistant.updateSettings({
    transcription: { streaming: true },
    questions: { mode: "manual" },
    capture: { microphone: true, systemAudio: true },
    autoCompact: true,
  });
  const { id } = assistant.startSession(input);
  const chunk = packet(id);
  assistant.receiveAudio(chunk);
  const say = (speaker: LiveSpeaker, text: string) =>
    captions[0]!({ ...chunk, speaker, endOfUtterance: true }, text);
  const ask = async () => {
    await assistant.ask({ question: "What now?" });
    return JSON.stringify(answer.mock.calls.at(-1)?.[0].messages);
  };
  return { assistant, answer, id, say, ask };
}

test.each([{ interview: "technical" as const }, { jobId: 42 }])(
  "interview %o keeps the microphone available for Review only",
  async (input) => {
    const { assistant, answer, id, say, ask } = call(input);
    say("them", "What should a zero limit return?");
    for (let n = 0; n < 70; n++) say("me", "Private proposal " + n);
    await Promise.resolve();
    expect(answer).not.toHaveBeenCalled();
    await assistant.answerNow();
    expect(JSON.stringify(answer.mock.calls[0])).not.toContain(
      "Private proposal",
    );
    expect(await ask()).toContain("zero limit");
    expect(assistant.getState().answerContext?.last).toMatchObject({
      lines: 1,
      earlierLines: false,
    });
    expect(assistant.getSession(id)?.lines).toHaveLength(71);
    await assistant.endSession();
    assistant.summarize(id);
    await vi.waitFor(() =>
      expect(JSON.stringify(answer.mock.calls.at(-1))).toContain(
        "Private proposal 69",
      ),
    );
  },
);

test("general calls include mic by default and switching off discards quoted answers and pending summaries", async () => {
  const { assistant, answer, say, ask } = call({});
  say("me", "Private proposal");
  answer.mockResolvedValueOnce("Repeating Private proposal");
  expect(await ask()).toContain("Private proposal");
  let finish!: (value: string) => void;
  answer.mockImplementationOnce(
    () =>
      new Promise<string>((resolve) => {
        finish = resolve;
      }),
  );
  for (let i = 1; i < 60; i++) say("me", "Private proposal " + i);
  await Promise.resolve();
  const request = answer.mock.calls.at(-1)?.[0];
  expect(request?.conversationKey).toContain("live-compaction:");
  assistant.updateSettings({ speechContext: { general: false } });
  expect(request?.signal.aborted).toBe(true);
  finish("Leaked summary");
  say("them", "Explain the complexity.");
  expect(await ask()).not.toMatch(/Private proposal|Leaked summary/);
  expect(assistant.getState().answerContext?.last?.turns).toBe(0);
  expect(assistant.getState().turns[0]?.answer).toContain("Private proposal");
  expect(assistant.getState().settings.speechContext.interviews).toBe(false);
});

test("compaction counts eligible speech and advances through sparse remote sequences", async () => {
  const { assistant, answer, say, ask } = call();
  for (let n = 0; n < 90; n++) {
    say("me", "Private proposal " + n);
    say("them", "Constraint " + n + ".");
    if (n === 59)
      await vi.waitFor(() =>
        expect(assistant.getState().answerContext?.compaction?.lines).toBe(30),
      );
  }
  await vi.waitFor(() =>
    expect(assistant.getState().answerContext?.compaction?.lines).toBe(60),
  );
  const batches = answer.mock.calls.map(([r]) => r.messages[0]!.text);
  expect(batches).toHaveLength(2);
  expect(batches[1]).toContain("Constraint 30.");
  expect(batches[1]).toContain("Constraint 59.");
  expect(batches.join("")).not.toMatch(/Private proposal|Constraint 60\./);
  expect(await ask()).not.toContain("Private proposal");
  expect(assistant.getState().answerContext?.last?.usedSummary).toBe(true);
  assistant.updateSettings({
    autoCompact: false,
    speechContext: { interviews: true },
  });
  expect(await ask()).toContain("Private proposal 89");
});

test("a microphone question cannot trigger an automatic answer", async () => {
  const { assistant, say, answer } = call();
  assistant.updateSettings({ questions: { mode: "automatic", smart: true } });
  say("me", "How would you build a distributed cache?");
  await Promise.resolve();
  expect(answer).not.toHaveBeenCalled();
  expect(assistant.getState().suggestions).toHaveLength(0);
});
