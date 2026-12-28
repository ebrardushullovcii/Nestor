import path from "node:path";
import type { Session, Stream } from "transcribe-cpp";
import {
  createSpeechActivity,
  speechDetector,
  type SpeechOptions,
} from "./speech-activity";
import { phraseReader, TAIL, type Read } from "./phrase-read";
import { sharedModel } from "./transcribe-runtime";

/** For the parts that run on the processor; 0 lets the library choose. */
const THREADS = 0;

export interface Heard {
  text: string;
  final: boolean;
  confidence?: number | undefined;
  /** started: a voice, no words yet. settled: a pause, the phrase may go on. */
  phase?: "started" | "settled";
  durationMs?: number;
  revision?: Read["revision"];
  /** Same audio decoded by the stream before the whole-phrase read. */
  streamed?: string;
}

// One model serves both voices, with a session for each: a second model would
// be another full copy of the weights on Windows. The calls take turns.
export function createParakeetDecoder(options: SpeechOptions) {
  const detector = speechDetector(options.folder);
  const model = sharedModel(path.join(options.folder, "model.gguf"));
  const idle: Session[] = [];
  const acquire = async () =>
    idle.pop() ?? (await model.load()).createSession({ nThreads: THREADS });
  return {
    create: (corrections = true) =>
      speaker(createSpeechActivity(detector.load), {
        acquire,
        release: (session) => idle.push(session),
        options,
        corrections,
      }),
    /** Reads the models from disk now, so the first words do not wait for it. */
    async warm() {
      const session = await acquire();
      const silence = new Float32Array(8000);
      const vad = (await detector.load()).createVadSession();
      await vad.streamFeed(silence.subarray(0, 512));
      await session.run(silence, { timestamps: "none" });
      idle.push(session);
    },
    dispose() {
      idle.length = 0;
      model.dispose();
      detector.dispose();
    },
  };
}

interface SpeakerDeps {
  acquire: () => Promise<Session>;
  release: (session: Session) => void;
  options: SpeechOptions;
  corrections: boolean;
}

const RATE = 16;
/** One full-context pass reads at most this much; it grows with the length. */
const LONGEST_READ = 30_000 * RATE;
/** Past this, what a pause has read is kept and the next words start afresh. */
const LONG_ENOUGH = 20_000 * RATE;
/** Without drafts this much waits for one full-context pass. */
const UNDRAFTED = 25_000 * RATE;
/** Soft first sounds before the voice was noticed again. */
const LEAD = 320 * RATE;

/** Heard frames, pre-roll included, after which the first words are read. */
const EARLY_READS = [21, 36];
// A slower first word may still be incomplete at 21 frames. In that case
// keep the original 24-frame opportunity rather than wait for frame 36.
const EMPTY_RETRY = 24;

/** The first words, before the stream has any. The last one is still being said, so it waits. */
async function readStart(session: Session, start: Float32Array) {
  const { text } = await session.run(start, { timestamps: "none" });
  return text.trim().replace(/\s*\S+$/u, "");
}

const joined = (before: string, text: string) =>
  before && text ? before + " " + text : before || text;

/** Audio of the current phrase, in memory until it has been read. */
function phraseAudio() {
  const audio = new Float32Array(LONGEST_READ + TAIL);
  let length = 0;
  let total = 0;
  return {
    add(frame: Float32Array) {
      total += frame.length;
      length += frame.length;
      if (length <= LONGEST_READ) audio.set(frame, length - frame.length);
    },
    /** Undefined when it is too long to read at once. */
    whole: (tail = TAIL) =>
      length <= LONGEST_READ ? audio.subarray(0, length + tail) : undefined,
    fits: () => length <= UNDRAFTED,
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
  { acquire, release, options, corrections }: SpeakerDeps,
) {
  const audio = phraseAudio();
  const reader = phraseReader(options, corrections);
  let behind = false;
  let session: Session | undefined;
  let stream: Stream | undefined;
  /** Text shown last, so an unchanged draft is not sent again. */
  let previous = "";
  /** Read at an earlier pause: shown before the draft of what follows. */
  let before = "";
  /** Read earlier and no longer in `audio`. */
  let kept = "";
  let settled: (Read & { streamed?: string }) | undefined;
  let sharedPause = false;
  /** Frames the stream gets once the early reads are done. */
  let opening: Float32Array[] = [];
  /** Heard too late for a draft: this phrase is only read at its pauses. */
  let undrafted = false;

  async function read(current: Session): Promise<Read & { streamed?: string }> {
    const whole = audio.whole();
    opening = [];
    undrafted = false;
    if (stream) await stream.finalize();
    const drafted = stream ? stream.text.full.trim() : "";
    stream?.reset();
    stream = undefined;
    const result = whole && (await reader.read(current, whole, behind));
    const streamed = joined(before, drafted);
    if (!result) return { text: streamed, confidence: undefined };
    const text = joined(kept, result.text);
    return corrections && drafted && text !== streamed
      ? { ...result, text, streamed }
      : { ...result, text };
  }
  async function readPause(current: Session) {
    settled = await read(current);
    before = previous = settled.text;
    const silence = options.endAfterMs(settled.text);
    activity.endAfter(silence);
    // A complete request can start work on the first whole-phrase read.
    // Incomplete and ambiguous speech still waits for the longer pause.
    sharedPause = silence <= 500;
    const early = sharedPause ? settled : undefined;
    if (audio.long()) {
      kept = settled.text;
      audio.forget();
    }
    return early;
  }
  function clear() {
    stream?.reset();
    if (session) release(session);
    session = stream = settled = undefined;
    opening = [];
    undrafted = false;
    audio.clear();
    previous = before = kept = "";
  }
  async function finish(): Promise<Heard | undefined> {
    if (!session) return;
    const result = settled ?? (await read(session));
    const durationMs = audio.durationMs();
    reader.remember(kept ? undefined : audio.whole(0), result);
    clear();
    return { ...result, final: true, durationMs };
  }
  function shown(text: string): Heard | undefined {
    // The first streamed chunk can trail the early whole-audio read.
    // Don't erase a suffix while it catches up. Pause reads always win.
    if (!text || previous.startsWith(text)) return;
    previous = text;
    return { text, final: false };
  }
  /** The stream needs a second of speech for its first words; short reads don't. */
  async function begin(current: Session, frames: readonly Float32Array[]) {
    const had = opening.length;
    opening.push(...frames);
    const reached = (at: number) => had < at && opening.length >= at;
    const due =
      EARLY_READS.some(reached) || (!previous && reached(EMPTY_RETRY));
    const whole = due && audio.whole();
    return whole ? shown(await readStart(current, whole)) : undefined;
  }
  /** Skipping drafts lets a slow computer catch up; the words are read in full anyway. */
  async function skipsDraft(current: Session, late: boolean) {
    undrafted ||= late && !stream;
    if (!undrafted || audio.fits()) return undrafted;
    // Too long for one pass, so the stream takes the phrase from its start.
    stream = await openStream(current);
    await stream.feed(audio.whole(0)!);
    before = kept;
    undrafted = false;
    return false;
  }
  async function draft(
    current: Session,
    frames: readonly Float32Array[],
    late: boolean,
  ): Promise<Heard | undefined> {
    if (await skipsDraft(current, late)) {
      for (const frame of frames) audio.add(frame);
      return undefined;
    }
    // Empty when a long phrase was just put away and the voice comes right back.
    const lead = before ? audio.tail() : undefined;
    for (const frame of frames) audio.add(frame);
    if (!stream && !before && opening.length < EARLY_READS.at(-1)!)
      return begin(current, frames);
    let changed = false;
    if (!stream) {
      stream = await openStream(current);
      for (const frame of lead ? [lead] : opening)
        if (frame.length) await stream.feed(frame);
      opening = [];
    }
    for (const frame of frames)
      changed = (await stream.feed(frame)).resultChanged || changed;
    // Text changes once per chunk, not on every 32 ms frame.
    return changed ? shown(joined(before, stream.text.full.trim())) : undefined;
  }

  return {
    async push(
      samples: Float32Array,
      late = false,
    ): Promise<Heard | undefined> {
      const speech = await activity.hear(samples);
      reader.advance(samples.length, !!speech);
      if (!speech) return;
      behind = late;
      const { frames, phase, still } = speech;
      session ??= await acquire();
      if (settled && still) {
        for (const frame of frames) audio.add(frame);
        if (phase === "ended") return finish();
        if (phase !== "settled" || sharedPause) return;
        return {
          ...settled,
          final: false,
          phase,
          durationMs: audio.durationMs(),
        };
      }
      settled = undefined;
      const result = await draft(session, frames, late);
      if (phase === "ended") return finish();
      if (phase === "paused") {
        const early = await readPause(session);
        if (!early) return;
        return {
          ...early,
          final: false,
          phase: "settled",
          durationMs: audio.durationMs(),
        };
      }
      return phase === "started" ? { text: "", final: false, phase } : result;
    },
    finish,
  };
}

const openStream = (session: Session) =>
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
