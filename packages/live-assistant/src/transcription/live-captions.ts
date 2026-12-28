import type {
  LiveAudioChunkInput,
  LiveCaptionDelay,
  LiveSpeaker,
} from "@nestor/contracts";
import type { Heard, LiveServices, StreamingEngine } from "../ports";
import type { SoundSpan } from "./sound-backlog";
import { speechEngine, type SpeechStream } from "./speech-engine";
import { vocabulary } from "./vocabulary";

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
  { text, confidence = 1, revision, alternateTerm, timing }: Heard,
  engine: { label: string; now: number },
) {
  return {
    ...(confidence < CLEAR_SPEECH ? { unclear: true } : {}),
    chunk,
    text: cleanTranscript(text),
    alternateTerm,
    ...(timing ? { timing } : {}),
    ...(revision ? { revision } : {}),
    engine: engine.label,
    engineMs: Math.max(0, engine.now - Date.parse(chunk.endedAt)),
  };
}

interface CaptionEvents {
  readonly vocabulary: () => string[];
  readonly append: (result: TranscribedChunk) => void;
  /** Their phrase so far, read again during a short pause. */
  readonly settled: (result: TranscribedChunk) => void;
  /** Their words so far. */
  readonly hearing: (chunk: LiveAudioChunkInput, text: string) => void;
  /** Nothing more comes of the open phrase. */
  readonly stopped: () => void;
  readonly speaking: (active: boolean) => void;
  readonly delay: (delay: LiveCaptionDelay | null) => void;
  /** Sound arrives, but no words can be made out in it. */
  readonly unread: (speaker: LiveSpeaker, unread: boolean) => void;
  /** Their or the person's words that will never come. */
  readonly missing: (span: SoundSpan) => void;
}

export function createLiveCaptions(
  services: CaptionServices,
  { append, settled, hearing, speaking, stopped, ...events }: CaptionEvents,
) {
  const spell = vocabulary();
  function clear() {
    stopped();
    speaking(false);
    for (const speaker of ["me", "them"] as const)
      services.emit({ type: "caption", speaker, text: "" });
  }
  const written = (chunk: LiveAudioChunkInput, text: string) =>
    chunk.endOfUtterance
      ? ""
      : spell(
          services.settings().interviewTools.vocabulary,
          cleanTranscript(text) ?? "",
        );
  const connection = captionConnection(services, {
    clear,
    events,
    accept(chunk, heard, engine) {
      const { speaker, endOfUtterance: final } = chunk;
      const them = speaker === "them";
      if (heard.phase === "started") return them && speaking(true);
      const draft = written(chunk, heard.text);
      services.emit({ type: "caption", speaker, text: draft });
      if (them && !final && draft) hearing(chunk, draft);
      const pause = them && heard.phase === "settled";
      if (!final && !pause) return;
      const result = readCaption(chunk, heard, {
        label: engine.label,
        now: services.clock(),
      });
      if (!final) return settled(result);
      // Queue the final words before releasing any answer held during speech.
      append(result);
      if (them) speaking(false);
    },
  });
  return {
    endMicrophone: connection.endMicrophone,
    retry: connection.retry,
    unread: connection.unread,
    newerSpeech: connection.newerSpeech,
    push(engine: StreamingEngine, chunk: LiveAudioChunkInput) {
      if (chunk.bytes.byteLength === 3072) connection.push(engine, chunk);
    },
    finish: connection.finish,
    rest: connection.rest,
    stop: () => connection.stop(),
  };
}

interface Connection {
  readonly clear: () => void;
  readonly accept: (
    chunk: LiveAudioChunkInput,
    heard: Heard,
    engine: StreamingEngine,
  ) => void;
  readonly events: Pick<
    CaptionEvents,
    "vocabulary" | "delay" | "missing" | "unread"
  >;
}

function captionConnection(
  services: CaptionServices,
  { clear, accept, events }: Connection,
) {
  const health = captionHealth(events.unread);
  let stream: SpeechStream | undefined;
  /** The one of the present settings, also for sound that waited for it. */
  let engine: StreamingEngine;
  const connect = () =>
    speechEngine((on) => engine.launch(on), {
      ...events,
      rested: clear,
      clock: services.clock,
      read: health.observe,
      caption: ({ chunk, ...heard }) => {
        if (heard.text.trim()) health.reset(chunk.speaker);
        accept(chunk, heard, engine);
      },
    });
  return {
    endMicrophone: () => {
      health.reset("me");
      stream?.endMicrophone();
    },
    push(next: StreamingEngine, chunk: LiveAudioChunkInput) {
      engine = next;
      stream ??= connect();
      stream.write(chunk);
    },
    rest: () => stream?.rest(),
    retry: () => stream?.retry(),
    unread: () => stream?.unread(),
    newerSpeech: (at: string) => stream?.newerSpeech(at) ?? false,
    finish: () => stream?.finish(),
    /** Words still on their way are marked as missing. */
    stop() {
      health.reset("me");
      health.reset("them");
      stream?.close();
      if (stream) clear();
      stream = undefined;
    },
  };
}

// Silence is normal. Warn only after sustained input with no partial or
// final text. Never restart recognition solely on a volume estimate.
function captionHealth(
  unread: (speaker: LiveSpeaker, unread: boolean) => void,
) {
  const levels = () => ({ active: 0, silent: 0, warned: false });
  const sources = { me: levels(), them: levels() };
  function reset(speaker: LiveSpeaker) {
    if (sources[speaker].warned) unread(speaker, false);
    sources[speaker] = levels();
  }
  return {
    reset,
    observe: ({ bytes, speaker }: LiveAudioChunkInput) => {
      const source = sources[speaker];
      if (source.warned) return;
      const data = new DataView(
        bytes.buffer,
        bytes.byteOffset,
        bytes.byteLength,
      );
      let power = 0;
      for (let at = 0; at + 1 < bytes.byteLength; at += 32)
        power += data.getInt16(at, true) ** 2;
      if (power < 96 * 320 ** 2) {
        if (++source.silent > 50) source.active = 0;
        return;
      }
      source.silent = 0;
      if (++source.active < 210) return;
      source.warned = true;
      unread(speaker, true);
    },
  };
}

/** Engine markers such as `[BLANK_AUDIO]` or a lone `(music)`; never speech. */
const BRACKETED_MARKER = /\[[^\]]*\]/gu;
const LONE_PARENTHESIZED = /^\([^)]*\)$/u;

/** The chunk's words, tidied, or null when it held none. */
function cleanTranscript(text: string): string | null {
  const words = text
    .replace(BRACKETED_MARKER, " ")
    .replace(/\s+/gu, " ")
    .trim();
  if (words.length === 0 || LONE_PARENTHESIZED.test(words)) return null;
  return /[\p{L}\p{N}]/u.test(words) ? words : null;
}

/** A final caption for one stretch of speech, ready to store and group. */
export interface TranscribedChunk {
  readonly timing?: Heard["timing"];
  readonly alternateTerm?: string | undefined;
  readonly revision?: Heard["revision"];
  /** The recognizer was unsure of its own words, as with another language. */
  readonly unclear?: boolean;
  readonly chunk: LiveAudioChunkInput;
  /** null: the chunk held no speech. */
  readonly text: string | null;
  readonly engine: string;
  readonly engineMs: number;
}
