import type { LiveAssistantState, LiveAudioTest } from "@nestor/contracts";
import type {
  LiveAssistant,
  LiveRouteFactories,
  StreamingEngine,
} from "@nestor/live-assistant";

async function captions(
  engine: StreamingEngine,
  input: LiveAudioTest,
  signal: AbortSignal,
) {
  const lines: string[] = [];
  let error: string | undefined;
  const stream = engine.open(
    (chunk, text) => {
      if (chunk.endOfUtterance) lines.push(text);
    },
    (message) => {
      error = message;
    },
  );
  const close = () => stream.close();
  signal.addEventListener("abort", close, { once: true });
  try {
    const now = new Date().toISOString();
    stream.write({
      ...input,
      sessionId: "audio-test",
      startedAt: now,
      endedAt: now,
    });
    await stream.finish();
    signal.throwIfAborted();
    if (error) throw new Error(error);
    return lines.join(" ");
  } finally {
    signal.removeEventListener("abort", close);
    stream.close();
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
  if (
    !enabled ||
    settings.transcription.streaming !== (input.mimeType === "audio/pcm")
  )
    throw new Error("Audio settings changed. Try again.");
  const route = build(settings);
  if (!route.ok) throw new Error(route.detail);
  const signal = state.signal ?? new AbortController().signal;
  const started = performance.now();
  const engine = route.value;
  const text =
    "open" in engine
      ? await captions(engine, input, signal)
      : await engine.transcribe(
          { ...input, language: settings.capture.language },
          signal,
        );
  return {
    text: text?.trim() ?? "",
    latencyMs: Math.round(performance.now() - started),
  };
}

/** Hex accepts one request at a time. Release the test before the first call chunk. */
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
