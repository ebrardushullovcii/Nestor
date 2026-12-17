import {
  LiveAssistantSettingsSchema,
  type LiveApplicationPacket,
} from "@nestor/contracts";
import { afterEach, expect, test, vi } from "vitest";
import { captureSource } from "./capture-source";
import { sampleAudio } from "./audio-sample";
import { openMicrophone, type RecordedChunk } from "./audio-recorder";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function fixture(streaming: boolean) {
  vi.useFakeTimers();
  const stop = vi.fn();
  const testAudio = vi.fn().mockResolvedValue({ text: "Hello", latencyMs: 72 });
  const sendAudio = vi.fn();
  const getDisplayMedia = vi.fn();
  let publish: (packet: LiveApplicationPacket) => void;
  const captureApplication = vi.fn(
    (_input: unknown, listener: typeof publish) => {
      publish = listener;
      return stop;
    },
  );
  vi.stubGlobal("navigator", { mediaDevices: { getDisplayMedia } });
  vi.stubGlobal("window", {
    nestor: { liveAssistant: { captureApplication, testAudio, sendAudio } },
  });
  const settings = LiveAssistantSettingsSchema.parse({
    capture: { application: { id: "example.app", label: "Meeting" } },
    transcription: { streaming },
  });
  const progress = vi.fn();
  const cancel = sampleAudio(settings, "them", progress);
  const packet = (level = 0.25) =>
    publish({ token: "fake", samples: new Float32Array(1536).fill(level) });
  return {
    packet,
    progress,
    cancel,
    stop,
    testAudio,
    sendAudio,
    getDisplayMedia,
    captureApplication,
  };
}

test.each([false, true])(
  "test samples use only the selected app, streaming %s",
  async (streaming) => {
    const run = fixture(streaming);
    expect(run.captureApplication.mock.calls[0]?.[0]).toMatchObject({
      applicationId: "example.app",
      sessionId: null,
    });
    for (let i = 0; i < 42; i++) run.packet();
    await vi.advanceTimersByTimeAsync(1);
    expect(run.testAudio).toHaveBeenCalledOnce();
    expect(run.testAudio.mock.calls[0]?.[0]).toMatchObject({
      speaker: "them",
      mimeType: streaming ? "audio/pcm" : "audio/wav",
      bytes: { length: streaming ? 129024 : 129068 },
    });
    expect(run.progress).toHaveBeenLastCalledWith({
      done: true,
      error: false,
      message: "“Hello” · Transcribed in 72 ms",
    });
    expect(run.stop).toHaveBeenCalledOnce();
    expect(run.getDisplayMedia).not.toHaveBeenCalled();
    expect(run.sendAudio).not.toHaveBeenCalled();
  },
);

test("leaving the test or receiving no audio releases the source", () => {
  const first = fixture(true);
  first.cancel();
  first.packet();
  expect(first.progress).not.toHaveBeenCalled();
  expect(first.stop).toHaveBeenCalledOnce();
  const next = fixture(false);
  vi.advanceTimersByTime(12000);
  expect(next.stop).toHaveBeenCalledOnce();
  expect(next.testAudio).not.toHaveBeenCalled();
  expect(next.progress.mock.calls.at(-1)?.[0]).toMatchObject({
    done: true,
    error: true,
  });
});

test("a missing microphone never retries with system default", async () => {
  const getUserMedia = vi.fn().mockRejectedValue(new Error("missing"));
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
  await expect(openMicrophone("desk")).rejects.toThrow("missing");
  expect(getUserMedia).toHaveBeenCalledOnce();
  expect(getUserMedia.mock.calls[0]?.[0]).toMatchObject({
    audio: { deviceId: { exact: "desk" } },
  });
});

test("ending selected-app capture waits for its last upload and releases the source once", async () => {
  const run = fixture(false);
  run.cancel();
  run.stop.mockClear();
  let accept!: () => void;
  const upload = new Promise<void>((resolve) => {
    accept = resolve;
  });
  const send = vi.fn<(chunk: RecordedChunk) => Promise<void>>(() => upload);
  const source = captureSource({
    applicationId: "example.app",
    microphoneId: null,
    speaker: "them",
    sessionId: "meeting",
    streaming: false,
    waitForPauseMs: 850,
    chunkSeconds: 4,
    send,
    report: vi.fn(),
  });
  run.packet();
  expect(send).not.toHaveBeenCalled();
  const done = vi.fn();
  const ending = source.finish().then(done);
  await vi.advanceTimersByTimeAsync(1);
  expect(done).not.toHaveBeenCalled();
  expect(send.mock.calls[0]?.[0]).toMatchObject({
    mimeType: "audio/wav",
    endOfUtterance: true,
    bytes: { length: 44 + 1536 * 2 },
  });
  accept();
  await ending;
  source.release();
  run.packet();
  expect(send).toHaveBeenCalledOnce();
  expect(run.stop).toHaveBeenCalledOnce();
});

test.each([true, false])(
  "all-zero audio tests skip model startup, streaming %s",
  async (streaming) => {
    const run = fixture(streaming);
    for (let i = 0; i < 42; i++) run.packet(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(run.stop).toHaveBeenCalledOnce();
    expect(run.testAudio).not.toHaveBeenCalled();
    expect(run.progress).toHaveBeenLastCalledWith({
      done: true,
      error: true,
      message:
        "No call audio signal. Play sound in the selected source and try again.",
    });
  },
);

test("a quiet signal in the final frame still gets tested", async () => {
  const run = fixture(true);
  for (let i = 0; i < 41; i++) run.packet(0);
  run.packet(1 / 32768);
  await vi.advanceTimersByTimeAsync(1);
  expect(run.testAudio).toHaveBeenCalledOnce();
});
