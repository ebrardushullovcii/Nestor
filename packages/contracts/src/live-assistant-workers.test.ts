import { test, expect } from "vitest";
import {
  LiveSpeechWorkerInputSchema,
  LiveSpeechWorkerOutputSchema,
  LiveOverlapJobSchema,
  LiveOverlapResultSchema,
} from "./live-assistant/workers";
test("speech worker requires complete PCM frames and a valid capture time", () => {
  const at = "2026-12-10T02:03:04.000Z";
  const chunk = {
    speaker: "me",
    sessionId: "current",
    startedAt: at,
    endedAt: at,
    bytes: new Uint8Array(3072),
    mimeType: "audio/pcm",
  };
  expect(LiveSpeechWorkerInputSchema.safeParse(chunk).success).toBe(true);
  for (const change of [
    { bytes: new Uint8Array(3) },
    { startedAt: "" },
    { mimeType: "audio/wav" },
    { speaker: "unknown" },
  ])
    expect(
      LiveSpeechWorkerInputSchema.safeParse({ ...chunk, ...change }).success,
    ).toBe(false);
  expect(
    LiveSpeechWorkerOutputSchema.safeParse({
      chunk: { ...chunk, bytes: new Uint8Array() },
      text: "Hi",
    }).success,
  ).toBe(true);
  expect(LiveSpeechWorkerInputSchema.safeParse({ pauseMs: -1 }).success).toBe(
    false,
  );
});
test("overlap accepts one mixture or two separate clips and returns a pair or no result", () => {
  const clip = new Float32Array(16000);
  const parse = (voices: unknown[]) =>
    LiveOverlapJobSchema.safeParse({ folder: "speech", model: "split", voices })
      .success;
  expect(parse([clip])).toBe(true);
  expect(parse([clip, clip])).toBe(true);
  for (const invalid of [
    [],
    [clip, clip, clip],
    [{}],
    [new Float32Array(200001)],
  ])
    expect(parse(invalid)).toBe(false);
  expect(LiveOverlapResultSchema.safeParse(["partial"]).success).toBe(false);
  expect(LiveOverlapResultSchema.safeParse(["one", "two"]).success).toBe(true);
  expect(LiveOverlapResultSchema.safeParse([]).success).toBe(true);
});
