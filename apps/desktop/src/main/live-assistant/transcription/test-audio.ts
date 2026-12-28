import type { LiveAssistantState, LiveAudioTest } from "@nestor/contracts";
import {
  speechEngine,
  speechVocabulary,
  type LiveAssistant,
  type LiveRouteFactories,
  type StreamingEngine,
} from "@nestor/live-assistant";

const nothing = () => undefined;
// Only the four-second setup sample. A live call still drains its entire queue.
const TEST_RECOGNITION_MS = 8_000;
const FAILED =
  "Sound detected, but the speech model couldn’t read it. Try the test again.";

async function captions(
  engine: StreamingEngine,
  input: LiveAudioTest,
  signal: AbortSignal,
) {
  const lines: string[] = [];
  let error: string | undefined;
  const stream = speechEngine(engine.launch, {
    clock: Date.now,
    vocabulary: speechVocabulary().current,
    read: nothing,
    missing: () => {
      error ??= FAILED;
    },
    rested: nothing,
    caption: ({ chunk, text }) => {
      if (chunk.endOfUtterance) lines.push(text);
    },
    delay: (delay) => {
      if (delay?.state !== "stopped") return;
      error = FAILED;
      close();
    },
  });
  const close = () => stream.close();
  const timer = setTimeout(() => {
    error =
      "Sound detected, but speech recognition took too long. Try the test again.";
    close();
  }, TEST_RECOGNITION_MS);
  signal.addEventListener("abort", close, { once: true });
  try {
    const now = new Date().toISOString();
    stream.write({
      ...input,
      mimeType: "audio/pcm",
      sessionId: "audio-test",
      startedAt: now,
      endedAt: now,
    });
    await stream.finish();
    signal.throwIfAborted();
    if (error) throw new Error(error);
    return lines.join(" ");
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", close);
    close();
  }
}

/** An isolated recognition run. Nothing enters the call, question flow or history. */
export async function testAudio(
  input: LiveAudioTest,
  state: LiveAssistantState & { signal?: AbortSignal },
  build: LiveRouteFactories["transcription"],
) {
  if (state.session) throw new Error("Test audio before starting the call.");
  const { settings } = state;
  const enabled =
    input.speaker === "me"
      ? settings.capture.microphone
      : settings.capture.systemAudio;
  if (!enabled) throw new Error("Audio settings changed. Try again.");
  const route = build(settings);
  if (!route.ok) throw new Error(route.detail);
  const signal = state.signal ?? new AbortController().signal;
  const started = performance.now();
  const text = await captions(route.value, input, signal);
  return {
    text: text.trim(),
    latencyMs: Math.round(performance.now() - started),
  };
}

/** One recognizer at a time: release the test before the first call chunk. */
export function createAudioTest(
  core: Pick<LiveAssistant, "getState" | "subscribe">,
  build: LiveRouteFactories["transcription"],
) {
  let current: AbortController | undefined;
  const cancel = () => current?.abort();
  core.subscribe((event) => {
    if (event.type === "session" && event.session) cancel();
  });
  return {
    cancel,
    async run(input: LiveAudioTest) {
      cancel();
      const controller = new AbortController();
      current = controller;
      try {
        return await testAudio(
          input,
          { ...core.getState(), signal: controller.signal },
          build,
        );
      } finally {
        if (current === controller) current = undefined;
      }
    },
  };
}
