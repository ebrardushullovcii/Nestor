import { test, expect } from "vitest";
import {
  LiveSpeechWorkerInputSchema,
  LiveSpeechWorkerOutputSchema,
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
      phase: "settled",
    }).success,
  ).toBe(true);
});
