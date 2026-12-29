import { spansOf } from "../transcription/question-sound";
import type { Question } from "../language/speech";
import type { QuestionPictures } from "../pictures/question-pictures";
import type { LiveServices } from "../ports";
import type { MayDecline } from "../prompt/answer-prompt";
import { type AnswerAsk, withPictures } from "../prompt/answer-request";
import type { Verdict } from "../prompt/answer-verdict";
import { atLatest } from "../timing";
import type { AnswerPipeline } from "./answer-pipeline";
import type { AnswerRun } from "./answer-run";
import type { ComingAnswers } from "./coming-answers";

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
  /** Audio waits for their pause before leaving this computer. */
  readonly pause: ReturnType<typeof audioPause>;
  /** The AI has it. */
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

/** A question they saw on its card gets its answer in any case. */
function declining({ plain, seen }: Question): MayDecline | undefined {
  if (seen) return undefined;
  return plain ? "courtesy" : "remark";
}

function audioPause(enabled: boolean) {
  let resume: (() => void) | undefined;
  const waiting = enabled
    ? new Promise<void>((resolve) => {
        resume = resolve;
      })
    : undefined;
  return {
    waiting,
    pending: () => !!resume,
    send() {
      resume?.();
      resume = undefined;
    },
  };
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
    const pause = audioPause(
      answers.sendsAudio() && trigger === "detected_question",
    );
    const ask = {
      id,
      trigger,
      question: question.text,
      spans: spansOf(question),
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
      if (pause.waiting) await pause.waiting;
      // They can pause while the picture is taken.
      if (signal.aborted || !awake()) return null;
      const mayDecline = declining(question);
      const may = { mayLook, mayDecline };
      started = answers.draft(withPictures({ ...ask, ...may }, found));
      if (visual || pause.waiting) coming.changed();
      return started;
    }
    const run = start().catch(() => null);
    return {
      id,
      question,
      askedAt,
      pause,
      run,
      verdict: run.then((asked) =>
        asked
          ? atLatest<Verdict | "late">(asked.verdict, LATE_MS, () => "late")
          : undefined,
      ),
      asked: () => !!started,
      appear(pressed = false) {
        const before = hide;
        // Until the AI has decided, the answer they may be reading stays.
        const unsure = !!declining(question) && !pressed;
        const after =
          unsure && !question.plain ? askedAt + UNSURE_MS - clock() : 0;
        hide = coming.add(ask, { unsure, pressed, after });
        before();
      },
      shown: () => hide(),
      drop() {
        hide();
        controller.abort();
        pause.send();
        started?.stop();
      },
    };
  };
}

export type Prepare = ReturnType<typeof preparing>;
