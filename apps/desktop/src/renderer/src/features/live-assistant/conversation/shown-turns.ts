import { useMemo } from "react";
import type {
  LiveComingAnswer,
  LiveSuggestion,
  LiveTurn,
} from "@nestor/contracts";
import type { LiveViewState } from "../state/apply-live-event";
import { useLiveValue } from "../state/live-store";

const NONE: readonly LiveComingAnswer[] = [];

/** Asked again before its answer began: the later one has its place. */
const askedAgain = (turn: LiveTurn, later: readonly LiveTurn[]) =>
  turn.status === "cancelled" &&
  !turn.answer &&
  later.some(({ question }) => question.includes(turn.question));

/** Small talk Nestor chose not to answer stays in the transcript and in Review. */
const smallTalk = (turn: LiveTurn) =>
  turn.status === "skipped" && turn.trigger === "detected_question";

/** A card waits: its own Answer is then the one filled button. */
export const questionWaits = ({ suggestions, coming }: LiveViewState) =>
  suggestions.some(
    ({ id, passed }) =>
      !passed && !(coming ?? NONE).some(({ card }) => card === id),
  );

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
    return {
      turns: all.filter(
        (turn, at) => !smallTalk(turn) && !askedAgain(turn, all.slice(at + 1)),
      ),
      onTheirWay,
      suggestions: suggestions.filter(
        ({ id }: LiveSuggestion) => !cards.has(id),
      ),
    };
  }, [turns, suggestions, coming]);
}
