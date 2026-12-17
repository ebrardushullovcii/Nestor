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
import {
  createTranscriptionLanes,
  type TranscribedChunk,
} from "./transcription-lanes";
import { createUtteranceGrouper, type Utterance } from "./utterance-grouper";

/** Audio in; transcript lines and finished utterances from them out. */
export interface CallAudio {
  readonly resetMicrophone: () => void;
  readonly setPause: (ms: number) => void;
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
  readonly onSpeech: () => void;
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
    const line = storeLine(services, deps.session, { result, link, finishing });
    if (!skipQuestion && result.recovered)
      recovered(line, services, { preview, onUtterance });
    else if (!skipQuestion) utterances.hear(chunk, text, speaker);
    else if (endingRemote && chunk.endOfUtterance) utterances.stop();
  }

  const output = overlapOutput(services, onResult);
  const captions = createLiveCaptions(services, output.append, preview);
  const lanes = createTranscriptionLanes(services, {
    session: deps.session,
    engine: () => {
      const engine = deps.routes.engine();
      return engine && "transcribe" in engine ? engine : null;
    },
    onResult,
  });

  return {
    receive(chunk) {
      if (!wanted(chunk, services, deps)) return;
      const engine = deps.routes.engine();
      if (chunk.mimeType === "audio/pcm") {
        if (engine && "open" in engine) {
          output.buffer(chunk);
          captions.push(engine, chunk);
        }
      } else if (!engine || "transcribe" in engine)
        lanes.push(chunk, finishing);
    },
    resetMicrophone() {
      lanes.resetMicrophone();
      captions.resetMicrophone();
    },
    setPause: captions.setPause,
    showPending,
    preview: read,
    takeOpen() {
      output.flush();
      preview("");
      return captions.takeOpen() ?? utterances.takeOpen();
    },
    async finish(finishCapture) {
      finishing = true;
      utterances.drain();
      if (finishCapture) await finishCapture();
      await Promise.all([captions.finish(), lanes.drain()]);
      await output.finish();
    },
    stop() {
      output.stop();
      preview("");
      finishing = false;
      captions.stop();
      lanes.stop();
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
    finishing: boolean;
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
  if (!state.finishing) session.context.compaction?.line(line.speaker);
  return line;
}

function questionPreview(services: LiveServices, deps: CallAudioDeps) {
  let open = false;
  let question = "";
  function publish(text: string) {
    if (text === question) return;
    if (!question && text) deps.onSpeech();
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
