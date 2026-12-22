import path from "node:path";
import type { Session, Stream, TranscribeModel } from "transcribe-cpp";
import {
  createSpeechActivity,
  speechDetector,
  type SpeechOptions,
} from "./speech-activity";
import { transcribeRuntime } from "./transcribe-runtime";

async function load(folder: string) {
  const runtime = await transcribeRuntime();
  const model = await runtime.TranscribeModel.load(
    path.join(folder, "model.gguf"),
  );
  try {
    return { model, session: model.createSession() };
  } catch (error) {
    model.dispose();
    throw error;
  }
}

/** Reuse one native model for the two short, already isolated clips. */
export async function transcribePair(
  folder: string,
  voices: readonly Float32Array[],
) {
  const { model, session } = await load(folder);
  try {
    const lines: string[] = [];
    for (const voice of voices) {
      const result = await session.run(voice, { timestamps: "none" });
      if (result.aborted || result.truncated || !result.text.trim()) return [];
      lines.push(result.text.trim());
    }
    return lines;
  } finally {
    session.dispose();
    model.dispose();
  }
}

export interface Heard {
  text: string;
  final: boolean;
  confidence?: number | undefined;
  /** started: a voice, no words yet. settled: a pause, the phrase may go on. */
  phase?: "started" | "settled";
  durationMs?: number;
}

type Handle = { model: TranscribeModel; session: Session };

// A transcribe.cpp model permits just one active stream across all sessions.
// Reuse it across turns. Only overlapping speech needs a second mmap of the GGUF.
export function createParakeetDecoder(options: SpeechOptions) {
  const detector = speechDetector(options.folder);
  const handles = new Set<Handle>();
  const idle: Handle[] = [];
  async function acquire() {
    const handle = idle.pop() ?? (await load(options.folder));
    handles.add(handle);
    return handle;
  }
  return {
    create: () =>
      speaker(createSpeechActivity(detector.load), {
        acquire,
        release: (handle) => idle.push(handle),
        endAfterMs: options.endAfterMs,
      }),
    /** Reads the models from disk now, so the first words do not wait for it. */
    async warm() {
      const handle = await acquire();
      const silence = new Float32Array(8000);
      const vad = (await detector.load()).createVadSession();
      await vad.streamFeed(silence.subarray(0, 512));
      await handle.session.run(silence, { timestamps: "none" });
      idle.push(handle);
    },
    dispose() {
      for (const { model, session } of handles) {
        session.dispose();
        model.dispose();
      }
      handles.clear();
      idle.length = 0;
      detector.dispose();
    },
  };
}

/** The decoder's own average certainty about the words it chose, 0 to 1. */
function certainty(tokens: readonly { p: number }[]) {
  if (!tokens.length) return;
  return tokens.reduce((sum, { p }) => sum + p, 0) / tokens.length;
}

type Read = { text: string; confidence: number | undefined };

/** The whole phrase read once with full context, more accurate than the stream. */
async function readWhole(
  session: Session,
  audio: Float32Array,
): Promise<Read | undefined> {
  const result = await session.run(audio, {
    // Same text as "none". Only token timestamps expose certainty.
    timestamps: "token",
  });
  const text = result.text.trim();
  if (result.truncated || result.aborted || !text) return;
  return { text, confidence: certainty(result.tokens) };
}

interface SpeakerDeps {
  acquire: () => Promise<Handle>;
  release: (handle: Handle) => void;
  endAfterMs: SpeechOptions["endAfterMs"];
}

const RATE = 16;
/** One full-context pass reads at most this much; it grows with the length. */
const LONGEST_READ = 30_000 * RATE;
/** Past this, what a pause has read is kept and the next words start afresh. */
const LONG_ENOUGH = 20_000 * RATE;
/** Soft first sounds before the voice was noticed again. */
const LEAD = 320 * RATE;

/** Heard frames, pre-roll included, after which the first words are read. */
const EARLY_READS = [24, 36];
/** Without it, some lengths come back empty. */
const TAIL = 320 * RATE;

/** The first words, before the stream has any. The last one is still being said, so it waits. */
async function readStart(session: Session, start: Float32Array) {
  const audio = new Float32Array(start.length + TAIL);
  audio.set(start);
  const { text } = await session.run(audio, { timestamps: "none" });
  return text.trim().replace(/\s*\S+$/u, "");
}

const joined = (before: string, text: string) =>
  before && text ? before + " " + text : before || text;

/** Audio of the current phrase, in memory until it has been read. */
function phraseAudio() {
  const audio = new Float32Array(LONGEST_READ);
  let length = 0;
  let total = 0;
  return {
    add(frame: Float32Array) {
      total += frame.length;
      length += frame.length;
      if (length <= audio.length) audio.set(frame, length - frame.length);
    },
    /** Undefined when it is too long to read at once. */
    whole: () =>
      length <= audio.length ? audio.subarray(0, length) : undefined,
    tail: () => audio.slice(Math.max(0, length - LEAD), length),
    long: () => length > LONG_ENOUGH,
    durationMs: () => total / RATE,
    forget() {
      audio.fill(0, 0, length);
      length = 0;
    },
    clear() {
      this.forget();
      total = 0;
    },
  };
}

// A draft comes from the stream while they speak. At every pause the phrase is
// read again as a whole, which is more accurate, and the stream starts over if
// they go on: the runtime allows one of the two at a time.
function speaker(
  activity: ReturnType<typeof createSpeechActivity>,
  { acquire, release, endAfterMs }: SpeakerDeps,
) {
  const audio = phraseAudio();
  let handle: Handle | undefined;
  let stream: Stream | undefined;
  /** Text shown last, so an unchanged draft is not sent again. */
  let previous = "";
  /** Read at an earlier pause: shown before the draft of what follows. */
  let before = "";
  /** Read earlier and no longer in `audio`. */
  let kept = "";
  let settled: Read | undefined;
  /** Frames the stream gets once the early reads are done. */
  let opening: Float32Array[] = [];

  async function read({ session }: Handle): Promise<Read> {
    const whole = audio.whole();
    opening = [];
    if (stream) await stream.finalize();
    const drafted = stream ? stream.text.full.trim() : "";
    stream?.reset();
    stream = undefined;
    const result = whole && (await readWhole(session, whole));
    return result
      ? { ...result, text: joined(kept, result.text) }
      : { text: joined(before, drafted), confidence: undefined };
  }
  async function settle(current: Handle) {
    settled = await read(current);
    before = previous = settled.text;
    activity.endAfter(endAfterMs(settled.text));
    const durationMs = audio.durationMs();
    if (audio.long()) {
      kept = settled.text;
      audio.forget();
    }
    return { ...settled, final: false, phase: "settled" as const, durationMs };
  }
  function clear() {
    stream?.reset();
    if (handle) release(handle);
    handle = stream = settled = undefined;
    opening = [];
    audio.clear();
    previous = before = kept = "";
  }
  async function finish(): Promise<Heard | undefined> {
    if (!handle) return;
    const result = settled ?? (await read(handle));
    const durationMs = audio.durationMs();
    clear();
    return { ...result, final: true, durationMs };
  }
  function shown(text: string): Heard | undefined {
    if (!text || text === previous) return;
    previous = text;
    return { text, final: false };
  }
  /** The stream needs a second of speech for its first words; short reads don't. */
  async function begin(current: Handle, frames: readonly Float32Array[]) {
    const had = opening.length;
    opening.push(...frames);
    const due = EARLY_READS.some((at) => had < at && opening.length >= at);
    const whole = due && audio.whole();
    return whole ? shown(await readStart(current.session, whole)) : undefined;
  }
  async function draft(
    current: Handle,
    frames: readonly Float32Array[],
  ): Promise<Heard | undefined> {
    const lead = before ? audio.tail() : undefined;
    for (const frame of frames) audio.add(frame);
    if (!stream && !before && opening.length < EARLY_READS.at(-1)!)
      return begin(current, frames);
    let changed = false;
    if (!stream) {
      stream = await openStream(current);
      for (const frame of lead ? [lead] : opening) await stream.feed(frame);
      opening = [];
    }
    for (const frame of frames)
      changed = (await stream.feed(frame)).resultChanged || changed;
    // Text changes once per chunk, not on every 32 ms frame.
    return changed ? shown(joined(before, stream.text.full.trim())) : undefined;
  }

  return {
    async push(samples: Float32Array): Promise<Heard | undefined> {
      const speech = await activity.hear(samples);
      if (!speech) return;
      const { frames, phase, still } = speech;
      handle ??= await acquire();
      if (settled && still) {
        for (const frame of frames) audio.add(frame);
        return phase === "ended" ? finish() : undefined;
      }
      settled = undefined;
      const result = await draft(handle, frames);
      if (phase === "ended") return finish();
      if (phase === "settled") return settle(handle);
      return phase === "started" ? { text: "", final: false, phase } : result;
    },
    discard: clear,
    finish,
  };
}

const openStream = ({ session }: Handle) =>
  session.stream({
    commitPolicy: "stable_prefix",
    timestamps: "none",
    family: {
      kind: "parakeet_buffered",
      leftMs: 5600,
      chunkMs: 560,
      rightMs: 160,
    },
  });
