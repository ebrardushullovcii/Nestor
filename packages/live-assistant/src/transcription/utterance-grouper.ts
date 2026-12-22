import type { LiveAudioChunkInput } from "@nestor/contracts";
import type { LiveServices } from "../live-services";

/** Something they said, from start to pause. */
export interface Utterance {
  readonly utteranceId: string;
  readonly text: string;
  readonly startedAt?: string;
  readonly heardAt: string;
  readonly speakerName?: string;
  readonly mixed?: boolean;
  /** Probably not English, so wait for a person before answering. */
  readonly unclear?: boolean;
}

// Recognition and network queues can delay either result independently.
export function speechGapMs(
  previous: Pick<Utterance, "heardAt">,
  next: Pick<Utterance, "startedAt" | "heardAt">,
) {
  return Math.max(
    0,
    Date.parse(next.startedAt ?? next.heardAt) - Date.parse(previous.heardAt),
  );
}

type Speaker = ReturnType<NonNullable<LiveServices["meeting"]>["speaker"]>;

function attribution(speaker: Speaker) {
  return typeof speaker === "string" ? { speakerName: speaker } : speaker;
}

type Source = { speaker: Speaker; unclear?: boolean | undefined };

/** Gives each of their phrases one id, from its first settled words to the end. */
export function createUtteranceGrouper(
  services: LiveServices,
  onFinished: (utterance: Utterance) => void,
  preview: (text: string) => void,
) {
  let id: string | undefined;
  const identify = () => (id ??= services.newId());
  const soFar = (
    chunk: LiveAudioChunkInput,
    text: string,
    { speaker, unclear }: Source = { speaker: undefined },
  ): Utterance => ({
    ...attribution(speaker),
    ...(unclear ? { unclear } : {}),
    utteranceId: identify(),
    text,
    startedAt: chunk.startedAt,
    heardAt: chunk.endedAt,
  });
  return {
    identify,
    soFar,
    hear(chunk: LiveAudioChunkInput, text: string | null, source?: Source) {
      if (chunk.speaker === "me") return;
      const utterance = text ? soFar(chunk, text, source) : null;
      id = undefined;
      if (!utterance) return;
      const manual = services.settings().questions.mode === "manual";
      preview(manual ? utterance.text : "");
      onFinished(utterance);
    },
    /** The phrase was used or dropped; the next one is new. */
    stop() {
      id = undefined;
    },
  };
}
