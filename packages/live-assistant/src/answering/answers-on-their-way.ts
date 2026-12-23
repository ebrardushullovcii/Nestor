import type { LiveTurn } from "@nestor/contracts";
import type { AnswerRun } from "./answer-run";
import type { Prepared } from "./prepared-answer";
import type { Question } from "./question-topics";

/** On screen, with the promise of the whole answer. */
export interface Shown {
  readonly turn: Promise<LiveTurn>;
}
interface Going {
  readonly item: Prepared;
  readonly shown: Promise<Shown | null | undefined>;
  /** The person pressed Answer for it. */
  pressed: boolean;
}

/**
 * Answers that wait for nothing but their first words: the person pressed
 * Answer, or they went on with a question of its own.
 */
export function answersOnTheirWay(on: {
  readonly shown: (question: Question) => void;
  readonly toCard: (question: Question) => void;
}) {
  let going: Going[] = [];
  function remove(which: (one: Going) => boolean) {
    const gone = going.filter(which);
    going = going.filter((one) => !gone.includes(one));
    return gone;
  }
  function onScreen({ question, shown }: Prepared, run: AnswerRun): Shown {
    run.show();
    shown();
    on.shown(question);
    // Shown before the AI began, which then had no answer for it as it is.
    void run.verdict.then((verdict) => {
      if (verdict === "look") on.toCard({ ...question, visual: true });
      if (verdict === "wait") on.toCard(question);
    });
    return { turn: run.done };
  }
  async function show(item: Prepared) {
    const run = await item.run;
    const verdict = await item.verdict;
    const [one] = remove((next) => next.item === item);
    if (!one) return undefined;
    if (run && (verdict === "answer" || verdict === "late"))
      return onScreen(item, run);
    item.drop();
    // A press goes on some other way. Otherwise the person decides.
    if (!one.pressed && verdict !== "ignore")
      on.toCard({
        ...item.question,
        visual: item.question.visual || verdict === "look",
      });
    return null;
  }
  const add = (item: Prepared, pressed: boolean) =>
    void going.push({ item, shown: show(item), pressed });
  return {
    onScreen,
    newest: () => going.at(-1)?.item,
    /** They asked something else, so nothing is added to it any more. */
    leave: (item: Prepared) => add(item, false),
    /**
     * A second press gets the same answer. Null when the AI has none for it,
     * undefined when it was asked some other way meanwhile.
     */
    press(item: Prepared | undefined): Going["shown"] {
      if (item) add(item, true);
      const last = going.at(-1);
      if (!last) return Promise.resolve(null);
      last.pressed = true;
      last.item.appear(true);
      return last.shown;
    },
    /** It goes out some other way. */
    taken(question: Question) {
      for (const { item } of remove((one) => one.item.question === question))
        item.drop();
    },
    /** Nothing answers by itself now. */
    giveUp() {
      for (const { item } of remove((one) => !one.pressed)) {
        item.drop();
        on.toCard(item.question);
      }
    },
    drop() {
      for (const { item } of remove(() => true)) item.drop();
    },
  };
}
