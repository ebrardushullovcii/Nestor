import type { LiveTurn } from "@nestor/contracts";
import type { LiveServices } from "../live-services";
import { speechGapMs } from "../transcription/utterance-grouper";
import type { AnswerAsk, AnswerPipeline } from "./answer-pipeline";
import type { AnswerRun } from "./answer-run";
import type { Verdict } from "./answer-verdict";
import { reportCapture } from "./capture-problem";
import { withPictures, type QuestionPictures } from "./question-pictures";
import type { Question } from "./question-topics";

/** They went on talking: an answer waits this long to see if it still fits. */
const HOLD_MS = 4000;
/** Unfinished words that nothing followed are answered as they are. */
const UNFINISHED_MS = 2500;
/** A later addition is a new exchange; the old answer may be in use. */
const REPLACE_MS = 8000;

interface Prepared {
  readonly question: Question;
  readonly replaces: LiveTurn | undefined;
  /** Null when it was dropped or could not be asked. */
  readonly run: Promise<AnswerRun | null>;
  readonly drop: () => void;
}
interface Held extends Prepared {
  readonly since: number;
  verdict?: Verdict;
}

interface Options {
  readonly answers: AnswerPipeline;
  readonly pictures: QuestionPictures;
  /** It can't be answered on its own right now; let the person send it. */
  readonly toCard: (question: Question) => void;
}

function request(services: LiveServices, { answers, pictures }: Options) {
  return function prepare(
    question: Question,
    replaces?: LiveTurn,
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
        replaces,
        mayLook: !visual && pictures.available(),
        mayDecline: !question.plain,
      };
      const found = visual ? await pictures.take(question, signal) : null;
      if (signal.aborted) return null;
      started = answers.draft(withPictures(ask, found));
      if (found?.problem) {
        const { problem } = found;
        void started.verdict.then((verdict) => {
          if (verdict === "answer" && !signal.aborted)
            reportCapture(services, problem, {
              question: question.text,
              sent: true,
            });
        });
      }
      return started;
    }
    return {
      question,
      replaces,
      run: start().catch(() => null),
      drop() {
        controller.abort();
        started?.stop();
      },
    };
  };
}

type Prepare = ReturnType<typeof request>;
interface Shown {
  readonly question: Question;
  readonly turn: LiveTurn;
}

/** Milliseconds until this verdict may be acted on. */
function remaining({ since, verdict }: Held, now: number, talking: number) {
  const waited = now - since;
  const heard = now - Math.max(since, talking);
  if (talking && heard < HOLD_MS) return HOLD_MS - heard;
  return verdict === "wait" ? Math.max(0, UNFINISHED_MS - waited) : 0;
}

/** The one reply that is written but not on screen yet. */
function heldAnswer(
  services: LiveServices,
  prepare: Prepare,
  on: {
    readonly shown: (shown: Shown) => void;
    readonly toCard: Options["toCard"];
  },
) {
  let held: Held | undefined;
  /** When they started, or 0 while they are quiet. */
  let talking = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function release() {
    const item = held;
    held = undefined;
    item?.drop();
    return item;
  }
  function show(item: Held, run: AnswerRun) {
    held = undefined;
    on.shown({ question: item.question, turn: run.show() });
  }
  function hold(next: Prepared) {
    const item: Held = { ...next, since: services.clock() };
    if (held?.question !== next.question) held?.drop();
    held = item;
    void next.run.then(async (run) => {
      const verdict = await run?.verdict;
      if (held !== item) return;
      if (!run || !verdict) return giveUp();
      item.verdict = verdict;
      advance();
    });
  }
  function giveUp() {
    const item = release();
    if (item) on.toCard(item.question);
  }
  function advance() {
    clearTimeout(timer);
    const item = held;
    if (!item?.verdict) return;
    const { question, replaces, verdict } = item;
    if (verdict === "look" && !question.visual)
      return hold(prepare({ ...question, visual: true }, replaces));
    const ms = remaining(item, services.clock(), talking);
    if (ms > 0) timer = setTimeout(advance, ms + 20);
    else if (verdict === "ignore") release();
    else if (verdict === "wait")
      hold(prepare(question, replaces, "suggestion"));
    else
      void item.run.then((run) => {
        if (held === item && run) show(item, run);
      });
  }
  return {
    current: () => held,
    hold,
    giveUp,
    release,
    talking: (active: boolean) => {
      talking = active ? talking || services.clock() : 0;
      if (!active) advance();
    },
    /** No more waiting to see if they go on. */
    now: async () => {
      const item = held;
      held = undefined;
      const run = await item?.run;
      if (item && run && (await run.verdict) === "answer") {
        show(item, run);
        return run.done;
      }
      item?.drop();
      return null;
    },
  };
}

/**
 * Automatic answers. The question goes to the model as soon as they pause and
 * its reply stays hidden until it is clear that they are done, so the wait is
 * one request long. If they go on, the same exchange is asked again as a whole.
 */
export function autoAnswer(services: LiveServices, options: Options) {
  const prepare = request(services, options);
  let early: Prepared | undefined;
  let last: Shown | undefined;
  const { current, hold, giveUp, release, talking, now } = heldAnswer(
    services,
    prepare,
    {
      toCard: options.toCard,
      shown: (shown) => {
        last = shown;
      },
    },
  );
  /** The answer on screen that more words from them belong to. */
  function replaces(question: Question): LiveTurn | undefined {
    const held = current();
    if (held) return held.replaces;
    if (!last || !question.update) return;
    const gap = speechGapMs(last.question, question);
    return gap <= REPLACE_MS ? last.turn : undefined;
  }
  function dropEarly() {
    early?.drop();
    early = undefined;
  }
  return {
    /** Not shown yet, so whatever follows can still join it. */
    waiting: () => current()?.question,
    /** The model says the sentence is not finished. */
    unfinished: () => current()?.verdict === "wait",
    /** They may still go on; work already starts on what they said. */
    prepare: (question: Question) => {
      dropEarly();
      if (!options.answers.textProblem())
        early = prepare(question, replaces(question));
    },
    /** They finished, and it needs an answer. */
    accept: (question: Question) => {
      const ready = early;
      early = undefined;
      const same =
        ready?.question.text === question.text &&
        ready.question.visual === question.visual;
      if (ready && same) return hold(ready);
      ready?.drop();
      hold(prepare(question, replaces(question)));
    },
    dropEarly,
    talking,
    now,
    giveUp,
    clear: () => {
      dropEarly();
      release();
      last = undefined;
    },
  };
}
export type AutoAnswer = ReturnType<typeof autoAnswer>;
