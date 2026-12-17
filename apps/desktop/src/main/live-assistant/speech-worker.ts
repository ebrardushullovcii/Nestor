import {
  type LiveSpeechWorkerInput,
  type LiveSpeaker,
  type LiveSpeechWorkerOutput,
  LiveSpeechWorkerInputSchema,
  LiveSpeechWorkerOptionsSchema,
} from "@nestor/contracts";
import {
  createParakeetDecoder,
  createSpeechDecoder,
} from "@nestor/os-integration";
import { parentPort, workerData } from "node:worker_threads";

// FastConformer runs in a Node worker. The Parakeet binding owns process-wide
// native callbacks, so each call gets its own Electron utility process.
type Packet = Extract<LiveSpeechWorkerInput, { speaker: LiveSpeaker }>;
const port = parentPort ?? process.parentPort;
const options = {
  entry: __filename,
  ...LiveSpeechWorkerOptionsSchema.parse(
    parentPort
      ? workerData
      : { folder: process.argv[2]!, pauseMs: Number(process.argv[3]) },
  ),
};
const parakeet = parentPort ? undefined : createParakeetDecoder(options);
const create = parakeet?.create ?? createSpeechDecoder(options);

function publishToHost(message: LiveSpeechWorkerOutput) {
  port.postMessage(message);
}
function speakerStream() {
  const decoder = create();
  let last: Packet | undefined;
  let start: string | undefined;
  function publish(result: Awaited<ReturnType<typeof decoder.push>>) {
    if (!last || !result) return;
    start ??= last.startedAt;
    const chunk = {
      ...last,
      bytes: new Uint8Array(),
      startedAt:
        "durationMs" in result && typeof result.durationMs === "number"
          ? new Date(Date.parse(last.endedAt) - result.durationMs).toISOString()
          : start,
      endOfUtterance: result.final,
    };
    publishToHost({ chunk, text: result.text });
    if (result.final) start = undefined;
  }
  return {
    async write(chunk: Packet) {
      last = chunk;
      const pcm = new Int16Array(
        chunk.bytes.buffer,
        chunk.bytes.byteOffset,
        chunk.bytes.byteLength / 2,
      );
      for (let i = 0; i < pcm.length; i += 512) {
        const frame = new Float32Array(Math.min(512, pcm.length - i));
        for (let j = 0; j < frame.length; j++) frame[j] = pcm[i + j]! / 32768;
        publish(await decoder.push(frame));
      }
    },
    discard() {
      if ("discard" in decoder) decoder.discard();
    },
    finish: async () => publish(await decoder.finish()),
  };
}

const speakers: Partial<Record<LiveSpeaker, ReturnType<typeof speakerStream>>> =
  {};
let cancelled = false;
let busy = false;

function close() {
  parakeet?.dispose();
  if (parentPort) parentPort.close();
  else process.exit(0);
}

// The parent sends one packet at a time. A cancellation can arrive while
// native code borrows the current frame. Dispose only after that call returns.
function receive(input: unknown) {
  const parsed = LiveSpeechWorkerInputSchema.safeParse(input);
  if (!parsed.success) {
    publishToHost({ error: "Invalid speech worker request." });
    cancelled = true;
    if (!busy) close();
    return;
  }
  const chunk = parsed.data;
  if (chunk === "reset-microphone") {
    speakers.me?.discard();
    delete speakers.me;
    return;
  }
  if (chunk === "cancel") {
    cancelled = true;
    if (!busy) close();
    return;
  }
  if (chunk && "pauseMs" in chunk) {
    options.pauseMs = chunk.pauseMs;
    return;
  }
  void processAudio(chunk);
}

async function processAudio(chunk: Packet | null) {
  busy = true;
  try {
    if (chunk) {
      await (speakers[chunk.speaker] ??= speakerStream()).write(chunk);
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
    cancelled = true;
  } finally {
    busy = false;
    if (cancelled || !chunk) close();
  }
}

if (parentPort) parentPort.on("message", receive);
else process.parentPort.on("message", ({ data }) => receive(data));
