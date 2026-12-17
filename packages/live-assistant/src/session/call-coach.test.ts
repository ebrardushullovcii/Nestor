import { expect, test, vi } from "vitest";
import { packet, setup } from "../../test/meeting-fixture";
import { deferred } from "../../test/deferred";

const practice = {
  jobId: 42,
  interview: "technical" as const,
  context: "Chosen story",
  resume: false,
  posting: true,
  history: [],
  finish: false,
};
test("practice uses only selected material and carries real replies without recording a round", async () => {
  const { assistant, answer } = setup();
  assistant.updateSettings({
    interviewTools: {
      stories: [
        {
          id: crypto.randomUUID(),
          title: "Private",
          body: "unselected example",
        },
      ],
    },
  });
  const prompt = await assistant.practice(practice);
  const first = JSON.stringify(answer.mock.calls[0]);
  expect(first).toContain("Designer");
  expect(first).toContain("Chosen story");
  expect(first).not.toMatch(/private CV|unselected example/);
  await assistant.practice({
    ...practice,
    resume: true,
    history: [{ prompt, reply: "I shipped the cache" }],
    finish: true,
  });
  expect(JSON.stringify(answer.mock.calls[1])).toMatch(/private CV/);
  expect(JSON.stringify(answer.mock.calls[1])).toContain("I shipped the cache");
  expect(assistant.listSessions()).toEqual([]);
  expect(assistant.completedRounds().size).toBe(0);
});
test("starting a call cancels unfinished practice; a late response cannot replace live work", async () => {
  const { assistant, answer } = setup();
  const model = deferred<string>();
  answer.mockReturnValueOnce(model.promise);
  const pending = assistant.practice(practice);
  assistant.startSession({});
  expect(answer.mock.calls[0]?.[0].signal.aborted).toBe(true);
  model.resolve("late");
  await expect(pending).rejects.toThrow(/cancel/);
  expect(() => assistant.practice(practice)).toThrow(/End the call/);
  expect(assistant.getState().turns).toEqual([]);
});
function interview() {
  const { assistant, answer, captions } = setup();
  assistant.updateSettings({
    capture: { microphone: true, systemAudio: true },
    questions: { mode: "manual" },
    transcription: { streaming: true },
    interviewTools: { vocabulary: "cube net ease = Kubernetes" },
  });
  const { id } = assistant.startSession({
    jobId: 42,
    interview: "technical",
    context: "private context",
  });
  const chunk = packet(id);
  assistant.receiveAudio(chunk);
  const say = (text: string, speaker: "them" | "me" = "them") =>
    captions[0]!({ ...chunk, speaker, endOfUtterance: true }, text);
  say("Send your cube net ease plan by Friday.");
  say("I will send my design.", "me");
  const [line, mic] = assistant.getState().lines;
  return {
    assistant,
    answer,
    id,
    say,
    edit: { sessionId: id, lineId: line!.id, name: "Sam" },
    mic,
  };
}
test("speaker correction affects the next prompt and review, invalidates stale summaries and rejects self or foreign edits", async () => {
  const { assistant, answer, id, edit, mic } = interview();
  expect(() => assistant.editSpeaker({ ...edit, lineId: mic!.id })).toThrow();
  expect(() =>
    assistant.editSpeaker({ ...edit, sessionId: "wrong" }),
  ).toThrow();
  assistant.editSpeaker(edit);
  await assistant.ask({ question: "What is due?" });
  const message = JSON.stringify(answer.mock.calls[0]);
  expect(message).toContain("Sam");
  expect(message).toContain("Kubernetes");
  expect(message).not.toContain("my design");
  await assistant.endSession();
  assistant.summarize(id);
  await vi.waitFor(() =>
    expect(assistant.getSession(id)?.summary?.text).toBeTruthy(),
  );
  assistant.editSpeaker({ ...edit, name: "Alex" });
  expect(assistant.getSession(id)?.summary?.error).toContain("Regenerate");
  expect(assistant.getSession(id)?.lines[0]?.speakerName).toBe("Alex");
  assistant.editSpeaker({ ...edit, name: "" });
  expect(assistant.getSession(id)?.lines[0]?.speakerName).toBeFalsy();
});
test("follow-up uses spoken evidence without notes, private context or chat; progress follows session deletion", async () => {
  const { assistant, answer, id, edit } = interview();
  assistant.editSpeaker(edit);
  assistant.addNote({ sessionId: id, body: "private note" });
  await assistant.ask({ question: "private prompt" });
  await assistant.endSession();
  await assistant.draftEmail(id);
  const email = JSON.stringify(answer.mock.calls.at(-1)?.[0].messages);
  expect(email).toContain("Friday");
  expect(email).toContain("Sam");
  expect(email).toContain("my design");
  expect(email).not.toMatch(/private|Summary text/);
  const reflection = {
    sessionId: id,
    result: "Better examples",
    goal: "Clarify deadlines",
  };
  assistant.reflect(reflection);
  expect(assistant.progress()).toMatchObject([
    { ...reflection, replies: 1, questions: 1 },
  ]);
  expect(assistant.getSession(id)?.reflection?.goal).toBe(reflection.goal);
  assistant.deleteSession(id);
  expect(assistant.progress()).toEqual([]);
});
