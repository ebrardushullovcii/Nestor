import type { LIVE_PCM_PACKET_SAMPLES } from "@nestor/contracts";

// The AudioWorklet global scope is separate from the window's DOM types.
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(
  name: string,
  processor: new () => AudioWorkletProcessor,
): void;

// One 96 ms speech packet of mono signed PCM per message, the size the
// desktop's speech worker takes. No recording and no unbounded queue.
const PACKET: typeof LIVE_PCM_PACKET_SAMPLES = 1536;

class TabAudio extends AudioWorkletProcessor {
  private readonly samples = new Int16Array(PACKET);
  private cursor = 0;
  private enabled = false;
  constructor() {
    super();
    this.port.onmessage = ({ data }: MessageEvent<boolean>) => {
      this.enabled = data;
      this.cursor = 0;
    };
  }
  process(inputs: Float32Array[][]): boolean {
    const frame = inputs[0]?.[0];
    if (!this.enabled || !frame) return true;
    for (const sample of frame) {
      this.samples[this.cursor++] = Math.max(
        -32768,
        Math.min(32767, sample * 32768),
      );
      if (this.cursor === this.samples.length) {
        this.port.postMessage(this.samples);
        this.cursor = 0;
      }
    }
    return true;
  }
}
registerProcessor("meeting-pcm", TabAudio);
