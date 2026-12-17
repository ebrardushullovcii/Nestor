import { closingInvitation } from "./question-parts";
import type { LiveServices } from "../live-services";
import type { AnswerAsk, AnswerPipeline } from "./answer-pipeline";
import type { Suggestions } from "./suggestions";
import type { Question } from "./question-topics";

import type { LiveAnswerModel } from "@nestor/ai-providers";
import { capturePriority } from "./capture-priority";
import { meetingCapture } from "./shared-context";

function canCapture(
  services: LiveServices,
  priority: ReturnType<typeof capturePriority>,
) {
  const { meeting } = services;
  if (
    services.settings().questions.visuals !== "automatic" ||
    !meeting ||
    priority.capturing()
  )
    return false;
  return (
    meeting.sharing() ||
    (services.settings().questions.followShare && meeting.selected())
  );
}

export function visualQuestion(
  services: LiveServices,
  {
    answers,
    suggestions,
    vision,
  }: {
    answers: AnswerPipeline;
    suggestions: Suggestions;
    vision: () => LiveAnswerModel | null;
  },
  thread: {
    clear: (id?: string) => void;
    restore(id: string): void;
  },
) {
  const priority = capturePriority();
  const busy = () => priority.busy() || answers.streaming();
  const withWindow = meetingCapture(services, vision);
  async function capture(
    ask: AnswerAsk,
    card: () => string,
    scope: Question["scope"],
  ) {
    const fallback = () => thread.restore(card());
    const request = priority.start(fallback);
    try {
      const input = await withWindow(ask, {
        ...request,
        single: scope === "current",
        unfolding: scope === "unfolding",
      });
      if (!request.current()) return;
      if (answers.streaming() || !services.meeting?.sharing()) {
        fallback();
        return;
      }
      void answers.ask(input).catch(() => undefined);
      // A missing vision route rejects before a stream is created.
      if (!answers.streaming() && request.current()) fallback();
    } catch {
      if (request.current()) fallback();
    } finally {
      request.release();
    }
  }
  function offer(q: Question, replace?: string, hold?: boolean) {
    const { mode, visuals } = services.settings().questions;
    const visual = q.visual && visuals !== "manual";
    const card = () =>
      suggestions.add(q, cardFlags(services, visual, q.text), replace);
    if (mode !== "automatic" || q.update || replace || hold || busy())
      return card();
    if (visual ? !canCapture(services, priority) : answers.textProblem())
      return card();
    thread.clear(q.utteranceId);
    const ask: AnswerAsk = {
      trigger: "detected_question",
      question: q.text,
      heard: q.text,
      utteranceId: q.utteranceId,
      images: [],
    };
    if (visual) void capture(ask, card, q.scope);
    else void answers.ask(ask).catch(() => undefined);
    return;
  }
  const attach = (id: string, include: boolean) => {
    suggestions.attach(id, include);
    if (!include) priority.cancelCard(id);
  };
  return {
    ...priority,
    attach,
    clear: thread.clear,
    busy,
    offer,
    withWindow,
  };
}

function cardFlags(services: LiveServices, visual: boolean, text: string) {
  return services.settings().interviewTools.closingQuestions &&
    closingInvitation(text)
    ? { visual, closing: true }
    : { visual };
}
