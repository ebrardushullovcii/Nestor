import type { LiveAudioChunkInput, LiveSpeaker } from "@nestor/contracts";

type Packet = LiveAudioChunkInput;
/**
 * Where phrases end, whatever comes after. "rest": the call was paused, or its
 * sound changed. "end-microphone": only the person's own, for another microphone.
 */
type Mark = "rest" | "end-microphone";
export type Waiting = Packet | Mark;
export type SoundSpan = Pick<Packet, "startedAt" | "endedAt">;

/** Sound before a voice is noticed, which its first word may need. */
const PRE_ROLL = 12;
/** About 20 MB for each side of the call. Past this the oldest part goes. */
const KEEP_MS = 600_000;
const DROP_MS = 30_000;
/** Less is only the packet being read. */
const BEHIND_MS = 400;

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

export const isPacket = (item: Waiting | undefined): item is Packet =>
  typeof item === "object";

/** How long ago the sound was made that is read next. */
const behind = ([oldest]: readonly Packet[], now: number) =>
  oldest ? Math.max(0, now - Date.parse(oldest.endedAt)) : 0;

/** Quiet sound is kept only as the start of what may come. */
function trimmed(packets: readonly Packet[], speaker: LiveSpeaker) {
  const own = packets.filter((packet) => packet.speaker === speaker);
  let extra = own.length - PRE_ROLL;
  return packets.filter((packet) => packet.speaker !== speaker || extra-- <= 0);
}

/** Sound that was read, but whose words can still change. */
function openPhrases() {
  let packets: readonly Packet[] = [];
  const speaking = new Set<LiveSpeaker>();
  return {
    all: () => packets,
    open: (speaker: LiveSpeaker) => speaking.has(speaker),
    begun: (speaker: LiveSpeaker) => void speaking.add(speaker),
    add(packet: Packet) {
      packets = [...packets, packet];
      if (!speaking.has(packet.speaker))
        packets = trimmed(packets, packet.speaker);
    },
    /** Returns what there was of it. */
    over(speaker: LiveSpeaker) {
      const phrase = packets.filter((packet) => packet.speaker === speaker);
      packets = packets.filter((packet) => packet.speaker !== speaker);
      speaking.delete(speaker);
      return phrase;
    },
    clear() {
      packets = [];
      speaking.clear();
    },
  };
}

/** How far their sound has words. */
function theirWords(
  phrases: ReturnType<typeof openPhrases>,
  unread: () => readonly Packet[],
) {
  let until = "";
  const theirs = ({ speaker }: Packet) => speaker === "them";
  return {
    heard({ endedAt }: Packet) {
      until = endedAt;
    },
    /** The end of their voice without words, once the words are behind. */
    missing(this: void, now: number) {
      if (behind(unread(), now) < BEHIND_MS) return undefined;
      const left = [...phrases.all(), ...unread()]
        .filter(theirs)
        .filter(({ endedAt }) => endedAt > until);
      return spoken(left)?.endedAt;
    },
    /** The words up to there are out, or nothing came of it. */
    reach: (at: string) =>
      until >= at ||
      (!phrases.open("them") &&
        !unread().some((packet) => theirs(packet) && packet.endedAt <= at)),
  };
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
  const phrases = openPhrases();
  /** What the engine has now. */
  let current: Waiting | undefined;
  let currentFinal = false;
  let waiting: Waiting[] = [];
  const unread = () => [current, ...waiting].filter(isPacket);
  const words = theirWords(phrases, unread);
  function clear() {
    phrases.clear();
    waiting = [];
    current = undefined;
  }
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
    /** The phrases it is about end after what is already waiting. */
    mark(mark: Mark) {
      if ((waiting.at(-1) ?? current) !== mark) waiting.push(mark);
    },
    /** Every word before the rest is final. True when more sound waits. */
    rested() {
      phrases.clear();
      current = undefined;
      return waiting.some(isPacket);
    },
    next(): Waiting | undefined {
      current = waiting.shift();
      currentFinal = false;
      return current;
    },
    heard(packet: Packet, text: string) {
      const { speaker, endOfUtterance: final } = packet;
      if (text && speaker === "them") words.heard(packet);
      if (!final) return phrases.begun(speaker);
      phrases.over(speaker);
      if (isPacket(current) && current.speaker === speaker) currentFinal = true;
    },
    /** The engine is done with what it had. */
    read() {
      const item = current;
      current = undefined;
      if (item === "end-microphone") phrases.over("me");
      if (isPacket(item) && !currentFinal) phrases.add(item);
      return item;
    },
    /** Another engine starts at the beginning of every open phrase. */
    rewind() {
      const item = current && !currentFinal ? [current] : [];
      const again = [...phrases.all(), ...item, ...waiting];
      clear();
      waiting = again;
    },
    /** What can be skipped. A rest can't: it closes the engine. */
    current: () => (current === "rest" ? undefined : current),
    /** The phrase no engine gets through. */
    skipPhrase() {
      const item = current;
      current = undefined;
      if (isPacket(item)) return spoken([...phrases.over(item.speaker), item]);
      return item ? spoken(phrases.over("me")) : null;
    },
    /** Everything not final yet. */
    left: () => spoken([...phrases.all(), ...unread()]),
    words,
    behindMs: (now: number) => behind(unread(), now),
    clear,
  };
}
