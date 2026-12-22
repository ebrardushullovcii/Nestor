import type { LiveAudioChunkInput } from "@nestor/contracts";
import type { LiveCaptionDelay, LiveSpeaker } from "@nestor/contracts";
import type { Heard, StreamingEngine } from "../live-routes";
import { speechEngine, type SpeechStream } from "./speech-engine";
import type { SoundSpan } from "./sound-backlog";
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
  readonly delay: (delay: LiveCaptionDelay | null) => void;
  /** Sound arrives, but no words can be made out in it. */
  readonly unread: (speaker: LiveSpeaker, unread: boolean) => void;
  /** Their or the person's words that will never come. */
  readonly missing: (span: SoundSpan) => void;
}

export function createLiveCaptions(
  services: CaptionServices,
  { append, settled, preview, speaking, ...events }: CaptionEvents,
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
  const connection = captionConnection(services, {
    clear,
    events,
    accept(chunk, heard, engine) {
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
  });
  return {
    resetMicrophone: connection.resetMicrophone,
    retry: connection.retry,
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
    stop(told: boolean) {
      connection.stop(told);
      finishing = false;
    },
  };
}

interface Connection {
  readonly clear: () => void;
  readonly accept: (
    chunk: LiveAudioChunkInput,
    heard: Heard,
    engine: StreamingEngine,
  ) => void;
  readonly events: Pick<CaptionEvents, "delay" | "missing" | "unread">;
}

function captionConnection(
  services: CaptionServices,
  { clear, accept, events }: Connection,
) {
  const health = captionHealth(events.unread);
  let stream: SpeechStream | undefined;
  const noDraft = () =>
    services.emit({ type: "caption", speaker: "me", text: "" });
  const connect = (engine: StreamingEngine) =>
    speechEngine(engine.launch, {
      ...events,
      clock: services.clock,
      read: health.observe,
      microphoneReset: noDraft,
      caption: ({ chunk, ...heard }) => {
        if (heard.text.trim()) health.reset(chunk.speaker);
        accept(chunk, heard, engine);
      },
    });
  return {
    resetMicrophone: () => {
      health.reset("me");
      stream?.resetMicrophone();
      noDraft();
    },
    push(engine: StreamingEngine, chunk: LiveAudioChunkInput) {
      stream ??= connect(engine);
      stream.write(chunk);
    },
    retry: () => stream?.retry(),
    finish: () => stream?.finish(),
    /** `told`: words still on their way are marked as missing. */
    stop(told: boolean) {
      health.reset("me");
      health.reset("them");
      stream?.close(told);
      if (stream) clear();
      stream = undefined;
    },
  };
}
