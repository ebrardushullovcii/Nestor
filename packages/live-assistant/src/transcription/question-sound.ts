import type { LiveAudioChunkInput } from "@nestor/contracts";
import type { Utterance } from "../language/speech";

// Capture and the local recognizer both use mono signed 16-bit PCM at 16 kHz.
const PER_MS = 32;
export const CLIP_MS = 60_000;
const LIMIT = CLIP_MS * PER_MS;

export interface Span {
  readonly startedAt: string;
  readonly heardAt: string;
}

type Phrase = Pick<Utterance, "startedAt" | "heardAt" | "spans">;
export function spansOf(part: Phrase): readonly Span[] {
  if (part.spans) return part.spans;
  return part.startedAt
    ? [{ startedAt: part.startedAt, heardAt: part.heardAt }]
    : [];
}

/** Join the actual phrases, leaving out unrelated audio during a pause. */
export function joinedSpans(parts: readonly Phrase[]) {
  const spans: Span[] = [];
  for (const part of parts) {
    const next = spansOf(part);
    if (!next.length) return [];
    for (const span of next) {
      const prior = spans.at(-1);
      if (!prior || prior.heardAt < span.startedAt) spans.push(span);
      else if (prior.heardAt < span.heardAt)
        spans[spans.length - 1] = { ...prior, heardAt: span.heardAt };
    }
  }
  return spans;
}

/** A local WAV for one request. No temporary file or encoder process. */
export function wave(packets: readonly Uint8Array[]) {
  const size = packets.reduce((sum, part) => sum + part.length, 0);
  if (
    size < 3200 ||
    size > LIMIT ||
    !packets.some((p) => p.some((v) => v !== 0))
  )
    return;
  const bytes = new Uint8Array(size + 44);
  const view = new DataView(bytes.buffer);
  const tag = (at: number, text: string) =>
    bytes.set(new TextEncoder().encode(text), at);
  tag(0, "RIFF");
  view.setUint32(4, size + 36, true);
  tag(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 16000, true);
  view.setUint32(28, 32000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  tag(36, "data");
  view.setUint32(40, size, true);
  let at = 44;
  for (const part of packets) {
    bytes.set(part, at);
    at += part.length;
  }
  return bytes;
}

type Packet = { end: number; bytes: Uint8Array };
/** Match the very packet the recognizer read, even when recognition ran late.
 * A missing beginning or end must never substitute a different utterance. */
function samples(packets: readonly Packet[], span: Span) {
  const end = Date.parse(span.heardAt);
  let remaining = (end - Date.parse(span.startedAt)) * PER_MS;
  const last = packets.findLastIndex((p) => p.end === end);
  if (last < 0 || remaining <= 0 || remaining > LIMIT) return;
  const result: Uint8Array[] = [];
  for (let index = last; index >= 0 && remaining > 0; index--) {
    const packet = packets[index]!;
    result.push(
      packet.bytes.subarray(Math.max(0, packet.bytes.length - remaining)),
    );
    remaining -= packet.bytes.length;
  }
  if (remaining > 0) return;
  return result.reverse();
}

export function recentSound() {
  let packets: Packet[] = [];
  let size = 0;
  function clear() {
    packets = [];
    size = 0;
  }
  return {
    clear,
    add({ bytes, endedAt }: LiveAudioChunkInput) {
      const end = Date.parse(endedAt);
      const previous = packets.at(-1);
      if (previous && (end < previous.end || end - previous.end > 1000))
        clear();
      if (!bytes.length || bytes.length > LIMIT || bytes.length % 2)
        return clear();
      packets.push({ end, bytes: bytes.slice() });
      size += bytes.length;
      while (
        size > LIMIT ||
        packets[0]!.end < end - CLIP_MS ||
        packets.length > 1000
      )
        size -= packets.shift()!.bytes.length;
    },
    read(spans: readonly Span[], now: number) {
      if (!spans.length || now - Date.parse(spans[0]!.startedAt) > CLIP_MS)
        return;
      const selected: Uint8Array[] = [];
      for (const span of spans) {
        const parts = samples(packets, span);
        if (!parts) return;
        selected.push(...parts);
      }
      return wave(selected);
    },
  };
}
