import type { LiveAssistantState } from "@nestor/contracts";

/** The newest question that waits for the person, not one on its way to an answer. */
export const waitingSuggestion = ({
  suggestions,
  coming,
}: Pick<LiveAssistantState, "suggestions" | "coming">) =>
  suggestions.find(
    ({ id, passed }) => !passed && !coming?.some(({ card }) => card === id),
  );
