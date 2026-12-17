import { beforeEach, expect, test, vi } from "vitest";
import { createParakeetDecoder } from "./parakeet";

const native = vi.hoisted(() => ({
  load: vi.fn(),
  free: vi.fn(),
  close: vi.fn(),
  run: vi.fn(),
  reset: vi.fn(),
}));
vi.mock("transcribe-cpp", () => ({
  artifactDir: () => "/library",
  TranscribeModel: { load: native.load },
}));
vi.mock("./speech-activity", () => ({
  createSpeechActivity: () => (frame: Float32Array) =>
    frame[0] === 0 ? undefined : { frames: [frame], final: frame[0] === -1 },
}));

const options = { entry: "/worker", folder: "/speech", pauseMs: 850 };

beforeEach(() => {
  vi.clearAllMocks();
  native.load.mockImplementation(() => ({
    createSession: () => ({
      stream() {
        const text = { full: "" };
        return {
          text,
          feed(frame: Float32Array) {
            text.full += frame[0];
          },
          finalize() {
            text.full += "!";
          },
          reset: native.reset,
        };
      },
      run: native.run,
      dispose: native.close,
    }),
    dispose: native.free,
  }));
  native.run.mockResolvedValue({ text: "whole turn" });
});

test("independent simultaneous drafts borrow two models and reuse them after the pause", async () => {
  const decoder = createParakeetDecoder(options);
  const mic = decoder.create(),
    call = decoder.create();
  expect(await mic.push(Float32Array.of(0))).toBeUndefined();
  expect(native.load).not.toHaveBeenCalled();
  expect(await mic.push(Float32Array.of(1))).toEqual({
    text: "1",
    final: false,
  });
  await call.push(Float32Array.of(2));
  expect(await call.push(Float32Array.of(3))).toEqual({
    text: "23",
    final: false,
  });
  expect(await mic.push(Float32Array.of(-1))).toEqual({
    text: "whole turn",
    final: true,
    durationMs: 2 / 16,
  });
  expect(await mic.finish()).toBeUndefined();
  expect(await mic.push(Float32Array.of(4))).toEqual({
    text: "4",
    final: false,
  });
  expect(native.load).toHaveBeenCalledTimes(2);
  native.run.mockResolvedValueOnce({ text: "" });
  expect(await call.finish()).toEqual({
    text: "23!",
    final: true,
    durationMs: 2 / 16,
  });
  expect(native.reset).toHaveBeenCalledTimes(2);
  decoder.dispose();
  expect(native.free).toHaveBeenCalledTimes(2);
  expect(native.close).toHaveBeenCalledTimes(2);
});

test("a long turn finalizes the entire stream without rescoring a truncated prefix", async () => {
  const decoder = createParakeetDecoder(options);
  const speaker = decoder.create();
  await speaker.push(new Float32Array(16_000 * 15).fill(1));
  await speaker.push(Float32Array.of(2));
  expect(await speaker.finish()).toEqual({
    text: "12!",
    final: true,
    durationMs: 15_000 + 1 / 16,
  });
  expect(native.run).not.toHaveBeenCalled();
  await speaker.push(Float32Array.of(3));
  expect(await speaker.finish()).toEqual({
    text: "whole turn",
    final: true,
    durationMs: 1 / 16,
  });
  expect(native.load).toHaveBeenCalledOnce();
  decoder.dispose();
});

test("discarding mic audio releases its model without rescoring or clearing the other decoder", async () => {
  const decoder = createParakeetDecoder(options);
  const mic = decoder.create(),
    remote = decoder.create();
  await mic.push(Float32Array.of(1));
  await remote.push(Float32Array.of(2));
  mic.discard();
  expect(await mic.finish()).toBeUndefined();
  expect(native.run).not.toHaveBeenCalled();
  expect(await decoder.create().push(Float32Array.of(3))).toMatchObject({
    text: "3",
  });
  expect(await remote.push(Float32Array.of(4))).toMatchObject({ text: "24" });
  expect(native.load).toHaveBeenCalledTimes(2);
  decoder.dispose();
});
