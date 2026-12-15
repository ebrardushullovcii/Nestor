/** Mono signed 16-bit PCM for local speech engines. Empty means a pause. */
export function pcmWav(
  samples: Int16Array,
  sampleRate: number,
): Uint8Array<ArrayBuffer> {
  if (!samples.length) return new Uint8Array();
  const bytes = new Uint8Array(44 + samples.byteLength);
  const view = new DataView(bytes.buffer);
  const tag = (at: number, text: string) =>
    bytes.set(new TextEncoder().encode(text), at);
  tag(0, "RIFF");
  view.setUint32(4, bytes.length - 8, true);
  tag(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  tag(36, "data");
  view.setUint32(40, samples.byteLength, true);
  new Int16Array(bytes.buffer, 44).set(samples);
  return bytes;
}
