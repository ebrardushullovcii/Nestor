import { reviewStepKey } from "./apply-review-identity";
import type { ApplicationReviewCard } from "@nestor/contracts";

import { answerKey, attachmentKey } from "./apply-review-identity";
import { reviewQuestionKey } from "./apply-review-card";

export function resolveReviewSteps(
  previous: ApplicationReviewCard,
  current: ApplicationReviewCard,
  options: { freshPreparation?: boolean },
) {
  const observedPeers = (current.observedFieldKeys ?? []).map((fieldKey) => ({
    fieldKey,
    label: fieldKey.split("|").slice(3).join("|"),
  }));
  const currentSteps = new Set(
    (current.observedFieldKeys ?? []).map(reviewStepKey).filter(Boolean),
  );
  const previousKeys = [
    ...previous.answers.map((answer) => answer.fieldKey),
    ...previous.attachments.map((attachment) => attachment.fieldKey),
    ...(previous.observedFieldKeys ?? []),
  ];
  const previousSteps = [...new Set(previousKeys.map(reviewStepKey))].filter(
    (step) => step !== null,
  );
  const previousObservedSteps = new Set(
    (previous.observedFieldKeys ?? []).map(reviewStepKey),
  );
  // Older continuations stored only their last run's observations. Recover
  // their earlier screens from the retained answers when that history is partial.
  const orderedPreviousSteps = previousSteps.every((step) =>
    previousObservedSteps.has(step),
  )
    ? [...previousObservedSteps].filter((step) => step !== null)
    : previousSteps;
  const firstCurrentStep = reviewStepKey(current.observedFieldKeys?.[0]);
  const previousObservedPeers = (previous.observedFieldKeys ?? []).map(
    (fieldKey) => ({
      fieldKey,
      label: fieldKey.split("|").slice(3).join("|"),
    }),
  );
  const previousQuestionKeys = new Set([
    ...previous.answers.map((answer) => answerKey(previous, answer)),
    ...previous.attachments.map((attachment) =>
      attachmentKey(previous, attachment),
    ),
    ...previousObservedPeers.map((entry) =>
      reviewQuestionKey(entry.fieldKey, entry.label, previousObservedPeers),
    ),
  ]);
  const continuedForm =
    firstCurrentStep !== null &&
    orderedPreviousSteps.indexOf(firstCurrentStep) > 0 &&
    !orderedPreviousSteps
      .slice(0, orderedPreviousSteps.indexOf(firstCurrentStep))
      .some((step) => currentSteps.has(step)) &&
    observedPeers.some(
      (observed) =>
        reviewStepKey(observed.fieldKey) === firstCurrentStep &&
        previousQuestionKeys.has(
          reviewQuestionKey(observed.fieldKey, observed.label, observedPeers),
        ),
    );
  const retainEarlier = !options.freshPreparation || continuedForm;
  const isLabelledStep = (step: string): boolean => {
    const sep = step.indexOf("|");
    return sep >= 0 && step.slice(sep + 1).length > 0;
  };
  const unobservedStep = (fieldKey: string | undefined): boolean => {
    const step = reviewStepKey(fieldKey);
    if (step === null) return !options.freshPreparation;
    if (!options.freshPreparation && !isLabelledStep(step)) return true;
    return !currentSteps.has(step);
  };
  return { observedPeers, retainEarlier, unobservedStep };
}

export function mergeObservedFieldKeys(
  previous: ApplicationReviewCard,
  current: ApplicationReviewCard,
  { retainEarlier, unobservedStep }: ReturnType<typeof resolveReviewSteps>,
) {
  const observedFieldKeys = new Set<string>();
  if (retainEarlier && current.observedFieldKeys) {
    // Replace each observed screen in its original position so revisiting the
    // first screen cannot make a later screen look like the form's start.
    for (const key of previous.observedFieldKeys ?? []) {
      if (unobservedStep(key)) observedFieldKeys.add(key);
      else {
        appendCurrentScreenFields(
          current.observedFieldKeys,
          key,
          observedFieldKeys,
        );
      }
    }
    for (const key of current.observedFieldKeys) observedFieldKeys.add(key);
  }
  return observedFieldKeys;
}

function appendCurrentScreenFields(
  current: readonly string[],
  key: string,
  observedFieldKeys: Set<string>,
) {
  for (const currentKey of current) {
    if (reviewStepKey(currentKey) === reviewStepKey(key))
      observedFieldKeys.add(currentKey);
  }
}
