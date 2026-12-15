import type { LiveAudioChunkInput, LiveSpeaker } from "@nestor/contracts";
import { createSpeechDecoder } from "@nestor/os-integration";
import { parentPort, workerData } from "node:worker_threads";

const port = parentPort;
if (!port) throw new Error("Speech recognition requires a worker.");
const create = createSpeechDecoder({
  ...(workerData as { folder: string; pauseMs: number }),
  entry: __filename,
});

function speakerStream() {
  const decoder = create();
  let last: LiveAudioChunkInput | undefined;
  let start: string | undefined;
  function publish(result: ReturnType<typeof decoder.push>) {
    if (!last || !result) return;
    start ??= last.startedAt;
    const chunk = {
      ...last,
      bytes: new Uint8Array(),
      startedAt: start,
      endOfUtterance: result.final,
    };
    port?.postMessage({ chunk, text: result.text });
    if (result.final) start = undefined;
  }
  return {
    write(chunk: LiveAudioChunkInput) {
      last = chunk;
      const pcm = new Int16Array(
        chunk.bytes.buffer,
        chunk.bytes.byteOffset,
        chunk.bytes.byteLength / 2,
      );
      for (let i = 0; i < pcm.length; i += 512)
        publish(
          decoder.push(
            Float32Array.from(
              pcm.subarray(i, i + 512),
              (sample) => sample / 32768,
            ),
          ),
        );
    },
    finish: () => publish(decoder.finish()),
  };
}

const speakers: Record<LiveSpeaker, ReturnType<typeof speakerStream>> = {
  me: speakerStream(),
  them: speakerStream(),
};
port.on("message", (chunk: LiveAudioChunkInput | null) => {
  if (chunk) return speakers[chunk.speaker].write(chunk);
  speakers.me.finish();
  speakers.them.finish();
  port.postMessage(null);
  port.close();
});
