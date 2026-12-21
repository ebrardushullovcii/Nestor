import path from "node:path";
import type { TranscribeModel, VadSession } from "transcribe-cpp";
import { transcribeRuntime } from "./transcribe-runtime";

export interface SpeechOptions {
  folder: string;
  pauseMs: number;
}

const frameMs = 32;
const threshold = 0.5;
// Silero's hysteresis: once speech starts, only a clearly quieter frame
// begins the pause, and only a clearly louder one cancels it.
const quiet = threshold - 0.15;
const minSpeechMs = 120;
const maxSpeechMs = 90_000;
const leadFrames = 16;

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

/** One Silero state per source. Keep 512 ms of pre-roll for initial consonants. */
export function createSpeechActivity(options: SpeechOptions, load: Load) {
  let session: Promise<VadSession> | undefined;
  let active = false;
  let lead: Float32Array[] = [];
  let voiced = 0;
  let speech = 0;
  let pause = 0;
  // Advance one 32 ms frame. Returns true when the phrase ends.
  function step(probability: number) {
    if (!active) {
      voiced = probability >= threshold ? voiced + frameMs : 0;
      if (voiced >= minSpeechMs) {
        active = true;
        speech = voiced;
        pause = 0;
      }
      return false;
    }
    speech += frameMs;
    if (probability >= threshold) pause = 0;
    else if (pause > 0 || probability < quiet) pause += frameMs;
    return pause >= options.pauseMs || speech >= maxSpeechMs;
  }
  return async (samples: Float32Array) => {
    const vad = await (session ??= load().then((model) =>
      model.createVadSession(),
    ));
    const { probs } = await vad.streamFeed(samples);
    const starting = !active;
    let final = false;
    for (const probability of probs) final = step(probability) || final;
    lead.push(samples);
    if (lead.length > leadFrames) lead.shift();
    if (starting && !active) return;
    const frames = lead;
    lead = [];
    if (final) {
      active = false;
      voiced = 0;
    }
    return { frames, final };
  };
}
