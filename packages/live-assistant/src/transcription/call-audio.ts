import type {
  LiveAudioChunkInput,
  LiveTranscriptLine,
} from "@nestor/contracts";
import { speechLink, storeGap, storeLine } from "./transcript-lines";
import { correctSpelling } from "./vocabulary";
import type { soundHealth } from "./sound-health";
import { createLiveCaptions } from "./live-captions";
import type { LiveRoutes } from "../live-routes";
import type { LiveServices } from "../live-services";
import type { SessionController } from "../session/session-controller";
import type { TranscribedChunk } from "./transcribed-chunk";
import { theirPhrases, type Utterance } from "./their-phrases";

/** Audio in; transcript lines and finished utterances from them out. */
export interface CallAudio {
  /** The person's own words until now are still written down; the next are new. */
  readonly endMicrophone: () => void;
  readonly receive: (chunk: LiveAudioChunkInput) => void;
  /** The last words are being written down. */
  readonly ending: () => boolean;
  readonly finish: (finishCapture?: () => Promise<void>) => Promise<void>;
  /** What was heard until now is still written down; the next sound is new. */
  readonly rest: () => void;
  /** Words still on their way are marked as missing. */
  readonly stop: () => void;
  readonly retry: () => void;
  /** Until what they have said by now is read. Undefined when it is. */
  readonly unread: () => Promise<void> | undefined;
}

interface CallAudioDeps {
  readonly session: SessionController;
  readonly routes: LiveRoutes;
  /** They started, or stopped, making a sound. */
  readonly onSpeaking: (active: boolean) => void;
  /** Their words so far, or null when nothing came of them. */
  readonly onHearing: (utterance: Utterance | null) => void;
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
  function onResult(input: TranscribedChunk): void {
    const result = correct(input);
    const { chunk, text, unclear } = result;
    if (text === null) {
      if (chunk.speaker === "them") onHearing(null);
      return;
    }
    const { speaker, link } = speechLink(result, utterances.identify, services);
    storeLine(services, deps, { result, link });
    utterances.hear(chunk, text, { speaker, unclear });
  }

  // Work starts on what they said before it is certain they are done.
  function settled(input: TranscribedChunk) {
    const result = correct(input);
    if (!result.text) return;
    deps.onSettled(soFar(result, result.text));
  }
  function append(result: TranscribedChunk) {
    onResult(result);
    if (result.chunk.speaker === "them") utterances.stop();
  }
  const captions = createLiveCaptions(services, {
    append,
    settled,
    hearing: (chunk, text) => onHearing(soFar({ chunk }, text)),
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
      captions.push(engine, chunk);
    },
    endMicrophone: captions.endMicrophone,
    retry: captions.retry,
    unread: captions.unread,
    ending: () => ending,
    async finish(finishCapture) {
      ending = true;
      try {
        await finishCapture?.();
        await captions.finish();
      } finally {
        ending = false;
      }
    },
    rest: captions.rest,
    stop() {
      captions.stop();
      utterances.stop();
    },
  };
}
