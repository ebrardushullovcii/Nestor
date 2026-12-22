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
    spoken,
    answered,
  }: {
    answers: AnswerPipeline;
    capture: (from: ScreenshotFrom) => Promise<LiveImageInput>;
    reserve: () => { current(): boolean; release(): void };
    spoken: () => string;
    /** A whole-tab picture answers the card whose first try failed. */
    answered: (question: string) => void;
  },
): LiveAssistant["screenshotAndAnswer"] {
  return async (question, from = "screen") => {
    if (!session.current()) throw new Error("Start a call first.");
    services.emit({ type: "screenshot-error", message: null });
    const prompt = question.trim() || spoken();
    const request = reserve();
    const epoch = session.epoch();
    const failed = (error: unknown): never => {
      if (epoch === session.epoch())
        reportCapture(services, sightProblem(error), { question: prompt });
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
          () => (from === "whole-tab" ? answered(prompt) : undefined),
        )
        .catch(failed);
    } catch (error) {
      return failed(error);
    } finally {
      request.release();
    }
  };
}
