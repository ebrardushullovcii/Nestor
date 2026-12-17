import type { LiveAssistant } from "../live-assistant";
import type { AnswerPipeline } from "./answer-pipeline";
import type { SessionController } from "../session/session-controller";
import type { LiveImageInput } from "@nestor/contracts";
export function screenshotAction(
  session: SessionController,
  answers: AnswerPipeline,
  {
    capture,
    reserve,
    spoken,
  }: {
    capture: () => Promise<LiveImageInput>;
    reserve: () => { current(): boolean; release(): void };
    spoken: () => string;
  },
): LiveAssistant["screenshotAndAnswer"] {
  return async (question) => {
    if (!session.current()) throw new Error("Start a call first.");
    const prompt = question.trim() || spoken();
    const request = reserve();
    const epoch = session.epoch();
    try {
      const image = await capture();
      if (epoch !== session.epoch())
        throw new Error("The call changed during capture.");
      if (!request.current())
        throw new Error("Request changed. No image sent.");
      return answers.ask({
        trigger: "screenshot",
        question: prompt,
        images: [image],
      });
    } finally {
      request.release();
    }
  };
}
