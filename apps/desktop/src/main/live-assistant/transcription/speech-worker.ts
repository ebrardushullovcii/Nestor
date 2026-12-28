import {
  type LiveCaptionTiming,
  type LiveSpeechWorkerInput,
  type LiveSpeaker,
  type LiveSpeechWorkerOutput,
  LiveSpeechWorkerInputSchema,
  LiveSpeechWorkerOptionsSchema,
} from "@nestor/contracts";
import {
  alternateReading,
  phraseEndMs,
  isCorrection,
  reviseTerm,
} from "@nestor/live-assistant";
import { createParakeetDecoder } from "@nestor/os-integration";

// The Parakeet binding owns process-wide native callbacks, so each call gets
// its own Electron utility process.
type Packet = Extract<LiveSpeechWorkerInput, { speaker: LiveSpeaker }>;
const { folder } = LiveSpeechWorkerOptionsSchema.parse({
  folder: process.argv[2]!,
});
let vocabulary: string[] = [];
const parakeet = createParakeetDecoder({
  folder,
  endAfterMs: phraseEndMs,
  vocabulary: () => vocabulary,
  isCorrection,
  revise: reviseTerm,
});
// Told on the first sound, not the first words: silence would count as read, so
// the app would think that this works and start one process after another.
let backend = "Unknown";
const loading = parakeet.warm().then(
  (name) => {
    backend = name;
  },
  (reason: unknown) => ({ reason }),
);
const create = parakeet.create;

function publishToHost(message: LiveSpeechWorkerOutput) {
  process.parentPort.postMessage(message);
}
// One small summary per line, including the expensive pause reads that
// often finish several packets before the line itself becomes final.
function packetTiming() {
  let started = 0;
  let captureMs = 0;
  let queueMs = 0;
  let decodeMs = 0;
  let restarts = 0;
  return {
    start(input?: Packet["timing"]) {
      started = performance.now();
      if (!input) return;
      captureMs = Math.max(captureMs, input.captureMs);
      queueMs = Math.max(queueMs, input.queueMs);
      restarts = input.restarts;
    },
    measure() {
      decodeMs = Math.max(decodeMs, Math.round(performance.now() - started));
    },
    finish(): LiveCaptionTiming {
      const summary = { backend, captureMs, queueMs, decodeMs, restarts };
      captureMs = queueMs = decodeMs = 0;
      return summary;
    },
  };
}

function speakerStream(speaker: LiveSpeaker) {
  const decoder = create(speaker === "them", (text) =>
    publish({ text, final: false }),
  );
  const timing = packetTiming();
  let last: Packet | undefined;
  let start: string | undefined;
  function publish(result: Awaited<ReturnType<typeof decoder.push>>) {
    if (!last || !result) return;
    start ??= last.startedAt;
    const chunk = {
      ...last,
      bytes: new Uint8Array(),
      startedAt:
        result.durationMs === undefined
          ? start
          : new Date(
              Date.parse(last.endedAt) - result.durationMs,
            ).toISOString(),
      endOfUtterance: result.final,
    };
    const { confidence, phase, streamed } = result;
    const alternateTerm = streamed && alternateReading(result.text, streamed);
    publishToHost({
      chunk,
      text: result.text,
      ...(result.final ? { timing: timing.finish() } : {}),
      ...(alternateTerm ? { alternateTerm } : {}),
      ...(result.revision ? { revision: result.revision } : {}),
      ...(confidence === undefined ? {} : { confidence }),
      ...(phase ? { phase } : {}),
    });
    if (result.final) start = undefined;
  }
  return {
    async write(chunk: Packet) {
      const { vocabulary: terms, timing: arrival, ...packet } = chunk;
      timing.start(arrival);
      if (terms) vocabulary = terms;
      last = packet;
      const pcm = new Int16Array(
        chunk.bytes.buffer,
        chunk.bytes.byteOffset,
        chunk.bytes.byteLength / 2,
      );
      for (let i = 0; i < pcm.length; i += 512) {
        const frame = new Float32Array(Math.min(512, pcm.length - i));
        for (let j = 0; j < frame.length; j++) frame[j] = pcm[i + j]! / 32768;
        const result = await decoder.push(frame, chunk.late);
        timing.measure();
        publish(result);
      }
    },
    async finish() {
      timing.start();
      const result = await decoder.finish();
      timing.measure();
      publish(result);
    },
  };
}

const speakers: Partial<Record<LiveSpeaker, ReturnType<typeof speakerStream>>> =
  {};
let cancelled = false;
let busy = false;

function close() {
  parakeet.dispose();
  process.exit(0);
}

// The parent sends one packet at a time. A cancellation can arrive while
// native code borrows the current frame. Dispose only after that call returns.
// The parent also cancels after the last words and after an error. Closing
// without waiting for that would lose what was just sent, as after a crash.
function receive(input: unknown) {
  const parsed = LiveSpeechWorkerInputSchema.safeParse(input);
  if (!parsed.success) {
    publishToHost({ error: "Invalid speech worker request." });
    return;
  }
  const chunk = parsed.data;
  if (chunk === "cancel") {
    cancelled = true;
    if (!busy) close();
    return;
  }
  void processAudio(chunk);
}

async function processAudio(chunk: Packet | "end-microphone" | null) {
  busy = true;
  const failed = await loading;
  try {
    if (chunk === "end-microphone") {
      await speakers.me?.finish();
      delete speakers.me;
      publishToHost("ready");
    } else if (chunk) {
      if (failed) throw failed.reason;
      await (speakers[chunk.speaker] ??= speakerStream(chunk.speaker)).write(
        chunk,
      );
      publishToHost("ready");
    } else {
      await speakers.me?.finish();
      await speakers.them?.finish();
      publishToHost(null);
    }
  } catch (error) {
    publishToHost({
      error: error instanceof Error ? error.message : "Speech decoding failed.",
    });
  } finally {
    busy = false;
    if (cancelled) close();
  }
}

process.parentPort.on("message", ({ data }) => receive(data));
