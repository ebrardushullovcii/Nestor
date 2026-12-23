import path from "node:path";
import type { TranscribeModel, VadSession } from "transcribe-cpp";
import { transcribeRuntime } from "./transcribe-runtime";

export interface SpeechOptions {
  folder: string;
  /** How long a silence ends the phrase, from what was said so far. */
  endAfterMs: (text: string) => number;
}

const frameMs = 32;
const threshold = 0.5;
// Silero's hysteresis: once speech starts, only a clearly quieter frame
// begins the pause, and only a clearly louder one cancels it.
const quiet = threshold - 0.15;
const minSpeechMs = 120;
const maxSpeechMs = 90_000;
const leadFrames = 16;
/** The phrase is read from here, so its words are ready when the pause counts. */
const readMs = 128;
/** Long enough to be a pause between words, short enough to start work early. */
const settleMs = 224;
/** Until the words are known. */
const unknownEndMs = 700;

type Load = () => Promise<TranscribeModel>;

/** Silero VAD v6.2 runs on transcribe.cpp, beside Parakeet. One small CPU model serves every source. */
export function speechDetector(folder: string): {
  load: Load;
  dispose(): void;
} {
  let model: Promise<TranscribeModel> | undefined;
  return {
    load: () =>
      (model ??= transcribeRuntime().then(({ TranscribeModel }) =>
        TranscribeModel.load(path.join(folder, "silero.gguf"), {
          backend: "cpu",
        }),
      )),
    dispose() {
      void model?.then((loaded) => loaded.dispose()).catch(() => {});
      model = undefined;
    },
  };
}

type Phase = "started" | "paused" | "settled" | "ended" | undefined;

/** One Silero state per source. Keep 512 ms of pre-roll for initial consonants. */
export function createSpeechActivity(load: Load) {
  let session: Promise<VadSession> | undefined;
  let active = false;
  let lead: Float32Array[] = [];
  let voiced = 0;
  let speech = 0;
  let pause = 0;
  let endMs = unknownEndMs;

  function begin(probability: number): Phase {
    voiced = probability >= threshold ? voiced + frameMs : 0;
    if (voiced < minSpeechMs) return;
    active = true;
    speech = voiced;
    pause = 0;
    endMs = unknownEndMs;
    return "started";
  }
  // Advance one 32 ms frame.
  function step(probability: number): Phase {
    if (!active) return begin(probability);
    speech += frameMs;
    const before = pause;
    if (probability >= threshold) pause = 0;
    else if (pause > 0 || probability < quiet) pause += frameMs;
    if (pause === 0) endMs = unknownEndMs;
    if (pause >= Math.max(endMs, settleMs) || speech >= maxSpeechMs)
      return "ended";
    if (before < settleMs && pause >= settleMs) return "settled";
    return before < readMs && pause >= readMs ? "paused" : undefined;
  }
  return {
    endAfter(ms: number) {
      endMs = ms;
    },
    async hear(samples: Float32Array) {
      const vad = await (session ??= load().then((model) =>
        model.createVadSession(),
      ));
      const { probs } = await vad.streamFeed(samples);
      let phase: Phase;
      for (const probability of probs) phase = step(probability) ?? phase;
      lead.push(samples);
      if (lead.length > leadFrames) lead.shift();
      if (!active) return;
      const frames = lead;
      lead = [];
      if (phase === "ended") {
        active = false;
        voiced = 0;
      }
      // A pause that has not been broken since the phrase was read.
      return { frames, phase, still: pause >= readMs };
    },
  };
}
