import type { LiveAnswerModel } from "@nestor/ai-providers";
import type {
  LiveAssistantSettingsPatch,
  LiveImageInput,
} from "@nestor/contracts";
import { createLiveAssistantStore } from "@nestor/db";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, vi, type Mock as VitestMock } from "vitest";
import { createLiveAssistant } from "../src/live-assistant";
import type { LiveAssistantDeps } from "../src/live-services";

export const image: LiveImageInput = {
  name: "source.png",
  mimeType: "image/png",
  bytes: new Uint8Array([1]),
};
const cleanups: Array<() => void> = [];
afterEach(() => cleanups.splice(0).forEach((clean) => clean()));

type Meeting = NonNullable<LiveAssistantDeps["meeting"]>;
type Mock<T extends (...args: never[]) => unknown> = VitestMock<T>;
export function setup(
  questions: LiveAssistantSettingsPatch["questions"] = {},
  recovery?: Pick<Meeting, "overlap" | "overlapping">,
): {
  core: ReturnType<typeof createLiveAssistant>;
  hear: (
    text: string,
    final?: boolean,
    captured?: { start: number; end: number },
  ) => void;
  capture: Mock<Meeting["capture"]>;
  classify: Mock<LiveAnswerModel["answer"]>;
  answer: Mock<LiveAnswerModel["answer"]>;
  draft: (text: string) => void;
  collect: Mock<NonNullable<Meeting["collect"]>>;
  sharing: Mock<Meeting["sharing"]>;
  speaker: Mock<Meeting["speaker"]>;
  advance: (ms: number) => void;
  state: ReturnType<typeof createLiveAssistant>["getState"];
} {
  const dir = mkdtempSync(path.join(os.tmpdir(), "question-priority-"));
  const capture = vi.fn(() => Promise.resolve(image));
  const classify = vi.fn<LiveAnswerModel["answer"]>(() =>
    Promise.resolve('{"kind":"new","visual":false}'),
  );
  const answer = vi.fn<LiveAnswerModel["answer"]>(() =>
    Promise.resolve("answer"),
  );
  const collect = vi.fn<NonNullable<Meeting["collect"]>>();
  const sharing = vi.fn(() => true);
  const speaker = vi.fn<Meeting["speaker"]>();
  let text = "";
  let now = Date.now();
  const advance = (ms: number) => {
    now += ms;
  };
  const core = createLiveAssistant({
    store: createLiveAssistantStore({ filePath: path.join(dir, "test.db") }),
    clock: () => now,
    meeting: {
      ...recovery,
      selected: () => true,
      sharing,
      collect,
      capture,
      speaker,
    },
    captureScreen: vi.fn(() =>
      Promise.reject(new Error("Unexpected full screen")),
    ),
    routes: {
      transcription: () => ({
        ok: true,
        label: "stream",
        value: {
          label: "stream",
          open: (caption) => ({
            write: (chunk) => caption(chunk, text),
            finish: () => Promise.resolve(),
            close: () => undefined,
          }),
        },
      }),
      answer: () => ({
        ok: true,
        label: "fake",
        value: {
          model: "fake",
          reasoningEffort: "low",
          answer: (input) =>
            input.conversationKey.startsWith("live-intent:")
              ? classify(input)
              : answer(input),
        },
      }),
    },
  });
  cleanups.push(() => {
    core.shutdown();
    rmSync(dir, { recursive: true, force: true });
  });
  core.updateSettings({
    ...(recovery
      ? {
          transcription: { model: "parakeet" as const, streaming: true },
          capture: { systemAudio: true },
        }
      : {}),
    questions: { mode: "automatic", visuals: "automatic", ...questions },
  });
  const session = core.startSession({ title: "synthetic" });
  function hear(
    speech: string,
    final = true,
    captured = { start: now, end: now },
  ) {
    text = speech;
    core.receiveAudio({
      sessionId: session.id,
      speaker: "them",
      endOfUtterance: final,
      bytes: new Uint8Array(3072),
      mimeType: "audio/pcm",
      startedAt: new Date(captured.start).toISOString(),
      endedAt: new Date(captured.end).toISOString(),
    });
  }
  const draft = (value: string) =>
    core.updateDraft({
      sessionId: session.id,
      source: crypto.randomUUID(),
      text: value,
      sequence: 1,
    });
  return {
    core,
    hear,
    capture,
    classify,
    answer,
    draft,
    collect,
    sharing,
    speaker,
    advance,
    state: core.getState,
  };
}
