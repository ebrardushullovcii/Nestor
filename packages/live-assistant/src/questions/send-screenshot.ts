import type { LiveImageInput, LiveTurn } from "@nestor/contracts";
import type { AnswerPipeline } from "../answers/answer-pipeline";
import type { ComingAnswers, Press } from "../answers/coming-answers";
import {
  CaptureProblem,
  reportCapture,
  sightProblem,
} from "../pictures/capture-problem";
import type { LiveServices } from "../ports";
import type { AnswerAsk } from "../prompt/answer-request";
import type { SessionController } from "../session/session-controller";
import { atLatest, untilStopped } from "../timing";

/** Here the picture is the question, so it may take longer than with one. */
const PICTURE_MS = 4000;

const tooLong = (): never => {
  throw new CaptureProblem("The picture took too long. Try again.");
};

type Take = () => Promise<LiveImageInput>;
export type ScreenshotFrom = "screen" | "meeting" | "whole-tab";

export function screenshotSender(
  services: LiveServices,
  session: SessionController,
  {
    answers,
    capture,
    caughtUp,
    coming,
    reserve,
  }: {
    answers: AnswerPipeline;
    capture: (from: ScreenshotFrom) => Promise<LiveImageInput>;
    /** Until all they have said by now is read. Undefined when it is. */
    caughtUp: () => Promise<void> | undefined;
    coming: ComingAnswers;
    /** Holds what they are asking now, which goes along unless a text is given. */
    reserve: (
      given: string,
      press: Press,
    ) => {
      readonly asks: Pick<AnswerAsk, "question" | "heard" | "utteranceId">;
      readonly card: string | undefined;
      /** It went out, so its card is over. */
      settle(): void;
      current(): boolean;
      release(): void;
    };
  },
): (question: string, from?: ScreenshotFrom) => Promise<LiveTurn | null> {
  const take = (from: ScreenshotFrom) =>
    atLatest(capture(from), PICTURE_MS, tooLong);
  /** The picture is of the moment they pressed, also when words are still read. */
  async function whileReading(signal: AbortSignal, take: Take) {
    const unread = caughtUp();
    if (!unread) return undefined;
    const picture = Promise.resolve().then(take);
    // Its failure is told once the question is known.
    picture.catch(() => undefined);
    await untilStopped(signal, unread);
    return { picture };
  }
  async function run(question: string, from: ScreenshotFrom, press: Press) {
    const { id, at, shown, signal } = press;
    if (!session.current()) throw new Error("Start a call first.");
    services.emit({ type: "problem", message: null });
    const given = question.trim();
    const epoch = session.epoch();
    const early = given
      ? undefined
      : await whileReading(signal, () => take(from));
    const request = reserve(given, press);
    const ask = { id, trigger: "screenshot", ...request.asks } as const;
    const hide = coming.add({ ...ask, images: [] }, { card: request.card });
    function accepted() {
      hide();
      shown();
      request.settle();
    }
    const failed = (error: unknown): never => {
      if (epoch === session.epoch() && !signal.aborted)
        reportCapture(services, sightProblem(error), ask.question);
      throw error;
    };
    try {
      const image = await untilStopped(signal, early?.picture ?? take(from));
      if (epoch !== session.epoch())
        throw new Error("The call changed during capture.");
      if (!request.current())
        throw new Error("Request changed. No image sent.");
      return answers
        .ask({ ...ask, images: [image] }, { at, accepted })
        .catch(failed);
    } catch (error) {
      return failed(error);
    } finally {
      hide();
      request.release();
    }
  }
  return (question, from = "screen") =>
    coming.press((press) => run(question, from, press));
}
