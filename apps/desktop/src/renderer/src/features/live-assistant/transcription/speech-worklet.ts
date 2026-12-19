import { packetize } from "../../../../../shared/pcm-packets";

// The AudioWorklet global scope is separate from the window's DOM types.
declare const sampleRate: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(
  name: string,
  processor: typeof SpeechProcessor,
): void;

/** Cuts the source into 96 ms PCM packets for the local speech model. */
class SpeechProcessor extends AudioWorkletProcessor {
  private readonly segment = packetize();
  // Confirm recovery on the first live quantum, then every two seconds.
  private frames = sampleRate * 2;
  private finished = false;

  constructor() {
    super();
    this.port.onmessage = () => {
      this.finished = true;
      const tail = this.segment.flush();
      if (tail) this.port.postMessage(tail, [tail.samples.buffer]);
      this.port.postMessage("finished");
    };
  }

  process(inputs: Float32Array[][]): boolean {
    if (this.finished) return false;
    const frame = inputs[0]?.[0];
    if (frame?.length) {
      this.frames += frame.length;
      if (this.frames >= sampleRate * 2) {
        this.frames = 0;
        this.port.postMessage("alive");
      }
      const result = this.segment(frame);
      if (result) this.port.postMessage(result, [result.samples.buffer]);
    }
    return true;
  }
}

registerProcessor("live-speech", SpeechProcessor);
