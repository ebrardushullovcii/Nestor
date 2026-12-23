import { useMemo } from "react";
import type {
  LiveComingAnswer,
  LiveSuggestion,
  LiveTurn,
} from "@nestor/contracts";
import { waitingSuggestion } from "@nestor/live-assistant";
import type { LiveViewState } from "../state/apply-live-event";
import { useLiveValue } from "../state/live-store";

const NONE: readonly LiveComingAnswer[] = [];

/** Stopped or failed, and the same was asked again since. A picture without words is replaced by the next one. */
const isReplaced = (
  { status, question }: LiveTurn,
  later: readonly LiveTurn[],
) =>
  /cancelled|failed/.test(status) &&
  later.some((turn) =>
    question ? turn.question.includes(question) : !turn.question,
  );

/** Over before its first word: the later one, or its card, has its place. */
const isElsewhere = (turn: LiveTurn, replaced: boolean) =>
  !turn.answer && (replaced || (turn.status === "cancelled" && !!turn.heard));

/** An answer is written or on its way, so there is something to stop. */
export const isAnswering = ({
  turns,
  coming,
  currentQuestion,
}: LiveViewState) =>
  !!coming?.length ||
  !!currentQuestion?.pressed ||
  !!turns?.some(({ status }) => status === "streaming");

/** Small talk Nestor chose not to answer stays in the transcript and in Review. */
const smallTalk = (turn: LiveTurn) =>
  turn.status === "skipped" && turn.trigger === "detected_question";

/** A card waits: its own Answer is then the one filled button. */
export const questionWaits = (view: LiveViewState) => !!waitingSuggestion(view);

/**
 * The questions of the chat, those still on their way included. One on its way
 * has the id of its answer, so nothing moves when that begins, and it takes the
 * place of its card.
 */
export function useShownTurns() {
  const turns = useLiveValue((view) => view.turns);
  const suggestions = useLiveValue((view) => view.suggestions);
  const coming = useLiveValue((view) => view.coming) ?? NONE;
  return useMemo(() => {
    if (!turns || !suggestions) return null;
    const begun = new Set(turns.map((turn) => turn.id));
    const onTheirWay = coming.filter(({ turn }) => !begun.has(turn.id));
    const all = [...turns, ...onTheirWay.map(({ turn }) => turn)];
    const cards = new Set(coming.map(({ card }) => card));
    const replaced = new Set(
      all.filter((turn, at) => isReplaced(turn, all.slice(at + 1))),
    );
    return {
      turns: all.filter(
        (turn) => !smallTalk(turn) && !isElsewhere(turn, replaced.has(turn)),
      ),
      replaced,
      onTheirWay,
      suggestions: suggestions.filter(
        ({ id }: LiveSuggestion) => !cards.has(id),
      ),
    };
  }, [turns, suggestions, coming]);
}
