import type {
  LiveAudioChunkInput,
  LiveTranscriptLine,
} from "@nestor/contracts";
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
interface CallAudio {
  readonly receive: (chunk: LiveAudioChunkInput) => void;
  /** Ends what they are saying now and returns it, for "answer now". */
  readonly takeOpen: () => Utterance | null;
  readonly finish: (finishCapture?: () => Promise<void>) => Promise<void>;
  readonly stop: () => void;
}

interface CallAudioDeps {
  readonly session: SessionController;
  readonly routes: LiveRoutes;
  readonly onUtterance: (utterance: Utterance) => void;
}

export function createCallAudio(
  services: LiveServices,
  deps: CallAudioDeps,
): CallAudio {
  const utterances = createUtteranceGrouper(services, deps.onUtterance);

  let finishing = false;
  function onResult(result: TranscribedChunk, answered = false): void {
    const skipQuestion = finishing || answered;
    const { chunk, text } = result;
    if (text === null)
      return skipQuestion ? undefined : utterances.hear(chunk, null);
    const line: LiveTranscriptLine = {
      id: services.newId(),
      sessionId: chunk.sessionId,
      seq: deps.session.nextLineSeq(),
      speaker: chunk.speaker,
      text,
      startedAt: chunk.startedAt,
      endedAt: chunk.endedAt,
      engine: result.engine,
      engineMs: result.engineMs,
    };
    services.store.appendLine(line);
    services.emit({ type: "line", line });
    if (!skipQuestion) utterances.hear(chunk, text);
  }

  const captions = createLiveCaptions(services, onResult);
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
      const open = deps.session.current();
      const capture = services.settings().capture;
      const wanted =
        chunk.speaker === "me" ? capture.microphone : capture.systemAudio;
      if (open?.id !== chunk.sessionId || open.status !== "active" || !wanted)
        return;
      const engine = deps.routes.engine();
      if (chunk.mimeType === "audio/pcm") {
        if (engine && "open" in engine) captions.push(engine, chunk);
      } else if (!engine || "transcribe" in engine)
        lanes.push(chunk, finishing);
    },
    takeOpen: () => captions.takeOpen() ?? utterances.takeOpen(),
    async finish(finishCapture) {
      finishing = true;
      utterances.stop();
      if (finishCapture) await finishCapture();
      await Promise.all([captions.finish(), lanes.drain()]);
    },
    stop() {
      finishing = false;
      captions.stop();
      lanes.stop();
      utterances.stop();
    },
  };
}
