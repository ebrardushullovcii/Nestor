import { createRequire } from "node:module";
import path from "node:path";

export interface SpeechOptions {
  entry: string;
  folder: string;
  pauseMs: number;
}

interface Detector {
  acceptWaveform(samples: Float32Array): void;
  isDetected(): boolean;
  isEmpty(): boolean;
  pop(): void;
}

/** One Silero state per source. Keep 512 ms of pre-roll for initial consonants. */
export function createSpeechActivity(options: SpeechOptions) {
  const { Vad } = createRequire(options.entry)("sherpa-onnx-node") as {
    Vad: new (options: object, seconds: number) => Detector;
  };
  const detector = (pauseMs: number) =>
    new Vad(
      {
        sileroVad: {
          model: path.join(options.folder, "silero.onnx"),
          threshold: 0.5,
          windowSize: 512,
          minSilenceDuration: pauseMs / 1000,
          minSpeechDuration: 0.12,
          maxSpeechDuration: 90,
        },
        sampleRate: 16000,
        numThreads: 1,
        provider: "cpu",
      },
      120,
    );
  let pauseMs = options.pauseMs;
  let vad = detector(pauseMs);
  let active = false;
  let lead: Float32Array[] = [];
  return (samples: Float32Array) => {
    // Silero fixes its threshold at construction. Keep the current phrase
    // and the recognition model intact, including the next phrase's lead-in.
    if (!active && options.pauseMs !== pauseMs) {
      pauseMs = options.pauseMs;
      vad = detector(pauseMs);
      for (const frame of lead) vad.acceptWaveform(frame);
    }
    vad.acceptWaveform(samples);
    lead.push(samples);
    if (lead.length > 16) lead.shift();
    if (!active && !vad.isDetected()) return;
    const frames = lead;
    lead = [];
    const final = !vad.isEmpty();
    if (final) vad.pop();
    active = !final;
    return { frames, final };
  };
}
