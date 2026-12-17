import { expect, test } from "vitest";
import { packet, setup } from "../../test/meeting-fixture";

test("the live window reports only selected context and the exact recent request", async () => {
  const { assistant, answer, captions } = setup();
  assistant.updateSettings({
    questions: { mode: "manual" },
    transcription: { streaming: true },
  });
  const call = assistant.startSession({
    jobId: 42,
    includeResume: true,
    includePrep: true,
  });
  expect(answer).not.toHaveBeenCalled();
  expect(assistant.getState().answerContext).toEqual({
    sessionId: call.id,
    includeMySpeech: false,
    posting: true,
    resume: true,
    prep: true,
    summaries: false,
  });
  const audio = packet(call.id);
  assistant.receiveAudio(audio);
  for (let i = 1; i <= 61; i++)
    captions[0]?.({ ...audio, endOfUtterance: true }, "Marker " + i + ".");
  for (let i = 1; i <= 4; i++) await assistant.ask({ question: "Turn " + i });
  expect(assistant.getState().answerContext?.last?.earlierTurns).toBe(false);
  await assistant.ask({
    question: "Next",
    images: [
      { name: "one.png", mimeType: "image/png", bytes: Uint8Array.of(1) },
    ],
  });
  const snapshot = assistant.getState().answerContext;
  expect(snapshot?.last).toMatchObject({
    lines: 60,
    turns: 3,
    earlierLines: true,
    earlierTurns: true,
    images: 1,
    prep: 0,
    summaries: 0,
  });
  expect(JSON.stringify(snapshot)).not.toMatch(/Marker|private CV|one.png/);
  const request = answer.mock.calls.at(-1)?.[0];
  expect(request?.messages.at(-1)?.text).toContain("Marker 2.");
  expect(request?.messages.at(-1)?.text).not.toContain("Marker 1.");
  expect(request?.messages[0]?.text).toContain("Turn 2");
  assistant.togglePause();
  expect(assistant.getState().answerContext).toEqual(snapshot);
  await assistant.endSession();
  expect(assistant.getState().answerContext).toBeNull();
  expect(assistant.getSession(call.id)?.lines).toHaveLength(61);
  assistant.startSession({});
  expect(assistant.getState().answerContext?.last).toBeUndefined();
});

test("a visual follow-up references the earlier analysis without resending media or mistaking it for the next image", async () => {
  const { assistant, answer } = setup();
  assistant.startSession({ interview: "technical" });
  const image = {
    name: "private-file.png",
    mimeType: "image/png" as const,
    bytes: Uint8Array.of(3, 4, 5),
  };
  answer.mockResolvedValueOnce("The spec says zero returns no rows.");
  await assistant.ask({ question: "Explain this code", images: [image] });
  await assistant.ask({ question: "What should I test?" });
  const follow = answer.mock.calls.at(-1)?.[0].messages;
  expect(follow?.at(-1)?.text).toContain("The spec says zero returns no rows.");
  expect(follow?.some((m) => m.images?.length)).toBe(false);
  expect(JSON.stringify(follow)).not.toContain("private-file");
  await assistant.ask({ question: "New task", images: [image] });
  const next = answer.mock.calls.at(-1)?.[0].messages.at(-1);
  expect(next?.images).toHaveLength(1);
  expect(next?.text).not.toContain("The spec says zero");
});
