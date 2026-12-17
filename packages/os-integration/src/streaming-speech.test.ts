import { expect, test, vi } from "vitest";
import { createSpeechDecoder } from "./streaming-speech";

const stats = vi.hoisted(() => ({
  loaded: 0,
  streams: 0,
  frames: [] as number[],
}));
vi.mock("node:module", () => ({
  createRequire: () => () => ({
    OnlineRecognizer: class {
      constructor() {
        stats.loaded++;
      }
      createStream() {
        stats.streams++;
        return {
          acceptWaveform({ samples }: { samples: Float32Array }) {
            stats.frames.push(Number(samples[0]!.toFixed(4)));
          },
        };
      }
      isReady() {
        return false;
      }
      getResult() {
        return { text: "test" };
      }
    },
    Vad: class {
      speech = false;
      acceptWaveform(samples: Float32Array) {
        this.speech = samples[0] === 1;
      }
      isDetected() {
        return this.speech;
      }
      isEmpty() {
        return true;
      }
    },
  }),
}));
test("silent inputs do not load the recognizer, and both speakers share one model with separate lead-in audio", () => {
  const create = createSpeechDecoder({
    entry: "/worker",
    folder: "/speech",
    pauseMs: 850,
  });
  const me = create(),
    them = create();
  me.push(Float32Array.of(0.001));
  them.push(Float32Array.of(0.002));
  expect(stats.loaded).toBe(0);
  expect(them.push(Float32Array.of(1))).toMatchObject({ text: "test" });
  expect(me.push(Float32Array.of(1))).toMatchObject({ text: "test" });
  expect(stats).toEqual({
    loaded: 1,
    streams: 2,
    frames: [0.002, 1, 0.001, 1],
  });
});
