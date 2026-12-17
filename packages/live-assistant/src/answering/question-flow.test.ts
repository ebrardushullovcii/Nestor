import type { LiveAnswerModel } from "@nestor/ai-providers";
import type {
  LiveAssistantSettingsPatch,
  LiveSpeaker,
} from "@nestor/contracts";
import { createLiveAssistantStore } from "@nestor/db";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";

import { createLiveAssistant, type LiveAssistant } from "../live-assistant";

const cleanup: Array<() => void> = [];
afterEach(() => cleanup.splice(0).forEach((step) => step()));

/** Answers everything, except small talk, which it says needs no answer. */
const model: LiveAnswerModel = {
  model: "fake-model",
  reasoningEffort: "low",
  answer: ({ messages }) =>
    Promise.resolve(
      messages.at(-1)?.text.includes("Nice weather")
        ? "NO_ANSWER: just small talk"
        : "an answer",
    ),
};

function call(questions: LiveAssistantSettingsPatch["questions"]) {
  const folder = mkdtempSync(path.join(os.tmpdir(), "nestor-live-flow-"));
  const assistant = createLiveAssistant({
    store: createLiveAssistantStore({ filePath: path.join(folder, "db") }),
    routes: {
      transcription: () => ({
        ok: true,
        label: "fake",
        value: {
          id: "fake",
          label: "fake",
          transcribe: (chunk) =>
            Promise.resolve(new TextDecoder().decode(chunk.bytes)),
        },
      }),
      answer: () => ({ ok: true, value: model, label: "fake" }),
    },
    captureScreen: () => Promise.reject(new Error("unused")),
  });
  cleanup.push(() => {
    assistant.shutdown();
    rmSync(folder, { recursive: true, force: true });
  });
  assistant.updateSettings({ questions });
  const session = assistant.startSession({ title: "Call", context: "" });
  /** Sends one chunk and waits until it is handled; "" is a silent chunk. */
  const say = async (
    text: string,
    speaker: LiveSpeaker = "them",
    endOfUtterance?: boolean,
  ) => {
    const lines = assistant.getState().lines.length + (text ? 1 : 0);
    assistant.receiveAudio({
      sessionId: session.id,
      speaker,
      endOfUtterance,
      mimeType: "audio/webm",
      bytes: new TextEncoder().encode(text),
      startedAt: session.startedAt,
      endedAt: session.startedAt,
    });
    await vi.waitFor(() =>
      expect(assistant.getState().lines).toHaveLength(lines),
    );
  };
  return { assistant, say, session };
}

const texts = (assistant: LiveAssistant) =>
  assistant.getState().suggestions.map((suggestion) => suggestion.text);

describe("what happens to their speech", () => {
  test("microphone speech cannot trigger an early automatic answer", async () => {
    const { assistant, say } = call({
      mode: "automatic",
      waitForPauseMs: 5000,
    });
    await say("How would you scale the queue?");
    await say("Private aside", "me");
    expect(assistant.getState().turns).toHaveLength(0);
    await say("Assume a million writes a day.");
    await say("");
    await vi.waitFor(() =>
      expect(assistant.getState().turns[0]?.status).toBe("done"),
    );
    const question = assistant.getState().turns[0]?.question;
    expect(question).toContain("million writes");
    expect(question).not.toContain("Private aside");
  });

  test("suggest: an utterance ends on my line, a silent chunk or the pause; newest first, capped", async () => {
    const { assistant, say } = call({
      mode: "suggest",
      waitForPauseMs: 200,
      maxSuggestions: 2,
    });
    await say("Tell me about");
    await say("your last role.");
    await say("Sure.", "me");
    await say("Why leave?");
    await say("");
    await say("Any questions for us?");
    expect(texts(assistant)).toEqual([
      "Why leave?",
      "Tell me about your last role.",
    ]);

    await vi.waitFor(() =>
      expect(texts(assistant)[0]).toBe("Any questions for us?"),
    );
    expect(texts(assistant)).toEqual(["Any questions for us?", "Why leave?"]);
    expect(assistant.getState().turns).toEqual([]);
  });

  test("suggest: send as is, edit then send, or dismiss; only sent ones become turns", async () => {
    const { assistant, say } = call({ mode: "suggest" });
    for (const text of ["First?", "Second?", "Third?"]) {
      await say(text);
      await say("");
    }
    const [third, second, first] = assistant.getState().suggestions;

    expect(await assistant.sendSuggestion()).toMatchObject({
      trigger: "suggestion",
      question: "Third?",
      heard: "Third?",
      sentAs: "as_is",
    });
    const edited = await assistant.sendSuggestion({
      id: String(first?.id),
      question: "First, but sharper?",
    });
    expect(edited).toMatchObject({
      question: "First, but sharper?",
      heard: "First?",
      sentAs: "edited",
    });
    expect(edited.utteranceId).toBeTruthy();
    expect(edited.utteranceId).toBe(assistant.getState().lines[0]?.utteranceId);
    assistant.dismissSuggestion(second?.id);

    expect(third?.text).toBe("Third?");
    expect(assistant.getState().suggestions).toEqual([]);
    expect(assistant.getState().turns.map((turn) => turn.sentAs)).toEqual([
      "as_is",
      "edited",
    ]);
    await expect(assistant.sendSuggestion()).rejects.toThrow("no suggestion");
  });

  test("continuous capture waits for their actual pause even across overlap, then a live mode change uses the latest speech", async () => {
    const { assistant, say } = call({ mode: "suggest", waitForPauseMs: 200 });
    await say("Walk me through", "them", false);
    await say("Mm hmm.", "me", true);
    await new Promise((resolve) => setTimeout(resolve, 220));
    expect(texts(assistant)).toEqual([]);
    await say("the design.", "them", true);
    expect(texts(assistant)).toEqual(["Walk me through the design."]);
    const { lines, suggestions } = assistant.getState();
    expect(lines[0]?.utteranceId).toBeTruthy();
    expect(lines[2]?.utteranceId).toBe(lines[0]?.utteranceId);
    expect(suggestions[0]?.utteranceId).toBe(lines[0]?.utteranceId);
    assistant.updateSettings({ questions: { mode: "manual" } });
    expect(texts(assistant)).toEqual([]);
    await say("One more thing.", "them", true);
    expect((await assistant.answerNow()).question).toBe("One more thing.");
  });

  test("a pause marker cannot evict a queued part of the same question", async () => {
    const { assistant, session } = call({ mode: "automatic" });
    for (const text of ["How", "would you", "test it?", ""]) {
      assistant.receiveAudio({
        sessionId: session.id,
        speaker: "them",
        mimeType: "audio/wav",
        startedAt: session.startedAt,
        endedAt: session.startedAt,
        bytes: new TextEncoder().encode(text),
        endOfUtterance: !text,
      });
    }
    await vi.waitFor(() =>
      expect(assistant.getState().turns.map((t) => t.question)).toEqual([
        "How would you test it?",
      ]),
    );
  });

  test("manual: nothing is offered; answer now takes what they are still saying", async () => {
    const { assistant, say } = call({ mode: "manual", waitForPauseMs: 30_000 });
    await say("Walk me through");
    await say("the design.");

    const turn = await assistant.answerNow();
    expect(turn).toMatchObject({
      trigger: "answer_now",
      heard: "Walk me through the design.",
    });
    await say("");
    expect(assistant.getState().suggestions).toEqual([]);
    expect(assistant.getState().turns).toHaveLength(1);
  });

  test("automatic: what needs no answer is kept as a short skipped turn", async () => {
    const { assistant, say } = call({ mode: "automatic" });
    await say("Nice weather today.");
    await say("");

    await vi.waitFor(() =>
      expect(assistant.getState().turns[0]?.status).toBe("skipped"),
    );
    expect(assistant.getState().turns[0]?.answer).toBe("just small talk");
  });
});

test.each(["suggest", "automatic", "manual"] as const)(
  "consuming an open chunk in %s suppresses the rest up to its pause",
  async (mode) => {
    const { assistant, say } = call({ mode });
    await say("My own words", "me", true);
    expect(assistant.getState().questionPreview).toBe("");
    await say("What are", "them", false);
    await say("the tradeoffs", "them", false);
    expect(assistant.getState().questionPreview).toBe("What are the tradeoffs");
    expect((await assistant.answerNow()).question).toBe(
      "What are the tradeoffs",
    );
    await say("of this approach?", "them", true);
    expect(assistant.getState().questionPreview).toBe("");
    expect(assistant.getState().suggestions).toHaveLength(0);
    expect(assistant.getState().turns).toHaveLength(1);
    await say("A follow-up?", "them", true);
    expect(assistant.getState().questionPreview).toBe(
      mode === "manual" ? "A follow-up?" : "",
    );
    if (mode === "manual")
      expect((await assistant.answerNow()).question).toBe("A follow-up?");
    if (mode === "suggest") expect(texts(assistant)).toEqual(["A follow-up?"]);
    if (mode === "automatic")
      expect(assistant.getState().turns).toHaveLength(2);
  },
);

test("no empty requests or repeated answers across quick controls and hotkeys", async () => {
  const { assistant, say } = call({ mode: "suggest" });
  await expect(assistant.answerNow()).rejects.toThrow("Waiting");
  await say("Can you explain?", "them", true);
  assistant.updateSettings({ questions: { mode: "manual" } });
  expect(assistant.getState().questionPreview).toBe("Can you explain?");
  await assistant.answerNow();
  await expect(assistant.answerNow()).rejects.toThrow("Waiting");
  assistant.updateSettings({ questions: { mode: "automatic" } });
  await say("Another one?", "them", true);
  await expect(assistant.answerNow()).rejects.toThrow("Waiting");
  expect(assistant.getState().turns).toHaveLength(2);
});
