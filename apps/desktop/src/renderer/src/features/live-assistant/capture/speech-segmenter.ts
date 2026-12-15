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
  for (const sample of frame) energy += sample * sample;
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

/**
 * Keep a short lead-in for soft consonants. Prefer a break between words
 * when splitting long speech. An empty final segment closes a question
 * whose last words were already sent, without another transcription.
 */
export function createSpeechSegmenter(options: SegmentOptions) {
  const { sampleRate, chunkSeconds, waitForPauseMs } = options;
  const limit = sampleRate * chunkSeconds;
  const splitAfter = limit * 0.7;
  const wordGap = sampleRate * 0.064;
  const pause = Math.round((sampleRate * waitForPauseMs) / 1000);
  // Overlap local recognition with the remaining quiet time. The zero-byte
  // end marker still waits for the full configured pause, including restarts.
  const early =
    options.speaker === "them" && waitForPauseMs >= 650
      ? sampleRate * 0.45
      : Infinity;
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
    // Remember a real pause under the adaptive noise floor. A soft syllable
    // alone is not a safe place to cut. Keep the next word for the next clip.
    if (size >= limit * 0.6 && quiet >= wordGap && quiet > gap) {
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
  function push(frame: Float32Array): Segment | null {
    const voiced = speech(frame);
    if (voiced) {
      rememberGap();
      speaking = true;
      hasVoice = true;
      quiet = 0;
    } else quiet += frame.length;
    for (const sample of frame)
      buffer[size++] = Math.max(-32768, Math.min(32767, sample * 32768));

    if (!hasVoice) trimLead();
    if (!speaking) return null;
    if (quiet >= pause) return emit(true);
    if (hasVoice && quiet >= early) return emit(false);
    if (size >= splitAfter && quiet >= sampleRate * 0.12) return emit(false);
    if (size < limit) return null;
    return emit(false, boundary());
  }
  function boundary() {
    return quiet >= wordGap ? size : cutAt || size;
  }
  return Object.assign(push, { flush: () => (hasVoice ? emit(true) : null) });
}

// Three 32 ms VAD frames per IPC transfer. Chromium supplies 128 samples per render quantum.
export function packetize() {
  let samples = new Int16Array(1536);
  let size = 0;
  function flush() {
    if (!size) return null;
    const packet = { samples, endOfUtterance: false };
    samples = new Int16Array(1536);
    size = 0;
    return packet;
  }
  function push(frame: Float32Array) {
    let packet = null;
    for (const sample of frame) {
      samples[size++] = Math.max(-32768, Math.min(32767, sample * 32768));
      if (size === samples.length) packet = flush();
    }
    return packet;
  }
  return Object.assign(push, { flush });
}
