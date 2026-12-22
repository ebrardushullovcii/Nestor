import type { LiveAudioChunkInput, LiveSpeaker } from "@nestor/contracts";

type Packet = LiveAudioChunkInput;
type Waiting = Packet | "reset-microphone";
export type SoundSpan = Pick<Packet, "startedAt" | "endedAt">;

/** Sound before a voice is noticed, which its first word may need. */
const PRE_ROLL = 12;
/** About 20 MB for each side of the call. Past this the oldest part goes. */
const KEEP_MS = 600_000;
const DROP_MS = 30_000;

const loud = ({ bytes }: Packet) => {
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let power = 0;
  for (let at = 0; at + 1 < bytes.byteLength; at += 32)
    power += data.getInt16(at, true) ** 2;
  return power >= (bytes.byteLength / 32) * 320 ** 2;
};

/** What was lost, or nothing when it was only silence. */
function spoken(packets: readonly Packet[]): SoundSpan | null {
  const voiced = packets.filter(loud);
  const [first] = voiced;
  return first && voiced.length > 3
    ? { startedAt: first.startedAt, endedAt: voiced.at(-1)!.endedAt }
    : null;
}

const isPacket = (item: Waiting): item is Packet => typeof item !== "string";

/** Quiet sound is kept only as the start of what may come. */
function trimmed(packets: Packet[], speaker: LiveSpeaker) {
  const own = packets.filter((packet) => packet.speaker === speaker);
  let extra = own.length - PRE_ROLL;
  return packets.filter((packet) => packet.speaker !== speaker || extra-- <= 0);
}

/** The oldest part of the sound, once more is waiting than is kept. */
function overflow(waiting: readonly Waiting[], newest: Packet) {
  const start = Date.parse(waiting.find(isPacket)!.startedAt);
  if (Date.parse(newest.endedAt) - start <= KEEP_MS) return null;
  return waiting
    .filter(isPacket)
    .filter(({ endedAt }) => Date.parse(endedAt) <= start + DROP_MS);
}

/**
 * The call's sound until its words are final. A phrase stays here until then,
 * so another engine can read it from its start when the first one stops.
 */
export function soundBacklog() {
  /** Read, but its phrase is still open. */
  let unfinished: Packet[] = [];
  let current: Packet | undefined;
  let currentFinal = false;
  let waiting: Waiting[] = [];
  const open = new Set<LiveSpeaker>();

  const without = (speaker: LiveSpeaker) =>
    unfinished.filter((packet) => packet.speaker !== speaker);
  return {
    /** Returns what no longer fits. */
    add(packet: Packet): SoundSpan | null {
      waiting.push(packet);
      const dropped = overflow(waiting, packet);
      if (!dropped) return null;
      const gone = new Set<Waiting>(dropped);
      waiting = waiting.filter((item) => !gone.has(item));
      return spoken(dropped);
    },
    /** The microphone starts again after what is already waiting. */
    resetMicrophone: () => void waiting.push("reset-microphone"),
    next(): Waiting | undefined {
      const item = waiting.shift();
      if (item === "reset-microphone") {
        unfinished = without("me");
        open.delete("me");
      } else {
        current = item;
        currentFinal = false;
      }
      return item;
    },
    heard({ speaker }: Packet, final: boolean) {
      if (!final) return void open.add(speaker);
      open.delete(speaker);
      unfinished = without(speaker);
      if (current?.speaker === speaker) currentFinal = true;
    },
    /** The engine is done with the packet it had. */
    read() {
      const packet = current;
      current = undefined;
      if (!packet || currentFinal) return packet;
      unfinished.push(packet);
      if (!open.has(packet.speaker))
        unfinished = trimmed(unfinished, packet.speaker);
      return packet;
    },
    /** Another engine starts at the beginning of every open phrase. */
    rewind() {
      const packet = current && !currentFinal ? [current] : [];
      waiting = [...unfinished, ...packet, ...waiting];
      unfinished = [];
      current = undefined;
      open.clear();
    },
    current: () => current,
    /** The phrase no engine gets through. */
    skipPhrase() {
      const packet = current;
      if (!packet) return null;
      const phrase = unfinished.filter((p) => p.speaker === packet.speaker);
      unfinished = without(packet.speaker);
      open.delete(packet.speaker);
      current = undefined;
      return spoken([...phrase, packet]);
    },
    /** Everything not final yet. */
    left: () =>
      spoken([
        ...unfinished,
        ...(current ? [current] : []),
        ...waiting.filter(isPacket),
      ]),
    /** How long ago the sound was made that is read next. */
    behindMs(now: number) {
      const oldest = current ?? waiting.find(isPacket);
      return oldest ? Math.max(0, now - Date.parse(oldest.endedAt)) : 0;
    },
    empty: () => !current && waiting.length === 0,
    clear() {
      unfinished = [];
      waiting = [];
      current = undefined;
      open.clear();
    },
  };
}
