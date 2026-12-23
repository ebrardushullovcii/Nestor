import type {
  LiveSession,
  LiveTranscriptLine,
  LiveTurn,
} from "@nestor/contracts";

/** Only an interview has an interviewer; anyone can ask in a general call. */
export const hasInterviewer = (
  session: Pick<LiveSession, "interview" | "job"> | null | undefined,
) => !!session?.job || (session?.interview ?? "general") !== "general";

/** On a card or an answer: they went on after the one before it. */
export const ADDED = "added to the last question";

/** Who asked, in words: position and colour alone would not say it. */
export function heardLabel(
  from: { speakerName?: string | undefined } | undefined,
  interviewer: boolean,
) {
  if (from?.speakerName) return from.speakerName + " asked";
  return interviewer ? "Interviewer asked" : "Heard in the call";
}

/** The words this turn answers, as the transcript has them. */
export const heardLine = (
  { utteranceId }: LiveTurn,
  lines: readonly LiveTranscriptLine[],
) =>
  utteranceId
    ? lines.findLast((line) => line.utteranceId === utteranceId)
    : undefined;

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
