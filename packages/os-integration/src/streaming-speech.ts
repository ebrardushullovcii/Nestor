import { createSpeechActivity, type SpeechOptions } from "./speech-activity";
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
interface SpeechBinding {
  OnlineRecognizer: new (options: object) => Recognizer;
}

export function createSpeechDecoder(options: SpeechOptions) {
  const binding = createRequire(options.entry)(
    "sherpa-onnx-node",
  ) as SpeechBinding;
  const file = (name: string) => path.join(options.folder, name);
  // Share a single recognizer across two independent speech streams.
  let model: Recognizer | undefined;
  const recognizer = () =>
    (model ??= new binding.OnlineRecognizer({
      featConfig: { sampleRate: 16000, featureDim: 80 },
      modelConfig: {
        nemoCtc: { model: file("model.int8.onnx") },
        tokens: file("tokens.txt"),
        numThreads: 1,
        provider: "cpu",
      },
      decodingMethod: "greedy_search",
      enableEndpoint: false,
    }));
  return () => {
    const decoder = speakerDecoder(recognizer, createSpeechActivity(options));
    return {
      ...decoder,
      push(samples: Float32Array) {
        // Start loading at the first audible signal, overlapping the VAD's
        // lookahead. Quiet speech still loads the model on detection.
        if (!model && samples.some((value) => Math.abs(value) > 0.01))
          recognizer();
        return decoder.push(samples);
      },
    };
  };
}

/** Delay decoding until the VAD detects speech, keeping its first consonants. */
function speakerDecoder(
  recognizer: () => Recognizer,
  activity: ReturnType<typeof createSpeechActivity>,
) {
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
    const model = recognizer();
    while (model.isReady(current)) model.decode(current);
    const text = model.getResult(current).text.trim();
    if (!final && previous === text) return;
    previous = final ? "" : text;
    if (final) stream = undefined;
    return { text, final };
  }
  return {
    push(samples: Float32Array) {
      const speech = activity(samples);
      if (!speech) return;
      stream ??= recognizer().createStream();
      for (const part of speech.frames)
        stream.acceptWaveform({ samples: part, sampleRate: 16000 });
      return decode(stream, speech.final);
    },
    finish: () => stream && decode(stream, true),
  };
}
