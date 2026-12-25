import type { LiveSuggestion } from "@nestor/contracts";
import type { LiveServices } from "../live-services";
import type { Utterance } from "../transcription/their-phrases";
import { askedPhrases, samePhrase } from "./asked-phrases";
import { isSmallTalk } from "./question-intent";
import { OLD_MS, onceOlder } from "./suggestions";
import type { Question } from "./topic-list";

/** A picture taken this soon after an answer is still about that question. */
const JUST_ASKED_MS = 20_000;

/** A dismissed one, should they want it after all. Its picture went with the card, so it takes a new one. */
const askedAgain = ({
  picture,
  ...card
}: LiveSuggestion & Utterance): Question => ({
  continued: false,
  update: false,
  ...card,
  visual: !!picture,
  plain: true,
});

/** Their latest words, and which of them were asked already. */
export function openPhrase(
  { clock }: Pick<LiveServices, "clock">,
  on: {
    readonly changed: () => void;
    /** Words of a phrase they may still be in went out. */
    readonly cut: () => void;
  },
) {
  const { changed } = on;
  let phrase: Utterance | undefined;
  /** The part of it that was not asked yet. */
  let open: Utterance | undefined;
  let last: Utterance | undefined;
  let asked: Utterance | undefined;
  let gone: Question | undefined;
  const before = askedPhrases();
  const { unasked } = before;

  const younger = <T extends Utterance>(speech: T | undefined, ms: number) =>
    speech && clock() - Date.parse(speech.heardAt) < ms ? speech : undefined;
  /** It went out, or was dismissed. What they add to `within` later is new. */
  function over(
    question: Utterance,
    within: readonly Utterance[],
    text: string,
  ) {
    const now = { ...question, text };
    // The answer to an older one can come later.
    if (!asked || asked.heardAt <= now.heardAt) asked = now;
    before.add(now, within);
    open = (phrase && unasked(phrase)) ?? undefined;
    // A phrase can end a moment after the pause at which it was asked.
    if (
      last &&
      (samePhrase(last, question) ||
        question.text.includes(last.text) ||
        last.heardAt <= question.heardAt)
    )
      last = undefined;
    on.cut();
    changed();
  }
  return {
    unasked,
    phrase: () => phrase,
    open: () => open,
    last: () => younger(last, OLD_MS),
    /** The newest question that went out, or was dismissed. */
    asked: () => asked,
    justAsked: () => younger(asked, JUST_ASKED_MS),
    /** Dismissed, and nothing was asked since: maybe by a slip. */
    slipped: () => (asked?.text === "" ? younger(gone, OLD_MS) : undefined),
    byNow: before.byNow,
    completed: before.completed,
    inFull: before.inFull,
    /** Their words so far, or null when nothing came of them. */
    hearing: (speech: Utterance | null) => {
      phrase = speech ?? undefined;
      open = (speech && unasked(speech)) ?? undefined;
      changed();
    },
    finished(speech: Utterance) {
      const next = phrase && phrase.heardAt > speech.heardAt;
      if (!next) phrase = open = undefined;
      if (!isSmallTalk(speech.text)) {
        last = speech;
        onceOlder({ clock }, { ...last, than: OLD_MS }, changed);
      }
      changed();
    },
    used: (question: Utterance, within: readonly Utterance[] = []) =>
      over(question, within, question.text),
    dismissed(card: LiveSuggestion & Utterance, within: readonly Utterance[]) {
      gone = askedAgain(card);
      before.dismiss(card);
      over(card, within, "");
    },
    clear() {
      phrase = open = asked = last = gone = undefined;
      before.clear();
      changed();
    },
  };
}
export type OpenPhrase = ReturnType<typeof openPhrase>;
