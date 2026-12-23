import type { LiveAssistantSettings, LiveSpeaker } from "@nestor/contracts";
import { captureSource } from "./capture-source";

export type AudioTestProgress = {
  message: string;
  level?: number;
  done?: boolean;
  error?: boolean;
  /** Why no sound came: the source was refused, or it only stayed silent. */
  unheard?: "refused" | "silent";
};

function inputLevel(frame: Int16Array) {
  let peak = 0;
  for (const value of frame) peak = Math.max(peak, Math.abs(value));
  return Math.min(1, peak / 8192);
}

function noSignal(speaker: LiveSpeaker) {
  return speaker === "me"
    ? "No microphone signal. Check the headset mute button and selected input."
    : "No call audio signal. Play sound in the selected source and try again.";
}

function sampleResult(text: string, latencyMs: number): AudioTestProgress {
  return {
    done: true,
    error: !text,
    message: text
      ? "“" + text + "” · Transcribed in " + latencyMs + " ms"
      : "No speech recognized. Check the source and try again.",
  };
}

function countdown(speaker: LiveSpeaker, remaining: number, frame: Int16Array) {
  const instruction =
    speaker === "me" ? "Speak now" : "Play speech in the call app";
  return {
    message: instruction + " · " + Math.ceil(remaining / 16000) + " s",
    level: inputLevel(frame),
  };
}

/**
 * Opens the call's sound as a call does and lets go at once, so the computer
 * asks to allow it. All sound, because a chosen app may be closed; the
 * permission is the same.
 */
export function askForSound() {
  const { release } = captureSource({
    speaker: "them",
    sessionId: null,
    microphoneId: null,
    applicationId: null,
    send: () => Promise.resolve(release()),
    report: () => release(),
  });
}

/** Use the same capture source as a call, but collect just 42 complete packets (~4 seconds). */
export function sampleAudio(
  settings: LiveAssistantSettings,
  speaker: LiveSpeaker,
  update: (state: AudioTestProgress) => void,
) {
  const { capture } = settings;
  const samples = new Int16Array(1536 * 42);
  let size = 0;
  let stopped = false;
  let processing = false;
  const timer = setTimeout(
    () =>
      fail(
        "No audio received. Check permission and the selected source.",
        "silent",
      ),
    12000,
  );
  function fail(message: string, unheard?: AudioTestProgress["unheard"]) {
    if (stopped) return;
    stop();
    update({ message, error: true, done: true, ...(unheard && { unheard }) });
  }
  async function recognize() {
    // A live device can deliver pure digital silence when hardware-muted.
    // Skip a potentially expensive cold model start only for an all-zero test.
    if (!samples.some((sample) => sample !== 0))
      return fail(noSignal(speaker), "silent");
    release();
    clearTimeout(timer);
    processing = true;
    update({ message: "Transcribing…" });
    const { text, latencyMs } = await window.nestor.liveAssistant.testAudio({
      speaker,
      bytes: new Uint8Array(samples.buffer),
    });
    processing = false;
    if (stopped) return;
    update(sampleResult(text, latencyMs));
  }
  const { release } = captureSource({
    speaker,
    sessionId: null,
    microphoneId: capture.microphoneId,
    applicationId: capture.application?.id ?? null,
    report: (_speaker, message, denied) =>
      fail(message, denied ? "refused" : undefined),
    async send(chunk) {
      if (stopped || size >= samples.length) return;
      const frame = new Int16Array(
        chunk.bytes.buffer,
        chunk.bytes.byteOffset,
        chunk.bytes.byteLength / 2,
      );
      samples.set(frame, size);
      size += frame.length;
      update(countdown(speaker, samples.length - size, frame));
      if (size === samples.length) {
        try {
          await recognize();
        } catch (error) {
          processing = false;
          fail(error instanceof Error ? error.message : String(error));
        }
      }
    },
  });
  function stop() {
    if (stopped) return;
    stopped = true;
    if (processing)
      void window.nestor.liveAssistant.cancelAudioTest().catch(() => undefined);
    clearTimeout(timer);
    release();
  }
  return stop;
}
