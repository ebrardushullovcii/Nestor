import type { LiveAssistantState } from "@nestor/contracts";

type Cards = Pick<LiveAssistantState, "suggestions" | "coming">;

/** The questions that wait for the person, newest first, not those on their way to an answer. */
export const waitingSuggestions = ({ suggestions, coming }: Cards) =>
  suggestions.filter(
    ({ id, passed }) => !passed && !coming?.some(({ card }) => card === id),
  );
export const waitingSuggestion = (cards: Cards) => waitingSuggestions(cards)[0];
