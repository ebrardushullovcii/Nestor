/** One channel of PCM. Worklet frames are reused by Chromium after each callback. */
interface SegmentOptions {
  speaker?: "me" | "them";
  sampleRate: number;
  chunkSeconds: number;
  waitForPauseMs: number;
}

export interface Segment {
  retainedMs?: number;
  samples: Int16Array;
  endOfUtterance: boolean;
}

function level(frame: Float32Array): number {
  let energy = 0;
  for (let i = 0; i < frame.length; i++) {
    const sample = frame[i]!;
    energy += sample * sample;
  }
  return Math.sqrt(energy / frame.length);
}

/** Learn steady background sound even if it starts above the quiet threshold.
 * Use the quietest frame in each window so loud syllables cannot raise it. */
function voiceDetector(sampleRate: number) {
  let minimum = Infinity;
  let elapsed = 0;
  let threshold = 0.001;
  return (frame: Float32Array) => {
    const rms = level(frame);
    minimum = Math.min(minimum, rms);
    elapsed += frame.length;
    if (elapsed >= sampleRate * 0.4) {
      threshold = Math.min(0.008, Math.max(0.001, minimum * 2.5));
      elapsed = 0;
      minimum = Infinity;
    }
    return rms > threshold;
  };
}

function timing({ sampleRate, speaker }: SegmentOptions, ms: number) {
  return {
    pause: Math.round((sampleRate * ms) / 1000),
    // Overlap transcription with the remaining silence on long pauses.
    early: speaker === "them" && ms >= 650 ? sampleRate * 0.45 : Infinity,
  };
}

/**
 * Keep a short lead-in for soft consonants. Prefer a break between words
 * when splitting long speech. An empty final segment closes a question
 * whose last words were already sent, without another transcription.
 */
export function createSpeechSegmenter(options: SegmentOptions) {
  const { sampleRate, chunkSeconds } = options;
  const limit = sampleRate * chunkSeconds;
  const splitAfter = limit * 0.7;
  const wordGap = sampleRate * 0.064;
  let next = timing(options, options.waitForPauseMs);
  let current = next;
  const lead = Math.round(sampleRate * 0.16);
  const buffer = new Int16Array(limit + 2048);
  let size = 0;
  let quiet = 0;
  let gap = 0;
  let cutAt = 0;
  let speaking = false;
  let hasVoice = false;
  const speech = voiceDetector(sampleRate);

  function emit(endOfUtterance: boolean, cut = size): Segment {
    const samples = buffer.slice(0, hasVoice ? cut : 0);
    if (cut < size) buffer.copyWithin(0, cut, size);
    size -= cut;
    gap = cutAt = 0;
    hasVoice = size > 0;
    speaking = !endOfUtterance;
    if (size)
      return {
        samples,
        endOfUtterance,
        retainedMs: (size * 1000) / sampleRate,
      };
    return { samples, endOfUtterance };
  }

  function rememberGap() {
    // Near the hard limit, even a short gap is safer than cutting a
    // voiced syllable. Keep the longest pause under the noise floor.
    const minimum = size >= limit - sampleRate * 0.5 ? wordGap / 2 : wordGap;
    if (size >= limit * 0.6 && quiet >= minimum && quiet > gap) {
      gap = quiet;
      cutAt = size - Math.floor(quiet / 2);
    }
  }

  function trimLead() {
    if (size > lead) {
      buffer.copyWithin(0, size - lead, size);
      size = lead;
    }
  }
  function append(frame: Float32Array) {
    const voiced = speech(frame);
    // Amortize the lead-in copy during silence. Trim to the exact lead before speech.
    if (!speaking && (voiced || size >= limit)) trimLead();
    if (voiced) {
      // Keep this endpoint through clip boundaries and changes mid-phrase.
      if (!speaking) current = next;
      rememberGap();
      speaking = true;
      hasVoice = true;
      quiet = 0;
    } else quiet += frame.length;
    for (let i = 0; i < frame.length; i++)
      buffer[size++] = Math.max(-32768, Math.min(32767, frame[i]! * 32768));
  }
  function push(frame: Float32Array): Segment | null {
    append(frame);
    if (!speaking) return null;
    if (!hasVoice) trimLead();
    if (quiet >= current.pause) return emit(true);
    if (hasVoice && quiet >= current.early) return emit(false);
    if (size >= splitAfter && quiet >= sampleRate * 0.12) return emit(false);
    if (size < limit) return null;
    return emit(false, boundary());
  }
  function boundary() {
    return quiet >= wordGap || quiet >= gap ? size : cutAt;
  }
  return Object.assign(push, {
    setPause(ms: number) {
      next = timing(options, ms);
    },
    flush: () => (hasVoice ? emit(true) : null),
  });
}

export { packetize } from "../../../../../shared/pcm-packets";
