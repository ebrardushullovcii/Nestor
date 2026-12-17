import type { LiveAudioChunkInput, LiveSpeaker } from "@nestor/contracts";
import type { LiveServices } from "../live-services";

// Silence is normal. Warn only after sustained input with no partial or
// final text. Never restart recognition solely on a volume estimate.
export function captionHealth(services: Pick<LiveServices, "emit">) {
  const levels = () => ({ active: 0, silent: 0, warned: false });
  const sources = { me: levels(), them: levels() };
  function reset(speaker: LiveSpeaker) {
    if (sources[speaker].warned)
      services.emit({
        type: "lane",
        lane: { speaker, state: "idle", pending: 0, detail: null },
      });
    sources[speaker] = levels();
  }
  return {
    reset,
    observe({ bytes, speaker }: LiveAudioChunkInput) {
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
      services.emit({
        type: "lane",
        lane: {
          speaker,
          state: "error",
          pending: 0,
          detail:
            "Sound detected without captions. Check the input and language, or pause and resume.",
        },
      });
    },
  };
}
