import type { LiveSuggestion, LiveTurn } from "@nestor/contracts";
import type { AnswerAsk } from "./answer-pipeline";
import type { Press } from "./coming-answers";
import type { CurrentQuestion } from "./current-question";
import type { Asked, SendDeps } from "./pressed-question";

export const OVERTAKEN = "Another question went out first.";

interface Send {
  readonly card?: LiveSuggestion | undefined;
  /** Takes a picture when the question points at one. */
  readonly look?: CurrentQuestion | undefined;
  readonly take: () => Asked;
  readonly press: Press;
}

/** One question on its way out, with its box until the answer has its place. */
export async function sendOut(
  { answers, image, coming }: SendDeps,
  question: AnswerAsk,
  { card, look, take, press }: Send,
): Promise<LiveTurn> {
  const problem = answers.textProblem();
  if (problem && card?.picture?.state !== "ready") throw new Error(problem);
  const ask = { ...question, id: press.id };
  const request = image.reserve(card?.id);
  const { accepted, failed } = take();
  const hide = coming.add(ask, { card: card?.id });
  let out = false;
  try {
    const whole = await (card?.picture
      ? image.forCard(ask, card.id)
      : look
        ? image.forNow(ask, look, request.signal)
        : ask);
    if (!request.current()) throw new Error(OVERTAKEN);
    return answers.ask(whole, {
      at: press.at,
      accepted() {
        out = true;
        hide();
        press.shown();
        accepted();
      },
    });
  } finally {
    hide();
    request.release();
    if (!out) failed();
  }
}
