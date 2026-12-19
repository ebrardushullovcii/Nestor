import type { LiveAudioChunkInput } from "@nestor/contracts";
import { packetize } from "../../../shared/pcm-packets";

// Selected applications and tabs already arrive in main as 16 kHz mono.
// Keep the same packet boundaries as the microphone worklet.
export function applicationStream(
  sessionId: string,
  receive: (chunk: LiveAudioChunkInput) => void,
  heartbeat: () => void,
) {
  const push = packetize();
  let nextPulse = 0;
  function send(samples: Int16Array) {
    const now = Date.now();
    receive({
      sessionId,
      speaker: "them",
      mimeType: "audio/pcm",
      bytes: new Uint8Array(
        samples.buffer,
        samples.byteOffset,
        samples.byteLength,
      ),
      startedAt: new Date(now - samples.length / 16).toISOString(),
      endedAt: new Date(now).toISOString(),
      endOfUtterance: false,
    });
  }
  return {
    write(frame: Float32Array) {
      const packet = push(frame);
      if (!packet) return;
      send(packet.samples);
      if (Date.now() >= nextPulse) {
        nextPulse = Date.now() + 2000;
        heartbeat();
      }
    },
    finish() {
      const tail = push.flush();
      if (tail) send(tail.samples);
    },
  };
}
