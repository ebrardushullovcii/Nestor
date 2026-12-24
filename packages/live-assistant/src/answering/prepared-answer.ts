import type { LiveServices } from "../live-services";
import type { AnswerAsk, AnswerPipeline } from "./answer-pipeline";
import type { AnswerRun } from "./answer-run";
import type { Verdict } from "./answer-verdict";
import { atLatest } from "./at-latest";
import type { ComingAnswers } from "./coming-answers";
import { withPictures, type QuestionPictures } from "./question-pictures";
import type { Question } from "./topic-list";

/** An AI that takes longer to begin is waited for as an answer of its own, which can be asked again. */
const LATE_MS = 10_000;
/** What may need no answer is seen after this. By then most are known. */
const UNSURE_MS = 400;

/** An answer that is asked for before anyone sees it. */
export interface Prepared {
  readonly id: string;
  readonly question: Question;
  readonly askedAt: number;
  /** Null when it was dropped or could not be asked. */
  readonly run: Promise<AnswerRun | null>;
  /** What the AI makes of it, or that it has not begun yet. */
  readonly verdict: Promise<Verdict | "late" | undefined>;
  /** The AI has it. Until then it waits for its picture. */
  readonly asked: () => boolean;
  /** From now on they see that it is on its way. */
  readonly appear: (pressed?: boolean) => void;
  /** Its answer is on screen. */
  readonly shown: () => void;
  readonly drop: () => void;
}
export interface PrepareDeps {
  readonly services: Pick<LiveServices, "clock" | "newId">;
  readonly coming: ComingAnswers;
  readonly answers: AnswerPipeline;
  readonly pictures: QuestionPictures;
  /** Neither paused nor ending. */
  readonly awake: () => boolean;
}

export function preparing(deps: PrepareDeps) {
  const { answers, pictures, awake, coming } = deps;
  const { clock, newId } = deps.services;
  return function prepare(
    question: Question,
    {
      trigger = "detected_question",
      id = newId(),
    }: { trigger?: AnswerAsk["trigger"]; id?: string | undefined } = {},
  ): Prepared {
    const controller = new AbortController();
    const { signal } = controller;
    const askedAt = clock();
    const ask = {
      id,
      trigger,
      question: question.text,
      heard: question.text,
      utteranceId: question.utteranceId,
      images: [],
      update: question.update,
    };
    let started: AnswerRun | undefined;
    let hide: () => void = () => undefined;
    async function start() {
      const visual = question.visual && pictures.enabled();
      const mayLook = !visual && pictures.available();
      const found = visual
        ? await pictures.take(question, signal, "itself")
        : null;
      // They can pause while the picture is taken.
      if (signal.aborted || !awake()) return null;
      const may = { mayLook, mayDecline: !question.plain };
      started = answers.draft(withPictures({ ...ask, ...may }, found));
      return started;
    }
    const run = start().catch(() => null);
    return {
      id,
      question,
      askedAt,
      run,
      verdict: run.then((asked) =>
        asked
          ? atLatest<Verdict | "late">(asked.verdict, LATE_MS, () => "late")
          : undefined,
      ),
      asked: () => !!started,
      appear(pressed = false) {
        const before = hide;
        const unsure = !question.plain && !pressed;
        const after = unsure ? askedAt + UNSURE_MS - clock() : 0;
        hide = coming.add(ask, { unsure, pressed, after });
        before();
      },
      shown: () => hide(),
      drop() {
        hide();
        controller.abort();
        started?.stop();
      },
    };
  };
}

export type Prepare = ReturnType<typeof preparing>;
