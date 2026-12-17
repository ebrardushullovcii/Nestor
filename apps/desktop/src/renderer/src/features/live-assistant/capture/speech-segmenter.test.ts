import { expect, test } from "vitest";
import { pcmWav } from "./pcm-wav";
import { createSpeechSegmenter, packetize } from "./speech-segmenter";

function recorder(waitForPauseMs: number) {
  const segment = createSpeechSegmenter({
    sampleRate: 16000,
    chunkSeconds: 2,
    waitForPauseMs,
  });
  // Each frame represents 8 ms at 16 kHz.
  return (frames: number, level: number) => {
    const frame = new Float32Array(128).fill(level);
    return Array.from({ length: frames }, () => segment(frame)).filter(
      (item) => item !== null,
    );
  };
}

test("silence costs no engine calls, a short hesitation stays in the same WAV", () => {
  const record = recorder(800);
  expect(record(1000, 0)).toEqual([]);
  expect(record(10, 0.02)).toEqual([]);
  expect(record(20, 0)).toEqual([]);
  expect(record(15, 0.1)).toEqual([]);
  expect(record(99, 0)).toEqual([]);
  const [final] = record(1, 0);
  expect(final?.endOfUtterance).toBe(true);
  const wav = pcmWav(final!.samples, 16000);
  const header = new DataView(wav.buffer);
  expect(header.getUint32(24, true)).toBe(16000);
  expect(header.getUint32(40, true)).toBe((20 + 10 + 20 + 15 + 100) * 128 * 2);
  expect(record(1000, 0)).toEqual([]);
});

test("a pause on a clip boundary closes exactly once without transcribing silence", () => {
  const record = recorder(200);
  const clips = record(500, 0.03);
  expect(clips.map((clip) => clip.endOfUtterance)).toEqual([false, false]);
  const closed = record(300, 0);
  expect(closed).toEqual([{ endOfUtterance: true, samples: new Int16Array() }]);
  expect(pcmWav(closed[0]!.samples, 16000)).toHaveLength(0);
});

test("a steady low background sound does not hold a question open", () => {
  const record = recorder(800);
  record(300, 0.002);
  expect(record(30, 0.05)).toHaveLength(0);
  expect(record(105, 0.002).map((clip) => clip.endOfUtterance)).toEqual([true]);
  expect(record(600, 0.002)).toHaveLength(0);
});

test("a hard limit splits at a recent word gap and keeps the following word intact", () => {
  const record = recorder(850);
  record(180, 0.2);
  record(8, 0);
  const [clip] = record(62, 0.3);
  expect(clip?.samples.length).toBeLessThanOrEqual(188 * 128);
  expect(clip?.samples.length).toBeGreaterThanOrEqual(180 * 128);
  const [tail] = record(107, 0);
  expect(tail?.samples.filter((sample) => sample > 8000)).toHaveLength(
    62 * 128,
  );
  expect(clip!.samples.length + tail!.samples.length).toBe(357 * 128);
});

test("finish emits only unsent speech and pads a partial streaming packet once", () => {
  const segment = createSpeechSegmenter({
    sampleRate: 16000,
    chunkSeconds: 4,
    waitForPauseMs: 850,
  });
  const frame = new Float32Array(128).fill(0.2);
  segment(new Float32Array(128));
  expect(segment.flush()).toBeNull();
  segment(frame);
  expect(segment.flush()?.samples.length).toBe(256);
  expect(segment.flush()).toBeNull();
  const stream = packetize();
  stream(frame);
  const packet = stream.flush();
  expect(packet?.samples.length).toBe(1536);
  expect(packet?.samples[127]).toBeGreaterThan(0);
  expect(packet?.samples[128]).toBe(0);
  expect(stream.flush()).toBeNull();
});

test("call audio transcribes during the pause but only closes after the full wait", () => {
  const push = createSpeechSegmenter({
    sampleRate: 16000,
    chunkSeconds: 4,
    waitForPauseMs: 850,
    speaker: "them",
  });
  const feed = (count: number, level: number) =>
    Array.from({ length: count }, () =>
      push(new Float32Array(128).fill(level)),
    ).filter(Boolean);
  feed(140, 0.2);
  expect(feed(65, 0)).toMatchObject([{ endOfUtterance: false }]);
  expect(feed(10, 0.2)).toEqual([]);
  expect(feed(106, 0).some((part) => part?.endOfUtterance)).toBe(false);
  expect(feed(1, 0)).toMatchObject([{ endOfUtterance: true }]);
  expect(feed(160, 0)).toEqual([]);
});

test("at the clip limit a short nearby pause beats cutting through speech", () => {
  const record = recorder(850);
  record(225, 0.2);
  record(5, 0); // 40 ms between words, shorter than a normal word gap.
  const [clip] = record(20, 0.3);
  expect(clip?.samples.length).toBe(227.5 * 128);
  expect(clip?.retainedMs).toBe(180);
  const [tail] = record(107, 0);
  expect(tail!.samples.filter((sample) => sample > 8000)).toHaveLength(
    20 * 128,
  );
  expect(clip!.samples.length + tail!.samples.length).toBe(357 * 128);
});

test("changing the delay during an early transcription preserves this endpoint and changes the next one", () => {
  const push = createSpeechSegmenter({
    sampleRate: 16000,
    chunkSeconds: 4,
    waitForPauseMs: 850,
    speaker: "them",
  });
  const voice = new Float32Array(128).fill(0.2);
  const quiet = new Float32Array(128);
  const silence = (frames: number) =>
    Array.from({ length: frames }, () => push(quiet)).filter(Boolean);
  push(voice);
  expect(silence(60)).toMatchObject([{ endOfUtterance: false }]);
  push.setPause(300);
  push(voice);
  expect(silence(106)).toMatchObject([{ endOfUtterance: false }]);
  expect(push(quiet)?.endOfUtterance).toBe(true);
  push(voice);
  expect(silence(37)).toEqual([]);
  expect(push(quiet)?.endOfUtterance).toBe(true);
});
