import type { ReactNode } from "react";
import type { ApplicationDetails } from "@nestor/contracts";
import { describeRecord, pageHost } from "./record-description";

import {
  type ReviewSections,
  recordedAttachments,
  eligibilityChoiceNote,
  recordedFormCaption,
  waitingForPerson,
} from "./record-review-sections";

import { submissionReceipts } from "./current-send-receipts";

import { SubmissionReview } from "./submission-review";
import { FilledReview } from "./filled-review";

export function SentReview(props: {
  details: ApplicationDetails;
  resumeLink: ReactNode;
  notes: ReactNode;
  emptyRecord: ReactNode;
}) {
  const record = describeRecord(props.details);
  if (!record) return props.emptyRecord;
  const { details } = props;
  const { card } = record;
  const recordedHost = card ? pageHost(card.pageUrl) : null;
  const sections: ReviewSections = {
    ...recordedAttachments(details, card?.attachments ?? []),
    receiptBlock: submissionReceipts(details, record.sent),
    choiceNote: eligibilityChoiceNote(details.eligibilityChoice),
    filledLine: recordedFormCaption(details, record, recordedHost),
    waiting: waitingForPerson(details, card),
    recordedHost,
    notes: props.notes,
  };
  return record.sent ? (
    <SubmissionReview details={details} record={record} sections={sections} />
  ) : (
    <FilledReview
      details={details}
      record={record}
      sections={sections}
      resumeLink={props.resumeLink}
    />
  );
}

export { buildCoverLetterPdfBytes } from "../documents/cover-letter-pdf";
