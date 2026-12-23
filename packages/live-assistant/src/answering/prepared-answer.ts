import type { AnswerAsk, AnswerPipeline } from "./answer-pipeline";
import type { AnswerRun } from "./answer-run";
import { withPictures, type QuestionPictures } from "./question-pictures";
import type { Question } from "./question-topics";

/** An answer that is asked for before anyone sees it. */
export interface Prepared {
  readonly question: Question;
  /** Null when it was dropped or could not be asked. */
  readonly run: Promise<AnswerRun | null>;
  readonly drop: () => void;
}
export interface PrepareDeps {
  readonly answers: AnswerPipeline;
  readonly pictures: QuestionPictures;
  /** Neither paused nor ending. */
  readonly awake: () => boolean;
}

export function preparing({ answers, pictures, awake }: PrepareDeps) {
  return function prepare(
    question: Question,
    trigger: AnswerAsk["trigger"] = "detected_question",
  ): Prepared {
    const controller = new AbortController();
    const { signal } = controller;
    let started: AnswerRun | undefined;
    async function start() {
      const visual = question.visual && pictures.enabled();
      const ask: AnswerAsk = {
        trigger,
        question: question.text,
        heard: question.text,
        utteranceId: question.utteranceId,
        images: [],
        update: question.update,
        mayLook: !visual && pictures.available(),
        mayDecline: !question.plain,
      };
      const found = visual ? await pictures.take(question, signal) : null;
      // They can pause while the picture is taken.
      if (signal.aborted || !awake()) return null;
      started = answers.draft(withPictures(ask, found));
      return started;
    }
    return {
      question,
      run: start().catch(() => null),
      drop() {
        controller.abort();
        started?.stop();
      },
    };
  };
}

export type Prepare = ReturnType<typeof preparing>;
