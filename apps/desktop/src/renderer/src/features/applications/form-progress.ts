import {
  isNonApplicationFormNoiseAnswer,
  type ApplicationReviewAnswer,
  type ApplicationReviewCard,
} from "@nestor/contracts";

/** Separate the form record from the extra details offered for manual entry. */
export function formProgress(card: ApplicationReviewCard | null) {
  const answers: ApplicationReviewAnswer[] = [];
  const profileDetails: ApplicationReviewAnswer[] = [];
  for (const answer of card?.answers ?? []) {
    // supplementOwnBrowserIdentityAnswers uses the profile key in both
    // slots. A real field filled from the same source has its own fieldKey.
    const { fieldKey, sourceId } = answer;
    if (
      (fieldKey === "profile.fullName" || fieldKey === "profile.email") &&
      fieldKey === sourceId
    ) {
      profileDetails.push(answer);
    } else if (!isNonApplicationFormNoiseAnswer(answer, card?.pageUrl)) {
      answers.push(answer);
    }
  }
  return {
    answers,
    profileDetails,
    hasFormContent: Boolean(
      answers.length || card?.attachments.length || card?.letter,
    ),
  };
}
