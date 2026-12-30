import {
  normalizeFormQuestionPrompt,
  type ApplicationReviewCard,
} from "@nestor/contracts";

export function filterClearedReviewAnswers(
  card: ApplicationReviewCard,
  clearedKeys: readonly string[] | undefined,
  clearedLabelList: readonly string[] | undefined,
): ApplicationReviewCard {
  const clearedFieldKeys = new Set(clearedKeys ?? []);
  const clearedLabels = new Set(clearedLabelList ?? []);
  if (!clearedFieldKeys.size && !clearedLabels.size) return card;
  const questionCounts = new Map<string, number>();
  for (const entry of card.answers) {
    const normalizedQuestion = normalizeFormQuestionPrompt(entry.question);
    questionCounts.set(
      normalizedQuestion,
      (questionCounts.get(normalizedQuestion) ?? 0) + 1,
    );
  }
  return {
    ...card,
    answers: card.answers.filter((entry) => {
      if (entry.fieldKey) {
        return !clearedFieldKeys.has(entry.fieldKey);
      }
      const normalizedQuestion = normalizeFormQuestionPrompt(entry.question);
      return !(
        clearedLabels.has(normalizedQuestion) &&
        questionCounts.get(normalizedQuestion) === 1
      );
    }),
  };
}
