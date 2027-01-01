import type { ApplicationReviewCard } from "@nestor/contracts";
import type { resolveReviewSteps } from "./apply-review-card-continuation";
import { answerKey } from "./apply-review-identity";
import { reviewQuestionKey } from "./apply-review-card";

export function readReviewAnswers(
  previous: ApplicationReviewCard,
  current: ApplicationReviewCard,
  {
    observedPeers,
    retainEarlier,
    unobservedStep,
  }: ReturnType<typeof resolveReviewSteps>,
) {
  const answers = current.answers.map((answer) => {
    const recorded = previous.answers.find((entry) =>
      answer.fieldKey && entry.fieldKey
        ? answerKey(current, answer) === answerKey(previous, entry)
        : answer.question === entry.question,
    );
    return answer.source === "the filled application form" &&
      recorded?.answer === answer.answer
      ? {
          ...recorded,
          ...(answer.fieldKey ? { fieldKey: answer.fieldKey } : {}),
        }
      : answer;
  });
  const earlierAnswers = (retainEarlier ? previous.answers : []).filter(
    (answer) =>
      unobservedStep(answer.fieldKey) &&
      (answer.fieldKey
        ? !current.observedFieldKeys?.some(
            (key) =>
              reviewQuestionKey(
                key,
                key.split("|").slice(3).join("|"),
                observedPeers,
              ) === answerKey(previous, answer),
          ) &&
          !answers.some(
            (entry) =>
              answerKey(current, entry) === answerKey(previous, answer),
          )
        : !answers.some((entry) => entry.question === answer.question)),
  );
  return { answers, earlierAnswers };
}

export function mergeReviewAnswers(
  previous: ApplicationReviewCard,
  current: ApplicationReviewCard,
  { answers, earlierAnswers }: ReturnType<typeof readReviewAnswers>,
) {
  const mergedAnswers = [
    ...new Map(
      [...earlierAnswers, ...answers].map((answer) => [
        answerKey(earlierAnswers.includes(answer) ? previous : current, answer),
        answer,
      ]),
    ).values(),
  ].filter(
    (entry, index, all) =>
      all.findLastIndex(
        (candidate) =>
          (candidate.fieldKey === entry.fieldKey ||
            ((candidate.fieldKey?.split("|").length ?? 0) < 4 &&
              (entry.fieldKey?.split("|").length ?? 0) < 4)) &&
          candidate.question === entry.question &&
          candidate.answer === entry.answer,
      ) === index,
  );
  return mergedAnswers;
}
