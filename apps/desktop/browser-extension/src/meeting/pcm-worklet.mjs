/* global AudioWorkletProcessor, registerProcessor */
// 32 ms of mono signed PCM per message. No recording and no unbounded queue.
class TabAudio extends AudioWorkletProcessor {
  constructor() {
    super();
    this.samples = new Int16Array(512);
    this.cursor = 0;
    this.port.onmessage = ({ data }) => {
      this.enabled = data;
      this.cursor = 0;
    };
  }
  process(inputs) {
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
