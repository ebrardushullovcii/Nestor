import type {
  LiveAudioChunkInput,
  LiveTranscriptLine,
} from "@nestor/contracts";
import { speechLink, storeGap, storeLine } from "./transcript-lines";
import { correctSpelling } from "./vocabulary";
import type { soundHealth } from "./sound-health";
import { overlapOutput } from "./overlap-output";
import { createLiveCaptions } from "./live-captions";
import type { LiveRoutes } from "../live-routes";
import type { LiveServices } from "../live-services";
import type { SessionController } from "../session/session-controller";
import type { TranscribedChunk } from "./transcribed-chunk";
import { theirPhrases, type Utterance } from "./their-phrases";

/** Audio in; transcript lines and finished utterances from them out. */
export interface CallAudio {
  readonly resetMicrophone: () => void;
  readonly receive: (chunk: LiveAudioChunkInput) => void;
  /** Two voices still being told apart count as they were heard. */
  readonly settle: () => void;
  /** The last words are being written down. */
  readonly ending: () => boolean;
  readonly finish: (finishCapture?: () => Promise<void>) => Promise<void>;
  /** `told`: words still on their way are marked as missing. Pause drops them. */
  readonly stop: (told: boolean) => void;
  readonly retry: () => void;
}

interface CallAudioDeps {
  readonly session: SessionController;
  readonly routes: LiveRoutes;
  /** They started, or stopped, making a sound. */
  readonly onSpeaking: (active: boolean) => void;
  /** Their words so far, or null when nothing came of them. */
  readonly onHearing: (utterance: Utterance | null) => void;
  /** Part of this phrase was answered already. */
  readonly answered: (utteranceId: string) => boolean;
  /** A pause: the same words as the utterance, unless they go on. */
  readonly onSettled: (utterance: Utterance) => void;
  readonly onUtterance: (utterance: Utterance) => void;
  /** The person said something themselves. */
  readonly onOwn: (line: LiveTranscriptLine) => void;
  readonly sound: Pick<ReturnType<typeof soundHealth>, "delayed" | "unread">;
}

function wanted(
  chunk: LiveAudioChunkInput,
  services: LiveServices,
  deps: CallAudioDeps,
) {
  const open = deps.session.current();
  if (open?.id !== chunk.sessionId || open.status !== "active") return false;
  const capture = services.settings().capture;
  return chunk.speaker === "me" ? capture.microphone : capture.systemAudio;
}

/** What they have said of a phrase by now, and who it is. */
const spoken =
  (services: LiveServices, phrases: ReturnType<typeof theirPhrases>) =>
  (
    { chunk, unclear }: Pick<TranscribedChunk, "chunk" | "unclear">,
    text: string,
  ) => {
    const { speaker } = speechLink({ chunk }, phrases.identify, services);
    return phrases.soFar(chunk, text, { speaker, unclear });
  };

export function createCallAudio(
  services: LiveServices,
  deps: CallAudioDeps,
): CallAudio {
  const { onHearing, onUtterance } = deps;
  const utterances = theirPhrases(services, onUtterance);
  const soFar = spoken(services, utterances);

  const correct = correctSpelling(services);
  let ending = false;
  function onResult(input: TranscribedChunk, silent = false): void {
    const result = correct(input);
    const { chunk, text, unclear, utteranceId } = result;
    if (text === null) {
      if (chunk.speaker === "them") onHearing(null);
      return;
    }
    const { speaker, link } = speechLink(result, utterances.identify, services);
    const line = storeLine(services, deps, { result, link });
    if (silent) return;
    if (result.recovered) recovered(line, onUtterance);
    else utterances.hear(chunk, text, { speaker, unclear, utteranceId });
  }

  const output = overlapOutput(services, deps.answered, onResult);
  // Work starts on what they said before it is certain they are done.
  function settled(input: TranscribedChunk) {
    const result = correct(input);
    if (!result.text) return;
    // The phrase before it is decided first.
    output.flush();
    deps.onSettled(soFar(result, result.text));
  }
  /** Their phrase is over at once, also while its voices are still separated. */
  function append(result: TranscribedChunk) {
    const { chunk } = result;
    if (chunk.speaker === "me") return output.append(result);
    const utteranceId = utterances.identify();
    utterances.stop();
    output.append({ ...result, utteranceId });
  }
  const captions = createLiveCaptions(services, {
    append,
    settled,
    hearing: (chunk, text) => {
      onHearing(soFar({ chunk }, text));
    },
    stopped: () => onHearing(null),
    speaking: deps.onSpeaking,
    delay: deps.sound.delayed,
    unread: deps.sound.unread,
    missing: (span) => storeGap(services, deps.session, span),
  });

  return {
    receive(chunk) {
      if (!wanted(chunk, services, deps)) return;
      const engine = deps.routes.engine();
      if (!engine || chunk.mimeType !== "audio/pcm") return;
      output.buffer(chunk);
      captions.push(engine, chunk);
    },
    resetMicrophone: () => captions.resetMicrophone(),
    retry: captions.retry,
    settle: output.flush,
    ending: () => ending,
    async finish(finishCapture) {
      ending = true;
      try {
        await finishCapture?.();
        await captions.finish();
        await output.finish();
      } finally {
        ending = false;
      }
    },
    stop(told) {
      output.stop();
      captions.stop(told);
      utterances.stop();
    },
  };
}

function recovered(
  line: LiveTranscriptLine,
  onUtterance: CallAudioDeps["onUtterance"],
) {
  onUtterance({
    utteranceId: line.utteranceId!,
    text: line.text,
    mixed: true,
    startedAt: line.startedAt,
    heardAt: line.endedAt,
    ...(line.speakerName ? { speakerName: line.speakerName } : {}),
  });
}
