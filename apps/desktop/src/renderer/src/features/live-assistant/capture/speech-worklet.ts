import { createSpeechSegmenter, packetize } from "./speech-segmenter";

// The AudioWorklet global scope is separate from the window's DOM types.
declare const sampleRate: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(
  name: string,
  processor: typeof SpeechProcessor,
): void;

class SpeechProcessor extends AudioWorkletProcessor {
  private readonly segment;
  private finished = false;

  constructor(options: {
    processorOptions: {
      speaker: "me" | "them";
      streaming: boolean;
      chunkSeconds: number;
      waitForPauseMs: number;
    };
  }) {
    super();
    this.segment = options.processorOptions.streaming
      ? packetize()
      : createSpeechSegmenter({
          ...options.processorOptions,
          sampleRate,
        });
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
      const result = this.segment(frame);
      if (result) this.port.postMessage(result, [result.samples.buffer]);
    }
    return true;
  }
}

registerProcessor("live-speech", SpeechProcessor);
