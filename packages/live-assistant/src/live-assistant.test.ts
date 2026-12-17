import {
  fakeEngine,
  fakeModel,
  audio,
  prompts,
} from "../test/assistant-fixture";
import type {
  LiveAnswerModel,
  LiveTranscriptionEngine,
} from "@nestor/ai-providers";
import type { LiveAssistantEvent } from "@nestor/contracts";
import { createLiveAssistantStore } from "@nestor/db";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";

import type { LiveRouteFactories } from "./live-routes";
import { createLiveAssistant, type LiveAssistant } from "./live-assistant";

const folders: string[] = [];
const open: LiveAssistant[] = [];

afterEach(() => {
  for (const assistant of open.splice(0)) assistant.shutdown();
  for (const folder of folders.splice(0))
    rmSync(folder, { recursive: true, force: true });
});

function setup(
  options: {
    engine?: LiveTranscriptionEngine;
    model?: LiveAnswerModel | null;
    answer?: LiveRouteFactories["answer"];
    filePath?: string;
  } = {},
) {
  const filePath = options.filePath ?? path.join(newFolder(), "live.sqlite");
  const events: LiveAssistantEvent[] = [];
  const model = options.model === undefined ? fakeModel : options.model;
  const assistant = createLiveAssistant({
    store: createLiveAssistantStore({ filePath }),
    routes: {
      transcription: () => ({
        ok: true,
        value: options.engine ?? fakeEngine(),
        label: "fake",
      }),
      answer:
        options.answer ??
        (() =>
          model
            ? { ok: true, value: model, label: "fake" }
            : { ok: false, label: "none", detail: "Add an API key." }),
    },
    captureScreen: () =>
      Promise.resolve({
        name: "screen.png",
        mimeType: "image/png",
        bytes: new Uint8Array([1]),
      }),
  });
  assistant.subscribe((event) => events.push(event));
  open.push(assistant);
  return { assistant, events, filePath };
}

function newFolder(): string {
  const folder = mkdtempSync(path.join(os.tmpdir(), "nestor-live-core-"));
  folders.push(folder);
  return folder;
}

describe("createLiveAssistant", () => {
  test("in automatic mode answers their whole utterance, transcribing one chunk at a time", async () => {
    const engine = fakeEngine();
    const { assistant } = setup({ engine });
    assistant.updateSettings({ questions: { mode: "automatic" } });
    const session = assistant.startSession({ title: "", context: "Backend" });
    assistant.receiveAudio(audio(session.id, "I'm working on it.", "me"));
    assistant.receiveAudio(audio(session.id, "How would you"));
    assistant.receiveAudio(audio(session.id, "scale a queue?"));
    await vi.waitFor(() => expect(assistant.getState().lines).toHaveLength(3));
    assistant.receiveAudio(audio(session.id, ""));

    await vi.waitFor(() =>
      expect(assistant.getState().turns[0]?.status).toBe("done"),
    );
    const [turn] = assistant.getState().turns;
    const question = "How would you scale a queue?";
    expect(turn).toMatchObject({
      trigger: "detected_question",
      question,
      heard: question,
    });
    expect(prompts.at(-1)).toContain(`They said: ${question}`);
    expect(engine.mostAtOnce).toBe(1);
  });

  test("pause drops new audio and results that finish after it", async () => {
    let release = () => undefined as void;
    const engine = fakeEngine(
      new Promise<void>((resolve) => (release = resolve)),
    );
    const { assistant } = setup({ engine });
    const session = assistant.startSession({ title: "Call", context: "" });
    assistant.receiveAudio(audio(session.id, "Why this team?"));
    assistant.togglePause();
    assistant.receiveAudio(audio(session.id, "Are you there?"));
    release();

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(engine.calls).toBe(1);
    expect(assistant.getState()).toMatchObject({
      lines: [],
      turns: [],
      session: { status: "paused" },
    });
  });

  test("the latest question wins and the cancelled turn keeps its partial text", async () => {
    const { assistant } = setup();
    assistant.startSession({ title: "Call", context: "" });
    const first = assistant.ask({ question: "slow one", images: [] });
    const second = await assistant.ask({ question: "fast one", images: [] });

    expect(await first).toMatchObject({
      status: "cancelled",
      answer: "partial",
      error: null,
    });
    expect(second).toMatchObject({
      status: "done",
      answer: "answered with 0 images",
    });
    const shot = await assistant.screenshotAndAnswer("");
    expect(shot).toMatchObject({
      trigger: "screenshot",
      answer: "answered with 1 images",
    });
    expect(shot.attachments).toEqual([
      {
        kind: "screenshot",
        name: "screen.png",
        mimeType: "image/png",
        byteSize: 1,
      },
    ]);
  });

  test("routes technical calls, images and summaries independently and restores inheritance", async () => {
    const seen: string[] = [];
    const { assistant, filePath } = setup({
      answer: ({ model }) =>
        model === "missing"
          ? { ok: false, label: model, detail: "Missing image key" }
          : {
              ok: true,
              label: model,
              value: {
                ...fakeModel,
                model,
                answer: () => {
                  seen.push(model);
                  return Promise.resolve("reply");
                },
              },
            },
    });
    assistant.updateSettings({
      answer: {
        model: "chat",
        technical: { model: "code" },
        vision: { model: "images" },
        summary: { model: "notes" },
      },
      capture: {
        microphoneId: "desk",
        application: { id: "example.call", label: "Call" },
      },
    });
    const session = assistant.startSession({ interview: "mixed" });
    expect((await assistant.ask({ question: "Why?" })).model).toBe("code");
    expect((await assistant.screenshotAndAnswer("")).model).toBe("images");
    assistant.updateSettings({ answer: { vision: { model: "missing" } } });
    await expect(assistant.screenshotAndAnswer("")).rejects.toThrow(
      "Missing image key",
    );
    assistant.updateSettings({ answer: { technical: null } });
    expect((await assistant.ask({ question: "Why?" })).model).toBe("chat");
    await assistant.endSession();
    assistant.summarize(session.id);
    await vi.waitFor(() =>
      expect(assistant.getSession(session.id)?.summary?.text).toBe("reply"),
    );
    expect(seen).toEqual(["code", "images", "chat", "notes"]);
    expect(setup({ filePath }).assistant.getState().settings).toMatchObject({
      answer: { technical: null, model: "chat", summary: { model: "notes" } },
      capture: { microphoneId: "desk", application: { id: "example.call" } },
    });
  });

  test("refuses to answer without a call or a model", async () => {
    await expect(
      setup().assistant.ask({ question: "Hi?", images: [] }),
    ).rejects.toThrow("Start a call first.");
    const { assistant } = setup({ model: null });
    assistant.startSession({ title: "Call", context: "" });
    await expect(
      assistant.ask({ question: "Hi?", images: [] }),
    ).rejects.toThrow("Add an API key.");
  });

  test("ends, exports and marks a call left open by a crash as interrupted", async () => {
    const { assistant, filePath } = setup();
    const ended = assistant.startSession({ title: "Ended call", context: "" });
    await assistant.ask({ question: "What next?", images: [] });
    await assistant.endSession();
    const markdown = assistant.exportSession({
      sessionId: ended.id,
      format: "markdown",
    });
    expect(markdown.content).toContain("Ended call");
    expect(markdown.content).toContain("What next?");

    const crashed = assistant.startSession({
      title: "Crashed call",
      context: "",
    });
    const restarted = setup({ filePath }).assistant;
    expect(restarted.getSession(crashed.id)?.session.status).toBe(
      "interrupted",
    );
    expect(restarted.getSession(ended.id)?.session.status).toBe("ended");
  });
});

test("ending archives both speakers' queued speech before summary without answering it", async () => {
  const { assistant } = setup();
  assistant.updateSettings({
    questions: { mode: "automatic" },
    autoSummary: true,
  });
  const { id } = assistant.startSession({});
  assistant.receiveAudio(audio(id, "My last comment.", "me"));
  assistant.receiveAudio(audio(id, "First thought."));
  assistant.receiveAudio(audio(id, "Second thought."));
  await assistant.endSession(async () => {
    await Promise.resolve();
    assistant.receiveAudio({
      ...audio(id, "One last question?"),
      endOfUtterance: true,
    });
  });
  const record = assistant.getSession(id);
  expect(record?.lines.map((line) => line.text)).toEqual([
    "My last comment.",
    "First thought.",
    "Second thought.",
    "One last question?",
  ]);
  expect(record?.turns).toHaveLength(0);
  await vi.waitFor(() =>
    expect(assistant.getSession(id)?.summary?.text).toBeTruthy(),
  );
  expect(prompts.at(-1)).toContain("One last question?");
});

test("popup changes do not rebuild the answer provider", () => {
  const answer = vi.fn<LiveRouteFactories["answer"]>();
  answer.mockReturnValue({ ok: true, value: fakeModel, label: "test" });
  const { assistant } = setup({ answer });
  assistant.updateSettings({ popup: { alwaysOnTop: false } });
  expect(answer).toHaveBeenCalledOnce();
});

test.each([true, false])(
  "quitting during a call saves interrupted status, paused %s",
  async (paused) => {
    const { assistant, filePath } = setup();
    const { id } = assistant.startSession({});
    await assistant.ask({ question: "Keep this" });
    if (paused) assistant.togglePause();
    assistant.shutdown();
    open.splice(open.indexOf(assistant), 1);
    const record = setup({ filePath }).assistant.getSession(id);
    expect(record?.session.status).toBe("interrupted");
    expect(record?.turns[0]?.question).toBe("Keep this");
  },
);

test.each(["me", "them"] as const)(
  "a device change preserves queued and running remote audio while %s is decoding",
  async (first) => {
    const { assistant } = setup({ engine: fakeEngine() });
    const { id } = assistant.startSession({});
    const mic = audio(id, "Old device", "me"),
      remote = audio(id, "What is your approach?");
    for (const chunk of first === "me" ? [mic, remote] : [remote, mic])
      assistant.receiveAudio(chunk);
    assistant.updateSettings({ capture: { microphoneId: "new-device" } });
    assistant.receiveAudio({
      ...audio(id, "New device", "me"),
      startedAt: "2026-12-01T10:00:04.000Z",
      endedAt: "2026-12-01T10:00:08.000Z",
    });
    await vi.waitFor(() =>
      expect(assistant.getState().lines.map((l) => l.text)).toEqual([
        "What is your approach?",
        "New device",
      ]),
    );
  },
);
