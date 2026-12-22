import {
  LiveFollowUpSchema,
  LiveSpeakerEditSchema,
  LiveReflectionSchema,
  LiveStartSessionInputSchema,
} from "@nestor/contracts";
import type { LiveAssistant } from "../live-assistant";
import type { LiveServices } from "../live-services";
import type { SessionController } from "../session/session-controller";
import type { interviewCoach } from "./call-coach";
import type { createMeetingSummaries } from "../review/meeting-summaries";
import type { callPipelines } from "../call-pipelines";
import { runAnswerAction } from "../answering/answer-actions";
export function coaching({
  services,
  session,
  coach,
  summaries,
  pipelines,
}: {
  services: LiveServices;
  session: SessionController;
  coach: ReturnType<typeof interviewCoach>;
  summaries: ReturnType<typeof createMeetingSummaries>;
  pipelines: ReturnType<typeof callPipelines>;
}): Pick<
  LiveAssistant,
  | "startSession"
  | "practice"
  | "draftEmail"
  | "saveFollowUp"
  | "markPart"
  | "compactContext"
  | "editSpeaker"
  | "progress"
  | "reflect"
  | "answerAction"
> {
  const { interviews } = services.store;
  return {
    startSession(input) {
      coach.cancel();
      const open = session.start(LiveStartSessionInputSchema.parse(input));
      pipelines.sound.restart();
      return open;
    },
    practice(input) {
      if (session.current())
        throw new Error("End the call before starting practice.");
      return coach.practice(input);
    },
    async draftEmail(sessionId) {
      if (session.current())
        throw new Error("End the call before drafting an email.");
      const text = await coach.draftEmail(sessionId);
      interviews.saveFollowUp({ sessionId, text });
      services.emit({ type: "history" });
      return text;
    },
    saveFollowUp(input) {
      interviews.saveFollowUp(LiveFollowUpSchema.parse(input));
      services.emit({ type: "history" });
    },
    markPart: (input) => pipelines.parts.mark(input),
    compactContext() {
      const id = session.current()?.id;
      const { compaction } = session.context;
      if (!id || !compaction) throw new Error("Start a call first.");
      const to = pipelines.answers.history.compactNow(id);
      if (to) compaction.ahead(to, true);
    },
    editSpeaker(input) {
      const edit = LiveSpeakerEditSchema.parse(input);
      interviews.editSpeaker(edit);
      summaries.cancel(edit.sessionId);
      if (session.current()?.id === edit.sessionId)
        session.context.compaction?.invalidateSpeaker();
      services.emit({ type: "speaker-edit", edit });
      services.emit({ type: "history" });
    },
    progress: () => interviews.progress(),
    reflect(input) {
      interviews.reflect(LiveReflectionSchema.parse(input));
      services.emit({ type: "history" });
    },
    answerAction: (input) =>
      runAnswerAction(input, session, {
        services,
        answers: pipelines.answers,
        interrupt: pipelines.flow.interrupt,
      }),
  };
}
