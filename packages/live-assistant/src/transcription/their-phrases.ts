import type { LiveAudioChunkInput } from "@nestor/contracts";
import { phraseEndMs } from "../language/phrase-end";
import type { Utterance } from "../language/speech";
import type { LiveServices } from "../ports";
import { isoAt } from "../timing";

type Speaker = ReturnType<NonNullable<LiveServices["meeting"]>["speaker"]>;

function attribution(speaker: Speaker) {
  return typeof speaker === "string" ? { speakerName: speaker } : speaker;
}

interface Source {
  readonly revision?: Utterance["revision"];
  readonly speaker?: Speaker;
  readonly unclear?: boolean | undefined;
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
    { speaker, unclear, revision }: Source = {},
  ): Utterance => ({
    ...attribution(speaker),
    ...(revision ? { revision } : {}),
    ...(unclear ? { unclear } : {}),
    utteranceId: identify(),
    text,
    startedAt: chunk.startedAt,
    heardAt: chunk.endedAt,
    saidAt: isoAt(Date.parse(chunk.endedAt) - phraseEndMs(text)),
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
