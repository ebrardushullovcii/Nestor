import type { LiveAudioChunkInput } from "@nestor/contracts";
import type { LiveServices } from "../live-services";
import { cleanTranscript } from "./speech-filter";
import type { TranscribedChunk } from "./transcription-lanes";

type Recovery = NonNullable<NonNullable<LiveServices["meeting"]>["overlap"]>;
type Voices = Awaited<ReturnType<Recovery["recover"]>>;

function enabled(services: LiveServices) {
  const { questions, transcription, capture } = services.settings();
  return (
    questions.recoverOverlap &&
    questions.speakerNames &&
    capture.systemAudio &&
    transcription.streaming &&
    transcription.model === "parakeet" &&
    services.meeting?.selected()
  );
}

function restored(
  services: LiveServices,
  original: TranscribedChunk,
  voices: Voices,
) {
  if (voices?.length !== 2 || !enabled(services)) return;
  const lines = voices.map((v) => cleanTranscript(v.text));
  if (lines.some((text) => !text) || lines[0] === lines[1]) return;
  return voices.map((voice, i) => ({
    ...original,
    utteranceId: services.newId(),
    engine:
      original.engine +
      (voice.speakerName ? " · participant track" : " · separated"),
    engineMs: Math.max(
      0,
      services.clock() - Date.parse(original.chunk.endedAt),
    ),
    text: lines[i]!,
    mixed: true,
    recovered: { speakerName: voice.speakerName },
  }));
}

// Draft captions never wait for the second pass. At most one final can be
// outstanding. Another final or Answer Now immediately commits the original
// mixed line rather than allowing a late result to reorder the conversation.
export function overlapOutput(
  services: LiveServices,
  publish: (result: TranscribedChunk, answered: boolean) => void,
) {
  let pending:
    | { flush: (silent: boolean) => void; done: Promise<void> }
    | undefined;
  function append(original: TranscribedChunk, answered: boolean) {
    pending?.flush(false);
    const { chunk } = original;
    const meeting = services.meeting;
    if (
      answered ||
      chunk.speaker !== "them" ||
      !enabled(services) ||
      !meeting?.overlap
    )
      return publish(original, answered);
    const names = meeting.overlapping?.(chunk.startedAt, chunk.endedAt);
    if (!names) return publish(original, answered);
    const controller = new AbortController();
    const fallback = { ...original, mixed: true };
    function flush(silent: boolean) {
      pending = undefined;
      controller.abort();
      publish(fallback, silent);
    }
    const done = meeting.overlap
      .recover(chunk, controller.signal, names)
      .catch(() => undefined)
      .then((voices) => {
        if (controller.signal.aborted) return;
        pending = undefined;
        const result = restored(services, original, voices);
        if (result) for (const line of result) publish(line, false);
        else publish(fallback, false);
      });
    pending = { flush, done };
  }
  return {
    append,
    buffer(chunk: LiveAudioChunkInput) {
      if (
        chunk.speaker === "them" &&
        chunk.bytes.byteLength === 3072 &&
        enabled(services)
      )
        services.meeting?.overlap?.write(chunk);
    },
    flush: () => pending?.flush(false),
    finish: () => pending?.done,
    stop() {
      pending?.flush(true);
      services.meeting?.overlap?.clear();
    },
  };
}
