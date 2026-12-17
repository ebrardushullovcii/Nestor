import { expect, test, vi } from "vitest";
import { setup } from "../../test/meeting-fixture";

const job = { jobId: 42, interview: "technical" } as const;
const ask = {
  ...job,
  action: "ask",
  context: "",
  question: "Prep only",
} as const;

test("prep separates the candidate's notes and request from job reference data", async () => {
  const { assistant, answer } = setup();
  await assistant.prepare({ ...job, action: "select" });
  const context = "I worked on Violet-617. My retry queue was Pine-42.";
  const question = "What was my project and queue?";
  await assistant.prepare({ ...ask, context, question });
  const text = answer.mock.calls[0]![0].messages[0]!.text;
  const [reference, notes, request] = text.split("\n\n");
  expect(reference).toContain("posting");
  expect(reference).not.toMatch(/Violet-617|Pine-42/);
  expect(notes).toBe("My notes for this interview\n" + context);
  expect(request).toBe("My request\n" + question);
});

test("live answers share only selected job memory and never copy it into call history", async () => {
  const { assistant, answer } = setup();
  await assistant.prepare({ ...job, action: "select" });
  answer.mockResolvedValueOnce("Earlier preparation");
  await assistant.prepare(ask);
  const first = assistant.startSession(job);
  await assistant.ask({ question: "First round" });
  expect(JSON.stringify(answer.mock.calls.at(-1))).not.toContain(
    "Earlier preparation",
  );
  await assistant.endSession();
  answer.mockResolvedValueOnce("Second round will cover queues");
  assistant.summarize(first.id);
  await vi.waitFor(() =>
    expect(assistant.getSession(first.id)?.summary?.text).toContain(
      "cover queues",
    ),
  );
  assistant.startSession(job);
  await assistant.ask({ question: "Default" });
  expect(JSON.stringify(answer.mock.calls.at(-1))).not.toMatch(
    /cover queues|Earlier preparation/,
  );
  await assistant.endSession();
  const active = assistant.startSession({
    ...job,
    includePrep: true,
    includeSummaries: true,
  });
  await assistant.ask({ question: "What next?" });
  const message = answer.mock.calls.at(-1)?.[0].messages[0]?.text;
  expect(message).toContain("Earlier preparation");
  expect(message).toContain("cover queues");
  expect(message).not.toContain("First round");
  expect(JSON.stringify(assistant.getSession(active.id))).not.toMatch(
    /cover queues|Earlier preparation/,
  );
  await assistant.prepare({ ...job, action: "clearChat" });
  assistant.deleteSession(first.id);
  await assistant.ask({ question: "Again" });
  expect(JSON.stringify(answer.mock.calls.at(-1))).not.toMatch(
    /cover queues|Earlier preparation/,
  );
});

test("history uses three completed turns, skipping failed and current turns", async () => {
  const { assistant, answer } = setup();
  assistant.startSession(job);
  for (const question of ["One", "Two", "Three", "Four"])
    await assistant.ask({ question });
  answer.mockRejectedValueOnce(new Error("failed"));
  await assistant.ask({ question: "Failed" });
  await assistant.ask({ question: "Next" });
  const messages = answer.mock.calls.at(-1)![0].messages;
  expect(messages.map((m) => m.role)).toEqual([
    "user",
    "assistant",
    "user",
    "assistant",
    "user",
    "assistant",
    "user",
  ]);
  expect(messages[0]?.text).toContain("posting");
  expect(messages[0]?.text).toContain("Two");
  expect(messages[6]?.text).toContain("Next");
  expect(JSON.stringify(messages)).not.toMatch(/Failed|One/);
});

test("streaming prep replaces a retried reply and discards late events after changing rounds", async () => {
  const { assistant, answer } = setup();
  await assistant.prepare({ ...job, action: "select" });
  let finish!: (value: string) => void;
  answer.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const sent = assistant.prepare(ask);
  const request = answer.mock.calls[0]![0];
  request.onText("old", false);
  expect(assistant.getState().brief?.pendingChat?.answer).toBe("old");
  request.onText("", true);
  request.onText("new", false);
  expect(assistant.getState().brief?.pendingChat).toEqual({
    question: "Prep only",
    answer: "new",
  });
  expect(assistant.getState().brief?.chat).toEqual([]);
  await assistant.prepare({ ...job, action: "select", interview: "intro" });
  request.onText("late", false);
  finish("new");
  await sent;
  expect(assistant.getState().brief?.pendingChat).toBeFalsy();
  expect(assistant.getState().brief?.chat).toEqual([]);
  await assistant.prepare({ ...job, action: "select" });
  expect(assistant.getState().brief?.chat).toEqual([]);
});
