import { createRequire } from "node:module";
import path from "node:path";

// sherpa-onnx-node exposes a Node-API binding with no TypeScript declarations.
// Load it only in the speech worker, from the host application's dependencies.
interface Stream {
  acceptWaveform(input: { samples: Float32Array; sampleRate: number }): void;
  inputFinished(): void;
}
interface Recognizer {
  createStream(): Stream;
  isReady(stream: Stream): boolean;
  decode(stream: Stream): void;
  getResult(stream: Stream): { text: string };
}
interface Detector {
  acceptWaveform(samples: Float32Array): void;
  isDetected(): boolean;
  isEmpty(): boolean;
  pop(): void;
}
interface SpeechBinding {
  OnlineRecognizer: new (options: object) => Recognizer;
  Vad: new (options: object, seconds: number) => Detector;
}

export function createSpeechDecoder(options: {
  entry: string;
  folder: string;
  pauseMs: number;
}) {
  const binding = createRequire(options.entry)(
    "sherpa-onnx-node",
  ) as SpeechBinding;
  const file = (name: string) => path.join(options.folder, name);
  const recognizer = new binding.OnlineRecognizer({
    featConfig: { sampleRate: 16000, featureDim: 80 },
    modelConfig: {
      nemoCtc: { model: file("model.int8.onnx") },
      tokens: file("tokens.txt"),
      numThreads: 1,
      provider: "cpu",
    },
    decodingMethod: "greedy_search",
    enableEndpoint: false,
  });
  return () => {
    const vad = new binding.Vad(
      {
        sileroVad: {
          model: file("silero.onnx"),
          threshold: 0.5,
          windowSize: 512,
          minSilenceDuration: options.pauseMs / 1000,
          minSpeechDuration: 0.12,
          maxSpeechDuration: 90,
        },
        sampleRate: 16000,
        numThreads: 1,
        provider: "cpu",
      },
      120,
    );
    return speakerDecoder(recognizer, vad);
  };
}

/** Delay decoding until the VAD detects speech, keeping its first consonants. */
function speakerDecoder(recognizer: Recognizer, vad: Detector) {
  const lead: Float32Array[] = [];
  let stream: Stream | undefined;
  let previous = "";
  function decode(current: Stream, final: boolean) {
    if (final) {
      current.acceptWaveform({
        samples: new Float32Array(9600),
        sampleRate: 16000,
      });
      current.inputFinished();
    }
    while (recognizer.isReady(current)) recognizer.decode(current);
    const text = recognizer.getResult(current).text.trim();
    if (!final && previous === text) return;
    previous = final ? "" : text;
    if (final) stream = undefined;
    return { text, final };
  }
  return {
    push(samples: Float32Array) {
      vad.acceptWaveform(samples);
      if (!stream) {
        lead.push(samples);
        if (lead.length > 16) lead.shift();
        if (!vad.isDetected()) return;
        stream = recognizer.createStream();
        for (const part of lead)
          stream.acceptWaveform({ samples: part, sampleRate: 16000 });
        lead.length = 0;
      } else stream.acceptWaveform({ samples, sampleRate: 16000 });
      const final = !vad.isEmpty();
      if (final) vad.pop();
      return decode(stream, final);
    },
    finish: () => stream && decode(stream, true),
  };
}
