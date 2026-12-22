import type {
  LiveAudioChunkInput,
  LiveTranscriptLine,
} from "@nestor/contracts";
import { correctSpelling } from "./vocabulary";
import { overlapOutput } from "./overlap-output";
import { createLiveCaptions } from "./live-captions";
import type { LiveRoutes } from "../live-routes";
import type { LiveServices } from "../live-services";
import type { SessionController } from "../session/session-controller";
import type { TranscribedChunk } from "./transcribed-chunk";
import { createUtteranceGrouper, type Utterance } from "./utterance-grouper";

/** Audio in; transcript lines and finished utterances from them out. */
export interface CallAudio {
  readonly resetMicrophone: () => void;
  readonly showPending: (text: string) => void;
  readonly preview: () => string;
  readonly receive: (chunk: LiveAudioChunkInput) => void;
  /** Ends what they are saying now and returns it, for "answer now". */
  readonly takeOpen: () => Utterance | null;
  readonly finish: (finishCapture?: () => Promise<void>) => Promise<void>;
  readonly stop: () => void;
}

interface CallAudioDeps {
  readonly session: SessionController;
  readonly routes: LiveRoutes;
  /** They started, or stopped, making a sound. */
  readonly onSpeaking: (active: boolean) => void;
  /** A pause: the same words as the utterance, unless they go on. */
  readonly onSettled: (utterance: Utterance) => void;
  readonly onUtterance: (utterance: Utterance) => void;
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

function speechLink(
  result: TranscribedChunk,
  identify: () => string,
  services: LiveServices,
) {
  const { chunk } = result;
  if (chunk.speaker !== "them") return { speaker: undefined, link: {} };
  const speaker = result.mixed
    ? { mixed: true as const }
    : services.settings().questions.speakerNames
      ? services.meeting?.speaker(chunk.startedAt, chunk.endedAt)
      : undefined;
  return {
    speaker,
    link: {
      utteranceId: result.utteranceId ?? identify(),
      ...(typeof speaker === "string" ? { speakerName: speaker } : {}),
      ...(result.recovered?.speakerName
        ? { speakerName: result.recovered.speakerName }
        : {}),
    },
  };
}

export function createCallAudio(
  services: LiveServices,
  deps: CallAudioDeps,
): CallAudio {
  const { preview, read, showPending, onUtterance } = questionPreview(
    services,
    deps,
  );
  const utterances = createUtteranceGrouper(services, onUtterance, preview);

  const correct = correctSpelling(services);
  let finishing = false;
  function onResult(input: TranscribedChunk, answered = false): void {
    const result = correct(input);
    const skipQuestion = finishing || answered;
    const { chunk, text } = result;
    const endingRemote = finishing && chunk.speaker === "them";
    if (text === null) {
      if (!skipQuestion) utterances.hear(chunk, null);
      else if (endingRemote) utterances.stop();
      return;
    }
    const { speaker, link } = speechLink(result, utterances.identify, services);
    const line = storeLine(services, deps.session, { result, link });
    if (!skipQuestion && result.recovered)
      recovered(line, services, { preview, onUtterance });
    else if (!skipQuestion)
      utterances.hear(chunk, text, { speaker, unclear: result.unclear });
    else if (endingRemote && chunk.endOfUtterance) utterances.stop();
  }

  const output = overlapOutput(services, onResult);
  // Work starts on what they said before it is certain they are done.
  function settled(input: TranscribedChunk) {
    const { text, chunk, unclear } = correct(input);
    if (!text) return;
    const { speaker } = speechLink(input, utterances.identify, services);
    deps.onSettled(
      utterances.soFar(chunk, text, {
        speaker,
        ...(unclear ? { unclear } : {}),
      }),
    );
  }
  const captions = createLiveCaptions(services, {
    append: output.append,
    settled,
    preview,
    speaking: deps.onSpeaking,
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
    showPending,
    preview: read,
    takeOpen() {
      output.flush();
      preview("");
      utterances.stop();
      return captions.takeOpen();
    },
    async finish(finishCapture) {
      finishing = true;
      if (finishCapture) await finishCapture();
      await captions.finish();
      await output.finish();
    },
    stop() {
      output.stop();
      preview("");
      finishing = false;
      captions.stop();
      utterances.stop();
    },
  };
}

function storeLine(
  services: LiveServices,
  session: SessionController,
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
  };
  services.store.appendLine(line);
  services.emit({ type: "line", line });
  return line;
}

function questionPreview(services: LiveServices, deps: CallAudioDeps) {
  let open = false;
  let question = "";
  function publish(text: string) {
    if (text === question) return;
    question = text;
    services.emit({ type: "question-preview", text });
  }
  return {
    read: () => question,
    preview: (text: string) => {
      open = !!text;
      publish(text);
    },
    onUtterance: (speech: Utterance) => {
      open = false;
      deps.onUtterance(speech);
    },
    showPending: (text: string) => {
      // Mode changes can replace a completed question, never a live caption.
      if (!open) publish(text);
    },
  };
}

function recovered(
  line: LiveTranscriptLine,
  services: LiveServices,
  {
    preview,
    onUtterance,
  }: {
    preview: (text: string) => void;
    onUtterance: CallAudioDeps["onUtterance"];
  },
) {
  preview(services.settings().questions.mode === "manual" ? line.text : "");
  onUtterance({
    utteranceId: line.utteranceId!,
    text: line.text,
    mixed: true,
    startedAt: line.startedAt,
    heardAt: line.endedAt,
    ...(line.speakerName ? { speakerName: line.speakerName } : {}),
  });
}
