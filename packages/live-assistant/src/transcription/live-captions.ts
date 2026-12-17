import type { LiveAudioChunkInput } from "@nestor/contracts";
import type { StreamingEngine, SpeechStream } from "../live-routes";
import type { LiveServices } from "../live-services";
import type { TranscribedChunk } from "./transcription-lanes";
import { captionHealth } from "./caption-health";
import { vocabulary } from "./vocabulary";
import { cleanTranscript } from "./speech-filter";

type CaptionServices = Pick<
  LiveServices,
  "emit" | "clock" | "settings" | "newId"
>;

function finalCaption(
  chunk: LiveAudioChunkInput,
  text: string,
  engine: { label: string; now: number; id: string | undefined },
) {
  return {
    ...(engine.id ? { utteranceId: engine.id } : {}),
    chunk,
    text: cleanTranscript(text),
    engine: engine.label,
    engineMs: Math.max(0, engine.now - Date.parse(chunk.endedAt)),
  };
}

export function createLiveCaptions(
  services: CaptionServices,
  append: (result: TranscribedChunk, skipQuestion: boolean) => void,
  preview: (text: string) => void = () => undefined,
) {
  const spell = vocabulary();
  let open = "";
  let startedAt = "";
  let heardAt = "";
  let answeredId: string | undefined;
  let finishing = false;
  function clear() {
    preview("");
    open = "";
    answeredId = undefined;
    for (const speaker of ["me", "them"] as const)
      services.emit({ type: "caption", speaker, text: "" });
  }
  const connection = captionConnection(
    services,
    clear,
    (chunk, text, engine) => {
      const { speaker, endOfUtterance: final } = chunk;
      const draft = final
        ? ""
        : spell(services.settings().interviewTools.vocabulary, text);
      services.emit({ type: "caption", speaker, text: draft });
      if (speaker === "them") {
        startedAt = chunk.startedAt;
        heardAt = chunk.endedAt;
        open = draft;
        if (!final && !answeredId) preview(draft);
      }
      if (!final) return;
      const id = speaker === "them" ? answeredId : undefined;
      const result = finalCaption(chunk, text, {
        label: engine.label,
        now: services.clock(),
        id,
      });
      if (speaker === "them" && !result.text) preview("");
      append(result, finishing || !!id);
      if (speaker === "them") answeredId = undefined;
    },
  );
  return {
    resetMicrophone: () => connection.resetMicrophone(),
    setPause: connection.setPause,
    push(engine: StreamingEngine, chunk: LiveAudioChunkInput) {
      if (!finishing && chunk.bytes.byteLength === 3072)
        connection.push(engine, chunk);
    },
    takeOpen() {
      if (!open || answeredId) return null;
      answeredId = services.newId();
      return {
        utteranceId: answeredId,
        text: open,
        startedAt,
        heardAt,
      };
    },
    finish() {
      finishing = true;
      return connection.finish();
    },
    stop() {
      connection.stop();
      finishing = false;
    },
  };
}

function captionConnection(
  services: CaptionServices,
  clear: () => void,
  accept: (
    chunk: LiveAudioChunkInput,
    text: string,
    engine: StreamingEngine,
  ) => void,
) {
  const health = captionHealth(services);
  let retryAt = 0,
    failures = 0,
    generation = 0;
  let stream: SpeechStream | undefined;
  function recovered(chunk: LiveAudioChunkInput) {
    health.reset(chunk.speaker);
    if (failures)
      services.emit({
        type: "lane",
        lane: { speaker: "them", state: "idle", pending: 0, detail: null },
      });
    failures = 0;
  }
  function connect(engine: StreamingEngine) {
    const current = ++generation;
    return engine.open(
      (chunk, text) => {
        if (current !== generation) return;
        if (text.trim()) recovered(chunk);
        accept(chunk, text, engine);
      },
      (detail) => {
        if (current !== generation) return;
        generation++;
        const failed = stream;
        stream = undefined;
        failed?.close();
        retryAt =
          ++failures > 2 ? Infinity : services.clock() + 1000 * failures;
        clear();
        services.emit({
          type: "lane",
          lane: { speaker: "them", state: "error", pending: 0, detail },
        });
      },
    );
  }
  return {
    resetMicrophone() {
      health.reset("me");
      stream?.resetMicrophone?.();
      services.emit({ type: "caption", speaker: "me", text: "" });
    },
    setPause: (ms: number) => stream?.setPause?.(ms),
    push(engine: StreamingEngine, chunk: LiveAudioChunkInput) {
      if (services.clock() < retryAt) return;
      health.observe(chunk);
      if (!stream) {
        const next = connect(engine);
        if (services.clock() < retryAt) return next.close();
        stream = next;
      }
      stream.write(chunk);
    },
    finish: () => stream?.finish(),
    stop() {
      generation++;
      health.reset("me");
      health.reset("them");
      failures = retryAt = 0;
      stream?.close();
      if (stream) clear();
      stream = undefined;
    },
  };
}
