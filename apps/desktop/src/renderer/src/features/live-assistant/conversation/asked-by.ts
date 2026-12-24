import type {
  LiveSession,
  LiveTranscriptLine,
  LiveTurn,
} from "@nestor/contracts";

/** Only an interview has an interviewer; anyone can ask in a general call. */
export const hasInterviewer = (
  session: Pick<LiveSession, "interview" | "job"> | null | undefined,
) => !!session?.job || (session?.interview ?? "general") !== "general";

/** What the other side is called while no name is known, the same all through a call. */
export const otherSide = (interviewer: boolean) =>
  interviewer ? "Interviewer" : "Them";

/** Before their words in a review. */
export const theySaid = (name: string | undefined, interviewer: boolean) =>
  (name ?? (interviewer ? otherSide(true) : "They")) + " said";

/** A question in one line, also one that was sent without words. */
export const titleOf = ({ question, heard, files, trigger }: LiveTurn) =>
  question ||
  heard ||
  files?.[0]?.name ||
  (trigger === "screenshot" ? "Screenshot" : "Picture");

/** On a card or an answer: they went on after the one before it. */
export const ADDED = "added to the last question";

/** Who asked, or is still asking, in words: position and colour alone would not say it. */
export function heardLabel(
  from: { speakerName?: string | undefined } | undefined,
  interviewer: boolean,
  unfinished = false,
) {
  const who = from?.speakerName || (interviewer && otherSide(true));
  if (!who) return unfinished ? "Heard now" : "Heard in the call";
  return who + (unfinished ? " is saying" : " asked");
}

/** The words this turn answers, as the transcript has them. */
export const heardLine = (
  { utteranceId }: LiveTurn,
  lines: readonly LiveTranscriptLine[],
) =>
  utteranceId
    ? lines.findLast((line) => line.utteranceId === utteranceId)
    : undefined;

const TO_READ_MS = 15_000;
/** What the person asked themselves, while it is written and as long as they are likely to read it. */
export const ownIsRead = (turn: LiveTurn | undefined) =>
  !!turn &&
  askedBy(turn) === "you" &&
  (turn.status === "streaming" ||
    Date.now() - Date.parse(turn.createdAt) - (turn.totalMs ?? 0) < TO_READ_MS);

/** When they asked, like on its card, and not when the person pressed Answer. */
export const askedAt = (
  { createdAt }: LiveTurn,
  line: LiveTranscriptLine | undefined,
) => (line && line.endedAt < createdAt ? line.endedAt : createdAt);

/**
 * Whether the person typed a question or it was heard in the call. A
 * screenshot sent by itself is theirs; one sent with speech answers that
 * speech. Anything saved without a known origin stays neutral.
 */
export function askedBy(turn: LiveTurn): "you" | "heard" | "unknown" {
  switch (turn.trigger) {
    case "typed":
      return "you";
    case "screenshot":
      return turn.question ? "heard" : "you";
    case "suggestion":
    case "detected_question":
    case "answer_now":
      return "heard";
    default:
      return "unknown";
  }
}
