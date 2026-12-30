import type { LiveComingAnswer, LiveTurn } from "@nestor/contracts";
import type { AnswerPipeline } from "../answers/answer-pipeline";
import type { AnswerRun } from "../answers/answer-run";
import {
  type Prepare,
  type Prepared,
  type PrepareDeps,
  preparing,
} from "../answers/prepared-answer";
import { includesQuestion } from "../language/compare-words";
import type { Question } from "../language/speech";
import type { LiveServices } from "../ports";
import type { Verdict } from "../prompt/answer-verdict";
import { isLate } from "../timing";

/** From their pause on, however fast the AI is: many go on after a second. */
const SURE_MS = 1100;
/** Unfinished words that nothing followed are answered as they are. */
const UNFINISHED_MS = 2500;

interface Held extends Prepared {
  readonly since: number;
  known?: Verdict;
}

interface Early extends Prepared {
  /** The place of the question it was added to. */
  readonly joins: string | undefined;
  /** The check may still say that it is no question. */
  readonly unsure: boolean;
}

interface Options extends Omit<PrepareDeps, "services"> {
  /** Something may be asked without the person now. */
  readonly automatic: () => boolean;
  /** It can't be answered on its own right now; let the person send it. */
  readonly toCard: (question: Question) => void;
  readonly shown: (question: Question) => void;
  /** The AI says that it needs no answer. */
  readonly skipped: (question: Question) => void;
}

/** Count silence from the first pause. Classification and generation overlap
 * that pause, so neither adds a second silence period when it finishes. */
function remaining({ since, known, askedAt, question }: Held, now: number) {
  if (known === "wait") return since + UNFINISHED_MS - now;
  // Final captions include silence already measured by the speech worker.
  // Leave room for a one-second hesitation plus voice detection and a packet.
  const said = Date.parse(question.saidAt ?? "");
  const deadline = askedAt + SURE_MS;
  return (
    (Number.isFinite(said) ? Math.min(deadline, said + 1250) : deadline) - now
  );
}

function waitingFor(
  item: Held | Early | undefined,
  id: string,
  speaking: boolean,
): LiveComingAnswer["waitingFor"] {
  if (item?.id !== id) return;
  if (speaking) return "speech";
  if (item.pause.pending()) return "pause";
  if (!item.asked()) return "picture";
  return "known" in item && item.known ? "pause" : "ai";
}

/** A second request needs Automatic to still be active and any picture
 * to still correspond to what the speaker was asking about. */
function needsCard(
  services: LiveServices,
  on: Options["automatic"],
  item: Held,
) {
  if (item.known === "wait") return !on();
  return (
    item.known === "look" &&
    !item.question.visual &&
    (!on() || isLate(services, item.question))
  );
}

function replaceHeld(
  next: Prepared,
  before: Held | undefined,
  others: ReturnType<typeof answersOnTheirWay>,
) {
  // A question of its own leaves the one before to its own answer.
  if (before && !includesQuestion(next.question, before.question))
    others.leave(before);
  else before?.drop();
}

/** The one reply that is written but not on screen yet. */
function heldAnswer(
  services: LiveServices,
  prepare: Prepare,
  on: Omit<Options, "pictures">,
) {
  let held: Held | undefined;
  const others = answersOnTheirWay(on);
  // The speech queue stays busy through the check on the newest words.
  // A long continuation must never publish the older, incomplete draft.
  let busy = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function take() {
    clearTimeout(timer);
    const item = held;
    held = undefined;
    return item;
  }
  function release() {
    const item = take();
    item?.drop();
    return item;
  }
  function hold(next: Prepared) {
    if (others.grew(next.question)) return next.drop();
    const item: Held = { ...next, since: services.clock() };
    const before = held;
    held = item;
    item.appear();
    replaceHeld(next, before, others);
    if (item.pause.pending()) advance();
    void next.verdict.then((verdict) => {
      if (held !== item) return;
      if (!verdict) return toCard();
      item.known = verdict === "late" ? "answer" : verdict;
      // Which decides if what they say now goes with it.
      on.coming.changed();
      advance();
    });
  }
  function leave(to: (question: Question) => void) {
    const item = release();
    if (item) to(item.question);
  }
  const toCard = () => leave(on.toCard);
  async function show(item: Held) {
    const run = await item.run;
    if (busy || held !== item || !run) return;
    held = undefined;
    others.onScreen(item, run);
  }
  function advance() {
    clearTimeout(timer);
    const item = held;
    if (busy || !item || (!item.known && !item.pause.pending())) return;
    const { id, question, known: verdict } = item;
    if (needsCard(services, on.automatic, item)) return toCard();
    if (verdict === "look" && !question.visual)
      return hold(prepare({ ...question, visual: true }, { id }));
    const ms = remaining(item, services.clock());
    if (ms > 0) timer = setTimeout(advance, ms);
    else if (item.pause.pending()) item.pause.send();
    else if (verdict === "ignore") leave(on.skipped);
    else if (verdict === "wait")
      hold(prepare(question, { id, trigger: "suggestion" }));
    else void show(item);
  }
  return {
    current: () => held,
    hold,
    giveUp: () => {
      others.giveUp();
      toCard();
    },
    toCard,
    release,
    talking: (active: boolean) => {
      busy = active;
      if (!active) advance();
    },
    others,
    /** No more waiting to see if they go on. */
    now: () => others.press(take()),
  };
}

/** Joined to such a question, it adds to nothing. */
const whole = (question: Question, before: Prepared | undefined) =>
  before ? { ...question, update: before.question.update } : question;

/**
 * Automatic answers. The question goes to the model as soon as they pause and
 * its reply stays hidden until it is clear that they are done, so the wait is
 * one request long. If they go on before that, it is asked again as a whole. An
 * answer on screen stays: more words get one of their own, below it.
 */
export function autoAnswer(services: LiveServices, options: Options) {
  const prepare = preparing({ ...options, services });
  let early: Early | undefined;
  const pending = heldAnswer(services, prepare, options);
  const { current, others, hold, release } = pending;
  /** The question it goes on with, while nobody has seen an answer to that. */
  const heldFor = (question: Question, held = current()) =>
    held && includesQuestion(question, held.question) ? held : undefined;
  /** What they see as one question stays one while it grows. */
  function ask(question: Question) {
    const before = heldFor(question);
    return prepare(whole(question, before), { id: before?.id });
  }
  const newest = () => current() ?? others.newest();
  /** `of`: only when it was prepared for these words. */
  function dropEarly(of?: Pick<Question, "utteranceId">) {
    if (of && of.utteranceId !== early?.question.utteranceId) return;
    early?.drop();
    early = undefined;
  }
  const clear = () => {
    dropEarly();
    release();
  };
  return {
    waitingFor: (id: string, speaking: boolean) =>
      waitingFor(early?.id === id ? early : current(), id, speaking),
    /** Not shown yet, so whatever follows can still join it. */
    waiting: () => current()?.question,
    /** The same, or one that waits only for its first words. */
    unseen: () => newest()?.question,
    /** The AI has it, so its answer is on its way. */
    asked: () => newest()?.asked() ?? false,
    /** The model says the sentence is not finished. */
    unfinished: () => current()?.known === "wait",
    /** They may still go on; work already starts on what they said. */
    prepare: (question: Question, unsure = false) => {
      // A clear question keeps its place.
      if (unsure && early) return;
      dropEarly();
      // Only upload an actual question, never a speculative request during a pause.
      if (options.answers.sendsAudio() || options.answers.textProblem()) return;
      early = { ...ask(question), joins: heldFor(question)?.id, unsure };
    },
    /** They finished it, so they see that it is on its way. */
    expect: () => early?.unsure || early?.appear(),
    /** It needs an answer. */
    accept: (question: Question) => {
      const ready = early;
      early = undefined;
      const same =
        ready?.question.text === question.text &&
        ready.question.visual === question.visual &&
        // One they saw on a card gets its answer in any case.
        !!ready.question.seen === !!question.seen &&
        // An answer that came on screen meanwhile keeps its place.
        ready.joins === heldFor(question)?.id;
      // The draft started at a provisional pause. Only the final read knows
      // how much silence followed the last word.
      if (ready && same)
        return hold({ ...ready, question: whole(question, heldFor(question)) });
      ready?.drop();
      hold(ask(question));
    },
    /** They went on, and the person sees to it: no answer comes for its beginning. */
    instead: (question: Question) => {
      const before = heldFor(question);
      dropEarly();
      return {
        next: whole(question, before),
        over: before && release()?.question,
      };
    },
    dropEarly,
    talking: pending.talking,
    wentOut: others.wentOut,
    pressed: others.pressed,
    now: pending.now,
    giveUp: pending.giveUp,
    clear,
    /** It goes out some other way. One they asked since is still on its way. */
    taken: (question: Question) => {
      dropEarly();
      if (current()?.question === question) release();
    },
    /** The person stopped what they saw coming. */
    halt(stopped: (one: Prepared) => boolean) {
      if (early && stopped(early)) dropEarly();
      const held = current();
      if (held && stopped(held)) pending.toCard();
      others.stopped(stopped).forEach(options.toCard);
    },
    /** Also the one the person asked for. */
    stop: () => {
      clear();
      others.drop();
    },
  };
}
export type AutoAnswer = ReturnType<typeof autoAnswer>;

/** The question as it was by then, with its whole answer once that is on screen. */
export interface Outcome {
  readonly question: Question;
  /** None when the press has to send it: the AI had no answer for it as it was, or they added to it. Null once the person stopped it. */
  readonly turn?: Promise<LiveTurn | null>;
}
interface Going {
  readonly item: Prepared;
  readonly outcome: Promise<Outcome | undefined>;
  readonly tell: (outcome: Outcome | undefined) => void;
  /** The person pressed Answer for it. */
  pressed: boolean;
}

/** Those answers, oldest first. */
function goingAnswers() {
  let going: Going[] = [];
  function remove(which: (one: Going) => boolean) {
    const gone = going.filter(which);
    going = going.filter((one) => !gone.includes(one));
    return gone;
  }
  return {
    add(item: Prepared, pressed: boolean): Going {
      let tell: Going["tell"] = () => undefined;
      const outcome: Going["outcome"] = new Promise((done) => (tell = done));
      const one = { item, outcome, tell, pressed };
      going.push(one);
      return one;
    },
    newest: () => going.at(-1),
    /** False when it was over before. */
    over: (one: Going) => remove((next) => next === one).length > 0,
    /** Not this way any more. What was pressed for ends in `outcome`. */
    stop: (
      which: (one: Going) => boolean,
      outcome?: (question: Question) => Outcome,
    ) =>
      remove(which).map(({ item, tell }) => {
        item.drop();
        tell(outcome?.(item.question));
        return item.question;
      }),
  };
}

interface Unanswered {
  readonly toCard: (question: Question) => void;
  readonly skipped: (question: Question) => void;
}
/** On screen before the AI began, which then had no answer for it as it is. */
function shownEarly(
  on: Unanswered,
  question: Question,
  verdict: Verdict | undefined,
) {
  if (verdict === "look") on.toCard({ ...question, visual: true });
  if (verdict === "wait") on.toCard(question);
  if (verdict === "ignore") on.skipped(question);
}

/**
 * Answers that wait for nothing but their first words: the person pressed
 * Answer, or they went on with a question of its own.
 */
function answersOnTheirWay(
  on: Unanswered & {
    readonly shown: (question: Question) => void;
    readonly answers: Pick<AnswerPipeline, "replace">;
    readonly awake: () => boolean;
  },
) {
  const going = goingAnswers();
  function onScreen({ question, shown }: Prepared, run: AnswerRun): Outcome {
    run.show();
    shown();
    on.shown(question);
    void run.verdict.then((verdict) => shownEarly(on, question, verdict));
    return { question, turn: run.done };
  }
  async function show(one: Going) {
    const { item } = one;
    item.pause.send();
    const run = await item.run;
    const verdict = await item.verdict;
    if (!going.over(one)) return;
    // A press would ask once more, but never in Pause: they see why it failed, or its card.
    const ends = !!verdict && one.pressed && !on.awake();
    const seen = ends ? /answer|late|failed/ : /answer|late/;
    if (run && verdict && seen.test(verdict)) {
      if (one.pressed) on.answers.replace({ question: item.question.text });
      return one.tell(onScreen(item, run));
    }
    item.drop();
    const visual = item.question.visual || verdict === "look";
    unseen(one, { ...item.question, visual }, ends ? "paused" : verdict);
  }
  function unseen(
    { pressed, tell }: Going,
    question: Question,
    why: Verdict | "paused" | "late" | undefined,
  ) {
    const ends = why === "paused";
    // A press goes on some other way. Otherwise the person decides.
    if (ends || (!pressed && why !== "ignore")) on.toCard(question);
    else if (!pressed) on.skipped(question);
    tell({ question, ...(ends ? { turn: Promise.resolve(null) } : {}) });
  }
  const add = (item: Prepared, pressed: boolean) =>
    void show(going.add(item, pressed));
  return {
    onScreen,
    newest: () => going.newest()?.item,
    /** The newest one, once the person has pressed Answer for it. */
    pressed: () => {
      const last = going.newest();
      return last?.pressed ? last.item.question : undefined;
    },
    /**
     * They added to what the person pressed Answer for. That press sends the
     * whole question now. What comes after counts as added to an answer, so a
     * press never starts over twice. False when none was pressed.
     */
    grew: (next: Question) =>
      going.stop(
        ({ item, pressed }) => pressed && includesQuestion(next, item.question),
        () => ({ question: next }),
      ).length > 0,
    /** They asked something else, so nothing is added to it any more. */
    leave: (item: Prepared) => add(item, false),
    /**
     * A second press gets the same answer. Undefined when it was asked some
     * other way meanwhile.
     */
    press(item: Prepared | undefined): Going["outcome"] {
      if (item) add(item, true);
      const last = going.newest();
      if (!last) return Promise.resolve(undefined);
      last.pressed = true;
      last.item.appear(true);
      return last.outcome;
    },
    /** It goes out some other way, and no answer comes for its beginning. */
    wentOut: (question: Question) =>
      void going.stop(({ item }) => includesQuestion(question, item.question)),
    /** Nothing answers by itself now. */
    giveUp() {
      going.stop((one) => !one.pressed).forEach(on.toCard);
    },
    /** By the person, so its press ends as well. */
    stopped: (which: (item: Prepared) => boolean) =>
      going.stop(
        ({ item }) => which(item),
        (question) => ({ question, turn: Promise.resolve(null) }),
      ),
    /** All of them, also what the person pressed for. */
    drop: () => going.stop(() => true),
  };
}
