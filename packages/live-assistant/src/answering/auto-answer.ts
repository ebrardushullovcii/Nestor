import type { LiveTurn } from "@nestor/contracts";
import type { LiveServices } from "../live-services";
import type { AnswerRun } from "./answer-run";
import type { Verdict } from "./answer-verdict";
import {
  preparing,
  type Prepare,
  type Prepared,
  type PrepareDeps,
} from "./prepared-answer";
import type { Question } from "./question-topics";

/** They went on talking: an answer waits this long to see if it still fits. */
const HOLD_MS = 4000;
/** Unfinished words that nothing followed are answered as they are. */
const UNFINISHED_MS = 2500;

interface Held extends Prepared {
  readonly since: number;
  verdict?: Verdict;
}

interface Options extends PrepareDeps {
  /** Something may be asked without the person now. */
  readonly automatic: () => boolean;
  /** It can't be answered on its own right now; let the person send it. */
  readonly toCard: (question: Question) => void;
  readonly shown: (question: Question) => void;
}

/** Milliseconds until this verdict may be acted on. */
function remaining({ since, verdict }: Held, now: number, talking: number) {
  const waited = now - since;
  const heard = now - Math.max(since, talking);
  if (talking && heard < HOLD_MS) return HOLD_MS - heard;
  return verdict === "wait" ? Math.max(0, UNFINISHED_MS - waited) : 0;
}

/** The person pressed Answer: the reply appears with its first words. */
function pressedAnswer(shown: Options["shown"]) {
  type Turn = Promise<LiveTurn | null | undefined>;
  let taken: { item: Prepared; turn: Turn }[] = [];
  async function show(item: Prepared) {
    const run = await item.run;
    const answers = (await run?.verdict) === "answer";
    const left = taken.filter((one) => one.item !== item);
    if (left.length === taken.length) return undefined;
    taken = left;
    if (run && answers) {
      run.show();
      shown(item.question);
      return run.done;
    }
    item.drop();
    return null;
  }
  return {
    question: () => taken.at(-1)?.item.question,
    drop() {
      for (const { item } of taken) item.drop();
      taken = [];
    },
    /**
     * A second press gets the same answer. Null when the AI has none for it,
     * undefined when it was asked some other way meanwhile.
     */
    turn: (item: Prepared | undefined): Turn => {
      if (item) taken.push({ item, turn: show(item) });
      return taken.at(-1)?.turn ?? Promise.resolve(null);
    },
  };
}

/** The one reply that is written but not on screen yet. */
function heldAnswer(
  services: LiveServices,
  prepare: Prepare,
  on: {
    readonly shown: Options["shown"];
    readonly toCard: Options["toCard"];
    readonly automatic: Options["automatic"];
  },
) {
  let held: Held | undefined;
  const pressed = pressedAnswer(on.shown);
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
    run.show();
    on.shown(item.question);
  }
  function hold(next: Prepared) {
    const item: Held = { ...next, since: services.clock() };
    const left = held?.question === next.question ? undefined : release();
    // Nobody saw an answer to it, and the new one does not ask it again.
    if (left && !next.question.text.includes(left.question.text))
      on.toCard(left.question);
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
    const { question, verdict } = item;
    const again =
      verdict === "wait" || (verdict === "look" && !question.visual);
    if (again && !on.automatic()) return giveUp();
    if (verdict === "look" && !question.visual)
      return hold(prepare({ ...question, visual: true }));
    const ms = remaining(item, services.clock(), talking);
    if (ms > 0) timer = setTimeout(advance, ms + 20);
    else if (verdict === "ignore") release();
    else if (verdict === "wait") hold(prepare(question, "suggestion"));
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
    pressed,
    /** No more waiting to see if they go on. */
    now: () => {
      const item = held;
      held = undefined;
      return pressed.turn(item);
    },
  };
}

/**
 * Automatic answers. The question goes to the model as soon as they pause and
 * its reply stays hidden until it is clear that they are done, so the wait is
 * one request long. If they go on before that, it is asked again as a whole. An
 * answer on screen stays: more words get one of their own, below it.
 */
export function autoAnswer(services: LiveServices, options: Options) {
  const prepare = preparing(options);
  let early: Prepared | undefined;
  const { current, pressed, hold, giveUp, release, talking, now } = heldAnswer(
    services,
    prepare,
    options,
  );
  /** Joined to a question nobody has seen an answer to, it adds to nothing. */
  function whole(question: Question): Question {
    const held = current()?.question;
    return held && question.text.startsWith(held.text)
      ? { ...question, update: held.update }
      : question;
  }
  function dropEarly() {
    early?.drop();
    early = undefined;
  }
  const clear = () => {
    dropEarly();
    release();
  };
  return {
    /** Not shown yet, so whatever follows can still join it. */
    waiting: () => current()?.question,
    /** The same, or on its way because the person pressed Answer. */
    unseen: () => current()?.question ?? pressed.question(),
    /** The model says the sentence is not finished. */
    unfinished: () => current()?.verdict === "wait",
    /** They may still go on; work already starts on what they said. */
    prepare: (question: Question) => {
      dropEarly();
      if (!options.answers.textProblem()) early = prepare(whole(question));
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
      hold(prepare(whole(question)));
    },
    /** They went on, and the person sees to it: no answer comes for its beginning. */
    instead: (question: Question) => {
      const next = whole(question);
      dropEarly();
      if (next !== question) release();
      return next;
    },
    dropEarly,
    talking,
    now,
    giveUp,
    clear,
    /** It goes out some other way. One they asked since is still on its way. */
    taken: (question: Question) => {
      dropEarly();
      if (current()?.question === question) release();
      pressed.drop();
    },
    /** Also the one the person asked for. */
    stop: () => {
      clear();
      pressed.drop();
    },
  };
}
export type AutoAnswer = ReturnType<typeof autoAnswer>;
