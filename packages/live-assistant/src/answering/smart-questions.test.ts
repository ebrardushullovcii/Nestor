import { deferred } from "../../test/deferred";
import type { LiveAnswerModel } from "@nestor/ai-providers";
import type {
  LiveAssistantSettingsPatch,
  LiveImageInput,
} from "@nestor/contracts";
import { createLiveAssistantStore } from "@nestor/db";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, test, expect, vi } from "vitest";
import { createLiveAssistant } from "../live-assistant";

const cleanups: Array<() => void> = [];
afterEach(() => cleanups.splice(0).forEach((clean) => clean()));
const image: LiveImageInput = {
  name: "meeting.jpg",
  mimeType: "image/jpeg",
  bytes: new Uint8Array([1, 2, 3]),
};
function setup(questions: LiveAssistantSettingsPatch["questions"]) {
  const folder = mkdtempSync(path.join(os.tmpdir(), "live-question-"));
  const store = createLiveAssistantStore({
    filePath: path.join(folder, "call.db"),
  });
  const captureScreen = vi.fn(() => Promise.resolve(image));
  const meeting = {
    selected: () => true,
    sharing: vi.fn(() => true),
    capture: vi.fn(() => Promise.resolve(image)),
    speaker: () => "Mira",
  };
  const classify = vi
    .fn<() => Promise<string>>()
    .mockResolvedValue('{"kind":"new","visual":false}');
  const answer = vi.fn<LiveAnswerModel["answer"]>((request) =>
    request.conversationKey.startsWith("live-intent:")
      ? classify()
      : Promise.resolve("answer"),
  );
  let now = Date.now();
  const core = createLiveAssistant({
    clock: () => now,
    store,
    meeting,
    captureScreen,
    routes: {
      transcription: () => ({
        ok: true,
        label: "synthetic",
        value: {
          id: "demo",
          label: "demo",
          transcribe: (chunk) =>
            Promise.resolve(new TextDecoder().decode(chunk.bytes)),
        },
      }),
      answer: ({ model }) => ({
        ok: true,
        label: "demo",
        value: { answer, model, reasoningEffort: "low" },
      }),
    },
  });
  cleanups.push(() => {
    core.shutdown();
    rmSync(folder, { recursive: true, force: true });
  });
  core.updateSettings({
    questions,
    answer: { compaction: { model: "small" }, vision: { model: "vision" } },
  });
  const session = core.startSession({ title: "test" });
  async function say(
    text: string,
    speaker: "me" | "them" = "them",
    gap = 1000,
  ) {
    now += gap;
    const when = new Date(now).toISOString();
    const count = core.getState().lines.length;
    core.receiveAudio({
      bytes: new TextEncoder().encode(text),
      mimeType: "audio/wav",
      speaker,
      sessionId: session.id,
      startedAt: when,
      endedAt: when,
      endOfUtterance: true,
    });
    await vi.waitFor(
      () => expect(core.getState().lines.length).toBe(count + 1),
      { interval: 5 },
    );
  }
  return {
    say,
    core,
    session,
    meeting,
    captureScreen,
    answer,
    classify,
    state: core.getState,
  };
}

test("local grouping reuses the card, keeps requirements, splits topics and offers an explicit revision after send", async () => {
  const { say, state, core, answer } = setup({ mode: "suggest" });
  await say("How would you design notifications?");
  const first = state().suggestions[0]!;
  await say("And let's assume we have ten million users.");
  await say("And we need email and SMS.");
  expect(state().suggestions).toHaveLength(1);
  expect(state().suggestions[0]).toMatchObject({
    id: first.id,
    continued: true,
  });
  expect(state().suggestions[0]?.text).toContain("ten million");
  expect(answer).not.toHaveBeenCalled();
  await core.sendSuggestion({ id: first.id, question: "My edit" });
  await say("One more constraint is cost.");
  expect(state().suggestions[0]).toMatchObject({ update: true });
  expect(state().turns[0]?.heard).toContain("SMS");
  await say("What is a queue?");
  await say("And we need retries.", "them", 21000);
  expect(state().suggestions).toHaveLength(3);
});
test("smart intent uses isolated short text, holds setup and ignores acknowledgments without losing the manual override", async () => {
  const { say, state, core, classify, answer } = setup({
    smart: true,
    mode: "automatic",
  });
  classify
    .mockResolvedValueOnce('{"kind":"ignore","visual":false}')
    .mockResolvedValueOnce('{"kind":"wait","visual":false}')
    .mockResolvedValueOnce('{"kind":"continue","visual":false}');
  await say("Great.");
  await say("Imagine a cluster.");
  await say("What if a node dies?");
  expect(state().turns.map((t) => t.question)).toEqual([
    "Imagine a cluster. What if a node dies?",
  ]);
  expect(answer.mock.calls[0]?.[0].messages[0]?.images).toBeUndefined();
  classify.mockResolvedValueOnce("invalid");
  await say("Thank you.");
  expect(state().turns).toHaveLength(1);
  await core.answerNow();
  expect(state().turns[1]?.question).toBe("Thank you.");
  core.updateSettings({ questions: { mode: "manual" } });
  await say("How do you design this?");
  expect(classify).toHaveBeenCalledTimes(4);
});
test("explicit visual suggestion sends the edited question and one targeted image through vision", async () => {
  const { say, state, core, meeting, answer, captureScreen } = setup({
    mode: "suggest",
    visuals: "suggest",
    speakerNames: true,
  });
  await say("Look at this code.");
  await say("My response.", "me");
  expect(state().lines.map((l) => l.speakerName)).toEqual(["Mira", undefined]);
  const card = state().suggestions[0]!;
  expect(card.visual).toBe(true);
  expect(meeting.capture).not.toHaveBeenCalled();
  core.attachMeetingWindow(card.id, true);
  const turn = await core.sendSuggestion({
    id: card.id,
    question: "Find the bug",
  });
  expect(turn).toMatchObject({
    question: "Find the bug",
    heard: "Look at this code.",
    model: "vision",
    attachments: [{ kind: "screenshot", byteSize: 3 }],
  });
  const message = answer.mock.calls[0]![0].messages.at(-1);
  expect(message?.images).toEqual([image]);
  expect(message?.text).toContain("Mira");
  expect(captureScreen).not.toHaveBeenCalled();
});
test("automatic visual capture requires a confirmed share, falls back to a card without sending pixels, and invalidates stale images", async () => {
  const { say, state, core, meeting, captureScreen } = setup({
    mode: "automatic",
    visuals: "automatic",
  });
  meeting.sharing.mockReturnValue(false);
  await say("Explain this chart.");
  expect(meeting.capture).not.toHaveBeenCalled();
  expect(state().suggestions[0]?.visual).toBe(true);
  meeting.sharing.mockReturnValue(true);
  await say("What is wrong with this query?");
  expect(state().turns[0]?.model).toBe("vision");
  const delayed = deferred<LiveImageInput>();
  meeting.capture.mockReturnValueOnce(delayed.promise);
  await say("Look at this function.");
  core.togglePause();
  delayed.resolve(image);
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(state().turns).toHaveLength(1);
  expect(captureScreen).not.toHaveBeenCalled();
});
test("a failed capture leaves the suggestion intact for retry", async () => {
  const { say, core, state, meeting } = setup({ visuals: "suggest" });
  await say("Explain this diagram.");
  core.attachMeetingWindow(state().suggestions[0]!.id, true);
  meeting.capture.mockRejectedValueOnce(new Error("Window closed"));
  await expect(
    core.sendSuggestion({
      id: state().suggestions[0]!.id,
    }),
  ).rejects.toThrow("Window closed");
  expect(state().suggestions).toHaveLength(1);
  expect(state().turns).toHaveLength(0);
});
test.each(["pause", "end", "manual", "answer"] as const)(
  "late classifier results after %s cannot send",
  async (action) => {
    const { say, core, state, classify, answer } = setup({
      smart: true,
      mode: "automatic",
      visuals: "automatic",
    });
    const pending = deferred<string>();
    classify.mockReturnValueOnce(pending.promise);
    await say("What is this?");
    if (action === "pause") core.togglePause();
    if (action === "manual")
      core.updateSettings({ questions: { mode: "manual" } });
    if (action === "end") await core.endSession();
    if (action === "answer") await core.answerNow();
    pending.resolve('{"kind":"new","visual":true}');
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(state().turns.length).toBe(action === "answer" ? 1 : 0);
    expect(answer.mock.calls[0]?.[0].signal.aborted).toBe(true);
  },
);

test("the send shortcut respects a window choice, but an old choice cannot follow a window change", async () => {
  const { core, say, state, meeting } = setup({ visuals: "suggest" });
  await say("Read this chart.");
  core.attachMeetingWindow(state().suggestions[0]!.id, true);
  expect((await core.sendSuggestion()).attachments[0]?.kind).toBe("screenshot");
  await say("What about this diagram?");
  core.attachMeetingWindow(state().suggestions[0]!.id, true);
  core.meetingChanged();
  expect((await core.sendSuggestion()).attachments).toHaveLength(0);
  expect(meeting.capture).toHaveBeenCalledTimes(1);
});
test("new questions during a stream stay available without cancelling the current answer", async () => {
  const { core, state, answer, say } = setup({ mode: "automatic" });
  const pending = deferred<string>();
  answer.mockReturnValueOnce(pending.promise);
  await say("How would you use a cache?");
  await say("What is a miss?");
  expect(state().suggestions[0]?.text).toBe("What is a miss?");
  expect(state().turns[0]?.status).toBe("streaming");
  pending.resolve("one");
  await vi.waitFor(() => expect(core.getState().turns[0]?.answer).toBe("one"));
});
test("a stopped share during capture cannot attach an image", async () => {
  const { state, say, meeting, answer } = setup({
    mode: "automatic",
    visuals: "automatic",
  });
  meeting.sharing.mockReturnValueOnce(true).mockReturnValue(false);
  await say("Explain this chart.");
  expect(answer).not.toHaveBeenCalled();
  expect(state().suggestions[0]?.visual).toBe(true);
});

test("the camera sends recent grouped speech with the selected window, even in manual screenshot mode", async () => {
  const { core, say, meeting, captureScreen } = setup({
    mode: "suggest",
    visuals: "manual",
  });
  await say("Explain this diagram.");
  await say("And we need retries.");
  expect(meeting.capture).not.toHaveBeenCalled();
  const turn = await core.screenshotAndAnswer("");
  expect(turn.question).toBe("Explain this diagram. And we need retries.");
  expect(meeting.capture).toHaveBeenCalledOnce();
  expect(captureScreen).not.toHaveBeenCalled();
});

test("a stale window capture cannot block an unrelated text answer", async () => {
  const { core, say, state, meeting } = setup({
    mode: "automatic",
    visuals: "automatic",
  });
  const slow = deferred<LiveImageInput>();
  meeting.capture.mockReturnValueOnce(slow.promise);
  await say("Explain this chart.");
  core.meetingChanged();
  expect(state().suggestions[0]?.text).toBe("Explain this chart.");
  await say("How do you retry?");
  expect(state().turns[0]?.question).toBe("How do you retry?");
  slow.resolve(image);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(state().turns).toHaveLength(1);
});
