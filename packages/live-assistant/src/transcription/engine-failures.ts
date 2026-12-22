import type { LiveAudioChunkInput } from "@nestor/contracts";

/** Engines that may stop at the same sound before it is skipped. */
const ATTEMPTS = 3;
const RETRY_MS = [0, 1000, 3000, 10_000, 30_000] as const;

/** Counts the engines that stop, and where. */
export function engineFailures() {
  let count = 0;
  let same = 0;
  let at: LiveAudioChunkInput | undefined;
  return {
    count: () => count,
    /** Until the next attempt. */
    wait: () => RETRY_MS[Math.min(count, RETRY_MS.length) - 1] ?? 0,
    /** Nothing works, so more attempts are unlikely to help. */
    hopeless: () => count >= ATTEMPTS,
    /** Each engine that hangs at the same sound gives the next one longer. */
    patience: () => 2 ** same,
    /** `worked`: this engine had read other sound. True when no engine gets past `packet`. */
    add(packet: LiveAudioChunkInput | undefined, worked: boolean) {
      count++;
      same = !worked ? 0 : packet && packet === at ? same + 1 : 1;
      at = packet;
      if (same < ATTEMPTS) return false;
      at = undefined;
      same = 0;
      return true;
    },
    /** Past the sound where the last one stopped, so all is well again. */
    passed(packet: LiveAudioChunkInput | undefined) {
      if (at && packet !== at) return;
      at = undefined;
      count = same = 0;
    },
  };
}
