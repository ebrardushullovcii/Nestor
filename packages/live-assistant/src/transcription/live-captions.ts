import type { LiveAudioChunkInput } from "@nestor/contracts";
import type { StreamingEngine, SpeechStream } from "../live-routes";
import type { LiveServices } from "../live-services";
import type { TranscribedChunk } from "./transcription-lanes";
import { cleanTranscript } from "./speech-filter";

export function createLiveCaptions(
  services: LiveServices,
  append: (result: TranscribedChunk, skipQuestion: boolean) => void,
) {
  let stream: SpeechStream | undefined;
  let generation = 0;
  let open = "";
  let answered = false;
  let finishing = false;
  function clear() {
    open = "";
    answered = false;
    for (const speaker of ["me", "them"] as const)
      services.emit({ type: "caption", speaker, text: "" });
  }
  function connect(engine: StreamingEngine) {
    const current = ++generation;
    return engine.open(
      (chunk, text) => {
        if (generation !== current) return;
        const { speaker, endOfUtterance: final } = chunk;
        const draft = final ? "" : text;
        services.emit({ type: "caption", speaker, text: draft });
        if (speaker === "them") open = draft;
        if (!final) return;
        const result = {
          chunk,
          text: cleanTranscript(text),
          engine: engine.label,
          engineMs: Math.max(0, services.clock() - Date.parse(chunk.endedAt)),
        };
        append(result, finishing || (speaker === "them" && answered));
        if (speaker === "them") answered = false;
      },
      (detail) => {
        if (generation !== current) return;
        clear();
        services.emit({
          type: "lane",
          lane: { speaker: "them", state: "error", pending: 0, detail },
        });
      },
    );
  }
  return {
    push(engine: StreamingEngine, chunk: LiveAudioChunkInput) {
      if (finishing || chunk.bytes.byteLength !== 3072) return;
      stream ??= connect(engine);
      stream.write(chunk);
    },
    takeOpen() {
      if (!open) return null;
      answered = true;
      return { text: open, heardAt: new Date(services.clock()).toISOString() };
    },
    finish() {
      finishing = true;
      return stream?.finish();
    },
    stop() {
      generation++;
      stream?.close();
      if (stream) clear();
      stream = undefined;
      finishing = false;
    },
  };
}
