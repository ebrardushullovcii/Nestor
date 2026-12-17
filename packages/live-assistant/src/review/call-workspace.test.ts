import { expect, test, vi } from "vitest";
import { setup, packet } from "../../test/meeting-fixture";
const selected = { jobId: 42, interview: "technical" } as const;

test("prep, browsing, starting and ending stay free by default, including listing lookup", async () => {
  const { assistant, answer } = setup();
  expect(assistant.getState().settings).toMatchObject({
    autoBrief: false,
    autoCompany: false,
    autoRoles: false,
    autoCompare: false,
    autoSummary: false,
  });
  await assistant.prepare({ ...selected, action: "select" });
  const session = assistant.startSession({ ...selected, roundKey: "42:7" });
  expect(assistant.getState().brief?.openings).toBeUndefined();
  await assistant.prepare({
    ...selected,
    action: "openings",
    region: "Berlin",
  });
  expect(assistant.getState().brief?.openings?.roles[0]?.pay).toBe("EUR 90k");
  assistant.updateDraft({
    text: "Shared",
    source: crypto.randomUUID(),
    sequence: 1,
    sessionId: session.id,
  });
  assistant.togglePause();
  await assistant.prepare({
    ...selected,
    interview: "intro",
    action: "select",
    browse: true,
  });
  expect(assistant.getState()).toMatchObject({
    draft: { text: "Shared" },
    session: { status: "paused", roundKey: "42:7" },
    brief: { interview: "technical" },
    browsing: { interview: "intro" },
  });
  expect(assistant.completedRounds().size).toBe(0);
  await assistant.endSession();
  expect(assistant.completedRounds().has("42:7")).toBe(true);
  expect(assistant.listSessions()[0]?.roundKey).toBe("42:7");
  assistant.startSession({});
  assistant.updateDraft({
    text: "stale",
    source: crypto.randomUUID(),
    sequence: 2,
    sessionId: session.id,
  });
  expect(assistant.getState().draft).toBeNull();
  expect(answer).not.toHaveBeenCalled();
  assistant.deleteSession(session.id);
  expect(assistant.completedRounds().size).toBe(0);
});
test("enabled automation waits for start, then reuses results and compares actual pay", async () => {
  const { assistant, answer } = setup();
  assistant.updateSettings({
    autoRoles: true,
    autoCompany: true,
    autoBrief: true,
    autoCompare: true,
  });
  await assistant.prepare({ ...selected, action: "select" });
  expect(answer).not.toHaveBeenCalled();
  assistant.startSession(selected);
  await vi.waitFor(() =>
    expect(assistant.getState().brief).toMatchObject({
      summary: "Summary text",
      companySummary: "Summary text",
      comparison: "Summary text",
    }),
  );
  expect(answer).toHaveBeenCalledTimes(3);
  expect(answer.mock.calls[2]?.[0].messages[0]?.text).toContain("EUR 90k");
  await assistant.endSession();
  assistant.startSession(selected);
  await assistant.endSession();
  expect(answer).toHaveBeenCalledTimes(3);
});
test("automatic comparison alone waits for listings and honors a changed preference", async () => {
  const { assistant, answer } = setup();
  assistant.updateSettings({ autoCompare: true });
  assistant.startSession(selected);
  expect(answer).not.toHaveBeenCalled();
  await assistant.prepare({
    ...selected,
    action: "openings",
    region: "Berlin",
  });
  expect(answer).toHaveBeenCalledTimes(1);
  assistant.updateSettings({ autoCompare: false });
  await assistant.prepare({ ...selected, action: "openings", region: "Paris" });
  expect(assistant.getState().brief?.comparison).toBeNull();
  expect(answer).toHaveBeenCalledTimes(1);
  await assistant.prepare({ ...selected, action: "compare" });
  expect(answer).toHaveBeenCalledTimes(2);
});
test("interim interviewer speech is taken once, later captions stay in the transcript", async () => {
  const { assistant, captions, answer } = setup();
  assistant.updateSettings({
    transcription: { streaming: true },
    questions: { mode: "suggest" },
  });
  const { id } = assistant.startSession({});
  const input = packet(id);
  assistant.receiveAudio({ ...input, speaker: "me" });
  expect(assistant.getState().questionPreview).toBe("");
  assistant.receiveAudio(input);
  expect(assistant.getState().questionPreview).toBe("How do");
  captions[0]?.(input, "How do you test");
  expect((await assistant.answerNow()).question).toBe("How do you test");
  captions[0]?.(input, "How do you test it");
  expect(assistant.getState().questionPreview).toBe("");
  captions[0]?.({ ...input, endOfUtterance: true }, "How do you test it?");
  expect(assistant.getState().suggestions).toEqual([]);
  expect(assistant.getState().lines[0]?.text).toBe("How do you test it?");
  expect(answer).toHaveBeenCalledTimes(1);
});
