import type { LiveSession, LiveTurn } from "@nestor/contracts";

/** Only an interview has an interviewer; anyone can ask in a general call. */
export const hasInterviewer = (
  session: Pick<LiveSession, "interview" | "job"> | null | undefined,
) => !!session?.job || (session?.interview ?? "general") !== "general";

/** On a card or an answer: they went on after the one before it. */
export const ADDED = "added to the last question";

/** Who asked, in words: position and colour alone would not say it. */
export function heardLabel(name: string | undefined, interviewer: boolean) {
  if (name) return name + " asked";
  return interviewer ? "Interviewer asked" : "Heard in the call";
}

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
