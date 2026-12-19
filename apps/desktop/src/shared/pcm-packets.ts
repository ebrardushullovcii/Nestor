import type { LIVE_PCM_PACKET_SAMPLES } from "@nestor/contracts";

// Three 32 ms VAD frames per packet. Inputs are at most one packet long.
const PACKET: typeof LIVE_PCM_PACKET_SAMPLES = 1536;

export function packetize() {
  let samples = new Int16Array(PACKET);
  let size = 0;
  function flush() {
    if (!size) return null;
    const packet = { samples, endOfUtterance: false };
    samples = new Int16Array(PACKET);
    size = 0;
    return packet;
  }
  function push(frame: Float32Array) {
    let packet = null;
    for (let i = 0; i < frame.length; i++) {
      samples[size++] = Math.max(-32768, Math.min(32767, frame[i]! * 32768));
      if (size === samples.length) packet = flush();
    }
    return packet;
  }
  return Object.assign(push, { flush });
}
