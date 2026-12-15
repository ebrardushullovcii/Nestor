import type { LiveAudioChunkInput } from "@nestor/contracts";
import { isoAt, type LiveServices } from "../live-services";

/** Something they said from start to pause: one or more of their lines. */
export interface Utterance {
  readonly text: string;
  readonly heardAt: string;
}

interface UtteranceGrouper {
  readonly hear: (chunk: LiveAudioChunkInput, text: string | null) => void;
  /** Ends what they are saying now and returns it instead of handing it on. */
  readonly takeOpen: () => Utterance | null;
  /** Drops the open utterance (pause or end). */
  readonly stop: () => void;
}

/** Continuous capture measures the pause itself, including during slow transcription. */
export function createUtteranceGrouper(
  services: LiveServices,
  onFinished: (utterance: Utterance) => void,
): UtteranceGrouper {
  let continuous = false;
  let parts: string[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;

  const take = (): Utterance | null => {
    if (timer) clearTimeout(timer);
    timer = null;
    continuous = false;
    const text = parts.join(" ").trim();
    parts = [];
    return text ? { text, heardAt: isoAt(services.clock()) } : null;
  };
  const finish = () => {
    const utterance = take();
    if (utterance) onFinished(utterance);
  };

  return {
    hear(chunk, text) {
      if (chunk.speaker === "me") {
        if (text && !continuous) finish();
        return;
      }
      if (text) parts.push(text);
      if (timer) clearTimeout(timer);
      continuous = chunk.endOfUtterance === false;
      if (continuous) return;
      if (chunk.endOfUtterance || !text) return finish();
      timer = setTimeout(finish, services.settings().questions.waitForPauseMs);
    },
    takeOpen: take,
    stop: () => void take(),
  };
}
