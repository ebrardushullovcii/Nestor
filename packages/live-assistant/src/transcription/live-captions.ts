import type { LiveAudioChunkInput } from "@nestor/contracts";
import type { Heard, StreamingEngine, SpeechStream } from "../live-routes";
import type { LiveServices } from "../live-services";
import type { TranscribedChunk } from "./transcribed-chunk";
import { captionHealth } from "./caption-health";
import { vocabulary } from "./vocabulary";
import { cleanTranscript } from "./speech-filter";

type CaptionServices = Pick<
  LiveServices,
  "emit" | "clock" | "settings" | "newId"
>;

// The recognizer only knows English and writes other languages as nonsense
// English words, with visibly lower certainty. On synthetic clips clear English
// averaged 0.94-0.99, noisy English 0.90-0.99 and other languages mostly under
// 0.9. It only decides whether a person reviews the question first.
const CLEAR_SPEECH = 0.9;

function readCaption(
  chunk: LiveAudioChunkInput,
  { text, confidence = 1 }: Heard,
  engine: { label: string; now: number; id: string | undefined },
) {
  return {
    ...(engine.id ? { utteranceId: engine.id } : {}),
    ...(confidence < CLEAR_SPEECH ? { unclear: true } : {}),
    chunk,
    text: cleanTranscript(text),
    engine: engine.label,
    engineMs: Math.max(0, engine.now - Date.parse(chunk.endedAt)),
  };
}

interface CaptionEvents {
  readonly append: (result: TranscribedChunk, skipQuestion: boolean) => void;
  /** Their phrase so far, read again during a short pause. */
  readonly settled: (result: TranscribedChunk) => void;
  readonly preview: (text: string) => void;
  readonly speaking: (active: boolean) => void;
}

export function createLiveCaptions(
  services: CaptionServices,
  { append, settled, preview, speaking }: CaptionEvents,
) {
  const spell = vocabulary();
  let open: { text: string; startedAt: string; heardAt: string } | undefined;
  let answeredId: string | undefined;
  let finishing = false;
  function clear() {
    preview("");
    speaking(false);
    open = undefined;
    answeredId = undefined;
    for (const speaker of ["me", "them"] as const)
      services.emit({ type: "caption", speaker, text: "" });
  }
  const written = (chunk: LiveAudioChunkInput, text: string) =>
    chunk.endOfUtterance
      ? ""
      : spell(services.settings().interviewTools.vocabulary, text);
  /** Their words so far, and whether they belong to Answer now already. */
  function hearThem(chunk: LiveAudioChunkInput, draft: string) {
    const { startedAt, endedAt: heardAt } = chunk;
    open = draft ? { text: draft, startedAt, heardAt } : undefined;
    if (!chunk.endOfUtterance && !answeredId) preview(draft);
  }
  function endThem(result: TranscribedChunk) {
    speaking(false);
    if (!result.text) preview("");
    append(result, finishing || !!answeredId);
    answeredId = undefined;
  }
  const connection = captionConnection(
    services,
    clear,
    (chunk, heard, engine) => {
      const { speaker, endOfUtterance: final } = chunk;
      const them = speaker === "them";
      if (heard.phase === "started") return them && speaking(true);
      const draft = written(chunk, heard.text);
      services.emit({ type: "caption", speaker, text: draft });
      if (them) hearThem(chunk, draft);
      const pause = them && heard.phase === "settled";
      if (!final && !pause) return;
      const result = readCaption(chunk, heard, {
        label: engine.label,
        now: services.clock(),
        id: them ? answeredId : undefined,
      });
      if (!final) return finishing || answeredId ? undefined : settled(result);
      if (them) endThem(result);
      else append(result, finishing);
    },
  );
  return {
    resetMicrophone: connection.resetMicrophone,
    push(engine: StreamingEngine, chunk: LiveAudioChunkInput) {
      if (!finishing && chunk.bytes.byteLength === 3072)
        connection.push(engine, chunk);
    },
    takeOpen() {
      if (!open || answeredId) return null;
      answeredId = services.newId();
      return { ...open, utteranceId: answeredId };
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
    heard: Heard,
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
      (chunk, heard) => {
        if (current !== generation) return;
        if (heard.text.trim()) recovered(chunk);
        accept(chunk, heard, engine);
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
    resetMicrophone: () => {
      health.reset("me");
      stream?.resetMicrophone?.();
      services.emit({ type: "caption", speaker: "me", text: "" });
    },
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
