import type {
  LiveAudioChunkInput,
  LiveQuestionInput,
  LiveVoiceState,
} from "@nestor/contracts";
import type { LiveServices } from "../ports";
import { recentSound, type Span } from "./question-sound";

/** Remembering audio locally and sending it are independent decisions.
 * Each send takes one snapshot, even if another question starts while it streams. */
export function questionBuffer(services: LiveServices, changed: () => void) {
  const sound = recentSound();
  let input: LiveQuestionInput = "transcript";
  let armedAt: number | undefined;
  let since = 0;
  const sendsAudio = () => armedAt !== undefined || input !== "transcript";
  const keeping = () =>
    sendsAudio() || services.settings().questions.keepRecentAudio;
  function clear() {
    sound.clear();
    since = services.clock();
  }
  function select(next: LiveQuestionInput, once = false) {
    const kept = keeping();
    input = next;
    armedAt = once ? services.clock() : undefined;
    if (!kept || !keeping()) clear();
    changed();
  }
  return {
    sendsAudio,
    state: (): LiveVoiceState => ({
      input,
      ...(armedAt === undefined ? {} : { next: true }),
    }),
    reset(next: LiveQuestionInput) {
      clear();
      input = next;
      armedAt = undefined;
    },
    select,
    next: (enabled: boolean) => select(input, enabled),
    bufferChanged: () => {
      if (!sendsAudio()) clear();
    },
    receive(chunk: LiveAudioChunkInput) {
      if (keeping() && Date.parse(chunk.startedAt) >= since) sound.add(chunk);
    },
    read: (spans: readonly Span[]) => sound.read(spans, services.clock()),
    /** A previously sent question on a screenshot must not consume the next one. */
    take(spans: readonly Span[], skipRead = false) {
      const latest = spans.at(-1);
      const once =
        armedAt !== undefined && latest && Date.parse(latest.heardAt) > armedAt;
      const kind = once ? "audio" : input;
      const bytes =
        skipRead || kind === "transcript"
          ? undefined
          : sound.read(spans, services.clock());
      if (once) select(input);
      return { kind, bytes };
    },
  };
}
