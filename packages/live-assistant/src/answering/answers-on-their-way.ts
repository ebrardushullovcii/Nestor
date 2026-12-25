import type { LiveTurn } from "@nestor/contracts";
import type { AnswerPipeline } from "./answer-pipeline";
import type { AnswerRun } from "./answer-run";
import type { Verdict } from "./answer-verdict";
import type { Prepared } from "./prepared-answer";
import type { Question } from "./topic-list";
import { hasQuestion } from "./same-question";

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
export function answersOnTheirWay(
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
        ({ item, pressed }) =>
          pressed && hasQuestion(next.text, item.question.text),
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
    wentOut: ({ text }: Question) =>
      void going.stop(({ item }) => hasQuestion(text, item.question.text)),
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
