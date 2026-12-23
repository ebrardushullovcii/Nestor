import type { LiveTurn } from "@nestor/contracts";
import type { AnswerPipeline } from "./answer-pipeline";
import type { AnswerRun } from "./answer-run";
import type { Prepared } from "./prepared-answer";
import type { Question } from "./topic-list";

/** The question as it was by then, with its whole answer once that is on screen. */
export interface Outcome {
  readonly question: Question;
  /** None when the AI had no answer for it as it was. */
  readonly turn?: Promise<LiveTurn>;
}
interface Going {
  /** With all they added to it. */
  item: Prepared;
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
    /** It is over. False when it was before, or goes out with more words by now. */
    over: (one: Going, item: Prepared) =>
      one.item === item && remove((next) => next === one).length > 0,
    /** Not this way any more. */
    stop: (which: (one: Going) => boolean) =>
      remove(which).map(({ item, tell }) => {
        item.drop();
        tell(undefined);
        return item.question;
      }),
    /** The one they pressed Answer for, which this has more words of. */
    grows: ({ text }: Question) =>
      going.findLast(
        ({ item, pressed }) => pressed && text.startsWith(item.question.text),
      ),
  };
}

/**
 * Answers that wait for nothing but their first words: the person pressed
 * Answer, or they went on with a question of its own.
 */
export function answersOnTheirWay(on: {
  readonly shown: (question: Question) => void;
  readonly toCard: (question: Question) => void;
  readonly answers: Pick<AnswerPipeline, "replace">;
}) {
  const going = goingAnswers();
  function onScreen({ question, shown }: Prepared, run: AnswerRun): Outcome {
    run.show();
    shown();
    on.shown(question);
    // Shown before the AI began, which then had no answer for it as it is.
    void run.verdict.then((verdict) => {
      if (verdict === "look") on.toCard({ ...question, visual: true });
      if (verdict === "wait") on.toCard(question);
    });
    return { question, turn: run.done };
  }
  async function show(one: Going) {
    const { item } = one;
    const run = await item.run;
    const verdict = await item.verdict;
    if (!going.over(one, item)) return;
    if (run && (verdict === "answer" || verdict === "late")) {
      if (one.pressed) on.answers.replace({ question: item.question.text });
      return one.tell(onScreen(item, run));
    }
    item.drop();
    // A press goes on some other way. Otherwise the person decides.
    if (!one.pressed && verdict !== "ignore")
      on.toCard({
        ...item.question,
        visual: item.question.visual || verdict === "look",
      });
    one.tell({ question: item.question });
  }
  const add = (item: Prepared, pressed: boolean) =>
    void show(going.add(item, pressed));
  return {
    onScreen,
    newest: () => going.newest()?.item,
    grows: (question: Question) => going.grows(question)?.item,
    /** It goes out as a whole, for the same press. False when none was pressed. */
    grow(next: Prepared) {
      const one = going.grows(next.question);
      if (!one) return false;
      one.item.drop();
      one.item = next;
      next.appear(true);
      void show(one);
      return true;
    },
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
      void going.stop(({ item }) => text.startsWith(item.question.text)),
    /** Nothing answers by itself now. */
    giveUp() {
      going.stop((one) => !one.pressed).forEach(on.toCard);
    },
    drop() {
      going.stop(() => true);
    },
  };
}
