import { deferred } from "../../test/deferred";
import { image, setup } from "../../test/question-fixture";
import type { LiveImageInput } from "@nestor/contracts";
import { expect, test, vi } from "vitest";

test("slow classification keeps only the latest request and folds overflow into capped suggestions", async () => {
  const { classify, hear, state, capture } = setup({
    smart: true,
    maxSuggestions: 2,
  });
  const slow = deferred<string>();
  classify.mockReturnValueOnce(slow.promise);
  for (let i = 0; i < 20; i++) hear("What is question " + i + "?");
  expect(state().lines).toHaveLength(20);
  expect(state().suggestions.map((s) => s.text)).toEqual([
    "What is question 18?",
    "What is question 17?",
  ]);
  expect(classify).toHaveBeenCalledOnce();
  slow.resolve('{"kind":"new","visual":true}');
  await vi.waitFor(() =>
    expect(state().turns[0]?.question).toBe("What is question 19?"),
  );
  expect(classify).toHaveBeenCalledTimes(2);
  expect(capture).not.toHaveBeenCalled();
});

test("a draft defers a pending image and new questions without sending any pixels", async () => {
  const { hear, draft, capture, state, answer } = setup();
  const slow = deferred<LiveImageInput>();
  capture.mockReturnValueOnce(slow.promise);
  hear("Explain this diagram.");
  draft("My own question");
  hear("And we need retries.");
  hear("What is a queue?");
  expect(state().suggestions.map((s) => s.text)).toEqual([
    "What is a queue?",
    "Explain this diagram. And we need retries.",
  ]);
  slow.resolve(image);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(answer).not.toHaveBeenCalled();
  expect(state().draft?.text).toBe("My own question");
  draft("");
  hear("How do you scale?");
  await vi.waitFor(() => expect(state().turns[0]?.status).toBe("done"));
});

test.each(["draft", "new source"])(
  "pending classification defers a visual question on %s",
  async (change) => {
    const { core, hear, draft, classify, state, capture } = setup({
      smart: true,
    });
    const slow = deferred<string>();
    classify.mockReturnValueOnce(slow.promise);
    if (change === "draft") draft("Typing");
    hear("Explain this chart.");
    if (change === "draft") draft("");
    else core.meetingChanged();
    slow.resolve('{"kind":"new","visual":true}');
    await vi.waitFor(() => expect(state().suggestions[0]?.visual).toBe(true));
    expect(capture).not.toHaveBeenCalled();
    expect(state().turns).toHaveLength(0);
  },
);

test("a stale auto image cannot overtake a newer typed turn between capture and dispatch", async () => {
  const { core, hear, capture, state, answer } = setup();
  const slow = deferred<LiveImageInput>();
  capture.mockReturnValueOnce(slow.promise);
  hear("Explain this diagram.");
  slow.resolve(image);
  await Promise.resolve();
  await core.ask({ question: "Typed", images: [] });
  expect(answer).toHaveBeenCalledOnce();
  expect(state().turns[0]).toMatchObject({
    question: "Typed",
    status: "done",
    attachments: [],
  });
});

test("overlapping speech never queues more background captures or sends obsolete images", async () => {
  const { hear, capture, state, answer } = setup({ maxSuggestions: 2 });
  const slow = deferred<LiveImageInput>();
  capture.mockReturnValueOnce(slow.promise);
  for (let i = 0; i < 12; i++) hear("Explain this chart " + i + "?");
  expect(capture).toHaveBeenCalledOnce();
  expect(state().suggestions).toHaveLength(2);
  slow.resolve(image);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(answer).not.toHaveBeenCalled();
});

test("edits survive a follow-up while the chosen image is being captured", async () => {
  const { core, hear, capture, state } = setup({ mode: "suggest" });
  const slow = deferred<LiveImageInput>();
  capture.mockReturnValueOnce(slow.promise);
  hear("Explain this diagram.");
  const id = state().suggestions[0]!.id;
  core.attachMeetingWindow(id, true);
  const sending = core.sendSuggestion({ id, question: "My edited question" });
  hear("And we need retries.");
  slow.resolve(image);
  expect(await sending).toMatchObject({
    question: "My edited question",
    sentAs: "edited",
    heard: "Explain this diagram.",
    attachments: [{ kind: "screenshot" }],
  });
  expect(state().suggestions[0]?.text).toContain("retries");
});

test.each(["dismiss", "detach", "target", "disable"] as const)(
  "a pending visual suggestion is cancelled on %s",
  async (action) => {
    const { core, hear, capture, state, answer } = setup({ mode: "suggest" });
    const slow = deferred<LiveImageInput>();
    capture.mockReturnValueOnce(slow.promise);
    hear("Explain this diagram.");
    const id = state().suggestions[0]!.id;
    core.attachMeetingWindow(id, true);
    const sending = core.sendSuggestion({ id, question: "My edit" });
    if (action === "dismiss") core.dismissSuggestion(id);
    if (action === "detach") core.attachMeetingWindow(id, false);
    if (action === "target") core.meetingChanged();
    if (action === "disable")
      core.updateSettings({ questions: { visuals: "manual" } });
    slow.resolve(image);
    await expect(sending).rejects.toThrow("No image sent");
    expect(answer).not.toHaveBeenCalled();
  },
);

test("a manual camera request takes priority over speech, then yields to Answer now", async () => {
  const { core, hear, capture, state } = setup();
  const slow = deferred<LiveImageInput>();
  capture.mockReturnValueOnce(slow.promise);
  const camera = core.screenshotAndAnswer("Inspect");
  hear("Explain this chart.");
  expect(state().suggestions[0]?.visual).toBe(true);
  expect(capture).toHaveBeenCalledOnce();
  hear("What else", false);
  await core.answerNow();
  slow.resolve(image);
  await expect(camera).rejects.toThrow("No image sent");
  expect(state().turns).toHaveLength(1);
  expect(state().turns[0]?.question).toBe("What else");
});

test("a sent automatic image is not offered again when speech arrives during its answer", async () => {
  const { hear, state, answer } = setup();
  const stream = deferred<string>();
  answer.mockReturnValueOnce(stream.promise);
  hear("Explain this chart.");
  await vi.waitFor(() => expect(state().turns[0]?.status).toBe("streaming"));
  hear("Why?");
  expect(state().suggestions.map((s) => s.text)).toEqual(["Why?"]);
  expect(answer.mock.calls[0]?.[0].signal.aborted).toBe(false);
  stream.resolve("done");
  await vi.waitFor(() => expect(state().turns[0]?.answer).toBe("done"));
});

test("speech arriving during a manual camera capture becomes a suggestion while the camera proceeds", async () => {
  const { hear, state, core, capture } = setup();
  const slow = deferred<LiveImageInput>();
  capture.mockReturnValueOnce(slow.promise);
  const pending = core.screenshotAndAnswer("Explain the error");
  hear("How would you scale this?");
  expect(state().turns).toHaveLength(0);
  slow.resolve(image);
  expect(await pending).toMatchObject({
    trigger: "screenshot",
    status: "done",
  });
  expect(state().suggestions[0]?.text).toBe("How would you scale this?");
});

test("speaker and meeting detection settings preserve a pending question and Answer now", async () => {
  const { core, hear, classify, state } = setup({ smart: true });
  const slow = deferred<string>();
  classify.mockReturnValueOnce(slow.promise);
  hear("What is a queue?");
  for (const key of [
    "speakerNames",
    "captionNames",
    "visualSpeaker",
    "discoverMeetings",
  ]) {
    core.updateSettings({ questions: { [key]: true } });
    expect(state().pendingQuestion).toBe("What is a queue?");
  }
  core.meetingChanged();
  expect(state().pendingQuestion).toBe("What is a queue?");
  expect((await core.answerNow()).question).toBe("What is a queue?");
  slow.resolve('{"kind":"new","visual":true}');
  expect(state().turns).toHaveLength(1);
});

test("manual visuals disable attachment on existing cards and lowering the cap trims them immediately", () => {
  const { core, hear, state } = setup({ mode: "suggest" });
  hear("Explain this diagram.");
  hear("Explain this chart.");
  const id = state().suggestions[0]!.id;
  core.attachMeetingWindow(id, true);
  core.updateSettings({ questions: { visuals: "manual", maxSuggestions: 1 } });
  expect(state().suggestions).toHaveLength(1);
  expect(state().suggestions[0]).toMatchObject({
    id,
    visual: false,
    includeWindow: false,
  });
  expect(() => core.attachMeetingWindow(id, true)).toThrow();
});

test("a named follow-up updates the same panelist's card across another speaker", () => {
  const { hear, speaker, state, core } = setup({
    speakerNames: true,
    mode: "suggest",
    smart: false,
  });
  speaker.mockReturnValue("Sam");
  hear("How would you scale a database?");
  const id = state().suggestions[0]!.id;
  speaker.mockReturnValue("Alex");
  hear("What is the purpose of an index?");
  speaker.mockReturnValue("Sam");
  hear("Assume ten reads per write.");
  expect(state().suggestions).toMatchObject([
    {
      id,
      speakerName: "Sam",
      text: "How would you scale a database? Assume ten reads per write.",
    },
    { speakerName: "Alex", text: "What is the purpose of an index?" },
  ]);
  core.dismissSuggestion(id);
  hear("And we need a backup.");
  expect(state().suggestions[0]?.text).toBe("And we need a backup.");
});

test("overlap stays editable without sending a garbled question to a model", async () => {
  const { hear, speaker, state, core, classify, answer, capture } = setup({
    speakerNames: true,
    smart: true,
  });
  speaker.mockReturnValue({ mixed: true });
  hear("How would you scale a million search tree for range queries?");
  expect(state().lines[0]?.speakerName).toBeUndefined();
  const card = state().suggestions[0]!;
  expect(card.mixed).toBe(true);
  expect(classify).not.toHaveBeenCalled();
  expect(answer).not.toHaveBeenCalled();
  expect(capture).not.toHaveBeenCalled();
  await core.sendSuggestion({
    id: card.id,
    question: "Which tree handles range queries?",
  });
  expect(state().turns[0]?.question).toBe("Which tree handles range queries?");
});
