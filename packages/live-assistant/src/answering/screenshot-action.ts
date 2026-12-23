import type { LiveAssistant } from "../live-assistant";
import type { LiveServices } from "../live-services";
import type { AnswerPipeline } from "./answer-pipeline";
import type { SessionController } from "../session/session-controller";
import type { LiveImageInput } from "@nestor/contracts";
import { reportCapture, sightProblem } from "./capture-problem";

export type ScreenshotFrom = "screen" | "meeting" | "whole-tab";

export function screenshotAction(
  services: LiveServices,
  session: SessionController,
  {
    answers,
    capture,
    reserve,
    answered,
  }: {
    answers: AnswerPipeline;
    capture: (from: ScreenshotFrom) => Promise<LiveImageInput>;
    /** Holds what they are asking now, which goes along unless a text is given. */
    reserve: (given: string) => {
      readonly question: string;
      settle(): void;
      current(): boolean;
      release(): void;
    };
    /** A picture for a question that was sent before answers its card. */
    answered: (question: string) => void;
  },
): LiveAssistant["screenshotAndAnswer"] {
  return async (question, from = "screen") => {
    if (!session.current()) throw new Error("Start a call first.");
    services.emit({ type: "problem", message: null });
    const given = question.trim();
    const request = reserve(given);
    const prompt = given || request.question;
    const epoch = session.epoch();
    const failed = (error: unknown): never => {
      if (epoch === session.epoch())
        reportCapture(services, sightProblem(error), prompt);
      throw error;
    };
    try {
      const image = await capture(from);
      if (epoch !== session.epoch())
        throw new Error("The call changed during capture.");
      if (!request.current())
        throw new Error("Request changed. No image sent.");
      return answers
        .ask(
          { trigger: "screenshot", question: prompt, images: [image] },
          () => (given ? answered(given) : request.settle()),
        )
        .catch(failed);
    } catch (error) {
      return failed(error);
    } finally {
      request.release();
    }
  };
}
