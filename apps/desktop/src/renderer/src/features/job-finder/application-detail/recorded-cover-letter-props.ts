import type {
  ApplicationReviewAttachment,
  ApplicationDetails,
  ApplicationReviewCard,
} from "@nestor/contracts";

export type RecordedCoverLetterProps = {
  letter: ApplicationReviewCard["letter"];
  files: readonly ApplicationReviewAttachment[];
  details: ApplicationDetails;
  sent: boolean;
  editable?: boolean;
};
