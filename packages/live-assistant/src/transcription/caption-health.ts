import type { LiveAudioChunkInput, LiveSpeaker } from "@nestor/contracts";

// Silence is normal. Warn only after sustained input with no partial or
// final text. Never restart recognition solely on a volume estimate.
export function captionHealth(
  unread: (speaker: LiveSpeaker, unread: boolean) => void,
) {
  const levels = () => ({ active: 0, silent: 0, warned: false });
  const sources = { me: levels(), them: levels() };
  function reset(speaker: LiveSpeaker) {
    if (sources[speaker].warned) unread(speaker, false);
    sources[speaker] = levels();
  }
  return {
    reset,
    observe: ({ bytes, speaker }: LiveAudioChunkInput) => {
      const source = sources[speaker];
      if (source.warned) return;
      const data = new DataView(
        bytes.buffer,
        bytes.byteOffset,
        bytes.byteLength,
      );
      let power = 0;
      for (let at = 0; at + 1 < bytes.byteLength; at += 32)
        power += data.getInt16(at, true) ** 2;
      if (power < 96 * 320 ** 2) {
        if (++source.silent > 50) source.active = 0;
        return;
      }
      source.silent = 0;
      if (++source.active < 210) return;
      source.warned = true;
      unread(speaker, true);
    },
  };
}
