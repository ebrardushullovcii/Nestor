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
  /** What is left of a phrase of which the beginning was asked, or dismissed. */
  readonly rest?: {
    /** The beginning. */
    readonly after: string;
    /** The question it was in, in the words known now. None when dismissed. */
    readonly asked?: string;
  };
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

interface Source {
  readonly speaker?: Speaker;
  readonly unclear?: boolean | undefined;
  /** Of a phrase that is over. */
  readonly utteranceId?: string | undefined;
}

/** Gives each of their phrases one id, from its first settled words to the end. */
export function theirPhrases(
  services: LiveServices,
  onFinished: (utterance: Utterance) => void,
) {
  let id: string | undefined;
  const identify = () => (id ??= services.newId());
  const soFar = (
    chunk: LiveAudioChunkInput,
    text: string,
    { speaker, unclear, utteranceId = identify() }: Source = {},
  ): Utterance => ({
    ...attribution(speaker),
    ...(unclear ? { unclear } : {}),
    utteranceId,
    text,
    startedAt: chunk.startedAt,
    heardAt: chunk.endedAt,
  });
  return {
    identify,
    soFar,
    hear(chunk: LiveAudioChunkInput, text: string, source: Source) {
      if (chunk.speaker === "them") onFinished(soFar(chunk, text, source));
    },
    /** The phrase is over; the next one is new. */
    stop() {
      id = undefined;
    },
  };
}
