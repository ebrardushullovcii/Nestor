import {
  LIVE_MISSING_SOUND,
  type LiveAudioChunkInput,
  type LiveTranscriptLine,
} from "@nestor/contracts";
import type { Utterance } from "../language/speech";
import type { LiveRoutes, LiveServices, StreamingEngine } from "../ports";
import type { SessionController } from "../session/session-controller";
import { createLiveCaptions, type TranscribedChunk } from "./live-captions";
import type { SoundSpan } from "./sound-backlog";
import type { soundHealth } from "./sound-health";
import { theirPhrases } from "./their-phrases";
import { vocabulary } from "./vocabulary";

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
  readonly newerSpeech: (at: string) => boolean;
}

interface CallAudioDeps {
  readonly session: SessionController;
  readonly routes: LiveRoutes;
  /** They started, or stopped, making a sound. */
  readonly onPacket: (chunk: LiveAudioChunkInput) => void;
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
    {
      chunk,
      unclear,
      revision,
    }: Pick<TranscribedChunk, "chunk" | "unclear" | "revision">,
    text: string,
  ) => {
    const { speaker } = speechLink({ chunk }, phrases.identify, services);
    return phrases.soFar(chunk, text, { speaker, unclear, revision });
  };

export function createCallAudio(
  services: LiveServices,
  deps: CallAudioDeps,
): CallAudio {
  const { onHearing, onUtterance } = deps;
  const utterances = theirPhrases(services, onUtterance);
  const soFar = spoken(services, utterances);

  const vocabulary = deps.session.context.vocabulary;
  const read = readPhrase(services, vocabulary, utterances.identify);
  let ending = false;
  /** Stays when its model goes during the call: the sound waits for the next one. */
  let engine: StreamingEngine | null = null;
  function onResult(input: TranscribedChunk): void {
    const result = read(input);
    const { chunk, text, unclear } = result;
    if (text === null) {
      if (chunk.speaker === "them") onHearing(null);
      return;
    }
    const { speaker, link } = speechLink(result, utterances.identify, services);
    storeLine(services, deps, { result, link });
    if (chunk.speaker === "them" && !unclear) vocabulary.hear(text);
    utterances.hear(chunk, text, {
      speaker,
      unclear,
      revision: result.revision,
    });
  }

  // Work starts on what they said before it is certain they are done.
  function settled(input: TranscribedChunk) {
    const result = read(input);
    if (!result.text) return;
    deps.onSettled(soFar(result, result.text));
  }
  function append(result: TranscribedChunk) {
    onResult(result);
    if (result.chunk.speaker === "them") utterances.stop();
  }
  const captions = createLiveCaptions(services, {
    append,
    vocabulary: vocabulary.current,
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
      if (!ending && chunk.mimeType === "audio/pcm") deps.onPacket(chunk);
      engine = deps.routes.engine() ?? engine;
      if (!engine || chunk.mimeType !== "audio/pcm") return;
      captions.push(engine, chunk);
    },
    endMicrophone: captions.endMicrophone,
    retry: captions.retry,
    unread: captions.unread,
    newerSpeech: captions.newerSpeech,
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
      engine = null;
      captions.stop();
      utterances.stop();
    },
  };
}

function speechLink(
  { chunk }: Pick<TranscribedChunk, "chunk">,
  identify: () => string,
  services: LiveServices,
) {
  if (chunk.speaker !== "them") return { speaker: undefined, link: {} };
  const speaker = services.settings().questions.speakerNames
    ? services.meeting?.speaker(chunk.startedAt, chunk.endedAt)
    : undefined;
  return {
    speaker,
    link: {
      utteranceId: identify(),
      ...(typeof speaker === "string" ? { speakerName: speaker } : {}),
    },
  };
}

/** Never a silent gap: the transcript says where words are missing. */
function storeGap(
  services: LiveServices,
  session: SessionController,
  span: SoundSpan,
) {
  const open = session.current();
  if (!open) return;
  const ms = Date.parse(span.endedAt) - Date.parse(span.startedAt);
  const length =
    ms < 90_000
      ? Math.max(1, Math.round(ms / 1000)) + " seconds"
      : Math.round(ms / 60_000) + " minutes";
  const line: LiveTranscriptLine = {
    ...span,
    id: services.newId(),
    sessionId: open.id,
    seq: session.nextLineSeq(),
    speaker: "them",
    text: `[About ${length} missing here]`,
    engine: LIVE_MISSING_SOUND,
    engineMs: 0,
  };
  services.store.appendLine(line);
  services.emit({ type: "line", line });
}

function storeLine(
  services: LiveServices,
  {
    session,
    onOwn,
  }: { session: SessionController; onOwn: (line: LiveTranscriptLine) => void },
  state: {
    result: TranscribedChunk;
    link: ReturnType<typeof speechLink>["link"];
  },
) {
  const { result, link } = state;
  const { chunk } = result;
  const line: LiveTranscriptLine = {
    id: services.newId(),
    ...link,
    sessionId: chunk.sessionId,
    seq: session.nextLineSeq(),
    speaker: chunk.speaker,
    text: result.text!,
    startedAt: chunk.startedAt,
    endedAt: chunk.endedAt,
    engine: result.engine,
    engineMs: result.engineMs,
    ...(result.timing ? { timing: result.timing } : {}),
  };
  services.store.appendLine(line);
  services.emit({ type: "line", line });
  if (chunk.speaker === "me") onOwn(line);
}

function readPhrase(
  services: LiveServices,
  terms: SessionController["context"]["vocabulary"],
  identify: () => string,
) {
  const spell = vocabulary();
  return (input: TranscribedChunk) => {
    if (!input.text) return input;
    const text = spell(
      services.settings().interviewTools.vocabulary,
      input.text,
    );
    if (input.chunk.speaker === "them") {
      // A literal spelling chosen by the user always outranks the stream.
      terms.record(
        identify(),
        text,
        text === input.text ? input.alternateTerm : undefined,
      );
    }
    return { ...input, text };
  };
}
